type RouteParam = string | string[] | undefined;

export interface PagesFunctionContext {
  request: Request;
  env: {
    VITE_CONVEX_SITE_URL?: string;
    CONVEX_SITE_URL?: string;
    TMDB_API_KEY?: string;
    ANIMESCHEDULE_API_TOKEN?: string;
    ANIDUB_API_KEY?: string;
  };
  params: Record<string, RouteParam>;
}

function getSegments(value: RouteParam) {
  if (Array.isArray(value)) return value.filter(Boolean);
  if (typeof value === "string") return value.split("/").filter(Boolean);
  return [];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function decodeMiruroRoot(payload: unknown): Record<string, unknown> | undefined {
  if (!isRecord(payload) || !Array.isArray(payload.nodes)) return undefined;
  const node = payload.nodes.find((entry) => isRecord(entry) && Array.isArray(entry.data));
  if (!isRecord(node) || !Array.isArray(node.data)) return undefined;
  const table = node.data;
  const resolve = (index: number, active = new Set<number>()): unknown => {
    if (index < 0 || index >= table.length || active.has(index)) return undefined;
    const raw: unknown = table[index];
    const next = new Set(active);
    next.add(index);
    if (Array.isArray(raw))
      return raw.map((entry) => (typeof entry === "number" ? resolve(entry, next) : entry));
    if (isRecord(raw))
      return Object.fromEntries(
        Object.entries(raw).map(([key, entry]) => [
          key,
          typeof entry === "number" ? resolve(entry, next) : entry
        ])
      );
    return raw;
  };
  const root = resolve(0);
  return isRecord(root) ? root : undefined;
}

const miruroPageCursors = new Map<string, Map<number, string>>();

import scraperApp from "../index.js";

export type AnimeCatalogFetcher = (requestUrl: string, tmdbApiKey: string) => Promise<unknown>;

export async function handleMiruroSearchRequest(request: Request) {
  if (request.method !== "GET") {
    return new Response("Method Not Allowed", {
      status: 405,
      headers: { Allow: "GET" }
    });
  }

  const incomingUrl = new URL(request.url);
  const rawPage = Number(incomingUrl.searchParams.get("page") ?? 1);
  const page = Number.isInteger(rawPage) && rawPage > 0 ? rawPage : 1;
  const filters: Record<string, string | null> = {
    q: incomingUrl.searchParams.get("q"),
    genres: incomingUrl.searchParams.get("genres") ?? incomingUrl.searchParams.get("genre"),
    tags: incomingUrl.searchParams.get("tags") ?? incomingUrl.searchParams.get("tag"),
    format:
      incomingUrl.searchParams.get("format") ??
      (incomingUrl.searchParams.get("media") === "movie"
        ? "MOVIE"
        : incomingUrl.searchParams.get("media") === "tv"
          ? "TV"
          : null),
    status: incomingUrl.searchParams.get("status"),
    source: incomingUrl.searchParams.get("source"),
    season: incomingUrl.searchParams.get("season"),
    country: incomingUrl.searchParams.get("country"),
    tracks: incomingUrl.searchParams.get("tracks"),
    yearFrom: incomingUrl.searchParams.get("yearFrom") ?? incomingUrl.searchParams.get("year"),
    yearTo: incomingUrl.searchParams.get("yearTo") ?? incomingUrl.searchParams.get("year"),
    minScore: incomingUrl.searchParams.get("minScore"),
    maxScore: incomingUrl.searchParams.get("maxScore"),
    studios: incomingUrl.searchParams.get("studios"),
    staff: incomingUrl.searchParams.get("staff"),
    characters: incomingUrl.searchParams.get("characters"),
    limit: incomingUrl.searchParams.get("limit")
  };
  const sort = incomingUrl.searchParams.get("sort");
  if (sort && sort !== "popular") {
    filters.sort =
      sort === "newest" ? "-season_year" : sort === "oldest" ? "season_year" : "-score";
  }
  const adult = incomingUrl.searchParams.get("adult");
  const cacheUrl = new URL(incomingUrl);
  cacheUrl.searchParams.delete("page");
  cacheUrl.searchParams.delete("cursor");
  const cacheKey = cacheUrl.searchParams.toString();
  let pageCursors = miruroPageCursors.get(cacheKey);
  if (!pageCursors) {
    pageCursors = new Map([[1, ""]]);
    miruroPageCursors.set(cacheKey, pageCursors);
    if (miruroPageCursors.size > 200) {
      const oldest = miruroPageCursors.keys().next().value;
      if (oldest) miruroPageCursors.delete(oldest);
    }
  }
  const fetchPage = async (cursor: string) => {
    const upstreamUrl = new URL("https://miruro.to/search/__data.json");
    upstreamUrl.searchParams.set("mode", "anime");
    upstreamUrl.searchParams.set("x-sveltekit-invalidated", "01");
    for (const [key, value] of Object.entries(filters)) {
      if (value) upstreamUrl.searchParams.set(key, value);
    }
    if (cursor) upstreamUrl.searchParams.set("cursor", cursor);
    const upstream = await fetch(upstreamUrl, {
      headers: {
        Accept: "application/json",
        Referer: "https://miruro.to/search",
        Cookie: `miruro-adult-search=${adult === "true" || adult === "1"}; miruro-title-lang=english`
      },
      signal: request.signal
    });
    if (!upstream.ok) throw new Error(`Miruro search failed (${upstream.status})`);
    const root = decodeMiruroRoot(await upstream.json());
    if (!root || !Array.isArray(root.items)) throw new Error("Invalid Miruro search response");
    return root;
  };

  try {
    let cursor = pageCursors.get(1) ?? "";
    for (let currentPage = 1; currentPage < page; currentPage += 1) {
      const knownCursor = pageCursors.get(currentPage + 1);
      if (knownCursor !== undefined) {
        cursor = knownCursor;
        continue;
      }
      const previousPage = await fetchPage(cursor);
      if (typeof previousPage.nextCursor !== "string" || !previousPage.nextCursor) break;
      cursor = previousPage.nextCursor;
      pageCursors.set(currentPage + 1, cursor);
    }
    const root = await fetchPage(cursor);
    if (!Array.isArray(root.items))
      return Response.json({ message: "Miruro search has no results" }, { status: 502 });
    if (typeof root.nextCursor === "string" && root.nextCursor)
      pageCursors.set(page + 1, root.nextCursor);
    const genre = incomingUrl.searchParams.get("genre");
    const items = root.items.flatMap((raw): Array<Record<string, unknown>> => {
      if (!isRecord(raw) || !isRecord(raw.external_ids) || !isRecord(raw.title)) return [];
      const movieIds = raw.external_ids.tmdb_movie;
      const tvIds = raw.external_ids.tmdb_tv;
      const tmdbMovieId = Array.isArray(movieIds)
        ? movieIds.find((id) => typeof id === "string" && /^\d+$/.test(id))
        : undefined;
      const tmdbTvId = Array.isArray(tvIds)
        ? tvIds.find((id) => typeof id === "string" && /^\d+$/.test(id))
        : undefined;
      const title = [raw.title.english, raw.title.romaji, raw.title.native].find(
        (value): value is string => typeof value === "string" && value.length > 0
      );
      const posterUrl = [raw.cover_url, raw.banner_url, raw.background_url].find(
        (value): value is string => typeof value === "string" && value.length > 0
      );
      if (!title || !posterUrl) return [];
      const year = typeof raw.season_year === "number" ? raw.season_year : raw.year;
      return [
        {
          catalogId: typeof raw.id === "string" ? raw.id : title,
          tmdbId: tmdbMovieId ?? tmdbTvId,
          type: tmdbMovieId || (!tmdbTvId && raw.format === "MOVIE") ? "movie" : "tv",
          title,
          year: typeof year === "number" ? year : 0,
          posterUrl,
          voteAverage: typeof raw.average_score === "number" ? raw.average_score / 10 : undefined,
          genre: ["Animation", ...(genre ? [genre] : [])],
          new: false
        }
      ];
    });
    return Response.json(
      {
        items,
        totalPages: typeof root.nextCursor === "string" && root.nextCursor ? page + 1 : page,
        totalResults: typeof root.totalCount === "number" ? root.totalCount : items.length,
        hasMore: root.hasMore === true,
        nextCursor: undefined
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch {
    return new Response(JSON.stringify({ message: "Miruro search is unavailable" }), {
      status: 502,
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store" }
    });
  }
}

export async function handleApiRequest(
  context: PagesFunctionContext,
  fetchAnimeCatalog: AnimeCatalogFetcher
) {
  const { request, env, params } = context;
  const path = getSegments(params.path);
  const subpath = path.join("/");

  if (
    subpath === "scrape" ||
    subpath.startsWith("scrape/") ||
    subpath === "m3u8-proxy" ||
    subpath === "media-proxy" ||
    subpath === "subtitle-proxy" ||
    subpath === "ts-proxy" ||
    subpath.startsWith("download/")
  ) {
    return scraperApp.fetch(request, env, context as any);
  }

  if (subpath === "imdb") {
    if (request.method !== "POST") {
      return new Response("Method Not Allowed", {
        status: 405,
        headers: { Allow: "POST" }
      });
    }

    return fetch("https://api.graphql.imdb.com/", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "https://www.imdb.com",
        Referer: "https://www.imdb.com/",
        "User-Agent": request.headers.get("User-Agent") ?? "FishyStream/1.0"
      },
      body: request.body
    });
  }

  if (subpath === "anime") {
    if (request.method !== "GET") {
      return new Response(JSON.stringify({ message: "Method Not Allowed" }), {
        status: 405,
        headers: { Allow: "GET", "Content-Type": "application/json" }
      });
    }
    if (new URL(request.url).searchParams.get("backend") === "miruro") {
      return handleMiruroSearchRequest(request);
    }
    const backend = new URL(request.url).searchParams.get("backend");
    if (!env.TMDB_API_KEY && backend !== "anilist") {
      return new Response(JSON.stringify({ message: "TMDB_API_KEY is not configured" }), {
        status: 500,
        headers: { "Content-Type": "application/json" }
      });
    }
    try {
      const result = await fetchAnimeCatalog(request.url, env.TMDB_API_KEY ?? "");
      return new Response(JSON.stringify(result), {
        headers: {
          "Content-Type": "application/json",
          "Cache-Control": "public, s-maxage=600, stale-while-revalidate=3600"
        }
      });
    } catch (error) {
      return new Response(
        JSON.stringify({
          message: error instanceof Error ? error.message : "Anime catalog failed"
        }),
        { status: 502, headers: { "Content-Type": "application/json" } }
      );
    }
  }

  const siteUrl = env.VITE_CONVEX_SITE_URL ?? env.CONVEX_SITE_URL ?? "";
  if (!siteUrl) {
    return new Response(
      JSON.stringify({
        success: false,
        message: "Server misconfiguration: VITE_CONVEX_SITE_URL or CONVEX_SITE_URL is not set."
      }),
      { status: 500, headers: { "Content-Type": "application/json" } }
    );
  }

  const base = siteUrl.replace(/\/$/, "");
  const url = new URL(request.url);
  const target = `${base}/api/${subpath}${url.search}`;

  return fetch(
    new Request(target, {
      method: request.method,
      headers: request.headers,
      body: request.method !== "GET" && request.method !== "HEAD" ? request.body : undefined
    })
  );
}
