import { INSECURE_TLS, isPlayableStream, resolveProvider } from "../fetcher";
import { originHeaders, resolveMedia } from "../media";
import type { Stream, StreamSourceOption } from "../../types";

const ORIGIN = "https://donghuastream.org";
const TIMEOUT_MS = 10_000;

function attribute(tag: string, name: string): string | null {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return (
    tag
      .match(new RegExp(`\\b${escaped}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"))
      ?.slice(1)
      .find(Boolean) ?? null
  );
}

function decodeHtml(value: string): string {
  return value
    .replace(/&amp;/g, "&")
    .replace(/&#0*39;/g, "'")
    .replace(/&quot;/g, '"');
}

function decodeServerValue(value: string): string | null {
  try {
    const binary = atob(value.trim());
    const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
    const decoded = new TextDecoder().decode(bytes);
    const embed = decoded.match(/<iframe\b[^>]*>/i)?.[0];
    const meta = decoded.match(/<meta\b[^>]*itemprop\s*=\s*["']embedUrl["'][^>]*>/i)?.[0];
    const raw =
      (embed && attribute(embed, "src")) ||
      (meta && attribute(meta, "content")) ||
      decoded.match(/src=["']([^"']+)["']/i)?.[1];
    if (!raw) return null;
    const url = new URL(decodeHtml(raw), ORIGIN);
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
}

async function loadServers(
  target: string
): Promise<Array<{ key: string; label: string; url: string }> | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetch(target, {
      headers: { ...originHeaders(ORIGIN), Accept: "text/html,application/xhtml+xml" },
      redirect: "follow",
      signal: controller.signal,
      ...INSECURE_TLS
    });
    if (!response.ok) return null;
    const html = await response.text();
    const servers: Array<{ key: string; label: string; url: string }> = [];
    for (const option of html.match(/<option\b[^>]*>/gi) ?? []) {
      const index = attribute(option, "data-index");
      const encoded = attribute(option, "value");
      if (index === null || !encoded) continue;
      const url = decodeServerValue(encoded);
      if (!url || servers.some((server) => server.url === url)) continue;
      servers.push({
        key: `server-${servers.length + 1}`,
        label: `Server ${servers.length + 1}`,
        url
      });
    }
    return servers;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function getDonghuaStreamSourceOptions(target: string): Promise<StreamSourceOption[]> {
  const servers = await loadServers(target);
  return servers?.map(({ key, label }) => ({ key, name: label })) ?? [];
}

async function resolveEmbed(url: string): Promise<Stream | null> {
  const embedUrl = new URL(url);
  const host = embedUrl.hostname;
  if (/\.(?:mp4|webm)$/i.test(embedUrl.pathname)) {
    const media = resolveMedia(url, url, "file");
    if (!media) return null;
    const directFile = { ...media, headers: { ...media.headers, Referer: `${ORIGIN}/` } };
    return (await isPlayableStream(directFile)) ? directFile : null;
  }
  if (/dailymotion\.com$/i.test(host)) {
    const response = await fetch(url, {
      headers: { ...originHeaders(ORIGIN) },
      redirect: "follow",
      ...INSECURE_TLS
    });
    if (!response.ok) return null;
    const html = await response.text();
    const configText = html.match(/window\.__PLAYER_CONFIG__\s*=\s*({.*?});\s*<\/script>/s)?.[1];
    let streamUrl: string | undefined;
    if (configText) {
      try {
        const config: unknown = JSON.parse(configText);
        if (typeof config === "object" && config !== null && "criticalMetadata" in config) {
          const metadata = config.criticalMetadata;
          if (typeof metadata === "object" && metadata !== null && "stream" in metadata) {
            const stream = metadata.stream;
            if (
              typeof stream === "object" &&
              stream !== null &&
              "url" in stream &&
              typeof stream.url === "string"
            )
              streamUrl = stream.url;
          }
        }
      } catch {}
    }
    streamUrl ??= html.match(/"manifestUrl":"([^"]+)"/)?.[1];
    if (!streamUrl) return null;
    const media = resolveMedia(streamUrl.replace(/\\\//g, "/"), url, "hls");
    if (!media) return null;
    const result = { ...media, headers: { Referer: "https://geo.dailymotion.com/" } };
    return (await isPlayableStream(result)) ? result : null;
  }
  if (/rumble\.com$/i.test(host)) {
    const response = await fetch(url, {
      headers: { ...originHeaders(ORIGIN) },
      redirect: "follow",
      ...INSECURE_TLS
    });
    if (!response.ok) return null;
    const html = await response.text();
    const configText = html.match(/m\.f\["([^"]+)"\]\s*=\s*({[^;]+);/)?.[2];
    const raw =
      configText?.match(/"hls":\{"url":"([^"]+)"/)?.[1] ??
      configText?.match(/"(\d+)":\{"url":"([^"]+)"/)?.[2] ??
      html.match(/"tar":\{"url":"([^"]+)"/)?.[1];
    if (!raw) return null;
    const media = resolveMedia(raw.replace(/\\\//g, "/"), url, "hls");
    if (!media) return null;
    const result = { ...media, headers: { Referer: "https://rumble.com/" } };
    return (await isPlayableStream(result)) ? result : null;
  }
  const stream = await resolveProvider(url, { Referer: `${new URL(url).origin}/` });
  if (!stream) return null;
  const result = {
    ...stream,
    headers: { ...stream.headers, Referer: `${new URL(url).origin}/` }
  };
  return (await isPlayableStream(result)) ? result : null;
}

export async function resolveDonghuaStreamSource(
  target: string,
  sourceKey: string
): Promise<Stream | null> {
  const servers = await loadServers(target);
  const server = servers?.find((item) => item.key === sourceKey);
  if (!server) return null;
  try {
    return await resolveEmbed(server.url);
  } catch {
    return null;
  }
}

export async function resolveDonghuaStream(target: string): Promise<Stream | null> {
  let pageUrl: URL;
  try {
    pageUrl = new URL(target);
  } catch {
    return null;
  }
  if (pageUrl.protocol !== "https:" || pageUrl.hostname !== "donghuastream.org" || pageUrl.port)
    return null;

  try {
    const servers = await loadServers(pageUrl.href);
    for (const { url } of servers ?? []) {
      try {
        const stream = await resolveEmbed(url);
        if (stream) {
          return {
            ...stream,
            headers: { ...originHeaders(url), ...stream.headers }
          };
        }
      } catch {}
    }
    return null;
  } catch {
    return null;
  }
}
