import { paginationOptsValidator } from "convex/server";
import { v } from "convex/values";
import { getOneFrom, getOrThrow } from "convex-helpers/server/relationships";
import { viewerMutation, viewerQuery } from "../../lib/auth";
import { type MutationCtx, type QueryCtx } from "../../_generated/server";
import {
  fromImageWire,
  parseContentId,
  toImageWire,
  type ContentType
} from "@content/contentMetadata";

const folderNameValidator = v.string();
const MAX_SCAN_ROWS = 300;

function normalizeFolderName(raw: string) {
  return raw.trim().replace(/\s+/g, " ");
}

function toStoredFolder(selector: string | null) {
  return selector === null ? undefined : selector;
}

function entriesForFolder(ctx: QueryCtx, clerkUserId: string, selector: string | null | undefined) {
  if (selector === undefined) {
    return ctx.db
      .query("bookmark")
      .withIndex("by_clerk_added", (q) => q.eq("clerkUserId", clerkUserId).gt("addedAt", 0))
      .order("desc");
  }
  return ctx.db
    .query("bookmark")
    .withIndex("by_clerk_folder", (q) =>
      q.eq("clerkUserId", clerkUserId).eq("folder", toStoredFolder(selector))
    )
    .order("desc");
}

async function locateEntry(ctx: QueryCtx, clerkUserId: string, contentId: string) {
  return ctx.db
    .query("bookmark")
    .withIndex("by_clerk_content", (q) =>
      q.eq("clerkUserId", clerkUserId).eq("contentId", contentId)
    )
    .first();
}

function locateContent(ctx: QueryCtx, contentId: string) {
  return getOneFrom(ctx.db, "bookmarkContent", "by_content", contentId, "contentId");
}

function buildGridItem(
  entry: { contentId: string; folder?: string; status?: { value?: string; season?: number } },
  content: {
    title: string;
    posterUrl: string;
    isAnime?: boolean;
    animeIds?: Array<{ number: number; anilistId?: string; malId?: number }>;
  }
) {
  const parsed = parseContentId(entry.contentId);
  return {
    _id: entry.contentId,
    title: content.title,
    type: parsed?.type || "movie",
    posterUrl: fromImageWire(content.posterUrl),
    tmdbId: parsed?.tmdbId || "",
    bookmarkFolder: entry.folder,
    bookmarkStatus: entry.status,
    isAnime: content.isAnime,
    animeIds: content.animeIds
  };
}

async function hydrate(
  ctx: QueryCtx,
  entries: Array<{
    contentId: string;
    folder?: string;
    status?: { value?: string; season?: number };
  }>
) {
  const uniqueContentIds = Array.from(new Set(entries.map((entry) => entry.contentId)));
  const resolved = await Promise.all(
    uniqueContentIds.map(
      async (contentId) => [contentId, await locateContent(ctx, contentId)] as const
    )
  );
  const contentById = new Map(resolved);
  const items: ReturnType<typeof buildGridItem>[] = [];
  for (const entry of entries) {
    const content = contentById.get(entry.contentId);
    if (content) items.push(buildGridItem(entry, content));
  }
  return items;
}

async function aggregateFolderSummary(ctx: QueryCtx, clerkUserId: string) {
  const counts = new Map<string, number>();
  let unsorted = 0;
  const rows = await ctx.db
    .query("bookmark")
    .withIndex("by_clerk_folder", (q) => q.eq("clerkUserId", clerkUserId))
    .collect();
  for (const row of rows) {
    if (row.folder) counts.set(row.folder, (counts.get(row.folder) ?? 0) + 1);
    else unsorted += 1;
  }
  return {
    total: rows.length,
    unsorted,
    folders: Array.from(counts.entries())
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => a.name.localeCompare(b.name))
  };
}

async function findByTitle(
  ctx: QueryCtx,
  clerkUserId: string,
  term: string,
  selector: string | null | undefined
) {
  const rows = await entriesForFolder(ctx, clerkUserId, selector).take(MAX_SCAN_ROWS);
  const hydrated = await hydrate(ctx, rows);
  const needle = term.toLowerCase();
  const matches: typeof hydrated = [];
  for (const item of hydrated) if (item.title.toLowerCase().includes(needle)) matches.push(item);
  return matches;
}

async function getCountsDoc(ctx: QueryCtx, clerkUserId: string) {
  return ctx.db
    .query("bookmarkCounts")
    .withIndex("by_clerk", (q) => q.eq("clerkUserId", clerkUserId))
    .first();
}

async function getIdsDoc(ctx: QueryCtx, clerkUserId: string) {
  return ctx.db
    .query("bookmarkIds")
    .withIndex("by_clerk", (q) => q.eq("clerkUserId", clerkUserId))
    .first();
}

async function scanBookmark(ctx: QueryCtx, clerkUserId: string) {
  return ctx.db
    .query("bookmark")
    .withIndex("by_clerk_added", (q) => q.eq("clerkUserId", clerkUserId).gt("addedAt", 0))
    .collect();
}

async function ensureIdsDoc(ctx: MutationCtx, clerkUserId: string) {
  const existing = await getIdsDoc(ctx, clerkUserId);
  if (existing) return existing;
  const rows = await scanBookmark(ctx, clerkUserId);
  const id = await ctx.db.insert("bookmarkIds", {
    clerkUserId,
    contentIds: rows.map((row) => row.contentId)
  });
  return getOrThrow(ctx, id);
}

async function ensureCountsDoc(ctx: MutationCtx, clerkUserId: string) {
  const existing = await getCountsDoc(ctx, clerkUserId);
  if (existing) return existing;
  const rows = await scanBookmark(ctx, clerkUserId);
  const counts = new Map<string, number>();
  let unsorted = 0;
  for (const row of rows) {
    if (row.folder) counts.set(row.folder, (counts.get(row.folder) ?? 0) + 1);
    else unsorted += 1;
  }
  const _id = await ctx.db.insert("bookmarkCounts", {
    clerkUserId,
    total: rows.length,
    unsorted,
    folderCounts: Array.from(counts.entries()).map(([name, count]) => ({ name, count }))
  });
  return getOrThrow(ctx, _id);
}

async function addContentId(
  ctx: MutationCtx,
  clerkUserId: string,
  contentId: string,
  existingIdsDoc?: Awaited<ReturnType<typeof ensureIdsDoc>>,
  existingCountsDoc?: Awaited<ReturnType<typeof ensureCountsDoc>>
) {
  const idsDoc = existingIdsDoc ?? (await ensureIdsDoc(ctx, clerkUserId));
  await ctx.db.patch(idsDoc._id, { contentIds: [...idsDoc.contentIds, contentId] });
  const countsDoc = existingCountsDoc ?? (await ensureCountsDoc(ctx, clerkUserId));
  await ctx.db.patch(countsDoc._id, {
    total: countsDoc.total + 1,
    unsorted: countsDoc.unsorted + 1
  });
}

async function removeContentIds(
  ctx: MutationCtx,
  clerkUserId: string,
  removed: Array<{ contentId: string; folder?: string }>
) {
  if (removed.length === 0) return;
  const idsDoc = await ensureIdsDoc(ctx, clerkUserId);
  const removedSet = new Set(removed.map((row) => row.contentId));
  await ctx.db.patch(idsDoc._id, {
    contentIds: idsDoc.contentIds.filter((id) => !removedSet.has(id))
  });
  const countsDoc = await ensureCountsDoc(ctx, clerkUserId);
  const fromCounts = new Map<string | undefined, number>();
  for (const row of removed) fromCounts.set(row.folder, (fromCounts.get(row.folder) ?? 0) + 1);
  let folderCounts = countsDoc.folderCounts;
  let unsorted = countsDoc.unsorted;
  for (const [folder, count] of fromCounts) {
    if (folder) {
      folderCounts = folderCounts
        .map((f) => (f.name === folder ? { ...f, count: f.count - count } : f))
        .filter((f) => f.count > 0);
    } else {
      unsorted = Math.max(0, unsorted - count);
    }
  }
  await ctx.db.patch(countsDoc._id, {
    total: Math.max(0, countsDoc.total - removed.length),
    unsorted,
    folderCounts
  });
}

async function moveFolderCounts(
  ctx: MutationCtx,
  clerkUserId: string,
  fromFolder: string | undefined,
  toFolder: string | undefined,
  count: number
) {
  if (count === 0 || fromFolder === toFolder) return;
  const countsDoc = await ensureCountsDoc(ctx, clerkUserId);
  let folderCounts = countsDoc.folderCounts;
  let unsorted = countsDoc.unsorted;
  if (fromFolder) {
    folderCounts = folderCounts
      .map((f) => (f.name === fromFolder ? { ...f, count: f.count - count } : f))
      .filter((f) => f.count > 0);
  } else {
    unsorted = Math.max(0, unsorted - count);
  }
  if (toFolder) {
    const hasTarget = folderCounts.some((f) => f.name === toFolder);
    folderCounts = hasTarget
      ? folderCounts.map((f) => (f.name === toFolder ? { ...f, count: f.count + count } : f))
      : [...folderCounts, { name: toFolder, count }];
  } else {
    unsorted += count;
  }
  await ctx.db.patch(countsDoc._id, { folderCounts, unsorted });
}

async function renameFolderInCounts(
  ctx: MutationCtx,
  clerkUserId: string,
  source: string,
  target: string,
  fallbackCount: number
) {
  const countsDoc = await ensureCountsDoc(ctx, clerkUserId);
  const sourceEntry = countsDoc.folderCounts.find((f) => f.name === source);
  const count = sourceEntry?.count ?? fallbackCount;
  let folderCounts = countsDoc.folderCounts.filter((f) => f.name !== source);
  const targetEntry = folderCounts.find((f) => f.name === target);
  folderCounts = targetEntry
    ? folderCounts.map((f) => (f.name === target ? { ...f, count: f.count + count } : f))
    : [...folderCounts, { name: target, count }];
  await ctx.db.patch(countsDoc._id, { folderCounts });
}

export const listBookmark = viewerQuery({
  args: {
    paginationOpts: paginationOptsValidator,
    folder: v.optional(v.union(v.string(), v.null())),
    search: v.optional(v.string()),
    status: v.optional(v.string())
  },
  handler: async (ctx, { paginationOpts, folder, search, status }) => {
    const clerkUserId = ctx.viewerId;
    const term = search?.trim();
    if (term || status) {
      const rows = await entriesForFolder(ctx, clerkUserId, folder).collect();
      const statusRows = status
        ? rows.filter((row) =>
            status === "unset" ? !row.status?.value : row.status?.value === status
          )
        : rows;
      const matches = term
        ? (await hydrate(ctx, statusRows)).filter((item) =>
            item.title.toLowerCase().includes(term.toLowerCase())
          )
        : await hydrate(ctx, statusRows);
      const cursor = paginationOpts.cursor === null ? 0 : Number(paginationOpts.cursor);
      const start = Number.isFinite(cursor) && cursor >= 0 ? cursor : 0;
      const end = start + paginationOpts.numItems;
      return {
        page: matches.slice(start, end),
        isDone: end >= matches.length,
        continueCursor: String(end)
      };
    }
    const paged = await entriesForFolder(ctx, clerkUserId, folder).paginate(paginationOpts);
    return { ...paged, page: await hydrate(ctx, paged.page) };
  }
});

export const listBookmarkContentIds = viewerQuery({
  args: {},
  handler: async (ctx) => {
    const idsDoc = await getIdsDoc(ctx, ctx.viewerId);
    if (idsDoc) return idsDoc.contentIds;
    const rows = await entriesForFolder(ctx, ctx.viewerId, undefined).collect();
    return rows.map((row) => row.contentId);
  }
});

export const listRecommendationSeeds = viewerQuery({
  args: { folder: v.optional(v.string()), limit: v.optional(v.number()) },
  handler: async (ctx, { folder, limit = 45 }) => {
    const clerkUserId = ctx.viewerId;
    const fetchLimit = Math.max(1, Math.min(100, limit));
    const rows = await entriesForFolder(ctx, clerkUserId, folder).take(fetchLimit);
    const seeds: Array<{ tmdbId: string; type: ContentType }> = [];
    for (const row of rows) {
      const parsed = parseContentId(row.contentId);
      if (parsed) seeds.push({ tmdbId: parsed.tmdbId, type: parsed.type });
    }
    return seeds;
  }
});

export const listFolders = viewerQuery({
  args: {},
  handler: async (ctx) => {
    const clerkUserId = ctx.viewerId;
    const countsDoc = await getCountsDoc(ctx, clerkUserId);
    if (countsDoc) {
      return countsDoc.folderCounts.map((folder) => folder.name).sort((a, b) => a.localeCompare(b));
    }
    return (await aggregateFolderSummary(ctx, clerkUserId)).folders.map((folder) => folder.name);
  }
});

export const listBookmarkSummary = viewerQuery({
  args: {},
  handler: async (ctx) => {
    const clerkUserId = ctx.viewerId;
    const countsDoc = await getCountsDoc(ctx, clerkUserId);
    if (countsDoc) {
      return {
        total: countsDoc.total,
        unsorted: countsDoc.unsorted,
        folders: [...countsDoc.folderCounts].sort((a, b) => a.name.localeCompare(b.name))
      };
    }
    return aggregateFolderSummary(ctx, clerkUserId);
  }
});

export const deleteFolder = viewerMutation({
  args: { name: folderNameValidator },
  handler: async (ctx, { name }) => {
    const clerkUserId = ctx.viewerId;
    const normalizedName = normalizeFolderName(name);
    const rows = await entriesForFolder(ctx, clerkUserId, normalizedName).collect();
    await Promise.all(rows.map((row) => ctx.db.patch(row._id, { folder: undefined })));
    await moveFolderCounts(ctx, clerkUserId, normalizedName, undefined, rows.length);
  }
});

export const renameFolder = viewerMutation({
  args: { from: folderNameValidator, to: folderNameValidator },
  handler: async (ctx, { from, to }) => {
    const clerkUserId = ctx.viewerId;
    const source = normalizeFolderName(from);
    const target = normalizeFolderName(to);
    if (!source || !target || source === target) return;
    const rows = await entriesForFolder(ctx, clerkUserId, source).collect();
    await Promise.all(rows.map((row) => ctx.db.patch(row._id, { folder: target })));
    await renameFolderInCounts(ctx, clerkUserId, source, target, rows.length);
  }
});

export const removeBookmarkEntries = viewerMutation({
  args: { contentIds: v.array(v.string()) },
  handler: async (ctx, { contentIds }) => {
    const clerkUserId = ctx.viewerId;
    const uniqueIds = Array.from(new Set(contentIds));
    const rows = await Promise.all(uniqueIds.map((id) => locateEntry(ctx, clerkUserId, id)));
    const validRows = rows.filter((row): row is NonNullable<typeof row> => row !== null);
    await Promise.all(validRows.map((row) => ctx.db.delete(row._id)));
    if (validRows.length === 0) return;
    await removeContentIds(
      ctx,
      clerkUserId,
      validRows.map((row) => ({ contentId: row.contentId, folder: row.folder }))
    );
  }
});

export const setBookmarkFolderForEntries = viewerMutation({
  args: {
    contentIds: v.array(v.string()),
    folder: v.optional(folderNameValidator)
  },
  handler: async (ctx, { contentIds, folder }) => {
    const clerkUserId = ctx.viewerId;
    const normalized = folder ? normalizeFolderName(folder) : undefined;
    const uniqueIds = Array.from(new Set(contentIds));
    const rows = await Promise.all(uniqueIds.map((id) => locateEntry(ctx, clerkUserId, id)));
    const validRows = rows.filter((row): row is NonNullable<typeof row> => row !== null);
    const movedRows = validRows.filter((row) => row.folder !== normalized);
    const movedAt = Date.now();
    await Promise.all(
      movedRows.map((row, index) =>
        ctx.db.patch(row._id, { folder: normalized, addedAt: movedAt + index })
      )
    );

    const fromCounts = new Map<string | undefined, number>();
    for (const row of movedRows) fromCounts.set(row.folder, (fromCounts.get(row.folder) ?? 0) + 1);
    for (const [fromFolder, count] of fromCounts) {
      await moveFolderCounts(ctx, clerkUserId, fromFolder, normalized, count);
    }
  }
});

export const toggleBookmarkEntry = viewerMutation({
  args: {
    contentId: v.string(),
    title: v.string(),
    posterUrl: v.string(),
    isAnime: v.optional(v.boolean()),
    status: v.optional(v.object({ value: v.optional(v.string()), season: v.optional(v.number()) })),
    animeIds: v.array(
      v.object({
        number: v.number(),
        anilistId: v.optional(v.string()),
        malId: v.optional(v.number())
      })
    ),
    inBookmark: v.boolean()
  },
  handler: async (ctx, args) => {
    const alreadyIn = Boolean(await locateEntry(ctx, ctx.viewerId, args.contentId));

    if (!args.inBookmark) {
      if (!alreadyIn) return;
      const entry = await locateEntry(ctx, ctx.viewerId, args.contentId);
      if (entry) await ctx.db.delete(entry._id);
      await removeContentIds(ctx, ctx.viewerId, [
        { contentId: args.contentId, folder: entry?.folder }
      ]);
      return;
    }
    if (alreadyIn) return;

    const idsDoc = await ensureIdsDoc(ctx, ctx.viewerId);
    const countsDoc = await ensureCountsDoc(ctx, ctx.viewerId);

    const wirePoster = toImageWire(args.posterUrl);
    const content = await locateContent(ctx, args.contentId);
    const animeIds = args.animeIds;
    animeIds.sort((a, b) => a.number - b.number);
    if (!content) {
      await ctx.db.insert("bookmarkContent", {
        contentId: args.contentId,
        title: args.title,
        posterUrl: wirePoster,
        isAnime: args.isAnime,
        animeIds
      });
    } else {
      const patch: {
        title?: string;
        posterUrl?: string;
        isAnime?: boolean;
        animeIds?: Array<{ number: number; anilistId?: string; malId?: number }>;
      } = {};
      if (content.title !== args.title) patch.title = args.title;
      if (content.posterUrl !== wirePoster) patch.posterUrl = wirePoster;
      if (args.isAnime && !content.isAnime) patch.isAnime = true;
      if (animeIds.length > 0) patch.animeIds = animeIds;
      if (Object.keys(patch).length > 0) await ctx.db.patch(content._id, patch);
    }
    await ctx.db.insert("bookmark", {
      clerkUserId: ctx.viewerId,
      contentId: args.contentId,
      addedAt: Date.now(),
      ...(args.status ? { status: args.status } : {})
    });
    await addContentId(ctx, ctx.viewerId, args.contentId, idsDoc, countsDoc);
  }
});

export const setBookmarkAnimeIds = viewerMutation({
  args: {
    contentId: v.string(),
    animeIds: v.array(
      v.object({
        number: v.number(),
        anilistId: v.optional(v.string()),
        malId: v.optional(v.number())
      })
    ),
    isAnime: v.optional(v.boolean())
  },
  handler: async (ctx, args) => {
    const entry = await locateEntry(ctx, ctx.viewerId, args.contentId);
    if (!entry) return;
    const content = await locateContent(ctx, args.contentId);
    if (!content) return;
    const patch: {
      animeIds?: Array<{ number: number; anilistId?: string; malId?: number }>;
      isAnime?: boolean;
    } = {};
    patch.animeIds = args.animeIds;
    if (args.isAnime) patch.isAnime = true;
    if (Object.keys(patch).length > 0) await ctx.db.patch(content._id, patch);
  }
});

export const setBookmarkFolder = viewerMutation({
  args: { contentId: v.string(), folder: v.optional(folderNameValidator) },
  handler: async (ctx, { contentId, folder }) => {
    const clerkUserId = ctx.viewerId;
    const entry = await locateEntry(ctx, clerkUserId, contentId);
    if (!entry) throw new Error("Bookmark item not found");
    const normalized = folder ? normalizeFolderName(folder) : undefined;
    if (entry.folder === normalized) return;
    await ctx.db.patch(entry._id, { folder: normalized, addedAt: Date.now() });
    await moveFolderCounts(ctx, clerkUserId, entry.folder, normalized, 1);
  }
});

export const setBookmarkStatus = viewerMutation({
  args: {
    contentId: v.string(),
    status: v.union(
      v.object({ value: v.optional(v.string()), season: v.optional(v.number()) }),
      v.null()
    )
  },
  handler: async (ctx, { contentId, status }) => {
    const entry = await locateEntry(ctx, ctx.viewerId, contentId);
    if (!entry) throw new Error("Bookmark item not found");
    if (
      entry.status?.value === (status ?? undefined)?.value &&
      entry.status?.season === (status ?? undefined)?.season
    )
      return;
    await ctx.db.patch(entry._id, { status: status ?? undefined });
  }
});
