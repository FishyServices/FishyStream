import { Play, Plus, Check, Star } from "lucide-react";
import { useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  useIsInBookmark,
  useToggleBookmark,
  type BookmarkSnapshot
} from "@/features/library/useBookmark";
import { ContentModal } from "./ContentModal";
import { Badge, Button, toast } from "@fishy/ui";
import type { PlayHandler } from "@/shared/navigation/watchNavigation";
import { buildWatchPath } from "@/shared/navigation/watchNavigation";
import { resolveCatalogTmdbId } from "@/features/catalog/resolveCatalogTmdbId";
import { makeContentId, type ContentId, type ContentType } from "@content/contentMetadata";

interface WatchHistoryFields {
  progress?: number;
  seasonNumber?: number;
  episodeNumber?: number;
  completed?: boolean;
  source?: string;
  dub?: boolean;
}

type CardLikeContent = {
  _id: ContentId;
  title: string;
  type: ContentType;
  year?: number;
  posterUrl: string;
  tmdbId?: string;
  imdbId?: string;
  anilistId?: string;
  voteAverage?: number;
  genre?: string[];
  new?: boolean;
} & WatchHistoryFields;

interface MovieCardProps {
  content: CardLikeContent;
  onPlay?: PlayHandler;
  size?: "sm" | "md" | "lg";
  layout?: "rail" | "grid";
  suppressHoverEffects?: boolean;
  density?: "compact" | "comfortable";
  showMobileActions?: boolean;
  showBookmarkAction?: boolean;
}

export function MovieCard({
  content,
  onPlay,
  size = "md",
  layout = "rail",
  suppressHoverEffects = false,
  showMobileActions = true,
  showBookmarkAction = true
}: MovieCardProps) {
  const navigate = useNavigate();
  const [hovered, setHovered] = useState(false);
  const [showModal, setShowModal] = useState(false);
  const [resolvedTmdbId, setResolvedTmdbId] = useState<string>();
  const tmdbResolutionRef = useRef<
    | {
        key: string;
        promise: Promise<string | undefined>;
      }
    | undefined
  >(undefined);
  const [imgError, setImgError] = useState(false);

  const tmdbId = content.tmdbId && /^\d+$/.test(content.tmdbId) ? content.tmdbId : undefined;
  const bookmarkContentId = tmdbId ? makeContentId(content.type, tmdbId) : undefined;
  const isInBookmark = useIsInBookmark(bookmarkContentId);
  const toggleBookmark = useToggleBookmark();
  const ensureTmdbId = async (type = content.type, searchExisting = false) => {
    if (tmdbId && !searchExisting) return tmdbId;
    if (resolvedTmdbId) return resolvedTmdbId;
    const key = `${type}:${content.title}:${content.year ?? ""}`;
    if (tmdbResolutionRef.current?.key !== key) {
      tmdbResolutionRef.current = {
        key,
        promise: resolveCatalogTmdbId(content.title, type, content.year)
      };
    }
    const result = await tmdbResolutionRef.current.promise;
    if (result && result !== tmdbId) setResolvedTmdbId(result);
    return result ?? tmdbId;
  };
  const playContent = async (
    season?: number,
    episode?: number,
    provider?: string,
    dub?: boolean,
    type = content.type
  ) => {
    if (tmdbId) {
      navigate(buildWatchPath({ tmdbId, type, season, episode, provider, dub }));
      return;
    }
    if (!content.anilistId) return;
    const fallbackPath = () =>
      buildWatchPath({
        anilistId: content.anilistId,
        title: content.title,
        posterUrl: content.posterUrl,
        year: content.year,
        type,
        season,
        episode,
        provider,
        dub
      });
    try {
      const resolvedId = await ensureTmdbId(type);
      if (resolvedId) {
        navigate(buildWatchPath({ tmdbId: resolvedId, type, season, episode, provider, dub }));
        return;
      }
    } catch {
      // Keep Miruro playback available if metadata resolution is unavailable.
    }
    navigate(fallbackPath());
  };
  const handleModalChange = (open: boolean) => {
    setShowModal(open);
    if (open && !resolvedTmdbId) {
      void ensureTmdbId(content.type, true).catch(() => undefined);
    }

    const url = new URL(window.location.href);
    if (open && (content.tmdbId || content.imdbId)) {
      url.searchParams.set("modal", content.tmdbId ?? content.imdbId!);
      url.searchParams.set("type", content.type);
    } else {
      url.searchParams.delete("modal");
      url.searchParams.delete("type");
    }
    window.history.replaceState(window.history.state, "", url);
  };
  const modalContent = resolvedTmdbId
    ? {
        ...content,
        _id: makeContentId(content.type, resolvedTmdbId),
        tmdbId: resolvedTmdbId
      }
    : content;

  const handleBookmark = async (e: React.MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();
    if (!bookmarkContentId || !tmdbId) return;
    try {
      const snapshot: BookmarkSnapshot = {
        title: content.title,
        type: content.type,
        posterUrl: content.posterUrl,
        tmdbId,
        genre: content.genre,
        year: content.year,
        voteAverage: content.voteAverage,
        isAnime: content.genre?.some((genre) => genre.toLowerCase() === "animation")
      };
      await toggleBookmark(bookmarkContentId, snapshot);
      toast.success(isInBookmark ? "Removed from Bookmarks" : "Added to Bookmarks");
    } catch {
      toast.error("Failed to update bookmark");
    }
  };

  const handlePlay = (e: React.MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();
    const contentId = content.tmdbId ?? content.imdbId;
    if (content.anilistId) {
      void playContent(
        content.type === "tv" ? (content.seasonNumber ?? 1) : undefined,
        content.type === "tv" ? (content.episodeNumber ?? 1) : undefined,
        content.source,
        content.dub
      );
      return;
    }
    if (contentId) {
      onPlay?.(
        contentId,
        content.type === "tv" ? (content.seasonNumber ?? 1) : undefined,
        content.type === "tv" ? (content.episodeNumber ?? 1) : undefined,
        content.source,
        content.dub,
        content.type
      );
    }
  };

  const widthClass =
    layout === "grid"
      ? "w-full min-w-0"
      : size === "sm"
        ? "w-[38vw] min-w-[130px] max-w-[160px] sm:w-[160px]"
        : size === "lg"
          ? "w-[56vw] min-w-[200px] max-w-[280px] sm:w-[240px] lg:w-[280px]"
          : "w-[42vw] min-w-[148px] max-w-[215px] sm:w-[185px] lg:w-[215px]";

  const hasProgress = content.progress !== undefined && content.progress > 0;
  const score = content.voteAverage;
  const hoverActive = hovered && !suppressHoverEffects;
  const cardActionVisibility = hoverActive
    ? "opacity-100"
    : suppressHoverEffects
      ? "opacity-0"
      : "opacity-0 group-hover/card:opacity-100 group-focus-within/card:opacity-100";

  return (
    <>
      <div
        data-fishy-content-card
        className={`group/card isolate relative ${layout === "rail" ? "snap-start shrink-0" : ""} ${widthClass} cursor-pointer select-none`}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          handleModalChange(true);
        }}
        tabIndex={0}
        role="button"
        aria-haspopup="dialog"
        aria-keyshortcuts="Enter Space"
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget) return;
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            handleModalChange(true);
          }
        }}
        aria-label={content.year ? `${content.title} (${content.year})` : content.title}
      >
        <div
          className={`relative aspect-2/3 overflow-hidden rounded-lg bg-card transition-[transform,box-shadow] duration-300 ${
            hoverActive ? "md:z-20 md:scale-[1.025] md:shadow-xl md:shadow-background/70" : ""
          }`}
        >
          {imgError ? (
            <div className="flex h-full w-full items-center justify-center bg-muted px-3 text-center">
              <span className="line-clamp-3 text-xs font-medium text-muted-foreground">
                {content.title}
              </span>
            </div>
          ) : (
            <img
              src={content.posterUrl}
              alt={content.title}
              className="w-full h-full object-cover"
              loading="lazy"
              decoding="async"
              onError={() => setImgError(true)}
            />
          )}

          <div className="absolute top-0 left-0 right-0 flex items-start justify-between p-2">
            {content.new && !hoverActive && (
              <Badge className="h-7 rounded-md bg-primary px-2.5 text-xs font-bold text-primary-foreground shadow-sm">
                NEW
              </Badge>
            )}
            {content.type === "tv" &&
              content.seasonNumber &&
              content.episodeNumber &&
              !hoverActive && (
                <Badge
                  variant="secondary"
                  className="ml-auto h-7 rounded-md bg-background/90 px-2.5 text-xs font-bold text-foreground shadow-sm"
                >
                  S{content.seasonNumber}·E{content.episodeNumber}
                </Badge>
              )}
          </div>

          {hasProgress && !hoverActive && (
            <div className="absolute bottom-0 left-0 right-0 h-1 bg-background/60">
              <div
                className="h-full bg-primary"
                style={{ width: `${Math.min(100, content.progress!)}%` }}
              />
            </div>
          )}

          <div
            className={`absolute inset-0 hidden bg-linear-to-t from-background via-background/65 to-transparent md:flex flex-col justify-end p-3 transition-opacity duration-200 ${cardActionVisibility}`}
          >
            <div className="space-y-2">
              <div className="flex items-center gap-2">
                <Button
                  size="icon"
                  className="h-9 w-9 shrink-0 rounded-lg bg-primary text-primary-foreground shadow-sm hover:bg-primary/90"
                  onClick={handlePlay}
                  aria-label={`Play ${content.title}`}
                >
                  <Play className="ml-0.5 h-4 w-4 fill-current" />
                </Button>
                {showBookmarkAction && bookmarkContentId && (
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-8 w-8 shrink-0 rounded-lg border-border/80 bg-background/70 hover:bg-accent"
                    onClick={handleBookmark}
                    aria-label={isInBookmark ? "Remove from list" : "Add to list"}
                  >
                    {isInBookmark ? (
                      <Check className="w-3.5 h-3.5 text-green-400" />
                    ) : (
                      <Plus className="w-3.5 h-3.5 text-white" />
                    )}
                  </Button>
                )}
                {score && score > 0 && (
                  <span className="ml-auto flex items-center gap-0.5 text-xs text-foreground/80">
                    <Star className="w-2.5 h-2.5 fill-yellow-400 text-yellow-400" />
                    {score.toFixed(1)}
                  </span>
                )}
              </div>

              <h3 className="truncate font-display text-sm font-semibold leading-tight text-foreground">
                {content.title}
              </h3>

              {hasProgress && (
                <div className="media-progress h-0.5">
                  <div
                    className="h-full bg-primary"
                    style={{ width: `${Math.min(100, content.progress!)}%` }}
                  />
                </div>
              )}
            </div>
          </div>
        </div>

        <div className="mt-2 space-y-2 md:hidden">
          <div>
            <h3 className="line-clamp-1 font-display text-sm font-semibold leading-tight text-foreground">
              {content.title}
            </h3>
            {score && score > 0 && (
              <span className="mt-0.5 flex items-center gap-1 text-[11px] text-muted-foreground">
                <Star className="h-2.5 w-2.5 fill-yellow-400 text-yellow-400" />
                {score.toFixed(1)}
              </span>
            )}
          </div>

          {showMobileActions && (
            <div className="flex items-center gap-2">
              <Button
                size="icon"
                className="flex h-11 w-11 items-center justify-center rounded-lg bg-primary text-primary-foreground hover:bg-primary/90"
                onClick={handlePlay}
                aria-label={`Play ${content.title}`}
              >
                <Play className="h-4 w-4 fill-current" />
              </Button>
              {showBookmarkAction && bookmarkContentId && (
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-11 w-11 rounded-lg border-border/70 bg-card/80 hover:bg-accent"
                  onClick={handleBookmark}
                  aria-label={isInBookmark ? "Remove from list" : "Add to list"}
                >
                  {isInBookmark ? (
                    <Check className="h-4 w-4 text-green-400" />
                  ) : (
                    <Plus className="h-4 w-4 text-white" />
                  )}
                </Button>
              )}
            </div>
          )}
        </div>
      </div>

      <ContentModal
        key={`${modalContent.type}:${modalContent.tmdbId ?? modalContent._id}`}
        content={modalContent}
        isOpen={showModal}
        onClose={() => handleModalChange(false)}
        onPlay={(id, season, episode, provider, dub, type) => {
          if (content.anilistId) {
            void playContent(season, episode, provider, dub, type ?? content.type);
            return;
          }
          onPlay?.(id, season, episode, provider, dub, type);
        }}
      />
    </>
  );
}
