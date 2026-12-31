import type { AniListMedia, AniListSeasonQuery } from "./types.js";

export const MATCH_THRESHOLD = 45;

const TITLE_FIELDS = ["english", "romaji", "native"] as const;
const SEASON_NUMBER = /\b(?:season\s*(\d+)|(\d+)(?:st|nd|rd|th)\s+season)\b/gi;
const S_NUMBER = /\bs\s*(\d+)\b/gi;
const PART_NUMBER = /\bpart\s*(\d+)\b/gi;
const COUR_NUMBER = /\bcour\s*(\d+)\b/gi;
const ROMAN_NUMBER: Readonly<Record<string, number>> = {
  ii: 2,
  iii: 3,
  iv: 4,
  v: 5,
  vi: 6
};

export interface TitleMatch {
  exact: boolean;
  related: boolean;
  score: number;
}

interface Installment {
  season?: number;
  part?: number;
  cour?: number;
}

export function normalizeTitle(value?: string | null): string {
  return (value ?? "")
    .normalize("NFKD")
    .replace(/\p{Diacritic}/gu, "")
    .toLocaleLowerCase()
    .replace(/([\p{L}])([\p{N}])/gu, "$1 $2")
    .replace(/([\p{N}])([\p{L}])/gu, "$1 $2")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

export function mediaTitleAliases(media: AniListMedia): string[] {
  return [...TITLE_FIELDS.map((field) => media.title?.[field]), ...(media.synonyms ?? [])]
    .map(normalizeTitle)
    .filter((title, index, titles) => Boolean(title) && titles.indexOf(title) === index);
}

function values(pattern: RegExp, text: string): number[] {
  const matches: number[] = [];
  for (const match of text.matchAll(pattern)) {
    const value = Number(match[1] ?? match[2]);
    if (Number.isSafeInteger(value) && value > 0) matches.push(value);
  }
  return matches;
}

function installment(text: string): Installment {
  const normalized = normalizeTitle(text);
  const season = values(SEASON_NUMBER, normalized)[0] ?? values(S_NUMBER, normalized)[0];
  const part = values(PART_NUMBER, normalized)[0];
  const cour = values(COUR_NUMBER, normalized)[0];
  const roman = normalized.match(/\b(?:ii|iii|iv|v|vi)\b/)?.[0];
  const trailingNumber = normalized.match(/\b([2-9])$/)?.[1];
  return {
    ...((season ?? (roman ? ROMAN_NUMBER[roman] : undefined))
      ? { season: season ?? ROMAN_NUMBER[roman!] }
      : trailingNumber
        ? { season: Number(trailingNumber) }
        : {}),
    ...(part ? { part } : {}),
    ...(cour ? { cour } : {})
  };
}

function requestedInstallment(query: Pick<AniListSeasonQuery, "season" | "title" | "seasonTitle">) {
  const fromName = installment(query.seasonTitle ?? "");
  const fromTitle = installment(query.title ?? "");
  return {
    season: fromName.season ?? fromTitle.season ?? query.season,
    part: fromName.part ?? fromTitle.part,
    cour: fromName.cour ?? fromTitle.cour
  };
}

function mediaInstallment(media: AniListMedia): Installment {
  const titles = mediaTitleAliases(media);
  const signals = titles.map(installment);
  return {
    season: signals.find((item) => item.season)?.season,
    part: signals.find((item) => item.part)?.part,
    cour: signals.find((item) => item.cour)?.cour
  };
}

export function groupRelatedMediaBySeason(media: AniListMedia[]): AniListMedia[][] {
  const groups: AniListMedia[][] = [];
  let seasonNumber = 0;
  let currentHasFinal = false;

  for (const item of media) {
    const installment = mediaInstallment(item);
    const title = mediaTitleAliases(item).join(" ");
    const isFinalEntry = /\b(final|last)\b/.test(title);

    if (installment.season !== undefined) {
      seasonNumber = installment.season;
    } else if (seasonNumber === 0) {
      seasonNumber = 1;
    } else if (installment.part === undefined && installment.cour === undefined) {
      if (!(isFinalEntry && currentHasFinal)) seasonNumber += 1;
    }

    const group = groups[seasonNumber - 1] ?? [];
    group.push(item);
    groups[seasonNumber - 1] = group;
    currentHasFinal = isFinalEntry;
  }

  return groups;
}

function exactAliases(media: AniListMedia, title: string): boolean {
  const expected = normalizeTitle(title);
  return Boolean(expected && mediaTitleAliases(media).some((alias) => alias === expected));
}

export function titleMatch(media: AniListMedia, title: string): TitleMatch {
  const expected = normalizeTitle(title);
  if (!expected) return { exact: false, related: false, score: 0 };
  const aliases = mediaTitleAliases(media);
  if (aliases.includes(expected)) return { exact: true, related: false, score: 100 };

  const relatedAlias = aliases.find(
    (alias) => alias.startsWith(`${expected} `) || expected.startsWith(`${alias} `)
  );
  if (relatedAlias) return { exact: false, related: true, score: 58 };

  const expectedWords = new Set(expected.split(" ").filter((word) => word.length > 2));
  const bestOverlap = aliases.reduce((best, alias) => {
    const words = new Set(alias.split(" ").filter((word) => word.length > 2));
    const overlap = [...expectedWords].filter((word) => words.has(word)).length;
    return Math.max(best, expectedWords.size ? overlap / expectedWords.size : 0);
  }, 0);
  return { exact: false, related: bestOverlap >= 0.75, score: Math.round(bestOverlap * 40) };
}

function yearScore(media: AniListMedia, year?: number): number {
  if (!year || !media.startDate?.year) return 0;
  const difference = Math.abs(media.startDate.year - year);
  if (difference === 0) return 35;
  if (difference === 1) return 14;
  if (difference === 2) return -8;
  return -40;
}

function formatScore(media: AniListMedia, mediaType?: "movie" | "tv"): number {
  if (mediaType === "movie") return media.format === "MOVIE" ? 18 : -35;
  if (mediaType === "tv")
    return media.format === "TV" ? 18 : ["TV_SHORT", "ONA"].includes(media.format ?? "") ? 8 : -20;
  return 0;
}

function episodeScore(media: AniListMedia, episodes?: AniListSeasonQuery["episodes"]): number {
  if (!media.episodes || !episodes?.length) return 0;
  const difference = Math.abs(media.episodes - episodes.length);
  if (difference === 0) return 20;
  if (difference <= 2) return 8;
  return -Math.min(30, difference * 2);
}

function installmentScore(media: AniListMedia, query: AniListSeasonQuery): number {
  const requested = requestedInstallment(query);
  const actual = mediaInstallment(media);
  let score = 0;
  if (actual.season !== undefined) {
    score += actual.season === requested.season ? 28 : -42;
  }
  for (const key of ["part", "cour"] as const) {
    if (requested[key] === undefined) continue;
    score += actual[key] === requested[key] ? 32 : actual[key] === undefined ? -8 : -38;
  }
  return score;
}

export function scoreMedia(media: AniListMedia, query: AniListSeasonQuery): number {
  const title =
    query.seasonTitle && !/^season\s+\d+$/i.test(query.seasonTitle.trim())
      ? query.seasonTitle
      : (query.title ?? "");
  const match = titleMatch(media, title);
  if (!match.exact && !match.related) return -1;
  return (
    match.score +
    yearScore(media, query.year) +
    formatScore(media, query.mediaType) +
    episodeScore(media, query.episodes) +
    installmentScore(media, query)
  );
}

export function buildSearchCandidates(query: AniListSeasonQuery): string[] {
  const title = query.title?.trim();
  return title ? [title] : [];
}

export function isSpecialsEntry(media: AniListMedia): boolean {
  return mediaTitleAliases(media).some((title) => /\bspecials?\b/.test(title));
}

export function hasStrongTitleMatch(media: AniListMedia, title: string, season: number): boolean {
  const aliases = mediaTitleAliases(media);
  const expected = normalizeTitle(title);
  if (!expected) return false;
  if (season === 0) {
    return aliases.some(
      (alias) => alias === `${expected} special` || alias === `${expected} specials`
    );
  }
  if (season === 1)
    return aliases.some(
      (alias) =>
        alias === expected ||
        alias === `${expected} ona` ||
        (alias.startsWith(`${expected} `) && installment(alias).season === 1)
    );
  return aliases.some((alias) => {
    if (!alias.startsWith(`${expected} `)) return false;
    const found = installment(alias);
    return found.season === season || found.part === season || found.cour === season;
  });
}

export function matchesRequestedPartOrCour(
  media: AniListMedia,
  query: AniListSeasonQuery
): boolean {
  const requested = requestedInstallment(query);
  const actual = mediaInstallment(media);
  return (
    (requested.part === undefined || requested.part === actual.part) &&
    (requested.cour === undefined || requested.cour === actual.cour)
  );
}

export function hasRequestedPartOrCour(query: AniListSeasonQuery): boolean {
  const requested = requestedInstallment(query);
  return requested.part !== undefined || requested.cour !== undefined;
}

export function exactTitleMatch(media: AniListMedia, title: string): boolean {
  return exactAliases(media, title);
}
