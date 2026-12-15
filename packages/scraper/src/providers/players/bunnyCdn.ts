import { resolveMedia } from "../media.ts";
import type { Stream } from "../../types.ts";
import { fetchPlayerPage, mediaCandidates, validatePlayerMedia } from "./shared.ts";

export async function resolveBunnyCdn(url: string, referer: string): Promise<Stream | null> {
  const match = url.match(/iframe\.mediadelivery\.net\/embed\/(\d+)\/([\da-f-]+)/i);
  const page = await fetchPlayerPage(url, referer);
  const candidates = page ? mediaCandidates(page.text, page.url) : [];
  if (match) {
    candidates.push({
      url: `https://video.bunnycdn.com/play/${match[1]}/${match[2]}/playlist.m3u8`,
      mediaType: "hls",
      headers: {}
    });
  }
  for (const candidate of candidates) {
    const media = resolveMedia(candidate.url, url, "hls");
    if (!media) continue;
    const stream = await validatePlayerMedia(media, `${new URL(url).origin}/`);
    if (stream) return stream;
  }
  return null;
}
