import { fetchPlayerPage } from "./shared.ts";
import { resolveApiSources } from "./apiSources.ts";

export async function resolveUltraHdPlayer(
  url: string
): Promise<import("../../types.ts").Stream | null> {
  const referer = `${new URL(url).origin}/`;
  const page = await fetchPlayerPage(url, referer);
  if (!page) return null;
  const ajaxUrl = page.text.match(/\$\.\s*ajax\s*\(\s*\{\s*url:\s*["'](.*?)["']/)?.[1];
  if (!ajaxUrl) return null;
  return resolveApiSources(url, new URL(ajaxUrl, page.url).href, page.url);
}
