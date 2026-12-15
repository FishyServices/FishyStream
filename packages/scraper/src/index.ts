import { Hono } from "hono";
import { cors } from "hono/cors";
import {
  getSourceOptionsWithProviders,
  resolveFirstWorkingWithProviders,
  resolveSourceWithProviders,
  resolveWithProviders
} from "./providers/catalog.ts";
import { registerProxyRoutes } from "./proxy/routes.ts";
import type { ScrapeBindings } from "./types.ts";

const app = new Hono<{ Bindings: ScrapeBindings }>();

app.use("/*", cors());

function proxiedTracks(
  tracks: unknown,
  base: string,
  stream: Awaited<ReturnType<typeof resolveWithProviders>>
): unknown {
  if (!Array.isArray(tracks)) return tracks ?? null;
  const streamHeaders = { ...(stream?.headers ?? {}) };
  if (!streamHeaders.Referer && !streamHeaders.referer && stream?.url) {
    try {
      streamHeaders.Referer = `${new URL(stream.url).origin}/`;
    } catch {}
  }
  return tracks.map((track) => {
    if (typeof track !== "object" || track === null || !("file" in track)) return track;
    const file = track.file;
    if (typeof file !== "string") return track;
    try {
      const url = new URL(file);
      if (url.protocol !== "https:" || url.port || url.username || url.password) return track;
      const proxyUrl = new URL(`${base}/api/subtitle-proxy`);
      proxyUrl.searchParams.set("url", url.href);
      const trackHeaders =
        "headers" in track && typeof track.headers === "object" && track.headers !== null
          ? (track.headers as Record<string, string>)
          : {};
      const headers = { ...streamHeaders, ...trackHeaders };
      if (Object.keys(headers).length > 0)
        proxyUrl.searchParams.set("headers", JSON.stringify(headers));
      return { ...track, file: proxyUrl.href };
    } catch {
      return track;
    }
  });
}

function proxiedStream(
  stream: Awaited<ReturnType<typeof resolveWithProviders>>,
  host: string | undefined
) {
  if (!stream) return null;
  const base = `${host?.includes("localhost") ? "http" : "https"}://${host ?? "localhost:4000"}`;
  const endpoint = stream.mediaType === "hls" ? "/api/m3u8-proxy" : "/api/media-proxy";
  return {
    name: stream.name ?? "Stream",
    sourceKey: stream.sourceKey,
    streamUrl: `${base}${endpoint}?url=${encodeURIComponent(stream.url)}&headers=${encodeURIComponent(JSON.stringify(stream.headers))}`,
    mediaType: stream.mediaType,
    tracks: proxiedTracks(stream.tracks, base, stream),
    intro: stream.intro ?? null,
    outro: stream.outro ?? null
  };
}

app.get("/api/scrape/source", async (c) => {
  const target = c.req.query("url");
  if (!target) return c.json({ error: "Missing url parameter" }, 400);
  const sourceKey = c.req.query("source");
  if (!sourceKey) return c.json({ error: "Missing source parameter" }, 400);
  try {
    const stream = await resolveSourceWithProviders(target, sourceKey);
    if (!stream) return c.json({ error: "Could not find a playable stream for this source" }, 404);
    return c.json(proxiedStream(stream, c.req.header("host")));
  } catch (error) {
    return c.json({ error: error instanceof Error ? error.message : "Scraping failed" }, 502);
  }
});

app.get("/api/scrape", async (c) => {
  const target = c.req.query("url");
  if (!target) return c.json({ error: "Missing url parameter" }, 400);
  try {
    const stream = await resolveWithProviders(target);
    if (!stream) return c.json({ error: "Could not find a playable stream" }, 404);
    const sourceOptions = await getSourceOptionsWithProviders(target);
    return c.json({
      ...proxiedStream(stream, c.req.header("host")),
      sourceOptions
    });
  } catch (error) {
    return c.json({ error: error instanceof Error ? error.message : "Scraping failed" }, 502);
  }
});

app.post("/api/scrape/auto", async (c) => {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "Expected a JSON body with candidate urls" }, 400);
  }
  if (
    typeof body !== "object" ||
    body === null ||
    !("urls" in body) ||
    !Array.isArray(body.urls) ||
    body.urls.length === 0 ||
    body.urls.length > 50 ||
    !body.urls.every((url) => typeof url === "string")
  ) {
    return c.json({ error: "Expected between 1 and 50 candidate urls" }, 400);
  }

  try {
    const result = await resolveFirstWorkingWithProviders(body.urls);
    if (!result) return c.json({ error: "Could not find a playable stream" }, 404);
    return c.json({
      ...proxiedStream(result.stream, c.req.header("host")),
      sourceOptions: result.sourceOptions,
      resolvedUrl: result.target
    });
  } catch (error) {
    return c.json({ error: error instanceof Error ? error.message : "Scraping failed" }, 502);
  }
});

registerProxyRoutes(app);

export default app;
