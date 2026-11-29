import type { ContentSort } from "@/features/catalog/queries/useContent";
import type { ProviderKey } from "@fishy/providers/streaming";
import type { FishyThemeRadius, FishyThemeAccent } from "@fishy/ui";

export type ThemePreference = "dark" | "light";
export type AnimeLanguagePreference = "sub" | "dub";
export type ContentLanguagePreference = "en-US" | "ja-JP";
export type BookmarkSort = "recently" | "oldest" | "title-az" | "title-za";
export type BookmarkView = "grid" | "list";
export type EpisodeListLayout = "auto" | "grid" | "list";

export interface SortOption {
  label: string;
  value: ContentSort;
}

export interface AppSettings {
  theme: ThemePreference;
  radius: FishyThemeRadius;
  accent: FishyThemeAccent;
  defaultMovieSort: ContentSort;
  defaultTVSort: ContentSort;
  bookmarkSort: BookmarkSort;
  bookmarkView: BookmarkView;
  defaultProvider: ProviderKey | "auto";
  autoPlayHeroTrailer: boolean;
  heroTrailerMuted: boolean;
  showContinueWatchingRow: boolean;
  defaultAnimeLanguage: AnimeLanguagePreference;
  showEpisodeRatings: boolean;
  showFillerEpisodes: boolean;
  devMode: boolean;
  autoplayVideo: boolean;
  autoplayNextEpisode: boolean;
  autoSkipIntro: boolean;
  pauseWatchHistory: boolean;
  episodeListLayout: EpisodeListLayout;
  completionThreshold: number;
  contentLanguage: ContentLanguagePreference;
  autoSyncAnimeProgress: boolean;
}

export const MOVIE_SORT_OPTIONS: SortOption[] = [
  { label: "Trending", value: "trending" },
  { label: "Popular", value: "popular" },
  { label: "New Releases", value: "new" },
  { label: "Top Rated", value: "rating" },
  { label: "Year", value: "year" }
];

export const TV_SORT_OPTIONS: SortOption[] = [
  { label: "Trending", value: "trending" },
  { label: "Popular", value: "popular" },
  { label: "Now Airing", value: "new" },
  { label: "Top Rated", value: "rating" },
  { label: "Year", value: "year" }
];

export const DEFAULT_APP_SETTINGS: AppSettings = {
  theme: "dark",
  radius: "rounded",
  accent: "cyan",
  defaultMovieSort: "popular",
  defaultTVSort: "popular",
  bookmarkSort: "recently",
  bookmarkView: "grid",
  defaultProvider: "auto",
  autoPlayHeroTrailer: false,
  heroTrailerMuted: true,
  showContinueWatchingRow: true,
  defaultAnimeLanguage: "dub",
  showEpisodeRatings: false,
  showFillerEpisodes: true,
  devMode: false,
  autoplayVideo: false,
  autoplayNextEpisode: false,
  autoSkipIntro: false,
  pauseWatchHistory: false,
  episodeListLayout: "auto",
  completionThreshold: 80,
  contentLanguage: "en-US",
  autoSyncAnimeProgress: true
};
