import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode
} from "react";
import { useConvexAuth, useMutation, usePaginatedQuery, useQuery } from "convex/react";
import { useUser } from "@clerk/react";
import { api } from "../../../convex/_generated/api";
import {
  parseContentId,
  type BookmarkStatusState,
  type ContentId,
  type BookmarkGridItem
} from "@content/contentMetadata";
import { guestBookmarkPersistence, listGuestBookmark } from "./persistence";
import {
  getBookmarkIds,
  getBookmarkCache,
  getBookmarkSnapshots,
  setBookmarkIds,
  setBookmarkCache,
  setBookmarkSnapshots,
  type LocalContentSnapshot as BookmarkSnapshot
} from "@/shared/storage/viewerStateStorage";

const PAGE_SIZE = 20;

export type { BookmarkSnapshot };

type SavedState = {
  ids: Set<string>;
  ready: boolean;
};

type BookmarkApi = {
  state: SavedState;
  save: (contentId: ContentId, snapshot: BookmarkSnapshot) => Promise<void>;
  drop: (contentIds: readonly ContentId[]) => Promise<void>;
};

const BookmarkContext = createContext<BookmarkApi | null>(null);

function eraseFromGuestStore(ids: Iterable<string>) {
  const snapshots = { ...getBookmarkSnapshots() };
  for (const id of ids) {
    delete snapshots[id];
  }
  setBookmarkSnapshots(snapshots);
}

function writeToGuestStore(contentId: string, snapshot: BookmarkSnapshot) {
  setBookmarkSnapshots({ ...getBookmarkSnapshots(), [contentId]: snapshot });
}

function clearGuestStore() {
  setBookmarkIds([]);
  setBookmarkSnapshots({});
}

function updateUserCache(
  userId: string,
  ids: Iterable<string>,
  snapshots: Record<string, BookmarkSnapshot>
) {
  setBookmarkCache(userId, {
    ids: [...new Set(ids)].filter((id): id is ContentId => parseContentId(id) !== null),
    snapshots
  });
}

function snapshotAnimeIds(snapshot: BookmarkSnapshot) {
  return [...(snapshot.animeIds ?? [])].sort((a, b) => a.number - b.number);
}

export function GlobalBookmarkProvider({ children }: { children: ReactNode }) {
  const { isLoaded, user } = useUser();
  const { isAuthenticated } = useConvexAuth();
  const remoteIds = useQuery(
    api.domains.bookmark.bookmark.listBookmarkContentIds,
    user && isAuthenticated ? {} : "skip"
  );
  const toggleEntry = useMutation(api.domains.bookmark.bookmark.toggleBookmarkEntry);
  const dropEntries = useMutation(api.domains.bookmark.bookmark.removeBookmarkEntries);

  const [ids, setIds] = useState<Set<string>>(() => new Set(getBookmarkIds()));
  const idsSnapshotRef = useRef(ids);
  const pendingOpRef = useRef(0);
  const migratedRef = useRef<string | null>(null);

  const applyIds = useCallback((next: Set<string>) => {
    idsSnapshotRef.current = next;
    setIds(next);
  }, []);

  useEffect(() => {
    if (!isLoaded) return;
    if (!user) {
      migratedRef.current = null;
      applyIds(new Set(getBookmarkIds()));
      return;
    }
    if (migratedRef.current === user.id) return;
    migratedRef.current = user.id;

    const localIds = getBookmarkIds();
    applyIds(new Set());
    if (localIds.length === 0) return;

    const localSnapshots = getBookmarkSnapshots();
    updateUserCache(user.id, localIds, localSnapshots);
    let active = true;

    Promise.all(
      localIds.map((contentId) => {
        const snapshot = localSnapshots[contentId];
        if (!snapshot) return Promise.resolve();
        return toggleEntry({
          contentId,
          title: snapshot.title,
          posterUrl: snapshot.posterUrl,
          animeIds: snapshotAnimeIds(snapshot),
          isAnime: snapshot.isAnime,
          status: snapshot.bookmarkStatus,
          inBookmark: true
        }).catch(() => undefined);
      })
    ).then(() => {
      if (active) clearGuestStore();
    });

    return () => {
      active = false;
    };
  }, [applyIds, isLoaded, toggleEntry, user]);

  useEffect(() => {
    if (!isLoaded || !user || remoteIds === undefined) return;
    const nextIds = new Set(remoteIds);
    applyIds(nextIds);
    const cache = getBookmarkCache(user.id);
    updateUserCache(user.id, remoteIds, cache.snapshots);
  }, [applyIds, isLoaded, remoteIds, user]);

  const save = useCallback(
    async (contentId: ContentId, snapshot: BookmarkSnapshot) => {
      const before = idsSnapshotRef.current;
      const alreadySaved = before.has(contentId);
      const isAnime =
        snapshot.isAnime || snapshot.genre?.some((genre) => genre.toLowerCase() === "animation");
      const after = new Set(before);
      if (alreadySaved) after.delete(contentId);
      else after.add(contentId);
      const opId = ++pendingOpRef.current;
      applyIds(after);

      const savedSnapshot = isAnime
        ? { ...snapshot, isAnime: true, animeIds: snapshotAnimeIds(snapshot) }
        : snapshot;
      if (!user) {
        if (alreadySaved) eraseFromGuestStore([contentId]);
        else writeToGuestStore(contentId, savedSnapshot);
        setBookmarkIds([...after]);
        return;
      }

      const previousCache = getBookmarkCache(user.id);
      const nextSnapshots = { ...previousCache.snapshots };
      if (alreadySaved) delete nextSnapshots[contentId];
      else nextSnapshots[contentId] = savedSnapshot;
      updateUserCache(user.id, after, nextSnapshots);

      try {
        await toggleEntry({
          contentId,
          title: savedSnapshot.title,
          posterUrl: savedSnapshot.posterUrl,
          animeIds: snapshotAnimeIds(savedSnapshot),
          isAnime: savedSnapshot.isAnime || isAnime,
          status: savedSnapshot.bookmarkStatus,
          inBookmark: !alreadySaved
        });
      } catch (error) {
        setBookmarkCache(user.id, previousCache);
        if (opId === pendingOpRef.current) applyIds(before);
        throw error;
      }
    },
    [applyIds, toggleEntry, user]
  );

  const drop = useCallback(
    async (contentIds: readonly ContentId[]) => {
      const before = idsSnapshotRef.current;
      const removed = new Set<string>(contentIds);
      const after = new Set([...before].filter((id) => !removed.has(id)));
      const opId = ++pendingOpRef.current;
      applyIds(after);

      if (!user) {
        eraseFromGuestStore(removed);
        setBookmarkIds([...after]);
        return;
      }

      const previousCache = getBookmarkCache(user.id);
      const nextSnapshots = { ...previousCache.snapshots };
      for (const contentId of removed) delete nextSnapshots[contentId];
      updateUserCache(user.id, after, nextSnapshots);

      try {
        await dropEntries({ contentIds: [...contentIds] });
      } catch (error) {
        setBookmarkCache(user.id, previousCache);
        if (opId === pendingOpRef.current) applyIds(before);
        throw error;
      }
    },
    [applyIds, dropEntries, user]
  );

  const ready = isLoaded && (!user || remoteIds !== undefined);

  return (
    <BookmarkContext.Provider value={{ state: { ids, ready }, save, drop }}>
      {children}
    </BookmarkContext.Provider>
  );
}

function useBookmarkApi() {
  const ctx = useContext(BookmarkContext);
  if (!ctx) throw new Error("GlobalBookmarkProvider not found");
  return ctx;
}

export function useIsInBookmark(contentId: string | undefined) {
  const { state } = useBookmarkApi();
  return !!contentId && state.ids.has(contentId);
}

export function useCheckBookmarkStatus(contentIds: string[]): Record<string, boolean> {
  const { state } = useBookmarkApi();
  return useMemo(() => {
    const statusMap: Record<string, boolean> = {};
    for (const id of contentIds) {
      if (id) statusMap[id] = state.ids.has(id);
    }
    return statusMap;
  }, [contentIds, state.ids]);
}

export function useToggleBookmark() {
  return useBookmarkApi().save;
}

export function useSaveBookmarkAnimeIds() {
  const { user } = useUser();
  const setAnimeIds = useMutation(api.domains.bookmark.bookmark.setBookmarkAnimeIds);
  return useCallback(
    async (contentId: ContentId, snapshot: BookmarkSnapshot) => {
      if (!user) {
        const snapshots = getBookmarkSnapshots();
        if (snapshots[contentId]) {
          snapshots[contentId] = {
            ...snapshots[contentId],
            animeIds: snapshotAnimeIds(snapshot),
            isAnime: snapshot.isAnime ?? snapshots[contentId].isAnime
          };
          setBookmarkSnapshots(snapshots);
        }
        return;
      }
      await setAnimeIds({
        contentId,
        animeIds: snapshotAnimeIds(snapshot),
        isAnime: snapshot.isAnime
      });
    },
    [setAnimeIds, user]
  );
}

export function useBookmarkContentIds(): ContentId[] {
  const { state } = useBookmarkApi();
  return useMemo(() => [...state.ids] as ContentId[], [state.ids]);
}

export function useBookmarkHydrated() {
  return useBookmarkApi().state.ready;
}

export function useBookmarkPagination(folder?: string | null, search = "", statusFilter?: string) {
  const { isLoaded, isSignedIn, user } = useUser();
  const { state } = useBookmarkApi();
  const signedIn = isLoaded && isSignedIn && user !== null;
  const [debouncedSearch, setDebouncedSearch] = useState(search);
  const settledItems = useRef<{ userId?: string; items: BookmarkGridItem[] }>({
    userId: user?.id,
    items: []
  });

  if (settledItems.current.userId !== user?.id) {
    settledItems.current = { userId: user?.id, items: [] };
  }

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedSearch(search), 300);
    return () => window.clearTimeout(timer);
  }, [search]);

  const { results, status, loadMore } = usePaginatedQuery(
    api.domains.bookmark.bookmark.listBookmark,
    signedIn
      ? {
          ...(folder !== undefined ? { folder } : {}),
          ...(debouncedSearch.trim() ? { search: debouncedSearch.trim() } : {}),
          ...(statusFilter && statusFilter !== "all" ? { status: statusFilter } : {})
        }
      : "skip",
    { initialNumItems: PAGE_SIZE }
  );

  const localList = useMemo(() => (signedIn ? [] : listGuestBookmark()), [signedIn, state.ids]);

  useEffect(() => {
    if (signedIn && status !== "LoadingFirstPage") {
      settledItems.current = { userId: user?.id, items: results as BookmarkGridItem[] };
    }
  }, [results, signedIn, status, user?.id]);

  const items = !isLoaded
    ? undefined
    : signedIn
      ? status === "LoadingFirstPage"
        ? settledItems.current.items.length > 0
          ? settledItems.current.items
          : undefined
        : (results as BookmarkGridItem[])
      : localList;

  const fetchMore = useCallback(() => loadMore(PAGE_SIZE), [loadMore]);

  return {
    items,
    allItems: items ?? [],
    isLoading: !isLoaded || (status === "LoadingFirstPage" && signedIn),
    isLoadingMore: status === "LoadingMore",
    canLoadMore: status === "CanLoadMore",
    loadMore: fetchMore
  };
}

export function useBookmarkSummary() {
  const { user } = useUser();
  const { isAuthenticated } = useConvexAuth();
  return useQuery(
    api.domains.bookmark.bookmark.listBookmarkSummary,
    user && isAuthenticated ? {} : "skip"
  );
}

export function useRemoveBookmarkEntries() {
  return useBookmarkApi().drop;
}

export function useSetBookmarkFolderForEntries() {
  const { user } = useUser();
  const setFolderMany = useMutation(api.domains.bookmark.bookmark.setBookmarkFolderForEntries);
  return useCallback(
    async (contentIds: readonly ContentId[], folder?: string) => {
      if (!user) {
        guestBookmarkPersistence.setFolderMany(contentIds, folder);
        return;
      }
      await setFolderMany({ contentIds: [...contentIds], folder });
    },
    [setFolderMany, user]
  );
}

export function useRenameBookmarkFolder() {
  const { user } = useUser();
  const rename = useMutation(api.domains.bookmark.bookmark.renameFolder);
  return useCallback(
    async (from: string, to: string) => {
      if (!user) return;
      await rename({ from, to });
    },
    [rename, user]
  );
}

export function useBookmarks() {
  return useBookmarkPagination().items;
}

export function useAllBookmarks() {
  return useAllBookmarksState().items;
}

export function useAllBookmarksState() {
  const pagination = useBookmarkPagination();

  useEffect(() => {
    if (!pagination.canLoadMore || pagination.isLoadingMore) return;
    pagination.loadMore();
  }, [pagination.canLoadMore, pagination.isLoadingMore, pagination.loadMore]);

  return {
    items: pagination.allItems,
    isLoading: pagination.isLoading || pagination.isLoadingMore || pagination.canLoadMore
  };
}

export function useBookmarkFolders() {
  const summary = useBookmarkSummary();
  return useMemo(() => summary?.folders.map((folder) => folder.name), [summary]);
}

export function useDeleteBookmarkFolder() {
  const { user } = useUser();
  const remove = useMutation(api.domains.bookmark.bookmark.deleteFolder);
  return useCallback(
    (name: string) => {
      if (!user) return Promise.resolve();
      return remove({ name });
    },
    [remove, user]
  );
}

export function useUpdateBookmarkFolder() {
  const { user } = useUser();
  const setFolder = useMutation(api.domains.bookmark.bookmark.setBookmarkFolder);
  return useCallback(
    (input: ContentId | { contentId: ContentId; folder?: string }, requestedFolder?: string) => {
      const contentId = typeof input === "string" ? input : input.contentId;
      const folder = typeof input === "string" ? requestedFolder : input.folder;
      if (!user) return guestBookmarkPersistence.setFolder(contentId, folder);
      return setFolder({ contentId, folder });
    },
    [setFolder, user]
  );
}

export type BookmarkStatus = string;

export function useUpdateBookmarkStatus() {
  const { user } = useUser();
  const setStatus = useMutation(api.domains.bookmark.bookmark.setBookmarkStatus);
  return useCallback(
    async (contentId: ContentId, status?: BookmarkStatusState) => {
      if (!user) return guestBookmarkPersistence.setStatus(contentId, status);
      await setStatus({ contentId, status: status ?? null });
    },
    [setStatus, user]
  );
}
