import type { Stream } from "../../types.ts";
import { resolveBunnyCdn } from "./bunnyCdn.ts";
import { resolveDailymotion } from "./dailymotion.ts";
import { resolveDirectFile } from "./directFile.ts";
import { resolveOkRu } from "./okru.ts";
import { resolvePackedPlayer } from "./packed.ts";
import { resolvePlayStreamPlayPlayer } from "./playStreamPlay.ts";
import { resolveRumble } from "./rumble.ts";
import { resolveUltraHdPlayer } from "./ultrahd.ts";

const STREAMWISH_HOSTS = [
  "embedwish.com",
  "swhoi.com",
  "streamwish.to",
  "mwish.pro",
  "dwish.pro",
  "wishembed.pro",
  "kswplayer.info",
  "wishfast.top",
  "streamwish.site",
  "sfastwish.com",
  "strwish.xyz",
  "strwish.com",
  "flaswish.com",
  "awish.pro",
  "obeywish.com",
  "jodwish.com",
  "cdnwish.com",
  "asnwish.com",
  "swdyu.com",
  "wishonly.site",
  "playerwish.com",
  "streamhls.to",
  "hlswish.com"
];
const VIDHIDE_HOSTS = [
  "vidhidepro.com",
  "vidhidevip.com",
  "vidhidehub.com",
  "vidhidepre.com",
  "filelions.live",
  "filelions.online",
  "filelions.to",
  "filelions.com",
  "ryderjet.com",
  "smoothpre.com",
  "dhtpre.com",
  "peytonepre.com"
];
const FILESIM_HOSTS = ["files.im", "streamhide.com", "filemoon.sx", "filemoon.to", "filemoon.in"];
const PACKED_PLAYER_HOSTS = [
  ...STREAMWISH_HOSTS,
  ...VIDHIDE_HOSTS,
  ...FILESIM_HOSTS,
  "mp4upload.com",
  "emturbovid.com",
  "vidmoly.to",
  "vidmoly.me",
  "vtbe.to",
  "vidstack.com",
  "p2pstream.com"
];

type PlayerResolver = (url: string, referer: string) => Promise<Stream | null>;
const players: Array<{ domains: readonly string[]; resolve: PlayerResolver }> = [
  { domains: ["ok.ru", "odnoklassniki.ru"], resolve: resolveOkRu },
  { domains: ["dailymotion.com"], resolve: resolveDailymotion },
  { domains: ["rumble.com", "donghuaworld.in"], resolve: resolveRumble },
  { domains: ["mediadelivery.net", "bunnycdn.to", "bunny.net"], resolve: resolveBunnyCdn },
  { domains: ["ultrahd.streamplay.co.in"], resolve: (url) => resolveUltraHdPlayer(url) },
  { domains: ["play.streamplay.co.in"], resolve: (url) => resolvePlayStreamPlayPlayer(url) },
  { domains: PACKED_PLAYER_HOSTS, resolve: resolvePackedPlayer }
];

function isDomain(host: string, domains: readonly string[]): boolean {
  return domains.some((domain) => host === domain || host.endsWith(`.${domain}`));
}

export async function resolvePlayer(url: string, referer: string): Promise<Stream | null> {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    if (/\.(?:mp4|webm)$/i.test(parsed.pathname)) return resolveDirectFile(url, referer);
    const player = players.find(({ domains }) => isDomain(host, domains));
    if (player) return player.resolve(url, referer);
    return resolvePackedPlayer(url, referer);
  } catch {
    return null;
  }
}
