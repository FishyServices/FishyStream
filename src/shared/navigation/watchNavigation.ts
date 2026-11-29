import type { NavigateFunction } from "react-router-dom";
import type { ContentType } from "@content/contentMetadata";
import { buildPlaybackSearchParams } from "@/features/playback/model/playbackUrl";
import { trackPlaybackRequested } from "@/shared/analytics";

export type PlayHandler = (
  tmdbId: string,
  season?: number,
  episode?: number,
  provider?: string,
  dub?: boolean,
  type?: ContentType
) => void;

export interface WatchPathOptions {
  tmdbId?: string;
  anilistId?: string;
  title?: string;
  posterUrl?: string;
  year?: number;
  type?: ContentType;
  season?: number;
  episode?: number;
  provider?: string;
  dub?: boolean;
}

export function buildWatchPath({
  tmdbId,
  anilistId,
  title,
  posterUrl,
  year,
  type,
  season,
  episode,
  provider,
  dub
}: WatchPathOptions) {
  const params = buildPlaybackSearchParams({ type, season, episode, provider, dub });
  if (anilistId) params.set("anilist", anilistId);
  if (title) params.set("title", title);
  if (posterUrl) params.set("poster", posterUrl);
  if (year) params.set("year", String(year));

  const query = params.toString();
  const id = tmdbId ?? `anime-${anilistId ?? ""}`;
  return `/watch/${encodeURIComponent(id)}${query ? `?${query}` : ""}`;
}

export function createPlayHandler(
  navigate: NavigateFunction,
  defaultType?: ContentType
): PlayHandler {
  return (tmdbId, season, episode, provider, dub, type) => {
    trackPlaybackRequested(type);
    navigate(
      buildWatchPath({
        tmdbId,
        type: type ?? defaultType,
        season,
        episode,
        provider,
        dub
      })
    );
  };
}
