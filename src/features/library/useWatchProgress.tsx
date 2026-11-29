import {
  createContext,
  useContext,
  useState,
  useEffect,
  useRef,
  useCallback,
  type ReactNode
} from "react";
import { useAction, useMutation, useConvex, useQuery } from "convex/react";
import { useUser } from "@clerk/react";
import { api } from "../../../convex/_generated/api";
import type { ContentId } from "@content/contentMetadata";
import { WATCH_PROGRESS_SYNC_INTERVAL_MS } from "@fishy/providers/playback";
import { useAppSettings } from "@/features/settings/useAppSettings";

import {
  type ProgressState,
  type StoredProgress,
  type LocalContentSnapshot as WatchProgressSnapshot,
  getWatchProgressStore,
  setWatchProgressStore
} from "@/shared/storage/viewerStateStorage";

export type { ProgressState, WatchProgressSnapshot };

const MAX_ENTRIES = 150;
const FIRST_SYNC_POSITION_SECONDS = 30;
const MIN_PROGRESS_DELTA_TO_SYNC = 5;
const MIN_POSITION_DELTA_TO_SYNC_SECONDS = 300;
const WATCH_PROGRESS_REMOTE_DEBOUNCE_MS = 5_000;
function normalizeProgress(progress: number): number {
  if (!Number.isFinite(progress)) return 0;
  return Math.max(0, Math.min(100, progress));
}

function normalizeSeconds(value: number | undefined): number {
  return Number.isFinite(value) ? Math.max(0, value ?? 0) : 0;
}

function compactEntries(entries: StoredProgress[]) {
  const byContent = new Map<string, StoredProgress>();
  for (const entry of entries) {
    const existing = byContent.get(entry.contentId);
    if (!existing || entry.clientUpdatedAt >= existing.clientUpdatedAt) {
      byContent.set(entry.contentId, entry);
    }
  }
  return Array.from(byContent.values())
    .sort((a, b) => b.clientUpdatedAt - a.clientUpdatedAt)
    .slice(0, MAX_ENTRIES);
}

function toProgressState(entry: StoredProgress | ServerProgress): ProgressState {
  return {
    progress: normalizeProgress(entry.progress),
    positionSeconds: normalizeSeconds(entry.positionSeconds),
    durationSeconds: normalizeSeconds(entry.durationSeconds),
    completed: entry.completed,
    seasonNumber: entry.seasonNumber ?? undefined,
    episodeNumber: entry.episodeNumber ?? undefined,
    source: entry.source ?? undefined,
    dub: entry.dub ?? undefined,
    snapshot: (entry as StoredProgress).snapshot,
    clientUpdatedAt:
      (entry as StoredProgress).clientUpdatedAt ?? (entry as ServerProgress).watchedAt
  };
}

type ServerProgress = {
  contentId: string;
  progress: number;
  positionSeconds: number;
  durationSeconds: number;
  completed: boolean;
  seasonNumber?: number;
  episodeNumber?: number;
  source?: string;
  dub?: boolean;
  watchedAt: number;
};

function storedFromServer(entry: ServerProgress): StoredProgress {
  return {
    ...toProgressState(entry),
    contentId: entry.contentId as never,
    clientUpdatedAt: entry.watchedAt,
    syncedClientUpdatedAt: entry.watchedAt,
    dirty: false
  };
}

function readStore(): StoredProgress[] {
  const store = getWatchProgressStore();
  return store ? compactEntries(store.entries) : [];
}

function writeStore(entries: StoredProgress[]) {
  setWatchProgressStore({ version: 3, entries: compactEntries(entries) });
}

function metadataChanged(a: ProgressState, b: ProgressState) {
  return (
    a.completed !== b.completed ||
    a.durationSeconds !== b.durationSeconds ||
    a.seasonNumber !== b.seasonNumber ||
    a.episodeNumber !== b.episodeNumber ||
    a.source !== b.source ||
    a.dub !== b.dub
  );
}

function shouldDirtyEntry(next: StoredProgress, baseline: StoredProgress | undefined) {
  if (next.completed && !baseline?.completed) return true;
  if (!baseline) return next.positionSeconds >= FIRST_SYNC_POSITION_SECONDS || next.progress >= 1;
  if (baseline.dirty) return true;
  if (metadataChanged(next, baseline)) return true;
  if (Math.abs(next.progress - baseline.progress) >= MIN_PROGRESS_DELTA_TO_SYNC) return true;
  if (
    Math.abs(next.positionSeconds - baseline.positionSeconds) >= MIN_POSITION_DELTA_TO_SYNC_SECONDS
  ) {
    return true;
  }
  return false;
}

function syncedBaselineFrom(entry: StoredProgress): StoredProgress {
  return {
    ...entry,
    dirty: false,
    syncedClientUpdatedAt: entry.clientUpdatedAt
  };
}

type ProgressMap = Map<string, ProgressState>;
type ProgressCtx = {
  map: ProgressMap;
  setEntry: (id: string, state: ProgressState) => void;
};

const Ctx = createContext<ProgressCtx | undefined>(undefined);

export function WatchProgressProvider({ children }: { children: ReactNode }) {
  const { user } = useUser();
  const convex = useConvex();
  const fetchedUserRef = useRef<string | null>(null);

  const [map, setMap] = useState<ProgressMap>(() => {
    return new Map(readStore().map((entry) => [entry.contentId, toProgressState(entry)]));
  });

  useEffect(() => {
    const clearProgress = () => setMap(new Map());
    window.addEventListener("fishystream:watch-progress-cleared", clearProgress);
    return () => window.removeEventListener("fishystream:watch-progress-cleared", clearProgress);
  }, []);

  useEffect(() => {
    if (!user) {
      fetchedUserRef.current = null;
      return;
    }
    if (fetchedUserRef.current === user.id) return;
    fetchedUserRef.current = user.id;

    convex
      .query(api.domains.history.watchHistory.listWatchHistory, { limit: 20 })
      .then((serverItems) => {
        const localById = new Map(readStore().map((entry) => [entry.contentId, entry]));

        for (const serverItem of serverItems) {
          const contentId = serverItem._id;
          const local = localById.get(contentId);
          if (local && local.clientUpdatedAt >= 0) continue;
          localById.set(
            contentId,
            storedFromServer({
              contentId,
              progress: serverItem.progress,
              positionSeconds: 0,
              durationSeconds: 0,
              completed: serverItem.completed,
              seasonNumber: serverItem.seasonNumber,
              episodeNumber: serverItem.episodeNumber,
              source: serverItem.source,
              dub: serverItem.dub,
              watchedAt: Date.now()
            })
          );
        }

        const merged = compactEntries(Array.from(localById.values()));
        writeStore(merged);
        setMap(new Map(merged.map((entry) => [entry.contentId, toProgressState(entry)])));
      })
      .catch(() => {});
  }, [convex, user]);

  const setEntry = useCallback((id: string, state: ProgressState) => {
    setMap((prev) => {
      const next = new Map(prev);
      next.set(id, state);
      return next;
    });
  }, []);

  return <Ctx.Provider value={{ map, setEntry }}>{children}</Ctx.Provider>;
}

export function useGetProgress(contentId: ContentId | undefined): ProgressState | undefined {
  const ctx = useContext(Ctx);
  if (!contentId) return undefined;
  if (ctx) return ctx.map.get(contentId);
  return readStore().find((entry) => entry.contentId === contentId);
}

export function useWatchProgressContext(): ProgressMap | undefined {
  const ctx = useContext(Ctx);
  return ctx?.map;
}

export function useUpdateProgress() {
  const { user } = useUser();
  const { settings } = useAppSettings();
  const ctx = useContext(Ctx);
  const dbSync = useMutation(api.domains.progress.watchProgress.saveWatchProgress);
  const animeAccounts = useQuery(api.domains.accounts.animeAccounts.list, user ? {} : "skip");
  const syncAnimeProgress = useAction(api.domains.accounts.animeAccounts.syncOne);

  const storeRef = useRef<Map<string, StoredProgress>>(new Map());
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const syncingRef = useRef(false);
  const animeSyncStartedAtRef = useRef<Record<string, number>>({});

  useEffect(() => {
    storeRef.current = new Map(readStore().map((entry) => [entry.contentId, entry]));
  }, []);

  const persistCurrentStore = useCallback(() => {
    writeStore(Array.from(storeRef.current.values()));
  }, []);

  const clearTimer = useCallback(() => {
    if (!timerRef.current) return;
    clearTimeout(timerRef.current);
    timerRef.current = null;
  }, []);

  useEffect(() => {
    const onClear = () => {
      storeRef.current.clear();
      clearTimer();
    };
    window.addEventListener("fishystream:watch-progress-cleared", onClear);
    return () => window.removeEventListener("fishystream:watch-progress-cleared", onClear);
  }, [clearTimer]);

  const flushToDb = useCallback(
    async (force = false) => {
      if (!user || syncingRef.current) return;

      const dirtyEntry = Array.from(storeRef.current.values())
        .filter((entry) => entry.dirty)
        .sort((a, b) => b.clientUpdatedAt - a.clientUpdatedAt)
        .at(0);
      if (!dirtyEntry) return;
      if (!force && Date.now() - dirtyEntry.clientUpdatedAt < WATCH_PROGRESS_REMOTE_DEBOUNCE_MS) {
        if (!timerRef.current) {
          timerRef.current = setTimeout(() => {
            timerRef.current = null;
            void flushToDb();
          }, WATCH_PROGRESS_REMOTE_DEBOUNCE_MS);
        }
        return;
      }

      syncingRef.current = true;
      let saved = false;

      try {
        await dbSync({
          contentId: dirtyEntry.contentId,
          title: dirtyEntry.snapshot?.title || "Unknown title",
          posterUrl: dirtyEntry.snapshot?.posterUrl || "",
          progress: Math.round(dirtyEntry.progress * 10) / 10,
          completed: dirtyEntry.completed,
          positionSeconds: Math.round(dirtyEntry.positionSeconds),
          durationSeconds: Math.round(dirtyEntry.durationSeconds),
          seasonNumber: dirtyEntry.seasonNumber,
          episodeNumber: dirtyEntry.episodeNumber,
          source: dirtyEntry.source,
          dub: dirtyEntry.dub
        });
        saved = true;

        for (const account of settings.autoSyncAnimeProgress ? (animeAccounts ?? []) : []) {
          if (!account.syncEnabled) continue;
          const syncKey = `${account.provider}:${dirtyEntry.contentId}`;
          const lastSyncAt = animeSyncStartedAtRef.current[syncKey] ?? 0;
          if (Date.now() - lastSyncAt < WATCH_PROGRESS_SYNC_INTERVAL_MS) continue;
          animeSyncStartedAtRef.current[syncKey] = Date.now();
          void syncAnimeProgress({
            provider: account.provider,
            contentId: dirtyEntry.contentId
          })
            .then(({ synced, skipped }) => {
              if (synced === 0) {
                animeSyncStartedAtRef.current[syncKey] = 0;
                if (skipped > 0) {
                  console.info(
                    `[Anime progress sync] ${account.provider}: no matching anime was found`
                  );
                }
              }
            })
            .catch((error) => {
              animeSyncStartedAtRef.current[syncKey] = 0;
              console.warn(
                `[Anime progress sync] ${account.provider} failed:`,
                error instanceof Error ? error.message : error
              );
            });
        }

        const current = storeRef.current.get(dirtyEntry.contentId);
        if (current && current.clientUpdatedAt <= dirtyEntry.clientUpdatedAt) {
          storeRef.current.set(dirtyEntry.contentId, {
            ...current,
            dirty: false,
            syncedClientUpdatedAt: dirtyEntry.clientUpdatedAt
          });
        } else if (current) {
          const syncedBaseline = syncedBaselineFrom(dirtyEntry);
          const remainsDirty = shouldDirtyEntry(
            {
              ...current,
              dirty: false,
              syncedClientUpdatedAt: dirtyEntry.clientUpdatedAt
            },
            syncedBaseline
          );
          storeRef.current.set(dirtyEntry.contentId, {
            ...current,
            dirty: remainsDirty,
            syncedClientUpdatedAt: dirtyEntry.clientUpdatedAt
          });
        }
        persistCurrentStore();
      } catch {
        const current = storeRef.current.get(dirtyEntry.contentId);
        if (current) {
          storeRef.current.set(dirtyEntry.contentId, {
            ...current,
            dirty: true
          });
        }
        persistCurrentStore();
      } finally {
        syncingRef.current = false;
        const hasMoreDirtyEntries = Array.from(storeRef.current.values()).some(
          (entry) => entry.dirty
        );
        if (saved && hasMoreDirtyEntries && !timerRef.current) {
          timerRef.current = setTimeout(() => {
            timerRef.current = null;
            void flushToDb();
          }, WATCH_PROGRESS_REMOTE_DEBOUNCE_MS);
        }
      }
    },
    [
      animeAccounts,
      dbSync,
      persistCurrentStore,
      settings.autoSyncAnimeProgress,
      syncAnimeProgress,
      user
    ]
  );

  const scheduleFlush = useCallback(
    (delayMs = WATCH_PROGRESS_REMOTE_DEBOUNCE_MS) => {
      if (!user || timerRef.current) return;
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        void flushToDb();
      }, delayMs);
    },
    [flushToDb, user]
  );

  useEffect(() => {
    if (!user) return;
    const dirtyEntries = Array.from(storeRef.current.values()).filter((entry) => entry.dirty);
    if (dirtyEntries.length === 0) return;

    const oldestDirtyAt = Math.min(...dirtyEntries.map((entry) => entry.clientUpdatedAt));
    const age = Date.now() - oldestDirtyAt;
    scheduleFlush(Math.max(0, WATCH_PROGRESS_SYNC_INTERVAL_MS - age));
  }, [scheduleFlush, user]);

  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === "hidden") void flushToDb(true);
    };
    const onOnline = () => scheduleFlush(0);

    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("online", onOnline);

    return () => {
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("online", onOnline);
      clearTimer();
      void flushToDb(true);
    };
  }, [clearTimer, flushToDb, scheduleFlush]);

  return useCallback(
    (
      contentId: ContentId,
      progress: number,
      completed = false,
      positionSeconds = 0,
      durationSeconds = 0,
      seasonNumber?: number,
      episodeNumber?: number,
      source?: string,
      dub?: boolean,
      snapshot?: WatchProgressSnapshot
    ) => {
      if (settings.pauseWatchHistory) return;
      const previous = storeRef.current.get(contentId);
      const state: ProgressState = {
        progress: normalizeProgress(progress),
        completed,
        positionSeconds: normalizeSeconds(positionSeconds),
        durationSeconds: normalizeSeconds(durationSeconds),
        seasonNumber,
        episodeNumber,
        source,
        dub,
        snapshot: snapshot ?? previous?.snapshot,
        clientUpdatedAt: Date.now()
      };
      const next: StoredProgress = {
        ...state,
        contentId,
        clientUpdatedAt: Date.now(),
        dirty: false,
        syncedClientUpdatedAt: previous?.syncedClientUpdatedAt,
        snapshot: snapshot ?? previous?.snapshot
      };

      next.dirty = shouldDirtyEntry(next, previous);
      storeRef.current.set(contentId, next);
      persistCurrentStore();
      ctx?.setEntry(contentId, state);

      if (next.dirty) scheduleFlush();
    },
    [ctx, persistCurrentStore, scheduleFlush, settings.pauseWatchHistory]
  );
}
