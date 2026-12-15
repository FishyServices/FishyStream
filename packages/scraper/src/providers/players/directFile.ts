import { resolveMedia } from "../media.ts";
import type { Stream } from "../../types.ts";
import { validatePlayerMedia } from "./shared.ts";

export async function resolveDirectFile(url: string, referer: string): Promise<Stream | null> {
  const media = resolveMedia(url, url, "file");
  return media ? validatePlayerMedia(media, referer) : null;
}
