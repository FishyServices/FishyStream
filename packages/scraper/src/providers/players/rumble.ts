import type { Stream } from "../../types.ts";
import { fetchPlayerPage, mediaCandidates, validatePlayerMedia } from "./shared.ts";

export async function resolveRumble(url: string, referer: string): Promise<Stream | null> {
  const page = await fetchPlayerPage(url, referer);
  if (!page) return null;
  const candidates = mediaCandidates(page.text, page.url);
  const ordered = [
    ...candidates.filter((candidate) => candidate.mediaType === "hls"),
    ...candidates.filter((candidate) => candidate.mediaType === "file")
  ];
  for (const candidate of ordered) {
    const stream = await validatePlayerMedia(candidate, "https://rumble.com/");
    if (stream) return stream;
  }
  return null;
}
