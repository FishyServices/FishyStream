import { useEffect, useRef, useState } from "react";
import Artplayer, { type Option, type Setting, type SettingOption } from "artplayer";
import artplayerPluginAnime4k, { type ActiveMode } from "artplayer-plugin-anime4k";
import Hls from "hls.js";
import { useNavigate } from "react-router-dom";
import { Download, Info, Mic2, MoreHorizontal } from "lucide-react";
import { Badge, Button, Popover, PopoverContent, PopoverTrigger, Separator } from "@fishy/ui";
import {
  ProviderSourceSelect,
  type ProviderIdType,
  type ProviderUiMode
} from "@/ui/components/ProviderSourceSelect";
import type { ProviderGroupedSources } from "@fishy/providers/streaming";
import { createScraperClient } from "@fishy/scraper/client";
import type {
  ScrapeResult,
  ScrapedStream,
  ScraperSourceOption,
  ScraperTrack
} from "@fishy/scraper/client";
import { getIntroDbPlaybackSegments } from "@fishy/providers/playback";
import { downloadOpenSubtitle } from "@fishy/providers/subtitles";
import type { ContentPlayback } from "@content/contentMetadata";
import type { PlaybackEvent } from "@/features/playback/usePlaybackSession";
import { useVideoDownloads } from "@/ui/components/custom-video-player/downloads";
import {
  readPlayerVolumeBoost,
  savePlayerVolumeBoost,
  readAudioTrack,
  saveAudioTrack,
  readSubtitlePreferences,
  readSubtitleOffset,
  readSubtitleTrack,
  saveSubtitlePreferences,
  saveSubtitleOffset,
  saveSubtitleTrack,
  type SubtitlePreferences
} from "@/shared/storage/playerPreferencesStorage";

interface CustomVideoPlayerProps {
  embedUrl: string;
  autoPlayOnOpen: boolean;
  autoSkipIntro: boolean;
  autoProviderEnabled: boolean;
  autoSourceUrls: string[];
  onAutoSourceResolved: (url: string) => void;
  resumePositionSeconds?: number;
  content: ContentPlayback;
  tvTarget: { season: number; episode: number };
  episodeName?: string;
  episodeOverview?: string;
  episodeStillUrl?: string;
  isFillerEpisode?: boolean;
  getEpisodeEmbedUrl?: (target: { season: number; episode: number }) => Promise<string | null>;
  onOpenEpisodePicker?: () => void;
  downloadRequest?: { season: number; episodes: number[] } | null;
  onDownloadRequestConsumed?: () => void;
  isDub: boolean;
  onPlaybackEvent: (event: PlaybackEvent) => void;
  onIntroDbEndTime: (endTime: number | null) => void;
  showDubToggle: boolean;
  handleDubToggle: (isDub: boolean) => void;
  selectedSource: string;
  onSelectProvider: (
    nextUrl: string,
    mode: ProviderUiMode,
    providerParams?: Record<string, boolean | string | number>
  ) => void;
  onAutoSelectProvider: () => void;
  providerIdType: ProviderIdType;
  onProviderIdTypeChange: (idType: ProviderIdType) => void;
  groupedSources: ProviderGroupedSources[];
  onInfoClick: () => void;
  showNextEpisodeButton: boolean;
  isNextEpisodeCooldown: boolean;
  onNextEpisode: () => void;
}

interface SkipSegment {
  start: number;
  end: number;
}
type SubtitleFormat = "vtt" | "srt" | "ass";
interface SubtitleSource {
  url: string;
  name: string;
  type: SubtitleFormat;
  openSubtitles?: boolean;
}
interface ScrapeSelection {
  embedUrl: string;
  source: ScrapedStream;
  resumePosition: number;
}

const scraper = createScraperClient({
  baseUrl: import.meta.env.DEV ? "http://localhost:4000" : window.location.origin
});
const SCRAPER_PAGE_CACHE_TTL_MS = 30_000;

function audioTrackKey(track: Hls["audioTracks"][number]): string {
  return `${track.lang ?? ""}|${track.name ?? ""}`;
}

function defaultAudioTrackIndex(tracks: Hls["audioTracks"]): number {
  const english = tracks.findIndex(
    (track) => track.lang?.toLowerCase().startsWith("en") || /english/i.test(track.name ?? "")
  );
  if (english >= 0) return english;
  const markedDefault = tracks.findIndex((track) => track.default);
  return markedDefault >= 0 ? markedDefault : -1;
}

function getProviderSubtitleUrl(url: string): string {
  try {
    const source = new URL(url);
    if (source.protocol !== "https:") return url;
    const baseUrl = import.meta.env.DEV ? "http://localhost:4000" : window.location.origin;
    const base = new URL(baseUrl);
    if (source.origin === base.origin && source.pathname === "/api/subtitle-proxy") return url;
    const proxy = new URL("/api/subtitle-proxy", base);
    proxy.searchParams.set("url", source.href);
    return proxy.href;
  } catch {
    return url;
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function getResumePosition(embedUrl: string, resume?: number): number {
  if (typeof resume === "number" && resume > 0) return resume;
  try {
    const url = new URL(embedUrl);
    const value = Number(url.searchParams.get("startAt") ?? url.searchParams.get("progress"));
    return Number.isFinite(value) && value > 0 ? value : 0;
  } catch {
    return 0;
  }
}

function getOpenSubtitlesEndpoint(): string {
  return "/api/subtitles";
}

function isSubtitleFormat(value: unknown): value is SubtitleFormat {
  return value === "vtt" || value === "srt" || value === "ass";
}

function parseOpenSubtitleSources(value: unknown): SubtitleSource[] {
  if (!isObject(value) || !Array.isArray(value.tracks)) return [];
  return value.tracks.flatMap((track, index) => {
    if (!isObject(track) || typeof track.url !== "string" || typeof track.label !== "string")
      return [];
    return [
      {
        url: track.url,
        name: `${track.label} · OpenSubtitles`,
        type: isSubtitleFormat(track.type) ? track.type : getSubtitleFormat(track.url),
        openSubtitles: true
      }
    ];
  });
}

async function getOpenSubtitleSources(
  content: ContentPlayback,
  target: { season: number; episode: number },
  signal: AbortSignal
): Promise<SubtitleSource[]> {
  if (!content.imdbId) return [];
  const endpoint = getOpenSubtitlesEndpoint();
  const params = new URLSearchParams({ imdbId: content.imdbId });
  if (content.type === "tv") {
    params.set("season", String(target.season));
    params.set("episode", String(target.episode));
  }
  try {
    const response = await fetch(`${endpoint}?${params.toString()}`, { signal });
    return response.ok ? parseOpenSubtitleSources(await response.json()) : [];
  } catch {
    return [];
  }
}

function getSubtitleFormat(url: string): SubtitleFormat {
  const extension = url.split("?")[0]?.split(".").pop()?.toLowerCase();
  return extension === "srt" || extension === "ass" ? extension : "vtt";
}

function normalizeSubtitle(text: string, format: SubtitleFormat): string | null {
  const content = text
    .replace(/^\uFEFF/, "")
    .replace(/\r\n?/g, "\n")
    .trim();
  if (!content) return null;

  let cues: string;
  if (format === "ass") {
    const converted = content
      .split("\n")
      .flatMap((line) => {
        if (!/^Dialogue:/i.test(line)) return [];
        const fields = line
          .slice(line.indexOf(":") + 1)
          .trimStart()
          .split(",", 10);
        if (fields.length < 10) return [];
        const toTimestamp = (value: string) => {
          const match = value.match(/^(\d+):(\d{2}):(\d{2})[.](\d{1,2})$/);
          return match
            ? `${match[1]!.padStart(2, "0")}:${match[2]}:${match[3]}.${match[4]!.padEnd(3, "0")}`
            : null;
        };
        const start = toTimestamp(fields[1]!);
        const end = toTimestamp(fields[2]!);
        const caption = fields[9]!
          .replace(/\\N/g, "\n")
          .replace(/\{[^}]*\}/g, "")
          .trim();
        return start && end && caption ? [`${start} --> ${end}\n${caption}`] : [];
      })
      .join("\n\n");
    cues = converted;
  } else {
    cues = content.startsWith("WEBVTT")
      ? content.replace(/^WEBVTT[^\n]*\n?/, "").trim()
      : content.replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, "$1.$2");
  }

  if (!cues) return null;
  const timestamp = String.raw`(?:\d{2}:)?\d{2}:\d{2}\.\d{3}`;
  const cuePattern = new RegExp(
    String.raw`^(?:([^\n]+)\n)?(${timestamp})\s+-->\s+(${timestamp})(?:\s+[^\n]*)?\n([\s\S]+)$`
  );
  const validCues = cues
    .split(/\n{2,}/)
    .flatMap((block) => {
      const match = block.trim().match(cuePattern);
      if (!match?.[2] || !match[3] || !match[4]?.trim()) return [];
      const start = match[2].split(":").reduce((seconds, part) => seconds * 60 + Number(part), 0);
      const end = match[3].split(":").reduce((seconds, part) => seconds * 60 + Number(part), 0);
      if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return [];
      return [`${match[1] ? `${match[1]}\n` : ""}${match[2]} --> ${match[3]}\n${match[4].trim()}`];
    });
  if (validCues.length === 0) return null;
  return `WEBVTT\n\n${validCues.join("\n\n")}\n`;
}

function sanitizeSubtitleMarkup(subtitles: string): string {
  const decodedFormattingTags = subtitles.replace(
    /(?:&lt;|&#0*60;|&#x0*3c;)(\/?(?:b|i|u))(?:&gt;|&#0*62;|&#x0*3e;)/gi,
    (_tag, formattingTag: string) => `<${formattingTag.toLowerCase()}>`
  );

  return decodedFormattingTags.replace(/<\/?([a-z][a-z0-9]*)\b[^>]*>/gi, (tag, name: string) => {
    const normalizedName = name.toLowerCase();
    if (["b", "i", "u", "ruby", "rt"].includes(normalizedName)) {
      return tag.startsWith("</") ? `</${normalizedName}>` : `<${normalizedName}>`;
    }
    return tag.replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  });
}

function applySubtitleOffsetWhenAvailable(player: Artplayer, offset: number): void {
  if (!player.subtitle.textTrack?.cues?.length) return;
  player.subtitleOffset = offset;
}

function escapeHtml(value: string | undefined) {
  const entities: Record<string, string> = {
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  };
  return (value ?? "").replace(/[&<>"']/g, (character) => entities[character] ?? character);
}

type AudioContextWindow = Window &
  typeof globalThis & {
    webkitAudioContext?: typeof AudioContext;
  };

const PLAYBACK_ACTIONS_LAYER_NAME = "playback-actions";
const END_SCREEN_LAYER_NAME = "playback-end-screen";
const PLAYBACK_ACTIONS_LAYER_HTML = `
  <div style="display:flex;align-items:stretch;overflow:hidden;border:1px solid color-mix(in oklab, var(--color-border) 80%, transparent);border-radius:9999px;background:color-mix(in oklab, var(--color-card) 92%, transparent);box-shadow:0 8px 24px color-mix(in oklab, var(--color-background) 60%, transparent);backdrop-filter:blur(12px);">
    <span data-action="skip" role="button" tabindex="0" style="display:flex;flex:1 1 0%;align-items:center;justify-content:center;gap:0.35rem;min-height:2.25rem;padding:0.45rem 0.75rem;color:var(--color-foreground);font-size:0.75rem;white-space:nowrap;cursor:pointer;">
      <span data-action-label>Skip intro</span>
      <svg style="width:1rem;height:1rem;" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <path d="M5 4v16"></path>
        <path d="m9 4 8 8-8 8"></path>
      </svg>
    </span>
    <span data-action="next" role="button" tabindex="0" style="display:flex;flex:1 1 0%;align-items:center;justify-content:center;gap:0.35rem;min-height:2.25rem;padding:0.45rem 0.75rem;color:var(--color-foreground);font-size:0.75rem;white-space:nowrap;cursor:pointer;">
      <span>Next episode</span>
      <svg style="width:1rem;height:1rem;" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <path d="m13 5 7 7-7 7"></path>
        <path d="M4 5v14"></path>
        <path d="m11 5 7 7-7 7"></path>
      </svg>
    </span>
  </div>
`;

function fillNativeFullscreen(art: Artplayer) {
  const player = art.template.$player;
  const video = art.template.$video;

  art.on("fullscreen", (isFullscreen) => {
    if (isFullscreen) {
      player.style.width = "100%";
      player.style.height = "100%";
      video.style.objectFit = "cover";
      return;
    }

    player.style.width = "";
    player.style.height = "";
    video.style.objectFit = "";
  });
}

export function CustomVideoPlayer({
  embedUrl,
  autoPlayOnOpen,
  autoSkipIntro,
  autoProviderEnabled,
  autoSourceUrls,
  onAutoSourceResolved,
  resumePositionSeconds,
  content,
  tvTarget,
  episodeName,
  episodeOverview,
  episodeStillUrl,
  isFillerEpisode = false,
  getEpisodeEmbedUrl,
  onOpenEpisodePicker,
  downloadRequest,
  onDownloadRequestConsumed,
  isDub,
  onPlaybackEvent,
  onIntroDbEndTime,
  showDubToggle,
  handleDubToggle,
  selectedSource,
  onSelectProvider,
  onAutoSelectProvider,
  providerIdType,
  onProviderIdTypeChange,
  groupedSources,
  onInfoClick,
  showNextEpisodeButton,
  isNextEpisodeCooldown,
  onNextEpisode
}: CustomVideoPlayerProps) {
  const selectedProviderName =
    groupedSources
      .flatMap((group) => group.providers)
      .find(({ sources }) => sources.some((source) => source.url === selectedSource))?.provider
      .name ?? "Provider";
  const navigate = useNavigate();
  const containerRef = useRef<HTMLDivElement>(null);
  const playerRef = useRef<Artplayer | null>(null);
  const hlsRef = useRef<Hls | null>(null);
  const objectUrlRef = useRef<string | null>(null);
  const subtitleObjectUrlRef = useRef<string | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const audioSourceRef = useRef<MediaElementAudioSourceNode | null>(null);
  const gainNodeRef = useRef<GainNode | null>(null);
  const volumeBoostRef = useRef(readPlayerVolumeBoost());
  const subtitlePreferencesRef = useRef(readSubtitlePreferences());
  const onPlaybackEventRef = useRef(onPlaybackEvent);
  const onIntroDbEndTimeRef = useRef(onIntroDbEndTime);
  const onNextEpisodeRef = useRef(onNextEpisode);
  const showNextEpisodeButtonRef = useRef(showNextEpisodeButton);
  const isNextEpisodeCooldownRef = useRef(isNextEpisodeCooldown);
  const skipSegmentRef = useRef<SkipSegment | undefined>(undefined);
  const autoSkippedIntroRef = useRef<string | null>(null);
  const introDbLookupKeyRef = useRef<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [mediaError, setMediaError] = useState<string | null>(null);
  const [currentTime, setCurrentTime] = useState(0);
  const [skipTimes, setSkipTimes] = useState<{ intro?: SkipSegment; outro?: SkipSegment }>({});
  const [showSettings, setShowSettings] = useState(false);
  const [anime4kActiveMode, setAnime4kActiveMode] = useState<ActiveMode>("off");
  const [anime4kSupported, setAnime4kSupported] = useState<boolean | null>(null);
  const [scrapeSelection, setScrapeSelection] = useState<ScrapeSelection | null>(null);
  const [pendingSourceName, setPendingSourceName] = useState<string | null>(null);
  const [autoResolvedUrl, setAutoResolvedUrl] = useState<string | null>(null);
  const sourcePageCacheRef = useRef<{
    embedUrl: string;
    response: ScrapeResult;
    expiresAt: number;
  } | null>(null);
  const sourceRequestControllerRef = useRef<AbortController | null>(null);
  const autoAttemptKeyRef = useRef("");
  const autoAttemptedUrlsRef = useRef(new Set<string>());
  const autoAdvanceInFlightRef = useRef(false);
  const {
    downloadUrl,
    downloadState,
    batchDownloadState,
    downloadProgress,
    batchDownloadProgress,
    prepareDownload,
    resetDownload,
    handleDownload
  } = useVideoDownloads({
    contentId: content._id,
    contentTitle: content.title,
    contentType: content.type,
    tvTarget,
    selectedSource,
    downloadReady: !isLoading,
    getEpisodeEmbedUrl,
    downloadRequest,
    onDownloadRequestConsumed
  });

  const prepareDownloadRef = useRef(prepareDownload);
  const resetDownloadRef = useRef(resetDownload);

  const getNextAutoProviderUrls = () => {
    const currentProviderKey = groupedSources
      .flatMap((group) => group.providers)
      .find(({ sources }) => sources.some((source) => source.url === autoResolvedUrl))
      ?.provider.key;
    return autoSourceUrls.filter((candidate) => {
      if (autoAttemptedUrlsRef.current.has(candidate)) return false;
      const providerKey = groupedSources
        .flatMap((group) => group.providers)
        .find(({ sources }) => sources.some((source) => source.url === candidate))?.provider.key;
      return providerKey !== currentProviderKey;
    });
  };

  const tryNextAutoProvider = async () => {
    const nextUrls = getNextAutoProviderUrls();
    if (!nextUrls.length) {
      setMediaError("No other working providers are available.");
      return;
    }
    setMediaError(null);
    setPendingSourceName("next working provider");
    try {
      const result = await scraper.scrapeFirstWorking(nextUrls);
      if (!result.source || !result.resolvedUrl) throw new Error("No next source worked.");
      autoAttemptedUrlsRef.current.add(result.resolvedUrl);
      setAutoResolvedUrl(result.resolvedUrl);
      sourcePageCacheRef.current = {
        embedUrl: `auto:${autoSourceUrls.join("|")}`,
        response: result,
        expiresAt: Date.now() + SCRAPER_PAGE_CACHE_TTL_MS
      };
      setScrapeSelection({
        embedUrl: result.resolvedUrl,
        source: result.source,
        resumePosition: playerRef.current?.currentTime ?? 0
      });
      onAutoSourceResolved(result.resolvedUrl);
    } catch (error) {
      setMediaError(error instanceof Error ? error.message : "No next source worked.");
    } finally {
      setPendingSourceName(null);
    }
  };

  useEffect(() => {
    prepareDownloadRef.current = prepareDownload;
    resetDownloadRef.current = resetDownload;
  }, [prepareDownload, resetDownload]);

  useEffect(() => {
    onPlaybackEventRef.current = onPlaybackEvent;
    onIntroDbEndTimeRef.current = onIntroDbEndTime;
  }, [onIntroDbEndTime, onPlaybackEvent]);

  useEffect(() => {
    onNextEpisodeRef.current = onNextEpisode;
    showNextEpisodeButtonRef.current = showNextEpisodeButton;
    isNextEpisodeCooldownRef.current = isNextEpisodeCooldown;
  }, [isNextEpisodeCooldown, onNextEpisode, showNextEpisodeButton]);

  const initAudioBoost = () => {
    const video = playerRef.current?.video;
    if (!video || volumeBoostRef.current === 1) return;
    if (gainNodeRef.current) {
      gainNodeRef.current.gain.value = volumeBoostRef.current;
      if (audioContextRef.current?.state === "suspended") void audioContextRef.current.resume();
      return;
    }
    try {
      const AudioContextConstructor =
        window.AudioContext ?? (window as AudioContextWindow).webkitAudioContext;
      if (!AudioContextConstructor) return;
      const audioContext = new AudioContextConstructor();
      const source = audioContext.createMediaElementSource(video);
      const gain = audioContext.createGain();
      gain.gain.value = volumeBoostRef.current;
      source.connect(gain);
      gain.connect(audioContext.destination);
      audioContextRef.current = audioContext;
      audioSourceRef.current = source;
      gainNodeRef.current = gain;
      if (audioContext.state === "suspended") void audioContext.resume();
    } catch {
      audioSourceRef.current = null;
      gainNodeRef.current = null;
      audioContextRef.current = null;
    }
  };

  const handleVolumeBoostChange = (value: number) => {
    const nextBoost = Math.min(3, Math.max(0, value));
    volumeBoostRef.current = nextBoost;
    savePlayerVolumeBoost(nextBoost);
    initAudioBoost();
    if (gainNodeRef.current) gainNodeRef.current.gain.value = nextBoost;
  };

  const updateSubtitlePreferences = (next: SubtitlePreferences) => {
    subtitlePreferencesRef.current = next;
    saveSubtitlePreferences(next);
    const rgb = {
      black: "0, 0, 0",
      gray: "48, 48, 48",
      cyan: "0, 105, 115",
      white: "255, 255, 255"
    }[next.backgroundColor];
    const isBox = next.backgroundStyle === "box";
    playerRef.current?.subtitle.style({
      fontSize: `${next.fontSize}%`,
      bottom: `${next.bottom}%`,
      background: isBox ? `rgba(${rgb}, ${next.backgroundOpacity / 100})` : "transparent",
      padding: isBox ? "0.12em 0.35em" : "0",
      textShadow:
        next.backgroundStyle === "shadow"
          ? "0 1px 2px #000, 0 2px 8px #000, 0 0 1px #000"
          : next.backgroundStyle === "box"
            ? "0 1px 2px rgba(0, 0, 0, 0.75)"
            : "none"
    });
  };

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    const destroyHls = () => {
      const hls = hlsRef.current;
      hlsRef.current = null;
      if (!hls) return;
      hls.stopLoad();
      hls.destroy();
    };
    const destroy = () => {
      destroyHls();
      audioSourceRef.current?.disconnect();
      gainNodeRef.current?.disconnect();
      if (audioContextRef.current && audioContextRef.current.state !== "closed")
        void audioContextRef.current.close();
      audioSourceRef.current = null;
      gainNodeRef.current = null;
      audioContextRef.current = null;
      playerRef.current?.destroy(false);
      playerRef.current = null;
      setAnime4kActiveMode("off");
      setAnime4kSupported(null);
      if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current);
      objectUrlRef.current = null;
      if (subtitleObjectUrlRef.current) URL.revokeObjectURL(subtitleObjectUrlRef.current);
      subtitleObjectUrlRef.current = null;
    };
    const load = async () => {
      let setupStage = "reset player";
      setIsLoading(true);
      setMediaError(null);
      setSkipTimes({});
      resetDownloadRef.current();
      destroy();
      try {
        let url: string;
        let mediaType: "hls" | "file";
        let tracks: ScraperTrack[] = [];
        let scrapeTarget = embedUrl;
        const scrapeCacheKey = autoProviderEnabled ? `auto:${autoSourceUrls.join("|")}` : embedUrl;
        if (autoAttemptKeyRef.current !== scrapeCacheKey) {
          autoAttemptKeyRef.current = scrapeCacheKey;
          autoAttemptedUrlsRef.current.clear();
          autoAdvanceInFlightRef.current = false;
        }
        let scrapeResponse =
          sourcePageCacheRef.current?.embedUrl === scrapeCacheKey &&
          sourcePageCacheRef.current.expiresAt > Date.now()
            ? sourcePageCacheRef.current.response
            : undefined;
        if (!scrapeResponse) {
          setupStage = "load stream source";
          const urlsToTry = autoProviderEnabled
            ? autoSourceUrls.filter((candidate) => !autoAttemptedUrlsRef.current.has(candidate))
            : [];
          scrapeResponse = autoProviderEnabled
            ? await scraper.scrapeFirstWorking(urlsToTry, controller.signal)
            : await scraper.scrape(embedUrl, controller.signal);
          scrapeTarget = scrapeResponse.resolvedUrl ?? embedUrl;
          sourcePageCacheRef.current = {
            embedUrl: scrapeCacheKey,
            response: scrapeResponse,
            expiresAt: Date.now() + SCRAPER_PAGE_CACHE_TTL_MS
          };
        }
        scrapeTarget = scrapeResponse.resolvedUrl ?? embedUrl;
        if (autoProviderEnabled) {
          autoAttemptedUrlsRef.current.add(scrapeTarget);
          setAutoResolvedUrl(scrapeTarget);
        }
        const selectedScrapeSource =
          scrapeSelection?.embedUrl === scrapeTarget ? scrapeSelection.source : undefined;
        const initialScrapeSource = selectedScrapeSource ?? scrapeResponse.source;
        if (!initialScrapeSource) throw new Error("No playable stream was found.");
        url = initialScrapeSource.streamUrl;
        mediaType = initialScrapeSource.mediaType;
        tracks = initialScrapeSource.tracks;
        setSkipTimes({ intro: initialScrapeSource.intro, outro: initialScrapeSource.outro });
        if (mediaType === "hls") prepareDownloadRef.current({ url, mode: "hls", persist: true });
        else {
          const download = new URL(url, window.location.origin);
          download.searchParams.set("download", "1");
          download.searchParams.set(
            "filename",
            `${content.title}${content.type === "tv" ? ` - S${tvTarget.season}E${tvTarget.episode}` : ""}.mp4`
          );
          prepareDownloadRef.current({ url: download.href, mode: "file", persist: true });
        }
        if (!active || !containerRef.current) return;
        setupStage = "load subtitle tracks";
        const providerSubtitleSources: SubtitleSource[] = tracks.map((track, index) => ({
          url: getProviderSubtitleUrl(track.file),
          name: track.label ?? `Subtitle ${index + 1}`,
          type: getSubtitleFormat(track.file)
        }));
        const openSubtitleSources = await getOpenSubtitleSources(
          content,
          tvTarget,
          controller.signal
        );
        const subtitleSources = [...providerSubtitleSources, ...openSubtitleSources];
        const switchSubtitle = (
          source: SubtitleSource,
          startIndex = subtitleSources.indexOf(source)
        ) => {
          const player = playerRef.current;
          if (!player) return;
          void (async () => {
            let lastError: unknown;
            const sourcesToTry = startIndex >= 0 ? subtitleSources.slice(startIndex) : [source];
            for (const candidate of sourcesToTry) {
              let objectUrl: string | undefined;
              try {
                let subtitleBytes: ArrayBuffer;
                if (candidate.openSubtitles) {
                  subtitleBytes = await downloadOpenSubtitle(candidate.url, controller.signal);
                } else {
                  const response = await fetch(candidate.url, { signal: controller.signal });
                  if (!response.ok) throw new Error(`Subtitle request failed: ${response.status}`);
                  subtitleBytes = await response.arrayBuffer();
                }
                if (!active) return;
                const subtitleText = new TextDecoder().decode(subtitleBytes);
                const webVtt = normalizeSubtitle(subtitleText, candidate.type);
                if (!webVtt) throw new Error("Subtitle file has no readable cues.");
                objectUrl = URL.createObjectURL(new Blob([webVtt], { type: "text/vtt" }));
                await player.subtitle.switch(objectUrl, {
                  name: candidate.name,
                  type: "vtt"
                });
                if (subtitleObjectUrlRef.current) URL.revokeObjectURL(subtitleObjectUrlRef.current);
                subtitleObjectUrlRef.current = objectUrl;
                objectUrl = undefined;
                player.subtitle.update({});
                window.setTimeout(() => player.subtitle.update({}), 0);
                return;
              } catch (error: unknown) {
                if (objectUrl) URL.revokeObjectURL(objectUrl);
                lastError = error;
              }
            }
            player.notice.show =
              lastError instanceof Error ? lastError.message : "Unable to load subtitles.";
          })().catch((error: unknown) => {
            player.notice.show =
              error instanceof Error ? error.message : "Unable to load subtitles.";
          });
        };
        const subtitleSetting: Setting = {
          name: "subtitles",
          html: "Subtitles",
          onSelect(this: Artplayer, item: SettingOption) {
            if (item.name === "subtitle-off") {
              saveSubtitleTrack("off");
              switchSubtitle({
                url: "data:text/vtt,WEBVTT%0A%0A",
                name: "Off",
                type: "vtt"
              });
              return "Off";
            }
            const selectedSource = subtitleSources.find(
              (_, index) => `subtitle-${index}` === item.name
            );
            if (selectedSource) {
              const selectedIndex = subtitleSources.indexOf(selectedSource);
              saveSubtitleTrack(selectedSource.name);
              switchSubtitle(selectedSource, selectedIndex);
            }
            return selectedSource?.name ?? "Subtitles";
          },
          selector: [
            {
              name: "subtitle-off",
              html: "Off",
              default: readSubtitleTrack() === "off" || subtitleSources.length === 0
            },
            ...subtitleSources.map((source, index) => ({
              name: `subtitle-${index}`,
              html: source.name,
              default:
                (readSubtitleTrack() === null && index === 0) || readSubtitleTrack() === source.name
            }))
          ]
        };
        const subtitleSizeSetting: Setting = {
          name: "subtitle-size",
          html: "Subtitle size",
          range: [subtitlePreferencesRef.current.fontSize, 50, 300, 5],
          onChange(this: Artplayer, item: SettingOption) {
            const fontSize = item.$range?.valueAsNumber ?? subtitlePreferencesRef.current.fontSize;
            updateSubtitlePreferences({ ...subtitlePreferencesRef.current, fontSize });
            return `${fontSize}%`;
          }
        };
        const subtitlePositionSetting: Setting = {
          name: "subtitle-position",
          html: "Subtitle position",
          range: [subtitlePreferencesRef.current.bottom, 2, 20, 1],
          onChange(this: Artplayer, item: SettingOption) {
            const bottom = item.$range?.valueAsNumber ?? subtitlePreferencesRef.current.bottom;
            updateSubtitlePreferences({ ...subtitlePreferencesRef.current, bottom });
            return `${bottom}%`;
          }
        };
        const subtitleBackgroundSetting: Setting = {
          name: "subtitle-background-style",
          html: "Background style",
          onSelect(this: Artplayer, item: SettingOption) {
            const style = item.name.replace(
              "subtitle-background-",
              ""
            ) as SubtitlePreferences["backgroundStyle"];
            updateSubtitlePreferences({
              ...subtitlePreferencesRef.current,
              backgroundStyle: style
            });
            return item.html;
          },
          selector: [
            {
              name: "subtitle-background-shadow",
              html: "Text shadow",
              default: subtitlePreferencesRef.current.backgroundStyle === "shadow"
            },
            {
              name: "subtitle-background-box",
              html: "Color box",
              default: subtitlePreferencesRef.current.backgroundStyle === "box"
            },
            {
              name: "subtitle-background-none",
              html: "None",
              default: subtitlePreferencesRef.current.backgroundStyle === "none"
            }
          ]
        };
        const subtitleBackgroundColorSetting: Setting = {
          name: "subtitle-background-color",
          html: "Background color",
          onSelect(this: Artplayer, item: SettingOption) {
            const color = item.name.replace(
              "subtitle-color-",
              ""
            ) as SubtitlePreferences["backgroundColor"];
            updateSubtitlePreferences({
              ...subtitlePreferencesRef.current,
              backgroundColor: color
            });
            return item.html;
          },
          selector: [
            {
              name: "subtitle-color-black",
              html: "Black",
              default: subtitlePreferencesRef.current.backgroundColor === "black"
            },
            {
              name: "subtitle-color-gray",
              html: "Dark gray",
              default: subtitlePreferencesRef.current.backgroundColor === "gray"
            },
            {
              name: "subtitle-color-cyan",
              html: "Deep cyan",
              default: subtitlePreferencesRef.current.backgroundColor === "cyan"
            },
            {
              name: "subtitle-color-white",
              html: "White",
              default: subtitlePreferencesRef.current.backgroundColor === "white"
            }
          ]
        };
        const subtitleBackgroundOpacitySetting: Setting = {
          name: "subtitle-background-opacity",
          html: "Box opacity",
          range: [subtitlePreferencesRef.current.backgroundOpacity, 0, 100, 5],
          onChange(this: Artplayer, item: SettingOption) {
            const backgroundOpacity =
              item.$range?.valueAsNumber ?? subtitlePreferencesRef.current.backgroundOpacity;
            updateSubtitlePreferences({ ...subtitlePreferencesRef.current, backgroundOpacity });
            return `${backgroundOpacity}%`;
          }
        };
        const subtitleOffsetSetting: Setting = {
          name: "subtitle-offset",
          html: "Subtitle offset",
          range: [readSubtitleOffset(), -5, 5, 0.1],
          onChange(this: Artplayer, item: SettingOption) {
            const offset = item.$range?.valueAsNumber ?? this.subtitleOffset;
            saveSubtitleOffset(offset);
            applySubtitleOffsetWhenAvailable(this, offset);
            return `${offset.toFixed(1)}s`;
          }
        };
        const subtitleSettingsMenu: Setting = {
          name: "subtitle-settings",
          html: "Subtitle settings",
          selector: [
            subtitleOffsetSetting,
            subtitleSizeSetting,
            subtitlePositionSetting,
            subtitleBackgroundSetting,
            subtitleBackgroundColorSetting,
            subtitleBackgroundOpacitySetting
          ]
        };
        subtitleSetting.selector = [subtitleSettingsMenu, ...(subtitleSetting.selector ?? [])];
        const volumeBoostSetting: Setting = {
          name: "volume-boost",
          html: "Volume boost",
          range: [volumeBoostRef.current, 1, 3, 0.05],
          onChange(this: Artplayer, item: SettingOption) {
            const value = item.$range?.valueAsNumber ?? volumeBoostRef.current;
            handleVolumeBoostChange(value);
            return `${Math.round(volumeBoostRef.current * 100)}%`;
          }
        };
        const anime4kFactory = artplayerPluginAnime4k({
          mode: "auto",
          syncAudio: false,
          maxOutputPixels: 3840 * 2160,
          onModeChange: (_mode, activeMode) => setAnime4kActiveMode(activeMode),
          onError: (error) => {
            const player = playerRef.current;
            if (player) {
              player.notice.show =
                error instanceof Error ? error.message : "Anime4K could not process this stream.";
            }
          }
        });
        const anime4kPlugin = (player: Artplayer) => {
          const plugin = anime4kFactory(player);
          void plugin.ready.then((supported) => {
            if (playerRef.current !== player) return;
            setAnime4kSupported(supported);
            if (!supported) player.notice.show = "Anime4K requires browser support for WebGPU.";
          });
          return plugin;
        };
        const resolveSelectedSource = async (
          sourceOption: ScraperSourceOption,
          player: Artplayer,
          resumePosition: number
        ) => {
          sourceRequestControllerRef.current?.abort();
          const sourceController = new AbortController();
          sourceRequestControllerRef.current = sourceController;
          setPendingSourceName(sourceOption.name);
          try {
            const next = await scraper.resolveSource(
              scrapeTarget,
              sourceOption.key,
              sourceController.signal
            );
            if (!next) throw new Error("This source returned no playable stream.");
            setScrapeSelection({ embedUrl: scrapeTarget, source: next, resumePosition });
          } catch (error) {
            if (error instanceof DOMException && error.name === "AbortError") return;
            setPendingSourceName(null);
            player.notice.show =
              error instanceof Error ? error.message : "This source could not be loaded.";
          }
        };
        const sourceOptions = scrapeResponse.sourceOptions;
        const streamSetting: Setting | undefined =
          sourceOptions.length > 1
            ? {
                name: "stream-source",
                html: "Stream source",
                onSelect(this: Artplayer, item: SettingOption) {
                  const selected = sourceOptions.find((option) => option.key === item.name);
                  if (selected && selected.key !== initialScrapeSource.sourceKey) {
                    void resolveSelectedSource(selected, this, this.currentTime);
                  }
                  return selected?.name ?? initialScrapeSource.name;
                },
                selector: sourceOptions.map((source) => ({
                  name: source.key,
                  html: source.name,
                  default: source.key === initialScrapeSource.sourceKey
                }))
              }
            : undefined;
        const audioSetting: Setting = {
          name: "audio-track",
          html: "Audio",
          onSelect(this: Artplayer, item: SettingOption) {
            const hls = hlsRef.current;
            if (!hls) return item.html;
            if (item.name === "audio-auto") {
              saveAudioTrack("auto");
              hls.audioTrack = defaultAudioTrackIndex(hls.audioTracks);
              return "Auto";
            }
            const index = Number(item.name.slice("audio-track-".length));
            if (Number.isInteger(index) && hls.audioTracks[index]) {
              saveAudioTrack(audioTrackKey(hls.audioTracks[index]!));
              hls.audioTrack = index;
              return (
                hls.audioTracks[index]!.name || hls.audioTracks[index]!.lang || `Track ${index + 1}`
              );
            }
            return "Auto";
          },
          selector: [{ name: "audio-auto", html: "Auto (English preferred)", default: true }]
        };
        const episodeLabel =
          content.type === "tv"
            ? `Season ${tvTarget.season} · Episode ${tvTarget.episode}${episodeName ? ` · ${episodeName}` : ""}`
            : "";
        const endScreenHtml = `
          <div style="position:absolute;inset:0;color:var(--color-foreground);pointer-events:none;">
            <div data-pause-panel style="position:absolute;top:8%;left:6%;box-sizing:border-box;width:min(42%,32rem);min-width:min(18rem,88%);max-height:84%;overflow:auto;padding:clamp(1rem,2vw,1.75rem);pointer-events:none;user-select:none;-webkit-user-select:none;">
              <h2 style="margin:0;font-size:clamp(1.75rem,3.5vw,2.75rem);line-height:1.05;font-weight:700;letter-spacing:-.025em;text-shadow:0 2px 14px color-mix(in oklab,var(--color-background) 85%,transparent);pointer-events:auto;user-select:text;-webkit-user-select:text;">${escapeHtml(content.title)}</h2>
              ${episodeLabel ? `<p style="margin:.55rem 0 0;color:color-mix(in oklab,var(--color-foreground) 82%,transparent);font-size:.85rem;text-shadow:0 1px 8px color-mix(in oklab,var(--color-background) 90%,transparent);">${escapeHtml(episodeLabel)}</p>` : ""}
              ${episodeOverview ? `<p style="margin:.75rem 0 0;color:color-mix(in oklab,var(--color-foreground) 76%,transparent);font-size:.8rem;line-height:1.5;text-shadow:0 1px 8px color-mix(in oklab,var(--color-background) 90%,transparent);">${escapeHtml(episodeOverview)}</p>` : ""}
            </div>
          </div>`;
        const playerLayers: NonNullable<Option["layers"]> = [
          {
            name: END_SCREEN_LAYER_NAME,
            html: endScreenHtml,
            style: {
              position: "absolute",
              inset: "0",
              zIndex: "100",
              display: "none",
              width: "100%",
              height: "100%",
              pointerEvents: "none"
            },
            mounted(element) {
              element.setAttribute("aria-label", "Paused video details");
              element.style.display = "none";
            }
          }
        ];
        if (content.type === "tv") {
          playerLayers.push({
            name: PLAYBACK_ACTIONS_LAYER_NAME,
            html: PLAYBACK_ACTIONS_LAYER_HTML,
            style: {
              position: "absolute",
              right: "1rem",
              bottom: "clamp(4.5rem, 11vh, 6rem)",
              zIndex: "30",
              padding: "0",
              cursor: "pointer"
            },
            mounted(element) {
              element.setAttribute("aria-label", "Playback actions");
              const layers = element.parentElement;
              if (layers) {
                layers.style.display = "flex";
                layers.style.pointerEvents = "none";
              }
            },
            click(this: Artplayer, _component, event) {
              if (!(event.target instanceof Element)) return;
              const action = event.target.closest("[data-action]")?.getAttribute("data-action");
              if (action === "skip") {
                const segment = skipSegmentRef.current;
                if (segment) this.seek = segment.end;
                return;
              }
              if (
                action === "next" &&
                showNextEpisodeButtonRef.current &&
                !isNextEpisodeCooldownRef.current
              ) {
                onNextEpisodeRef.current();
              }
            }
          });
        }
        const option: Option = {
          container: containerRef.current,
          url,
          type: mediaType === "hls" ? "m3u8" : "",
          id: `${content._id}:${tvTarget.season}:${tvTarget.episode}`,
          poster: content.posterUrl,
          theme: "var(--color-primary)",
          subtitle: {
            escape: false,
            onVttLoad: sanitizeSubtitleMarkup
          },
          volume: 0.8,
          autoplay: autoPlayOnOpen,
          autoOrientation: true,
          airplay: true,
          playbackRate: true,
          aspectRatio: true,
          setting: true,
          settings: [
            subtitleSetting,
            volumeBoostSetting,
            ...(mediaType === "hls" ? [audioSetting] : []),
            ...(streamSetting ? [streamSetting] : [])
          ],
          layers: playerLayers,
          screenshot: false,
          fullscreen: true,
          hotkey: true,
          lock: true,
          gesture: true,
          fastForward: true,
          miniProgressBar: false,
          mutex: true,
          pip: true,
          plugins: [fillNativeFullscreen, anime4kPlugin],
          cssVar: {
            "--art-font-color": "var(--color-foreground)",
            "--art-background-color": "var(--color-background)",
            "--art-padding": "0.75rem",
            "--art-border-radius": "0.75rem",
            "--art-progress-height": "0.375rem",
            "--art-progress-color": "color-mix(in oklab, var(--color-foreground) 22%, transparent)",
            "--art-loaded-color": "color-mix(in oklab, var(--color-foreground) 42%, transparent)",
            "--art-hover-color": "color-mix(in oklab, var(--color-primary) 45%, transparent)",
            "--art-control-height": "2.75rem",
            "--art-control-icon-size": "2rem",
            "--art-control-opacity": 0.92,
            "--art-bottom-height": "7.5rem",
            "--art-bottom-offset": "0.5rem",
            "--art-widget-background":
              "color-mix(in oklab, var(--color-background) 92%, transparent)",
            "--art-tip-background": "color-mix(in oklab, var(--color-background) 92%, transparent)"
          },
          customType: {
            m3u8(video, sourceUrl) {
              destroyHls();
              if (Hls.isSupported()) {
                const hls = new Hls();
                hlsRef.current = hls;
                hls.on(Hls.Events.AUDIO_TRACKS_UPDATED, () => {
                  const tracks = hls.audioTracks;
                  if (tracks.length === 0) return;
                  const savedTrack = readAudioTrack();
                  const savedIndex = tracks.findIndex(
                    (track) => audioTrackKey(track) === savedTrack
                  );
                  const isAuto = savedTrack === "auto" || savedIndex < 0;
                  const selectedIndex = isAuto ? defaultAudioTrackIndex(tracks) : savedIndex;
                  if (savedTrack !== "auto" && savedIndex < 0) saveAudioTrack("auto");
                  hls.audioTrack = selectedIndex;
                  playerRef.current?.setting.update({
                    name: "audio-track",
                    selector: [
                      {
                        name: "audio-auto",
                        html: "Auto (English preferred)",
                        default: isAuto
                      },
                      ...tracks.map((track, index) => ({
                        name: `audio-track-${index}`,
                        html: track.name || track.lang || `Track ${index + 1}`,
                        default: selectedIndex === index && !isAuto
                      }))
                    ]
                  });
                });
                hls.loadSource(sourceUrl);
                hls.attachMedia(video);
              } else video.src = sourceUrl;
            }
          },
          moreVideoAttr: { playsInline: true, crossOrigin: "anonymous" }
        };
        const savedSubtitle = readSubtitleTrack();
        const initialSubtitle =
          savedSubtitle === "off"
            ? undefined
            : (subtitleSources.find((source) => source.name === savedSubtitle) ??
              subtitleSources[0]);
        setupStage = "initialize Artplayer";
        const player = new Artplayer(option);
        playerRef.current = player;
        player.on("subtitleLoad", (cues) => {
          if (Array.isArray(cues) && cues.length > 0)
            applySubtitleOffsetWhenAvailable(player, readSubtitleOffset());
        });
        updateSubtitlePreferences(subtitlePreferencesRef.current);
        player.on("fullscreen", (isFullscreen) => {
          const layer = player.layers[PLAYBACK_ACTIONS_LAYER_NAME];
          if (layer) {
            const skipAction = layer.querySelector<HTMLElement>('[data-action="skip"]');
            const nextAction = layer.querySelector<HTMLElement>('[data-action="next"]');
            const hasSkip = skipSegmentRef.current !== undefined;
            if (skipAction) {
              skipAction.hidden = !hasSkip;
              skipAction.style.display = hasSkip ? "flex" : "none";
            }
            if (nextAction) {
              const showNext = !isFullscreen && showNextEpisodeButtonRef.current;
              nextAction.hidden = !showNext;
              nextAction.style.display = showNext ? "flex" : "none";
            }
            layer.hidden = !hasSkip && !showNextEpisodeButtonRef.current;
          }
        });
        player.hotkey.add("KeyF", () => {
          player.fullscreen = !player.fullscreen;
        });
        const report = (event: PlaybackEvent["event"]) => {
          const videoDuration = player.duration;
          onPlaybackEventRef.current({
            event,
            currentTime: player.currentTime,
            duration: videoDuration,
            completed:
              event === "ended" || (videoDuration > 0 && player.currentTime >= videoDuration - 1)
          });
        };
        player.on("ready", () => {
          initAudioBoost();
          if (initialSubtitle) switchSubtitle(initialSubtitle);
          setPendingSourceName(null);
          const resume =
            selectedScrapeSource && scrapeSelection?.embedUrl === embedUrl
              ? scrapeSelection.resumePosition
              : getResumePosition(embedUrl, resumePositionSeconds);
          if (resume > 0 && resume < player.duration) player.seek = resume;
          void player.play().catch(() => {});
        });
        player.on("play", () => {
          const endScreen = player.layers[END_SCREEN_LAYER_NAME];
          if (endScreen) endScreen.style.display = "none";
          initAudioBoost();
          if (audioContextRef.current?.state === "suspended") void audioContextRef.current.resume();
          report("play");
        });
        player.on("pause", () => {
          const pauseScreen = player.layers[END_SCREEN_LAYER_NAME];
          if (pauseScreen) {
            pauseScreen.style.display = "block";
            const panel = pauseScreen.querySelector<HTMLElement>("[data-pause-panel]");
            panel?.animate(
              [
                { opacity: 0, transform: "translateY(-0.5rem) scale(0.98)" },
                { opacity: 1, transform: "translateY(0) scale(1)" }
              ],
              { duration: 240, easing: "ease-out" }
            );
          }
          report("pause");
        });
        player.on("video:ended", () => {
          report("ended");
        });
        player.on("video:seeked", () => report("seeked"));
        player.on("video:timeupdate", () => {
          setCurrentTime(player.currentTime);
          report("timeupdate");
        });
        player.on("error", (error) => {
          console.error("[FishyStream player] Stream playback failed", {
            stage: "Artplayer playback",
            provider: selectedProviderName,
            error
          });
          setPendingSourceName(null);
          if (autoProviderEnabled) {
            if (autoAdvanceInFlightRef.current) return;
            const nextUrls = autoSourceUrls.filter(
              (candidate) => !autoAttemptedUrlsRef.current.has(candidate)
            );
            if (nextUrls.length > 0) {
              autoAdvanceInFlightRef.current = true;
              setPendingSourceName(`${selectedProviderName} failed · trying next provider`);
              void scraper
                .scrapeFirstWorking(nextUrls, controller.signal)
                .then((result) => {
                  if (!result.source || !result.resolvedUrl)
                    throw new Error("No next source worked.");
                  autoAttemptedUrlsRef.current.add(result.resolvedUrl);
                  setAutoResolvedUrl(result.resolvedUrl);
                  sourcePageCacheRef.current = {
                    embedUrl: `auto:${autoSourceUrls.join("|")}`,
                    response: result,
                    expiresAt: Date.now() + SCRAPER_PAGE_CACHE_TTL_MS
                  };
                  setScrapeSelection({
                    embedUrl: result.resolvedUrl,
                    source: result.source,
                    resumePosition: player.currentTime
                  });
                  onAutoSourceResolved(result.resolvedUrl);
                })
                .catch((nextError: unknown) => {
                  if (nextError instanceof DOMException && nextError.name === "AbortError") return;
                  setPendingSourceName(null);
                  setMediaError(
                    `${selectedProviderName} failed. No working providers remain. ${
                      nextError instanceof Error ? nextError.message : "No next source worked."
                    }`
                  );
                })
                .finally(() => {
                  autoAdvanceInFlightRef.current = false;
                });
              return;
            }
          }
          setMediaError(
            `${selectedProviderName} did not work. ${error.message || "Unable to play this video."}`
          );
        });
        if (content.tmdbId) {
          player.on("ready", () => {
            const seconds = player.duration;
            if (!Number.isFinite(seconds) || seconds <= 0) return;
            const key = `${content.tmdbId}:${content.type}:${tvTarget.season}:${tvTarget.episode}:${Math.round(seconds)}`;
            if (introDbLookupKeyRef.current === key) return;
            introDbLookupKeyRef.current = key;
            void getIntroDbPlaybackSegments({
              tmdbId: content.tmdbId,
              imdbId: content.imdbId,
              type: content.type,
              season: content.type === "tv" ? tvTarget.season : undefined,
              episode: content.type === "tv" ? tvTarget.episode : undefined,
              durationSeconds: seconds,
              signal: controller.signal
            })
              .then((segments) => {
                if (!active) return;
                const intro = segments.find((segment) => segment.kind === "intro");
                const outro = segments.find(
                  (segment) => segment.kind === "credits" || segment.kind === "preview"
                );
                onIntroDbEndTimeRef.current(outro?.start ?? null);
                setSkipTimes({
                  intro: intro ? { start: intro.start, end: intro.end } : undefined,
                  outro: outro ? { start: outro.start, end: outro.end } : undefined
                });
              })
              .catch(() => {});
          });
        }
      } catch (error) {
        if (active && !(error instanceof DOMException && error.name === "AbortError")) {
          const message = error instanceof Error ? error.message : "Unable to load this video.";
          console.error("[FishyStream player] Playback initialization failed", {
            stage: setupStage,
            provider: selectedProviderName,
            message,
            stack: error instanceof Error ? error.stack : undefined,
            error
          });
          setMediaError(`${message} (during ${setupStage})`);
        }
      } finally {
        if (active) setIsLoading(false);
      }
    };
    void load();
    return () => {
      active = false;
      controller.abort();
      sourceRequestControllerRef.current?.abort();
      destroy();
    };
  }, [
    content._id,
    content.imdbId,
    content.posterUrl,
    content.title,
    content.tmdbId,
    content.type,
    embedUrl,
    autoProviderEnabled,
    autoSourceUrls,
    scrapeSelection,
    resumePositionSeconds,
    tvTarget.episode,
    tvTarget.season
  ]);

  useEffect(() => {
    const flush = () => {
      const player = playerRef.current;
      if (player && player.duration > 0 && player.currentTime > 0)
        onPlaybackEventRef.current({
          event: "pause",
          currentTime: player.currentTime,
          duration: player.duration,
          completed: player.currentTime >= player.duration - 1
        });
    };
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", flush);
    };
  }, []);

  const skipSegment =
    skipTimes.intro && currentTime >= skipTimes.intro.start && currentTime <= skipTimes.intro.end
      ? skipTimes.intro
      : skipTimes.outro &&
          currentTime >= skipTimes.outro.start &&
          currentTime <= skipTimes.outro.end
        ? skipTimes.outro
        : undefined;
  const skipLabel = skipSegment === skipTimes.intro ? "intro" : "outro";

  useEffect(() => {
    autoSkippedIntroRef.current = null;
  }, [content._id, selectedSource, tvTarget.episode, tvTarget.season]);

  useEffect(() => {
    if (
      !autoSkipIntro ||
      !skipSegment ||
      (skipSegment !== skipTimes.intro && skipSegment !== skipTimes.outro)
    ) {
      return;
    }
    const key = `${content._id}:${tvTarget.season}:${tvTarget.episode}:${skipSegment.end}`;
    if (autoSkippedIntroRef.current === key) return;
    const player = playerRef.current;
    if (!player) return;
    autoSkippedIntroRef.current = key;
    player.seek = skipSegment.end;
  }, [
    autoSkipIntro,
    content._id,
    skipSegment,
    skipTimes.intro,
    skipTimes.outro,
    tvTarget.episode,
    tvTarget.season
  ]);

  useEffect(() => {
    skipSegmentRef.current = skipSegment;

    const player = playerRef.current;
    const layer = player?.layers[PLAYBACK_ACTIONS_LAYER_NAME];
    if (!layer) return;

    const skipAction = layer.querySelector<HTMLElement>('[data-action="skip"]');
    const nextAction = layer.querySelector<HTMLElement>('[data-action="next"]');
    const skipLabelElement = layer.querySelector<HTMLElement>("[data-action-label]");
    const hasNextEpisode = showNextEpisodeButton && !isNextEpisodeCooldown;
    const hasSkip = skipSegment !== undefined;

    layer.hidden = !hasSkip && !showNextEpisodeButton;
    if (skipAction) {
      skipAction.hidden = !hasSkip;
      skipAction.style.display = hasSkip ? "flex" : "none";
      skipAction.setAttribute("aria-disabled", String(!hasSkip));
    }
    if (skipLabelElement) skipLabelElement.textContent = `Skip ${skipLabel}`;
    if (nextAction) {
      const showNext = !player.fullscreen && showNextEpisodeButton;
      nextAction.hidden = !showNext;
      nextAction.style.display = showNext ? "flex" : "none";
      nextAction.setAttribute("aria-disabled", String(!hasNextEpisode));
      nextAction.style.pointerEvents = hasNextEpisode ? "" : "none";
      nextAction.style.opacity = hasNextEpisode ? "" : "0.5";
    }
  }, [isNextEpisodeCooldown, showNextEpisodeButton, skipLabel, skipSegment]);

  return (
    <div className="relative h-[min(100dvh,56.25vw)] min-h-0 w-full max-w-full overflow-hidden rounded-2xl border border-border/60 bg-background shadow-2xl shadow-black/40 ring-1 ring-white/5">
      <div
        ref={containerRef}
        className="artplayer-app absolute inset-0 [&_.art-video-player]:h-full [&_.art-video-player]:w-full [&_.art-video-player]:overflow-hidden [&_.art-video]:object-cover"
      />
      {(isFillerEpisode || anime4kSupported === false || anime4kActiveMode !== "off") && (
        <div className="pointer-events-none absolute left-3 top-3 z-[10002] flex flex-col items-start gap-2">
          {isFillerEpisode && (
            <Badge
              variant="secondary"
              className="h-7 rounded-md border border-warning/70 bg-background/95 px-3 text-xs font-bold text-warning shadow-md backdrop-blur-sm"
              role="status"
            >
              Filler episode
            </Badge>
          )}
          {anime4kSupported === false ? (
            <Badge
              variant="secondary"
              className="h-7 rounded-md border border-warning/70 bg-background/95 px-3 text-xs font-bold text-warning shadow-md backdrop-blur-sm"
              role="status"
            >
              Anime4K unavailable · WebGPU unsupported
            </Badge>
          ) : anime4kActiveMode !== "off" ? (
            <Badge
              variant="secondary"
              className="h-7 rounded-md border border-warning/70 bg-background/95 px-3 text-xs font-bold text-warning shadow-md backdrop-blur-sm"
              role="status"
            >
              Anime4K · {anime4kActiveMode}
            </Badge>
          ) : null}
        </div>
      )}
      {(isLoading || pendingSourceName) && (
        <div
          className="absolute inset-0 z-20 grid place-items-center bg-background/75 text-sm text-muted-foreground backdrop-blur-sm"
          role="status"
        >
          {pendingSourceName ? `Loading ${pendingSourceName}…` : "Finding a playable stream…"}
        </div>
      )}
      <div className="absolute right-3 top-3 z-[10001]">
        <Popover open={showSettings} onOpenChange={setShowSettings}>
          <PopoverTrigger
            render={
              <Button
                variant="ghost"
                size="icon"
                aria-label="Open player actions"
                className="touch-target rounded-full bg-black/55 text-white hover:bg-black/80"
              >
                <MoreHorizontal className="h-5 w-5" />
              </Button>
            }
          />
          <PopoverContent
            side="bottom"
            align="end"
            sideOffset={8}
            className="flex max-h-[70vh] w-[min(22rem,calc(100vw-2rem))] flex-col gap-4 overflow-y-auto rounded-2xl bg-neutral-950/95 p-4 text-white shadow-2xl ring-1 ring-white/10 backdrop-blur-2xl"
          >
            <p className="font-display text-sm font-medium">Player actions</p>
            {showDubToggle && (
              <div className="flex flex-col gap-2">
                <p className="text-[13px]">Language</p>
                <div className="flex rounded-xl bg-white/5 p-0.5">
                  <Button
                    variant={!isDub ? "default" : "ghost"}
                    size="sm"
                    className="flex-1 gap-1.5"
                    onClick={() => handleDubToggle(false)}
                  >
                    <Mic2 className="h-3.5 w-3.5" />
                    Sub
                  </Button>
                  <Button
                    variant={isDub ? "default" : "ghost"}
                    size="sm"
                    className="flex-1 gap-1.5"
                    onClick={() => handleDubToggle(true)}
                  >
                    <Mic2 className="h-3.5 w-3.5" />
                    Dub
                  </Button>
                </div>
              </div>
            )}
            <div className="flex flex-col gap-2">
              <p className="text-[13px]">Source</p>
              <ProviderSourceSelect
                groupedSources={groupedSources}
                selectedSource={selectedSource}
                useCustomPlayer
                autoSelected={autoProviderEnabled}
                autoResolvedSource={autoResolvedUrl}
                onNextAutoSource={() => void tryNextAutoProvider()}
                hasNextAutoSource={getNextAutoProviderUrls().length > 0}
                onSelect={(url, mode, providerParams) => {
                  onSelectProvider(url, mode, providerParams);
                  setShowSettings(false);
                }}
                onAutoSelect={() => {
                  onAutoSelectProvider();
                  setShowSettings(false);
                }}
                providerIdType={providerIdType}
                onProviderIdTypeChange={onProviderIdTypeChange}
                variant="panel"
              />
            </div>
            {content.type === "movie" && (
              <>
                <Separator className="bg-white/10" />
                <Button
                  variant="ghost"
                  size="sm"
                  className="justify-start gap-2"
                  disabled={
                    !downloadUrl ||
                    (downloadState.status === "downloading" && downloadState.phase === "muxing")
                  }
                  onClick={() => handleDownload()}
                >
                  <Download className="h-3.5 w-3.5" />
                  {downloadState.status === "downloading"
                    ? downloadState.phase === "muxing"
                      ? "Building MP4…"
                      : `Pause download${downloadProgress === null ? "" : ` · ${downloadProgress}%`}`
                    : downloadState.status === "paused"
                      ? "Resume download"
                      : "Download movie"}
                </Button>
                {downloadState.status === "error" && (
                  <p role="alert" className="px-3 text-xs text-destructive">
                    {downloadState.message}
                  </p>
                )}
              </>
            )}
            {content.type === "tv" && getEpisodeEmbedUrl && (
              <>
                <Separator className="bg-white/10" />
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={batchDownloadState.status === "downloading"}
                  className="justify-start gap-2"
                  onClick={onOpenEpisodePicker}
                >
                  <Download className="h-3.5 w-3.5" />
                  {batchDownloadState.status === "downloading" &&
                  batchDownloadState.phase === "muxing"
                    ? "Building MP4…"
                    : batchDownloadProgress === null
                      ? "Download episodes"
                      : `Downloading episodes · ${batchDownloadProgress}%`}
                </Button>
                {batchDownloadState.status === "error" && (
                  <p role="alert" className="px-3 text-xs text-destructive">
                    {batchDownloadState.message}
                  </p>
                )}
              </>
            )}
            <Separator className="bg-white/10" />
            <Button
              variant="ghost"
              size="sm"
              className="justify-start gap-2"
              onClick={() => {
                onInfoClick();
                setShowSettings(false);
              }}
            >
              <Info className="h-3.5 w-3.5" />
              Details
            </Button>
          </PopoverContent>
        </Popover>
      </div>
      {mediaError && (
        <div className="absolute inset-x-4 top-1/2 z-40 -translate-y-1/2 rounded-2xl bg-neutral-950/95 p-7 text-center text-white shadow-2xl ring-1 ring-white/10 sm:inset-x-1/4">
          <p className="text-xs text-destructive">Playback error</p>
          <p className="mt-2 font-display text-lg">Video unavailable</p>
          <p className="mt-2 text-sm text-white/55">{mediaError}</p>
          <Button onClick={() => navigate("/home")} className="mt-5 rounded-full">
            Choose another title
          </Button>
        </div>
      )}
    </div>
  );
}
