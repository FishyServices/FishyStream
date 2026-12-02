import { makeContentId, type ContentId, type ContentType } from "@content/contentMetadata";
import { resolveCatalogTmdbId } from "@/features/catalog/resolveCatalogTmdbId";
import type { LocalContentSnapshot } from "@/shared/storage/viewerStateStorage";

export type AnimeListFormat = "anilist" | "myanimelist";

export type AnimeListEntry = {
  externalId: number;
  listName: string;
  watchedEpisodes: number;
};

export type AnimeBookmarkImport = {
  contentId: ContentId;
  snapshot: LocalContentSnapshot;
  listName: string;
};

export type AnimeListExport = {
  anilist: { data: { MediaListCollection: { lists: unknown[] } } };
  myanimelist: string;
  unmatched: number;
};

type AnimeMetadata = {
  externalId: number;
  title: string;
  type: ContentType;
  year: number;
  posterUrl: string;
  voteAverage?: number;
  genre: string[];
  anilistId?: string;
  malId?: number;
};

const MAX_IMPORT_ENTRIES = 500;
const ANILIST_BATCH_SIZE = 40;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function positiveInteger(value: unknown): number | null {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

function integerAtLeastZero(value: unknown): number {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : 0;
}

function normalizeEntries(entries: AnimeListEntry[]): AnimeListEntry[] {
  const byExternalId = new Map<number, AnimeListEntry>();
  for (const entry of entries) {
    const existing = byExternalId.get(entry.externalId);
    if (!existing || entry.watchedEpisodes > existing.watchedEpisodes) {
      byExternalId.set(entry.externalId, entry);
    }
  }
  const normalized = [...byExternalId.values()];
  if (normalized.length === 0) throw new Error("No anime entries were found in this file");
  if (normalized.length > MAX_IMPORT_ENTRIES) {
    throw new Error(`Import files can contain up to ${MAX_IMPORT_ENTRIES} anime entries`);
  }
  return normalized;
}

export function parseAniListExport(raw: string): AnimeListEntry[] {
  let root: unknown;
  try {
    root = JSON.parse(raw);
  } catch {
    throw new Error("This is not valid AniList JSON");
  }

  if (!isObject(root) || !isObject(root.data) || !isObject(root.data.MediaListCollection)) {
    throw new Error("This AniList export does not contain a media list");
  }
  const lists = root.data.MediaListCollection.lists;
  if (!Array.isArray(lists)) throw new Error("This AniList export does not contain any lists");

  const entries: AnimeListEntry[] = [];
  for (const list of lists) {
    if (!isObject(list) || !Array.isArray(list.entries)) continue;
    const listName =
      typeof list.name === "string" && list.name.trim() ? list.name.trim() : "AniList";
    for (const item of list.entries) {
      if (!isObject(item)) continue;
      const externalId = positiveInteger(item.mediaId);
      if (externalId === null) continue;
      entries.push({
        externalId,
        listName,
        watchedEpisodes: integerAtLeastZero(item.progress)
      });
    }
  }
  return normalizeEntries(entries);
}

function childText(parent: Element, name: string): string {
  return parent.querySelector(name)?.textContent?.trim() ?? "";
}

export function parseMyAnimeListExport(raw: string): AnimeListEntry[] {
  const document = new DOMParser().parseFromString(raw, "application/xml");
  if (document.querySelector("parsererror") || document.documentElement.tagName !== "myanimelist") {
    throw new Error("This is not a valid MyAnimeList XML export");
  }

  const entries = [...document.querySelectorAll("myanimelist > anime")].flatMap((anime) => {
    const externalId = positiveInteger(childText(anime, "series_animedb_id"));
    if (externalId === null) return [];
    const rawStatus = childText(anime, "my_status");
    const listName =
      rawStatus
        .split(/\s+/u)
        .map((part) => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())
        .join(" ") || "MyAnimeList";
    return [
      {
        externalId,
        listName,
        watchedEpisodes: integerAtLeastZero(childText(anime, "my_watched_episodes"))
      }
    ];
  });

  return normalizeEntries(entries);
}

async function getAniListMetadata(ids: number[]): Promise<Map<number, AnimeMetadata>> {
  const result = new Map<number, AnimeMetadata>();
  for (let offset = 0; offset < ids.length; offset += ANILIST_BATCH_SIZE) {
    const batch = ids.slice(offset, offset + ANILIST_BATCH_SIZE);
    const response = await fetch("https://graphql.anilist.co", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        query: `query ($ids: [Int]) {
          Page {
            media(id_in: $ids, type: ANIME) {
              id
              idMal
              format
              startDate { year }
              title { english romaji native }
              coverImage { large medium }
              averageScore
              genres
            }
          }
        }`,
        variables: { ids: batch }
      })
    });
    if (!response.ok) throw new Error(`AniList lookup failed (${response.status})`);
    const payload: unknown = await response.json();
    if (!isObject(payload) || !isObject(payload.data) || !isObject(payload.data.Page)) {
      throw new Error("AniList returned an unexpected response");
    }
    const media = payload.data.Page.media;
    if (!Array.isArray(media)) continue;
    for (const item of media) {
      if (!isObject(item) || typeof item.id !== "number") continue;
      const titles = isObject(item.title) ? item.title : {};
      const cover = isObject(item.coverImage) ? item.coverImage : {};
      const date = isObject(item.startDate) ? item.startDate : {};
      const title = [titles.english, titles.romaji, titles.native].find(
        (candidate): candidate is string => typeof candidate === "string" && candidate.trim() !== ""
      );
      if (!title) continue;
      const type: ContentType = item.format === "MOVIE" ? "movie" : "tv";
      const score = typeof item.averageScore === "number" ? item.averageScore / 10 : undefined;
      result.set(item.id, {
        externalId: item.id,
        title,
        type,
        year: typeof date.year === "number" ? date.year : 0,
        posterUrl:
          typeof cover.large === "string"
            ? cover.large
            : typeof cover.medium === "string"
              ? cover.medium
              : "",
        voteAverage: score,
        genre: Array.isArray(item.genres)
          ? item.genres.filter((genre): genre is string => typeof genre === "string")
          : [],
        anilistId: String(item.id),
        malId: positiveInteger(item.idMal) ?? undefined
      });
    }
  }
  return result;
}

async function getMyAnimeListMetadata(ids: number[]): Promise<Map<number, AnimeMetadata>> {
  const result = new Map<number, AnimeMetadata>();
  for (const [index, externalId] of ids.entries()) {
    if (index > 0) await new Promise((resolve) => window.setTimeout(resolve, 400));
    try {
      const response = await fetch(`https://api.jikan.moe/v4/anime/${externalId}/full`);
      if (!response.ok) continue;
      const payload: unknown = await response.json();
      if (!isObject(payload) || !isObject(payload.data)) continue;
      const anime = payload.data;
      const imageSet = isObject(anime.images) ? anime.images : {};
      const jpg = isObject(imageSet.jpg) ? imageSet.jpg : {};
      const aired = isObject(anime.aired) ? anime.aired : {};
      const airedFrom = isObject(aired.from) ? aired.from : {};
      const title = [anime.title_english, anime.title].find(
        (candidate): candidate is string => typeof candidate === "string" && candidate.trim() !== ""
      );
      if (!title) continue;
      const score = typeof anime.score === "number" ? anime.score : undefined;
      result.set(externalId, {
        externalId,
        title,
        type: anime.type === "Movie" ? "movie" : "tv",
        year: typeof airedFrom.year === "number" ? airedFrom.year : 0,
        posterUrl:
          typeof jpg.large_image_url === "string"
            ? jpg.large_image_url
            : typeof jpg.image_url === "string"
              ? jpg.image_url
              : "",
        voteAverage: score,
        genre: Array.isArray(anime.genres)
          ? anime.genres.flatMap((genre) =>
              isObject(genre) && typeof genre.name === "string" ? [genre.name] : []
            )
          : [],
        malId: positiveInteger(anime.mal_id) ?? externalId
      });
    } catch {
      continue;
    }
  }
  return result;
}

async function getAniListIdsByMalIds(ids: number[]): Promise<Map<number, string>> {
  const result = new Map<number, string>();
  for (let offset = 0; offset < ids.length; offset += ANILIST_BATCH_SIZE) {
    const batch = ids.slice(offset, offset + ANILIST_BATCH_SIZE);
    const response = await fetch("https://graphql.anilist.co", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        query: `query ($ids: [Int]) { Page { media(idMal_in: $ids, type: ANIME) { id idMal } } }`,
        variables: { ids: batch }
      })
    });
    if (!response.ok) continue;
    const payload: unknown = await response.json();
    if (!isObject(payload) || !isObject(payload.data) || !isObject(payload.data.Page)) continue;
    const media = payload.data.Page.media;
    if (!Array.isArray(media)) continue;
    for (const item of media) {
      if (!isObject(item) || typeof item.id !== "number") continue;
      const malId = positiveInteger(item.idMal);
      if (malId !== null) result.set(malId, String(item.id));
    }
  }
  return result;
}

async function mapConcurrently<T, R>(
  items: T[],
  limit: number,
  mapper: (item: T) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (nextIndex < items.length) {
        const index = nextIndex++;
        results[index] = await mapper(items[index]!);
      }
    })
  );
  return results;
}

export async function resolveAnimeBookmarks(
  entries: AnimeListEntry[],
  format: AnimeListFormat
): Promise<{ items: AnimeBookmarkImport[]; unmatched: number }> {
  const metadata =
    format === "anilist"
      ? await getAniListMetadata(entries.map((entry) => entry.externalId))
      : await getMyAnimeListMetadata(entries.map((entry) => entry.externalId));
  if (format === "myanimelist") {
    const idsByMal = await getAniListIdsByMalIds(entries.map((entry) => entry.externalId));
    for (const anime of metadata.values()) {
      if (anime.malId) anime.anilistId = idsByMal.get(anime.malId);
    }
  }
  const mapped = await mapConcurrently<AnimeListEntry, AnimeBookmarkImport | null>(
    entries,
    3,
    async (entry) => {
      const anime = metadata.get(entry.externalId);
      if (!anime) return null;
      try {
        const tmdbId = await resolveCatalogTmdbId(anime.title, anime.type, anime.year);
        if (!tmdbId) return null;
        const contentId = makeContentId(anime.type, tmdbId);
        return {
          contentId,
          listName: entry.listName,
          snapshot: {
            title: anime.title,
            type: anime.type,
            posterUrl: anime.posterUrl,
            tmdbId,
            genre: anime.genre,
            year: anime.year || undefined,
            voteAverage: anime.voteAverage,
            animeIds: [{ number: 1, anilistId: anime.anilistId, malId: anime.malId }],
            isAnime: true,
            bookmarkFolder: entry.listName
          } satisfies LocalContentSnapshot
        } satisfies AnimeBookmarkImport;
      } catch {
        return null;
      }
    }
  );
  const items = mapped.filter((item): item is AnimeBookmarkImport => item !== null);
  return { items, unmatched: entries.length - items.length };
}

function escapeXml(value: string): string {
  return value.replace(/[<>&'"]/gu, (character) => {
    switch (character) {
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case "&":
        return "&amp;";
      case "'":
        return "&apos;";
      default:
        return "&quot;";
    }
  });
}

export function createAnimeListExports(
  bookmarks: Array<{
    contentId: string;
    title: string;
    type: ContentType;
    tmdbId?: string;
    year?: number;
    bookmarkFolder?: string;
    isAnime?: boolean;
    animeIds?: Array<{ number: number; anilistId?: string; malId?: number }>;
  }>,
  progressEntries: Array<{
    contentId: string;
    episodeNumber?: number;
    seasonNumber?: number;
    durationSeconds: number;
  }> = []
): AnimeListExport {
  const animeBookmarks = bookmarks.filter(
    (bookmark) =>
      bookmark.tmdbId &&
      bookmark.title.trim() &&
      (bookmark.isAnime === true || (bookmark.animeIds?.length ?? 0) > 0)
  );
  const lists = new Map<
    string,
    Array<{
      mediaId: number;
      status: string;
      score: number;
      progress: number;
      repeat: number;
      notes: null;
      startedAt: null;
      completedAt: null;
      updatedAt: number;
    }>
  >();
  const malEntries: string[] = [];
  let unmatched = 0;
  const watchedEpisodesByContent = new Map<string, number>();
  const watchedEpisodesByPart = new Map<string, number>();
  for (const entry of progressEntries) {
    if (!Number.isSafeInteger(entry.episodeNumber) || (entry.episodeNumber ?? 0) < 1) {
      continue;
    }
    watchedEpisodesByContent.set(
      entry.contentId,
      Math.max(watchedEpisodesByContent.get(entry.contentId) ?? 0, entry.episodeNumber!)
    );
    const partKey = `${entry.contentId}:${entry.seasonNumber ?? 1}`;
    watchedEpisodesByPart.set(
      partKey,
      Math.max(watchedEpisodesByPart.get(partKey) ?? 0, entry.episodeNumber!)
    );
  }
  const watchedEpisodesByMalId = new Map<number, { watchedEpisodes: number; status: string }>();
  for (const bookmark of animeBookmarks) {
    const hasPartIds = (bookmark.animeIds?.length ?? 0) > 0;
    const sourceIds = bookmark.animeIds ?? [];
    const validIds = sourceIds
      .map((item) => ({
        anilistId: positiveInteger(item.anilistId),
        malId: positiveInteger(item.malId),
        number: item.number
      }))
      .filter((item) => item.anilistId !== null || item.malId !== null);
    if (validIds.length === 0) {
      unmatched += 1;
      continue;
    }
    const folder = bookmark.bookmarkFolder?.trim() || "Watching";
    const status = /complete|finished|completed/iu.test(folder) ? "COMPLETED" : "CURRENT";
    const entries = lists.get(folder) ?? [];
    for (const { anilistId, malId, number } of validIds) {
      if (anilistId !== null && !entries.some((entry) => entry.mediaId === anilistId)) {
        entries.push({
          mediaId: anilistId,
          status,
          score: 0,
          progress: 0,
          repeat: 0,
          notes: null,
          startedAt: null,
          completedAt: null,
          updatedAt: Math.floor(Date.now() / 1000)
        });
        lists.set(folder, entries);
      }
      if (malId !== null) {
        const malStatus = status === "COMPLETED" ? "Completed" : "Watching";
        const existingMalEntry = watchedEpisodesByMalId.get(malId);
        watchedEpisodesByMalId.set(malId, {
          watchedEpisodes: Math.max(
            existingMalEntry?.watchedEpisodes ?? 0,
            (hasPartIds
              ? watchedEpisodesByPart.get(`${bookmark.contentId}:${number}`)
              : watchedEpisodesByContent.get(bookmark.contentId)) ?? 0
          ),
          status:
            existingMalEntry?.status === "Completed" || malStatus === "Completed"
              ? "Completed"
              : "Watching"
        });
      }
    }
  }
  for (const [malId, entry] of watchedEpisodesByMalId) {
    malEntries.push(
      `<anime><series_animedb_id>${malId}</series_animedb_id><my_watched_episodes>${entry.watchedEpisodes}</my_watched_episodes><my_start_date>0000-00-00</my_start_date><my_finish_date>0000-00-00</my_finish_date><my_score>0</my_score><my_status>${entry.status}</my_status><my_comments/><my_times_watched>0</my_times_watched><my_rewatching>0</my_rewatching><my_rewatching_ep>0</my_rewatching_ep><update_on_import>1</update_on_import></anime>`
    );
  }
  const completedCount = [...watchedEpisodesByMalId.values()].filter(
    (entry) => entry.status === "Completed"
  ).length;
  const watchingCount = watchedEpisodesByMalId.size - completedCount;
  const myInfo =
    `<myinfo><user_export_type>1</user_export_type>` +
    `<user_total_anime>${watchedEpisodesByMalId.size}</user_total_anime>` +
    `<user_total_watching>${watchingCount}</user_total_watching>` +
    `<user_total_completed>${completedCount}</user_total_completed>` +
    `<user_total_onhold>0</user_total_onhold><user_total_dropped>0</user_total_dropped>` +
    `<user_total_plantowatch>0</user_total_plantowatch></myinfo>`;
  const anilist = {
    data: {
      MediaListCollection: {
        lists: [...lists].map(([name, entries]) => ({
          name,
          isCustomList: !["Watching", "Completed", "Planning", "Paused", "Dropped"].includes(name),
          status: entries[0]?.status ?? "CURRENT",
          entries
        }))
      }
    }
  };
  return {
    anilist,
    myanimelist: `<?xml version="1.0" encoding="UTF-8"?>\n<myanimelist>${myInfo}${malEntries.join("")}</myanimelist>`,
    unmatched
  };
}

export function createCombinedBackup(backup: unknown, animeLists: AnimeListExport) {
  return {
    format: "fishystream-complete-backup",
    version: 1,
    exportedAt: new Date().toISOString(),
    backup,
    animeLists
  };
}
