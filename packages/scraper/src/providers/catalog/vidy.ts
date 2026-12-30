import { resolveMedia } from "../media.ts";
import type { Stream, StreamHeaders, StreamSourceOption } from "../../types.ts";

const PLAYER_ORIGIN = "https://www.vidy.st";
const API_ORIGIN = "https://api.wecollege.net";
const TMDB_API = "https://api.themoviedb.org/3";
const TMDB_API_KEY = "84259f99204eeb7d45c7e3d8e36c6123";
const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const TIMEOUT_MS = 10_000;
const MAX_PLAYER_SCRIPTS = 40;
const GOLDEN_RATIO = 2_654_435_769;
const playerCitiesCache = new Map<string, { cities: string[]; expiresAt: number }>();
const log = (...args: unknown[]) => console.log("[vidy]", ...args);

type Request = {
  kind: "movie" | "tv" | "anime";
  id: string;
  season?: string;
  episode?: string;
  dub?: boolean;
  pageUrl: string;
};

type TitleDetails = {
  title: string;
  year: number;
  imdbId: string;
  totalSeasons?: number;
};

type CatalogRequest = Omit<Request, "kind"> & { kind: "movie" | "tv" };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseRequest(target: string): Request | null {
  try {
    const url = new URL(target);
    if (url.protocol !== "https:" || url.hostname !== "www.vidy.st" || url.port) return null;
    const parts = url.pathname.split("/").filter(Boolean);
    const [kind, id, season, episode] = parts;
    if (!id || !/^\d+$/.test(id)) return null;
    if (kind === "anime" && parts.length === 3 && season && /^\d+$/.test(season)) {
      return {
        kind,
        id,
        episode: season,
        dub: url.searchParams.get("dub") === "true",
        pageUrl: url.href
      };
    }
    if (kind === "movie" && parts.length === 2) return { kind, id, pageUrl: url.href };
    if (
      kind === "tv" &&
      parts.length === 4 &&
      season &&
      episode &&
      /^\d+$/.test(season) &&
      /^\d+$/.test(episode)
    ) {
      return { kind, id, season, episode, pageUrl: url.href };
    }
    return null;
  } catch {
    return null;
  }
}

async function fetchText(
  url: string,
  referer: string
): Promise<{ response: Response; text: string } | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      headers: {
        "User-Agent": USER_AGENT,
        Accept: "application/json, text/plain, */*",
        Origin: PLAYER_ORIGIN,
        Referer: referer
      },
      signal: controller.signal
    });
    return { response, text: await response.text() };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchJson(url: string, referer: string): Promise<unknown | null> {
  const result = await fetchText(url, referer);
  if (!result?.response.ok) return null;
  try {
    return JSON.parse(result.text);
  } catch {
    return null;
  }
}

async function readPlayerScripts(pageUrl: string): Promise<string[]> {
  const page = await fetchText(pageUrl, pageUrl);
  if (!page?.response.ok) return [];

  const queue: string[] = [];
  const inlineScripts = [...page.text.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)]
    .map((match) => match[1] ?? "")
    .filter(Boolean);
  for (const match of page.text.matchAll(/<script\b[^>]*\bsrc=["']([^"']+)["']/gi)) {
    try {
      const url = new URL(match[1]!, pageUrl);
      if (url.origin === PLAYER_ORIGIN && url.pathname.endsWith(".js")) queue.push(url.href);
    } catch {
      continue;
    }
  }

  const buildId = page.text.match(/\/_next\/static\/([^/]+)\/_buildManifest\.js/)?.[1];
  if (buildId) queue.push(`${PLAYER_ORIGIN}/_next/static/${buildId}/_buildManifest.js`);

  const scripts = [...inlineScripts];
  const visited = new Set<string>();
  for (let index = 0; index < queue.length && visited.size < MAX_PLAYER_SCRIPTS; index += 1) {
    const scriptUrl = queue[index]!;
    if (visited.has(scriptUrl)) continue;
    visited.add(scriptUrl);
    const result = await fetchText(scriptUrl, pageUrl);
    if (!result?.response.ok) continue;
    scripts.push(result.text);

    for (const match of result.text.matchAll(/(\d+)===[\w$]+\?["']([^"']+\.js)["']/g)) {
      if (!result.text.includes(`.e(${match[1]})`)) continue;
      const chunkPath = match[2]!.startsWith("static/") ? `/_next/${match[2]}` : match[2]!;
      const chunkUrl = new URL(chunkPath, PLAYER_ORIGIN).href;
      if (!visited.has(chunkUrl)) queue.push(chunkUrl);
    }

    for (const match of result.text.matchAll(/(?:\.e|\.\w+\.e)\((\d+)\)/g)) {
      const chunkId = match[1]!;
      const runtimeMap = scripts.join("\n");
      const mapping = runtimeMap.match(new RegExp(`${chunkId}===[\\w$]+\\?["']([^"']+\\.js)["']`));
      if (!mapping) continue;
      const chunkPath = mapping[1]!.startsWith("static/") ? `/_next/${mapping[1]}` : mapping[1]!;
      const chunkUrl = new URL(chunkPath, PLAYER_ORIGIN).href;
      if (!visited.has(chunkUrl)) queue.push(chunkUrl);
    }
  }
  return scripts;
}

async function discoverSourceCities(pageUrl: string): Promise<string[]> {
  const cached = playerCitiesCache.get(pageUrl);
  if (cached && cached.expiresAt > Date.now()) return cached.cities;
  const scripts = await readPlayerScripts(pageUrl);
  const cities = new Set<string>();
  for (const script of scripts) {
    for (const match of script.matchAll(/["'`]\/([a-z]+)\/sources["'`]/g)) cities.add(match[1]!);
  }
  const discovered = [...cities];
  playerCitiesCache.set(pageUrl, { cities: discovered, expiresAt: Date.now() + 60_000 });
  return discovered;
}

export async function getVidySourceOptions(target: string): Promise<StreamSourceOption[]> {
  const request = parseRequest(target);
  if (!request) {
    log("could not parse player URL for source options:", target);
    return [];
  }
  if (request.kind === "anime") {
    const response = await fetchVidyAnime(request);
    if (!response) return [];
    const sources = readVidyAnimeSources(response);
    return [...new Set(sources.map((source) => source.server).filter(Boolean))].map((server) => ({
      key: server,
      name: server
    }));
  }
  const cities = await discoverSourceCities(request.pageUrl);
  log("available source cities:", cities);
  return cities.map((city) => ({
    key: city,
    name: city[0]!.toUpperCase() + city.slice(1)
  }));
}

function normalizedTitle(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

async function fetchVidyAnime(request: Request): Promise<unknown | null> {
  const catalogRequest = await mapAnimeRequest(request);
  if (!catalogRequest) return null;
  const details = await getTitleDetails(catalogRequest);
  if (!details) return null;
  const searchUrl = new URL("/api/search", "https://anime.vidy.st");
  searchUrl.searchParams.set("keyword", details.title);
  searchUrl.searchParams.set("page", "1");
  const search = await fetchJson(searchUrl.href, `${PLAYER_ORIGIN}/`);
  if (!isRecord(search) || !isRecord(search.results) || !Array.isArray(search.results.data))
    return null;
  const title = normalizedTitle(details.title);
  const match = search.results.data.find(
    (item) =>
      isRecord(item) &&
      [item.title, item.japaneseTitle].some(
        (name) => typeof name === "string" && normalizedTitle(name) === title
      )
  );
  if (!isRecord(match) || typeof match.slug !== "string") return null;
  const providerId = match.slug.replace(/\/ep-\d+\/?$/, "");
  if (!providerId || providerId === match.slug) return null;
  const sourcesUrl = new URL("/anikoto/sources-id", API_ORIGIN);
  sourcesUrl.searchParams.set("providerId", providerId);
  sourcesUrl.searchParams.set("episodeId", request.episode ?? "1");
  sourcesUrl.searchParams.set("dub", String(request.dub === true));
  return fetchJson(sourcesUrl.href, `${PLAYER_ORIGIN}/`);
}

function readVidyAnimeSources(
  payload: unknown
): Array<Record<string, unknown> & { server: string }> {
  if (
    !isRecord(payload) ||
    !isRecord(payload.mediaSources) ||
    !Array.isArray(payload.mediaSources.sources)
  )
    return [];
  return payload.mediaSources.sources.filter(
    (item): item is Record<string, unknown> & { server: string } =>
      isRecord(item) && typeof item.server === "string" && typeof item.url === "string"
  );
}

function readTitleDetails(value: unknown, kind: CatalogRequest["kind"]): TitleDetails | null {
  if (!isRecord(value)) return null;
  const title = kind === "movie" ? value.title : value.name;
  const date = kind === "movie" ? value.release_date : value.first_air_date;
  const externalIds = value.external_ids;
  if (typeof title !== "string" || typeof date !== "string" || !isRecord(externalIds)) return null;
  const year = Number(date.slice(0, 4));
  if (!Number.isInteger(year) || year <= 0) return null;
  return {
    title,
    year,
    imdbId: typeof externalIds.imdb_id === "string" ? externalIds.imdb_id : "",
    ...(typeof value.number_of_seasons === "number"
      ? { totalSeasons: value.number_of_seasons }
      : {})
  };
}

async function getTitleDetails(request: CatalogRequest): Promise<TitleDetails | null> {
  const url = new URL(`${TMDB_API}/${request.kind}/${request.id}`);
  url.searchParams.set("api_key", TMDB_API_KEY);
  url.searchParams.set("append_to_response", "external_ids");
  return readTitleDetails(await fetchJson(url.href, `${PLAYER_ORIGIN}/`), request.kind);
}

async function mapAnimeRequest(request: Request): Promise<CatalogRequest | null> {
  if (request.kind !== "anime") {
    return {
      kind: request.kind,
      id: request.id,
      season: request.season,
      episode: request.episode,
      pageUrl: request.pageUrl
    };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetch("https://graphql.anilist.co", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: PLAYER_ORIGIN },
      body: JSON.stringify({
        query:
          "query ($id: Int) { Media(id: $id, type: ANIME) { title { english romaji } startDate { year } } }",
        variables: { id: Number(request.id) }
      }),
      signal: controller.signal
    });
    if (!response.ok) return null;
    const payload: unknown = await response.json();
    if (!isRecord(payload) || !isRecord(payload.data) || !isRecord(payload.data.Media)) return null;
    const media = payload.data.Media;
    const titles = media.title;
    if (!isRecord(titles)) return null;
    const title = typeof titles.english === "string" ? titles.english : titles.romaji;
    if (typeof title !== "string" || !title) return null;
    const year =
      isRecord(media.startDate) && typeof media.startDate.year === "number"
        ? media.startDate.year
        : undefined;
    const searchUrl = new URL(`${TMDB_API}/search/tv`);
    searchUrl.searchParams.set("api_key", TMDB_API_KEY);
    searchUrl.searchParams.set("query", title);
    if (year) searchUrl.searchParams.set("first_air_date_year", String(year));
    const searchPayload = await fetchJson(searchUrl.href, request.pageUrl);
    if (!isRecord(searchPayload) || !Array.isArray(searchPayload.results)) return null;
    const normalizedTitle = title.toLocaleLowerCase();
    const match =
      searchPayload.results.find(
        (result) =>
          isRecord(result) &&
          [result.name, result.original_name].some(
            (candidate) =>
              typeof candidate === "string" && candidate.toLocaleLowerCase() === normalizedTitle
          )
      ) ?? searchPayload.results.find(isRecord);
    if (!isRecord(match) || typeof match.id !== "number") return null;
    return {
      kind: "tv",
      id: String(match.id),
      season: "1",
      episode: request.episode,
      pageUrl: request.pageUrl
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function rotateLeft(value: number, shift: number): number {
  const amount = shift & 31;
  const word = value >>> 0;
  return amount === 0 ? word : ((word << amount) | (word >>> (32 - amount))) >>> 0;
}

function mix(value: number): number {
  let word = value >>> 0;
  word ^= word >>> 16;
  word = Math.imul(word, 2_246_822_507) >>> 0;
  word ^= word >>> 13;
  word = Math.imul(word, 3_266_489_909) >>> 0;
  return (word ^ (word >>> 16)) >>> 0;
}

function makeKeyStream(seed: string, mediaId: number, length: number): Uint8Array<ArrayBuffer> {
  const state: (number | undefined)[] = Array(61);
  let hash = 2_166_136_261;
  for (const character of seed) hash = Math.imul(hash ^ character.charCodeAt(0), 16_777_619) >>> 0;

  let stateSeed = mix(mix(hash) ^ mix((mediaId >>> 0) ^ GOLDEN_RATIO));
  for (let index = 0; index < 8; index += 1) {
    const slot = stateSeed % 61;
    stateSeed = rotateLeft((stateSeed + GOLDEN_RATIO) >>> 0, 7 + (7 & index));
    state[slot] = (stateSeed ^ mix(stateSeed)) >>> 0;
    stateSeed = mix((stateSeed + slot) >>> 0);
  }

  let accumulator = mix(2_779_096_485 ^ stateSeed);
  const output = new Uint8Array(length);
  let offset = 0;
  let counter = 0;
  while (offset < length) {
    const slot = accumulator % 61;
    const present = slot in state;
    const slotValue = state[slot] ?? 0;
    const mixedSlot = (slotValue ^ Math.imul(GOLDEN_RATIO, counter + 1)) >>> 0;
    const word =
      ((accumulator ^ mixedSlot) | (accumulator & mixedSlot & (present ? 0xffff_ffff : 0))) >>> 0;
    const rotated =
      rotateLeft((word + accumulator) >>> 0, slot) ^ rotateLeft(accumulator, Math.imul(slot, 7));
    accumulator = mix((rotated + GOLDEN_RATIO) >>> 0);
    state[slot] = accumulator;
    for (let shift = 0; shift < 32 && offset < length; shift += 8) {
      output[offset] = (accumulator >>> shift) & 0xff;
      offset += 1;
    }
    counter += 1;
  }
  return output;
}

function decodeSources(ciphertext: string, seed: string, mediaId: number): string | null {
  try {
    const normalized = ciphertext.replace(/-/g, "+").replace(/_/g, "/");
    const binary = atob(normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "="));
    const encrypted = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1)
      encrypted[index] = binary.charCodeAt(index);
    const keyStream = makeKeyStream(seed, mediaId, encrypted.length);
    const plaintext = new Uint8Array(encrypted.length);
    for (let index = 0; index < encrypted.length; index += 1) {
      plaintext[index] = encrypted[index]! ^ keyStream[index]!;
    }
    if (
      plaintext.length < 4 ||
      plaintext[0] !== 109 ||
      plaintext[1] !== 118 ||
      plaintext[2] !== 109 ||
      plaintext[3] !== 49
    ) {
      return null;
    }
    return new TextDecoder().decode(plaintext.subarray(4));
  } catch {
    return null;
  }
}

function sourceUrl(request: Request, details: TitleDetails, seed: string, city: string): string {
  const url = new URL(`/${city}/sources`, API_ORIGIN);
  url.searchParams.set("title", details.title);
  url.searchParams.set("mediaType", request.kind);
  url.searchParams.set("year", String(details.year));
  if (details.totalSeasons !== undefined)
    url.searchParams.set("totalSeasons", String(details.totalSeasons));
  if (request.episode) url.searchParams.set("episodeId", request.episode);
  if (request.season) url.searchParams.set("seasonId", request.season);
  url.searchParams.set("tmdbId", request.id);
  if (details.imdbId) url.searchParams.set("imdbId", details.imdbId);
  url.searchParams.set("enc", "2");
  url.searchParams.set("seed", seed);
  return url.href;
}

function readTracks(value: unknown): unknown[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const seen = new Set<string>();
  const tracks = value.flatMap((item) => {
    if (!isRecord(item)) return [];
    const file = typeof item.url === "string" ? item.url : item.file;
    if (typeof file !== "string") return [];
    let absolute: string;
    try {
      absolute = new URL(file, API_ORIGIN).href;
    } catch {
      return [];
    }
    if (!/^https?:$/.test(new URL(absolute).protocol) || seen.has(absolute)) return [];
    seen.add(absolute);
    const label =
      typeof item.label === "string"
        ? item.label
        : typeof item.lang === "string"
          ? item.lang
          : undefined;
    return [{ file: absolute, ...(label ? { label } : {}) }];
  });
  return tracks.length > 0 ? tracks : undefined;
}

async function probe(stream: Stream): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  const headers: StreamHeaders = { ...stream.headers };
  if (stream.mediaType === "file") headers.Range = "bytes=0-1023";
  try {
    const response = await fetch(stream.url, {
      headers: { "User-Agent": USER_AGENT, ...headers },
      signal: controller.signal
    });
    if (!response.ok && response.status !== 206) {
      log(`source probe returned HTTP ${response.status} from ${new URL(stream.url).hostname}`);
      return false;
    }
    if (stream.mediaType === "hls") {
      const body = (await response.text()).replace(/^\uFEFF/, "").trimStart();
      const valid = body.startsWith("#EXTM3U");
      if (!valid) log(`source probe from ${new URL(stream.url).hostname} was not an HLS playlist`);
      return valid;
    }
    const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
    await response.body?.cancel().catch(() => undefined);
    return (
      (response.status === 200 || response.status === 206) &&
      !/text\/|html|json|xml/.test(contentType)
    );
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

async function resolveVidySourceInternal(
  target: string,
  selectedSourceKey?: string
): Promise<Stream | null> {
  const parsed = parseRequest(target);
  if (!parsed) {
    log("could not parse player URL:", target);
    return null;
  }
  log("resolving", {
    kind: parsed.kind,
    id: parsed.id,
    season: parsed.season,
    episode: parsed.episode
  });
  if (parsed.kind === "anime") {
    const payload = await fetchVidyAnime(parsed);
    if (!payload) return null;
    const sources = readVidyAnimeSources(payload);
    const wantedLanguage = parsed.dub ? /dub/i : /sub/i;
    const tracks =
      isRecord(payload) && isRecord(payload.mediaSources)
        ? readTracks(payload.mediaSources.subtitles)
        : undefined;
    const details = isRecord(payload) && isRecord(payload.details) ? payload.details : undefined;
    const headers: StreamHeaders = { Origin: PLAYER_ORIGIN, Referer: `${PLAYER_ORIGIN}/` };
    for (const source of sources) {
      if (selectedSourceKey && selectedSourceKey !== source.server) continue;
      if (typeof source.quality === "string" && !wantedLanguage.test(source.quality)) continue;
      const media = resolveMedia(source.url, API_ORIGIN, "hls");
      if (!media) continue;
      const stream: Stream = {
        ...media,
        sourceKey: source.server,
        name:
          typeof source.quality === "string"
            ? `${source.server} · ${source.quality}`
            : source.server,
        headers,
        ...(tracks ? { tracks } : {}),
        ...(details ? { intro: details.intro, outro: details.outro } : {})
      };
      if (await probe(stream)) return stream;
    }
    return null;
  }
  const request = await mapAnimeRequest(parsed);
  if (!request) {
    log("could not map anime request to a catalog title");
    return null;
  }
  const details = await getTitleDetails(request);
  if (!details) {
    log("TMDB did not return title, year, and IMDb metadata");
    return null;
  }

  const seedUrl = new URL("/seed", API_ORIGIN);
  seedUrl.searchParams.set("mediaId", request.id);
  const seedPayload = await fetchJson(seedUrl.href, request.pageUrl);
  if (!isRecord(seedPayload) || typeof seedPayload.seed !== "string" || !seedPayload.seed) {
    log("seed API returned no seed");
    return null;
  }
  const seed = seedPayload.seed;

  const headers: StreamHeaders = { Origin: PLAYER_ORIGIN, Referer: `${PLAYER_ORIGIN}/` };
  const seen = new Set<string>();
  const cities = await discoverSourceCities(request.pageUrl);
  log("trying source cities:", selectedSourceKey ? [selectedSourceKey] : cities);
  if (selectedSourceKey && !cities.includes(selectedSourceKey)) {
    log(`selected city ${selectedSourceKey} was not found in the player scripts`);
    return null;
  }
  for (const city of selectedSourceKey ? [selectedSourceKey] : cities) {
    try {
      const sourceResult = await fetchText(
        sourceUrl(request, details, seed, city),
        request.pageUrl
      );
      if (!sourceResult?.response.ok) {
        log(
          `${city} sources request failed${sourceResult ? ` with HTTP ${sourceResult.response.status}` : " before a response"}`
        );
        continue;
      }
      const decoded = decodeSources(sourceResult.text.trim(), seed, Number(request.id));
      if (!decoded) {
        log(`${city} source payload could not be decrypted`);
        continue;
      }

      const payload: unknown = JSON.parse(decoded);
      if (!isRecord(payload)) {
        log(`${city} decrypted payload was not an object`);
        continue;
      }
      const tracks = readTracks(payload.subtitles);
      const candidates: unknown[] = [];
      if (typeof payload.playlist === "string")
        candidates.push({ url: payload.playlist, type: "hls" });
      if (Array.isArray(payload.sources)) {
        candidates.push(...payload.sources);
      }
      for (const candidate of candidates) {
        if (!isRecord(candidate) || typeof candidate.url !== "string") continue;
        const media = resolveMedia(candidate.url, API_ORIGIN, candidate.type);
        if (!media || seen.has(media.url)) continue;
        const cityName = city[0]!.toUpperCase() + city.slice(1);
        const sourceDetail =
          (typeof candidate.name === "string" && candidate.name) ||
          (typeof candidate.quality === "string" && candidate.quality);
        const stream: Stream = {
          ...media,
          sourceKey: city,
          name:
            sourceDetail && sourceDetail !== cityName ? `${cityName} · ${sourceDetail}` : cityName,
          headers,
          ...(tracks ? { tracks } : {})
        };
        if (seen.has(stream.url)) continue;
        if (!(await probe(stream))) continue;
        seen.add(stream.url);
        log(`FOUND ${stream.mediaType} stream via ${city} (${new URL(stream.url).hostname})`);
        return stream;
      }
      log(`${city} decrypted payload had no playable stream candidates`);
    } catch (error) {
      log(`${city} source resolution failed:`, error instanceof Error ? error.message : error);
    }
  }
  log("all source cities exhausted without a playable stream");
  return null;
}

export async function resolveVidy(target: string): Promise<Stream | null> {
  return resolveVidySourceInternal(target);
}

export async function resolveVidySource(target: string, sourceKey: string): Promise<Stream | null> {
  return resolveVidySourceInternal(target, sourceKey);
}
