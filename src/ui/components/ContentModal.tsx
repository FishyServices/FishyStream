import { useState, useEffect, useMemo, useRef } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import {
  Play,
  Plus,
  Check,
  Star,
  Clock,
  Tv,
  Film,
  User,
  Loader2,
  Download,
  Globe,
  ExternalLink,
  AlertTriangle,
  Calendar,
  Info,
  ListOrdered
} from "lucide-react";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Badge
} from "@fishy/ui";
import {
  useIsInBookmark,
  useToggleBookmark,
  type BookmarkSnapshot
} from "@/features/library/useBookmark";
import { makeContentId } from "@content/contentMetadata";
import { readTitleRating, writeTitleRating } from "@/shared/storage/ratingsStorage";
import { toast } from "@fishy/ui";
import {
  useContentCredits,
  useContentVideos,
  useRelatedContent,
  useContentDetail,
  useSeasonEpisodes,
  useSeriesEpisodeRatings
} from "@/features/catalog/queries/useContent";
import type { TMDBItem } from "@/features/catalog/queries/useContent";
import { getCanonicalSeasonCount } from "@fishy/providers/ordering";
import type { PlayHandler } from "@/shared/navigation/watchNavigation";
import type { ContentDetail, ContentId, ContentType } from "@content/contentMetadata";
import { fetchDownloads, type DownloadItem } from "@/shared/downloads";
import { useAppSettings } from "@/features/settings/useAppSettings";
import { contentDetailFromTmdb } from "@/features/catalog/model/contentDetails";
import {
  getAniListWatchOrder,
  resolveAniListId,
  type AniListWatchOrderItem
} from "@fishy/providers/anime/anilist";
import {
  getCachedAnimeWatchOrder,
  setCachedAnimeWatchOrder
} from "@/shared/storage/animeWatchOrderStorage";

interface WatchHistoryFields {
  progress?: number;
  seasonNumber?: number;
  episodeNumber?: number;
  completed?: boolean;
}

type LeanModalContent = {
  _id: ContentId;
  title: string;
  type: ContentType;
  year?: number;
  posterUrl: string;
  tmdbId?: string;
  imdbId?: string;
  voteAverage?: number;
  genre?: string[];
  new?: boolean;
} & WatchHistoryFields;

type ModalContent = (ContentDetail | LeanModalContent) & WatchHistoryFields;

interface ContentModalProps {
  content: ModalContent | null;
  isOpen: boolean;
  onClose: () => void;
  initialTab?: "episodes" | "cast" | "videos" | "related" | "misc";
  compactCopy?: boolean;
  onPlay: PlayHandler;
  episodeSelectionMode?: boolean;
  onDownloadEpisodes?: (season: number, episodes: number[]) => void;
}

function hasFullContent(
  content: ModalContent | null
): content is ContentDetail & WatchHistoryFields {
  return !!content && "description" in content && "backdropUrl" in content;
}

function getSeasonCount(content: ModalContent | null): number | undefined {
  const candidate = content as Partial<ContentDetail> | null;
  return typeof candidate?.seasons === "number" ? candidate.seasons : undefined;
}

function getImdbId(content: ModalContent | null): string | undefined {
  if (!content || !("imdbId" in content)) return undefined;
  return typeof content.imdbId === "string" ? content.imdbId : undefined;
}

function formatReleaseDate(value?: string): string {
  if (!value) return "Unknown";

  const date = new Date(`${value}T00:00:00`);
  if (Number.isNaN(date.getTime())) return value;

  return new Intl.DateTimeFormat(undefined, {
    year: "numeric",
    month: "long",
    day: "numeric"
  }).format(date);
}

function EpisodePill({
  ep,
  selected,
  onClick,
  onVisible,
  showRating,
  selectionMode = false
}: {
  ep: {
    episodeNumber: number;
    name: string;
    overview?: string;
    stillUrl?: string;
    runtime?: number;
    voteAverage?: number;
    fillerStatus: "filler" | "not_filler" | "unknown";
    displayEpisodeNumber?: number;
  };
  selected: boolean;
  onClick: () => void;
  onVisible?: (episodeNumber: number) => void;
  showRating: boolean;
  selectionMode?: boolean;
}) {
  const episodeRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!onVisible || !episodeRef.current) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) onVisible(ep.episodeNumber);
      },
      { rootMargin: "240px 0px" }
    );
    observer.observe(episodeRef.current);
    return () => observer.disconnect();
  }, [ep.episodeNumber, onVisible]);

  return (
    <div ref={episodeRef}>
      <Button
        variant="ghost"
        data-episode-number={ep.episodeNumber}
        className={`group flex h-auto w-full items-start justify-start gap-3 rounded-xl border p-3 text-left transition-colors ${
          selected
            ? "border-primary/50 bg-primary/10 shadow-sm"
            : "border-transparent bg-card/40 hover:border-border hover:bg-accent/65"
        }`}
        onClick={onClick}
      >
        {ep.stillUrl ? (
          <img
            src={ep.stillUrl}
            alt={ep.name}
            className="h-14 w-24 shrink-0 rounded-lg bg-muted object-cover"
            loading="lazy"
          />
        ) : (
          <div className="flex h-14 w-24 shrink-0 items-center justify-center rounded-lg bg-muted">
            <Tv className="h-5 w-5 text-muted-foreground/50" />
          </div>
        )}
        <div className="min-w-0 flex-1 pt-0.5">
          <div className="mb-0.5 flex items-center gap-2">
            <span className="text-xs font-bold text-muted-foreground">
              E{ep.displayEpisodeNumber ?? ep.episodeNumber}
            </span>
            {ep.fillerStatus === "filler" && (
              <Badge
                variant="outline"
                className="h-6 rounded-md border-warning/40 bg-warning/10 px-2 text-xs font-semibold text-warning"
              >
                Filler
              </Badge>
            )}
            {selected && (
              <Badge
                variant="secondary"
                className="h-6 rounded-md bg-primary/15 px-2 text-xs font-semibold text-primary"
              >
                {selectionMode ? "Selected" : "Now selected"}
              </Badge>
            )}
          </div>
          <p className="line-clamp-1 text-sm font-medium text-foreground">{ep.name}</p>
          {ep.overview && (
            <p className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">{ep.overview}</p>
          )}
          {ep.runtime && <p className="mt-1 text-[11px] text-muted-foreground/80">{ep.runtime}m</p>}
        </div>
        {showRating && ep.voteAverage !== undefined && ep.voteAverage > 0 && (
          <span className="mt-1 flex shrink-0 items-center gap-1 text-xs font-semibold text-amber-300">
            <Star className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
            {ep.voteAverage.toFixed(1)}
          </span>
        )}
        {selectionMode ? (
          <Check
            className={`mt-4 h-4 w-4 shrink-0 ${selected ? "text-primary" : "text-transparent"}`}
          />
        ) : (
          <Play className="mt-4 h-4 w-4 shrink-0 text-transparent transition-colors group-hover:text-primary" />
        )}
      </Button>
    </div>
  );
}

function getRatingColor(rating: number) {
  if (rating >= 9) return "bg-emerald-500 text-emerald-950";
  if (rating >= 8) return "bg-green-500 text-green-950";
  if (rating >= 7) return "bg-yellow-300 text-yellow-950";
  if (rating >= 6) return "bg-amber-400 text-amber-950";
  if (rating >= 5) return "bg-red-400 text-red-950";
  return "bg-purple-400 text-purple-950";
}

function EpisodeRatingsGrid({
  seasons
}: {
  seasons: Array<{
    seasonNumber: number;
    episodes: Array<{ episodeNumber: number; name: string; voteAverage: number }>;
  }>;
}) {
  const ratedEpisodes = seasons.flatMap((season) =>
    season.episodes.filter((episode) => episode.voteAverage > 0)
  );
  if (ratedEpisodes.length === 0) {
    return (
      <p className="py-8 text-center text-sm text-muted-foreground">
        IMDb episode ratings are not available for this series.
      </p>
    );
  }

  const episodeCount = Math.max(...seasons.map((season) => season.episodes.length));

  return (
    <section aria-labelledby="episode-ratings-heading">
      <div className="mb-4 flex items-baseline justify-between gap-3">
        <h3 id="episode-ratings-heading" className="text-sm font-semibold text-foreground">
          Episode ratings
        </h3>
      </div>
      <div className="mb-5 flex flex-wrap gap-x-3 gap-y-2 text-[11px] text-muted-foreground">
        {[
          ["Awesome", "bg-emerald-500"],
          ["Great", "bg-green-500"],
          ["Good", "bg-yellow-300"],
          ["Regular", "bg-amber-400"],
          ["Bad", "bg-red-400"],
          ["Garbage", "bg-purple-400"]
        ].map(([label, color]) => (
          <span key={label} className="flex items-center gap-1.5">
            <span className={`h-2 w-2 rounded-full ${color}`} aria-hidden="true" />
            {label}
          </span>
        ))}
      </div>
      <div className="overflow-x-auto">
        <div
          className="grid w-fit min-w-44 gap-x-1.5 gap-y-1.5"
          style={{ gridTemplateColumns: `2.5rem repeat(${seasons.length}, 3.5rem)` }}
        >
          <span />
          {seasons.map((season) => (
            <span
              key={season.seasonNumber}
              className="pb-1 text-center text-xs font-semibold text-muted-foreground"
            >
              S{season.seasonNumber}
            </span>
          ))}
          {Array.from({ length: episodeCount }, (_, index) => index + 1).map((episodeNumber) => (
            <div className="contents" key={episodeNumber}>
              <span className="self-center text-xs font-medium text-muted-foreground">
                E{episodeNumber}
              </span>
              {seasons.map((season) => {
                const episode = season.episodes.find(
                  (item) => item.episodeNumber === episodeNumber
                );
                if (!episode) return <span key={season.seasonNumber} />;
                return episode.voteAverage > 0 ? (
                  <div
                    key={season.seasonNumber}
                    className={`flex h-9 w-12 items-center justify-center rounded-md text-base font-bold tabular-nums ${getRatingColor(
                      episode.voteAverage
                    )}`}
                    title={`${episode.name}: ${episode.voteAverage.toFixed(1)} / 10`}
                    aria-label={`${episode.name}: ${episode.voteAverage.toFixed(1)} out of 10`}
                  >
                    {episode.voteAverage.toFixed(1)}
                  </div>
                ) : (
                  <div
                    key={season.seasonNumber}
                    className="flex h-9 w-12 items-center justify-center rounded-md bg-muted text-base font-bold text-muted-foreground"
                    title={`${episode.name}: rating unavailable`}
                    aria-label={`${episode.name}: rating unavailable`}
                  >
                    ?
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      </div>
      <div className="mt-5 flex items-end gap-4">
        <span className="pb-1 text-xs font-semibold text-muted-foreground">AVG.</span>
        {seasons.map((season) => {
          const ratings = season.episodes.filter((episode) => episode.voteAverage > 0);
          const seasonAverage =
            ratings.reduce((total, episode) => total + episode.voteAverage, 0) / ratings.length;
          return (
            <span
              key={season.seasonNumber}
              className="border-b-2 border-yellow-300 pb-1 text-xl font-bold tabular-nums text-foreground"
            >
              {Number.isFinite(seasonAverage) ? seasonAverage.toFixed(1) : "—"}
            </span>
          );
        })}
      </div>
      <p className="mt-2 text-xs text-muted-foreground">Ratings sourced from IMDb.</p>
    </section>
  );
}

export function ContentModal({
  content,
  isOpen,
  onClose,
  onPlay,
  initialTab,
  compactCopy = true,
  episodeSelectionMode = false,
  onDownloadEpisodes
}: ContentModalProps) {
  const [activeTab, setActiveTab] = useState<
    "episodes" | "ratings" | "cast" | "videos" | "related" | "downloads" | "misc" | "watchOrder"
  >(initialTab ?? "episodes");
  const { settings } = useAppSettings();

  const contentIdentifier = content?.tmdbId ?? content?.imdbId;
  const tmdbDetailEnabled = isOpen && !!content && !!contentIdentifier;
  const { detail: tmdbDetail } = useContentDetail(
    tmdbDetailEnabled ? contentIdentifier : undefined,
    tmdbDetailEnabled ? content?.type : undefined,
    tmdbDetailEnabled,
    false
  );

  const fullContent: ContentDetail | null | undefined = useMemo(() => {
    if (tmdbDetail === undefined) return undefined;
    if (tmdbDetail === null || !content) return null;
    return contentDetailFromTmdb(tmdbDetail, content._id);
  }, [content, tmdbDetail]);

  const resolvedContent: ModalContent | null = useMemo(
    () =>
      fullContent
        ? {
            ...content,
            ...fullContent,
            _id: fullContent._id,
            tmdbId: fullContent.tmdbId,
            rating: fullContent.rating,
            voteAverage: fullContent.voteAverage ?? content?.voteAverage,
            imdbId: fullContent.imdbId ?? content?.imdbId
          }
        : content,
    [content, fullContent]
  );
  const ratingContentId = resolvedContent?._id;
  const fetchedVoteAverage = resolvedContent?.voteAverage;
  useEffect(() => {
    if (isOpen && ratingContentId && fetchedVoteAverage && fetchedVoteAverage > 0) {
      writeTitleRating(ratingContentId, fetchedVoteAverage);
    }
  }, [fetchedVoteAverage, isOpen, ratingContentId]);
  const cachedVoteAverage =
    isOpen && ratingContentId ? readTitleRating(ratingContentId) : undefined;

  const detailContent = hasFullContent(resolvedContent) ? resolvedContent : null;
  const [selectedSeason, setSelectedSeason] = useState(1);
  const [seasonSelectOpen, setSeasonSelectOpen] = useState(false);
  const [selectedEpisode, setSelectedEpisode] = useState(1);
  const [selectedDownloadEpisodes, setSelectedDownloadEpisodes] = useState<number[]>([]);
  const [seasonCountOverride, setSeasonCountOverride] = useState<number | undefined>(undefined);
  const pendingWatchOrderScrollRef = useRef(false);

  const bookmarkTmdbId =
    resolvedContent?.tmdbId && /^\d+$/.test(resolvedContent.tmdbId)
      ? resolvedContent.tmdbId
      : undefined;
  const bookmarkContentId =
    bookmarkTmdbId && resolvedContent
      ? makeContentId(resolvedContent.type, bookmarkTmdbId)
      : undefined;
  const isInBookmark = useIsInBookmark(bookmarkContentId);
  const toggleBookmark = useToggleBookmark();
  const isAnimeContent =
    detailContent?.originalLanguage === "ja" ||
    (resolvedContent?.genre ?? []).some((genre) => genre.toLowerCase() === "animation");
  const [watchOrder, setWatchOrder] = useState<AniListWatchOrderItem[] | null>(null);
  const [watchOrderLoading, setWatchOrderLoading] = useState(false);
  const [watchOrderError, setWatchOrderError] = useState(false);
  const [watchOrderPrompt, setWatchOrderPrompt] = useState<{
    episode?: number;
    item: AniListWatchOrderItem;
  } | null>(null);
  const [pendingSpecialWatchOrder, setPendingSpecialWatchOrder] = useState<{
    title: string;
    searchTitle: string;
  } | null>(null);
  const knownSeasonsFromTmdb = getSeasonCount(resolvedContent);
  const tmdbSeasonCount = getCanonicalSeasonCount(
    resolvedContent?.tmdbId,
    seasonCountOverride ?? knownSeasonsFromTmdb
  );
  const watchOrderSeasons = (watchOrder ?? []).filter(
    (item) => item.seasonNumber !== undefined && item.episodes !== undefined
  );
  const totalSeasons = tmdbSeasonCount;
  const navigate = useNavigate();
  useEffect(() => {
    if (!isOpen || !resolvedContent || !isAnimeContent) return;
    let cancelled = false;
    setWatchOrderError(false);
    const cached = getCachedAnimeWatchOrder(resolvedContent.title, resolvedContent.year);
    if (cached !== null) {
      setWatchOrder(cached);
      setWatchOrderLoading(false);
      return;
    }
    setWatchOrderLoading(true);
    setWatchOrder(null);
    void resolveAniListId({
      title: resolvedContent.title,
      mediaType: resolvedContent.type,
      season: 1,
      year: resolvedContent.year
    })
      .then((id) => (id ? getAniListWatchOrder(id) : []))
      .then((items) => {
        if (!cancelled) {
          setCachedAnimeWatchOrder(resolvedContent.title, resolvedContent.year, items);
          setWatchOrder(items);
        }
      })
      .catch(() => {
        if (!cancelled) setWatchOrderError(true);
      })
      .finally(() => {
        if (!cancelled) setWatchOrderLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [isAnimeContent, isOpen, resolvedContent?.title, resolvedContent?.year]);
  const {
    season: tmdbSeason,
    loadedSeasonNumber: loadedTmdbSeasonNumber,
    isLoading: tmdbSeasonLoading,
    loadFillerAround
  } = useSeasonEpisodes(
    isOpen && resolvedContent?.type === "tv" && !resolvedContent.tmdbId?.startsWith("tt")
      ? resolvedContent.tmdbId
      : undefined,
    selectedSeason,
    isOpen && resolvedContent?.type === "tv",
    getImdbId(resolvedContent),
    resolvedContent?.title,
    resolvedContent?.year,
    isAnimeContent,
    settings.showEpisodeRatings || isAnimeContent
  );
  const { seasons: ratingSeasons, isLoading: ratingsLoading } = useSeriesEpisodeRatings(
    resolvedContent?.type === "tv" ? resolvedContent.tmdbId : undefined,
    getSeasonCount(resolvedContent) ?? 1,
    isOpen && activeTab === "ratings",
    getImdbId(resolvedContent)
  );

  const dbSeason = tmdbSeason ?? undefined;
  const episodes = dbSeason?.episodes ?? [];

  const [episodeLoadError, setEpisodeLoadError] = useState<string | null>(null);

  const tmdbIdNum = resolvedContent?.tmdbId
    ? typeof resolvedContent.tmdbId === "number"
      ? resolvedContent.tmdbId
      : parseInt(resolvedContent.tmdbId, 10) || undefined
    : undefined;
  const { credits, isLoading: creditsLoading } = useContentCredits(
    tmdbIdNum,
    resolvedContent?.type,
    isOpen && activeTab === "cast"
  );
  const { videos, isLoading: videosLoading } = useContentVideos(
    tmdbIdNum,
    resolvedContent?.type,
    isOpen && activeTab === "videos"
  );
  const { related } = useRelatedContent(
    tmdbIdNum,
    resolvedContent?.type,
    8,
    isOpen && activeTab === "related"
  );

  const [relatedModalItem, setRelatedModalItem] = useState<TMDBItem | null>(null);
  const [relatedDbContent, setRelatedDbContent] = useState<ContentDetail | null | undefined>(
    undefined
  );

  const hasSpecials =
    resolvedContent?.type === "tv" &&
    ("hasSpecials" in resolvedContent ? resolvedContent.hasSpecials === true : false);

  const { detail: relatedTmdbDetail } = useContentDetail(
    relatedModalItem ? String(relatedModalItem.tmdbId) : undefined,
    relatedModalItem?.type,
    !!relatedModalItem,
    false
  );

  const relatedSyncing = !!relatedModalItem && relatedTmdbDetail === undefined;

  useEffect(() => {
    if (!relatedModalItem) {
      setRelatedDbContent(undefined);
      return;
    }
    if (relatedTmdbDetail === undefined) return;
    if (!relatedTmdbDetail) {
      setRelatedDbContent(null);
      return;
    }
    setRelatedDbContent(contentDetailFromTmdb(relatedTmdbDetail));
  }, [relatedTmdbDetail, relatedModalItem]);

  const [downloads, setDownloads] = useState<DownloadItem[]>([]);
  const [downloadsLoading, setDownloadsLoading] = useState(false);
  const [downloadsError, setDownloadsError] = useState<string | null>(null);

  useEffect(() => {
    if (isOpen && activeTab === "downloads" && resolvedContent) {
      let cancelled = false;

      const loadDownloads = async () => {
        try {
          setDownloadsLoading(true);
          setDownloadsError(null);
          setDownloads([]);

          const currentEpisodeObj = dbSeason?.episodes?.find(
            (ep) => ep.episodeNumber === selectedEpisode
          );
          const episodeTitle = currentEpisodeObj?.name;

          const results = await fetchDownloads(
            resolvedContent,
            selectedSeason,
            selectedEpisode,
            episodeTitle
          );

          if (!cancelled) setDownloads(results);
        } catch (error) {
          if (cancelled) return;
          console.error("Download loading failed:", error);
          setDownloadsError("Failed to load download options. Please try again later.");
          setDownloads([]);
        } finally {
          if (!cancelled) setDownloadsLoading(false);
        }
      };

      loadDownloads();
      return () => {
        cancelled = true;
      };
    }
  }, [
    isOpen,
    activeTab,
    resolvedContent?._id,
    resolvedContent?.title,
    resolvedContent?.type,
    resolvedContent?.tmdbId,
    selectedSeason,
    selectedEpisode,
    dbSeason?.episodes
  ]);

  useEffect(() => {
    if (!isOpen) {
      setEpisodeLoadError(null);
      setSeasonCountOverride(undefined);
    }
  }, [isOpen]);

  useEffect(() => {
    if (isOpen && resolvedContent) {
      setActiveTab(initialTab ?? (resolvedContent.type === "tv" ? "episodes" : "cast"));
    }
  }, [initialTab, isOpen, resolvedContent?.type]);

  const handleRelatedClick = (item: TMDBItem) => {
    setRelatedModalItem(item);
    setRelatedDbContent(undefined);
  };

  const userHasSelectedRef = useRef(false);

  useEffect(() => {
    if (!resolvedContent) return;
    if (resolvedContent.type === "tv" && !userHasSelectedRef.current) {
      setSelectedSeason(resolvedContent.seasonNumber ?? 1);
      setSelectedEpisode(resolvedContent.episodeNumber ?? 1);
    }
  }, [resolvedContent?._id, resolvedContent?.seasonNumber, resolvedContent?.episodeNumber]);

  useEffect(() => {
    if (isOpen && resolvedContent?.type === "tv") {
      userHasSelectedRef.current = false;
    }
  }, [isOpen, resolvedContent?._id]);

  const handleSeasonChange = (season: number) => {
    userHasSelectedRef.current = true;
    setSelectedSeason(season);
    setSelectedEpisode(1);
  };

  const handleEpisodeClick = (ep: number) => {
    userHasSelectedRef.current = true;
    setSelectedEpisode(ep);
  };

  useEffect(() => {
    if (
      !pendingSpecialWatchOrder ||
      selectedSeason !== 0 ||
      tmdbSeasonLoading ||
      loadedTmdbSeasonNumber !== 0
    )
      return;
    const normalize = (value: string) =>
      value
        .toLocaleLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, " ")
        .trim();
    const titleCandidates = [
      pendingSpecialWatchOrder.title,
      ...pendingSpecialWatchOrder.title.split(/\s*:\s*/)
    ]
      .map(normalize)
      .filter(Boolean);
    const match = episodes.find((episode) => titleCandidates.includes(normalize(episode.name)));
    setPendingSpecialWatchOrder(null);
    if (match) {
      setSelectedEpisode(match.episodeNumber);
    } else {
      onClose();
      navigate(`/search?q=${encodeURIComponent(pendingSpecialWatchOrder.searchTitle)}`);
    }
  }, [
    episodes,
    loadedTmdbSeasonNumber,
    navigate,
    onClose,
    pendingSpecialWatchOrder,
    selectedSeason,
    tmdbSeasonLoading
  ]);

  const handleWatchOrderItem = (item: AniListWatchOrderItem) => {
    if (isTV && hasSpecials && !item.seasonNumber) {
      pendingWatchOrderScrollRef.current = true;
      setPendingSpecialWatchOrder({
        title: item.title,
        searchTitle: item.title
      });
      handleSeasonChange(0);
      setActiveTab("episodes");
      return;
    }
    if (isTV && item.seasonNumber) {
      if (item.seasonNumber <= totalSeasons) {
        handleSeasonChange(item.seasonNumber);
        setActiveTab("episodes");
        return;
      }
      if (totalSeasons === 1) {
        const episodeStart =
          watchOrderSeasons
            .filter((season) => season.seasonNumber! < item.seasonNumber!)
            .reduce((total, season) => total + (season.episodes ?? 0), 0) + 1;
        pendingWatchOrderScrollRef.current = true;
        handleSeasonChange(1);
        setSelectedEpisode(episodeStart);
        setActiveTab("episodes");
        return;
      }
    }
    onClose();
    navigate(`/search?q=${encodeURIComponent(item.franchiseTitle ?? item.title)}`);
  };

  useEffect(() => {
    if (!pendingWatchOrderScrollRef.current || activeTab !== "episodes") return;
    const frame = requestAnimationFrame(() => {
      document
        .querySelector(`[data-episode-number="${selectedEpisode}"]`)
        ?.scrollIntoView({ block: "center", behavior: "smooth" });
      pendingWatchOrderScrollRef.current = false;
    });
    return () => cancelAnimationFrame(frame);
  }, [activeTab, selectedEpisode, tmdbSeasonLoading, episodes.length]);

  useEffect(() => {
    if (isOpen && episodeSelectionMode) {
      setSelectedDownloadEpisodes([]);
    } else if (!isOpen) {
      setSelectedDownloadEpisodes([]);
    }
  }, [episodeSelectionMode, isOpen, selectedSeason]);

  const isHydratingContent = isOpen && !hasFullContent(content) && fullContent === undefined;
  if (!resolvedContent) return null;

  const contentData = resolvedContent;
  const voteAverage = contentData.voteAverage ?? cachedVoteAverage;
  const heroImageUrl = detailContent?.backdropUrl;

  const isTV = contentData.type === "tv";

  const ratingLabel: string | undefined = detailContent?.rating;

  const handleBookmark = async () => {
    if (!bookmarkContentId || !bookmarkTmdbId) return;
    try {
      const snapshot: BookmarkSnapshot = {
        title: contentData.title,
        type: contentData.type,
        posterUrl: contentData.posterUrl,
        tmdbId: bookmarkTmdbId,
        genre: contentData.genre,
        year: contentData.year,
        voteAverage
      };
      await toggleBookmark(bookmarkContentId, snapshot);
      toast.success(isInBookmark ? "Removed from Bookmarks" : "Added to Bookmarks");
    } catch {
      toast.error("Failed to update list");
    }
  };

  const handlePlay = (ep?: number, skipWatchOrderPrompt = false) => {
    const currentSeason = contentData.seasonNumber ?? 1;
    const currentSeasonIndex =
      watchOrder?.findIndex((item) => item.seasonNumber === currentSeason) ?? -1;
    const targetSeasonIndex =
      watchOrder?.findIndex((item) => item.seasonNumber === selectedSeason) ?? -1;
    const nextWatchItem =
      currentSeasonIndex >= 0 && targetSeasonIndex > currentSeasonIndex
        ? watchOrder
            ?.slice(currentSeasonIndex + 1, targetSeasonIndex)
            .find((item) => !item.seasonNumber)
        : undefined;
    if (isAnimeContent && isTV && nextWatchItem && !skipWatchOrderPrompt) {
      setWatchOrderPrompt({ episode: ep, item: nextWatchItem });
      return;
    }
    const contentId = contentData.tmdbId ?? contentData.imdbId;
    if (contentId) {
      onClose();
      onPlay(
        contentId,
        isTV ? selectedSeason : undefined,
        isTV ? (ep ?? selectedEpisode) : undefined,
        undefined,
        undefined,
        contentData.type
      );
    }
  };

  return (
    <Dialog
      open={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        data-content-modal="true"
        data-fishy-detail="content"
        className="z-modal flex h-[calc(100dvh-env(safe-area-inset-top)-env(safe-area-inset-bottom))] max-h-none w-full flex-col overflow-hidden rounded-none border-0 bg-card p-0 text-card-foreground shadow-md sm:h-auto sm:max-h-[min(96dvh,70rem)] sm:w-[min(56rem,calc(100vw-2rem))] sm:!max-w-none sm:rounded-xl sm:border sm:bg-card/95 [&>button]:right-4 [&>button]:top-[max(1rem,env(safe-area-inset-top))] [&>button]:z-20 [&>button]:flex [&>button]:h-11 [&>button]:w-11 [&>button]:items-center [&>button]:justify-center [&>button]:rounded-xl [&>button]:border [&>button]:border-border/80 [&>button]:bg-background/80 [&>button:hover]:bg-accent"
      >
        {" "}
        <DialogTitle className="sr-only">{contentData.title}</DialogTitle>
        <div className="relative h-[31dvh] min-h-56 max-h-72 shrink-0 overflow-hidden sm:h-96">
          {isHydratingContent && !heroImageUrl ? (
            <div className="flex h-full w-full items-center justify-center bg-muted/60">
              <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
            </div>
          ) : heroImageUrl ? (
            <img
              src={heroImageUrl}
              alt={contentData.title}
              className="h-full w-full object-cover"
              loading="lazy"
            />
          ) : (
            <div className="relative flex h-full w-full items-center overflow-hidden bg-muted/55">
              <div className="absolute inset-0 bg-muted/60" />
              <Film className="relative ml-7 h-10 w-10 text-primary/55" />
            </div>
          )}
          <div className="absolute inset-0 bg-linear-to-t from-card via-background/45 to-transparent" />
          <div className="absolute inset-0 bg-linear-to-r from-background/35 via-transparent to-transparent" />
          {contentData.posterUrl && (
            <img
              src={contentData.posterUrl}
              alt=""
              aria-hidden="true"
              className="absolute bottom-0 right-8 hidden h-52 w-35 rounded-t-xl border border-b-0 border-border/70 bg-muted object-cover shadow-md lg:block"
            />
          )}
          <div className="absolute bottom-0 left-0 right-0 p-5 sm:p-7">
            <h2 className="mb-4 max-w-2xl font-display text-3xl font-black leading-[0.95] tracking-tight text-foreground sm:text-4xl lg:pr-44">
              {contentData.title}
            </h2>
            <div className="flex items-center gap-3">
              <Button
                size="lg"
                className="rounded-xl bg-primary font-semibold text-primary-foreground shadow-sm hover:bg-primary/90"
                onClick={() => handlePlay()}
              >
                <Play className="mr-2 h-4 w-4 fill-current" />
                {contentData.progress && contentData.progress > 0 ? "Resume" : "Play"}
                {isTV ? ` S${selectedSeason} E${selectedEpisode}` : ""}
              </Button>
              {bookmarkContentId && (
                <Button
                  variant="ghost"
                  size="icon"
                  className="flex h-10 w-10 rounded-xl border-border/80 bg-background/70 text-foreground hover:bg-accent"
                  onClick={handleBookmark}
                  aria-label={isInBookmark ? "Remove from Bookmarks" : "Add to Bookmarks"}
                >
                  {isInBookmark ? (
                    <Check className="h-5 w-5 text-green-400" />
                  ) : (
                    <Plus className="h-5 w-5 text-foreground" />
                  )}
                </Button>
              )}
            </div>
          </div>
        </div>
        <div className="flex-1 overflow-y-auto scrollbar-thin">
          <div className="space-y-6 p-5 sm:p-7">
            {isHydratingContent && (
              <div className="flex items-center gap-2 rounded-xl border border-border/70 bg-muted/45 px-4 py-3 text-sm text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin text-primary" /> Loading title details
              </div>
            )}
            <div className="flex flex-wrap items-center gap-3 text-sm">
              {voteAverage !== undefined && voteAverage > 0 && (
                <span className="flex items-center gap-1 font-semibold text-amber-300">
                  <Star className="h-4 w-4 fill-yellow-400" />
                  {voteAverage.toFixed(1)}
                </span>
              )}

              {detailContent?.duration && (
                <span className="flex items-center gap-3 text-muted-foreground">
                  <Clock className="h-3.5 w-3.5" />
                  {detailContent.duration}
                </span>
              )}
              {ratingLabel && (
                <Badge
                  variant="outline"
                  className={`h-7 rounded-md border-current px-2.5 text-xs font-semibold rating-${ratingLabel}`}
                >
                  {ratingLabel}
                </Badge>
              )}
              <span className="flex items-center gap-1 text-muted-foreground">
                {isTV ? <Tv className="h-3.5 w-3.5" /> : <Film className="h-3.5 w-3.5" />}
                {isTV ? `${totalSeasons} Season${totalSeasons > 1 ? "s" : ""}` : "Movie"}
              </span>
            </div>

            {detailContent?.description && (
              <p className="max-w-3xl text-sm leading-relaxed text-muted-foreground sm:text-[0.95rem]">
                {compactCopy ? detailContent.description.slice(0, 360) : detailContent.description}
              </p>
            )}

            {(contentData.genre?.length ?? 0) > 0 && (
              <div className="flex flex-wrap gap-2">
                {(contentData.genre ?? []).map((g) => (
                  <Badge
                    variant="secondary"
                    key={g}
                    className="h-7 rounded-md border-border/70 bg-muted/45 px-3 text-xs font-medium text-muted-foreground"
                  >
                    {g}
                  </Badge>
                ))}
              </div>
            )}

            {contentData.progress !== undefined && contentData.progress > 0 && (
              <div className="rounded-xl border border-border/70 bg-muted/45 p-4">
                <div className="mb-2 flex justify-between text-xs text-muted-foreground">
                  <span>
                    {isTV && contentData.seasonNumber
                      ? `Season ${contentData.seasonNumber}, Ep ${contentData.episodeNumber}`
                      : "Progress"}
                  </span>
                  <span>{Math.round(contentData.progress)}%</span>
                </div>
                <div className="media-progress">
                  <div
                    className="h-full bg-primary"
                    style={{ width: `${contentData.progress}%` }}
                  />
                </div>
              </div>
            )}

            <div role="tablist" aria-label="Content details" className="min-w-0 overflow-x-auto">
              <div className="overflow-x-auto border-b border-border/65">
                <div className="flex w-max min-w-full gap-5">
                  {isTV && (
                    <Button
                      type="button"
                      role="tab"
                      aria-selected={activeTab === "episodes"}
                      value="episodes"
                      onClick={() => setActiveTab("episodes")}
                      variant="ghost"
                      className={`h-11 gap-1.5 rounded-none border-b-2 px-1 text-sm text-muted-foreground shadow-none transition-colors hover:bg-transparent hover:text-foreground ${
                        activeTab === "episodes"
                          ? "border-b-primary text-foreground"
                          : "border-transparent"
                      }`}
                    >
                      <Tv className="h-4 w-4" aria-hidden="true" />
                      Episodes
                    </Button>
                  )}
                  {isAnimeContent && (
                    <Button
                      type="button"
                      role="tab"
                      aria-selected={activeTab === "watchOrder"}
                      value="watchOrder"
                      onClick={() => setActiveTab("watchOrder")}
                      variant="ghost"
                      className={`h-11 gap-1.5 rounded-none border-b-2 px-1 text-sm text-muted-foreground shadow-none transition-colors hover:bg-transparent hover:text-foreground ${activeTab === "watchOrder" ? "border-b-primary text-foreground" : "border-transparent"}`}
                    >
                      <ListOrdered className="h-4 w-4" aria-hidden="true" /> Watch order
                    </Button>
                  )}
                  <Button
                    type="button"
                    role="tab"
                    aria-selected={activeTab === "cast"}
                    value="cast"
                    onClick={() => setActiveTab("cast")}
                    variant="ghost"
                    className={`h-11 gap-1.5 rounded-none border-b-2 px-1 text-sm text-muted-foreground shadow-none transition-colors hover:bg-transparent hover:text-foreground ${
                      activeTab === "cast"
                        ? "border-b-primary text-foreground"
                        : "border-transparent"
                    }`}
                  >
                    <User className="h-4 w-4" aria-hidden="true" />
                    Cast
                  </Button>
                  <Button
                    type="button"
                    role="tab"
                    aria-selected={activeTab === "videos"}
                    value="videos"
                    onClick={() => setActiveTab("videos")}
                    variant="ghost"
                    className={`h-11 gap-1.5 rounded-none border-b-2 px-1 text-sm text-muted-foreground shadow-none transition-colors hover:bg-transparent hover:text-foreground ${
                      activeTab === "videos"
                        ? "border-b-primary text-foreground"
                        : "border-transparent"
                    }`}
                  >
                    <Play className="h-4 w-4" aria-hidden="true" />
                    Trailers
                  </Button>
                  <Button
                    type="button"
                    role="tab"
                    aria-selected={activeTab === "related"}
                    value="related"
                    onClick={() => setActiveTab("related")}
                    variant="ghost"
                    className={`h-11 gap-1.5 rounded-none border-b-2 px-1 text-sm text-muted-foreground shadow-none transition-colors hover:bg-transparent hover:text-foreground ${
                      activeTab === "related"
                        ? "border-b-primary text-foreground"
                        : "border-transparent"
                    }`}
                  >
                    <Film className="h-4 w-4" aria-hidden="true" />
                    Related
                  </Button>
                  {isTV && (
                    <Button
                      type="button"
                      role="tab"
                      aria-selected={activeTab === "ratings"}
                      value="ratings"
                      onClick={() => setActiveTab("ratings")}
                      variant="ghost"
                      className={`h-11 gap-1.5 rounded-none border-b-2 px-1 text-sm text-muted-foreground shadow-none transition-colors hover:bg-transparent hover:text-foreground ${
                        activeTab === "ratings"
                          ? "border-b-primary text-foreground"
                          : "border-transparent"
                      }`}
                    >
                      <Star className="h-4 w-4" aria-hidden="true" />
                      Ratings
                    </Button>
                  )}
                  <Button
                    type="button"
                    role="tab"
                    aria-selected={activeTab === "downloads"}
                    value="downloads"
                    onClick={() => setActiveTab("downloads")}
                    variant="ghost"
                    className={`h-11 gap-1.5 rounded-none border-b-2 px-1 text-sm text-muted-foreground shadow-none transition-colors hover:bg-transparent hover:text-foreground ${
                      activeTab === "downloads"
                        ? "border-b-primary text-foreground"
                        : "border-transparent"
                    }`}
                  >
                    <Download className="h-4 w-4" aria-hidden="true" />
                    Downloads
                  </Button>
                  <Button
                    type="button"
                    role="tab"
                    aria-selected={activeTab === "misc"}
                    value="misc"
                    onClick={() => setActiveTab("misc")}
                    variant="ghost"
                    className={`h-11 gap-1.5 rounded-none border-b-2 px-1 text-sm text-muted-foreground shadow-none transition-colors hover:bg-transparent hover:text-foreground ${
                      activeTab === "misc"
                        ? "border-b-primary text-foreground"
                        : "border-transparent"
                    }`}
                  >
                    <Info className="h-4 w-4" aria-hidden="true" />
                    Misc
                  </Button>
                </div>
              </div>
            </div>

            {activeTab === "watchOrder" && isAnimeContent && (
              <section className="space-y-3" aria-label="Anime watch order">
                <h3 className="text-lg font-semibold">
                  Anime watch order (not right all of the time)
                </h3>
                {watchOrderLoading ? (
                  <p className="text-sm text-muted-foreground">Finding related anime…</p>
                ) : watchOrderError ? (
                  <p className="text-sm text-muted-foreground">
                    AniList watch order is unavailable right now.
                  </p>
                ) : !watchOrder?.length ? (
                  <p className="text-sm text-muted-foreground">No watch order found.</p>
                ) : (
                  <ol className="space-y-3">
                    {watchOrder.map((item, index) => (
                      <li
                        key={item.id}
                        className="rounded-xl border border-border/70 bg-muted/35 p-4"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <p className="font-semibold">
                            {index + 1}.{" "}
                            {item.seasonNumber
                              ? `${resolvedContent?.title ?? item.title} — Season ${item.seasonNumber}`
                              : item.title}
                          </p>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => handleWatchOrderItem(item)}
                          >
                            {isTV &&
                            item.seasonNumber &&
                            (item.seasonNumber <= totalSeasons || totalSeasons === 1) ? (
                              <>
                                <Tv className="mr-1.5 h-4 w-4" /> Go to episodes
                              </>
                            ) : (
                              <>
                                <ExternalLink className="mr-1.5 h-4 w-4" /> Find to watch
                              </>
                            )}
                          </Button>
                        </div>
                        <p className="mt-1 text-sm text-muted-foreground">
                          {[
                            item.year,
                            item.format,
                            item.episodes ? `${item.episodes} episodes` : undefined,
                            item.duration ? `${item.duration} min per episode` : undefined
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        </p>
                      </li>
                    ))}
                  </ol>
                )}
              </section>
            )}

            {isTV && activeTab === "episodes" && (totalSeasons > 1 || hasSpecials) && (
              <div className="mb-4 flex items-center justify-between gap-3">
                <Select
                  modal={false}
                  value={String(selectedSeason)}
                  open={seasonSelectOpen}
                  onOpenChange={setSeasonSelectOpen}
                  onValueChange={(value) => {
                    const season = Number(value);
                    handleSeasonChange(season);
                    setEpisodeLoadError(null);
                    setSeasonSelectOpen(false);
                  }}
                >
                  <SelectTrigger className="w-48 rounded-xl border-border/80 bg-background text-foreground">
                    <SelectValue placeholder="Season">
                      {selectedSeason === 0 ? "Specials" : `Season ${selectedSeason}`}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent className="max-h-64 w-48 min-w-48 border-border/80 bg-popover text-popover-foreground">
                    {[
                      ...(hasSpecials ? [0] : []),
                      ...Array.from({ length: totalSeasons }, (_, i) => i + 1)
                    ].map((s) => (
                      <SelectItem key={s} value={String(s)}>
                        {s === 0 ? "Specials" : `Season ${s}`}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}

            {activeTab === "episodes" && isTV && (
              <div>
                {dbSeason?.overview && (
                  <p className="mb-3 text-sm text-muted-foreground">{dbSeason.overview}</p>
                )}
                {tmdbSeasonLoading && episodes.length === 0 ? (
                  <p className="py-8 text-center text-xs text-muted-foreground">Loading episodes</p>
                ) : episodeLoadError ? (
                  <p className="py-8 text-center text-xs text-red-300/80">{episodeLoadError}</p>
                ) : episodes.length > 0 ? (
                  <div
                    className={
                      settings.episodeListLayout === "grid"
                        ? "grid gap-2 sm:grid-cols-2"
                        : "space-y-2"
                    }
                  >
                    {episodes.map((ep) => (
                      <EpisodePill
                        key={ep.episodeNumber}
                        ep={ep}
                        selected={
                          episodeSelectionMode
                            ? selectedDownloadEpisodes.includes(ep.episodeNumber)
                            : ep.episodeNumber === selectedEpisode
                        }
                        showRating={settings.showEpisodeRatings}
                        onVisible={settings.showFillerEpisodes ? loadFillerAround : undefined}
                        selectionMode={episodeSelectionMode}
                        onClick={() => {
                          if (episodeSelectionMode) {
                            setSelectedDownloadEpisodes((current) =>
                              current.includes(ep.episodeNumber)
                                ? current.filter((value) => value !== ep.episodeNumber)
                                : [...current, ep.episodeNumber]
                            );
                          } else {
                            handleEpisodeClick(ep.episodeNumber);
                            handlePlay(ep.episodeNumber);
                          }
                        }}
                      />
                    ))}
                    {episodeSelectionMode && (
                      <div className="flex flex-col items-stretch gap-3 border-t border-border/70 pt-3 sm:flex-row sm:items-center sm:justify-between">
                        <span className="text-xs text-muted-foreground">
                          {selectedDownloadEpisodes.length} episode
                          {selectedDownloadEpisodes.length === 1 ? "" : "s"} selected
                        </span>
                        <Button
                          type="button"
                          size="sm"
                          className="w-full sm:w-auto"
                          disabled={selectedDownloadEpisodes.length === 0}
                          onClick={() => {
                            onDownloadEpisodes?.(selectedSeason, selectedDownloadEpisodes);
                            onClose();
                          }}
                        >
                          <Download className="mr-2 h-4 w-4" />
                          Download selected
                        </Button>
                      </div>
                    )}
                  </div>
                ) : (
                  <p className="py-8 text-center text-xs text-muted-foreground">No episodes</p>
                )}
              </div>
            )}

            {activeTab === "ratings" &&
              isTV &&
              (ratingsLoading ? (
                <p className="py-8 text-center text-xs text-muted-foreground">Loading ratings</p>
              ) : (
                <EpisodeRatingsGrid seasons={ratingSeasons} />
              ))}

            {activeTab === "cast" && (
              <div>
                {creditsLoading ? (
                  <div className="flex items-center justify-center py-10">
                    <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
                  </div>
                ) : credits && credits.cast.length > 0 ? (
                  <>
                    <div className="scrollbar-thin flex gap-4 overflow-x-auto pb-2">
                      {credits.cast.slice(0, 10).map((actor) => (
                        <div key={actor.id} className="w-17 shrink-0 text-center">
                          {actor.profileUrl ? (
                            <img
                              src={actor.profileUrl}
                              alt={actor.name}
                              className="mb-2 h-16 w-16 rounded-full border-2 border-border/70 bg-muted object-cover"
                              loading="lazy"
                            />
                          ) : (
                            <div className="mb-2 flex h-16 w-16 items-center justify-center rounded-full border-2 border-border/70 bg-muted">
                              <User className="h-6 w-6 text-muted-foreground/60" />
                            </div>
                          )}
                          <p className="line-clamp-2 text-[11px] font-medium text-foreground">
                            {actor.name}
                          </p>
                          <p className="line-clamp-1 text-[11px] text-muted-foreground">
                            {actor.character}
                          </p>
                        </div>
                      ))}
                    </div>
                    {credits.directors.length > 0 && (
                      <p className="mt-2 text-xs text-muted-foreground">
                        <span className="text-muted-foreground/80">Directed by</span>{" "}
                        {credits.directors.slice(0, 3).join(", ")}
                      </p>
                    )}
                  </>
                ) : (
                  <p className="py-8 text-center text-xs text-muted-foreground">No cast</p>
                )}
              </div>
            )}

            {activeTab === "videos" && (
              <div>
                {videosLoading ? (
                  <div className="flex items-center justify-center py-10">
                    <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
                  </div>
                ) : videos.length === 0 ? (
                  <p className="py-8 text-center text-xs text-muted-foreground">No trailers</p>
                ) : (
                  <div className="scrollbar-thin flex gap-3 overflow-x-auto pb-2">
                    {videos.slice(0, 5).map((video) => (
                      <a
                        key={video.key}
                        href={`https://youtube.com/watch?v=${video.key}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="group w-40 shrink-0"
                      >
                        <div className="relative mb-1.5 aspect-video overflow-hidden rounded-xl border border-border/60 bg-muted shadow-sm">
                          <img
                            src={`https://img.youtube.com/vi/${video.key}/mqdefault.jpg`}
                            alt={video.name}
                            className="h-full w-full object-cover"
                            loading="lazy"
                          />
                          <div className="absolute inset-0 flex items-center justify-center bg-black/20 transition-colors group-hover:bg-black/10">
                            <Play className="h-8 w-8 fill-white text-white " />
                          </div>
                        </div>
                        <p className="line-clamp-1 text-xs font-medium text-foreground transition-colors group-hover:text-primary">
                          {video.name}
                        </p>
                      </a>
                    ))}
                  </div>
                )}
              </div>
            )}

            {activeTab === "related" && (
              <div>
                {related.length === 0 ? (
                  <p className="py-8 text-center text-xs text-muted-foreground">
                    No related titles
                  </p>
                ) : (
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                    {related.map((item) => (
                      <div
                        key={item.tmdbId}
                        className="group cursor-pointer rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-primary"
                        onClick={() => handleRelatedClick(item)}
                      >
                        <div className="mb-2 aspect-2/3 overflow-hidden rounded-xl border border-border/60 bg-muted shadow-sm">
                          <img
                            src={item.posterUrl}
                            alt={item.title}
                            className="h-full w-full object-cover"
                            loading="lazy"
                          />
                        </div>
                        <p className="line-clamp-1 text-xs font-medium text-foreground transition-colors group-hover:text-primary">
                          {item.title}
                        </p>
                        <p className="text-[11px] text-muted-foreground">
                          {item.year} · {item.voteAverage?.toFixed(1)}
                        </p>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {activeTab === "downloads" && (
              <div>
                {downloadsLoading ? (
                  <div className="flex items-center justify-center py-10">
                    <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
                  </div>
                ) : downloadsError ? (
                  <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-4">
                    <div className="flex items-center gap-2 text-sm text-red-300/90">
                      <AlertTriangle className="h-4 w-4 shrink-0" />
                      {downloadsError}
                    </div>
                  </div>
                ) : downloads.length > 0 ? (
                  <div className="space-y-2">
                    {downloads
                      .filter((d) => d.source !== "AnimeShrine")
                      .map((download, idx) => (
                        <a
                          key={idx}
                          href={download.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="group flex items-center justify-between rounded-xl border border-border/60 bg-muted/35 p-4 transition-colors hover:bg-muted/55 hover:border-border/80"
                        >
                          <div className="flex flex-1 items-center gap-3 min-w-0">
                            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-primary/10">
                              {download.direct ? (
                                <Download className="h-5 w-5 text-primary" />
                              ) : (
                                <ExternalLink className="h-5 w-5 text-primary" />
                              )}
                            </div>
                            <div className="min-w-0 flex-1">
                              <p className="line-clamp-1 text-sm font-medium text-foreground group-hover:text-primary transition-colors">
                                {download.name}
                              </p>
                              <p className="text-xs text-muted-foreground/70">{download.source}</p>
                            </div>
                          </div>
                          <div className="ml-2 shrink-0">
                            <Globe className="h-4 w-4 text-muted-foreground/60 transition-colors group-hover:text-primary" />
                          </div>
                        </a>
                      ))}

                    {downloads.filter((d) => d.source === "AnimeShrine").length > 0 && (
                      <div className="group flex items-center justify-between rounded-xl border border-border/60 bg-muted/35 p-4 transition-colors hover:bg-muted/55">
                        <div className="flex flex-1 items-center gap-3 min-w-0 mr-4">
                          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-primary/10">
                            <ExternalLink className="h-5 w-5 text-primary" />
                          </div>
                          <div className="min-w-0 flex-1">
                            <p className="line-clamp-1 text-sm font-medium text-foreground">
                              AnimeShrine Options
                            </p>
                            <p className="text-xs text-muted-foreground/70">AnimeShrine</p>
                          </div>
                        </div>
                        <div className="w-45 shrink-0">
                          <Select
                            modal={false}
                            onValueChange={(val) => {
                              if (val) window.open(val as string, "_blank", "noopener,noreferrer");
                            }}
                          >
                            <SelectTrigger className="w-full text-xs">
                              <SelectValue placeholder="Select Option..." />
                            </SelectTrigger>
                            <SelectContent>
                              {downloads
                                .filter((d) => d.source === "AnimeShrine")
                                .map((dl, idx) => (
                                  <SelectItem key={idx} value={dl.url}>
                                    {dl.name
                                      .replace("Open Download Page (AnimeShrine - ", "")
                                      .replace(")", "")}
                                  </SelectItem>
                                ))}
                            </SelectContent>
                          </Select>
                        </div>
                      </div>
                    )}
                  </div>
                ) : (
                  <p className="py-8 text-center text-xs text-muted-foreground">
                    No downloads available
                  </p>
                )}
              </div>
            )}

            {activeTab === "misc" && (
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="rounded-xl border border-border/70 bg-muted/35 p-4">
                  <div className="mb-2 flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.14em] text-muted-foreground">
                    <Calendar className="h-4 w-4 text-primary" aria-hidden="true" />
                    Release date
                  </div>
                  <p className="text-sm text-foreground">
                    {formatReleaseDate(detailContent?.releaseDate)}
                  </p>
                </div>

                <div className="rounded-xl border border-border/70 bg-muted/35 p-4">
                  <p className="mb-2 text-xs font-semibold uppercase tracking-[0.14em] text-muted-foreground">
                    Status
                  </p>
                  <p className="text-sm text-foreground">{detailContent?.status ?? "Unknown"}</p>
                </div>

                <div className="rounded-xl border border-border/70 bg-muted/35 p-4">
                  <p className="mb-2 text-xs font-semibold uppercase tracking-[0.14em] text-muted-foreground">
                    Original language
                  </p>
                  <p className="text-sm text-foreground">
                    {detailContent?.originalLanguage ?? "Unknown"}
                  </p>
                </div>

                {detailContent?.duration && (
                  <div className="rounded-xl border border-border/70 bg-muted/35 p-4">
                    <p className="mb-2 text-xs font-semibold uppercase tracking-[0.14em] text-muted-foreground">
                      Runtime
                    </p>
                    <p className="text-sm text-foreground">{detailContent.duration}</p>
                  </div>
                )}

                {isTV && (
                  <div className="rounded-xl border border-border/70 bg-muted/35 p-4 sm:col-span-2">
                    <p className="mb-2 text-xs font-semibold uppercase tracking-[0.14em] text-muted-foreground">
                      Series
                    </p>
                    <p className="text-sm text-foreground">
                      {detailContent?.seasons ?? totalSeasons} season
                      {(detailContent?.seasons ?? totalSeasons) === 1 ? "" : "s"}
                      {detailContent?.totalEpisodes
                        ? ` · ${detailContent.totalEpisodes} episodes`
                        : ""}
                    </p>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </DialogContent>

      <Dialog
        open={watchOrderPrompt !== null}
        onOpenChange={(open) => {
          if (!open) setWatchOrderPrompt(null);
        }}
      >
        <DialogContent className="z-modal border-border/80 bg-card text-card-foreground">
          <DialogHeader>
            <DialogTitle>Watch {watchOrderPrompt?.item.title} first?</DialogTitle>
            <DialogDescription>
              The watch order places this before season {selectedSeason}. You can look it up now or
              continue to the season.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                const title = watchOrderPrompt?.item.title;
                setWatchOrderPrompt(null);
                if (title) navigate(`/search?q=${encodeURIComponent(title)}`);
              }}
            >
              Find it to watch
            </Button>
            <Button
              type="button"
              onClick={() => {
                const episode = watchOrderPrompt?.episode;
                setWatchOrderPrompt(null);
                handlePlay(episode, true);
              }}
            >
              Continue to season {selectedSeason}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {relatedModalItem && relatedSyncing && (
        <Dialog
          open={true}
          onOpenChange={() => {
            setRelatedModalItem(null);
          }}
        >
          <DialogContent
            data-content-modal="true"
            className="z-modal flex max-w-xs items-center justify-center border-border/80 bg-card p-8 text-card-foreground"
          >
            <DialogTitle className="sr-only">Loading</DialogTitle>
            <Loader2 className="mx-auto h-10 w-10 animate-spin text-primary" />
          </DialogContent>
        </Dialog>
      )}
      {relatedModalItem && relatedDbContent && !relatedSyncing && (
        <ContentModal
          content={relatedDbContent}
          isOpen={true}
          onClose={() => {
            setRelatedModalItem(null);
            setRelatedDbContent(undefined);
          }}
          onPlay={onPlay}
        />
      )}
    </Dialog>
  );
}

export function UrlContentModal({ onPlay }: { onPlay: PlayHandler }) {
  const [searchParams, setSearchParams] = useSearchParams();
  const modalId = searchParams.get("modal");
  const rawType = searchParams.get("type");
  const type: ContentType | undefined =
    rawType === "movie" || rawType === "tv" ? rawType : undefined;

  if (!modalId || !type) return null;

  const content = {
    _id: makeContentId(type, modalId),
    title: "Loading…",
    type,
    posterUrl: "",
    tmdbId: modalId
  };

  return (
    <ContentModal
      content={content}
      isOpen={true}
      onClose={() => {
        const nextParams = new URLSearchParams(searchParams);
        nextParams.delete("modal");
        nextParams.delete("type");
        setSearchParams(nextParams, { replace: true });
      }}
      onPlay={onPlay}
    />
  );
}
