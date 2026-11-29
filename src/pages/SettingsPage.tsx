import type { ReactNode } from "react";
import { useEffect, useMemo, useState } from "react";
import { useAppSettings } from "@/features/settings/useAppSettings";
import {
  DEFAULT_APP_SETTINGS,
  MOVIE_SORT_OPTIONS,
  TV_SORT_OPTIONS,
  type AnimeLanguagePreference,
  type AppSettings
} from "@/shared/config/appSettings";
import {
  STREAM_PROVIDERS,
  getGroupedProviders,
  getProviderByKey,
  getProviderCapabilities
} from "@fishy/providers/streaming";
import {
  Button,
  Card,
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Switch,
  ThemeSwitcher
} from "@fishy/ui";
import { Link } from "react-router-dom";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useAction } from "convex/react";
import { useUser } from "@clerk/react";
import { api } from "../../convex/_generated/api";
import {
  ArrowUpRight,
  Bug,
  Check,
  ChevronsUpDown,
  Database,
  Download,
  History,
  Languages,
  MonitorPlay,
  Palette,
  PlayCircle,
  RotateCcw,
  Search,
  ShieldAlert,
  Tv2,
  UserRound
} from "lucide-react";
import { toast } from "@fishy/ui";
import { useClearWatchHistory } from "@/features/library/useWatchHistory";
import { useWatchProgressContext } from "@/features/library/useWatchProgress";
import {
  clearWatchProgressStore,
  getWatchProgressStore,
  mergeWatchProgressStores,
  setWatchProgressStore,
  type ProgressStore
} from "@/shared/storage/viewerStateStorage";
import { parseAppSettings } from "@/shared/storage/appSettingsStorage";

const ANILIST_CLIENT_ID = import.meta.env.VITE_ANILIST_CLIENT_ID as string | undefined;
const MAL_CLIENT_ID = import.meta.env.VITE_MAL_CLIENT_ID as string | undefined;
const WATCH_PROGRESS_STORAGE_KEY = "fishystream:library:watch-progress";
const BACKUP_STORAGE_PREFIX = "fishystream:library:";
const MAX_BACKUP_FILE_BYTES = 5 * 1024 * 1024;

type FishyStreamBackup = {
  format: "fishystream-backup";
  version: 1;
  exportedAt: string;
  settings: AppSettings;
  progress: ProgressStore | null;
  libraryStorage: Record<string, string>;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function mergeBackupStorageValue(current: string | null, incoming: string) {
  if (current === null) return incoming;
  try {
    const currentValue: unknown = JSON.parse(current);
    const incomingValue: unknown = JSON.parse(incoming);
    if (Array.isArray(currentValue) && Array.isArray(incomingValue)) {
      return JSON.stringify(
        [...new Set([...currentValue, ...incomingValue].map((item) => JSON.stringify(item)))].map(
          (item) => JSON.parse(item)
        )
      );
    }
    if (isRecord(currentValue) && isRecord(incomingValue)) {
      return JSON.stringify({ ...currentValue, ...incomingValue });
    }
  } catch {
    return incoming;
  }
  return incoming;
}

function parseBackup(value: unknown): FishyStreamBackup | null {
  if (!isRecord(value) || value.format !== "fishystream-backup" || value.version !== 1) {
    return null;
  }
  if (!isRecord(value.libraryStorage) || !isRecord(value.settings)) return null;
  const libraryStorage: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value.libraryStorage)) {
    if (!key.startsWith(BACKUP_STORAGE_PREFIX) || key === WATCH_PROGRESS_STORAGE_KEY) continue;
    if (typeof entry === "string") libraryStorage[key] = entry;
  }
  let progress: ProgressStore | null = null;
  if (
    isRecord(value.progress) &&
    value.progress.version === 3 &&
    Array.isArray(value.progress.entries) &&
    value.progress.entries.every(
      (entry) =>
        isRecord(entry) &&
        typeof entry.contentId === "string" &&
        typeof entry.progress === "number" &&
        typeof entry.positionSeconds === "number" &&
        typeof entry.durationSeconds === "number" &&
        typeof entry.completed === "boolean" &&
        typeof entry.clientUpdatedAt === "number" &&
        typeof entry.dirty === "boolean"
    )
  ) {
    progress = value.progress as unknown as ProgressStore;
  } else if (value.progress !== null) {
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

function downloadBackup(backup: FishyStreamBackup) {
  const blob = new Blob([JSON.stringify(backup, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `fishystream-backup-${new Date().toISOString().slice(0, 10)}.json`;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function randomVerifier() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function SettingRow({
  label,
  description,
  control
}: {
  label: string;
  description?: string;
  control: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-3 border-t border-border/60 py-4 first:border-t-0 first:pt-0 sm:flex-row sm:items-center sm:justify-between">
      <div className="max-w-xl space-y-1">
        <p className="text-sm font-semibold text-foreground">{label}</p>
        {description ? (
          <p className="text-xs leading-relaxed text-muted-foreground">{description}</p>
        ) : null}
      </div>
      <div className="sm:min-w-40 sm:max-w-[14rem]">{control}</div>
    </div>
  );
}

function SettingsSection({
  icon,
  title,
  children
}: {
  icon: ReactNode;
  title: string;
  children: ReactNode;
}) {
  return (
    <Card className="media-surface overflow-hidden rounded-xl border-border/65 bg-card/78 p-5 sm:p-6">
      <div className="mb-5 flex items-center gap-3">
        <span className="grid h-9 w-9 place-items-center rounded-xl bg-primary/12 text-primary">
          {icon}
        </span>
        <div>
          <h2 className="font-display text-lg font-bold text-foreground">{title}</h2>
        </div>
      </div>
      {children}
    </Card>
  );
}

function ToggleSettingControl({
  id,
  checked,
  onCheckedChange
}: {
  id: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
}) {
  return (
    <div className="flex items-center justify-end rounded-xl border border-border/65 bg-muted/35 px-3 py-2">
      <Switch id={id} checked={checked} onCheckedChange={onCheckedChange} />
    </div>
  );
}

function ProviderPicker({
  value,
  onValueChange
}: {
  value: string;
  onValueChange: (value: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const providerGroups = useMemo(() => getGroupedProviders(STREAM_PROVIDERS), []);
  const selectedProvider = value === "auto" ? null : getProviderByKey(value);
  const selectedSummary = selectedProvider ? getProviderCapabilities(selectedProvider)[0] : null;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button
            type="button"
            variant="outline"
            className="w-full justify-between rounded-lg border-border/70 bg-background/70 text-foreground hover:bg-accent"
            aria-expanded={open}
          >
            <span className="flex min-w-0 flex-col items-start text-left">
              <span className="truncate text-sm font-medium">
                {selectedProvider ? selectedProvider.name : "Auto"}
              </span>
              <span className="truncate text-xs text-muted-foreground">
                {selectedProvider ? selectedSummary : "Best available source"}
              </span>
            </span>
            <ChevronsUpDown className="h-4 w-4 text-muted-foreground" />
          </Button>
        }
      />
      <PopoverContent className="w-[min(32rem,calc(100vw-2rem))] overflow-hidden rounded-xl border-border/70 p-0 shadow-md">
        <Command className="bg-popover">
          <CommandInput placeholder="Search providers" />
          <CommandList className="max-h-96">
            <CommandEmpty>No matches.</CommandEmpty>
            <CommandGroup heading="Recommended">
              <CommandItem
                value="auto recommended default"
                onSelect={() => {
                  onValueChange("auto");
                  setOpen(false);
                }}
                className="flex items-center gap-3"
              >
                <Check className={`h-4 w-4 ${value === "auto" ? "opacity-100" : "opacity-0"}`} />
                <div className="min-w-0">
                  <div className="truncate font-medium">Auto</div>
                  <div className="truncate text-xs text-muted-foreground">
                    First working source for each title
                  </div>
                </div>
              </CommandItem>
            </CommandGroup>

            {providerGroups.map((group) => (
              <CommandGroup key={group.key} heading={group.label}>
                {group.providers.map((provider) => (
                  <CommandItem
                    key={provider.key}
                    value={`${provider.name} ${provider.key}`}
                    onSelect={() => {
                      onValueChange(provider.key);
                      setOpen(false);
                    }}
                    className="flex items-center gap-3"
                  >
                    <Check
                      className={`h-4 w-4 ${value === provider.key ? "opacity-100" : "opacity-0"}`}
                    />
                    <div className="min-w-0">
                      <div className="truncate font-medium">{provider.name}</div>
                      <div className="truncate text-xs text-muted-foreground">
                        {getProviderCapabilities(provider).join(" • ")}
                      </div>
                    </div>
                  </CommandItem>
                ))}
              </CommandGroup>
            ))}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

export function SettingsPage() {
  const { settings, updateSetting, resetSettings } = useAppSettings();
  const { isSignedIn } = useUser();
  const clearRemoteHistory = useClearWatchHistory();
  const localProgress = useWatchProgressContext();
  const accounts = useQuery(api.domains.accounts.animeAccounts.list, isSignedIn ? {} : "skip");
  const removeAccount = useMutation(api.domains.accounts.animeAccounts.remove);
  const setSyncEnabled = useMutation(api.domains.accounts.animeAccounts.setSyncEnabled);
  const finishAniListConnection = useAction(
    api.domains.accounts.animeAccounts.finishAniListConnection
  );
  const finishMyAnimeListConnection = useAction(
    api.domains.accounts.animeAccounts.finishMyAnimeListConnection
  );
  const [searchParams, setSearchParams] = useSearchParams();
  const [connecting, setConnecting] = useState<string | null>(null);
  const [activeSection, setActiveSection] = useState("accounts");
  const [importMode, setImportMode] = useState<"merge" | "replace">("merge");
  const [stagedBackup, setStagedBackup] = useState<{
    name: string;
    backup: FishyStreamBackup;
  } | null>(null);
  const [localHistoryOpen, setLocalHistoryOpen] = useState(false);
  const [clearHistoryOpen, setClearHistoryOpen] = useState(false);
  const location = useLocation();
  const navigate = useNavigate();

  const settingsSections = [
    { id: "accounts", label: "Connected accounts", group: "Account", icon: UserRound },
    { id: "data", label: "Data management", group: "Account", icon: Database },
    { id: "browsing", label: "Browsing", group: "Preferences", icon: Search },
    { id: "appearance", label: "Appearance", group: "Preferences", icon: Palette },
    { id: "language", label: "Language", group: "Preferences", icon: Languages },
    { id: "watching", label: "Watching", group: "Preferences", icon: MonitorPlay },
    { id: "history", label: "History & progress", group: "Preferences", icon: History },
    { id: "player", label: "Playback", group: "Preferences", icon: MonitorPlay },
    { id: "developer", label: "Developer", group: "General", icon: Bug },
    { id: "support", label: "Support & legal", group: "General", icon: ShieldAlert }
  ];
  const activeSectionLabel =
    settingsSections.find((section) => section.id === activeSection)?.label ?? "Settings";

  const closeSettings = () => {
    if (location.state?.backgroundLocation) navigate(-1);
    else navigate("/");
  };

  const exportBackup = () => {
    const libraryStorage: Record<string, string> = {};
    try {
      for (let index = 0; index < localStorage.length; index += 1) {
        const key = localStorage.key(index);
        if (!key || !key.startsWith(BACKUP_STORAGE_PREFIX) || key === WATCH_PROGRESS_STORAGE_KEY)
          continue;
        const value = localStorage.getItem(key);
        if (value !== null) libraryStorage[key] = value;
      }
    } catch {
      toast.error("Could not read this device's library data");
      return;
    }
    downloadBackup({
      format: "fishystream-backup",
      version: 1,
      exportedAt: new Date().toISOString(),
      settings,
      progress: getWatchProgressStore(),
      libraryStorage
    });
    toast.success("FishyStream backup downloaded");
  };

  const stageBackupFile = async (file?: File) => {
    if (!file) return;
    if (file.size > MAX_BACKUP_FILE_BYTES) {
      toast.error("Backup files must be smaller than 5 MB");
      return;
    }
    try {
      const backup = parseBackup(JSON.parse(await file.text()));
      if (!backup) throw new Error("Choose a FishyStream JSON backup file");
      setStagedBackup({ name: file.name, backup });
      toast.success("Backup ready to import");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not read backup file");
      setStagedBackup(null);
    }
  };

  const importBackup = () => {
    if (!stagedBackup) return;
    const { backup } = stagedBackup;
    try {
      if (importMode === "replace") {
        const keys = Object.keys(localStorage).filter((key) =>
          key.startsWith(BACKUP_STORAGE_PREFIX)
        );
        keys.forEach((key) => localStorage.removeItem(key));
      }
      for (const [key, value] of Object.entries(backup.libraryStorage)) {
        const storedValue =
          importMode === "merge"
            ? mergeBackupStorageValue(localStorage.getItem(key), value)
            : value;
        localStorage.setItem(key, storedValue);
      }
      if (backup.progress) {
        setWatchProgressStore(
          importMode === "merge"
            ? mergeWatchProgressStores(getWatchProgressStore(), backup.progress)
            : backup.progress
        );
      } else if (importMode === "replace") {
        clearWatchProgressStore();
      }
      Object.entries(backup.settings).forEach(([key, value]) => {
        if (key in DEFAULT_APP_SETTINGS) {
          updateSetting(key as keyof AppSettings, value as never);
        }
      });
      setStagedBackup(null);
      toast.success(importMode === "merge" ? "Backup merged" : "Backup restored");
      window.setTimeout(() => window.location.reload(), 250);
    } catch {
      toast.error("Could not restore this backup on this device");
    }
  };

  const clearHistory = async () => {
    try {
      await clearRemoteHistory();
      clearWatchProgressStore();
      setClearHistoryOpen(false);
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
    const hash = new URLSearchParams(window.location.hash.slice(1));
    const accessToken = hash.get("access_token");
    if (!accessToken) return;
    const expectedState = sessionStorage.getItem("anilist_oauth_state");
    const receivedState = hash.get("state");
    sessionStorage.removeItem("anilist_oauth_state");
    window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}`);
    if (!expectedState || receivedState !== expectedState) {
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
    void finishMyAnimeListConnection({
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
  }, [finishMyAnimeListConnection, searchParams, setSearchParams]);

  const connectAniList = () => {
    if (!ANILIST_CLIENT_ID) return;
    const state = randomVerifier();
    sessionStorage.setItem("anilist_oauth_state", state);
    const authorize = new URL("https://anilist.co/api/v2/oauth/authorize");
    authorize.searchParams.set("client_id", ANILIST_CLIENT_ID);
    authorize.searchParams.set("response_type", "token");
    authorize.searchParams.set("state", state);
    window.location.assign(authorize.toString());
  };

  const connectMyAnimeList = () => {
    if (!MAL_CLIENT_ID) return;
    const state = randomVerifier();
    const verifier = randomVerifier();
    sessionStorage.setItem("mal_oauth_state", state);
    sessionStorage.setItem("mal_oauth_verifier", verifier);
    const authorize = new URL("https://myanimelist.net/v1/oauth2/authorize");
    authorize.searchParams.set("response_type", "code");
    authorize.searchParams.set("client_id", MAL_CLIENT_ID);
    authorize.searchParams.set("redirect_uri", `${window.location.origin}/settings`);
    authorize.searchParams.set("code_challenge", verifier);
    authorize.searchParams.set("code_challenge_method", "plain");
    authorize.searchParams.set("state", state);
    window.location.assign(authorize.toString());
  };

  const linked = (provider: "anilist" | "myanimelist") =>
    accounts?.find((account) => account.provider === provider);

  return (
    <Dialog open onOpenChange={(open) => !open && closeSettings()}>
      <DialogContent
        data-content-modal="true"
        data-settings-dialog="true"
        className="media-surface z-modal flex flex-row overflow-hidden rounded-xl border-border/75 bg-background"
      >
        <DialogTitle className="sr-only">FishyStream settings</DialogTitle>
        <DialogDescription className="sr-only">
          Manage your account, browsing, appearance, and playback preferences.
        </DialogDescription>
        <aside className="hidden w-64 shrink-0 flex-col border-r border-border/65 bg-card/55 md:flex">
          <div className="flex items-center gap-3 border-b border-border/60 px-5 py-5">
            <span className="grid h-9 w-9 place-items-center rounded-xl border border-primary/35 bg-primary/12 font-mono text-xs font-bold text-primary">
              FS
            </span>
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold">FishyStream</p>
              <p className="text-xs text-muted-foreground">Settings</p>
            </div>
          </div>
          <Command className="flex min-h-0 flex-1 flex-col bg-transparent">
            <div className="px-3 pt-4">
              <CommandInput
                placeholder="Search settings"
                className="h-10 rounded-lg border-border/70 bg-background/70"
              />
            </div>
            <CommandList className="min-h-0 max-h-none flex-1 px-2 py-3">
              <CommandEmpty className="px-3 py-5 text-xs text-muted-foreground">
                No settings found.
              </CommandEmpty>
              {["Account", "Preferences", "General"].map((group) => (
                <CommandGroup key={group} heading={group}>
                  {settingsSections
                    .filter((section) => section.group === group)
                    .map((section) => (
                      <CommandItem
                        key={section.id}
                        value={section.label}
                        onSelect={() => setActiveSection(section.id)}
                        className={`min-h-10 gap-3 rounded-lg px-3 ${activeSection === section.id ? "bg-primary/10 text-primary" : "text-muted-foreground"} aria-selected:bg-primary/10 aria-selected:text-primary`}
                      >
                        <section.icon className="h-4 w-4" />
                        <span>{section.label}</span>
                      </CommandItem>
                    ))}
                </CommandGroup>
              ))}
            </CommandList>
          </Command>
          <div className="border-t border-border/60 px-5 py-3 text-xs text-muted-foreground">
            FishyStream · v0.1.0
          </div>
        </aside>

        <main className="min-w-0 flex-1 overflow-y-auto">
          <header className="sticky top-0 z-10 flex items-center justify-between border-b border-border/60 bg-background/90 px-5 py-4 backdrop-blur-xl sm:px-8">
            <div>
              <h1 className="font-display text-xl font-semibold tracking-tight sm:text-2xl">
                {activeSectionLabel}
              </h1>
            </div>
            <Button
              variant="outline"
              className="mr-8 shrink-0 rounded-xl"
              onClick={restoreDefaults}
              disabled={JSON.stringify(settings) === JSON.stringify(DEFAULT_APP_SETTINGS)}
              aria-label="Reset preferences to defaults"
            >
              <RotateCcw className="mr-2 h-4 w-4" /> Reset
            </Button>
          </header>
          <nav
            className="flex gap-1 overflow-x-auto border-b border-border/60 px-3 py-2 md:hidden"
            aria-label="Settings sections"
          >
            {settingsSections.map((section) => (
              <Button
                key={section.id}
                type="button"
                variant="ghost"
                className={`min-h-10 shrink-0 gap-2 rounded-lg px-3 text-xs ${activeSection === section.id ? "bg-primary/10 text-primary" : "text-muted-foreground"}`}
                onClick={() => setActiveSection(section.id)}
              >
                <section.icon className="h-4 w-4" />
                {section.label}
              </Button>
            ))}
          </nav>
          <div className="space-y-6 p-5 sm:p-8">
            <section className={activeSection === "accounts" ? "" : "hidden"}>
              <SettingsSection icon={<Tv2 className="h-4 w-4" />} title="Connected accounts">
                <p className="mb-4 text-sm text-muted-foreground">
                  Sync anime progress with your tracking accounts.
                </p>
                {[
                  {
                    provider: "anilist" as const,
                    label: "AniList",
                    configured: Boolean(ANILIST_CLIENT_ID),
                    connect: connectAniList
                  },
                  {
                    provider: "myanimelist" as const,
                    label: "MyAnimeList",
                    configured: Boolean(MAL_CLIENT_ID),
                    connect: connectMyAnimeList
                  }
                ].map(({ provider, label, configured, connect }) => {
                  const account = linked(provider);
                  return (
                    <div
                      key={provider}
                      className="rounded-xl border border-border/65 bg-background/35 px-4 py-3"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="flex min-w-0 items-center gap-3">
                          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg border border-primary/30 bg-primary/10 text-xs font-bold text-primary">
                            {provider === "anilist" ? "A" : "MAL"}
                          </span>
                          <div className="min-w-0">
                            <p className="text-sm font-semibold text-foreground">{label}</p>
                            <p className="truncate text-xs text-muted-foreground">
                              {account
                                ? `Connected as ${account.username}`
                                : !isSignedIn
                                  ? "Sign in to connect"
                                  : configured
                                    ? "Not connected"
                                    : "Unavailable"}
                            </p>
                          </div>
                        </div>
                        <Button
                          type="button"
                          size="sm"
                          variant={account ? "outline" : "default"}
                          className="shrink-0 rounded-lg"
                          disabled={
                            connecting !== null ||
                            (account ? false : !isSignedIn || !configured || accounts === undefined)
                          }
                          onClick={() =>
                            account
                              ? void removeAccount({ provider }).then(() =>
                                  toast.success(`${label} disconnected`)
                                )
                              : connect()
                          }
                        >
                          {connecting === provider
                            ? "Connecting…"
                            : account
                              ? "Disconnect"
                              : "Connect"}
                        </Button>
                      </div>
                      {account ? (
                        <div className="mt-3 flex items-center justify-between gap-3 border-t border-border/60 pt-3">
                          <span className="text-xs text-muted-foreground">Sync watch progress</span>
                          <Switch
                            id={`${provider}-progress-sync`}
                            checked={account.syncEnabled}
                            onCheckedChange={(enabled) =>
                              void setSyncEnabled({ provider, enabled }).catch(() =>
                                toast.error(`Could not update ${label} sync setting`)
                              )
                            }
                          />
                        </div>
                      ) : null}
                    </div>
                  );
                })}
                {!isSignedIn ? (
                  <p className="border-t border-border/60 pt-4 text-xs text-muted-foreground">
                    Sign in to connect anime accounts.
                  </p>
                ) : null}
              </SettingsSection>
            </section>

            <section className={activeSection === "data" ? "" : "hidden"}>
              <SettingsSection icon={<Database className="h-4 w-4" />} title="Data management">
                <div className="grid gap-4 lg:grid-cols-2">
                  <div className="rounded-xl border border-border/65 bg-background/35 p-4">
                    <h3 className="text-sm font-semibold">History and preferences</h3>
                    <p className="mt-1 text-xs text-muted-foreground">
                      Clear this device’s watch history or restore the app’s default preferences.
                    </p>
                    <div className="mt-4 flex flex-wrap gap-2">
                      <Button variant="outline" onClick={() => setClearHistoryOpen(true)}>
                        Clear watch history
                      </Button>
                      <Button
                        variant="outline"
                        onClick={restoreDefaults}
                        disabled={JSON.stringify(settings) === JSON.stringify(DEFAULT_APP_SETTINGS)}
                      >
                        <RotateCcw className="mr-2 h-4 w-4" /> Restore defaults
                      </Button>
                    </div>
                  </div>

                  <div className="rounded-xl border border-border/65 bg-background/35 p-4">
                    <h3 className="text-sm font-semibold">Export backup</h3>
                    <p className="mt-1 text-xs text-muted-foreground">
                      Save this device’s preferences, library cache, and watch progress as a
                      FishyStream JSON file.
                    </p>
                    <Button className="mt-4" onClick={exportBackup}>
                      <Download className="mr-2 h-4 w-4" /> Export FishyStream JSON
                    </Button>
                  </div>

                  <div className="rounded-xl border border-border/65 bg-background/35 p-4 lg:col-span-2">
                    <h3 className="text-sm font-semibold">Import backup</h3>
                    <p className="mt-1 text-xs text-muted-foreground">
                      Preview a FishyStream backup before merging it with this device or replacing
                      its local library data.
                    </p>
                    <div className="mt-4 grid gap-3 sm:grid-cols-[minmax(0,1fr)_13rem]">
                      <Input
                        type="file"
                        accept="application/json,.json"
                        aria-label="Choose a FishyStream backup file"
                        onChange={(event) => void stageBackupFile(event.currentTarget.files?.[0])}
                      />
                      <Select
                        value={importMode}
                        onValueChange={(value) => setImportMode(value as typeof importMode)}
                      >
                        <SelectTrigger className="rounded-lg border-border/70 bg-background/70">
                          <SelectValue placeholder="Import mode" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="merge">Merge with my data</SelectItem>
                          <SelectItem value="replace">Replace local data</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                    {stagedBackup ? (
                      <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border/60 p-3">
                        <div className="min-w-0">
                          <p className="truncate text-sm font-medium">{stagedBackup.name}</p>
                          <p className="text-xs text-muted-foreground">
                            {stagedBackup.backup.progress?.entries.length ?? 0} progress entries ·{" "}
                            {Object.keys(stagedBackup.backup.libraryStorage).length} library records
                          </p>
                        </div>
                        <Button onClick={importBackup}>
                          Import {importMode === "merge" ? "and merge" : "and replace"}
                        </Button>
                      </div>
                    ) : null}
                  </div>

                  <div className="rounded-xl border border-border/65 bg-background/35 p-4 lg:col-span-2">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div>
                        <h3 className="text-sm font-semibold">History on this device</h3>
                        <p className="mt-1 text-xs text-muted-foreground">
                          Preview the playback history saved in this browser.
                        </p>
                      </div>
                      <Button
                        variant="outline"
                        onClick={() => setLocalHistoryOpen((open) => !open)}
                        disabled={!localProgress?.size}
                      >
                        <History className="mr-2 h-4 w-4" />
                        {localHistoryOpen ? "Hide local history" : "Preview local history"}
                      </Button>
                    </div>
                    {localHistoryOpen ? (
                      <ul className="mt-4 divide-y divide-border/60">
                        {[...(localProgress ?? new Map())]
                          .sort((left, right) => right[1].clientUpdatedAt - left[1].clientUpdatedAt)
                          .map(([id, entry]) => (
                            <li key={id} className="flex items-center justify-between gap-3 py-3">
                              <span className="truncate text-sm">
                                {entry.snapshot?.title ?? "Saved playback"}
                              </span>
                              <span className="shrink-0 text-xs text-muted-foreground">
                                {Math.round(entry.progress)}%
                              </span>
                            </li>
                          ))}
                      </ul>
                    ) : null}
                  </div>
                </div>
              </SettingsSection>
            </section>

            <section className={activeSection === "appearance" ? "" : "hidden"}>
              <SettingsSection icon={<Palette className="h-4 w-4" />} title="Appearance">
                <SettingRow
                  label="Theme"
                  control={
                    <ThemeSwitcher
                      value={settings.theme}
                      onValueChange={(value) =>
                        updateSetting("theme", value as typeof settings.theme)
                      }
                    />
                  }
                />

                <SettingRow
                  label="Accent color"
                  control={
                    <Select
                      value={settings.accent}
                      onValueChange={(value) => updateSetting("accent", value as any)}
                    >
                      <SelectTrigger className="w-full rounded-lg border-border/70 bg-background/70 text-foreground">
                        <SelectValue placeholder="Accent" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="indigo">Tidal blue</SelectItem>
                        <SelectItem value="cyan">Sea glass</SelectItem>
                        <SelectItem value="rose">Rose</SelectItem>
                        <SelectItem value="emerald">Emerald</SelectItem>
                      </SelectContent>
                    </Select>
                  }
                />

                <SettingRow
                  label="Corner radius"
                  control={
                    <Select
                      value={settings.radius}
                      onValueChange={(value) => updateSetting("radius", value as any)}
                    >
                      <SelectTrigger className="w-full rounded-lg border-border/70 bg-background/70 text-foreground">
                        <SelectValue placeholder="Radius" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="sharp">Sharp</SelectItem>
                        <SelectItem value="rounded">Rounded</SelectItem>
                        <SelectItem value="playful">Playful</SelectItem>
                      </SelectContent>
                    </Select>
                  }
                />

                <SettingRow
                  label="Autoplay trailer"
                  description="On hero content"
                  control={
                    <ToggleSettingControl
                      id="hero-trailer"
                      checked={settings.autoPlayHeroTrailer}
                      onCheckedChange={(checked) => updateSetting("autoPlayHeroTrailer", checked)}
                    />
                  }
                />

                <SettingRow
                  label="Start trailers muted"
                  control={
                    <ToggleSettingControl
                      id="hero-muted"
                      checked={settings.heroTrailerMuted}
                      onCheckedChange={(checked) => updateSetting("heroTrailerMuted", checked)}
                    />
                  }
                />
              </SettingsSection>
            </section>

            <div className="space-y-6">
              <section className={activeSection === "browsing" ? "" : "hidden"}>
                <SettingsSection icon={<Tv2 className="h-4 w-4" />} title="Browse">
                  <SettingRow
                    label="Default movie sort"
                    control={
                      <Select
                        value={settings.defaultMovieSort}
                        onValueChange={(value) =>
                          updateSetting(
                            "defaultMovieSort",
                            value as typeof settings.defaultMovieSort
                          )
                        }
                      >
                        <SelectTrigger className="w-full rounded-lg border-border/70 bg-background/70 text-foreground">
                          <SelectValue placeholder="Sort" />
                        </SelectTrigger>
                        <SelectContent>
                          {MOVIE_SORT_OPTIONS.map((option) => (
                            <SelectItem key={option.value} value={option.value}>
                              {option.label}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    }
                  />

                  <SettingRow
                    label="Default TV sort"
                    control={
                      <Select
                        value={settings.defaultTVSort}
                        onValueChange={(value) =>
                          updateSetting("defaultTVSort", value as typeof settings.defaultTVSort)
                        }
                      >
                        <SelectTrigger className="w-full rounded-lg border-border/70 bg-background/70 text-foreground">
                          <SelectValue placeholder="Sort" />
                        </SelectTrigger>
                        <SelectContent>
                          {TV_SORT_OPTIONS.map((option) => (
                            <SelectItem key={option.value} value={option.value}>
                              {option.label}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    }
                  />
                  <SettingRow
                    label="Episode ratings"
                    description="Show scores beside episodes; the Ratings tab stays available"
                    control={
                      <ToggleSettingControl
                        id="episode-ratings"
                        checked={settings.showEpisodeRatings}
                        onCheckedChange={(checked) => updateSetting("showEpisodeRatings", checked)}
                      />
                    }
                  />
                  <SettingRow
                    label="Anime filler markers"
                    description="Automatically show filler labels while browsing episodes (based on https://jikan.moe API)"
                    control={
                      <ToggleSettingControl
                        id="anime-filler-markers"
                        checked={settings.showFillerEpisodes}
                        onCheckedChange={(checked) => updateSetting("showFillerEpisodes", checked)}
                      />
                    }
                  />
                </SettingsSection>
              </section>

              <section className={activeSection === "language" ? "" : "hidden"}>
                <SettingsSection icon={<Languages className="h-4 w-4" />} title="Language">
                  <SettingRow
                    label="Title and character language"
                    description="Change the language used for catalog titles, descriptions, and cast names."
                    control={
                      <Select
                        value={settings.contentLanguage}
                        onValueChange={(value) => {
                          updateSetting(
                            "contentLanguage",
                            value as typeof settings.contentLanguage
                          );
                          window.setTimeout(() => window.location.reload(), 100);
                        }}
                      >
                        <SelectTrigger className="w-full rounded-lg border-border/70 bg-background/70 text-foreground">
                          <SelectValue placeholder="Language" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="en-US">English</SelectItem>
                          <SelectItem value="ja-JP">Japanese</SelectItem>
                        </SelectContent>
                      </Select>
                    }
                  />
                  <SettingRow
                    label="Default anime audio"
                    description="Choose whether playback tries subtitles or dubbed audio first."
                    control={
                      <Select
                        value={settings.defaultAnimeLanguage}
                        onValueChange={(value) =>
                          updateSetting("defaultAnimeLanguage", value as AnimeLanguagePreference)
                        }
                      >
                        <SelectTrigger className="w-full rounded-lg border-border/70 bg-background/70 text-foreground">
                          <SelectValue placeholder="Audio" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="sub">Subtitled first</SelectItem>
                          <SelectItem value="dub">Dub first</SelectItem>
                        </SelectContent>
                      </Select>
                    }
                  />
                </SettingsSection>
              </section>

              <section className={activeSection === "watching" ? "" : "hidden"}>
                <SettingsSection icon={<MonitorPlay className="h-4 w-4" />} title="Watching">
                  <SettingRow
                    label="Autoplay"
                    description="Start the FishyStream player when a video opens."
                    control={
                      <ToggleSettingControl
                        id="autoplay-video"
                        checked={settings.autoplayVideo}
                        onCheckedChange={(checked) => updateSetting("autoplayVideo", checked)}
                      />
                    }
                  />
                  <SettingRow
                    label="Autoplay next episode"
                    description="Continue to the next episode when this one ends."
                    control={
                      <ToggleSettingControl
                        id="autoplay-next-episode"
                        checked={settings.autoplayNextEpisode}
                        onCheckedChange={(checked) => updateSetting("autoplayNextEpisode", checked)}
                      />
                    }
                  />
                  <SettingRow
                    label="Auto-skip intro and outro"
                    description="Skip detected intros and credits when segment data is available."
                    control={
                      <ToggleSettingControl
                        id="auto-skip-intro"
                        checked={settings.autoSkipIntro}
                        onCheckedChange={(checked) => updateSetting("autoSkipIntro", checked)}
                      />
                    }
                  />
                  <SettingRow
                    label="Episode list layout"
                    control={
                      <Select
                        value={settings.episodeListLayout}
                        onValueChange={(value) =>
                          updateSetting(
                            "episodeListLayout",
                            value as typeof settings.episodeListLayout
                          )
                        }
                      >
                        <SelectTrigger className="w-full rounded-lg border-border/70 bg-background/70 text-foreground">
                          <SelectValue placeholder="Layout" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="auto">Automatic</SelectItem>
                          <SelectItem value="list">List</SelectItem>
                          <SelectItem value="grid">Grid</SelectItem>
                        </SelectContent>
                      </Select>
                    }
                  />
                </SettingsSection>
              </section>

              <section className={activeSection === "history" ? "" : "hidden"}>
                <SettingsSection icon={<History className="h-4 w-4" />} title="History & progress">
                  <SettingRow
                    label="Pause watch history"
                    description="Stop recording playback progress on this device and account."
                    control={
                      <ToggleSettingControl
                        id="pause-watch-history"
                        checked={settings.pauseWatchHistory}
                        onCheckedChange={(checked) => updateSetting("pauseWatchHistory", checked)}
                      />
                    }
                  />
                  <SettingRow
                    label="Show continue watching on Home"
                    control={
                      <ToggleSettingControl
                        id="continue-row-history"
                        checked={settings.showContinueWatchingRow}
                        onCheckedChange={(checked) =>
                          updateSetting("showContinueWatchingRow", checked)
                        }
                      />
                    }
                  />
                  <SettingRow
                    label="Auto Sync anime progress"
                    description="Send playback progress to linked accounts with sync enabled."
                    control={
                      <ToggleSettingControl
                        id="auto-sync-anime-progress"
                        checked={settings.autoSyncAnimeProgress}
                        onCheckedChange={(checked) =>
                          updateSetting("autoSyncAnimeProgress", checked)
                        }
                      />
                    }
                  />
                  <SettingRow
                    label="Completion threshold"
                    description="Mark a title complete after watching this percentage."
                    control={
                      <Select
                        value={String(settings.completionThreshold)}
                        onValueChange={(value) =>
                          updateSetting("completionThreshold", Number(value))
                        }
                      >
                        <SelectTrigger className="w-full rounded-lg border-border/70 bg-background/70 text-foreground">
                          <SelectValue placeholder="Threshold" />
                        </SelectTrigger>
                        <SelectContent>
                          {[60, 70, 80, 85, 90, 95].map((threshold) => (
                            <SelectItem key={threshold} value={String(threshold)}>
                              {threshold}%
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    }
                  />
                  <SettingRow
                    label="Watch history"
                    description="Review or remove saved titles."
                    control={
                      <Button variant="outline" onClick={() => navigate("/history")}>
                        <History className="mr-2 h-4 w-4" /> Manage history
                      </Button>
                    }
                  />
                </SettingsSection>
              </section>

              <section className={activeSection === "player" ? "" : "hidden"}>
                <SettingsSection icon={<MonitorPlay className="h-4 w-4" />} title="Playback">
                  <SettingRow
                    label="Preferred provider"
                    control={
                      <ProviderPicker
                        value={settings.defaultProvider}
                        onValueChange={(value) =>
                          updateSetting("defaultProvider", value as typeof settings.defaultProvider)
                        }
                      />
                    }
                  />
                </SettingsSection>
              </section>

              <section className={activeSection === "developer" ? "" : "hidden"}>
                <SettingsSection icon={<Bug className="h-4 w-4" />} title="Developer">
                  <SettingRow
                    label="Dev mode"
                    description="Show maintenance tools for cached anime metadata"
                    control={
                      <ToggleSettingControl
                        id="dev-mode"
                        checked={settings.devMode}
                        onCheckedChange={(checked) => updateSetting("devMode", checked)}
                      />
                    }
                  />
                  {settings.devMode ? (
                    <p className="border-t border-border/60 pt-4 text-xs text-muted-foreground">
                      Anime mapping tools appear in the video player while an anime series is
                      playing.
                    </p>
                  ) : null}
                </SettingsSection>
              </section>

              <section className={activeSection === "support" ? "" : "hidden"}>
                <SettingsSection icon={<ShieldAlert className="h-4 w-4" />} title="Support & Legal">
                  <SettingRow
                    label="Report a bug"
                    description="Found an issue or broken stream? File an issue on GitHub"
                    control={
                      <a
                        href="https://github.com/FishyServices/FishyStream/issues/new?template=bug_report.yml"
                        target="_blank"
                        rel="noreferrer"
                        className="block"
                      >
                        <Button variant="outline" className="w-full justify-between rounded-xl">
                          <span className="flex items-center gap-2">
                            <Bug className="h-4 w-4" />
                            Report Bug
                          </span>
                          <ArrowUpRight className="h-4 w-4 text-muted-foreground" />
                        </Button>
                      </a>
                    }
                  />

                  <SettingRow
                    label="DMCA & Copyright policy"
                    description="Service model, takedown requests, and rights holder info"
                    control={
                      <Link to="/dmca" className="block">
                        <Button variant="outline" className="w-full justify-between rounded-xl">
                          <span>View Policy</span>
                          <ArrowUpRight className="h-4 w-4 text-muted-foreground" />
                        </Button>
                      </Link>
                    }
                  />

                  <SettingRow
                    label="Source code"
                    description="FishyStream is open-source on GitHub"
                    control={
                      <a
                        href="https://github.com/FishyServices/FishyStream"
                        target="_blank"
                        rel="noreferrer"
                        className="block"
                      >
                        <Button variant="outline" className="w-full justify-between rounded-xl">
                          <span>GitHub</span>
                          <ArrowUpRight className="h-4 w-4 text-muted-foreground" />
                        </Button>
                      </a>
                    }
                  />
                </SettingsSection>
              </section>
            </div>
          </div>
        </main>
        <Dialog open={clearHistoryOpen} onOpenChange={setClearHistoryOpen}>
          <DialogContent className="z-modal max-w-md border-border/75 bg-card text-card-foreground">
            <DialogHeader>
              <DialogTitle>Clear watch history?</DialogTitle>
              <DialogDescription>
                This removes saved playback history from this device and your signed-in account.
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant="outline" onClick={() => setClearHistoryOpen(false)}>
                Cancel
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
