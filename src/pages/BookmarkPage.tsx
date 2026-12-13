import { useEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { useSeoMeta } from "@/shared/seo/useSeoMeta";
import {
  Film,
  BookMarked,
  CalendarDays,
  FolderPlus,
  Folder,
  Trash2,
  MoreHorizontal,
  ArrowDownUp,
  LayoutGrid,
  List,
  Play,
  Search,
  X,
  CheckSquare,
  Square,
  Pencil,
  ChevronDown,
  ChevronRight,
  ListMinus
} from "lucide-react";
import { Header } from "@/ui/components/Header";
import { MovieCard } from "@/ui/components/MovieCard";
import { RecommendationsSection } from "@/ui/components/RecommendationsSection";
import { EmptyState, GridSkeleton, PageHeader } from "@/ui/components/UXPrimitives";
import {
  useBookmarkPagination,
  useUpdateBookmarkFolder,
  useDeleteBookmarkFolder,
  useRenameBookmarkFolder,
  useRemoveBookmarkEntries,
  useSetBookmarkFolderForEntries,
  useBookmarkSummary,
  useUpdateBookmarkStatus,
  type BookmarkStatus
} from "@/features/library/useBookmark";
import { useUser } from "@clerk/react";
import { createPlayHandler } from "@/shared/navigation/watchNavigation";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Tabs,
  TabsList,
  TabsTrigger,
  Badge,
  toast,
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem
} from "@fishy/ui";
import type { BookmarkStatusState, ContentId, BookmarkGridItem } from "@content/contentMetadata";
import {
  getCustomFolders,
  setCustomFolders as setLSCustomFolders
} from "@/shared/storage/viewerStateStorage";
import { getSessionStorageItem, setSessionStorageItem } from "@/shared/storage/browserStorage";
import { useAppSettings } from "@/features/settings/useAppSettings";
import { useContentDetail } from "@/features/catalog/queries/useContent";

const SORT_OPTIONS = [
  { id: "recently", label: "Recently added" },
  { id: "oldest", label: "Oldest added" },
  { id: "title-az", label: "Title A → Z" },
  { id: "title-za", label: "Title Z → A" }
] as const;

type SortOption = (typeof SORT_OPTIONS)[number]["id"];
type ViewLayout = "grid" | "list";
type TypeFilter = "all" | "movie" | "tv";
type StatusFilter = "all" | BookmarkStatus | "unset";

const BOOKMARK_STATUSES: Array<{ value: BookmarkStatus; label: string }> = [
  { value: "want-to-watch", label: "Want to watch" },
  { value: "waiting", label: "Waiting for release" },
  { value: "watching", label: "Watching" }
];

function bookmarkStatusLabel(status?: BookmarkStatus) {
  return BOOKMARK_STATUSES.find((entry) => entry.value === status)?.label ?? status;
}

const FILTER_PREF_KEY = "fishystream:bookmarks:filters";

function pluralize(count: number, noun: string) {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function getStoredFilters(customStatuses: string[] = []): {
  folder: string;
  search: string;
  type: TypeFilter;
  status: StatusFilter;
} {
  if (typeof window === "undefined")
    return { folder: "all", search: "", type: "all", status: "all" };
  try {
    const stored = getSessionStorageItem(FILTER_PREF_KEY);
    const value = stored ? (JSON.parse(stored) as Partial<Record<string, unknown>>) : {};
    return {
      folder: typeof value.folder === "string" ? value.folder : "all",
      search: typeof value.search === "string" ? value.search : "",
      type: value.type === "movie" || value.type === "tv" ? value.type : "all",
      status:
        value.status === "want-to-watch" ||
        value.status === "waiting" ||
        value.status === "watching" ||
        value.status === "unset" ||
        customStatuses.includes(String(value.status))
          ? (value.status as StatusFilter)
          : "all"
    };
  } catch {
    return { folder: "all", search: "", type: "all", status: "all" };
  }
}

function useDebouncedValue<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(value), delayMs);
    return () => window.clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
}

function FolderPickerItems({
  folderOptions,
  onSelect
}: {
  folderOptions: string[];
  onSelect: (folder: string) => void;
}) {
  return (
    <>
      <DropdownMenuItem
        className="rounded-md px-3 py-2 text-xs font-medium text-muted-foreground focus:bg-accent focus:text-accent-foreground"
        onClick={() => onSelect("unsorted")}
      >
        Unsorted
      </DropdownMenuItem>
      {folderOptions.map((folder) => (
        <DropdownMenuItem
          key={folder}
          className="rounded-md px-3 py-2 text-xs font-medium text-muted-foreground focus:bg-accent focus:text-accent-foreground"
          onClick={() => onSelect(folder)}
        >
          {folder}
        </DropdownMenuItem>
      ))}
    </>
  );
}

function RenameFolderDialog({
  folderName,
  folderNames,
  open,
  onOpenChange,
  onRename
}: {
  folderName: string | null;
  folderNames: string[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onRename: (folderName: string, nextName: string) => Promise<boolean>;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    if (open && inputRef.current) inputRef.current.value = folderName ?? "";
  }, [folderName, open]);

  const submit = async () => {
    if (!folderName) return;
    const nextName = inputRef.current?.value.trim() ?? "";
    if (!nextName || nextName === folderName) {
      onOpenChange(false);
      return;
    }
    if (folderNames.some((name) => name.toLowerCase() === nextName.toLowerCase())) {
      toast.error("A folder with that name already exists");
      return;
    }

    setIsSubmitting(true);
    const renamed = await onRename(folderName, nextName);
    setIsSubmitting(false);
    if (renamed) onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-content-modal="true"
        className="border-border/70 bg-card text-card-foreground"
      >
        <DialogHeader>
          <DialogTitle>Rename folder</DialogTitle>
          <DialogDescription className="text-muted-foreground">
            Titles inside &quot;{folderName}&quot; will move to the new name.
          </DialogDescription>
        </DialogHeader>
        <Input
          ref={inputRef}
          defaultValue={folderName ?? ""}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              void submit();
            }
          }}
          placeholder="Folder name"
          autoFocus
          className="rounded-md border-input bg-background text-foreground placeholder:text-muted-foreground"
        />
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button disabled={isSubmitting} onClick={() => void submit()}>
            {isSubmitting ? "Renaming…" : "Rename"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ItemActionsMenu({
  folderOptions,
  isOpen,
  onOpenChange,
  onAssignFolder,
  onAssignStatus,
  statusOptions,
  seasonNumbers,
  seasonLoading,
  selectedSeason,
  onAssignSeason,
  onRemove,
  trigger
}: {
  folderOptions: string[];
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  onAssignFolder: (folder: string) => void;
  onAssignStatus: (status?: BookmarkStatus) => void;
  statusOptions: Array<{ value: BookmarkStatus; label: string }>;
  seasonNumbers: number[];
  seasonLoading: boolean;
  selectedSeason?: number;
  onAssignSeason: (season?: number) => void;
  onRemove: () => void;
  trigger: ReactElement;
}) {
  return (
    <DropdownMenu open={isOpen} onOpenChange={onOpenChange}>
      <DropdownMenuTrigger render={trigger} />
      <DropdownMenuContent className="w-48 rounded-lg border-border bg-popover p-1 shadow-md">
        <FolderPickerItems folderOptions={folderOptions} onSelect={onAssignFolder} />
        <div className="my-1 h-px bg-border" />
        {seasonNumbers.length > 0 && (
          <>
            <DropdownMenuItem onClick={() => onAssignSeason(undefined)}>
              Any season
            </DropdownMenuItem>
            {seasonNumbers.map((season) => (
              <DropdownMenuItem key={season} onClick={() => onAssignSeason(season)}>
                {season === 0 ? "Specials" : `Season ${season}`}
                {selectedSeason === season ? " ✓" : ""}
              </DropdownMenuItem>
            ))}
            <div className="my-1 h-px bg-border" />
          </>
        )}
        {seasonLoading && <DropdownMenuItem disabled>Loading seasons…</DropdownMenuItem>}
        {statusOptions.map((status) => (
          <DropdownMenuItem key={status.value} onClick={() => onAssignStatus(status.value)}>
            {status.label}
          </DropdownMenuItem>
        ))}
        <DropdownMenuItem onClick={() => onAssignStatus(undefined)}>Clear status</DropdownMenuItem>
        <div className="my-1 h-px bg-border" />
        <DropdownMenuItem
          className="rounded-md px-3 py-2 text-xs font-medium text-destructive focus:bg-destructive/10 focus:text-destructive"
          onClick={onRemove}
        >
          <ListMinus className="mr-2 inline h-4 w-4" />
          Remove from list
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

interface BookmarkCardProps {
  item: BookmarkGridItem;
  layout: ViewLayout;
  selectionMode: boolean;
  isSelected: boolean;
  isDragging: boolean;
  isMenuOpen: boolean;
  canDrag: boolean;
  folderOptions: string[];
  onToggleSelected: () => void;
  onDragStart: () => void;
  onDragEnd: () => void;
  onMenuOpenChange: (open: boolean) => void;
  onAssignFolder: (folder: string) => void;
  onAssignStatus: (status?: BookmarkStatus) => void;
  statusOptions: Array<{ value: BookmarkStatus; label: string }>;
  onAssignSeason: (season?: number) => void;
  onRemove: () => void;
  onPlay: ReturnType<typeof createPlayHandler>;
}

function BookmarkCard({
  item,
  layout,
  selectionMode,
  isSelected,
  isDragging,
  isMenuOpen,
  canDrag,
  folderOptions,
  onToggleSelected,
  onDragStart,
  onDragEnd,
  onMenuOpenChange,
  onAssignFolder,
  onAssignStatus,
  statusOptions,
  onAssignSeason,
  onRemove,
  onPlay
}: BookmarkCardProps) {
  const { detail: tvDetail, isLoading: seasonLoading } = useContentDetail(
    item.tmdbId,
    item.type,
    isMenuOpen && item.type === "tv",
    false
  );
  const seasonNumbers =
    item.type !== "tv" || !tvDetail?.seasons
      ? []
      : [
          ...(tvDetail.hasSpecials ? [0] : []),
          ...Array.from({ length: tvDetail.seasons }, (_, index) => index + 1)
        ];
  const bookmarkSeason = item.bookmarkStatus?.season;
  const displayedSeason =
    bookmarkSeason === 0
      ? "Specials"
      : bookmarkSeason !== undefined
        ? `Season ${bookmarkSeason}`
        : undefined;
  const containerClass =
    layout === "grid"
      ? `relative duration-150 ${
          selectionMode ? "cursor-pointer" : "cursor-grab active:cursor-grabbing"
        } ${isDragging ? "scale-[0.98] opacity-70" : ""} ${isMenuOpen ? "z-40" : ""} ${
          isSelected ? "rounded-lg ring-2 ring-primary" : ""
        }`
      : `group/listitem relative flex items-center gap-4 rounded-lg border p-3 transition-all duration-150 ${
          selectionMode ? "cursor-pointer" : "cursor-grab active:cursor-grabbing"
        } ${
          isSelected
            ? "border-primary/60 bg-primary/10"
            : "border-border/60 bg-muted/35 hover:border-primary/30 hover:bg-accent/60"
        } ${isDragging ? "scale-[0.99] opacity-70" : ""} ${isMenuOpen ? "z-40" : ""}`;

  return (
    <div
      className={containerClass}
      draggable={canDrag && !selectionMode}
      onDragStart={() => {
        if (!canDrag || selectionMode) return;
        onDragStart();
      }}
      onDragEnd={onDragEnd}
    >
      {selectionMode && (
        <Button
          type="button"
          variant="ghost"
          aria-label={isSelected ? `Deselect ${item.title}` : `Select ${item.title}`}
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            onToggleSelected();
          }}
          className="absolute inset-0 z-30 h-auto w-auto rounded-lg p-0 opacity-0"
        />
      )}

      {layout === "grid" ? (
        <>
          <div className="absolute left-2 top-2 z-50">
            {selectionMode ? (
              <div
                className={`flex h-7 w-7 items-center justify-center rounded-md border-2 shadow-sm transition-colors ${
                  isSelected
                    ? "border-primary bg-primary text-primary-foreground"
                    : "border-border bg-background/80"
                }`}
              >
                {isSelected && <CheckSquare className="h-4 w-4" />}
              </div>
            ) : (
              <ItemActionsMenu
                folderOptions={folderOptions}
                isOpen={isMenuOpen}
                onOpenChange={onMenuOpenChange}
                onAssignFolder={onAssignFolder}
                onAssignStatus={onAssignStatus}
                statusOptions={statusOptions}
                seasonNumbers={seasonNumbers}
                seasonLoading={seasonLoading}
                selectedSeason={bookmarkSeason}
                onAssignSeason={onAssignSeason}
                onRemove={onRemove}
                trigger={
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="h-9 w-9 rounded-md border-border bg-background/80 text-foreground shadow-sm hover:bg-accent hover:text-accent-foreground"
                    aria-label={`Choose folder for ${item.title}`}
                  >
                    <MoreHorizontal className="h-4 w-4" />
                  </Button>
                }
              />
            )}
          </div>
          <MovieCard
            content={item}
            onPlay={(tmdbId, season, episode, provider, dub, type) =>
              onPlay(tmdbId, bookmarkSeason ?? season, episode, provider, dub, type)
            }
            layout="grid"
            suppressHoverEffects={isMenuOpen || selectionMode}
          />
          {(bookmarkStatusLabel(item.bookmarkStatus?.value) || displayedSeason) && (
            <div className="mt-2 flex min-h-5 flex-wrap gap-1.5">
              {bookmarkStatusLabel(item.bookmarkStatus?.value) && (
                <Badge variant="secondary" className="max-w-full truncate rounded-md text-[10px]">
                  {bookmarkStatusLabel(item.bookmarkStatus?.value)}
                </Badge>
              )}
              {displayedSeason && (
                <Badge variant="secondary" className="max-w-full truncate rounded-md text-[10px]">
                  {displayedSeason}
                </Badge>
              )}
            </div>
          )}
        </>
      ) : (
        <div className="flex w-full min-w-0 items-center gap-4">
          {selectionMode && (
            <div
              className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-md border-2 transition-colors ${
                isSelected ? "border-primary bg-primary text-primary-foreground" : "border-border"
              }`}
            >
              {isSelected && <CheckSquare className="h-3.5 w-3.5" />}
            </div>
          )}
          <div className="relative h-20 w-14 shrink-0 overflow-hidden rounded-lg border border-border/60 sm:h-24 sm:w-16">
            <img
              src={item.posterUrl}
              alt={item.title}
              className="h-full w-full object-cover duration-300 group-hover/listitem:scale-105"
            />
            {!selectionMode && (
              <div className="absolute inset-0 flex items-center justify-center bg-black/45">
                <Button
                  size="icon"
                  variant="ghost"
                  className="h-8 w-8 rounded-md bg-white text-black shadow-sm hover:bg-white/90"
                  aria-label={`Play ${item.title}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onPlay(
                      item.tmdbId!,
                      item.type === "tv" ? (bookmarkSeason ?? 1) : undefined,
                      item.type === "tv" ? 1 : undefined,
                      undefined,
                      undefined,
                      item.type
                    );
                  }}
                >
                  <Play className="h-3.5 w-3.5 shrink-0 fill-black text-black" />
                </Button>
              </div>
            )}
          </div>

          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="max-w-60 truncate text-base font-bold text-foreground sm:max-w-100">
                {item.title}
              </h3>
              <span className="rounded border border-border bg-muted px-1.5 py-0.5 text-xs font-medium capitalize text-muted-foreground">
                {item.type}
              </span>
            </div>
            {(bookmarkStatusLabel(item.bookmarkStatus?.value) || displayedSeason) && (
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {bookmarkStatusLabel(item.bookmarkStatus?.value) && (
                  <Badge variant="secondary" className="w-fit rounded-md text-[10px]">
                    {bookmarkStatusLabel(item.bookmarkStatus?.value)}
                  </Badge>
                )}
                {displayedSeason && (
                  <Badge variant="secondary" className="w-fit rounded-md text-[10px]">
                    {displayedSeason}
                  </Badge>
                )}
              </div>
            )}
          </div>

          {!selectionMode && (
            <div className="flex shrink-0 items-center gap-2">
              <ItemActionsMenu
                folderOptions={folderOptions}
                isOpen={isMenuOpen}
                onOpenChange={onMenuOpenChange}
                onAssignFolder={onAssignFolder}
                onAssignStatus={onAssignStatus}
                statusOptions={statusOptions}
                seasonNumbers={seasonNumbers}
                seasonLoading={seasonLoading}
                selectedSeason={bookmarkSeason}
                onAssignSeason={onAssignSeason}
                onRemove={onRemove}
                trigger={
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="h-9 w-9 rounded-md border-border bg-muted/50 text-foreground hover:bg-accent hover:text-accent-foreground"
                    aria-label={`Choose folder for ${item.title}`}
                  >
                    <MoreHorizontal className="h-4 w-4" />
                  </Button>
                }
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function FolderSection({
  name,
  items,
  layout,
  isCollapsed,
  onToggleCollapsed,
  isDropTarget,
  onDragOverSection,
  onDropSection,
  onRename,
  onDeleteRequest,
  canLoadMore,
  isLoadingMore,
  onLoadMore,
  renderItem
}: {
  name: string;
  items: BookmarkGridItem[];
  layout: ViewLayout;
  isCollapsed: boolean;
  onToggleCollapsed: () => void;
  isDropTarget: boolean;
  onDragOverSection: (e: React.DragEvent) => void;
  onDropSection: (e: React.DragEvent) => void;
  onRename: () => void;
  onDeleteRequest: () => void;
  canLoadMore: boolean;
  isLoadingMore: boolean;
  onLoadMore: () => void;
  renderItem: (item: BookmarkGridItem) => ReactNode;
}) {
  return (
    <section
      className={`media-surface space-y-5 rounded-xl border-border/60 bg-card/55 p-4 transition-colors sm:p-5 ${
        isDropTarget ? "border-primary/60 bg-primary/8 shadow-sm " : ""
      }`}
      onDragOver={onDragOverSection}
      onDrop={onDropSection}
    >
      <div className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            className="shrink-0 bg-transparent text-muted-foreground hover:bg-muted/50 hover:text-foreground"
            onClick={onToggleCollapsed}
            aria-expanded={!isCollapsed}
            aria-label={`${isCollapsed ? "Expand" : "Collapse"} ${name} folder`}
          >
            {isCollapsed ? (
              <ChevronRight className="h-4 w-4" />
            ) : (
              <ChevronDown className="h-4 w-4" />
            )}
          </Button>
          <Folder className="h-5 w-5 shrink-0 text-primary" />
          <h2 className="truncate text-lg font-semibold text-foreground sm:text-xl">{name}</h2>
          <Badge
            variant="secondary"
            className="h-7 shrink-0 rounded-md border-border/60 bg-muted/70 px-2.5 text-xs font-semibold text-muted-foreground"
          >
            {items.length}
          </Badge>
        </div>
        {name !== "Unsorted" && (
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="ghost"
              size="icon"
              onClick={onRename}
              className="rounded-xl border-border/70 bg-background/45 text-muted-foreground hover:bg-accent hover:text-foreground"
              aria-label={`Rename ${name} folder`}
            >
              <Pencil className="h-4 w-4" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              onClick={onDeleteRequest}
              className="rounded-xl border-border/70 bg-background/45 text-muted-foreground transition-colors hover:border-red-400/40 hover:bg-red-500/10 hover:text-red-300"
              aria-label={`Delete ${name} folder`}
            >
              <Trash2 className="h-4 w-4" />
            </Button>
          </div>
        )}
      </div>

      {!isCollapsed && (
        <>
          <div
            className={
              layout === "grid"
                ? "grid grid-cols-2 gap-x-3 gap-y-6 sm:grid-cols-3 sm:gap-4 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6"
                : "space-y-3"
            }
          >
            {items.map((item) => (
              <div key={item._id}>{renderItem(item)}</div>
            ))}
          </div>

          {canLoadMore && (
            <div className="flex justify-center pt-2">
              <Button
                type="button"
                variant="secondary"
                className="rounded-md"
                onClick={onLoadMore}
                disabled={isLoadingMore}
              >
                {isLoadingMore ? "Loading…" : "Load more items"}
              </Button>
            </div>
          )}
        </>
      )}
    </section>
  );
}

export function BookmarkPage() {
  const { settings, updateSetting } = useAppSettings();
  const navigate = useNavigate();
  const { user } = useUser();
  const initialFilters = getStoredFilters(settings.customBookmarkStatuses);
  const [folderFilter, setFolderFilter] = useState(initialFilters.folder);
  const [searchQuery, setSearchQuery] = useState(initialFilters.search);
  const debouncedSearchQuery = useDebouncedValue(searchQuery, 180);
  const [listTypeFilter, setListTypeFilter] = useState<TypeFilter>(initialFilters.type);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>(initialFilters.status);

  useSeoMeta({
    title: "Bookmarks",
    description: "Your personal bookmark on FishyStream. Save movies and TV shows to watch later.",
    path: "/bookmark",
    noIndex: true
  });

  const {
    items: bookmarkData,
    canLoadMore,
    isLoadingMore,
    loadMore
  } = useBookmarkPagination(
    folderFilter === "all" ? undefined : folderFilter === "unsorted" ? null : folderFilter,
    debouncedSearchQuery,
    statusFilter
  );
  const bookmarkSummary = useBookmarkSummary();
  const [bookmark, setBookmark] = useState<typeof bookmarkData>(undefined);
  const pendingFolderMoves = useRef<Map<ContentId, string | undefined>>(new Map());
  const updateFolder = useUpdateBookmarkFolder();
  const setFolderForEntries = useSetBookmarkFolderForEntries();
  const removeEntries = useRemoveBookmarkEntries();
  const deleteFolder = useDeleteBookmarkFolder();
  const renameFolder = useRenameBookmarkFolder();
  const newFolderNameRef = useRef<HTMLInputElement>(null);
  const [pendingFolderLoad, setPendingFolderLoad] = useState<string | null>(null);
  const [customFolders, setCustomFolders] = useState<string[]>(() =>
    getCustomFolders(user?.id ?? "guest")
  );
  const [draggedContentId, setDraggedContentId] = useState<ContentId | null>(null);
  const [pendingDeleteFolder, setPendingDeleteFolder] = useState<string | null>(null);
  const [isAutoSortDialogOpen, setIsAutoSortDialogOpen] = useState(false);
  const [folderMenuForContentId, setFolderMenuForContentId] = useState<ContentId | null>(null);
  const sortBy: SortOption = settings.bookmarkSort;
  const viewLayout: ViewLayout = settings.bookmarkView;
  const statusOptions = useMemo(
    () => [
      ...BOOKMARK_STATUSES,
      ...settings.customBookmarkStatuses.map((value) => ({ value, label: value }))
    ],
    [settings.customBookmarkStatuses]
  );
  const updateBookmarkStatus = useUpdateBookmarkStatus();
  const [canDragCards, setCanDragCards] = useState(false);

  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<ContentId>>(() => new Set());
  const [dismissedBookmarkIds, setDismissedBookmarkIds] = useState<Set<ContentId>>(() => new Set());
  const [undoBookmarkId, setUndoBookmarkId] = useState<ContentId | null>(null);
  const pendingBookmarkRemovals = useRef(
    new Map<ContentId, { item: BookmarkGridItem; timer: number }>()
  );
  const [isBulkMoving, setIsBulkMoving] = useState(false);
  const [pendingBulkRemove, setPendingBulkRemove] = useState(false);
  const [isBulkRemoving, setIsBulkRemoving] = useState(false);

  const [renameFolderTarget, setRenameFolderTarget] = useState<string | null>(null);

  const [collapsedFolders, setCollapsedFolders] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    setCollapsedFolders(new Set());
  }, [user?.id]);
  useEffect(() => {
    if (typeof window === "undefined") return;
    setSessionStorageItem(
      FILTER_PREF_KEY,
      JSON.stringify({
        folder: folderFilter,
        search: searchQuery,
        type: listTypeFilter,
        status: statusFilter
      })
    );
  }, [folderFilter, listTypeFilter, searchQuery, statusFilter, user?.id]);

  useEffect(() => {
    if (!bookmarkData) return;
    setBookmark(
      bookmarkData.map((item) => {
        const pendingFolder = pendingFolderMoves.current.get(item._id);
        if (pendingFolder === undefined && !pendingFolderMoves.current.has(item._id)) return item;
        const serverFolder = item.bookmarkFolder?.trim() || undefined;
        if (serverFolder === pendingFolder) {
          pendingFolderMoves.current.delete(item._id);
          return item;
        }
        return { ...item, bookmarkFolder: pendingFolder };
      })
    );
  }, [bookmarkData]);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mediaQuery = window.matchMedia("(min-width: 768px) and (pointer: fine)");
    const update = () => setCanDragCards(mediaQuery.matches);
    update();
    mediaQuery.addEventListener("change", update);
    return () => mediaQuery.removeEventListener("change", update);
  }, []);

  useEffect(() => {
    if (!bookmark) return;
    setSelectedIds((current) => {
      if (current.size === 0) return current;
      const validIds = new Set(bookmark.map((item) => item._id));
      const next = new Set([...current].filter((id) => validIds.has(id)));
      return next.size === current.size ? current : next;
    });
  }, [bookmark]);

  useEffect(
    () => () => {
      for (const pending of pendingBookmarkRemovals.current.values()) {
        window.clearTimeout(pending.timer);
      }
    },
    []
  );

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && selectionMode) exitSelectionMode();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selectionMode]);

  const folderNames = useMemo(() => {
    return Array.from(
      new Set([...customFolders, ...(bookmarkSummary?.folders.map((folder) => folder.name) ?? [])])
    ).sort((a, b) => a.localeCompare(b));
  }, [customFolders, bookmarkSummary]);

  const folderOptions = useMemo(() => {
    const options = new Set(folderNames);
    const draftFolder = folderFilter.trim();
    if (draftFolder && draftFolder !== "all" && draftFolder !== "unsorted") {
      options.add(draftFolder);
    }
    return Array.from(options).sort((a, b) => a.localeCompare(b));
  }, [folderFilter, folderNames]);

  const filteredBookmark = useMemo(() => {
    if (!bookmark) return [];
    const normalizedQuery = debouncedSearchQuery
      .trim()
      .toLocaleLowerCase()
      .replace(/[^\p{L}\p{N}]/gu, "");
    return bookmark.filter((item) => {
      if (dismissedBookmarkIds.has(item._id)) return false;
      const matchesType = listTypeFilter === "all" || item.type === listTypeFilter;
      const matchesStatus =
        statusFilter === "all" ||
        (statusFilter === "unset"
          ? !item.bookmarkStatus?.value
          : item.bookmarkStatus?.value === statusFilter);
      const itemFolder = item.bookmarkFolder?.trim() || "";
      const matchesFolder =
        folderFilter === "all" ||
        (folderFilter === "unsorted" ? !itemFolder : itemFolder === folderFilter);
      const matchesSearch =
        user || !normalizedQuery
          ? true
          : item.title
              .toLocaleLowerCase()
              .replace(/[^\p{L}\p{N}]/gu, "")
              .includes(normalizedQuery);
      return matchesType && matchesStatus && matchesFolder && matchesSearch;
    });
  }, [
    debouncedSearchQuery,
    dismissedBookmarkIds,
    folderFilter,
    listTypeFilter,
    statusFilter,
    user,
    bookmark
  ]);

  const handleAssignStatus = async (contentId: ContentId, status?: BookmarkStatus) => {
    const previous = bookmark?.find((item) => item._id === contentId)?.bookmarkStatus;
    const current = previous;
    const next: BookmarkStatusState | undefined = status
      ? { ...current, value: status }
      : current?.season === undefined
        ? undefined
        : { season: current.season };
    setBookmark((items) =>
      items?.map((item) => (item._id === contentId ? { ...item, bookmarkStatus: next } : item))
    );
    try {
      await updateBookmarkStatus(contentId, next);
    } catch {
      setBookmark((items) =>
        items?.map((item) =>
          item._id === contentId ? { ...item, bookmarkStatus: previous } : item
        )
      );
      toast.error("Failed to update bookmark status");
    }
  };

  const handleAssignSeason = async (contentId: ContentId, season?: number) => {
    const previous = bookmark?.find((item) => item._id === contentId)?.bookmarkStatus;
    const next: BookmarkStatusState | undefined =
      season === undefined
        ? previous?.value
          ? { value: previous.value }
          : undefined
        : { ...previous, season };
    setBookmark((items) =>
      items?.map((item) => (item._id === contentId ? { ...item, bookmarkStatus: next } : item))
    );
    try {
      await updateBookmarkStatus(contentId, next);
    } catch {
      setBookmark((items) =>
        items?.map((item) =>
          item._id === contentId ? { ...item, bookmarkStatus: previous } : item
        )
      );
      toast.error("Failed to update target season");
    }
  };

  const sortedFilteredBookmark = useMemo(() => {
    const filtered = filteredBookmark;
    const originalIndices = new Map(bookmark?.map((item, idx) => [item._id, idx]) ?? []);
    if (sortBy === "oldest") {
      return [...filtered].sort(
        (a, b) => (originalIndices.get(b._id) ?? 0) - (originalIndices.get(a._id) ?? 0)
      );
    }
    if (sortBy === "recently") {
      return [...filtered].sort(
        (a, b) => (originalIndices.get(a._id) ?? 0) - (originalIndices.get(b._id) ?? 0)
      );
    }
    if (sortBy === "title-az") {
      return [...filtered].sort((a, b) => a.title.localeCompare(b.title));
    }
    return [...filtered].sort((a, b) => b.title.localeCompare(a.title));
  }, [filteredBookmark, bookmark, sortBy]);

  const groupedBookmark = useMemo(() => {
    const groups = new Map<string, BookmarkGridItem[]>();
    for (const item of sortedFilteredBookmark) {
      const key = item.bookmarkFolder?.trim() || "Unsorted";
      const current = groups.get(key);
      if (current) current.push(item);
      else groups.set(key, [item]);
    }
    return Array.from(groups.entries())
      .filter(([, items]) => items.length > 0)
      .sort(([a], [b]) => {
        if (a === "Unsorted") return 1;
        if (b === "Unsorted") return -1;
        return a.localeCompare(b);
      });
  }, [sortedFilteredBookmark]);

  const allVisibleSelected =
    sortedFilteredBookmark.length > 0 &&
    sortedFilteredBookmark.every((item) => selectedIds.has(item._id));

  const persistCustomFolders = (folders: string[]) => {
    setCustomFolders(folders);
    setLSCustomFolders(user?.id ?? "guest", folders);
  };

  useEffect(() => {
    const refreshFolders = () => setCustomFolders(getCustomFolders(user?.id ?? "guest"));
    refreshFolders();
    window.addEventListener("fishystream:bookmark-folders-changed", refreshFolders);
    return () => window.removeEventListener("fishystream:bookmark-folders-changed", refreshFolders);
  }, [user?.id]);

  useEffect(() => {
    if (!pendingFolderLoad || pendingFolderLoad !== folderFilter || !canLoadMore || isLoadingMore) {
      return;
    }
    setPendingFolderLoad(null);
    loadMore();
  }, [canLoadMore, folderFilter, isLoadingMore, loadMore, pendingFolderLoad]);

  const handlePlay = createPlayHandler(navigate, "movie");

  const handleLoadMoreForFolder = (groupName: string) => {
    const targetFolder = groupName === "Unsorted" ? "unsorted" : groupName;
    if (folderFilter !== targetFolder) {
      setPendingFolderLoad(targetFolder);
      setFolderFilter(targetFolder);
      return;
    }
    loadMore();
  };

  const handleCreateFolder = () => {
    const normalized = newFolderNameRef.current?.value.trim() ?? "";
    if (!normalized) return;
    if (folderNames.some((folder) => folder.toLowerCase() === normalized.toLowerCase())) {
      setFolderFilter(
        folderNames.find((folder) => folder.toLowerCase() === normalized.toLowerCase()) ??
          normalized
      );
      if (newFolderNameRef.current) newFolderNameRef.current.value = "";
      toast.info("Folder already exists");
      return;
    }
    persistCustomFolders([...customFolders, normalized].sort((a, b) => a.localeCompare(b)));
    setFolderFilter(normalized);
    if (newFolderNameRef.current) newFolderNameRef.current.value = "";
    toast.success(`Created folder "${normalized}"`);
  };

  const handleAssignFolder = async (
    contentId: ContentId,
    folderValue: string,
    options?: { silent?: boolean }
  ) => {
    if (!user) return false;
    const nextFolder = folderValue === "unsorted" ? undefined : folderValue;
    const previousFolder = bookmark?.find((item) => item._id === contentId)?.bookmarkFolder;
    pendingFolderMoves.current.set(contentId, nextFolder);
    setBookmark((current) =>
      current?.map((item) =>
        item._id === contentId ? { ...item, bookmarkFolder: nextFolder } : item
      )
    );
    try {
      await updateFolder({ contentId, folder: nextFolder });
      if (!options?.silent) {
        toast.success(folderValue === "unsorted" ? "Removed from folder" : "Folder updated");
      }
      return true;
    } catch {
      pendingFolderMoves.current.delete(contentId);
      setBookmark((current) =>
        current?.map((item) =>
          item._id === contentId ? { ...item, bookmarkFolder: previousFolder } : item
        )
      );
      if (!options?.silent) toast.error("Couldn't update folder");
      return false;
    }
  };

  const handleDeleteFolder = async (folderNameToDelete: string) => {
    try {
      await deleteFolder(folderNameToDelete);
    } catch {
      toast.error("Couldn't delete folder");
      return;
    }
    persistCustomFolders(customFolders.filter((folder) => folder !== folderNameToDelete));
    if (folderFilter === folderNameToDelete) setFolderFilter("all");
    toast.success(`Deleted folder "${folderNameToDelete}"`);
  };

  const handleAutoSortFolders = async () => {
    if (!bookmark) return;
    const neededFolders = ["Movies", "TV Shows"];
    persistCustomFolders(
      Array.from(new Set([...customFolders, ...neededFolders])).sort((a, b) => a.localeCompare(b))
    );
    try {
      await Promise.all([
        setFolderForEntries(
          bookmark.filter((item) => item.type === "movie").map((item) => item._id),
          "Movies"
        ),
        setFolderForEntries(
          bookmark.filter((item) => item.type === "tv").map((item) => item._id),
          "TV Shows"
        )
      ]);
    } catch {
      toast.error("Couldn't auto sort everything");
      return;
    }
    toast.success("Sorted your list into Movies and TV Shows");
  };

  const handleDropToFolder = async (folderValue: string) => {
    if (!draggedContentId) return;
    await handleAssignFolder(draggedContentId, folderValue);
    setDraggedContentId(null);
  };

  const handleRemoveItem = (item: BookmarkGridItem) => {
    const existing = pendingBookmarkRemovals.current.get(item._id);
    if (existing) window.clearTimeout(existing.timer);
    setDismissedBookmarkIds((current) => new Set(current).add(item._id));
    const timer = window.setTimeout(() => {
      pendingBookmarkRemovals.current.delete(item._id);
      setUndoBookmarkId((current) => (current === item._id ? null : current));
      void removeEntries([item._id]).then(
        () => toast.success(`Removed "${item.title}" from your list`),
        () => {
          setDismissedBookmarkIds((current) => {
            const next = new Set(current);
            next.delete(item._id);
            return next;
          });
          toast.error("Couldn't remove that title");
        }
      );
    }, 5000);
    pendingBookmarkRemovals.current.set(item._id, { item, timer });
    setUndoBookmarkId(item._id);
  };

  const handleUndoBookmarkRemoval = () => {
    if (!undoBookmarkId) return;
    const pending = pendingBookmarkRemovals.current.get(undoBookmarkId);
    if (!pending) return;
    window.clearTimeout(pending.timer);
    pendingBookmarkRemovals.current.delete(undoBookmarkId);
    setDismissedBookmarkIds((current) => {
      const next = new Set(current);
      next.delete(undoBookmarkId);
      return next;
    });
    setUndoBookmarkId(null);
    toast.success("Restored to Bookmarks");
  };

  function exitSelectionMode() {
    setSelectionMode(false);
    setSelectedIds(new Set());
  }

  function toggleItemSelected(id: ContentId) {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function handleSelectAllToggle() {
    setSelectedIds(
      allVisibleSelected ? new Set() : new Set(sortedFilteredBookmark.map((item) => item._id))
    );
  }

  async function handleBulkMove(folderValue: string) {
    if (selectedIds.size === 0) return;
    setIsBulkMoving(true);
    const ids = [...selectedIds];
    let failed = false;
    try {
      await setFolderForEntries(ids, folderValue === "unsorted" ? undefined : folderValue);
    } catch {
      failed = true;
    }
    setIsBulkMoving(false);
    if (failed) {
      toast.error("Couldn't move everything");
      return;
    }
    toast.success(
      folderValue === "unsorted"
        ? `Moved ${pluralize(ids.length, "title")} to Unsorted`
        : `Moved ${pluralize(ids.length, "title")} to "${folderValue}"`
    );
    exitSelectionMode();
  }

  async function handleBulkRemove() {
    if (selectedIds.size === 0 || !bookmark) return;
    setIsBulkRemoving(true);
    const targets = bookmark.filter((item) => selectedIds.has(item._id));
    try {
      await removeEntries(targets.map((item) => item._id));
      toast.success(`Removed ${pluralize(targets.length, "title")} from your list`);
      exitSelectionMode();
    } catch {
      toast.error("Couldn't remove everything");
    } finally {
      setIsBulkRemoving(false);
      setPendingBulkRemove(false);
    }
  }

  function openRenameFolder(name: string) {
    setRenameFolderTarget(name);
  }

  async function handleRenameFolder(folderName: string, nextName: string) {
    try {
      await renameFolder(folderName, nextName);
    } catch {
      toast.error("Couldn't rename that folder");
      return false;
    }
    persistCustomFolders(
      Array.from(new Set(customFolders.filter((f) => f !== folderName).concat(nextName))).sort(
        (a, b) => a.localeCompare(b)
      )
    );
    if (folderFilter === folderName) setFolderFilter(nextName);
    toast.success(`Renamed to "${nextName}"`);
    return true;
  }

  function toggleFolderCollapsed(name: string) {
    setCollapsedFolders((current) => {
      const next = new Set(current);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  }

  if (bookmark === undefined) {
    return (
      <div data-fishy-page="bookmarks" className="app-canvas min-h-screen">
        <Header />
        <div className="page-shell-wide page-stack">
          <GridSkeleton variant="library" />
        </div>
      </div>
    );
  }

  const totalItemCount = user ? (bookmarkSummary?.total ?? bookmark.length) : bookmark.length;
  const unsortedItemCount = user
    ? (bookmarkSummary?.unsorted ?? 0)
    : bookmark.filter((item) => !item.bookmarkFolder?.trim()).length;
  const folderItemCount = (folder: string) =>
    user
      ? (bookmarkSummary?.folders.find((entry) => entry.name === folder)?.count ?? 0)
      : bookmark.filter((item) => item.bookmarkFolder?.trim() === folder).length;
  const hasAnyItems = bookmark.length > 0 || Boolean(searchQuery.trim());
  const isFolderOnlyEmpty =
    filteredBookmark.length === 0 &&
    folderFilter !== "all" &&
    !searchQuery &&
    listTypeFilter === "all";

  return (
    <div data-fishy-page="bookmarks" className="app-canvas library-page min-h-screen">
      <Header />

      <main id="main-content" className="page-shell-wide page-stack pb-28">
        <PageHeader
          title="Bookmarks"
          actions={
            <div className="flex gap-2">
              <Button
                variant="secondary"
                className="rounded-xl"
                onClick={() => navigate("/releases")}
              >
                <CalendarDays className="mr-2 h-4 w-4" /> Releases
              </Button>
              <Button
                variant="secondary"
                className="rounded-xl"
                onClick={() => navigate("/movies")}
              >
                <Film className="mr-2 h-4 w-4" /> Browse
              </Button>
            </div>
          }
        />

        {!hasAnyItems && folderFilter === "all" ? (
          <EmptyState
            title="No saved titles"
            action={
              <Button className="rounded-xl" onClick={() => navigate("/movies")}>
                Browse movies
              </Button>
            }
          />
        ) : (
          <div className="space-y-8">
            <section className="media-surface space-y-4 rounded-xl border-border/65 bg-card/55 p-4 sm:p-5">
              <div className="flex flex-col gap-4 xl:flex-row xl:items-center xl:justify-between">
                <div className="flex min-w-0 items-center gap-3">
                  <BookMarked className="h-4 w-4 shrink-0 text-primary" />
                  <div className="flex min-w-0 items-center gap-2 overflow-x-auto pb-1">
                    <Button
                      variant={folderFilter === "all" ? "default" : "secondary"}
                      size="sm"
                      onClick={() => setFolderFilter("all")}
                      className="rounded-xl"
                    >
                      All <span className="ml-1 opacity-60">{totalItemCount}</span>
                    </Button>
                    <Button
                      variant={folderFilter === "unsorted" ? "default" : "secondary"}
                      size="sm"
                      onClick={() => setFolderFilter("unsorted")}
                      className="rounded-xl"
                    >
                      Unsorted
                      <span className="ml-1 opacity-60">{unsortedItemCount}</span>
                    </Button>
                    {folderNames.map((folder) => (
                      <div
                        key={folder}
                        className={`flex items-center overflow-hidden rounded-xl border text-sm transition-colors ${
                          folderFilter === folder
                            ? "border-primary bg-primary text-primary-foreground"
                            : "border-border/60 bg-background/45 text-muted-foreground hover:bg-accent"
                        }`}
                      >
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => setFolderFilter(folder)}
                          className="rounded-none px-3 py-1.5 text-inherit hover:bg-transparent hover:text-inherit"
                        >
                          {folder}
                          <span className="ml-1 opacity-60">{folderItemCount(folder)}</span>
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={(e) => {
                            e.stopPropagation();
                            openRenameFolder(folder);
                          }}
                          className={`rounded-none px-2 py-1.5 ${
                            folderFilter === folder ? "hover:bg-accent/60" : "hover:bg-muted/60"
                          }`}
                          aria-label={`Rename ${folder} folder`}
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={(e) => {
                            e.stopPropagation();
                            setPendingDeleteFolder(folder);
                          }}
                          className={`rounded-none px-2 py-1.5 ${
                            folderFilter === folder ? "hover:bg-accent/60" : "hover:bg-white/8"
                          }`}
                          aria-label={`Delete ${folder} folder`}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                  <Button
                    variant="secondary"
                    className="rounded-xl"
                    onClick={() => setIsAutoSortDialogOpen(true)}
                    aria-label="Organize into folders"
                  >
                    <Folder className="mr-2 h-4 w-4" />
                    Organize
                  </Button>
                  <div className="relative flex-1">
                    <FolderPlus className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                    <Input
                      ref={newFolderNameRef}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          handleCreateFolder();
                        }
                      }}
                      placeholder="New folder"
                      className="min-w-0 rounded-xl border-border/70 bg-background/60 pl-10 text-foreground placeholder:text-muted-foreground sm:w-56"
                    />
                  </div>
                  <Button className="shrink-0 rounded-xl" onClick={handleCreateFolder}>
                    Create
                  </Button>
                </div>
              </div>
            </section>

            <div className="sticky top-16 z-30 flex flex-col gap-3 rounded-xl border border-border/65 bg-background/90 p-3 shadow-sm lg:flex-row lg:items-center lg:justify-between">
              <div className="flex min-w-0 flex-1 flex-col gap-3 sm:flex-row sm:items-center">
                <div className="relative min-w-0 flex-1 sm:max-w-sm">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    value={searchQuery}
                    onChange={(event) => setSearchQuery(event.target.value)}
                    placeholder="Search your list"
                    aria-label="Search your list"
                    className="h-10 rounded-xl border-border/70 bg-card/70 pl-9 pr-9 text-foreground placeholder:text-muted-foreground"
                  />
                  {searchQuery && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      onClick={() => setSearchQuery("")}
                      className="absolute right-1 top-1/2 h-8 w-8 -translate-y-1/2 rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground"
                      aria-label="Clear search"
                    >
                      <X className="h-4 w-4" />
                    </Button>
                  )}
                </div>
                <Tabs
                  value={listTypeFilter}
                  onValueChange={(value) => setListTypeFilter(value as TypeFilter)}
                >
                  <TabsList className="h-10 rounded-xl border border-border/65 bg-muted/45 p-1">
                    <TabsTrigger
                      value="all"
                      className="rounded-lg px-3 text-xs data-selected:bg-primary data-selected:text-primary-foreground"
                    >
                      All
                    </TabsTrigger>
                    <TabsTrigger
                      value="movie"
                      className="rounded-lg px-3 text-xs data-selected:bg-primary data-selected:text-primary-foreground"
                    >
                      Movies
                    </TabsTrigger>
                    <TabsTrigger
                      value="tv"
                      className="rounded-lg px-3 text-xs data-selected:bg-primary data-selected:text-primary-foreground"
                    >
                      TV
                    </TabsTrigger>
                  </TabsList>
                </Tabs>
              </div>
              <div className="flex items-center gap-2 overflow-x-auto">
                <span className="shrink-0 text-xs text-muted-foreground">Status</span>
                <Tabs
                  value={statusFilter}
                  onValueChange={(value) => setStatusFilter(value as StatusFilter)}
                >
                  <TabsList className="h-10 rounded-xl border border-border/65 bg-muted/45 p-1">
                    {[
                      { value: "all", label: "All" },
                      ...statusOptions,
                      { value: "unset", label: "No status" }
                    ].map(({ value, label }) => (
                      <TabsTrigger
                        key={value}
                        value={value}
                        className="whitespace-nowrap rounded-lg px-3 text-xs data-selected:bg-primary data-selected:text-primary-foreground"
                      >
                        {label}
                      </TabsTrigger>
                    ))}
                  </TabsList>
                </Tabs>
              </div>
              <div className="flex items-center justify-between gap-3">
                <div className="rounded-full bg-muted px-2.5 py-1 text-xs font-semibold text-muted-foreground">
                  {filteredBookmark.length} titles
                </div>

                {user && (
                  <Button
                    type="button"
                    variant={selectionMode ? "default" : "secondary"}
                    size="sm"
                    className="rounded-xl"
                    onClick={() => (selectionMode ? exitSelectionMode() : setSelectionMode(true))}
                  >
                    {selectionMode ? (
                      <CheckSquare className="mr-1.5 h-4 w-4" />
                    ) : (
                      <Square className="mr-1.5 h-4 w-4" />
                    )}
                    {selectionMode ? "Done" : "Select"}
                  </Button>
                )}

                <DropdownMenu>
                  <DropdownMenuTrigger
                    render={
                      <Button
                        variant="secondary"
                        size="icon"
                        className="rounded-xl border-border/65 bg-card/70 hover:bg-accent"
                        aria-label="Sort"
                        title={SORT_OPTIONS.find((o) => o.id === sortBy)?.label}
                      >
                        <ArrowDownUp className="h-4 w-4" />
                      </Button>
                    }
                  />
                  <DropdownMenuContent className="mt-2 w-44 rounded-lg border-border/70 bg-popover p-1 shadow-sm">
                    {SORT_OPTIONS.map((option) => (
                      <DropdownMenuItem
                        key={option.id}
                        className={`rounded-md px-3 py-2 text-xs font-medium focus:bg-accent focus:text-accent-foreground ${
                          sortBy === option.id
                            ? "bg-accent text-accent-foreground"
                            : "text-muted-foreground"
                        }`}
                        onClick={() => updateSetting("bookmarkSort", option.id)}
                      >
                        {option.label}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>

                <div className="flex items-center rounded-xl border border-border/65 bg-muted/45 p-1">
                  <Button
                    variant="ghost"
                    size="icon"
                    className={`h-8 w-8 rounded-lg ${
                      viewLayout === "grid"
                        ? "bg-primary text-primary-foreground hover:bg-primary"
                        : "text-muted-foreground hover:text-foreground"
                    }`}
                    onClick={() => updateSetting("bookmarkView", "grid")}
                    aria-label="Grid view"
                  >
                    <LayoutGrid className="h-4 w-4" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    className={`h-8 w-8 rounded-lg ${
                      viewLayout === "list"
                        ? "bg-primary text-primary-foreground hover:bg-primary"
                        : "text-muted-foreground hover:text-foreground"
                    }`}
                    onClick={() => updateSetting("bookmarkView", "list")}
                    aria-label="List view"
                  >
                    <List className="h-4 w-4" />
                  </Button>
                </div>
              </div>
            </div>

            {isFolderOnlyEmpty ? (
              <EmptyState
                title={`No titles in ${folderFilter === "unsorted" ? "Unsorted" : folderFilter}`}
                action={
                  <Button
                    variant="secondary"
                    className="rounded-md"
                    onClick={() => setFolderFilter("all")}
                  >
                    Show all titles
                  </Button>
                }
              />
            ) : filteredBookmark.length === 0 ? (
              <EmptyState
                title={
                  searchQuery ? `No titles match "${searchQuery}"` : "No titles match these filters"
                }
                action={
                  <Button
                    variant="secondary"
                    className="rounded-md"
                    onClick={() => {
                      setSearchQuery("");
                      setListTypeFilter("all");
                      setStatusFilter("all");
                      setFolderFilter("all");
                    }}
                  >
                    Clear filters
                  </Button>
                }
              />
            ) : (
              groupedBookmark.map(([groupName, items]) => (
                <FolderSection
                  key={groupName}
                  name={groupName}
                  items={items}
                  layout={viewLayout}
                  isCollapsed={collapsedFolders.has(groupName)}
                  onToggleCollapsed={() => toggleFolderCollapsed(groupName)}
                  isDropTarget={!!draggedContentId}
                  onDragOverSection={(e) => e.preventDefault()}
                  onDropSection={async (e) => {
                    e.preventDefault();
                    await handleDropToFolder(groupName === "Unsorted" ? "unsorted" : groupName);
                  }}
                  onRename={() => openRenameFolder(groupName)}
                  onDeleteRequest={() => setPendingDeleteFolder(groupName)}
                  canLoadMore={canLoadMore}
                  isLoadingMore={isLoadingMore}
                  onLoadMore={() => handleLoadMoreForFolder(groupName)}
                  renderItem={(item) => (
                    <BookmarkCard
                      item={item}
                      layout={viewLayout}
                      selectionMode={selectionMode}
                      isSelected={selectedIds.has(item._id)}
                      isDragging={draggedContentId === item._id}
                      isMenuOpen={folderMenuForContentId === item._id}
                      canDrag={canDragCards}
                      folderOptions={folderOptions}
                      onToggleSelected={() => toggleItemSelected(item._id)}
                      onDragStart={() => setDraggedContentId(item._id)}
                      onDragEnd={() => setDraggedContentId(null)}
                      onMenuOpenChange={(open) => setFolderMenuForContentId(open ? item._id : null)}
                      onAssignFolder={async (folder) => {
                        await handleAssignFolder(item._id, folder);
                        setFolderMenuForContentId(null);
                      }}
                      onAssignStatus={async (status) => {
                        await handleAssignStatus(item._id, status);
                        setFolderMenuForContentId(null);
                      }}
                      statusOptions={
                        item.bookmarkStatus?.value &&
                        !statusOptions.some((option) => option.value === item.bookmarkStatus?.value)
                          ? [
                              ...statusOptions,
                              { value: item.bookmarkStatus.value, label: item.bookmarkStatus.value }
                            ]
                          : statusOptions
                      }
                      onAssignSeason={async (season) => {
                        await handleAssignSeason(item._id, season);
                        setFolderMenuForContentId(null);
                      }}
                      onRemove={async () => {
                        setFolderMenuForContentId(null);
                        await handleRemoveItem(item);
                      }}
                      onPlay={handlePlay}
                    />
                  )}
                />
              ))
            )}
          </div>
        )}

        {bookmark.length > 0 && <RecommendationsSection layout="section" onPlay={handlePlay} />}

        {undoBookmarkId && pendingBookmarkRemovals.current.get(undoBookmarkId) && (
          <div className="fixed inset-x-4 bottom-6 z-50 flex items-center justify-between gap-4 rounded-xl border border-border/70 bg-popover px-4 py-3 text-sm text-popover-foreground shadow-md sm:left-auto sm:right-6 sm:w-80">
            <span>Removed from Bookmarks</span>
            <Button type="button" variant="secondary" size="sm" onClick={handleUndoBookmarkRemoval}>
              Undo
            </Button>
          </div>
        )}
      </main>

      {/* Floating bulk-action bar */}
      {selectionMode && selectedIds.size > 0 && (
        <div className="fixed inset-x-0 bottom-6 z-50 flex justify-center px-4">
          <div className="flex w-full max-w-xl items-center gap-2 rounded-xl border border-border bg-popover p-2 shadow-md">
            <div className="flex items-center gap-2 pl-2 pr-1 text-sm font-medium text-popover-foreground">
              {pluralize(selectedIds.size, "selected")}
            </div>
            <Button
              variant="ghost"
              size="sm"
              className="rounded-md text-muted-foreground hover:text-foreground"
              onClick={handleSelectAllToggle}
            >
              {allVisibleSelected ? "Clear" : "Select all"}
            </Button>

            <div className="ml-auto flex items-center gap-2">
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <Button
                      variant="secondary"
                      size="sm"
                      className="rounded-md"
                      disabled={isBulkMoving}
                    >
                      <Folder className="mr-2 h-4 w-4" />
                      Move to
                    </Button>
                  }
                />
                <DropdownMenuContent className="mb-2 w-48 rounded-lg border-border bg-popover p-1 shadow-md">
                  <FolderPickerItems folderOptions={folderOptions} onSelect={handleBulkMove} />
                </DropdownMenuContent>
              </DropdownMenu>

              <Button
                variant="destructive"
                size="sm"
                className="rounded-md"
                onClick={() => setPendingBulkRemove(true)}
              >
                <Trash2 className="mr-2 h-4 w-4" />
                Remove
              </Button>

              <Button
                variant="ghost"
                size="icon"
                className="h-8 w-8 rounded-md text-muted-foreground hover:text-foreground"
                onClick={exitSelectionMode}
                aria-label="Cancel selection"
              >
                <X className="h-4 w-4" />
              </Button>
            </div>
          </div>
        </div>
      )}

      <Dialog open={isAutoSortDialogOpen} onOpenChange={setIsAutoSortDialogOpen}>
        <DialogContent
          data-content-modal="true"
          className="border-border/70 bg-card text-card-foreground"
        >
          <DialogHeader>
            <DialogTitle>Organize your list?</DialogTitle>
            <DialogDescription className="text-muted-foreground">
              Movies go to "Movies" and TV shows go to "TV Shows". Items already sorted elsewhere
              will move.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setIsAutoSortDialogOpen(false)}>
              Cancel
            </Button>
            <Button
              onClick={async () => {
                setIsAutoSortDialogOpen(false);
                await handleAutoSortFolders();
              }}
            >
              Organize
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={!!pendingDeleteFolder}
        onOpenChange={(open) => !open && setPendingDeleteFolder(null)}
      >
        <DialogContent
          data-content-modal="true"
          className="border-border/70 bg-card text-card-foreground"
        >
          <DialogHeader>
            <DialogTitle>Delete folder?</DialogTitle>
            <DialogDescription className="text-muted-foreground">
              {pendingDeleteFolder
                ? `"${pendingDeleteFolder}" will be removed. Its titles move back to Unsorted.`
                : "Are you sure?"}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setPendingDeleteFolder(null)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={async () => {
                if (!pendingDeleteFolder) return;
                const folderToDelete = pendingDeleteFolder;
                setPendingDeleteFolder(null);
                await handleDeleteFolder(folderToDelete);
              }}
            >
              Delete
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={pendingBulkRemove}
        onOpenChange={(open) => !open && setPendingBulkRemove(false)}
      >
        <DialogContent
          data-content-modal="true"
          className="border-border/70 bg-card text-card-foreground"
        >
          <DialogHeader>
            <DialogTitle>Remove {pluralize(selectedIds.size, "title")}?</DialogTitle>
            <DialogDescription className="text-muted-foreground">
              These titles will be removed from your list. You can always add them back later.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setPendingBulkRemove(false)}>
              Cancel
            </Button>
            <Button variant="destructive" disabled={isBulkRemoving} onClick={handleBulkRemove}>
              {isBulkRemoving ? "Removing…" : "Remove"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <RenameFolderDialog
        folderName={renameFolderTarget}
        folderNames={folderNames}
        open={!!renameFolderTarget}
        onOpenChange={(open) => !open && setRenameFolderTarget(null)}
        onRename={handleRenameFolder}
      />
    </div>
  );
}
