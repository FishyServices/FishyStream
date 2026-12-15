import { isHttpUrl, resolveMedia } from "../media.ts";
import type { Stream } from "../../types.ts";
import { fetchPlayerPage, isRecord, validatePlayerMedia } from "./shared.ts";

export async function resolveApiSources(
  pageUrl: string,
  apiUrl: string,
  requestReferer: string
): Promise<Stream | null> {
  const response = await fetchPlayerPage(apiUrl, requestReferer, { Accept: "application/json" });
  if (!response) return null;
  let payload: unknown;
  try {
    payload = JSON.parse(response.text);
  } catch {
    return null;
  }
  if (!isRecord(payload) || !Array.isArray(payload.sources)) return null;

  const tracks = Array.isArray(payload.tracks)
    ? payload.tracks.flatMap((track) => {
        if (!isRecord(track) || typeof track.file !== "string") return [];
        try {
          const file = new URL(track.file, response.url).href;
          return isHttpUrl(file)
            ? [{ file, ...(typeof track.label === "string" ? { label: track.label } : {}) }]
            : [];
        } catch {
          return [];
        }
      })
    : [];

  for (const item of payload.sources) {
    if (!isRecord(item) || typeof item.file !== "string") continue;
    const media = resolveMedia(item.file, response.url, item.type ?? item.mimeType);
    if (!media) continue;
    const stream: Stream = {
      ...media,
      headers: { ...media.headers, Referer: `${new URL(pageUrl).origin}/` },
      ...(tracks.length ? { tracks } : {})
    };
    const valid = await validatePlayerMedia(stream, `${new URL(pageUrl).origin}/`);
    if (valid) return valid;
  }
  return null;
}
