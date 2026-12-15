import { INSECURE_TLS } from "../fetcher.ts";
import { originHeaders } from "../media.ts";
import { resolvePlayer } from "../players/index.ts";
import type { Stream, StreamSourceOption } from "../../types.ts";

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

export async function resolveDonghuaStreamSource(
  target: string,
  sourceKey: string
): Promise<Stream | null> {
  const server = (await loadServers(target))?.find((item) => item.key === sourceKey);
  if (!server) return null;
  return resolvePlayer(server.url, `${ORIGIN}/`).catch(() => null);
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

  const servers = await loadServers(pageUrl.href);
  for (const server of servers ?? []) {
    const stream = await resolvePlayer(server.url, `${ORIGIN}/`).catch(() => null);
    if (stream) return stream;
  }
  return null;
}
