import { fetchProvider, isPlayableStream } from "../fetcher.ts";
import { isHttpUrl, resolveMedia } from "../media.ts";
import type { Stream } from "../../types.ts";

const ORIGIN = "https://megavid.buzz";
const TIMEOUT_MS = 10_000;

function parseRequest(target: string): URL | null {
  try {
    const url = new URL(target);
    if (url.protocol !== "https:" || url.hostname !== "megavid.buzz" || url.port) return null;
    if (!/^\/+(?:ani|mal)\/\d+\/\d+\/(?:sub|dub)\/source\/?$/.test(url.pathname)) return null;
    return url;
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readTracks(value: unknown, base: string): unknown[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const seen = new Set<string>();
  const tracks: unknown[] = [];
  for (const track of value) {
    if (!isRecord(track) || track.kind !== "captions") continue;
    const candidate = typeof track.file === "string" ? track.file : null;
    if (!candidate) continue;
    let file: string;
    try {
      file = new URL(candidate, base).href;
    } catch {
      continue;
    }
    if (!isHttpUrl(file) || seen.has(file)) continue;
    seen.add(file);
    tracks.push({ file, ...(typeof track.label === "string" ? { label: track.label } : {}) });
  }
  return tracks.length ? tracks : undefined;
}

export async function resolveMegaVid(target: string): Promise<Stream | null> {
  const sourceUrl = parseRequest(target);
  if (!sourceUrl) return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetchProvider(
      sourceUrl.href,
      { Referer: `${ORIGIN}/` },
      controller.signal
    );
    if (!response.ok) return null;
    const payload: unknown = await response.json().catch(() => null);
    if (!isRecord(payload) || payload.status !== "ok" || typeof payload.source !== "string")
      return null;
    const media = resolveMedia(payload.source, response.url || sourceUrl.href, payload.type);
    if (!media) return null;
    const tracks = readTracks(payload.tracks, response.url || sourceUrl.href);
    const stream: Stream = {
      ...media,
      headers: { ...media.headers, Origin: ORIGIN, Referer: `${ORIGIN}/` },
      ...(tracks ? { tracks } : {})
    };
    return (await isPlayableStream(stream)) ? stream : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
