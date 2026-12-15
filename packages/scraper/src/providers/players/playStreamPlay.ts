import { resolveApiSources } from "./apiSources.ts";
import { fetchPlayerPage, unpackPackedPlayer } from "./shared.ts";

export async function resolvePlayStreamPlayPlayer(
  url: string
): Promise<import("../../types.ts").Stream | null> {
  const referer = `${new URL(url).origin}/`;
  const page = await fetchPlayerPage(url, referer);
  if (!page) return null;
  const script = unpackPackedPlayer(page.text);
  const token = script.match(/kaken\s*=\s*["'](.*?)["']/)?.[1];
  if (!token) return null;
  const apiUrl = new URL(`/api/?${token}`, new URL(url).origin).href;
  return resolveApiSources(url, apiUrl, page.url);
}
