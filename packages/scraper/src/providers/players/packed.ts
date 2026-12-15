import { resolveProvider } from "../fetcher.ts";
import type { Stream } from "../../types.ts";
import {
  fetchPlayerPage,
  mediaCandidates,
  unpackPackedPlayer,
  validatePlayerMedia
} from "./shared.ts";

export async function resolvePackedPlayer(url: string, referer: string): Promise<Stream | null> {
  const page = await fetchPlayerPage(url, referer);
  if (page) {
    for (const body of [page.text, unpackPackedPlayer(page.text)]) {
      for (const candidate of mediaCandidates(body, page.url)) {
        const stream = await validatePlayerMedia(candidate, `${new URL(url).origin}/`);
        if (stream) return stream;
      }
    }
  }

  const candidate = await resolveProvider(url, { Referer: referer });
  if (!candidate) return null;
  return validatePlayerMedia(candidate, `${new URL(url).origin}/`);
}
