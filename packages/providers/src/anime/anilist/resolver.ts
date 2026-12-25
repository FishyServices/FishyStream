import { memoizeAsync } from "../../shared/async.js";
import {
  buildSearchCandidates,
  exactTitleMatch,
  hasStrongTitleMatch,
  isSpecialsEntry,
  matchesRequestedPartOrCour,
  MATCH_THRESHOLD,
  scoreMedia
} from "./matching.js";
import { queryAniList } from "./request.js";
import type {
  AniListEpisodeAddress,
  AniListEpisodeQuery,
  AniListMedia,
  AniListSeasonQuery
} from "./types.js";

const SERIES_FORMATS = new Set(["TV", "TV_SHORT", "ONA", "OVA"]);
const SEASON_FORMATS = new Set(["TV", "TV_SHORT", "ONA"]);
const SEARCH_FIELDS =
  "id format startDate { year month day } title { romaji english native } synonyms episodes duration idMal type";
const MEDIA_QUERY = `query ($id: Int) { Media(id: $id, type: ANIME) { ${SEARCH_FIELDS} relations { edges { relationType node { ${SEARCH_FIELDS} relations { edges { relationType node { ${SEARCH_FIELDS} } } } } } } } }`;

export interface AniListWatchOrderItem {
  id: string;
  title: string;
  format?: string;
  episodes?: number;
  duration?: number;
  year?: number;
  relation?: string;
  seasonNumber?: number;
  franchiseTitle?: string;
}

interface SearchPage {
  media?: AniListMedia[] | null;
}

type SearchBatch = Record<string, SearchPage | null | undefined>;

function titleOf(media: AniListMedia, language: "english" | "romaji" | "native" = "english") {
  return (
    media.title?.[language] ||
    media.title?.english ||
    media.title?.romaji ||
    media.title?.native ||
    "Untitled"
  );
}

function mediaYear(media: AniListMedia): number | undefined {
  return media.startDate?.year ?? undefined;
}

function isSeries(media: AniListMedia): boolean {
  return media.type === "ANIME" && SERIES_FORMATS.has(media.format ?? "");
}

function isSeason(media: AniListMedia): boolean {
  return media.type === "ANIME" && SEASON_FORMATS.has(media.format ?? "");
}

function relationNodes(media: AniListMedia, relation: string): AniListMedia[] {
  return (media.relations?.edges ?? [])
    .filter((edge) => edge.relationType === relation && edge.node && isSeries(edge.node))
    .map((edge) => edge.node!);
}

function relationNode(media: AniListMedia, relation: string): AniListMedia | undefined {
  return relationNodes(media, relation).sort(
    (a, b) => (mediaYear(a) ?? 9999) - (mediaYear(b) ?? 9999)
  )[0];
}

function dateValue(media: AniListMedia): number {
  const date = media.startDate;
  return (date?.year ?? 9999) * 10_000 + (date?.month ?? 12) * 100 + (date?.day ?? 31);
}

function uniqueMedia(items: AniListMedia[]): AniListMedia[] {
  const seen = new Set<number>();
  return items.filter((item) => {
    if (seen.has(item.id)) return false;
    seen.add(item.id);
    return true;
  });
}

const searchMedia = memoizeAsync(
  async (terms: string[]): Promise<AniListMedia[][]> => {
    if (!terms.length) return [];
    const variables = Object.fromEntries(terms.map((term, index) => [`term${index}`, term]));
    const declarations = terms.map((_, index) => `$term${index}: String`).join(", ");
    const fields = terms
      .map(
        (_, index) =>
          `search${index}: Page(page: 1, perPage: 10) { media(search: $term${index}, type: ANIME, sort: SEARCH_MATCH) { ${SEARCH_FIELDS} } }`
      )
      .join(" ");
    const data = await queryAniList<SearchBatch>(
      `query (${declarations}) { ${fields} }`,
      variables
    );
    return terms.map((_, index) => data[`search${index}`]?.media ?? []);
  },
  (terms) => JSON.stringify(terms)
);

const mediaById = memoizeAsync(
  async (id: string): Promise<AniListMedia | null> => {
    if (!/^\d+$/.test(id)) return null;
    const data = await queryAniList<{ Media?: AniListMedia | null }>(MEDIA_QUERY, {
      id: Number(id)
    });
    return data.Media ?? null;
  },
  (id) => id
);

export function getAniListMediaById(id: string): Promise<AniListMedia | null> {
  return mediaById(id);
}

function matchesType(media: AniListMedia, type?: "movie" | "tv"): boolean {
  if (!type) return true;
  if (type === "movie") return media.format === "MOVIE";
  return isSeries(media) || (media.format === "MOVIE" && (media.episodes ?? 0) > 1);
}

function partOrCourIsSpecified(query: AniListSeasonQuery): boolean {
  return /\b(?:part|cour)\s*\d+\b/i.test(
    [query.title, query.seasonTitle].filter(Boolean).join(" ")
  );
}

function validDirectCandidate(media: AniListMedia, query: AniListSeasonQuery): boolean {
  if (!matchesType(media, query.mediaType)) return false;
  if (query.season === 0) return isSpecialsEntry(media);
  if (query.season === 1) return hasStrongTitleMatch(media, query.title ?? "", 1);
  if (!matchesRequestedPartOrCour(media, query)) return false;
  if (hasStrongTitleMatch(media, query.title ?? "", query.season)) return true;
  if (partOrCourIsSpecified(query)) return scoreMedia(media, query) >= MATCH_THRESHOLD;
  return Boolean(
    query.year && yearDistance(media, query.year) === 0 && exactTitleMatch(media, query.title ?? "")
  );
}

function yearDistance(media: AniListMedia, year?: number): number {
  const actual = mediaYear(media);
  if (!year) return 0;
  return actual ? Math.abs(actual - year) : Number.POSITIVE_INFINITY;
}

function bestDirectMatch(items: AniListMedia[], query: AniListSeasonQuery): AniListMedia | null {
  return (
    items
      .filter((media) => validDirectCandidate(media, query))
      .sort((a, b) => {
        const scoreDifference = scoreMedia(b, query) - scoreMedia(a, query);
        return scoreDifference || yearDistance(a, query.year) - yearDistance(b, query.year);
      })[0] ?? null
  );
}

async function loadRelation(media: AniListMedia): Promise<AniListMedia> {
  return (await mediaById(String(media.id))) ?? media;
}

async function prequelRoot(media: AniListMedia): Promise<AniListMedia> {
  let current = await loadRelation(media);
  const visited = new Set<number>([current.id]);
  while (true) {
    const previous = relationNode(current, "PREQUEL");
    if (!previous || visited.has(previous.id)) return current;
    visited.add(previous.id);
    current = await loadRelation(previous);
  }
}

async function sequelChain(start: AniListMedia): Promise<AniListMedia[]> {
  const chain: AniListMedia[] = [];
  const visited = new Set<number>();
  let current: AniListMedia | undefined = await loadRelation(start);
  while (current && !visited.has(current.id) && chain.length < 30) {
    visited.add(current.id);
    chain.push(current);
    const next = relationNode(current, "SEQUEL");
    current = next ? await loadRelation(next) : undefined;
  }
  return chain;
}

async function franchiseFrom(media: AniListMedia): Promise<AniListMedia[]> {
  const first = await prequelRoot(media);
  return sequelChain(first);
}

function bestYearMatch(items: AniListMedia[], query: AniListSeasonQuery): AniListMedia | null {
  const sameYear = query.year ? items.filter((item) => mediaYear(item) === query.year) : [];
  const pool = sameYear.length ? sameYear : items;
  return (
    pool
      .filter(
        (item) => matchesType(item, query.mediaType) && matchesRequestedPartOrCour(item, query)
      )
      .sort((a, b) => {
        const aExact = exactTitleMatch(a, query.seasonTitle ?? query.title ?? "") ? 1 : 0;
        const bExact = exactTitleMatch(b, query.seasonTitle ?? query.title ?? "") ? 1 : 0;
        return (
          bExact - aExact ||
          yearDistance(a, query.year) - yearDistance(b, query.year) ||
          dateValue(a) - dateValue(b)
        );
      })[0] ?? null
  );
}

async function findSeasonInRelations(
  items: AniListMedia[],
  query: AniListSeasonQuery
): Promise<AniListMedia | null> {
  const roots = items
    .filter((item) => isSeries(item) && exactTitleMatch(item, query.title ?? ""))
    .sort((a, b) => dateValue(a) - dateValue(b));
  const chains: AniListMedia[][] = [];
  for (const root of roots.slice(0, 5)) chains.push(await franchiseFrom(root));
  const relationItems = uniqueMedia(chains.flat());

  if (query.year) {
    const yearMatch = bestYearMatch(relationItems, query);
    if (yearMatch && mediaYear(yearMatch) === query.year) return yearMatch;
  }

  const seasonItems = relationItems.filter(isSeason);
  const ordered = uniqueMedia(seasonItems).sort((a, b) => dateValue(a) - dateValue(b));
  const numbered = ordered[query.season - 1];
  if (numbered && matchesRequestedPartOrCour(numbered, query)) return numbered;

  const directlyTitled = bestYearMatch(relationItems, query);
  return directlyTitled;
}

async function loadAniListId(query: AniListSeasonQuery): Promise<string | null> {
  if (!query.title?.trim()) return null;
  const terms = buildSearchCandidates(query);
  const resultPages = await searchMedia(terms);
  const candidates = uniqueMedia(resultPages.flat());
  const direct = bestDirectMatch(candidates, query);
  if (
    direct &&
    (query.season <= 1 ||
      (query.year && yearDistance(direct, query.year) === 0) ||
      scoreMedia(direct, query) >= MATCH_THRESHOLD + 20)
  ) {
    return String(direct.id);
  }
  if (query.season === 0) return direct ? String(direct.id) : null;
  if (query.season === 1) return direct ? String(direct.id) : null;

  const related = await findSeasonInRelations(candidates, query);
  return related ? String(related.id) : direct ? String(direct.id) : null;
}

const resolveIdCached = memoizeAsync(loadAniListId, (query) =>
  JSON.stringify([
    query.title?.trim().toLocaleLowerCase(),
    query.mediaType,
    query.season,
    query.seasonTitle?.trim().toLocaleLowerCase(),
    query.year,
    query.episodes?.map(({ name, runtime }) => [name, runtime])
  ])
);

export function resolveAniListId(query: AniListSeasonQuery): Promise<string | null> {
  return resolveIdCached(query);
}

function episodeCount(media: AniListMedia): number | undefined {
  const count = media.episodes ?? 0;
  return Number.isFinite(count) && count > 0 ? Math.floor(count) : undefined;
}

function toAddress(media: AniListMedia, episode: number): AniListEpisodeAddress {
  return {
    anilistId: String(media.id),
    malId: media.idMal ? String(media.idMal) : undefined,
    episode
  };
}

async function addressInChain(
  media: AniListMedia,
  episode: number
): Promise<AniListEpisodeAddress> {
  let current = await loadRelation(media);
  let remaining = episode;
  const visited = new Set<number>();
  while (!visited.has(current.id)) {
    visited.add(current.id);
    const count = episodeCount(current);
    if (!count || remaining <= count) return toAddress(current, remaining);
    remaining -= count;
    const next = relationNode(current, "SEQUEL");
    if (!next) return toAddress(current, remaining + count);
    current = await loadRelation(next);
  }
  return toAddress(current, remaining);
}

async function loadEpisodeAddress(
  query: AniListEpisodeQuery
): Promise<AniListEpisodeAddress | null> {
  const episode = Math.max(1, Math.floor(query.episode));
  const id = query.anilistId ?? (await resolveAniListId(query));
  if (!id) return null;
  const media = await mediaById(id);
  if (!media || (query.mediaType && !matchesType(media, query.mediaType))) return null;
  return addressInChain(media, episode);
}

const episodeAddressCached = memoizeAsync(loadEpisodeAddress, (query) =>
  JSON.stringify([
    query.anilistId,
    query.title?.trim().toLocaleLowerCase(),
    query.mediaType,
    query.season,
    query.seasonTitle?.trim().toLocaleLowerCase(),
    query.year,
    query.episode
  ])
);

export function resolveAniListEpisodeAddress(
  query: AniListEpisodeQuery
): Promise<AniListEpisodeAddress | null> {
  return episodeAddressCached(query);
}

export async function getAniListWatchOrder(id: string): Promise<AniListWatchOrderItem[]> {
  const root = await mediaById(id);
  if (!root) return [];
  const ordered = await franchiseFrom(root);
  const language = root.title?.english ? "english" : root.title?.romaji ? "romaji" : "native";
  const franchiseTitle = titleOf(ordered[0] ?? root, language);
  let seasonNumber = 0;
  return ordered.map((item, index) => {
    if (isSeason(item)) seasonNumber += 1;
    return {
      id: String(item.id),
      title: titleOf(item, language),
      format: item.format ?? undefined,
      episodes: item.episodes ?? undefined,
      duration: item.duration ?? undefined,
      year: mediaYear(item),
      ...(index ? { relation: "Related" } : {}),
      ...(isSeason(item) ? { seasonNumber } : {}),
      franchiseTitle
    };
  });
}
