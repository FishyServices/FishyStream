import { fetchProvider, isPlayableStream } from "../../fetcher.ts";
import { isHttpUrl, originHeaders, resolveMedia } from "../../media.ts";
import type { Stream } from "../../../types.ts";

const ORIGIN = "https://zokoanime.video";
const OBFUSCATION_KEY = "otaku-embed-v1";
const TIMEOUT_MS = 10_000;

function parseRequest(target: string): URL | null {
  try {
    const url = new URL(target);
    if (url.protocol !== "https:" || url.hostname !== "zokoanime.video" || url.port) return null;
    if (!/^\/stream\/(?:ani|mal)\/\d+\/\d+\/(?:sub|dub)\/?$/.test(url.pathname)) return null;
    return url;
  } catch {
    return null;
  }
}

function decodePayload(value: string): unknown | null {
  try {
    const normalized = value.replace(/-/g, "+").replace(/_/g, "/").replace(/\s/g, "");
    const binary = atob(normalized + "=".repeat((4 - (normalized.length % 4)) % 4));
    const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
    for (let index = 0; index < bytes.length; index += 1) {
      const byte = bytes[index];
      if (byte === undefined) return null;
      bytes[index] = byte ^ OBFUSCATION_KEY.charCodeAt(index % OBFUSCATION_KEY.length);
    }
    return JSON.parse(new TextDecoder().decode(bytes)) as unknown;
  } catch {
    return null;
  }
}

function readTracks(value: unknown, base: string): unknown[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const seen = new Set<string>();
  const tracks: unknown[] = [];
  for (const item of value) {
    if (
      typeof item !== "object" ||
      item === null ||
      !("src" in item) ||
      typeof item.src !== "string"
    )
      continue;
    let file: string;
    try {
      file = new URL(item.src, base).href;
    } catch {
      continue;
    }
    if (!isHttpUrl(file) || seen.has(file)) continue;
    seen.add(file);
    const label = "label" in item && typeof item.label === "string" ? item.label : undefined;
    tracks.push({ file, ...(label ? { label } : {}) });
  }
  return tracks.length ? tracks : undefined;
}

export async function resolveZokoAnime(target: string): Promise<Stream | null> {
  const pageUrl = parseRequest(target);
  if (!pageUrl) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetchProvider(pageUrl.href, originHeaders(ORIGIN), controller.signal);
    if (!response.ok) return null;
    const html = await response.text();
    const encoded = html.match(/(?:window\.)?__P\s*=\s*["']([^"']+)["']/)?.[1];
    if (!encoded) return null;
    const payload = decodePayload(encoded);
    if (typeof payload !== "object" || payload === null || !("src" in payload)) return null;
    const source = payload.src;
    if (typeof source !== "string") return null;
    const media = resolveMedia(source, response.url || pageUrl.href, "hls");
    if (!media) return null;
    const subtitles = readTracks(
      "subtitles" in payload ? payload.subtitles : undefined,
      response.url || pageUrl.href
    );
    const stream: Stream = {
      ...media,
      headers: { ...media.headers, ...originHeaders(ORIGIN) },
      ...(subtitles ? { tracks: subtitles } : {})
    };
    return (await isPlayableStream(stream)) ? stream : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
