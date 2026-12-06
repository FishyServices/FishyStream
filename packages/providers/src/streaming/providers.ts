import {
  animeOnlyPaths,
  defineProvider,
  dubQueryPath,
  embedPaths,
  languageSegmentPath,
  plainPaths,
  STANDARD_EMBED_PLAYER_PARAMS,
  VIDCORE_PLAYER_PARAMS
} from "./define.js";
import type { AnimePath, ProviderCatalogEntry } from "./types.js";

const aniembedPath: AnimePath = (id, _season, episode, dub) =>
  `/e/${id}/${episode}?lang=${dub ? "dub" : "sub"}`;

const megaVidAniPath: AnimePath = (id, _season, episode, dub) =>
  `/ani/${id}/${episode}/${dub ? "dub" : "sub"}/source?axsv=loli`;
const megaVidMalPath: AnimePath = (id, _season, episode, dub) =>
  `/mal/${id}/${episode}/${dub ? "dub" : "sub"}/source?axsv=loli`;
const streamAniPath = languageSegmentPath("/stream/ani");
const streamMalPath = languageSegmentPath("/stream/mal");
const embedAniPath = languageSegmentPath("/embed/ani");
const embedMalPath = languageSegmentPath("/embed/mal");

const donghuaStreamAnimePath: AnimePath = (_id, season, episode, _dub, context) => {
  const title = context?.title?.trim();
  if (!title) return "/";
  const seasonTitle =
    /season\s*\d+/i.test(title) || season <= 1 ? title : `${title} Season ${season}`;
  const slug = seasonTitle
    .normalize("NFKD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-|-$/g, "");
  return `/${slug}-episode-${episode}-multiple-subtitles/`;
};

export const STREAM_PROVIDERS: readonly ProviderCatalogEntry[] = [
  defineProvider({
    key: "111movies",
    name: "111movies",
    category: "other",
    idType: "both",
    website: "https://111movies.net",
    canBeScraped: true,
    referrerPolicy: "no-referrer",
    ...plainPaths
  }),
  defineProvider({
    key: "2embed",
    name: "2Embed",
    category: "other",
    idType: "imdb",
    website: "https://www.2embed.cc",
    animeIdType: "anilist",
    dubSupport: true,
    referrerPolicy: "no-referrer",
    moviePath: (id) => `/embed/${id}`,
    tvPath: (id, season, episode) => `/embedtv/${id}&s=${season}&e=${episode}`,
    animePath: dubQueryPath("/embed/anime")
  }),
  defineProvider({
    key: "aniembed",
    name: "AniEmbed",
    category: "other",
    idType: "tmdb",
    website: "https://aniembed.se",
    animeOnly: true,
    animeIdType: "anilist",
    canBeScraped: true,
    dubSupport: true,
    params: {
      autoplay: { type: "boolean" },
      t: { type: "time" }
    },
    ...animeOnlyPaths(aniembedPath),
    animePath: aniembedPath
  }),
  defineProvider({
    key: "cinesrc",
    name: "CineSrc",
    category: "other",
    idType: "tmdb",
    website: "https://cinesrc.st",
    progress: {
      resumeParam: "time",
      controlApi: true,
      resumeMessage: { type: "cinesrc:command", command: "seek", args: true }
    },
    params: {
      seek: { type: "number" },
      autoplay: { type: "boolean", default: true },
      muted: { type: "boolean", default: false },
      color: { type: "hex" },
      controls: { type: "boolean", default: true },
      back: { type: "string" },
      autonext: { type: "boolean", default: false },
      autoskip: { type: "boolean", default: false },
      prioritize: { type: "boolean", default: false },
      lastserver: { type: "string" },
      t: { type: "time" },
      continueprompt: { type: "boolean", default: true },
      quality: { type: "string" },
      febbox: { type: "string" }
    },
    moviePath: (id) => `/embed/movie/${id}`,
    tvPath: (id, season, episode) => `/embed/tv/${id}?s=${season}&e=${episode}`
  }),
  defineProvider({
    key: "cinezo",
    name: "Cinezo",
    category: "other",
    idType: "tmdb",
    website: "https://player.cinezo.live",
    animeIdType: "anilist",
    dubSupport: true,
    canBeScraped: true,
    progress: { resumeParam: "startAt" },
    params: {
      primarycolor: { type: "hex" },
      secondarycolor: { type: "hex" },
      iconcolor: { type: "hex" },
      autoplay: { type: "boolean", default: true },
      poster: { type: "boolean", default: true },
      chromecast: { type: "boolean", default: true },
      servericon: { type: "boolean", default: true },
      setting: { type: "boolean", default: true },
      pip: { type: "boolean", default: true },
      font: { type: "string" },
      fontcolor: { type: "hex" },
      fontsize: { type: "number" },
      opacity: { type: "number" },
      logourl: { type: "string" },
      server: { type: "string" },
      nextButton: { type: "boolean" },
      autoNext: { type: "boolean" },
      download: { type: "boolean" },
      episodes: { type: "boolean" }
    },
    ...embedPaths,
    animePath: dubQueryPath("/embed/anime")
  }),
  defineProvider({
    key: "donghuastream",
    name: "DonghuaStream",
    category: "primary_anime",
    idType: "tmdb",
    website: "https://donghuastream.org",
    animeOnly: true,
    animeIdType: "anilist",
    canBeScraped: true,
    ...animeOnlyPaths(donghuaStreamAnimePath),
    animePath: donghuaStreamAnimePath
  }),
  defineProvider({
    key: "filmu",
    name: "Filmu",
    category: "primary_anime",
    idType: "tmdb",
    website: "https://embed.filmu.in",
    canBeScraped: true,
    animeIdType: "anilist",
    dubSupport: true,
    referrerPolicy: "no-referrer",
    ...embedPaths,
    animePath: dubQueryPath("/embed/anime")
  }),
  defineProvider({
    key: "megavid",
    name: "MegaVid",
    category: "other",
    idType: "tmdb",
    website: "https://megavid.buzz",
    animeOnly: true,
    animeIdType: "anilist",
    dubSupport: true,
    canBeScraped: true,
    progress: {},
    params: {
      color: { type: "hex" },
      autoplay: { type: "boolean" }
    },
    ...animeOnlyPaths(megaVidAniPath),
    animePath: megaVidAniPath,
    malAnimePath: megaVidMalPath
  }),
  defineProvider({
    key: "megaplay",
    name: "MegaPlay",
    category: "primary_anime",
    idType: "tmdb",
    website: "https://megaplay.buzz",
    animeOnly: true,
    animeIdType: "anilist",
    dubSupport: true,
    progress: {},
    canBeScraped: true,
    serverParam: "s",
    servers: [
      { id: "default", label: "Default" },
      { id: "bcdn", label: "BCDN", value: "bcdn" },
      { id: "tcdn", label: "TCDN", value: "tcdn" }
    ],
    ...animeOnlyPaths(streamAniPath, true),
    animePath: streamAniPath,
    malAnimePath: streamMalPath
  }),
  defineProvider({
    key: "zokoanime",
    name: "ZokoAnime",
    category: "other",
    idType: "tmdb",
    website: "https://zokoanime.video",
    animeOnly: true,
    animeIdType: "same",
    canBeScraped: true,
    dubSupport: true,
    progress: { resumeParam: "time" },
    params: {
      color: { type: "hex" },
      autoplay: { type: "boolean", default: true },
      muted: { type: "boolean", default: false },
      time: { type: "time" },
      resume: { type: "boolean", default: true },
      asi: { type: "boolean" },
      autonext: { type: "boolean", default: false }
    },
    ...animeOnlyPaths(streamMalPath),
    malAnimePath: streamMalPath
  }),
  defineProvider({
    key: "peachify",
    name: "Peachify",
    category: "primary",
    idType: "tmdb",
    website: "https://peachify.top",
    progress: { resumeParam: "startAt" },
    referrerPolicy: "no-referrer",
    params: {
      server: { type: "string" },
      dub: { type: "string" },
      sub: { type: "string" },
      startAt: { type: "time" },
      autoNext: { type: "number", default: 1 },
      showNextBtn: { type: "boolean", default: true },
      autoPlay: { type: "boolean", default: true },
      pip: { type: "string" },
      cast: { type: "string" },
      fullscreen: { type: "string" },
      volume: { type: "string" },
      servers: { type: "string" },
      captions: { type: "string" },
      quality: { type: "string" }
    },
    ...embedPaths
  }),
  defineProvider({
    key: "tryembed",
    name: "TryEmbed",
    category: "primary_anime",
    idType: "tmdb",
    website: "https://tryembed.us.cc",
    animeIdType: "anilist",
    dubSupport: true,
    progress: { resumeParam: "startAt" },
    referrerPolicy: "no-referrer",
    params: {
      autoplay: { type: "boolean", default: true },
      autoSkip: { type: "boolean", default: false },
      autoNext: { type: "boolean", default: false },
      "lang-type": { type: "boolean", default: false },
      startAt: { type: "time" },
      opensubs: { type: "string" }
    },
    ...embedPaths,
    animePath: languageSegmentPath("/embed/anime")
  }),
  defineProvider({
    key: "vaplayer",
    name: "Vaplayer",
    category: "other",
    idType: "both",
    website: "https://vaplayer.ru",
    params: {
      primaryColor: { type: "hex" },
      color: { type: "hex" },
      title: { type: "string" },
      poster: { type: "string" },
      showTitle: { type: "boolean", default: true },
      autoplay: { type: "number", default: 0 },
      startAt: { type: "time" },
      resumeAt: { type: "time" },
      sub_url: { type: "string" },
      sub_file: { type: "string" },
      sub_label: { type: "string" },
      sub_lang: { type: "string" },
      sub_default: { type: "boolean", default: false },
      ds_lang: { type: "string" },
      lang: { type: "string" },
      controls: { type: "boolean", default: true },
      overlay: { type: "boolean", default: true },
      thumbnails: { type: "string" }
    },
    ...embedPaths
  }),
  defineProvider({
    key: "vidcore",
    name: "VidCore",
    category: "primary",
    idType: "both",
    website: "https://vidcore.io",
    progress: { controlApi: true },
    params: VIDCORE_PLAYER_PARAMS,
    ...plainPaths
  }),
  defineProvider({
    key: "vidbolt",
    name: "VidBolt",
    category: "other",
    idType: "tmdb",
    website: "https://vidbolt.xyz",
    canBeScraped: true,
    animeIdType: "anilist",
    dubSupport: true,
    ...plainPaths,
    animePath: dubQueryPath("/anime")
  }),
  defineProvider({
    key: "videasy",
    name: "VidEasy",
    category: "other",
    idType: "tmdb",
    website: "https://player.videasy.net",
    animeIdType: "anilist",
    progress: { resumeParam: "progress" },
    referrerPolicy: "no-referrer",
    params: {
      color: { type: "hex" },
      progress: { type: "time" },
      nextEpisode: { type: "boolean", default: false },
      episodeSelector: { type: "boolean", default: false },
      autoplayNextEpisode: { type: "boolean", default: false },
      overlay: { type: "boolean", default: true }
    },
    ...plainPaths,
    animePath: (id, _season, episode) => `/anime/${id}/${episode}`
  }),
  defineProvider({
    key: "vidfast",
    name: "VidFast",
    category: "other",
    idType: "both",
    website: "https://vidfast.pro",
    origins: [
      "https://vidfast.pro",
      "https://vidfast.in",
      "https://vidfast.io",
      "https://vidfast.me",
      "https://vidfast.net",
      "https://vidfast.pm",
      "https://vidfast.vc",
      "https://vidfast.bz",
      "https://vidfast.xyz"
    ],
    progress: {
      resumeParam: "startAt",
      controlApi: true,
      forceStartPosition: true,
      resumeMessage: { command: "seek", timeField: "time" }
    },
    referrerPolicy: "no-referrer",
    params: STANDARD_EMBED_PLAYER_PARAMS,
    ...plainPaths
  }),
  defineProvider({
    key: "vidhawk",
    name: "VidHawk",
    category: "other",
    idType: "tmdb",
    website: "https://vidhawk.buzz",
    animeOnly: true,
    animeIdType: "anilist",
    dubSupport: true,
    progress: { resumeParam: "startAt" },
    serverParam: "server",
    servers: [
      { id: "flow", label: "Flow" },
      { id: "zuri", label: "Zuri", value: "zuri" }
    ],
    params: {
      startAt: { type: "time" },
      progress: { type: "time" },
      autoskipIntro: { type: "boolean", default: true },
      autoskipOutro: { type: "boolean", default: true }
    },
    ...animeOnlyPaths(embedAniPath),
    animePath: embedAniPath,
    malAnimePath: embedMalPath
  }),
  defineProvider({
    key: "vidlove",
    name: "VidLove",
    category: "other",
    idType: "tmdb",
    website: "https://player.vidlove.cc",
    canBeScraped: true,
    progress: { controlApi: true, resumeMessage: { type: "SET_TIME", timeField: "time" } },
    referrerPolicy: "no-referrer",
    params: {
      primarycolor: { type: "hex" },
      secondarycolor: { type: "hex" },
      iconcolor: { type: "hex" },
      autoplay: { type: "boolean" },
      poster: { type: "boolean" },
      chromecast: { type: "boolean" },
      servericon: { type: "boolean" },
      setting: { type: "boolean" },
      pip: { type: "boolean" },
      font: { type: "string" },
      fontcolor: { type: "hex" },
      fontsize: { type: "number" },
      opacity: { type: "number" },
      logourl: { type: "string" },
      server: { type: "string" }
    },
    ...embedPaths
  }),
  defineProvider({
    key: "vidy",
    name: "Vidy",
    category: "other",
    idType: "tmdb",
    website: "https://www.vidy.st",
    canBeScraped: true,
    animeIdType: "anilist",
    dubSupport: true,
    params: STANDARD_EMBED_PLAYER_PARAMS,
    ...plainPaths,
    animePath: dubQueryPath("/anime")
  }),
  defineProvider({
    key: "vidlux",
    name: "VidLux",
    category: "other",
    idType: "tmdb",
    website: "https://vidlux.xyz",
    params: {
      key: { type: "string" },
      color: { type: "hex" },
      logo: { type: "string" },
      autoplay: { type: "boolean", default: true },
      server: { type: "string", default: "star" },
      title: { type: "string" }
    },
    ...embedPaths
  }),
  defineProvider({
    key: "vidnest",
    name: "VidNest",
    category: "other",
    idType: "tmdb",
    website: "https://vidnest.fun",
    canBeScraped: true,
    animeIdType: "anilist",
    dubSupport: true,
    progress: { resumeParam: "progress" },
    referrerPolicy: "no-referrer",
    params: {
      startAt: { type: "time" },
      progress: { type: "time" },
      server: { type: "string" },
      servericon: { type: "string" },
      topcaption: { type: "string" },
      topsettings: { type: "string" },
      centerseekbackward: { type: "string" },
      centerplay: { type: "string" },
      centerseekforward: { type: "string" },
      timeslider: { type: "string" },
      mute: { type: "string" },
      volume: { type: "string" },
      timegroup: { type: "string" },
      bottomcaption: { type: "string" },
      bottomsettings: { type: "string" },
      pip: { type: "string" },
      cast: { type: "string" },
      fullscreen: { type: "string" },
      prevepisode: { type: "string" },
      nextepisode: { type: "string" }
    },
    ...plainPaths,
    animePath: languageSegmentPath("/anime")
  }),
  defineProvider({
    key: "vidrock",
    name: "VidRock",
    category: "other",
    idType: "both",
    website: "https://vidrock.to",
    canBeScraped: true,
    animeIdType: "anilist",
    dubSupport: true,
    referrerPolicy: "strict-origin-when-cross-origin",
    params: {
      autoplay: { type: "boolean", default: true },
      autonext: { type: "boolean", default: false },
      theme: { type: "hex" },
      download: { type: "boolean", default: true },
      nextbutton: { type: "boolean", default: true },
      episodeselector: { type: "boolean", default: true },
      lang: { type: "string" }
    },
    ...embedPaths,
    animePath: dubQueryPath("/embed/anime")
  }),
  defineProvider({
    key: "vidsrc",
    name: "VidSrc",
    category: "other",
    idType: "both",
    website: "https://vidsrc.to",
    referrerPolicy: "no-referrer",
    ...embedPaths
  }),
  defineProvider({
    key: "vidsrcpro",
    name: "VidSrc Pro",
    category: "other",
    idType: "both",
    website: "https://vidsrc.mov",
    referrerPolicy: "no-referrer",
    ...embedPaths
  }),
  defineProvider({
    key: "vidup",
    name: "VidUp",
    category: "other",
    idType: "tmdb",
    website: "https://vidup.to",
    referrerPolicy: "no-referrer",
    params: STANDARD_EMBED_PLAYER_PARAMS,
    ...plainPaths
  }),
  defineProvider({
    key: "vidzee",
    name: "VidZee",
    category: "other",
    idType: "tmdb",
    website: "https://player.vidzee.wtf",
    referrerPolicy: "no-referrer",
    ...embedPaths
  }),
  defineProvider({
    key: "vidzen",
    name: "VidZen",
    category: "primary",
    idType: "tmdb",
    website: "https://vidzen.fun",
    canBeScraped: true,
    progress: {
      resumeParam: "startAt",
      controlApi: true,
      statusPollIntervalMs: 30_000,
      resumeMessage: { command: "seek", timeField: "time", serialize: true }
    },
    referrerPolicy: "no-referrer",
    ...plainPaths
  }),
  defineProvider({
    key: "vixsrc",
    name: "VixSrc",
    category: "other",
    idType: "both",
    website: "https://vixsrc.to",
    progress: { resumeParam: "startAt" },
    referrerPolicy: "no-referrer",
    params: {
      primaryColor: { type: "hex" },
      secondaryColor: { type: "hex" },
      autoplay: { type: "boolean", default: true },
      startAt: { type: "time" },
      lang: { type: "string" }
    },
    ...plainPaths
  }),
  defineProvider({
    key: "zxcstream",
    name: "ZXCStream",
    category: "other",
    idType: "tmdb",
    website: "https://zxcstream.xyz",
    referrerPolicy: "no-referrer",
    params: {
      dubLang: { type: "string" },
      server: { type: "string" },
      domainAd: { type: "string" },
      color: { type: "hex" },
      autoplay: { type: "boolean" },
      back: { type: "boolean" }
    },
    moviePath: (id) => `/player/movie/${id}`,
    tvPath: (id, season, episode) => `/player/tv/${id}/${season}/${episode}`
  })
];
