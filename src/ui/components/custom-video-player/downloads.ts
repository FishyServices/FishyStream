import { useEffect, useRef, useState } from "react";
import { createScraperClient } from "@fishy/scraper/client";
import {
  getStoredDownload,
  removeStoredDownload,
  setStoredDownload
} from "@/shared/storage/downloadDatabase";
import { readAudioTrack } from "@/shared/storage/playerPreferencesStorage";

export type DownloadState =
  | { status: "idle" }
  | { status: "downloading"; received: number; total: number; phase?: "muxing" }
  | { status: "paused"; received: number; total: number }
  | { status: "completed" }
  | { status: "error"; message: string };

export type BatchDownloadState =
  | { status: "idle" }
  | {
      status: "downloading";
      completed: number;
      total: number;
      progress: number;
      phase?: "muxing";
    }
  | { status: "completed"; completed: number; total: number }
  | { status: "error"; message: string };

type DownloadMode = "file" | "hls";
type EpisodeTarget = { season: number; episode: number };
type HlsPlaylist =
  | {
      kind: "master";
      variants: Array<{ url: string; bandwidth: number; audioGroup?: string }>;
      audioTracks: Array<{
        url: string;
        group: string;
        name: string;
        language: string;
        isDefault: boolean;
      }>;
    }
  | { kind: "media"; parts: string[]; encrypted: boolean };

interface VideoDownloadOptions {
  contentId: string;
  contentTitle: string;
  contentType: "movie" | "tv";
  tvTarget: EpisodeTarget;
  selectedSource: string;
  downloadReady: boolean;
  getEpisodeEmbedUrl?: (target: EpisodeTarget) => Promise<string | null>;
  downloadRequest?: { season: number; episodes: number[] } | null;
  onDownloadRequestConsumed?: () => void;
}

interface DownloadSource {
  url: string;
  mode: DownloadMode;
  persist: boolean;
}

interface VideoDownloads {
  downloadUrl: string | null;
  downloadState: DownloadState;
  batchDownloadState: BatchDownloadState;
  downloadProgress: number | null;
  batchDownloadProgress: number | null;
  downloadActionLabel: string;
  hasDownloadControl: boolean;
  selectedBatchEpisodes: number[];
  setSelectedBatchEpisodes: (episodes: number[]) => void;
  prepareDownload: (source: DownloadSource) => void;
  resetDownload: () => void;
  handleDownload: (downloadParts?: boolean) => void;
  handleBatchDownload: (episodes?: number[]) => void;
}

const STORED_DOWNLOAD_TTL_MS = 30_000;
const DOWNLOAD_PERSIST_INTERVAL = 1024 * 1024;
const FFMPEG_CDN = "https://cdn.jsdelivr.net/npm";

interface FfmpegInstance {
  load(config: { classWorkerURL: string; coreURL: string; wasmURL: string }): Promise<boolean>;
  writeFile(path: string, data: Uint8Array): Promise<boolean>;
  exec(args: string[]): Promise<number>;
  readFile(path: string): Promise<Uint8Array | string>;
  deleteFile(path: string): Promise<boolean>;
  on(event: "log", callback: (event: { message: string }) => void): void;
  off(event: "log", callback: (event: { message: string }) => void): void;
}

interface FfmpegWindow extends Window {
  FFmpegWASM?: { FFmpeg: new () => FfmpegInstance };
}

let ffmpegPromise: Promise<FfmpegInstance> | null = null;

function downloadLog(message: string, details?: Record<string, string | number | boolean>) {
  console.info("[download]", message, details ?? "");
}

async function loadFfmpeg() {
  if (!ffmpegPromise) {
    downloadLog("loading FFmpeg from CDN");
    ffmpegPromise = (async () => {
      const version = "0.12.15";
      const coreVersion = "0.12.10";
      const ffmpegBase = `${FFMPEG_CDN}/@ffmpeg/ffmpeg@${version}/dist/umd`;
      const coreBase = `${FFMPEG_CDN}/@ffmpeg/core@${coreVersion}/dist/umd`;
      const script = document.createElement("script");
      script.src = `${ffmpegBase}/ffmpeg.js`;
      script.crossOrigin = "anonymous";
      const scriptLoaded = new Promise<void>((resolve, reject) => {
        script.onload = () => resolve();
        script.onerror = () => reject(new Error("Could not load the video muxer from CDN."));
      });
      document.head.append(script);
      await scriptLoaded;
      script.remove();
      const ffmpegGlobal = (window as FfmpegWindow).FFmpegWASM;
      if (!ffmpegGlobal) throw new Error("The video muxer did not initialize.");
      const workerResponse = await fetch(`${ffmpegBase}/814.ffmpeg.js`);
      downloadLog("FFmpeg worker fetched", { status: workerResponse.status });
      if (!workerResponse.ok)
        throw new Error("Could not download the video muxer worker from CDN.");
      const workerUrl = URL.createObjectURL(
        new Blob([await workerResponse.text()], { type: "text/javascript" })
      );
      try {
        const ffmpeg = new ffmpegGlobal.FFmpeg();
        downloadLog("loading FFmpeg core and WASM from CDN");
        const workerDescriptor = Object.getOwnPropertyDescriptor(globalThis, "Worker");
        class ClassicFfmpegWorker extends Worker {
          constructor(scriptURL: string | URL, options?: WorkerOptions) {
            super(scriptURL, { ...options, type: "classic" });
          }
        }
        let loadPromise: Promise<boolean>;
        try {
          Object.defineProperty(globalThis, "Worker", {
            configurable: true,
            writable: true,
            value: ClassicFfmpegWorker
          });
          loadPromise = ffmpeg.load({
            classWorkerURL: workerUrl,
            coreURL: `${coreBase}/ffmpeg-core.js`,
            wasmURL: `${coreBase}/ffmpeg-core.wasm`
          });
        } finally {
          if (workerDescriptor) Object.defineProperty(globalThis, "Worker", workerDescriptor);
        }
        await loadPromise;
        downloadLog("FFmpeg ready");
        return ffmpeg;
      } finally {
        URL.revokeObjectURL(workerUrl);
      }
    })().catch((error: unknown) => {
      ffmpegPromise = null;
      throw error;
    });
  }
  return ffmpegPromise;
}

async function saveMuxedHls(video: Blob, audio: Blob | undefined, filename: string) {
  const ffmpeg = await loadFfmpeg();
  const fileId = crypto.randomUUID();
  const videoPath = `video-${fileId}.ts`;
  const audioPath = `audio-${fileId}.ts`;
  const outputPath = `output-${fileId}.mp4`;
  downloadLog("starting MP4 mux", {
    videoBytes: video.size,
    audioBytes: audio?.size ?? 0,
    includesSeparateAudio: !!audio
  });
  await ffmpeg.writeFile(videoPath, new Uint8Array(await video.arrayBuffer()));
  if (audio) await ffmpeg.writeFile(audioPath, new Uint8Array(await audio.arrayBuffer()));
  const args = audio
    ? [
        "-i",
        videoPath,
        "-i",
        audioPath,
        "-map",
        "0:v:0",
        "-map",
        "1:a:0",
        "-c:v",
        "copy",
        "-c:a",
        "aac",
        "-b:a",
        "192k",
        "-shortest",
        "-movflags",
        "+faststart",
        outputPath
      ]
    : ["-i", videoPath, "-map", "0", "-c", "copy", "-movflags", "+faststart", outputPath];
  let lastFfmpegMessage = "";
  const onFfmpegLog = ({ message }: { message: string }) => {
    lastFfmpegMessage = message.trim();
    if (lastFfmpegMessage) downloadLog("FFmpeg", { message: lastFfmpegMessage });
  };
  ffmpeg.on("log", onFfmpegLog);
  let exitCode: number;
  try {
    exitCode = await ffmpeg.exec(args);
  } finally {
    ffmpeg.off("log", onFfmpegLog);
  }
  downloadLog("FFmpeg mux finished", { exitCode });
  if (exitCode !== 0)
    throw new Error(
      lastFfmpegMessage
        ? `Could not create the MP4 download: ${lastFfmpegMessage}`
        : "Could not create the MP4 download."
    );
  const output = await ffmpeg.readFile(outputPath);
  if (typeof output === "string") throw new Error("Could not read the completed MP4 download.");
  const outputBytes = new Uint8Array(output.length);
  outputBytes.set(output);
  downloadLog("MP4 ready", { outputBytes: outputBytes.byteLength });
  saveDownloadPart(new Blob([outputBytes.buffer], { type: "video/mp4" }), filename);
  await Promise.all(
    [videoPath, audioPath, outputPath].map((path) => ffmpeg.deleteFile(path).catch(() => false))
  );
}

function saveDownloadPart(blob: Blob, filename: string) {
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = objectUrl;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(objectUrl);
}

function parseHlsPlaylist(text: string, baseUrl: string): HlsPlaylist {
  const lines = text.split(/\r?\n/).map((line) => line.trim());
  const variants: Array<{ url: string; bandwidth: number; audioGroup?: string }> = [];
  const audioTracks: Array<{
    url: string;
    group: string;
    name: string;
    language: string;
    isDefault: boolean;
  }> = [];
  const attributes = (line: string) =>
    Object.fromEntries(
      [...line.matchAll(/([A-Z0-9-]+)=("[^"]*"|[^,]*)/g)].map((match) => [
        match[1]!,
        match[2]!.replace(/^"|"$/g, "")
      ])
    );

  for (const line of lines) {
    if (!line.startsWith("#EXT-X-MEDIA:") || !/\bTYPE=AUDIO\b/.test(line)) continue;
    const attrs = attributes(line);
    if (!attrs.URI || !attrs["GROUP-ID"]) continue;
    audioTracks.push({
      url: new URL(attrs.URI, baseUrl).href,
      group: attrs["GROUP-ID"],
      name: attrs.NAME ?? "",
      language: attrs.LANGUAGE ?? "",
      isDefault: attrs.DEFAULT === "YES"
    });
  }

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (!line?.startsWith("#EXT-X-STREAM-INF:")) continue;
    const attrs = attributes(line.slice(line.indexOf(":")));
    const bandwidth = Number(attrs.BANDWIDTH ?? 0);
    const variantUrl = lines
      .slice(index + 1)
      .find((candidate) => candidate && !candidate.startsWith("#"));
    if (variantUrl)
      variants.push({ url: new URL(variantUrl, baseUrl).href, bandwidth, audioGroup: attrs.AUDIO });
  }

  if (variants.length > 0) return { kind: "master", variants, audioTracks };

  const encrypted = lines.some(
    (line) => line.startsWith("#EXT-X-KEY:") && !/METHOD=NONE/i.test(line)
  );
  const parts: string[] = [];
  const mapLine = lines.find((line) => line.startsWith("#EXT-X-MAP:"));
  const mapUrl = mapLine?.match(/URI="([^"]+)"/)?.[1];
  if (mapUrl) parts.push(new URL(mapUrl, baseUrl).href);

  for (const line of lines) {
    if (!line || line.startsWith("#")) continue;
    parts.push(new URL(line, baseUrl).href);
  }

  return { kind: "media", parts, encrypted };
}

function selectAudioTrack(
  tracks: Extract<HlsPlaylist, { kind: "master" }>["audioTracks"],
  group?: string
) {
  const candidates = tracks.filter((track) => track.group === group);
  if (candidates.length === 0) return undefined;
  const saved = readAudioTrack();
  return (
    candidates.find((track) => `${track.language}|${track.name}` === saved) ??
    candidates.find(
      (track) => track.language.toLowerCase().startsWith("en") || /english/i.test(track.name)
    ) ??
    candidates.find((track) => track.isDefault) ??
    candidates[0]
  );
}

async function downloadAudioPlaylist(url: string, signal: AbortSignal) {
  const response = await fetch(url, { signal });
  downloadLog("audio playlist response", { status: response.status });
  if (!response.ok) throw new Error(`Audio playlist failed (${response.status}).`);
  const playlist = parseHlsPlaylist(await response.text(), url);
  if (playlist.kind !== "media" || playlist.encrypted || playlist.parts.length === 0)
    throw new Error("The selected audio track cannot be downloaded.");
  downloadLog("audio playlist parsed", { segments: playlist.parts.length });
  const parts: Blob[] = [];
  for (const part of playlist.parts) {
    const partResponse = await fetch(part, { signal });
    if (!partResponse.ok) {
      downloadLog("audio segment request failed", {
        status: partResponse.status,
        segment: parts.length + 1
      });
      throw new Error(`Audio segment failed (${partResponse.status}).`);
    }
    parts.push(await partResponse.blob());
  }
  const audio = new Blob(parts, { type: "video/mp2t" });
  downloadLog("audio segments downloaded", { segments: parts.length, bytes: audio.size });
  return audio;
}

const scraper = createScraperClient({
  baseUrl: import.meta.env.DEV ? "http://localhost:4000" : window.location.origin
});

export function useVideoDownloads(options: VideoDownloadOptions): VideoDownloads {
  const {
    contentId,
    contentTitle,
    contentType,
    tvTarget,
    selectedSource,
    downloadReady,
    getEpisodeEmbedUrl,
    downloadRequest,
    onDownloadRequestConsumed
  } = options;
  const [downloadUrl, setDownloadUrl] = useState<string | null>(null);
  const [downloadState, setDownloadState] = useState<DownloadState>({ status: "idle" });
  const [selectedBatchEpisodes, setSelectedBatchEpisodes] = useState<number[]>([]);
  const [batchDownloadState, setBatchDownloadState] = useState<BatchDownloadState>({
    status: "idle"
  });
  const downloadAbortRef = useRef<AbortController | null>(null);
  const batchDownloadAbortRef = useRef<AbortController | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const receivedRef = useRef(0);
  const totalRef = useRef(0);
  const contentTypeRef = useRef("video/mp4");
  const lastPersistedRef = useRef(0);
  const modeRef = useRef<DownloadMode>("file");
  const persistRef = useRef(true);
  const storageKey = `${contentId}:${tvTarget.season}:${tvTarget.episode}:${selectedSource}`;

  const filenameFor = (target = tvTarget) =>
    `${contentTitle}${contentType === "tv" ? ` - S${target.season}E${target.episode}` : ""}.mp4`;

  const persistDownload = async (url: string, filename: string) => {
    if (!persistRef.current || receivedRef.current <= 0) return;
    await setStoredDownload({
      key: storageKey,
      kind: modeRef.current,
      url,
      filename,
      chunks: chunksRef.current,
      received: receivedRef.current,
      total: totalRef.current,
      contentType: contentTypeRef.current,
      updatedAt: Date.now()
    });
  };

  const prepareDownload = (source: DownloadSource) => {
    setDownloadUrl(source.url);
    modeRef.current = source.mode;
    persistRef.current = source.persist;
    if (!source.persist || contentType !== "movie") return;

    void getStoredDownload(storageKey)
      .then((stored) => {
        if (stored && Date.now() - stored.updatedAt > STORED_DOWNLOAD_TTL_MS) {
          void removeStoredDownload(storageKey);
          return;
        }
        if (
          !stored ||
          stored.kind !== source.mode ||
          stored.url !== source.url ||
          stored.received <= 0
        ) {
          return;
        }
        chunksRef.current = stored.chunks;
        receivedRef.current = stored.received;
        totalRef.current = stored.total;
        contentTypeRef.current = stored.contentType;
        lastPersistedRef.current = stored.received;
        setDownloadState({ status: "paused", received: stored.received, total: stored.total });
      })
      .catch(() => {});
  };

  const resetDownload = () => {
    downloadAbortRef.current?.abort();
    chunksRef.current = [];
    receivedRef.current = 0;
    totalRef.current = 0;
    lastPersistedRef.current = 0;
    setDownloadUrl(null);
    setDownloadState({ status: "idle" });
  };

  const downloadHls = async (
    controller: AbortController,
    filename: string,
    downloadParts: boolean
  ) => {
    if (!downloadUrl) return;
    downloadLog("preparing FFmpeg before HLS media download");
    await loadFfmpeg();
    const masterResponse = await fetch(downloadUrl, { signal: controller.signal });
    downloadLog("HLS master playlist response", { status: masterResponse.status });
    if (!masterResponse.ok) throw new Error(`Download failed (${masterResponse.status}).`);
    const masterPlaylist = parseHlsPlaylist(await masterResponse.text(), downloadUrl);
    const mediaUrl =
      masterPlaylist.kind === "master"
        ? [...masterPlaylist.variants].sort((a, b) => b.bandwidth - a.bandwidth)[0]?.url
        : downloadUrl;
    if (!mediaUrl) throw new Error("The HLS stream has no playable variant.");
    const audioTrack =
      masterPlaylist.kind === "master"
        ? selectAudioTrack(
            masterPlaylist.audioTracks,
            masterPlaylist.variants.find((variant) => variant.url === mediaUrl)?.audioGroup
          )
        : undefined;
    downloadLog("HLS source selected", {
      variants: masterPlaylist.kind === "master" ? masterPlaylist.variants.length : 0,
      separateAudioTracks: masterPlaylist.kind === "master" ? masterPlaylist.audioTracks.length : 0,
      audioLanguage: audioTrack?.language || "embedded or unavailable"
    });
    const mediaResponse = await fetch(mediaUrl, { signal: controller.signal });
    downloadLog("HLS video playlist response", { status: mediaResponse.status });
    if (!mediaResponse.ok) throw new Error(`Download failed (${mediaResponse.status}).`);
    const mediaPlaylist = parseHlsPlaylist(await mediaResponse.text(), mediaUrl);
    if (mediaPlaylist.kind !== "media" || mediaPlaylist.parts.length === 0) {
      throw new Error("The HLS stream has no media segments.");
    }
    if (mediaPlaylist.encrypted)
      throw new Error("This HLS stream is encrypted and cannot be downloaded here.");
    downloadLog("video playlist parsed", { segments: mediaPlaylist.parts.length });
    if (receivedRef.current > mediaPlaylist.parts.length)
      throw new Error("The saved download no longer matches this stream.");

    totalRef.current = mediaPlaylist.parts.length;
    setDownloadState({
      status: "downloading",
      received: receivedRef.current,
      total: totalRef.current
    });
    const audioPromise = audioTrack
      ? downloadAudioPlaylist(audioTrack.url, controller.signal).then(
          (audio) => ({ audio }),
          (error: unknown) => ({ error })
        )
      : Promise.resolve({ audio: undefined });
    for (let index = receivedRef.current; index < mediaPlaylist.parts.length; index += 1) {
      const segmentUrl = mediaPlaylist.parts[index];
      if (!segmentUrl) throw new Error("The HLS segment list changed.");
      const response = await fetch(segmentUrl, { signal: controller.signal });
      if (!response.ok) {
        downloadLog("video segment request failed", {
          status: response.status,
          segment: index + 1
        });
        throw new Error(`Segment download failed (${response.status}).`);
      }
      const segmentBlob = await response.blob();
      chunksRef.current.push(segmentBlob);
      if (downloadParts) {
        saveDownloadPart(
          segmentBlob,
          `${filename.replace(/\.mp4$/i, "")}.part-${String(index + 1).padStart(3, "0")}.ts`
        );
      }
      receivedRef.current = index + 1;
      setDownloadState({
        status: "downloading",
        received: receivedRef.current,
        total: totalRef.current
      });
      await persistDownload(downloadUrl, filename);
    }
    const audioResult = await audioPromise;
    if ("error" in audioResult) throw audioResult.error;
    const audio = audioResult.audio;
    downloadLog("video segments downloaded", {
      segments: chunksRef.current.length,
      bytes: chunksRef.current.reduce((total, chunk) => total + chunk.size, 0)
    });
    setDownloadState({
      status: "downloading",
      received: totalRef.current,
      total: totalRef.current,
      phase: "muxing"
    });
    await saveMuxedHls(new Blob(chunksRef.current, { type: "video/mp2t" }), audio, filename);
  };

  const handleDownload = (downloadParts = false) => {
    if (!downloadUrl) return;
    if (downloadState.status === "downloading") {
      downloadAbortRef.current?.abort();
      return;
    }
    if (downloadState.status === "completed" || downloadState.status === "error") {
      chunksRef.current = [];
      receivedRef.current = 0;
      totalRef.current = 0;
      lastPersistedRef.current = 0;
    }
    const controller = new AbortController();
    downloadAbortRef.current = controller;
    const startAt = receivedRef.current;
    const filename = filenameFor();
    setDownloadState({ status: "downloading", received: startAt, total: totalRef.current });

    void (async () => {
      try {
        if (modeRef.current === "hls") {
          await downloadHls(controller, filename, downloadParts);
        } else {
          const response = await fetch(downloadUrl, {
            headers: startAt > 0 ? { Range: `bytes=${startAt}-` } : undefined,
            signal: controller.signal
          });
          if (!response.ok) throw new Error(`Download failed (${response.status}).`);
          if (startAt > 0 && response.status !== 206)
            throw new Error("This stream does not support resuming downloads.");
          const contentRange = response.headers.get("content-range");
          const rangeTotal = contentRange?.match(/\/(\d+)$/)?.[1];
          const contentLength = Number(response.headers.get("content-length"));
          const total = rangeTotal
            ? Number(rangeTotal)
            : Number.isFinite(contentLength)
              ? contentLength + startAt
              : startAt;
          const reader = response.body?.getReader();
          if (!reader) throw new Error("The download did not return a readable file.");
          contentTypeRef.current = response.headers.get("content-type") ?? "video/mp4";
          totalRef.current = total;
          setDownloadState({ status: "downloading", received: startAt, total });
          while (true) {
            const chunk = await reader.read();
            if (chunk.done) break;
            if (!chunk.value) continue;
            chunksRef.current.push(new Blob([chunk.value]));
            receivedRef.current += chunk.value.byteLength;
            setDownloadState({
              status: "downloading",
              received: receivedRef.current,
              total: totalRef.current
            });
            if (receivedRef.current - lastPersistedRef.current >= DOWNLOAD_PERSIST_INTERVAL) {
              await persistDownload(downloadUrl, filename);
              lastPersistedRef.current = receivedRef.current;
            }
          }
          saveDownloadPart(new Blob(chunksRef.current, { type: contentTypeRef.current }), filename);
        }
        await removeStoredDownload(storageKey);
        setDownloadState({ status: "completed" });
      } catch (error: unknown) {
        console.error("[download] failed", error);
        await persistDownload(downloadUrl, filename).catch(() => {});
        if (controller.signal.aborted) {
          setDownloadState({
            status: "paused",
            received: receivedRef.current,
            total: totalRef.current
          });
        } else {
          setDownloadState({
            status: "error",
            message: error instanceof Error ? error.message : "Download failed."
          });
        }
      } finally {
        if (downloadAbortRef.current === controller) downloadAbortRef.current = null;
      }
    })();
  };

  const downloadBatchEpisode = async (
    target: EpisodeTarget,
    signal: AbortSignal,
    onProgress: (progress: number, phase?: "muxing") => void
  ) => {
    if (!getEpisodeEmbedUrl) throw new Error("Episode downloads are unavailable.");
    const embedUrl = await getEpisodeEmbedUrl(target);
    if (!embedUrl) throw new Error(`No stream found for episode ${target.episode}.`);
    let data;
    try {
      data = (await scraper.scrape(embedUrl, signal)).source;
    } catch {
      throw new Error(`Could not load episode ${target.episode}.`);
    }
    if (!data) {
      throw new Error(`No downloadable stream found for episode ${target.episode}.`);
    }
    const filename = filenameFor(target);
    if (data.mediaType !== "hls" && !data.streamUrl.includes(".m3u8")) {
      const response = await fetch(data.streamUrl, { signal });
      if (!response.ok) throw new Error(`Episode ${target.episode} download failed.`);
      saveDownloadPart(await response.blob(), filename);
      onProgress(1);
      return;
    }
    downloadLog("preparing FFmpeg before batch HLS media download", { episode: target.episode });
    await loadFfmpeg();
    const response = await fetch(data.streamUrl, { signal });
    downloadLog("batch HLS master playlist response", {
      episode: target.episode,
      status: response.status
    });
    if (!response.ok) throw new Error(`Episode ${target.episode} playlist failed.`);
    const playlist = parseHlsPlaylist(await response.text(), data.streamUrl);
    const mediaUrl =
      playlist.kind === "master"
        ? [...playlist.variants].sort((a, b) => b.bandwidth - a.bandwidth)[0]?.url
        : data.streamUrl;
    if (!mediaUrl) throw new Error(`Episode ${target.episode} has no video variant.`);
    const audioTrack =
      playlist.kind === "master"
        ? selectAudioTrack(
            playlist.audioTracks,
            playlist.variants.find((variant) => variant.url === mediaUrl)?.audioGroup
          )
        : undefined;
    downloadLog("batch HLS source selected", {
      episode: target.episode,
      separateAudioTracks: playlist.kind === "master" ? playlist.audioTracks.length : 0,
      audioLanguage: audioTrack?.language || "embedded or unavailable"
    });
    const mediaResponse = playlist.kind === "master" ? await fetch(mediaUrl, { signal }) : response;
    downloadLog("batch HLS video playlist response", {
      episode: target.episode,
      status: mediaResponse.status
    });
    if (!mediaResponse.ok) throw new Error(`Episode ${target.episode} media playlist failed.`);
    const mediaPlaylist =
      playlist.kind === "master"
        ? parseHlsPlaylist(await mediaResponse.text(), mediaUrl)
        : playlist;
    if (mediaPlaylist.kind !== "media" || mediaPlaylist.encrypted)
      throw new Error(`Episode ${target.episode} uses an unsupported encrypted stream.`);
    downloadLog("batch video playlist parsed", {
      episode: target.episode,
      segments: mediaPlaylist.parts.length
    });
    const audioPromise = audioTrack
      ? downloadAudioPlaylist(audioTrack.url, signal).then(
          (audio) => ({ audio }),
          (error: unknown) => ({ error })
        )
      : Promise.resolve({ audio: undefined });
    const parts: Blob[] = [];
    for (const [index, partUrl] of mediaPlaylist.parts.entries()) {
      const partResponse = await fetch(partUrl, { signal });
      if (!partResponse.ok) throw new Error(`Episode ${target.episode} segment failed.`);
      parts.push(await partResponse.blob());
      onProgress((index + 1) / mediaPlaylist.parts.length);
    }
    const audioResult = await audioPromise;
    if ("error" in audioResult) throw audioResult.error;
    const audio = audioResult.audio;
    onProgress(1, "muxing");
    await saveMuxedHls(new Blob(parts, { type: "video/mp2t" }), audio, filename);
    onProgress(1);
  };

  const handleBatchDownload = (requestedEpisodes = selectedBatchEpisodes) => {
    if (!getEpisodeEmbedUrl || contentType !== "tv" || batchDownloadState.status === "downloading")
      return;
    const currentDownloadActive = ["downloading", "paused", "completed"].includes(
      downloadState.status
    );
    const targets = [...new Set(requestedEpisodes)]
      .filter((episode) => !(episode === tvTarget.episode && currentDownloadActive))
      .sort((a, b) => a - b)
      .map((episode) => ({ season: tvTarget.season, episode }));
    if (targets.length === 0) return;
    const controller = new AbortController();
    batchDownloadAbortRef.current = controller;
    setBatchDownloadState({
      status: "downloading",
      completed: 0,
      total: targets.length,
      progress: 0
    });
    void (async () => {
      for (const [index, target] of targets.entries()) {
        await downloadBatchEpisode(target, controller.signal, (progress, phase) => {
          setBatchDownloadState((current) =>
            current.status === "downloading"
              ? {
                  ...current,
                  progress: ((index + progress) / targets.length) * 100,
                  phase
                }
              : current
          );
        });
        setBatchDownloadState((current) =>
          current.status === "downloading"
            ? { ...current, completed: index + 1, progress: ((index + 1) / targets.length) * 100 }
            : current
        );
      }
    })()
      .then(() =>
        setBatchDownloadState({
          status: "completed",
          completed: targets.length,
          total: targets.length
        })
      )
      .catch((error: unknown) => {
        console.error("[download] batch failed", error);
        setBatchDownloadState(
          controller.signal.aborted
            ? { status: "idle" }
            : {
                status: "error",
                message:
                  error instanceof Error ? error.message : "Some episodes could not be downloaded."
              }
        );
      })
      .finally(() => {
        if (batchDownloadAbortRef.current === controller) batchDownloadAbortRef.current = null;
      });
  };

  useEffect(() => {
    setSelectedBatchEpisodes([]);
  }, [tvTarget.season]);

  useEffect(() => {
    if (!downloadRequest || downloadRequest.season !== tvTarget.season) return;
    onDownloadRequestConsumed?.();
    setSelectedBatchEpisodes(downloadRequest.episodes);
    handleBatchDownload(downloadRequest.episodes);
  }, [downloadRequest, tvTarget.season]);

  useEffect(
    () => () => {
      downloadAbortRef.current?.abort();
      batchDownloadAbortRef.current?.abort();
    },
    []
  );

  const downloadProgress =
    downloadState.status === "downloading" || downloadState.status === "paused"
      ? downloadState.total > 0
        ? Math.round((downloadState.received / downloadState.total) * 100)
        : 0
      : null;
  const batchDownloadProgress =
    batchDownloadState.status === "downloading" && batchDownloadState.total > 0
      ? Math.round(batchDownloadState.progress)
      : null;
  const downloadActionLabel =
    downloadState.status === "downloading"
      ? "Pause download"
      : downloadState.status === "paused"
        ? "Resume download"
        : downloadState.status === "error"
          ? "Retry download"
          : "Download movie";

  return {
    downloadUrl,
    downloadState,
    batchDownloadState,
    downloadProgress,
    batchDownloadProgress,
    downloadActionLabel,
    hasDownloadControl: !!downloadUrl || downloadReady,
    selectedBatchEpisodes,
    setSelectedBatchEpisodes,
    prepareDownload,
    resetDownload,
    handleDownload,
    handleBatchDownload
  };
}
