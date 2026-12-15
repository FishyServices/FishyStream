import { isHttpUrl, resolveMedia } from "../media.ts";
import type { Stream } from "../../types.ts";
import { cleanPlayerText, fetchPlayerPage, isRecord, validatePlayerMedia } from "./shared.ts";

const QUALITY_ORDER = ["ultra", "quad", "full", "hd", "sd", "low", "lowest", "mobile"];

export async function resolveOkRu(url: string, referer: string): Promise<Stream | null> {
  const embedUrl = new URL(url);
  if (embedUrl.hostname === "m.ok.ru") embedUrl.hostname = "ok.ru";
  embedUrl.pathname = embedUrl.pathname.replace("/video/", "/videoembed/");
  const page = await fetchPlayerPage(embedUrl.href, referer, { Origin: "https://ok.ru" });
  if (!page) return null;
  const body = cleanPlayerText(page.text);

  const hlsUrl = body.match(/"hlsManifestUrl"\s*:\s*"([^"]+)"/)?.[1];
  if (hlsUrl && isHttpUrl(hlsUrl)) {
    const media = resolveMedia(hlsUrl, page.url, "hls");
    if (media) {
      const stream = await validatePlayerMedia(media, "https://ok.ru/");
      if (stream) return stream;
    }
  }

  const videosJson = body.match(/"videos"\s*:\s*(\[[^\]]*\])/s)?.[1];
  if (!videosJson) return null;
  let videos: unknown;
  try {
    videos = JSON.parse(videosJson);
  } catch {
    return null;
  }
  if (!Array.isArray(videos)) return null;
  const rank = (value: unknown) => {
    const name = isRecord(value) && typeof value.name === "string" ? value.name.toLowerCase() : "";
    const index = QUALITY_ORDER.indexOf(name);
    return index < 0 ? QUALITY_ORDER.length : index;
  };
  for (const video of [...videos].sort((a, b) => rank(a) - rank(b))) {
    if (!isRecord(video) || typeof video.url !== "string") continue;
    const media = resolveMedia(video.url, page.url, "file");
    if (!media) continue;
    const stream = await validatePlayerMedia(media, "https://ok.ru/");
    if (stream) return stream;
  }
  return null;
}
