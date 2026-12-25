import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { useAction, useConvex, useMutation, useQuery } from "convex/react";
import { useUser } from "@clerk/react";
import type { ContentId } from "@content/contentMetadata";
import {
  ArrowUpRight,
  Bookmark,
  Bug,
  CircleHelp,
  Database,
  Download,
  Eye,
  Film,
  History,
  Languages,
  MonitorPlay,
  Palette,
  RotateCcw,
  Search,
  SlidersHorizontal,
  UserRound,
  X
} from "lucide-react";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
  Switch,
  ThemeSwitcher,
  toast
} from "@fishy/ui";
import {
  STREAM_PROVIDERS,
  getGroupedProviders,
  getProviderByKey,
  getProviderCapabilities
} from "@fishy/providers/streaming";
import { useAppSettings } from "@/features/settings/useAppSettings";
import {
  parseAniListExport,
  parseMyAnimeListExport,
  createAnimeListExports,
  createCombinedBackup,
  resolveAnimeBookmarks,
  type AnimeBookmarkImport,
  type AnimeListFormat
} from "@/features/settings/animeListImport";
import {
  useBookmarkContentIds,
  useBookmarkHydrated,
  useAllBookmarksState,
  useRemoveBookmarkEntries,
  useSaveBookmarkAnimeIds,
  useSetBookmarkFolderForEntries,
  useToggleBookmark
} from "@/features/library/useBookmark";
import { useClearWatchHistory } from "@/features/library/useWatchHistory";
import { useWatchProgressContext } from "@/features/library/useWatchProgress";
import {
  DEFAULT_APP_SETTINGS,
  MOVIE_SORT_OPTIONS,
  TV_SORT_OPTIONS,
  type AnimeLanguagePreference,
  type AppSettings
} from "@/shared/config/appSettings";
import { parseAppSettings } from "@/shared/storage/appSettingsStorage";
import {
  clearWatchProgressStore,
  getCustomFolders,
  getWatchProgressStore,
  mergeWatchProgressStores,
  setCustomFolders,
  setWatchProgressStore,
  type ProgressStore
} from "@/shared/storage/viewerStateStorage";
import { api } from "../../convex/_generated/api";

const ANILIST_CLIENT_ID = import.meta.env.VITE_ANILIST_CLIENT_ID as string | undefined;
const MAL_CLIENT_ID = import.meta.env.VITE_MAL_CLIENT_ID as string | undefined;
const WATCH_PROGRESS_KEY = "fishystream:library:watch-progress";
const LIBRARY_KEY_PREFIX = "fishystream:library:";
const MAX_BACKUP_BYTES = 5 * 1024 * 1024;
type ImportFormat = "fishystream" | AnimeListFormat;

type BackupFile = {
  format: "fishystream-backup";
  version: 1;
  exportedAt: string;
  settings: AppSettings;
  progress: ProgressStore | null;
  libraryStorage: Record<string, string>;
};

const SECTIONS = [
  { id: "accounts", label: "Connected accounts", group: "Account", icon: UserRound },
  { id: "data", label: "Data management", group: "Account", icon: Database },
  { id: "library", label: "Library", group: "Preferences", icon: Bookmark },
  { id: "browsing", label: "Browsing", group: "Preferences", icon: Search },
  { id: "appearance", label: "Appearance", group: "Preferences", icon: Palette },
  { id: "language", label: "Language", group: "Preferences", icon: Languages },
  { id: "watching", label: "Watching", group: "Preferences", icon: Film },
  { id: "history", label: "History & progress", group: "Preferences", icon: History },
  { id: "player", label: "Playback", group: "Preferences", icon: MonitorPlay },
  { id: "developer", label: "Developer", group: "General", icon: SlidersHorizontal },
  { id: "support", label: "Support & legal", group: "General", icon: CircleHelp }
] as const;

type SectionId = (typeof SECTIONS)[number]["id"];

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function mergeStoredValue(existing: string | null, imported: string): string {
  if (!existing) return imported;
  try {
    const currentValue: unknown = JSON.parse(existing);
    const importedValue: unknown = JSON.parse(imported);
    if (Array.isArray(currentValue) && Array.isArray(importedValue)) {
      const unique = new Map<string, unknown>();
      [...currentValue, ...importedValue].forEach((value) =>
        unique.set(JSON.stringify(value), value)
      );
      return JSON.stringify([...unique.values()]);
    }
    if (isObject(currentValue) && isObject(importedValue)) {
      return JSON.stringify({ ...currentValue, ...importedValue });
    }
  } catch {
    return imported;
  }
  return imported;
}

function readBackup(value: unknown): BackupFile | null {
  if (
    !isObject(value) ||
    value.format !== "fishystream-backup" ||
    value.version !== 1 ||
    !isObject(value.libraryStorage) ||
    !isObject(value.settings)
  ) {
    return null;
  }

  const libraryStorage: Record<string, string> = {};
  for (const [key, item] of Object.entries(value.libraryStorage)) {
    if (
      key.startsWith(LIBRARY_KEY_PREFIX) &&
      key !== WATCH_PROGRESS_KEY &&
      typeof item === "string"
    ) {
      libraryStorage[key] = item;
    }
  }

  let progress: ProgressStore | null = null;
  const candidate = value.progress;
  if (
    isObject(candidate) &&
    candidate.version === 3 &&
    Array.isArray(candidate.entries) &&
    candidate.entries.every(
      (entry) =>
        isObject(entry) &&
        typeof entry.contentId === "string" &&
        typeof entry.progress === "number" &&
        typeof entry.positionSeconds === "number" &&
        typeof entry.durationSeconds === "number" &&
        typeof entry.completed === "boolean" &&
        typeof entry.clientUpdatedAt === "number" &&
        typeof entry.dirty === "boolean"
    )
  ) {
    progress = candidate as unknown as ProgressStore;
  } else if (candidate !== null) {
    return null;
  }

  return {
    format: "fishystream-backup",
    version: 1,
    exportedAt: typeof value.exportedAt === "string" ? value.exportedAt : "",
    settings: parseAppSettings(value.settings),
    progress,
    libraryStorage
  };
}

function saveBackupFile(backup: unknown): void {
  const blob = new Blob([JSON.stringify(backup, null, 2)], { type: "application/json" });
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = objectUrl;
  anchor.download = `fishystream-complete-backup-${new Date().toISOString().slice(0, 10)}.json`;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
}

function saveTextFile(filename: string, content: string, contentType: string): void {
  const blob = new Blob([content], { type: contentType });
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = objectUrl;
  anchor.download = filename;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
}

function createOAuthState(): string {
  const values = crypto.getRandomValues(new Uint8Array(32));
  return Array.from(values, (value) => value.toString(16).padStart(2, "0")).join("");
}

function SettingLine({
  title,
  hint,
  children
}: {
  title: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-3 border-b border-border/60 py-4 last:border-0 last:pb-0 first:pt-0 sm:flex-row sm:items-center sm:justify-between">
      <div className="max-w-lg">
        <h3 className="text-sm font-medium text-foreground">{title}</h3>
        {hint ? <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{hint}</p> : null}
      </div>
      <div className="w-full shrink-0 sm:w-56">{children}</div>
    </div>
  );
}

function SectionSurface({ children }: { children: ReactNode }) {
  return (
    <section className="rounded-xl border border-border/65 bg-card/50 px-4 py-5 sm:px-5">
      {children}
    </section>
  );
}

function SwitchLine({
  id,
  title,
  hint,
  value,
  onChange
}: {
  id: string;
  title: string;
  hint?: string;
  value: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <SettingLine title={title} hint={hint}>
      <div className="flex min-h-10 items-center justify-end">
        <Switch id={id} checked={value} onCheckedChange={onChange} />
      </div>
    </SettingLine>
  );
}

function SelectLine({
  title,
  hint,
  value,
  onChange,
  options
}: {
  title: string;
  hint?: string;
  value: string;
  onChange: (value: string) => void;
  options: { label: string; value: string }[];
}) {
  return (
    <SettingLine title={title} hint={hint}>
      <Select
        value={value}
        onValueChange={(nextValue) => nextValue !== null && onChange(nextValue)}
      >
        <SelectTrigger className="w-full border-border/70 bg-background/65">
          <SelectValue>
            {options.find((option) => option.value === value)?.label ?? value}
          </SelectValue>
        </SelectTrigger>
        <SelectContent>
          {options.map((option) => (
            <SelectItem value={option.value} key={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </SettingLine>
  );
}

function BookmarkStatusSettings() {
  const { settings, updateSetting } = useAppSettings();
  const [draft, setDraft] = useState("");
  const addStatus = () => {
    const next = draft.trim().replace(/\s+/g, " ").slice(0, 32);
    if (!next || settings.customBookmarkStatuses.length >= 10) return;
    const isDuplicate = settings.customBookmarkStatuses.some(
      (status) => status.toLocaleLowerCase() === next.toLocaleLowerCase()
    );
    const builtIns = ["Want to watch", "Waiting for release", "Watching"];
    if (
      isDuplicate ||
      builtIns.some((status) => status.toLocaleLowerCase() === next.toLocaleLowerCase())
    ) {
      toast.info("That bookmark status already exists");
      return;
    }
    updateSetting("customBookmarkStatuses", [...settings.customBookmarkStatuses, next]);
    setDraft("");
  };

  return (
    <div className="border-t border-border/60 pt-4">
      <h3 className="text-sm font-medium text-foreground">Custom bookmark statuses</h3>
      <p className="mt-1 max-w-2xl text-xs leading-relaxed text-muted-foreground">
        Add your own labels to the status menu, such as “On hold” or “Rewatch”. These are saved in
        this app’s settings.
      </p>
      <div className="mt-3 flex max-w-lg gap-2">
        <Input
          value={draft}
          maxLength={32}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              addStatus();
            }
          }}
          placeholder="Add a status"
          aria-label="New bookmark status"
          className="border-border/70 bg-background/65"
        />
        <Button
          type="button"
          variant="secondary"
          onClick={addStatus}
          disabled={!draft.trim() || settings.customBookmarkStatuses.length >= 10}
        >
          Add
        </Button>
      </div>
      {settings.customBookmarkStatuses.length > 0 && (
        <ul className="mt-3 flex max-w-lg flex-col divide-y divide-border/50 rounded-lg border border-border/60 px-3">
          {settings.customBookmarkStatuses.map((status) => (
            <li key={status} className="flex min-h-10 items-center justify-between gap-3 py-1">
              <span className="text-sm text-foreground">{status}</span>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="text-muted-foreground hover:text-destructive"
                aria-label={`Remove ${status} status`}
                onClick={() =>
                  updateSetting(
                    "customBookmarkStatuses",
                    settings.customBookmarkStatuses.filter((value) => value !== status)
                  )
                }
              >
                Remove
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function ProviderSelect({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const providerGroups = useMemo(() => getGroupedProviders(STREAM_PROVIDERS), []);
  const selected = value === "auto" ? null : getProviderByKey(value);

  return (
    <Select value={value} onValueChange={(nextValue) => nextValue && onChange(nextValue)}>
      <SelectTrigger className="w-full border-border/70 bg-background/65">
        <SelectValue>{selected?.name ?? "Auto"}</SelectValue>
      </SelectTrigger>
      <SelectContent className="max-h-80 border-border/70 bg-popover">
        <SelectGroup>
          <SelectLabel>Recommended</SelectLabel>
          <SelectItem value="auto">Auto · first working source</SelectItem>
        </SelectGroup>
        {providerGroups.map((group) => (
          <SelectGroup key={group.key}>
            <SelectLabel>{group.label}</SelectLabel>
            {group.providers.map((provider) => (
              <SelectItem key={provider.key} value={provider.key}>
                {provider.name} · {getProviderCapabilities(provider).join(" · ")}
              </SelectItem>
            ))}
          </SelectGroup>
        ))}
      </SelectContent>
    </Select>
  );
}

export function SettingsPage() {
  const { settings, updateSetting, resetSettings } = useAppSettings();
  const { isSignedIn, user } = useUser();
  const convex = useConvex();
  const clearRemoteHistory = useClearWatchHistory();
  const localProgress = useWatchProgressContext();
  const bookmarkIds = useBookmarkContentIds();
  const bookmarksReady = useBookmarkHydrated();
  const allBookmarks = useAllBookmarksState();
  const saveBookmark = useToggleBookmark();
  const saveBookmarkAnimeIds = useSaveBookmarkAnimeIds();
  const removeBookmarks = useRemoveBookmarkEntries();
  const setBookmarkFolders = useSetBookmarkFolderForEntries();
  const accountRecords = useQuery(
    api.domains.accounts.animeAccounts.list,
    isSignedIn ? {} : "skip"
  );
  const removeAccount = useMutation(api.domains.accounts.animeAccounts.remove);
  const setAccountSync = useMutation(api.domains.accounts.animeAccounts.setSyncEnabled);
  const finishAniListConnection = useAction(
    api.domains.accounts.animeAccounts.finishAniListConnection
  );
  const finishMalConnection = useAction(
    api.domains.accounts.animeAccounts.finishMyAnimeListConnection
  );
  const [searchParams, setSearchParams] = useSearchParams();
  const [section, setSection] = useState<SectionId>("accounts");
  const [filter, setFilter] = useState("");
  const [connecting, setConnecting] = useState<string | null>(null);
  const [clearConfirm, setClearConfirm] = useState(false);
  const [showLocalHistory, setShowLocalHistory] = useState(false);
  const [importChoice, setImportChoice] = useState<"merge" | "replace">("merge");
  const [importFormat, setImportFormat] = useState<ImportFormat>("fishystream");
  const [stagedFile, setStagedFile] = useState<{
    name: string;
    backup: BackupFile;
    includesAnimeLists: boolean;
  } | null>(null);
  const [stagedAnimeFile, setStagedAnimeFile] = useState<{
    name: string;
    items: AnimeBookmarkImport[];
    unmatched: number;
  } | null>(null);
  const [resolvingAnimeFile, setResolvingAnimeFile] = useState(false);
  const [importingAnimeFile, setImportingAnimeFile] = useState(false);
  const [exportingCompleteFile, setExportingCompleteFile] = useState(false);
  const [exportingListFormat, setExportingListFormat] = useState<AnimeListFormat | null>(null);
  const location = useLocation();
  const navigate = useNavigate();

  const title = SECTIONS.find((item) => item.id === section)?.label ?? "Settings";
  const filteredSections = SECTIONS.filter((item) =>
    `${item.group} ${item.label}`.toLowerCase().includes(filter.toLowerCase())
  );

  const close = () => {
    if (location.state?.backgroundLocation) navigate(-1);
    else navigate("/home");
  };

  const getAnimeExportProgress = async () => {
    const progressByContent = new Map<
      string,
      {
        contentId: string;
        positionSeconds: number;
        durationSeconds: number;
        episodeNumber?: number;
        seasonNumber?: number;
        completed: boolean;
        watchedAt: number;
      }
    >();
    for (const entry of getWatchProgressStore()?.entries ?? []) {
      progressByContent.set(entry.contentId, {
        contentId: entry.contentId,
        positionSeconds: entry.positionSeconds,
        durationSeconds: entry.durationSeconds,
        episodeNumber: entry.episodeNumber,
        seasonNumber: entry.seasonNumber,
        completed: entry.completed,
        watchedAt: entry.clientUpdatedAt
      });
    }
    if (isSignedIn && user) {
      const remoteEntries = await convex.query(
        api.domains.history.watchHistory.listAllWatchProgressEntries,
        {}
      );
      for (const entry of remoteEntries) {
        const existing = progressByContent.get(entry.contentId);
        const latest = !existing || entry.watchedAt >= existing.watchedAt ? entry : existing;
        progressByContent.set(entry.contentId, {
          ...latest,
          watchedAt: Math.max(existing?.watchedAt ?? 0, entry.watchedAt)
        });
      }
    }
    return [...progressByContent.values()];
  };

  const exportData = async () => {
    if (exportingCompleteFile || allBookmarks.isLoading) return;
    setExportingCompleteFile(true);
    const libraryStorage: Record<string, string> = {};
    try {
      for (let index = 0; index < localStorage.length; index += 1) {
        const key = localStorage.key(index);
        if (!key || !key.startsWith(LIBRARY_KEY_PREFIX) || key === WATCH_PROGRESS_KEY) continue;
        const item = localStorage.getItem(key);
        if (item !== null) libraryStorage[key] = item;
      }
      const backup: BackupFile = {
        format: "fishystream-backup",
        version: 1,
        exportedAt: new Date().toISOString(),
        settings,
        progress: getWatchProgressStore(),
        libraryStorage
      };
      const animeLists = createAnimeListExports(
        allBookmarks.items.map((item) => ({ ...item, contentId: item._id })),
        await getAnimeExportProgress()
      );
      const completeFile = createCombinedBackup(backup, animeLists);
      saveBackupFile(completeFile);
      toast.success(
        animeLists.unmatched > 0
          ? `Complete backup downloaded; ${animeLists.unmatched} titles could not be matched to anime lists`
          : "Complete backup downloaded"
      );
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not create the complete backup");
    } finally {
      setExportingCompleteFile(false);
    }
  };

  const exportAnimeList = async (format: AnimeListFormat) => {
    if (exportingListFormat || allBookmarks.isLoading) return;
    setExportingListFormat(format);
    try {
      const lists = createAnimeListExports(
        allBookmarks.items.map((item) => ({ ...item, contentId: item._id })),
        await getAnimeExportProgress()
      );
      const date = new Date().toISOString().slice(0, 10);
      if (format === "anilist") {
        saveTextFile(
          `fishystream-anilist-${date}.json`,
          JSON.stringify(lists.anilist, null, 2),
          "application/json"
        );
      } else {
        saveTextFile(`fishystream-myanimelist-${date}.xml`, lists.myanimelist, "application/xml");
      }
      toast.success(
        lists.unmatched > 0
          ? `Exported watchlist; ${lists.unmatched} titles could not be matched to anime`
          : `Exported ${format === "anilist" ? "AniList JSON" : "MyAnimeList XML"}`
      );
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not export this anime list");
    } finally {
      setExportingListFormat(null);
    }
  };

  const stageImport = async (file?: File) => {
    if (!file) return;
    setStagedAnimeFile(null);
    if (file.size > MAX_BACKUP_BYTES) {
      toast.error("Backup files must be smaller than 5 MB");
      return;
    }
    try {
      const raw: unknown = JSON.parse(await file.text());
      const isCombined =
        isObject(raw) && raw.format === "fishystream-complete-backup" && raw.version === 1;
      const backup = readBackup(isCombined && isObject(raw) ? raw.backup : raw);
      if (!backup) throw new Error("Choose a FishyStream JSON backup file");
      setStagedFile({ name: file.name, backup, includesAnimeLists: isCombined });
      if (isCombined && isObject(raw) && isObject(raw.animeLists)) {
        const animeLists = raw.animeLists;
        const resolvedItems: AnimeBookmarkImport[] = [];
        let unmatched = 0;
        if (isObject(animeLists.anilist)) {
          const entries = parseAniListExport(JSON.stringify(animeLists.anilist));
          const resolved = await resolveAnimeBookmarks(entries, "anilist");
          resolvedItems.push(...resolved.items);
          unmatched += resolved.unmatched;
        }
        if (typeof animeLists.myanimelist === "string") {
          const entries = parseMyAnimeListExport(animeLists.myanimelist);
          const resolved = await resolveAnimeBookmarks(entries, "myanimelist");
          resolvedItems.push(...resolved.items);
          unmatched += resolved.unmatched;
        }
        const byContentId = new Map<ContentId, AnimeBookmarkImport>();
        for (const item of resolvedItems) {
          if (!byContentId.has(item.contentId)) byContentId.set(item.contentId, item);
        }
        setStagedAnimeFile({ name: file.name, items: [...byContentId.values()], unmatched });
      }
      toast.success("Backup ready to import");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not read backup file");
      setStagedFile(null);
    }
  };

  const stageAnimeImport = async (file: File | undefined, format: AnimeListFormat) => {
    if (!file) return;
    setStagedFile(null);
    setStagedAnimeFile(null);
    if (file.size > MAX_BACKUP_BYTES) {
      toast.error("Import files must be smaller than 5 MB");
      return;
    }
    setResolvingAnimeFile(true);
    try {
      const raw = await file.text();
      const entries = format === "anilist" ? parseAniListExport(raw) : parseMyAnimeListExport(raw);
      const resolved = await resolveAnimeBookmarks(entries, format);
      setStagedAnimeFile({ name: file.name, ...resolved });
      if (resolved.items.length === 0) {
        toast.error("No titles in this file matched the FishyStream catalog");
      } else {
        toast.success(`${resolved.items.length} titles are ready to import`);
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not read this anime list");
      setStagedAnimeFile(null);
    } finally {
      setResolvingAnimeFile(false);
    }
  };

  const importData = (options: { reload?: boolean; notify?: boolean } = {}): boolean => {
    if (!stagedFile) return false;
    try {
      if (importChoice === "replace") {
        Object.keys(localStorage)
          .filter((key) => key.startsWith(LIBRARY_KEY_PREFIX))
          .forEach((key) => localStorage.removeItem(key));
      }
      for (const [key, value] of Object.entries(stagedFile.backup.libraryStorage)) {
        localStorage.setItem(
          key,
          importChoice === "merge" ? mergeStoredValue(localStorage.getItem(key), value) : value
        );
      }
      const importedProgress = stagedFile.backup.progress;
      if (importedProgress) {
        setWatchProgressStore(
          importChoice === "merge"
            ? mergeWatchProgressStores(getWatchProgressStore(), importedProgress)
            : importedProgress
        );
      } else if (importChoice === "replace") {
        clearWatchProgressStore();
      }
      for (const [key, value] of Object.entries(stagedFile.backup.settings)) {
        if (key in DEFAULT_APP_SETTINGS) updateSetting(key as keyof AppSettings, value as never);
      }
      setStagedFile(null);
      if (options.notify !== false) {
        toast.success(importChoice === "merge" ? "Backup merged" : "Backup restored");
      }
      if (options.reload !== false) window.setTimeout(() => window.location.reload(), 250);
      return true;
    } catch {
      toast.error("Could not restore this backup on this device");
      return false;
    }
  };

  const importAnimeBookmarks = async (
    options: { reload?: boolean; notify?: boolean } = {}
  ): Promise<boolean> => {
    if (!stagedAnimeFile || !bookmarksReady || importingAnimeFile) return false;
    setImportingAnimeFile(true);
    try {
      const existingIds = new Set<ContentId>(bookmarkIds);
      if (importChoice === "replace") {
        await removeBookmarks(bookmarkIds);
        existingIds.clear();
      }

      const importedByFolder = new Map<string, ContentId[]>();
      let added = 0;
      let failed = 0;
      for (const item of stagedAnimeFile.items) {
        if (existingIds.has(item.contentId)) {
          try {
            await saveBookmarkAnimeIds(item.contentId, item.snapshot);
          } catch {
            failed += 1;
          }
          continue;
        }
        try {
          await saveBookmark(item.contentId, item.snapshot);
          existingIds.add(item.contentId);
          const folderEntries = importedByFolder.get(item.listName) ?? [];
          folderEntries.push(item.contentId);
          importedByFolder.set(item.listName, folderEntries);
          added += 1;
        } catch {
          failed += 1;
        }
      }

      for (const [folder, contentIds] of importedByFolder) {
        try {
          await setBookmarkFolders(contentIds, folder);
        } catch {
          failed += contentIds.length;
        }
      }

      const importedFolderNames = [...importedByFolder.keys()];
      const currentFolders = importChoice === "merge" ? getCustomFolders(user?.id ?? "guest") : [];
      setCustomFolders(
        user?.id ?? "guest",
        [...new Set([...currentFolders, ...importedFolderNames])].sort((left, right) =>
          left.localeCompare(right)
        )
      );
      setStagedAnimeFile(null);
      if (options.notify === false) {
        if (failed > 0) throw new Error(`${failed} anime titles could not be saved`);
      } else if (failed > 0) {
        toast.error(`Imported ${added} titles; ${failed} could not be saved`);
      } else if (added === 0) {
        toast.success("All matching titles were already in your library");
      } else {
        toast.success(`Imported ${added} titles into your library`);
      }
      if (options.reload) window.setTimeout(() => window.location.reload(), 250);
      return true;
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not import this anime list");
      return false;
    } finally {
      setImportingAnimeFile(false);
    }
  };

  const importCompleteBackup = async () => {
    if (!stagedFile?.includesAnimeLists || !stagedAnimeFile) return;
    if (!importData({ reload: false, notify: false })) return;
    if (!(await importAnimeBookmarks({ reload: false, notify: false }))) return;
    toast.success("Complete backup imported");
    window.setTimeout(() => window.location.reload(), 250);
  };

  const clearHistory = async () => {
    try {
      await clearRemoteHistory();
      clearWatchProgressStore();
      setClearConfirm(false);
      toast.success("Watch history cleared");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not clear watch history");
    }
  };

  const restoreDefaults = () => {
    resetSettings();
    toast.success("Default preferences restored");
    if (settings.contentLanguage !== DEFAULT_APP_SETTINGS.contentLanguage) {
      window.setTimeout(() => window.location.reload(), 100);
    }
  };

  useEffect(() => {
    const fragment = new URLSearchParams(window.location.hash.slice(1));
    const accessToken = fragment.get("access_token");
    if (!accessToken) return;
    const expectedState = sessionStorage.getItem("anilist_oauth_state");
    const returnedState = fragment.get("state");
    sessionStorage.removeItem("anilist_oauth_state");
    window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}`);
    if (!expectedState || returnedState !== expectedState) {
      toast.error("AniList connection could not be verified");
      return;
    }
    setConnecting("anilist");
    void finishAniListConnection({ accessToken })
      .then(({ username }) => toast.success(`Connected AniList as ${username}`))
      .catch((error) =>
        toast.error(error instanceof Error ? error.message : "Could not connect to AniList")
      )
      .finally(() => setConnecting(null));
  }, [finishAniListConnection]);

  useEffect(() => {
    const code = searchParams.get("code");
    if (!code || searchParams.get("state") !== sessionStorage.getItem("mal_oauth_state")) return;
    const verifier = sessionStorage.getItem("mal_oauth_verifier");
    sessionStorage.removeItem("mal_oauth_state");
    sessionStorage.removeItem("mal_oauth_verifier");
    setSearchParams({}, { replace: true });
    if (!verifier || !MAL_CLIENT_ID) return;
    setConnecting("myanimelist");
    void finishMalConnection({
      code,
      codeVerifier: verifier,
      clientId: MAL_CLIENT_ID,
      redirectUri: `${window.location.origin}/settings`
    })
      .then(({ username }) => toast.success(`Connected MyAnimeList as ${username}`))
      .catch((error) =>
        toast.error(error instanceof Error ? error.message : "Could not connect to MyAnimeList")
      )
      .finally(() => setConnecting(null));
  }, [finishMalConnection, searchParams, setSearchParams]);

  const connectAniList = () => {
    if (!ANILIST_CLIENT_ID) return;
    const stateValue = createOAuthState();
    sessionStorage.setItem("anilist_oauth_state", stateValue);
    const authorizeUrl = new URL("https://anilist.co/api/v2/oauth/authorize");
    authorizeUrl.searchParams.set("client_id", ANILIST_CLIENT_ID);
    authorizeUrl.searchParams.set("response_type", "token");
    authorizeUrl.searchParams.set("state", stateValue);
    window.location.assign(authorizeUrl.toString());
  };

  const connectMyAnimeList = () => {
    if (!MAL_CLIENT_ID) return;
    const stateValue = createOAuthState();
    const verifier = createOAuthState();
    sessionStorage.setItem("mal_oauth_state", stateValue);
    sessionStorage.setItem("mal_oauth_verifier", verifier);
    const authorizeUrl = new URL("https://myanimelist.net/v1/oauth2/authorize");
    authorizeUrl.searchParams.set("response_type", "code");
    authorizeUrl.searchParams.set("client_id", MAL_CLIENT_ID);
    authorizeUrl.searchParams.set("redirect_uri", `${window.location.origin}/settings`);
    authorizeUrl.searchParams.set("code_challenge", verifier);
    authorizeUrl.searchParams.set("code_challenge_method", "plain");
    authorizeUrl.searchParams.set("state", stateValue);
    window.location.assign(authorizeUrl.toString());
  };

  const account = (provider: "anilist" | "myanimelist") =>
    accountRecords?.find((item) => item.provider === provider);

  const navItem = (id: SectionId, compact = false) => {
    const entry = SECTIONS.find((item) => item.id === id)!;
    const Icon = entry.icon;
    return (
      <Button
        key={id}
        type="button"
        variant="ghost"
        onClick={() => setSection(id)}
        className={`settings-nav-item w-full justify-start gap-3 rounded-lg text-left ${compact ? "min-h-10 px-3 text-xs" : "min-h-11 px-3 text-sm"} ${section === id ? "bg-primary/12 text-foreground" : "text-muted-foreground hover:bg-accent/70 hover:text-foreground"}`}
        aria-current={section === id ? "page" : undefined}
      >
        <Icon className={`h-4 w-4 shrink-0 ${section === id ? "text-primary" : ""}`} />
        <span className="truncate">{entry.label}</span>
      </Button>
    );
  };

  const renderAccounts = () => (
    <SectionSurface>
      <div className="mb-4">
        <h2 className="text-sm font-semibold">Anime tracking</h2>
        <p className="mt-1 text-xs text-muted-foreground">
          Sync watched episodes with your tracking accounts.
        </p>
      </div>
      <div className="divide-y divide-border/60">
        {[
          {
            id: "anilist" as const,
            name: "AniList",
            configured: Boolean(ANILIST_CLIENT_ID),
            connect: connectAniList
          },
          {
            id: "myanimelist" as const,
            name: "MyAnimeList",
            configured: Boolean(MAL_CLIENT_ID),
            connect: connectMyAnimeList
          }
        ].map((service) => {
          const linked = account(service.id);
          return (
            <div key={service.id} className="py-4 first:pt-0 last:pb-0">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex min-w-0 items-center gap-3">
                  <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg border border-primary/25 bg-primary/10 text-xs font-semibold text-primary">
                    {service.id === "anilist" ? "A" : "MAL"}
                  </span>
                  <div className="min-w-0">
                    <p className="text-sm font-medium">{service.name}</p>
                    <p className="truncate text-xs text-muted-foreground">
                      {linked
                        ? `Connected as ${linked.username}`
                        : !isSignedIn
                          ? "Sign in to connect"
                          : service.configured
                            ? "Not connected"
                            : "Unavailable"}
                    </p>
                  </div>
                </div>
                <Button
                  size="sm"
                  variant={linked ? "outline" : "default"}
                  disabled={
                    connecting !== null ||
                    (!linked &&
                      (!isSignedIn || !service.configured || accountRecords === undefined))
                  }
                  onClick={() =>
                    linked
                      ? void removeAccount({ provider: service.id }).then(() =>
                          toast.success(`${service.name} disconnected`)
                        )
                      : service.connect()
                  }
                >
                  {connecting === service.id ? "Connecting…" : linked ? "Disconnect" : "Connect"}
                </Button>
              </div>
              {linked ? (
                <div className="mt-4 flex items-center justify-between border-t border-border/60 pt-3">
                  <span className="text-xs text-muted-foreground">Sync watch progress</span>
                  <Switch
                    id={`${service.id}-sync`}
                    checked={linked.syncEnabled}
                    onCheckedChange={(enabled) =>
                      void setAccountSync({ provider: service.id, enabled }).catch(() =>
                        toast.error(`Could not update ${service.name} sync setting`)
                      )
                    }
                  />
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
      {!isSignedIn ? (
        <p className="mt-4 border-t border-border/60 pt-4 text-xs text-muted-foreground">
          Sign in to connect anime tracking accounts.
        </p>
      ) : null}
    </SectionSurface>
  );

  const renderData = () => (
    <div className="space-y-5">
      <SectionSurface>
        <h2 className="mb-2 text-sm font-semibold">History and preferences</h2>
        <div className="divide-y divide-border/60">
          <div className="flex flex-col justify-between gap-3 py-4 first:pt-2 sm:flex-row sm:items-center">
            <div>
              <p className="text-sm font-medium">Clear watch history</p>
              <p className="mt-1 text-xs text-muted-foreground">
                Remove saved playback history and positions.
              </p>
            </div>
            <Button variant="outline" onClick={() => setClearConfirm(true)}>
              <History className="mr-2 h-4 w-4" />
              Clear history
            </Button>
          </div>
          <div className="flex flex-col justify-between gap-3 py-4 sm:flex-row sm:items-center">
            <div>
              <p className="text-sm font-medium">Restore default settings</p>
              <p className="mt-1 text-xs text-muted-foreground">
                Reset your saved preferences on this device.
              </p>
            </div>
            <Button
              variant="outline"
              onClick={restoreDefaults}
              disabled={JSON.stringify(settings) === JSON.stringify(DEFAULT_APP_SETTINGS)}
            >
              <RotateCcw className="mr-2 h-4 w-4" />
              Restore defaults
            </Button>
          </div>
        </div>
      </SectionSurface>

      <SectionSurface>
        <h2 className="text-sm font-semibold">Export</h2>
        <p className="mt-1 text-xs text-muted-foreground">
          Download your full FishyStream data or export an anime watchlist for another service.
        </p>
        <div className="mt-4 divide-y divide-border/60">
          <div className="flex flex-col justify-between gap-3 py-4 first:pt-2 sm:flex-row sm:items-center">
            <div>
              <p className="text-sm font-medium">FishyStream complete backup</p>
              <p className="mt-1 text-xs text-muted-foreground">
                Preferences, library, playback progress, AniList JSON, and MyAnimeList XML in one
                file.
              </p>
            </div>
            <Button
              className="shrink-0"
              onClick={() => void exportData()}
              disabled={
                exportingCompleteFile || exportingListFormat !== null || allBookmarks.isLoading
              }
            >
              <Download className="mr-2 h-4 w-4" />
              {exportingCompleteFile ? "Building export…" : "Export complete backup"}
            </Button>
          </div>
          <div className="flex flex-col justify-between gap-3 py-4 sm:flex-row sm:items-center">
            <div>
              <p className="text-sm font-medium">MyAnimeList XML</p>
              <p className="mt-1 text-xs text-muted-foreground">
                Anime bookmarks matched to a MyAnimeList ID.
              </p>
            </div>
            <Button
              variant="outline"
              className="shrink-0"
              onClick={() => void exportAnimeList("myanimelist")}
              disabled={
                exportingListFormat !== null || exportingCompleteFile || allBookmarks.isLoading
              }
            >
              <Download className="mr-2 h-4 w-4" />
              {exportingListFormat === "myanimelist" ? "Preparing XML…" : "Export MAL XML"}
            </Button>
          </div>
          <div className="flex flex-col justify-between gap-3 py-4 last:pb-1 sm:flex-row sm:items-center">
            <div>
              <p className="text-sm font-medium">AniList JSON</p>
              <p className="mt-1 text-xs text-muted-foreground">
                Anime bookmarks matched to AniList IDs, grouped by bookmark folder.
              </p>
            </div>
            <Button
              variant="outline"
              className="shrink-0"
              onClick={() => void exportAnimeList("anilist")}
              disabled={
                exportingListFormat !== null || exportingCompleteFile || allBookmarks.isLoading
              }
            >
              <Download className="mr-2 h-4 w-4" />
              {exportingListFormat === "anilist" ? "Preparing JSON…" : "Export AniList JSON"}
            </Button>
          </div>
        </div>
      </SectionSurface>

      <SectionSurface>
        <h2 className="text-sm font-semibold">Import a watchlist or backup</h2>
        <p className="mt-1 text-xs text-muted-foreground">
          Bring saved anime from AniList or MyAnimeList into your FishyStream library, or restore a
          FishyStream backup.
        </p>
        <div className="mt-4 space-y-3">
          <Select
            value={importFormat}
            onValueChange={(value) => {
              if (!value) return;
              setImportFormat(value as ImportFormat);
              setStagedFile(null);
              setStagedAnimeFile(null);
            }}
          >
            <SelectTrigger className="w-full border-border/70 bg-background/65">
              <SelectValue>
                {importFormat === "fishystream"
                  ? "FishyStream JSON"
                  : importFormat === "anilist"
                    ? "AniList JSON"
                    : "MyAnimeList XML"}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="fishystream">FishyStream JSON</SelectItem>
              <SelectItem value="anilist">AniList JSON</SelectItem>
              <SelectItem value="myanimelist">MyAnimeList XML</SelectItem>
            </SelectContent>
          </Select>
          <Input
            key={importFormat}
            type="file"
            accept={
              importFormat === "myanimelist"
                ? ".xml,text/xml,application/xml"
                : ".json,application/json"
            }
            aria-label={`Choose a ${importFormat === "fishystream" ? "FishyStream backup" : importFormat === "anilist" ? "AniList export" : "MyAnimeList export"} file`}
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              if (importFormat === "fishystream") void stageImport(file);
              else void stageAnimeImport(file, importFormat);
            }}
          />
          {importFormat === "anilist" ? (
            <p className="text-xs leading-relaxed text-muted-foreground">
              Choose the JSON file from AniList’s GDPR data download.
            </p>
          ) : importFormat === "myanimelist" ? (
            <p className="text-xs leading-relaxed text-muted-foreground">
              Choose the watchlist XML from MyAnimeList. Extract it first if the download is
              compressed.
            </p>
          ) : null}
          <Select
            value={importChoice}
            onValueChange={(value) => value && setImportChoice(value as typeof importChoice)}
          >
            <SelectTrigger className="w-full border-border/70 bg-background/65">
              <SelectValue>
                {importChoice === "merge"
                  ? "Merge with my data"
                  : importFormat === "fishystream"
                    ? "Replace local data"
                    : "Replace saved titles"}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="merge">Merge with my data</SelectItem>
              <SelectItem value="replace">
                {importFormat === "fishystream" ? "Replace local data" : "Replace saved titles"}
              </SelectItem>
            </SelectContent>
          </Select>
        </div>
        {resolvingAnimeFile ? (
          <p className="mt-4 text-xs text-muted-foreground" role="status">
            Reading the watchlist and matching titles to the catalog…
          </p>
        ) : null}
        {stagedFile && !stagedFile.includesAnimeLists ? (
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border/60 p-3">
            <div className="min-w-0">
              <p className="truncate text-sm font-medium">{stagedFile.name}</p>
              <p className="text-xs text-muted-foreground">
                {stagedFile.backup.progress?.entries.length ?? 0} progress entries ·{" "}
                {Object.keys(stagedFile.backup.libraryStorage).length} library records
              </p>
            </div>
            <Button onClick={() => importData()}>
              Import {importChoice === "merge" ? "and merge" : "and replace"}
            </Button>
          </div>
        ) : null}
        {stagedAnimeFile ? (
          <div className="mt-4 flex flex-col gap-3 rounded-lg border border-border/60 p-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              <p className="truncate text-sm font-medium">{stagedAnimeFile.name}</p>
              <p className="text-xs text-muted-foreground">
                {stagedAnimeFile.items.length} titles matched
                {stagedAnimeFile.unmatched > 0
                  ? ` · ${stagedAnimeFile.unmatched} could not be matched`
                  : ""}
              </p>
            </div>
            <Button
              onClick={() =>
                void (stagedFile?.includesAnimeLists
                  ? importCompleteBackup()
                  : importAnimeBookmarks())
              }
              disabled={!bookmarksReady || importingAnimeFile || stagedAnimeFile.items.length === 0}
            >
              {importingAnimeFile
                ? "Importing…"
                : stagedFile?.includesAnimeLists
                  ? `Import complete backup ${importChoice === "merge" ? "and merge" : "and replace"}`
                  : `Import ${importChoice === "merge" ? "and merge" : "and replace"}`}
            </Button>
          </div>
        ) : null}
      </SectionSurface>
    </div>
  );

  const renderPreferences = () => {
    switch (section) {
      case "library":
        return (
          <SectionSurface>
            <SelectLine
              title="Default bookmark order"
              hint="Choose how saved titles are arranged in your library."
              value={settings.bookmarkSort}
              onChange={(value) =>
                updateSetting("bookmarkSort", value as typeof settings.bookmarkSort)
              }
              options={[
                { value: "recently", label: "Recently added" },
                { value: "oldest", label: "Oldest added" },
                { value: "title-az", label: "Title A → Z" },
                { value: "title-za", label: "Title Z → A" }
              ]}
            />
            <BookmarkStatusSettings />
            <SelectLine
              title="Default bookmark layout"
              hint="Choose the layout used for saved titles."
              value={settings.bookmarkView}
              onChange={(value) =>
                updateSetting("bookmarkView", value as typeof settings.bookmarkView)
              }
              options={[
                { value: "grid", label: "Grid" },
                { value: "list", label: "List" }
              ]}
            />
          </SectionSurface>
        );
      case "browsing":
        return (
          <SectionSurface>
            <SelectLine
              title="Default movie sort"
              value={settings.defaultMovieSort}
              onChange={(value) =>
                updateSetting("defaultMovieSort", value as typeof settings.defaultMovieSort)
              }
              options={MOVIE_SORT_OPTIONS}
            />
            <SelectLine
              title="Default TV sort"
              value={settings.defaultTVSort}
              onChange={(value) =>
                updateSetting("defaultTVSort", value as typeof settings.defaultTVSort)
              }
              options={TV_SORT_OPTIONS}
            />
            <SwitchLine
              id="episode-ratings"
              title="Episode ratings"
              hint="Show scores beside episodes. The Ratings tab stays available."
              value={settings.showEpisodeRatings}
              onChange={(value) => updateSetting("showEpisodeRatings", value)}
            />
            <SwitchLine
              id="filler-markers"
              title="Anime filler markers"
              hint="Label filler episodes when Jikan data is available."
              value={settings.showFillerEpisodes}
              onChange={(value) => updateSetting("showFillerEpisodes", value)}
            />
          </SectionSurface>
        );
      case "appearance":
        return (
          <SectionSurface>
            <SettingLine title="Theme">
              <ThemeSwitcher
                value={settings.theme}
                onValueChange={(value) => updateSetting("theme", value as typeof settings.theme)}
              />
            </SettingLine>
            <SelectLine
              title="Accent color"
              value={settings.accent}
              onChange={(value) => updateSetting("accent", value as typeof settings.accent)}
              options={[
                { value: "cyan", label: "Sea glass" },
                { value: "indigo", label: "Indigo" },
                { value: "rose", label: "Rose" },
                { value: "emerald", label: "Emerald" }
              ]}
            />
            <SelectLine
              title="Corner shape"
              value={settings.radius}
              onChange={(value) => updateSetting("radius", value as typeof settings.radius)}
              options={[
                { value: "sharp", label: "Sharp" },
                { value: "rounded", label: "Rounded" },
                { value: "playful", label: "Playful" }
              ]}
            />
            <SwitchLine
              id="hero-trailer"
              title="Autoplay featured trailers"
              hint="Start trailers on featured titles on Home."
              value={settings.autoPlayHeroTrailer}
              onChange={(value) => updateSetting("autoPlayHeroTrailer", value)}
            />
            <SwitchLine
              id="hero-muted"
              title="Mute featured trailers"
              value={settings.heroTrailerMuted}
              onChange={(value) => updateSetting("heroTrailerMuted", value)}
            />
          </SectionSurface>
        );
      case "language":
        return (
          <SectionSurface>
            <SelectLine
              title="Catalog language"
              hint="Used for titles, descriptions, and cast names. The app reloads when this changes."
              value={settings.contentLanguage}
              onChange={(value) => {
                updateSetting("contentLanguage", value as typeof settings.contentLanguage);
                window.setTimeout(() => window.location.reload(), 100);
              }}
              options={[
                { value: "en-US", label: "English" },
                { value: "ja-JP", label: "Japanese" }
              ]}
            />
            <SelectLine
              title="Default anime audio"
              hint="Choose which audio track playback tries first."
              value={settings.defaultAnimeLanguage}
              onChange={(value) =>
                updateSetting("defaultAnimeLanguage", value as AnimeLanguagePreference)
              }
              options={[
                { value: "sub", label: "Subtitled first" },
                { value: "dub", label: "Dub first" }
              ]}
            />
          </SectionSurface>
        );
      case "watching":
        return (
          <SectionSurface>
            <SwitchLine
              id="autoplay-video"
              title="Autoplay video"
              hint="Start the player when a video opens."
              value={settings.autoplayVideo}
              onChange={(value) => updateSetting("autoplayVideo", value)}
            />
            <SwitchLine
              id="autoplay-next"
              title="Autoplay next episode"
              hint="Continue when the current episode ends."
              value={settings.autoplayNextEpisode}
              onChange={(value) => updateSetting("autoplayNextEpisode", value)}
            />
            <SwitchLine
              id="skip-intro"
              title="Skip intros and credits"
              hint="Skip detected segments when timing data is available."
              value={settings.autoSkipIntro}
              onChange={(value) => updateSetting("autoSkipIntro", value)}
            />
          </SectionSurface>
        );
      case "history":
        return (
          <SectionSurface>
            <SwitchLine
              id="pause-history"
              title="Pause watch history"
              hint="Stop saving playback progress to this device and your account."
              value={settings.pauseWatchHistory}
              onChange={(value) => updateSetting("pauseWatchHistory", value)}
            />
            <SwitchLine
              id="continue-row"
              title="Continue watching on Home"
              value={settings.showContinueWatchingRow}
              onChange={(value) => updateSetting("showContinueWatchingRow", value)}
            />
            <SwitchLine
              id="sync-progress"
              title="Sync anime progress"
              hint="Send progress to linked accounts with sync enabled."
              value={settings.autoSyncAnimeProgress}
              onChange={(value) => updateSetting("autoSyncAnimeProgress", value)}
            />
            <SelectLine
              title="Completion threshold"
              hint="Mark a title complete after this much has been watched."
              value={String(settings.completionThreshold)}
              onChange={(value) => updateSetting("completionThreshold", Number(value))}
              options={[60, 70, 80, 85, 90, 95].map((value) => ({
                value: String(value),
                label: `${value}%`
              }))}
            />
            <SettingLine title="Watch history" hint="Review saved titles and playback progress.">
              <Button variant="outline" onClick={() => navigate("/history")}>
                <History className="mr-2 h-4 w-4" />
                Manage history
              </Button>
            </SettingLine>
          </SectionSurface>
        );
      case "player":
        return (
          <SectionSurface>
            <SettingLine
              title="Preferred provider"
              hint="Choose a source automatically or set a default provider."
            >
              <ProviderSelect
                value={settings.defaultProvider}
                onChange={(value) =>
                  updateSetting("defaultProvider", value as typeof settings.defaultProvider)
                }
              />
            </SettingLine>
          </SectionSurface>
        );
      case "developer":
        return (
          <SectionSurface>
            <SwitchLine
              id="developer-mode"
              title="Developer mode"
              hint="Show anime metadata maintenance tools in the player."
              value={settings.devMode}
              onChange={(value) => updateSetting("devMode", value)}
            />
          </SectionSurface>
        );
      case "support":
        return (
          <SectionSurface>
            <SettingLine title="Report a bug" hint="Report an issue or a broken stream on GitHub.">
              <a
                href="https://github.com/FishyServices/FishyStream/issues/new?template=bug_report.yml"
                target="_blank"
                rel="noreferrer"
              >
                <Button variant="outline" className="w-full justify-between">
                  <span className="flex items-center gap-2">
                    <Bug className="h-4 w-4" />
                    Report a bug
                  </span>
                  <ArrowUpRight className="h-4 w-4" />
                </Button>
              </a>
            </SettingLine>
            <SettingLine
              title="DMCA and copyright"
              hint="Service model, takedown requests, and rights holder information."
            >
              <Link to="/dmca">
                <Button variant="outline" className="w-full justify-between">
                  View policy
                  <ArrowUpRight className="h-4 w-4" />
                </Button>
              </Link>
            </SettingLine>
            <SettingLine title="Source code" hint="FishyStream is open source on GitHub.">
              <a
                href="https://github.com/FishyServices/FishyStream"
                target="_blank"
                rel="noreferrer"
              >
                <Button variant="outline" className="w-full justify-between">
                  GitHub
                  <ArrowUpRight className="h-4 w-4" />
                </Button>
              </a>
            </SettingLine>
          </SectionSurface>
        );
      default:
        return null;
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <DialogContent
        data-content-modal="true"
        data-settings-dialog="true"
        showCloseButton={false}
        className="media-surface z-modal flex flex-row overflow-hidden rounded-2xl border-border/75 bg-background p-0"
      >
        <DialogTitle className="sr-only">FishyStream settings</DialogTitle>
        <DialogDescription className="sr-only">
          Manage your connected accounts, library data, and viewing preferences.
        </DialogDescription>

        <aside className="hidden w-60 shrink-0 flex-col border-r border-border/65 bg-card/35 md:flex">
          <div className="flex min-h-[4.5rem] items-center gap-3 border-b border-border/60 px-5">
            <span className="grid h-9 w-9 place-items-center rounded-lg border border-primary/35 bg-primary/10 text-xs font-bold text-primary">
              FS
            </span>
            <div>
              <p className="text-sm font-semibold">FishyStream</p>
              <p className="text-xs text-muted-foreground">Settings</p>
            </div>
          </div>
          <div className="px-3 pt-4">
            <Input
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
              placeholder="Search settings"
              aria-label="Search settings"
              className="h-10 border-border/70 bg-background/65"
            />
          </div>
          <nav className="min-h-0 flex-1 overflow-y-auto px-2 py-4" aria-label="Settings sections">
            {["Account", "Preferences", "General"].map((group) => {
              const groupItems = filteredSections.filter((item) => item.group === group);
              if (groupItems.length === 0) return null;
              return (
                <div key={group} className="mb-4 last:mb-0">
                  <h2 className="px-3 pb-2 text-[0.68rem] font-semibold text-muted-foreground">
                    {group}
                  </h2>
                  <div className="space-y-1">{groupItems.map((item) => navItem(item.id))}</div>
                </div>
              );
            })}
            {filteredSections.length === 0 ? (
              <p className="px-3 py-5 text-xs text-muted-foreground">No settings found.</p>
            ) : null}
          </nav>
        </aside>

        <main className="flex min-w-0 flex-1 flex-col overflow-hidden">
          <header className="sticky top-0 z-10 border-b border-border/60 bg-background/95 backdrop-blur-xl">
            <div className="mx-auto flex min-h-[5rem] max-w-[44rem] items-center justify-between gap-5 px-5 sm:px-8">
              <div>
                <p className="mb-1 text-xs text-primary">Your viewing space</p>
                <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
              </div>
              <Button
                variant="ghost"
                size="icon"
                className="shrink-0 text-muted-foreground hover:text-foreground"
                onClick={close}
                aria-label="Close settings"
              >
                <X className="h-4 w-4" />
              </Button>
            </div>
          </header>
          <div className="border-b border-border/60 bg-card/25 md:hidden">
            <nav
              className="settings-mobile-navigation flex gap-1 overflow-x-auto p-2"
              aria-label="Settings sections"
            >
              {SECTIONS.map((item) => {
                const Icon = item.icon;
                return (
                  <Button
                    key={item.id}
                    variant="ghost"
                    className={`min-h-10 shrink-0 gap-2 rounded-lg px-3 text-xs ${section === item.id ? "bg-primary/12 text-primary" : "text-muted-foreground"}`}
                    onClick={() => setSection(item.id)}
                  >
                    <Icon className="h-4 w-4" />
                    {item.label}
                  </Button>
                );
              })}
            </nav>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">
            <div className="mx-auto max-w-[44rem] space-y-4 px-5 py-6 sm:px-8 sm:py-8">
              {section === "accounts" ? renderAccounts() : null}
              {section === "data" ? renderData() : null}
              {section !== "accounts" && section !== "data" ? renderPreferences() : null}
            </div>
          </div>
        </main>

        <Dialog open={clearConfirm} onOpenChange={setClearConfirm}>
          <DialogContent className="z-modal max-w-md border-border/75 bg-card text-card-foreground">
            <DialogHeader>
              <DialogTitle>Clear watch history?</DialogTitle>
              <DialogDescription>
                This removes saved playback history from this device and your signed-in account.
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant="outline" onClick={() => setClearConfirm(false)}>
                Keep history
              </Button>
              <Button variant="destructive" onClick={() => void clearHistory()}>
                Clear history
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </DialogContent>
    </Dialog>
  );
}
