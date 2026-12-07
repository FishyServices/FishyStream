import { v } from "convex/values";
import { internalMutation, internalQuery, query } from "../../_generated/server";
import type { MutationCtx, QueryCtx } from "../../_generated/server";

const CURRENT_ANIME_MAPPING_VERSION = 11;

const mappingValidator = v.object({
  episodeNumber: v.number(),
  anilistId: v.string(),
  anilistEpisodeNumber: v.number(),
  malId: v.optional(v.number())
});

const episodeValidator = v.object({
  episodeNumber: v.number(),
  name: v.string(),
  overview: v.optional(v.string()),
  stillUrl: v.optional(v.string()),
  airDate: v.optional(v.string()),
  runtime: v.optional(v.number()),
  voteAverage: v.number()
});

export const claimAniListMappingClear = internalMutation({
  args: { identity: v.string() },
  handler: async (ctx, { identity }) => {
    const now = Date.now();
    const rateLimit = await ctx.db
      .query("maintenanceRateLimits")
      .withIndex("by_identity_action", (q) =>
        q.eq("identity", identity).eq("action", "clear-anilist-mappings")
      )
      .first();
    if (rateLimit && now - rateLimit.lastUsedAt < 12 * 60 * 60 * 1000) {
      throw new Error("Please wait 12 hours before clearing AniList mappings again.");
    }
    if (rateLimit) await ctx.db.patch(rateLimit._id, { lastUsedAt: now });
    else {
      await ctx.db.insert("maintenanceRateLimits", {
        identity,
        action: "clear-anilist-mappings",
        lastUsedAt: now
      });
    }

    return null;
  }
});

export const clearAniListMappingsBatch = internalMutation({
  args: {
    contentId: v.string(),
    stage: v.union(v.literal("mappings"), v.literal("metadata"), v.literal("seasons")),
    cursor: v.union(v.string(), v.null())
  },
  handler: async (ctx, args) => {
    if (args.stage === "mappings") {
      const page = await ctx.db
        .query("seasonEpisodeMappings")
        .withIndex("by_content_season", (q) => q.eq("contentId", args.contentId))
        .order("asc")
        .paginate({ cursor: args.cursor, numItems: 100 });
      for (const row of page.page) await ctx.db.delete(row._id);
      return { count: page.page.length, cursor: page.continueCursor, done: page.isDone };
    }

    if (args.stage === "metadata") {
      const page = await ctx.db
        .query("seasonPlaybackMeta")
        .withIndex("by_content_season", (q) => q.eq("contentId", args.contentId))
        .order("asc")
        .paginate({ cursor: args.cursor, numItems: 100 });
      for (const row of page.page) {
        await ctx.db.patch(row._id, {
          anilistId: undefined,
          malId: undefined,
          anilistEpisodeMappingCount: 0,
          mappingVersion: 0
        });
      }
      return { count: 0, cursor: page.continueCursor, done: page.isDone };
    }

    const page = await ctx.db
      .query("seasonEpisodes")
      .withIndex("by_content_season", (q) => q.eq("contentId", args.contentId))
      .order("asc")
      .paginate({ cursor: args.cursor, numItems: 100 });
    for (const row of page.page) {
      await ctx.db.patch(row._id, { anilistId: undefined, anilistEpisodeMappingCount: 0 });
    }
    return { count: 0, cursor: page.continueCursor, done: page.isDone };
  }
});

function hashString(value: string) {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return String(hash >>> 0);
}

function hashPayload(value: unknown) {
  return hashString(JSON.stringify(value));
}

function truncate(value: string | undefined, max: number) {
  if (!value) return undefined;
  const trimmed = value.trim();
  return trimmed.length > max ? trimmed.slice(0, max).trimEnd() : trimmed;
}

function toPlaybackMapping(
  row: {
    episodeNumber: number;
    anilistId: string;
    anilistEpisodeNumber: number;
    malId?: number;
  },
  localEpisodeNumber: number
) {
  return {
    episodeNumber: localEpisodeNumber,
    anilistId: row.anilistId,
    anilistEpisodeNumber: row.anilistEpisodeNumber,
    malId: row.malId
  };
}

async function findEpisodeMapping(
  ctx: Pick<QueryCtx, "db">,
  contentId: string,
  seasonNumber: number,
  episodeNumber: number | undefined
) {
  if (episodeNumber == null) return null;

  return ctx.db
    .query("seasonEpisodeMappings")
    .withIndex("by_content_season_episode", (q) =>
      q
        .eq("contentId", contentId)
        .eq("seasonNumber", seasonNumber)
        .eq("episodeNumber", episodeNumber)
    )
    .first();
}

async function replaceEpisodeMappings(
  ctx: MutationCtx,
  args: {
    contentId: string;
    seasonNumber: number;
    mappings?: Array<{
      episodeNumber: number;
      anilistId: string;
      anilistEpisodeNumber: number;
      malId?: number;
    }>;
    episodeOffset?: number;
    now: number;
  }
) {
  const existing = await ctx.db
    .query("seasonEpisodeMappings")
    .withIndex("by_content_season", (q: any) =>
      q.eq("contentId", args.contentId).eq("seasonNumber", args.seasonNumber)
    )
    .collect();
  for (const row of existing) {
    await ctx.db.delete(row._id);
  }
  for (const mapping of args.mappings ?? []) {
    await ctx.db.insert("seasonEpisodeMappings", {
      contentId: args.contentId,
      seasonNumber: args.seasonNumber,
      episodeNumber: mapping.episodeNumber + (args.episodeOffset ?? 0),
      anilistId: mapping.anilistId,
      anilistEpisodeNumber: mapping.anilistEpisodeNumber,
      malId: mapping.malId,
      updatedAt: args.now
    });
  }
}

export const upsertAnimeSeasonMeta = internalMutation({
  args: {
    contentId: v.string(),
    tmdbId: v.string(),
    seasonNumber: v.number(),
    name: v.string(),
    overview: v.optional(v.string()),
    airDate: v.optional(v.string()),
    episodeCount: v.number(),
    anilistId: v.optional(v.string()),
    malId: v.optional(v.number()),
    anilistEpisodeMappings: v.optional(v.array(mappingValidator)),
    episodeOffset: v.optional(v.number()),
    episodes: v.array(episodeValidator)
  },
  handler: async (ctx, args) => {
    const now = Date.now();
    const storedEpisodes = args.episodes.map((episode) => [
      episode.episodeNumber,
      truncate(episode.name, 80) || `Episode ${episode.episodeNumber}`,
      truncate(episode.overview, 120) ?? null,
      episode.runtime ?? null
    ]);
    const payloadHash = hashPayload({
      contentId: args.contentId,
      tmdbId: args.tmdbId,
      seasonNumber: args.seasonNumber,
      anilistId: args.anilistId,
      malId: args.malId,
      episodeOffset: args.episodeOffset,
      mappings: args.anilistEpisodeMappings,
      episodes: storedEpisodes
    });

    const existingSeason = await ctx.db
      .query("seasonEpisodes")
      .withIndex("by_content_season", (q) =>
        q.eq("contentId", args.contentId).eq("seasonNumber", args.seasonNumber)
      )
      .first();

    const existingMappings = await ctx.db
      .query("seasonEpisodeMappings")
      .withIndex("by_content_season", (q: any) =>
        q.eq("contentId", args.contentId).eq("seasonNumber", args.seasonNumber)
      )
      .collect();
    const expectedMappingCount = args.anilistEpisodeMappings?.length ?? 0;
    const mappingsNeedRepair = existingMappings.length !== expectedMappingCount;

    if (!existingSeason || existingSeason.payloadHash !== payloadHash) {
      const seasonPayload = {
        contentId: args.contentId,
        tmdbId: args.tmdbId,
        seasonNumber: args.seasonNumber,
        overview: truncate(args.overview, 180),
        anilistId: args.anilistId,
        anilistEpisodeMappingCount: args.anilistEpisodeMappings?.length,
        episodeOffset: args.episodeOffset,
        episodes: storedEpisodes,
        updatedAt: now,
        payloadHash
      };
      if (existingSeason) {
        await ctx.db.patch(existingSeason._id, seasonPayload);
      } else {
        await ctx.db.insert("seasonEpisodes", seasonPayload);
      }
      await replaceEpisodeMappings(ctx, {
        contentId: args.contentId,
        seasonNumber: args.seasonNumber,
        mappings: args.anilistEpisodeMappings,
        episodeOffset: args.episodeOffset,
        now
      });
    } else if (mappingsNeedRepair) {
      await replaceEpisodeMappings(ctx, {
        contentId: args.contentId,
        seasonNumber: args.seasonNumber,
        mappings: args.anilistEpisodeMappings,
        episodeOffset: args.episodeOffset,
        now
      });
    }

    const existingMeta = await ctx.db
      .query("seasonPlaybackMeta")
      .withIndex("by_content_season", (q) =>
        q.eq("contentId", args.contentId).eq("seasonNumber", args.seasonNumber)
      )
      .first();
    const metaPayload = {
      contentId: args.contentId,
      seasonNumber: args.seasonNumber,
      name: truncate(args.name, 80) || `Season ${args.seasonNumber}`,
      airDate: args.airDate,
      episodeCount: args.episodeCount,
      storedEpisodeCount: storedEpisodes.length,
      anilistId: args.anilistId,
      malId: args.malId,
      anilistEpisodeMappingCount: args.anilistEpisodeMappings?.length,
      episodeOffset: args.episodeOffset,
      mappingVersion: CURRENT_ANIME_MAPPING_VERSION,
      seasonEpisodePayloadHash: payloadHash
    };
    if (existingMeta) {
      await ctx.db.patch(existingMeta._id, metaPayload);
    } else {
      await ctx.db.insert("seasonPlaybackMeta", metaPayload);
    }

    if (args.anilistId) {
      const bookmarkContent = await ctx.db
        .query("bookmarkContent")
        .withIndex("by_content", (q) => q.eq("contentId", args.contentId))
        .first();
      if (bookmarkContent?.isAnime) {
        const partsById = new Map<string, { anilistId: string; malId?: number }>();
        partsById.set(args.anilistId, { anilistId: args.anilistId, malId: args.malId });
        for (const mapping of args.anilistEpisodeMappings ?? []) {
          const part = partsById.get(mapping.anilistId);
          if (part) part.malId ??= mapping.malId;
          else {
            partsById.set(mapping.anilistId, {
              anilistId: mapping.anilistId,
              malId: mapping.malId
            });
          }
        }

        const parts = [...partsById.values()];
        const incomingIds = new Set(parts.map((part) => part.anilistId));
        const existingParts = bookmarkContent.animeIds ?? [];
        const rootIndex = existingParts.findIndex((part) => part.anilistId === args.anilistId);
        const remainingParts = existingParts
          .filter((part) => part.anilistId && !incomingIds.has(part.anilistId))
          .map((part) => ({ anilistId: part.anilistId!, malId: part.malId }));
        const insertAt =
          rootIndex >= 0
            ? existingParts
                .slice(0, rootIndex)
                .filter((part) => part.anilistId && !incomingIds.has(part.anilistId)).length
            : Math.min(Math.max(0, args.seasonNumber - 1), remainingParts.length);
        const orderedParts = [
          ...remainingParts.slice(0, insertAt),
          ...parts,
          ...remainingParts.slice(insertAt)
        ];
        let hasPreviousMalId = false;
        const animeIds = orderedParts
          .filter((part) => {
            if (part.malId !== undefined) {
              hasPreviousMalId = true;
              return true;
            }
            return !hasPreviousMalId;
          })
          .map((part, index) => ({
            number: index + 1,
            anilistId: part.anilistId,
            malId: part.malId
          }));
        await ctx.db.patch(bookmarkContent._id, { animeIds });
      }
    }
  }
});

export const deleteAnimeSeasonMeta = internalMutation({
  args: {
    contentId: v.string(),
    seasonNumber: v.number()
  },
  handler: async (ctx, { contentId, seasonNumber }) => {
    const seasonRows = await ctx.db
      .query("seasonEpisodes")
      .withIndex("by_content_season", (q) =>
        q.eq("contentId", contentId).eq("seasonNumber", seasonNumber)
      )
      .collect();
    const mappingRows = await ctx.db
      .query("seasonEpisodeMappings")
      .withIndex("by_content_season", (q: any) =>
        q.eq("contentId", contentId).eq("seasonNumber", seasonNumber)
      )
      .collect();
    const metaRows = await ctx.db
      .query("seasonPlaybackMeta")
      .withIndex("by_content_season", (q) =>
        q.eq("contentId", contentId).eq("seasonNumber", seasonNumber)
      )
      .collect();

    for (const row of [...seasonRows, ...mappingRows, ...metaRows]) {
      await ctx.db.delete(row._id);
    }

    return {
      seasonRows: seasonRows.length,
      mappingRows: mappingRows.length,
      metaRows: metaRows.length
    };
  }
});

export const deleteAllAnimeSeasonMeta = internalMutation({
  args: {
    contentId: v.string()
  },
  handler: async (ctx, { contentId }) => {
    const seasonRows = await ctx.db
      .query("seasonEpisodes")
      .withIndex("by_content_season", (q) => q.eq("contentId", contentId))
      .collect();
    const mappingRows = await ctx.db
      .query("seasonEpisodeMappings")
      .withIndex("by_content_season", (q: any) => q.eq("contentId", contentId))
      .collect();
    const metaRows = await ctx.db
      .query("seasonPlaybackMeta")
      .withIndex("by_content_season", (q) => q.eq("contentId", contentId))
      .collect();

    for (const row of [...seasonRows, ...mappingRows, ...metaRows]) {
      await ctx.db.delete(row._id);
    }

    return {
      seasonRows: seasonRows.length,
      mappingRows: mappingRows.length,
      metaRows: metaRows.length
    };
  }
});

export const getSeasonPlaybackMeta = query({
  args: {
    contentId: v.string(),
    seasonNumber: v.number(),
    episodeNumber: v.optional(v.number())
  },
  handler: async (ctx, { contentId, seasonNumber, episodeNumber }) => {
    const meta = await ctx.db
      .query("seasonPlaybackMeta")
      .withIndex("by_content_season", (q) =>
        q.eq("contentId", contentId).eq("seasonNumber", seasonNumber)
      )
      .first();
    if (!meta) return null;
    if (meta.mappingVersion !== CURRENT_ANIME_MAPPING_VERSION) return null;

    const mapping = await findEpisodeMapping(
      ctx,
      contentId,
      seasonNumber,
      episodeNumber == null ? undefined : episodeNumber + (meta.episodeOffset ?? 0)
    );

    return {
      seasonNumber,
      name: meta.name,
      airDate: meta.airDate,
      episodeCount: meta.episodeCount,
      anilistId: mapping?.anilistId ?? meta.anilistId,
      malId: mapping?.malId ?? meta.malId,
      anilistEpisodeMappingCount: meta.anilistEpisodeMappingCount,
      anilistEpisodeMappings: mapping
        ? [toPlaybackMapping(mapping, episodeNumber ?? mapping.episodeNumber)]
        : undefined
    };
  }
});

export const getSeasonPlaybackMetaInternal = internalQuery({
  args: {
    contentId: v.string(),
    seasonNumber: v.number(),
    episodeNumber: v.optional(v.number())
  },
  handler: async (ctx, { contentId, seasonNumber, episodeNumber }) => {
    const meta = await ctx.db
      .query("seasonPlaybackMeta")
      .withIndex("by_content_season", (q) =>
        q.eq("contentId", contentId).eq("seasonNumber", seasonNumber)
      )
      .first();
    if (!meta) return null;
    if (meta.mappingVersion !== CURRENT_ANIME_MAPPING_VERSION) return null;

    const episodeMapping = await findEpisodeMapping(
      ctx,
      contentId,
      seasonNumber,
      episodeNumber == null ? undefined : episodeNumber + (meta.episodeOffset ?? 0)
    );
    if (episodeNumber != null && !episodeMapping) return null;

    return {
      seasonNumber,
      name: meta.name,
      airDate: meta.airDate,
      episodeCount: meta.episodeCount,
      anilistId: episodeMapping?.anilistId ?? meta.anilistId,
      malId: episodeMapping?.malId ?? meta.malId,
      anilistEpisodeMappingCount: meta.anilistEpisodeMappingCount,
      anilistEpisodeMappings: episodeMapping
        ? [toPlaybackMapping(episodeMapping, episodeNumber ?? episodeMapping.episodeNumber)]
        : undefined
    };
  }
});

export const getBookmarkAnimeIdsInternal = internalQuery({
  args: { contentId: v.string() },
  handler: async (ctx, { contentId }) => {
    const bookmarkContent = await ctx.db
      .query("bookmarkContent")
      .withIndex("by_content", (q) => q.eq("contentId", contentId))
      .first();
    return bookmarkContent?.animeIds ?? [];
  }
});
