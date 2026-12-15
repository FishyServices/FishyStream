import { resolveMedia } from "../media.ts";
import type { Stream } from "../../types.ts";
import { cleanPlayerText, fetchPlayerPage, isRecord, validatePlayerMedia } from "./shared.ts";

export async function resolveDailymotion(url: string, referer: string): Promise<Stream | null> {
  const videoId =
    url.match(/[?&]video=([kx][\w]+)/i)?.[1] ??
    url.match(/\/(?:embed\/|player\/)?video\/([kx][\w]+)/i)?.[1];
  if (!videoId) return null;

  const embedUrl = `https://www.dailymotion.com/embed/video/${videoId}`;
  const metadataUrl = `https://www.dailymotion.com/player/metadata/video/${videoId}`;
  const metadata = await fetchPlayerPage(metadataUrl, embedUrl, { Accept: "application/json" });
  if (metadata) {
    try {
      const payload: unknown = JSON.parse(metadata.text);
      if (
        isRecord(payload) &&
        isRecord(payload.qualities) &&
        Array.isArray(payload.qualities.auto)
      ) {
        for (const item of payload.qualities.auto) {
          if (!isRecord(item) || typeof item.url !== "string") continue;
          const media = resolveMedia(item.url, metadataUrl, "hls");
          if (media) {
            const stream = await validatePlayerMedia(media, "https://www.dailymotion.com/");
            if (stream) return stream;
          }
        }
      }
    } catch {}
  }

  const page = await fetchPlayerPage(url, referer);
  const config = page?.text.match(/window\.__PLAYER_CONFIG__\s*=\s*({.*?});\s*<\/script>/s)?.[1];
  if (!config || !page) return null;
  try {
    const payload: unknown = JSON.parse(cleanPlayerText(config));
    const metadataValue =
      isRecord(payload) && isRecord(payload.criticalMetadata) ? payload.criticalMetadata : null;
    const source =
      metadataValue && isRecord(metadataValue.stream) ? metadataValue.stream.url : null;
    if (typeof source !== "string") return null;
    const media = resolveMedia(source, page.url, "hls");
    return media ? validatePlayerMedia(media, "https://geo.dailymotion.com/") : null;
  } catch {
    return null;
  }
}
