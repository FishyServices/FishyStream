import { resolveMedia } from "../media";
import type { Stream } from "../../types";
import { validatePlayerMedia } from "./shared";

export async function resolveDirectFile(url: string, referer: string): Promise<Stream | null> {
  const media = resolveMedia(url, url, "file");
  return media ? validatePlayerMedia(media, referer) : null;
}
