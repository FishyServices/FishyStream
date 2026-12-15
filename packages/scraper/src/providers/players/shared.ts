import { fetchProvider, isPlayableStream } from "../fetcher.ts";
import { isHttpUrl, originHeaders, resolveMedia } from "../media.ts";
import type { MediaType, Stream } from "../../types.ts";

const REQUEST_TIMEOUT_MS = 12_000;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function cleanPlayerText(value: string): string {
  return value
    .replace(/\\u0026/g, "&")
    .replace(/\\\//g, "/")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;|&#0*34;|&#x0*22;/gi, '"')
    .replace(/\\u([\da-f]{4})/gi, (_match, code: string) =>
      String.fromCharCode(Number.parseInt(code, 16))
    );
}

export function mediaCandidates(text: string, base: string): Stream[] {
  const urls = cleanPlayerText(text).match(/(?:https?:)?\/\/[^\s"'`<>\\]+/gi) ?? [];
  const streams: Stream[] = [];
  const seen = new Set<string>();
  for (const raw of urls) {
    const candidate = raw.startsWith("//") ? `https:${raw}` : raw;
    const stream = resolveMedia(candidate, base);
    if (!stream || seen.has(stream.url)) continue;
    seen.add(stream.url);
    streams.push(stream);
  }
  return streams;
}

export function unpackPackedPlayer(html: string): string {
  const packed = html.match(
    /eval\(function\(p,a,c,k,e,[dr]\)\{.*?\}\('(.*)',\s*(\d+),\s*(\d+),\s*'([^']*)'\s*\.split\('\|'\)/s
  );
  if (!packed) return html;

  let [, source, radixText, countText, keywordText] = packed;
  const radix = Number.parseInt(radixText ?? "", 10);
  let count = Number.parseInt(countText ?? "", 10);
  const keywords = (keywordText ?? "").split("|");
  if (!Number.isInteger(radix) || radix < 2 || radix > 62 || !Number.isInteger(count)) return html;

  const encode = (value: number): string => {
    if (value < radix) return value > 35 ? String.fromCharCode(value + 29) : value.toString(36);
    return `${encode(Math.floor(value / radix))}${encode(value % radix)}`;
  };
  while (count-- > 0) {
    const keyword = keywords[count];
    if (keyword)
      source = (source ?? "").replace(new RegExp(`\\b${encode(count)}\\b`, "g"), keyword);
  }
  return source || html;
}

export async function fetchPlayerPage(
  url: string,
  referer: string,
  headers: Record<string, string> = {}
): Promise<{ url: string; text: string } | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetchProvider(url, { Referer: referer, ...headers }, controller.signal);
    const text = await response.text();
    return response.ok ? { url: response.url || url, text } : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function validatePlayerMedia(
  candidate: Stream,
  referer: string,
  mediaType?: MediaType
): Promise<Stream | null> {
  const stream: Stream = {
    ...candidate,
    ...(mediaType ? { mediaType } : {}),
    headers: {
      ...originHeaders(candidate.url),
      Origin: new URL(referer).origin,
      Referer: referer
    }
  };
  return (await isPlayableStream(stream)) ? stream : null;
}

export function resolveCandidates(text: string, base: string): Stream[] {
  return mediaCandidates(text, base).filter((stream) => isHttpUrl(stream.url));
}
