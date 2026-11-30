import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { NavigateFunction, URLSearchParamsInit } from "react-router-dom";
import { calculateProgress } from "@fishy/providers/playback";
import {
  createProviderEmbedUrl,
  type ProviderCatalogEntry,
  type StreamSource
} from "@fishy/providers/streaming";
import type { MediaType as ProviderContentType } from "@fishy/providers/metadata";
import {
  isAnimeProviderContent,
  normalizePlaybackProgressSample,
  shouldStorePlaybackProgressSample
} from "@fishy/providers/playback";
import type { ProviderGroupedSources } from "@fishy/providers/streaming";
import type { AppSettings } from "@/shared/config/appSettings";
import { logProviderInfo, logProviderWarning } from "./model/providerDiagnostics";
import type { ContentPlayback } from "@content/contentMetadata";
import type { ProgressState, useUpdateProgress } from "@/features/library/useWatchProgress";
import { providerSourceResolver } from "@fishy/providers/playback";
import {
  getPlaybackPlayer,
  getPlaybackProvider,
  getPlaybackServer,
  getEffectiveAnimeDub,
  isPlaybackAuto,
  readPlaybackRouteParams,
  setAnimeDubSearchParam,
  setPlaybackContentParams,
  setPlaybackProviderParams
} from "./model/playbackUrl";
import {
  clampProgress,
  isMatchingEpisodeProgress,
  pickResumePositionSeconds
} from "./model/playbackState";

type UpdateProgress = ReturnType<typeof useUpdateProgress>;
export type ProviderIdType = "anilist" | "mal";

export interface PlaybackEvent {
  event: "timeupdate" | "play" | "pause" | "ended" | "seeked" | "playerstatus";
  currentTime?: number;
  duration?: number;
  progress?: number;
  completed?: boolean;
}

export interface PlaybackTarget {
  season: number;
  episode: number;
}

export interface PlaybackSeasonMeta {
  seasonNumber: number;
  name?: string;
  airDate?: string;
  episodeCount?: number;
  anilistId?: string;
  anilistEpisodeMappings?: Array<{
    episodeNumber: number;
    anilistId: string;
    anilistEpisodeNumber: number;
  }>;
}

export interface PlaybackSession {
  target: PlaybackTarget;
  loadedTarget: PlaybackTarget;
  sources: StreamSource[];
  selectedSource?: StreamSource;
  selectedProvider?: ProviderCatalogEntry;
  groupedSources: ProviderGroupedSources[];
  loading: boolean;
  error: string | null;
  isDub: boolean;
  showDubToggle: boolean;
  resumePositionSeconds: number;
  embedUrl: string;
  iframeSrcDoc?: string;
  canTryNextSource: boolean;
  currentProgress: number;
  reportPlaybackEvent(event: PlaybackEvent): void;
  setSourceByUrl(
    url: string,
    params?: URLSearchParams,
    providerParams?: Record<string, boolean | string | number>,
    resumePositionOverride?: number
  ): Promise<void>;
  setDub(enabled: boolean): void;
  providerIdType: ProviderIdType;
  setProviderIdType(idType: ProviderIdType): void;
  goToEpisode(target: PlaybackTarget): void;
  getEpisodeEmbedUrl(target: PlaybackTarget): Promise<string | null>;
  retry(): void;
  tryNextSource(reason?: string): boolean;
}

export interface UsePlaybackSessionArgs {
  content: ContentPlayback;
  initialSeason?: number;
  initialEpisode?: number;
  settings: AppSettings;
  watchState?: ProgressState;
  currentSeasonData?: PlaybackSeasonMeta | null;
  waitingForAnimeSeasonMetadata?: boolean;
  searchParams: URLSearchParams;
  setSearchParams: (nextInit: URLSearchParamsInit, options?: { replace?: boolean }) => void;
  navigate: NavigateFunction;
  lastSyncedPositionRef: { current: number };
  updateProgress: UpdateProgress;
}

export { getEffectiveAnimeDub, setAnimeDubSearchParam } from "./model/playbackUrl";

export function usePlaybackSession({
  content,
  initialSeason,
  initialEpisode,
  settings,
  watchState,
  currentSeasonData,
  waitingForAnimeSeasonMetadata = false,
  searchParams,
  setSearchParams,
  navigate,
  lastSyncedPositionRef,
  updateProgress
}: UsePlaybackSessionArgs): PlaybackSession {
  const animeContent = isAnimeProviderContent(content);
  const [sources, setSources] = useState<StreamSource[]>([]);
  const [selectedSourceUrl, setSelectedSourceUrl] = useState("");
  const [selectedProviderParams, setSelectedProviderParams] = useState<
    Record<string, boolean | string | number> | undefined
  >();
  const [providerIdType, setProviderIdTypeState] = useState<ProviderIdType>("anilist");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const lastSourceLoadKeyRef = useRef<string | null>(null);
  const sourceRequestIdRef = useRef(0);
  const selectedSourceUrlRef = useRef("");
  const failedSourceUrlsRef = useRef(new Set<string>());
  const selectedSourceKeyRef = useRef<string | undefined>(undefined);
  const selectedServerIdRef = useRef<string | undefined>(undefined);
  const fallbackSourcesSeededRef = useRef(false);
  const loadedTargetRef = useRef<PlaybackTarget>({ season: 1, episode: 1 });
  const targetRef = useRef<PlaybackTarget>({
    season: initialSeason ?? 1,
    episode: initialEpisode ?? 1
  });
  const [target, setTarget] = useState<PlaybackTarget>({
    season: initialSeason ?? 1,
    episode: initialEpisode ?? 1
  });
  useEffect(() => {
    failedSourceUrlsRef.current.clear();
  }, [content._id, target.season, target.episode]);
  const [loadedTarget, setLoadedTarget] = useState<PlaybackTarget>({ season: 1, episode: 1 });
  const [resumePositionSeconds, setResumePositionSeconds] = useState(0);
  const [currentProgress, setCurrentProgress] = useState(0);
  const lastStoredProgressSampleRef = useRef<
    ReturnType<typeof normalizePlaybackProgressSample> | undefined
  >(undefined);
  const playbackSyncInFlightRef = useRef(false);
  const prefersDub = settings.defaultAnimeLanguage === "dub";
  const isDub = animeContent ? getEffectiveAnimeDub(searchParams, prefersDub) : false;

  useEffect(() => {
    if (!animeContent || !prefersDub || readPlaybackRouteParams(searchParams).dub !== undefined)
      return;

    const params = new URLSearchParams(searchParams);
    setAnimeDubSearchParam(params, true, prefersDub);
    setSearchParams(params, { replace: true });
  }, [animeContent, prefersDub, searchParams, setSearchParams]);

  useEffect(() => {
    sourceRequestIdRef.current += 1;
    const next = { season: initialSeason ?? 1, episode: initialEpisode ?? 1 };
    targetRef.current = next;
    loadedTargetRef.current = next;
    setTarget(next);
    setLoadedTarget(next);
    setSources([]);
    setSelectedSourceUrl("");
    selectedSourceUrlRef.current = "";
    selectedSourceKeyRef.current = undefined;
    selectedServerIdRef.current = undefined;
    fallbackSourcesSeededRef.current = false;
    setLoading(true);
    setError(null);
    setResumePositionSeconds(0);
    setCurrentProgress(0);
    lastStoredProgressSampleRef.current = undefined;
  }, [content._id]);

  useEffect(() => {
    const next = { season: initialSeason ?? 1, episode: initialEpisode ?? 1 };
    if (targetRef.current.season === next.season && targetRef.current.episode === next.episode) {
      return;
    }

    targetRef.current = next;
    setTarget(next);
    setSources([]);
    setSelectedSourceUrl("");
    selectedSourceUrlRef.current = "";
    fallbackSourcesSeededRef.current = false;
    setLoading(true);
    setError(null);
    setResumePositionSeconds(0);
    setCurrentProgress(0);
    lastStoredProgressSampleRef.current = undefined;
  }, [initialSeason, initialEpisode]);

  useEffect(() => {
    if (
      !watchState ||
      !isMatchingEpisodeProgress(content, watchState, target.season, target.episode)
    ) {
      setCurrentProgress(0);
      return;
    }
    setCurrentProgress(clampProgress(watchState.progress));
  }, [content, target.episode, target.season, watchState]);

  const loadSources = useCallback(
    async (reason: string) => {
      const { season, episode } = targetRef.current;
      const hasMismatchedSeasonData =
        animeContent &&
        content.type === "tv" &&
        currentSeasonData !== undefined &&
        currentSeasonData !== null &&
        currentSeasonData.seasonNumber !== season;

      if (!content.imdbId && !content.tmdbId && !content.anilistId) {
        setError("No video ID available for this content");
        setLoading(false);
        return;
      }

      if (
        content.type === "tv" &&
        !animeContent &&
        season === 1 &&
        !fallbackSourcesSeededRef.current
      ) {
        const fallback = providerSourceResolver.buildTvFallbackSources({
          imdbId: content.imdbId ?? undefined,
          tmdbId: content.tmdbId ?? undefined,
          season,
          episode
        });
        const requestedServer = getPlaybackServer(searchParams);
        const providerPreference = getPlaybackProvider(searchParams);
        const requestedFallback =
          providerPreference && providerPreference !== "auto"
            ? fallback.find(
                (source) =>
                  source.key === providerPreference &&
                  (!requestedServer || source.server.id === requestedServer)
              )
            : undefined;
        const rememberedFallback = fallback.find(
          (source) =>
            source.key === selectedSourceKeyRef.current &&
            source.server.id === selectedServerIdRef.current
        );
        const hasUnresolvedRequestedSource =
          !!providerPreference &&
          providerPreference !== "auto" &&
          !requestedFallback &&
          !rememberedFallback;
        const fallbackSelection = hasUnresolvedRequestedSource
          ? undefined
          : (requestedFallback ??
            rememberedFallback ??
            providerSourceResolver.pickSource(fallback, {
              defaultProvider: providerPreference ?? settings.defaultProvider
            }) ??
            fallback[0]);
        fallbackSourcesSeededRef.current = true;
        setSources(fallback);
        if (fallbackSelection) {
          selectedSourceUrlRef.current = fallbackSelection.url;
          selectedSourceKeyRef.current = fallbackSelection.key;
          selectedServerIdRef.current = fallbackSelection.server.id;
          setSelectedSourceUrl(fallbackSelection.url);
        }
      }

      if (waitingForAnimeSeasonMetadata || hasMismatchedSeasonData) return;

      const requestId = ++sourceRequestIdRef.current;
      const startedAt = Date.now();
      setLoading(true);
      setError(null);
      let seededFallback = false;

      try {
        const targetSeasonData =
          currentSeasonData?.seasonNumber === season ? currentSeasonData : undefined;

        seededFallback = content.type === "tv" && fallbackSourcesSeededRef.current;

        const fetched =
          content.type === "tv"
            ? await providerSourceResolver.buildTvSources({
                imdbId: content.imdbId ?? undefined,
                tmdbId: content.tmdbId ?? undefined,
                anilistId:
                  targetSeasonData?.anilistId ??
                  (season === 1 ? content.anilistId : undefined) ??
                  undefined,
                anilistEpisodeMappings: targetSeasonData?.anilistEpisodeMappings,
                providerIdType,
                isAnime: animeContent,
                title: content.title,
                seasonTitle: targetSeasonData?.name,
                year:
                  providerSourceResolver.getSeasonYear(targetSeasonData?.airDate) ?? content.year,
                season,
                episode,
                dub: animeContent
                  ? isDub || (readPlaybackRouteParams(searchParams).dub === undefined && prefersDub)
                  : undefined
              })
            : await providerSourceResolver.buildMovieSources({
                imdbId: content.imdbId ?? undefined,
                tmdbId: content.tmdbId ?? undefined,
                isAnime: animeContent,
                anilistId: content.anilistId ?? undefined,
                providerIdType,
                title: content.title,
                year: content.year,
                dub: animeContent ? isDub : undefined
              });

        if (requestId !== sourceRequestIdRef.current) return;
        if (!fetched.length) {
          if (!seededFallback) {
            setSources([]);
            setSelectedSourceUrl("");
            setError("No streaming sources found for this content");
          }
          return;
        }

        const requestedServer = getPlaybackServer(searchParams);
        const providerPreference = getPlaybackProvider(searchParams);
        const requested =
          providerPreference && providerPreference !== "auto"
            ? fetched.find(
                (source) =>
                  source.key === providerPreference &&
                  (!requestedServer || source.server.id === requestedServer)
              )
            : undefined;
        const selected =
          requested ??
          providerSourceResolver.pickSource(fetched, {
            defaultProvider: providerPreference ?? settings.defaultProvider
          }) ??
          fetched[0];

        loadedTargetRef.current = { season, episode };
        setLoadedTarget({ season, episode });
        setSources(fetched);
        setResumePositionSeconds(
          pickResumePositionSeconds(
            content,
            watchState,
            lastSyncedPositionRef.current,
            season,
            episode
          )
        );
        setSelectedSourceUrl((current) => {
          const next = fetched.some((source) => source.url === current)
            ? current
            : (fetched.find(
                (source) =>
                  source.key === selectedSourceKeyRef.current &&
                  source.server.id === selectedServerIdRef.current
              )?.url ??
              selected?.url ??
              "");
          selectedSourceUrlRef.current = next;
          const nextSource = fetched.find((source) => source.url === next);
          selectedSourceKeyRef.current = nextSource?.key;
          selectedServerIdRef.current = nextSource?.server.id;
          return next;
        });
        logProviderInfo({
          contentType: content.type,
          source: selected,
          message: reason,
          startedAt,
          endedAt: Date.now()
        });
      } catch (err) {
        if (requestId !== sourceRequestIdRef.current) return;
        const message = err instanceof Error ? err.message : String(err);
        if (!seededFallback) {
          setError(`Failed to load streaming sources: ${message}`);
        }
        logProviderWarning({
          contentType: content.type,
          message,
          startedAt,
          endedAt: Date.now()
        });
      } finally {
        if (requestId === sourceRequestIdRef.current) setLoading(false);
      }
    },
    [
      animeContent,
      content,
      currentSeasonData?.airDate,
      currentSeasonData?.anilistEpisodeMappings,
      currentSeasonData?.anilistId,
      currentSeasonData?.name,
      currentSeasonData?.seasonNumber,
      isDub,
      lastSyncedPositionRef,
      prefersDub,
      searchParams,
      settings.defaultProvider,
      providerIdType,
      waitingForAnimeSeasonMetadata,
      watchState
    ]
  );

  const sourceLoadKey = JSON.stringify([
    content._id,
    content.tmdbId,
    content.imdbId,
    content.title,
    content.year,
    target.season,
    target.episode,
    currentSeasonData?.seasonNumber,
    currentSeasonData?.anilistId,
    currentSeasonData?.anilistEpisodeMappings?.find(
      (mapping) => mapping.episodeNumber === target.episode
    ),
    providerIdType,
    isDub,
    searchParams.toString(),
    reloadKey
  ]);

  useEffect(() => {
    if (
      error ||
      waitingForAnimeSeasonMetadata ||
      (sources.length > 0 && !loading) ||
      lastSourceLoadKeyRef.current === sourceLoadKey
    ) {
      return;
    }
    lastSourceLoadKeyRef.current = sourceLoadKey;
    void loadSources("load sources");
  }, [error, loadSources, loading, sourceLoadKey, sources.length, waitingForAnimeSeasonMetadata]);

  const selectedSource = sources.find((source) => source.url === selectedSourceUrl);
  const selectedProvider = selectedSource
    ? providerSourceResolver.getProvider(selectedSource.key)
    : undefined;
  const groupedSources = useMemo(() => providerSourceResolver.groupSources(sources), [sources]);
  const showDubToggle = animeContent && !!selectedProvider?.dubSupport;
  const iframeReferrerPolicy = selectedProvider?.referrerPolicy ?? "no-referrer-when-downgrade";

  const embedUrl = useMemo(() => {
    if (!selectedSource) return "";
    return createProviderEmbedUrl({
      sourceUrl: selectedSource.url,
      provider: selectedProvider,
      providerParams: selectedProviderParams,
      contentType: content.type as ProviderContentType,
      resumePositionSeconds,
      watchCompleted: watchState?.completed ?? false,
      baseUrl: window.location.origin
    });
  }, [
    content.type,
    resumePositionSeconds,
    selectedProvider,
    selectedSource,
    selectedProviderParams,
    watchState?.completed
  ]);

  const iframeSrcDoc =
    iframeReferrerPolicy === "no-referrer" && embedUrl
      ? `<!doctype html><html><head><meta name="referrer" content="no-referrer"></head><body><script>location.replace(${JSON.stringify(embedUrl)})<\/script></body></html>`
      : undefined;

  const getEpisodeEmbedUrl = useCallback(
    async (target: PlaybackTarget): Promise<string | null> => {
      if (content.type !== "tv" || !selectedSource) return null;

      const targetSeasonData =
        currentSeasonData?.seasonNumber === target.season ? currentSeasonData : undefined;
      const fetched = await providerSourceResolver.buildTvSources({
        imdbId: content.imdbId ?? undefined,
        tmdbId: content.tmdbId ?? undefined,
        anilistId:
          targetSeasonData?.anilistId ??
          (target.season === 1 ? content.anilistId : undefined) ??
          undefined,
        anilistEpisodeMappings: targetSeasonData?.anilistEpisodeMappings,
        providerIdType,
        isAnime: animeContent,
        title: content.title,
        seasonTitle: targetSeasonData?.name,
        year: providerSourceResolver.getSeasonYear(targetSeasonData?.airDate) ?? content.year,
        season: target.season,
        episode: target.episode,
        dub: animeContent ? isDub : undefined
      });
      const source =
        fetched.find(
          (candidate) =>
            candidate.key === selectedSource.key && candidate.server.id === selectedSource.server.id
        ) ?? fetched[0];
      if (!source) return null;

      return createProviderEmbedUrl({
        sourceUrl: source.url,
        provider: providerSourceResolver.getProvider(source.key),
        providerParams: selectedProviderParams,
        contentType: content.type as ProviderContentType,
        baseUrl: window.location.origin
      });
    },
    [
      animeContent,
      content,
      currentSeasonData,
      isDub,
      providerIdType,
      selectedProviderParams,
      selectedSource
    ]
  );

  const setSourceByUrl = useCallback(
    async (
      nextUrl: string,
      params?: URLSearchParams,
      providerParams?: Record<string, boolean | string | number>,
      resumePositionOverride?: number
    ) => {
      const nextSource = sources.find((source) => source.url === nextUrl);
      if (!nextSource) return;

      const nextSearchParams = params
        ? new URLSearchParams(params)
        : new URLSearchParams(searchParams);
      setPlaybackContentParams(nextSearchParams, { type: content.type });
      const isAuto = isPlaybackAuto(nextSearchParams, settings.defaultProvider);
      setPlaybackProviderParams(nextSearchParams, {
        provider: isAuto ? "auto" : nextSource.key,
        server: nextSource.server.id,
        player: getPlaybackPlayer(nextSearchParams)
      });
      navigate({ search: nextSearchParams.toString() }, { replace: true });
      setResumePositionSeconds(
        Math.max(
          pickResumePositionSeconds(
            content,
            watchState,
            lastSyncedPositionRef.current,
            targetRef.current.season,
            targetRef.current.episode
          ),
          Number.isFinite(resumePositionOverride) ? Math.floor(resumePositionOverride ?? 0) : 0
        )
      );
      setSelectedSourceUrl(nextUrl);
      setSelectedProviderParams(providerParams);
      selectedSourceUrlRef.current = nextUrl;
      selectedSourceKeyRef.current = nextSource.key;
      selectedServerIdRef.current = nextSource.server.id;
      failedSourceUrlsRef.current.clear();
      logProviderInfo({
        contentType: content.type,
        source: nextSource,
        message: "source selected"
      });
    },
    [
      content,
      lastSyncedPositionRef,
      navigate,
      searchParams,
      settings.defaultProvider,
      sources,
      watchState
    ]
  );

  const setDub = useCallback(
    (newIsDub: boolean) => {
      if (newIsDub === isDub) return;
      const params = new URLSearchParams(searchParams);
      setAnimeDubSearchParam(params, newIsDub, prefersDub);
      setSearchParams(params, { replace: true });
      sourceRequestIdRef.current += 1;
      setSources([]);
      setSelectedSourceUrl("");
      selectedSourceUrlRef.current = "";
      selectedServerIdRef.current = undefined;
      fallbackSourcesSeededRef.current = false;
      setLoading(true);
      setError(null);
    },
    [isDub, prefersDub, searchParams, setSearchParams]
  );

  const setProviderIdType = useCallback((idType: ProviderIdType) => {
    setProviderIdTypeState(idType);
    setSelectedProviderParams(undefined);
    sourceRequestIdRef.current += 1;
    setSources([]);
    setSelectedSourceUrl("");
    selectedSourceUrlRef.current = "";
    selectedServerIdRef.current = undefined;
    fallbackSourcesSeededRef.current = false;
    setLoading(true);
    setError(null);
  }, []);

  const goToEpisode = useCallback(
    (next: PlaybackTarget) => {
      targetRef.current = next;
      setTarget(next);
      setResumePositionSeconds(0);
      setCurrentProgress(0);
      lastStoredProgressSampleRef.current = undefined;
      const params = new URLSearchParams(searchParams);
      setPlaybackContentParams(params, {
        type: content.type,
        season: next.season,
        episode: next.episode,
        dub: isDub ? true : undefined
      });
      navigate({ search: params.toString() }, { replace: true });
      sourceRequestIdRef.current += 1;
      setSources([]);
      setSelectedSourceUrl("");
      selectedSourceUrlRef.current = "";
      selectedServerIdRef.current = undefined;
      fallbackSourcesSeededRef.current = false;
      setLoading(true);
      setError(null);
    },
    [content.type, isDub, navigate, searchParams]
  );

  const retry = useCallback(() => {
    setError(null);
    setLoading(true);
    setSources([]);
    selectedSourceUrlRef.current = "";
    fallbackSourcesSeededRef.current = false;
    setReloadKey((value) => value + 1);
  }, []);

  const tryNextSource = useCallback(
    (reason = "manual fallback") => {
      if (!selectedSource) return false;
      failedSourceUrlsRef.current.add(selectedSource.url);
      const next = sources.find(
        (source) =>
          source.url !== selectedSource.url && !failedSourceUrlsRef.current.has(source.url)
      );
      if (!next) return false;

      const params = new URLSearchParams(searchParams);
      const isAuto = isPlaybackAuto(params, settings.defaultProvider);
      setPlaybackProviderParams(params, {
        provider: isAuto ? "auto" : next.key,
        server: next.server.id,
        player: getPlaybackPlayer(params)
      });
      setSearchParams(params, { replace: true });
      setSelectedSourceUrl(next.url);
      selectedSourceUrlRef.current = next.url;
      selectedSourceKeyRef.current = next.key;
      selectedServerIdRef.current = next.server.id;
      logProviderWarning({
        contentType: content.type,
        source: selectedSource,
        fallbackAttempt: failedSourceUrlsRef.current.size,
        message: reason
      });
      return true;
    },
    [content.type, searchParams, selectedSource, setSearchParams, settings.defaultProvider, sources]
  );

  const canTryNextSource = sources.some((source) => source.url !== selectedSourceUrl);

  const reportPlaybackEvent = useCallback(
    ({ event, currentTime, duration, progress, completed }: PlaybackEvent) => {
      const previousSample = lastStoredProgressSampleRef.current;
      const resolvedDuration = duration ?? previousSample?.duration ?? 0;
      const ended = completed || event === "ended";
      const resolvedCurrentTime =
        currentTime ??
        (ended && resolvedDuration > 0
          ? resolvedDuration
          : progress !== undefined && resolvedDuration > 0
            ? (clampProgress(progress) / 100) * resolvedDuration
            : (previousSample?.currentTime ?? lastSyncedPositionRef.current));
      const nextProgress = clampProgress(
        progress ?? calculateProgress(resolvedCurrentTime, resolvedDuration)
      );
      setCurrentProgress(nextProgress);

      if (playbackSyncInFlightRef.current) return;

      const sample = normalizePlaybackProgressSample({
        event,
        currentTime: resolvedCurrentTime,
        duration: resolvedDuration,
        progress: nextProgress
      });
      if (!shouldStorePlaybackProgressSample(lastStoredProgressSampleRef.current, sample)) return;

      playbackSyncInFlightRef.current = true;
      updateProgress(
        content._id,
        nextProgress,
        completed ?? (event === "ended" || nextProgress >= settings.completionThreshold),
        sample.currentTime,
        sample.duration,
        content.type === "tv" ? targetRef.current.season : undefined,
        content.type === "tv" ? targetRef.current.episode : undefined,
        selectedSource?.name,
        animeContent ? isDub : undefined,
        {
          title: content.title,
          type: content.type,
          posterUrl: content.posterUrl ?? "",
          tmdbId: content.tmdbId ?? content._id.split(":").at(-1) ?? "",
          genre: content.genre,
          year: content.year,
          voteAverage: content.voteAverage
        }
      );
      lastSyncedPositionRef.current = sample.currentTime;
      lastStoredProgressSampleRef.current = sample;
      playbackSyncInFlightRef.current = false;
    },
    [
      animeContent,
      content,
      isDub,
      lastSyncedPositionRef,
      selectedSource,
      settings.completionThreshold,
      updateProgress
    ]
  );

  return {
    target,
    loadedTarget,
    sources,
    selectedSource,
    selectedProvider,
    groupedSources,
    loading,
    error,
    isDub,
    showDubToggle,
    resumePositionSeconds,
    embedUrl,
    iframeSrcDoc,
    canTryNextSource,
    currentProgress,
    reportPlaybackEvent,
    setSourceByUrl,
    setDub,
    providerIdType,
    setProviderIdType,
    goToEpisode,
    getEpisodeEmbedUrl,
    retry,
    tryNextSource
  };
}
