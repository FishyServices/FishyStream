import { v } from "convex/values";
import { internal } from "../../_generated/api";
import type { Id } from "../../_generated/dataModel";
import { action, internalMutation, internalQuery } from "../../_generated/server";
import { viewerMutation, viewerQuery } from "../../lib/auth";
import { getAniListMediaById, resolveAniListId } from "@fishy/providers/anime/anilist";
import { parseContentId } from "@content/contentMetadata";
import { decryptCredential, encryptCredential } from "./credentialCrypto";

const provider = v.union(v.literal("anilist"), v.literal("myanimelist"));
type Provider = "anilist" | "myanimelist";
const MAL_CLIENT_SECRET = process.env.MAL_CLIENT_SECRET;

function errorDetail(body: string) {
  try {
    const parsed = JSON.parse(body) as {
      message?: string;
      error?: string;
      error_description?: string;
    };
    return parsed.error_description ?? parsed.message ?? parsed.error ?? body;
  } catch {
    return body;
  }
}

export const list = viewerQuery({
  args: {},
  handler: async (ctx) => {
    const accounts = await ctx.db
      .query("animeAccounts")
      .withIndex("by_clerk_provider", (q) => q.eq("clerkUserId", ctx.viewerId))
      .collect();
    return accounts.map(
      ({ _id, provider, externalUserId, username, syncEnabled, connectedAt }) => ({
        _id,
        provider,
        externalUserId,
        username,
        syncEnabled: syncEnabled ?? false,
        connectedAt
      })
    );
  }
});

export const setSyncEnabled = viewerMutation({
  args: { provider, enabled: v.boolean() },
  handler: async (ctx, args) => {
    const account = await ctx.db
      .query("animeAccounts")
      .withIndex("by_clerk_provider", (q) =>
        q.eq("clerkUserId", ctx.viewerId).eq("provider", args.provider)
      )
      .unique();
    if (!account) throw new Error("Connect this account before enabling progress sync");
    await ctx.db.patch(account._id, { syncEnabled: args.enabled });
  }
});

export const remove = viewerMutation({
  args: { provider },
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("animeAccounts")
      .withIndex("by_clerk_provider", (q) =>
        q.eq("clerkUserId", ctx.viewerId).eq("provider", args.provider)
      )
      .unique();
    if (existing) await ctx.db.delete(existing._id);
  }
});

export const finishAniListConnection = action({
  args: { accessToken: v.string() },
  handler: async (ctx, { accessToken }): Promise<{ username: string }> => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) throw new Error("Sign in before connecting AniList");
    const response = await fetch("https://graphql.anilist.co", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${accessToken}` },
      body: JSON.stringify({ query: "query { Viewer { id name } }" })
    });
    if (!response.ok) throw new Error("Could not read your AniList profile");
    const result = (await response.json()) as {
      data?: { Viewer?: { id?: number; name?: string } };
    };
    const viewer = result.data?.Viewer;
    if (viewer?.id == null || !viewer.name) throw new Error("AniList returned an invalid profile");
    await ctx.runMutation(internal.domains.accounts.animeAccounts.saveForViewer, {
      clerkUserId: identity.subject,
      provider: "anilist",
      externalUserId: String(viewer.id),
      username: viewer.name,
      encryptedCredential: await encryptCredential({ accessToken })
    });
    return { username: viewer.name };
  }
});

export const finishMyAnimeListConnection = action({
  args: {
    code: v.string(),
    codeVerifier: v.string(),
    clientId: v.string(),
    redirectUri: v.string()
  },
  handler: async (ctx, args): Promise<{ username: string }> => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) throw new Error("Sign in before connecting MyAnimeList");
    const tokenResponse = await fetch("https://myanimelist.net/v1/oauth2/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: args.clientId,
        ...(MAL_CLIENT_SECRET ? { client_secret: MAL_CLIENT_SECRET } : {}),
        code: args.code,
        code_verifier: args.codeVerifier,
        grant_type: "authorization_code",
        redirect_uri: args.redirectUri
      })
    });
    if (!tokenResponse.ok) {
      const detail = errorDetail((await tokenResponse.text()).slice(0, 400));
      throw new Error(`MyAnimeList authorization failed (${tokenResponse.status}): ${detail}`);
    }
    const token = (await tokenResponse.json()) as MalToken;
    if (!token.access_token || !token.refresh_token)
      throw new Error("MyAnimeList did not return usable credentials");
    const profileResponse = await fetch("https://api.myanimelist.net/v2/users/@me", {
      headers: {
        Authorization: `Bearer ${token.access_token}`,
        "X-MAL-CLIENT-ID": args.clientId
      }
    });
    if (!profileResponse.ok) throw new Error("Could not read your MyAnimeList profile");
    const profile = (await profileResponse.json()) as { id?: number; name?: string };
    if (profile.id == null || !profile.name)
      throw new Error("MyAnimeList returned an invalid profile");
    await ctx.runMutation(internal.domains.accounts.animeAccounts.saveForViewer, {
      clerkUserId: identity.subject,
      provider: "myanimelist",
      externalUserId: String(profile.id),
      username: profile.name,
      encryptedCredential: await encryptCredential({
        accessToken: token.access_token,
        refreshToken: token.refresh_token,
        expiresAt: Date.now() + (token.expires_in ?? 0) * 1000,
        clientId: args.clientId
      })
    });
    return { username: profile.name };
  }
});

type MalToken = {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
};

export const syncOne = action({
  args: { provider, contentId: v.string() },
  handler: async (ctx, args): Promise<{ synced: number; skipped: number }> => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) throw new Error("Sign in before syncing anime progress");
    const { account, row, animeAddress } = await ctx.runQuery(
      internal.domains.accounts.animeAccounts.syncDataForViewer,
      {
        clerkUserId: identity.subject,
        provider: args.provider,
        contentId: args.contentId
      }
    );
    if (!account?.encryptedCredential) throw new Error("Reconnect this account before syncing");
    if (!row) return { synced: 0, skipped: 1 };
    const matched = await syncProvider(
      args.provider,
      account.encryptedCredential,
      account.externalUserId,
      [{ ...row, ...animeAddress }]
    );
    if (matched.credential) {
      await ctx.runMutation(internal.domains.accounts.animeAccounts.updateCredential, {
        accountId: account._id,
        encryptedCredential: matched.credential
      });
    }
    return { synced: matched.synced, skipped: matched.skipped };
  }
});

type LocalProgress = {
  contentId: string;
  title: string;
  seasonNumber?: number;
  episodeNumber?: number;
  positionSeconds?: number;
  durationSeconds?: number;
  watchedAt?: number;
  anilistId?: string;
  malId?: number;
  anilistEpisodeNumber?: number;
};

const delay = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds));

function isAniListRateLimit(error: unknown) {
  if (!(error instanceof Error)) return false;
  return (
    ("status" in error && error.status === 429) || /\b429\b|too many requests/i.test(error.message)
  );
}

async function resolveAniListIdWithRetry(args: {
  title: string;
  season: number;
  mediaType: "movie" | "tv";
}) {
  try {
    return await resolveAniListId(args);
  } catch (error) {
    if (!isAniListRateLimit(error)) throw error;
    await delay(60_000);
    return resolveAniListId(args);
  }
}

async function getAniListMediaWithRetry(id: string) {
  try {
    return await getAniListMediaById(id);
  } catch (error) {
    if (!isAniListRateLimit(error)) throw error;
    await delay(60_000);
    return getAniListMediaById(id);
  }
}

async function aniListGraphql<T>(
  token: string,
  query: string,
  variables?: Record<string, unknown>
) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const response = await fetch("https://graphql.anilist.co", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ query, variables })
    });
    const payload = (await response.json()) as {
      data?: T;
      errors?: Array<{ message?: string; status?: number }>;
    };
    const rateLimited =
      response.status === 429 || payload.errors?.some((error) => error.status === 429);
    if (rateLimited && attempt === 0) {
      const retryAfter = Number(response.headers.get("Retry-After"));
      await delay(Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 60_000);
      continue;
    }
    if (!response.ok || payload.errors?.length) {
      throw new Error(
        payload.errors?.[0]?.message ?? `AniList request failed (${response.status})`
      );
    }
    if (!payload.data) throw new Error("AniList returned no data");
    return payload.data;
  }
  throw new Error("AniList rate limit remained active after retrying");
}

async function syncProvider(
  provider: Provider,
  encryptedCredential: string,
  anilistUserId: string,
  rows: LocalProgress[]
) {
  const credentials = await decryptCredential<Record<string, string | number>>(encryptedCredential);
  let aniListToken = String(credentials.accessToken ?? "");
  let malToken = String(credentials.accessToken ?? "");
  let newCredential: string | undefined;
  if (provider === "myanimelist") {
    const expiresAt = Number(credentials.expiresAt ?? 0);
    if (expiresAt < Date.now() + 30_000) {
      const response = await fetch("https://myanimelist.net/v1/oauth2/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          client_id: String(credentials.clientId),
          ...(MAL_CLIENT_SECRET ? { client_secret: MAL_CLIENT_SECRET } : {}),
          grant_type: "refresh_token",
          refresh_token: String(credentials.refreshToken)
        })
      });
      if (!response.ok) throw new Error("MyAnimeList authorization expired; reconnect the account");
      const refreshed = (await response.json()) as MalToken;
      if (!refreshed.access_token || !refreshed.refresh_token)
        throw new Error("MyAnimeList did not refresh its credentials");
      credentials.accessToken = refreshed.access_token;
      credentials.refreshToken = refreshed.refresh_token;
      credentials.expiresAt = Date.now() + (refreshed.expires_in ?? 0) * 1000;
      malToken = refreshed.access_token;
      newCredential = await encryptCredential(credentials);
    }
  }

  let synced = 0;
  let skipped = 0;
  for (const row of rows) {
    if (!row.title.trim()) {
      skipped += 1;
      continue;
    }
    const contentType = parseContentId(row.contentId)?.type;
    if (!contentType) {
      skipped += 1;
      continue;
    }
    const movieCompleted =
      contentType === "movie" &&
      row.positionSeconds != null &&
      row.durationSeconds != null &&
      row.durationSeconds > 0 &&
      row.positionSeconds / row.durationSeconds >= 0.95;
    if (contentType === "movie" && !movieCompleted) continue;
    let animeId: string | null;
    let media;
    try {
      animeId =
        row.anilistId ??
        (await resolveAniListIdWithRetry({
          title: row.title,
          season: row.seasonNumber ?? 1,
          mediaType: contentType
        }));
      if (!animeId) {
        skipped += 1;
        continue;
      }
      media = await getAniListMediaWithRetry(animeId);
    } catch {
      skipped += 1;
      continue;
    }
    if (!media) {
      skipped += 1;
      continue;
    }
    const targetId =
      provider === "anilist" ? String(media.id) : String(row.malId ?? media.idMal ?? "");
    if (!targetId) {
      skipped += 1;
      continue;
    }
    const localEpisode =
      contentType === "movie" ? 1 : (row.anilistEpisodeNumber ?? row.episodeNumber ?? 0);
    if (localEpisode === 0) continue;
    const completed = movieCompleted || (media.episodes != null && localEpisode >= media.episodes);
    if (provider === "anilist") {
      type AniListEntry = {
        status?: string;
        score?: number;
        repeat?: number;
        priority?: number;
        private?: boolean;
        notes?: string;
        hiddenFromStatusLists?: boolean;
        customLists?: Array<{ name: string; enabled: boolean }>;
        advancedScores?: Record<string, number>;
        startedAt?: { year?: number; month?: number; day?: number };
        completedAt?: { year?: number; month?: number; day?: number };
      };
      let existing: AniListEntry | null = null;
      try {
        const result = await aniListGraphql<{ MediaList?: AniListEntry | null }>(
          aniListToken,
          "query ($mediaId: Int!, $userId: Int!) { MediaList(mediaId: $mediaId, userId: $userId) { status score repeat priority private notes hiddenFromStatusLists customLists(asArray: true) advancedScores startedAt { year month day } completedAt { year month day } } }",
          { mediaId: media.id, userId: Number(anilistUserId) }
        );
        existing = result.MediaList ?? null;
      } catch (error) {
        console.warn("[AniList progress sync] Could not read existing list entry", error);
      }

      try {
        await aniListGraphql(
          aniListToken,
          "mutation ($mediaId: Int!, $progress: Int!, $status: MediaListStatus, $score: Float, $repeat: Int, $priority: Int, $private: Boolean, $notes: String, $hiddenFromStatusLists: Boolean, $customLists: [String!], $advancedScores: [Float!], $startedAt: FuzzyDateInput, $completedAt: FuzzyDateInput) { SaveMediaListEntry(mediaId: $mediaId, progress: $progress, status: $status, score: $score, repeat: $repeat, priority: $priority, private: $private, notes: $notes, hiddenFromStatusLists: $hiddenFromStatusLists, customLists: $customLists, advancedScores: $advancedScores, startedAt: $startedAt, completedAt: $completedAt) { id } }",
          {
            mediaId: media.id,
            progress: localEpisode,
            status: existing?.status ?? (completed ? "COMPLETED" : "CURRENT"),
            score: existing?.score,
            repeat: existing?.repeat,
            priority: existing?.priority,
            private: existing?.private,
            notes: existing?.notes,
            hiddenFromStatusLists: existing?.hiddenFromStatusLists,
            customLists: existing?.customLists
              ?.filter((list) => list.enabled)
              .map((list) => list.name),
            advancedScores: existing?.advancedScores
              ? Object.values(existing.advancedScores)
              : undefined,
            startedAt: existing?.startedAt,
            completedAt: existing?.completedAt
          }
        );
      } catch {
        skipped += 1;
        continue;
      }
    } else {
      const response = await fetch(
        `https://api.myanimelist.net/v2/anime/${targetId}/my_list_status`,
        {
          method: "PATCH",
          headers: {
            Authorization: `Bearer ${malToken}`,
            "X-MAL-CLIENT-ID": String(credentials.clientId),
            "Content-Type": "application/x-www-form-urlencoded"
          },
          body: new URLSearchParams({
            num_watched_episodes: String(localEpisode),
            status: completed ? "completed" : "watching"
          })
        }
      );
      if (!response.ok) {
        const detail = errorDetail((await response.text()).slice(0, 400));
        throw new Error(`MyAnimeList progress update failed (${response.status}): ${detail}`);
      }
    }
    synced += 1;
  }
  return { synced, skipped, credential: newCredential };
}

export const syncDataForViewer = internalQuery({
  args: { clerkUserId: v.string(), provider, contentId: v.string() },
  handler: async (ctx, args) => {
    const [account, row] = await Promise.all([
      ctx.db
        .query("animeAccounts")
        .withIndex("by_clerk_provider", (q) =>
          q.eq("clerkUserId", args.clerkUserId).eq("provider", args.provider)
        )
        .unique(),
      ctx.db
        .query("mediaState")
        .withIndex("by_clerk_content", (q) =>
          q.eq("clerkUserId", args.clerkUserId).eq("contentId", args.contentId)
        )
        .first()
    ]);
    if (!row || row.seasonNumber == null) return { account, row, animeAddress: {} };

    const meta = await ctx.db
      .query("seasonPlaybackMeta")
      .withIndex("by_content_season", (q) =>
        q.eq("contentId", args.contentId).eq("seasonNumber", row.seasonNumber!)
      )
      .first();
    const mapping =
      row.episodeNumber == null
        ? null
        : await ctx.db
            .query("seasonEpisodeMappings")
            .withIndex("by_content_season_episode", (q) =>
              q
                .eq("contentId", args.contentId)
                .eq("seasonNumber", row.seasonNumber!)
                .eq("episodeNumber", row.episodeNumber! + (meta?.episodeOffset ?? 0))
            )
            .first();

    return {
      account,
      row,
      animeAddress: {
        anilistId: mapping?.anilistId ?? meta?.anilistId,
        malId: mapping?.malId ?? meta?.malId,
        anilistEpisodeNumber: mapping?.anilistEpisodeNumber
      }
    };
  }
});

export const saveForViewer = internalMutation({
  args: {
    clerkUserId: v.string(),
    provider,
    externalUserId: v.string(),
    username: v.string(),
    encryptedCredential: v.string()
  },
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("animeAccounts")
      .withIndex("by_clerk_provider", (q) =>
        q.eq("clerkUserId", args.clerkUserId).eq("provider", args.provider)
      )
      .unique();
    const record = {
      ...args,
      connectedAt: Date.now(),
      syncEnabled: existing?.syncEnabled ?? false
    };
    if (existing) await ctx.db.patch(existing._id, record);
    else await ctx.db.insert("animeAccounts", record);
  }
});

export const updateCredential = internalMutation({
  args: { accountId: v.id("animeAccounts"), encryptedCredential: v.string() },
  handler: (ctx, args) =>
    ctx.db.patch(args.accountId, { encryptedCredential: args.encryptedCredential })
});
