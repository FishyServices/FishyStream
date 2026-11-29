import { searchTmdbTitle } from "../../../packages/providers/src/anime/tmdbTitleSearch";
import { DEFAULT_TMDB_API_KEY } from "../../../packages/providers/src/metadata/tmdb/request";
import type { ContentType } from "@content/contentMetadata";

function normalizeTitle(title: string) {
  return title
    .toLocaleLowerCase()
    .normalize("NFKD")
    .replace(/[^\p{L}\p{N}]+/gu, "");
}

async function searchTmdb(type: "movie" | "tv", title: string, year: number) {
  const configured = import.meta.env.TMDB_API_KEY;
  const key =
    typeof configured === "string" && configured.trim() ? configured : DEFAULT_TMDB_API_KEY;
  const expected = normalizeTitle(title);
  for (const searchYear of year ? [year, 0] : [0]) {
    try {
      const result = await searchTmdbTitle(type, title, searchYear, true, key);
      const candidates = result.results?.filter((item) => {
        const resultYear = Number(
          (type === "tv" ? item.first_air_date : item.release_date)?.slice(0, 4)
        );
        return !searchYear || !resultYear || resultYear === searchYear;
      });
      const match =
        candidates?.find((item) =>
          [item.title, item.original_title, item.name, item.original_name].some(
            (candidate) => typeof candidate === "string" && normalizeTitle(candidate) === expected
          )
        ) ?? (candidates?.length === 1 ? candidates[0] : undefined);
      if (typeof match?.id === "number") return String(match.id);
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function getAniListTitles(titleQuery: string, preferredYear: number) {
  const response = await fetch("https://graphql.anilist.co", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({
      query:
        "query ($search: String!) { Page(perPage: 10) { media(search: $search, type: ANIME, sort: [SEARCH_MATCH]) { title { romaji english native } synonyms startDate { year } } } }",
      variables: { search: titleQuery }
    })
  });
  if (!response.ok) return { titles: [], year: 0 };
  const payload: unknown = await response.json();
  if (!isRecord(payload) || !isRecord(payload.data) || !isRecord(payload.data.Page))
    return { titles: [], year: 0 };
  const media = payload.data.Page.media;
  if (!Array.isArray(media)) return { titles: [], year: 0 };
  const query = normalizeTitle(titleQuery);
  const queryWithoutYear = normalizeTitle(titleQuery.replace(/\s*\(?\d{4}\)?\s*$/, ""));
  const candidates = media.flatMap((item) => {
    if (!isRecord(item)) return [];
    const rawTitle = item.title;
    const names = isRecord(rawTitle)
      ? Object.values(rawTitle).filter((value): value is string => typeof value === "string")
      : [];
    const synonyms = Array.isArray(item.synonyms)
      ? item.synonyms.filter((value): value is string => typeof value === "string")
      : [];
    const startDate = isRecord(item.startDate) ? item.startDate : undefined;
    const year = typeof startDate?.year === "number" ? startDate.year : 0;
    const normalized = names.map(normalizeTitle);
    const exactMatch = normalized.some((name) => name === query);
    const baseMatch = normalized.some(
      (name) => name === queryWithoutYear || name.replace(/\d{4}$/, "") === queryWithoutYear
    );
    const containsMatch = normalized.some(
      (name) => name.includes(queryWithoutYear) || queryWithoutYear.includes(name)
    );
    const score =
      (exactMatch ? 100 : baseMatch ? 80 : containsMatch ? 30 : 0) +
      (preferredYear && year === preferredYear ? 200 : 0) -
      (preferredYear && year ? Math.min(100, Math.abs(year - preferredYear)) : 0);
    return [{ names, synonyms, year, score }];
  });
  const best = candidates.sort((left, right) => right.score - left.score)[0];
  if (!best || best.score <= 0) return { titles: [], year: 0 };
  return {
    titles: [...new Set([...best.names, ...best.synonyms].filter((value) => value.trim()))],
    year: best.year
  };
}

export async function resolveCatalogTmdbId(title: string, type: ContentType, year = 0) {
  const tmdbType = type === "movie" ? "movie" : "tv";
  const directMatch = await searchTmdb(tmdbType, title, year);
  if (directMatch) return directMatch;
  let alternate: Awaited<ReturnType<typeof getAniListTitles>>;
  try {
    alternate = await getAniListTitles(title, year);
  } catch {
    return undefined;
  }
  for (const alternateTitle of alternate.titles) {
    const match = await searchTmdb(tmdbType, alternateTitle, year || alternate.year);
    if (match) return match;
  }
  return undefined;
}
