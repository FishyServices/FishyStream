import { afterEach, describe, expect, it, vi } from "vitest";
import { hasStrongTitleMatch, scoreMedia } from "./matching.js";
import { getAniListMediaById, resolveAniListEpisodeAddress, resolveAniListId } from "./resolver.js";
import type { AniListMedia } from "./types.js";

afterEach(() => vi.unstubAllGlobals());

function mockAniList(searchResults: AniListMedia[], fullMedia: AniListMedia[] = searchResults) {
  const byId = new Map(fullMedia.map((media) => [media.id, media]));
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        query?: string;
        variables?: Record<string, unknown>;
      };
      if (body.query?.includes("Media(id: $id")) {
        const id = Number(body.variables?.id);
        return new Response(JSON.stringify({ data: { Media: byId.get(id) ?? null } }), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }
      const data = Object.fromEntries(
        Object.keys(body.variables ?? {}).map((_, index) => [
          `search${index}`,
          { media: searchResults }
        ])
      );
      return new Response(JSON.stringify({ data }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    })
  );
}

function anime(
  id: number,
  title: string,
  year: number,
  episodes: number,
  relations: AniListMedia["relations"] = {}
): AniListMedia {
  return {
    id,
    type: "ANIME",
    format: "TV",
    title: { english: title },
    startDate: { year },
    episodes,
    duration: 24,
    relations
  };
}

describe("AniList title and installment matching", () => {
  it("requires a one-to-one title match for season one", async () => {
    const first = anime(16498, "Attack on Titan", 2013, 25);
    const final = anime(110277, "Attack on Titan Final Season", 2020, 16);
    mockAniList([first, final]);
    await expect(
      resolveAniListId({ title: "Attack on Titan", season: 1, seasonTitle: "Season 1", year: 2013 })
    ).resolves.toBe("16498");
  });

  it("does not choose a subtitle sequel as season one when it is the only search result", async () => {
    mockAniList([anime(110277, "Titan Saga Final Season", 2020, 16)]);
    await expect(
      resolveAniListId({ title: "Titan Saga", season: 1, year: 2013 })
    ).resolves.toBeNull();
  });

  it("uses the year to distinguish exact title matches", async () => {
    mockAniList([
      anime(16498, "Attack on Titan", 2013, 25),
      anime(20958, "Attack on Titan", 2017, 12)
    ]);
    await expect(
      resolveAniListId({ title: "Attack on Titan", season: 1, year: 2013 })
    ).resolves.toBe("16498");
  });

  it("can match an exact ONA title with the format suffix", async () => {
    const media = { ...anime(109616, "Blade of the Immortal ONA", 2019, 24), format: "ONA" };
    mockAniList([media]);
    await expect(
      resolveAniListId({ title: "Blade of the Immortal", season: 1, year: 2019 })
    ).resolves.toBe("109616");
  });

  it("uses a numeric sequel title as the requested season", async () => {
    mockAniList([anime(97765, "Isekai Quartet 2", 2020, 12)]);
    await expect(
      resolveAniListId({ title: "Isekai Quartet", season: 2, year: 2020, mediaType: "tv" })
    ).resolves.toBe("97765");
  });

  it("selects a matching part and cour when that title is available", async () => {
    const partTwo = anime(6102, "Saga Final Part 2 Cour 2", 2022, 12);
    mockAniList([partTwo]);
    await expect(
      resolveAniListId({
        title: "Saga",
        season: 4,
        seasonTitle: "Saga Final Part 2 Cour 2",
        year: 2022,
        mediaType: "tv"
      })
    ).resolves.toBe("6102");
  });

  it("matches requested part and cour numbers and rejects the wrong installment", () => {
    const partTwo = anime(2002, "Saga Final Part 2 Cour 2", 2022, 12);
    const query = {
      title: "Saga",
      season: 4,
      seasonTitle: "Saga Final Part 2 Cour 2",
      year: 2022,
      mediaType: "tv" as const
    };
    expect(scoreMedia(partTwo, query)).toBeGreaterThan(45);
    expect(scoreMedia(partTwo, { ...query, seasonTitle: "Saga Final Part 1 Cour 2" })).toBeLessThan(
      scoreMedia(partTwo, query)
    );
    expect(hasStrongTitleMatch(partTwo, "Saga", 4)).toBe(false);
  });
});

describe("AniList sequel and prequel resolution", () => {
  it("resolves a requested season through the prequel and sequel chain using year", async () => {
    const firstRef = anime(3001, "Chronicle", 2018, 12);
    const secondRef = anime(3002, "Chronicle II", 2020, 12);
    const thirdRef = anime(3003, "Chronicle III", 2022, 12);
    const first = anime(3001, "Chronicle", 2018, 12, {
      edges: [{ relationType: "SEQUEL", node: secondRef }]
    });
    const second = anime(3002, "Chronicle II", 2020, 12, {
      edges: [
        { relationType: "PREQUEL", node: firstRef },
        { relationType: "SEQUEL", node: thirdRef }
      ]
    });
    const third = anime(3003, "Chronicle III", 2022, 12, {
      edges: [{ relationType: "PREQUEL", node: secondRef }]
    });
    mockAniList([first], [first, second, third]);
    await expect(
      resolveAniListId({ title: "Chronicle", season: 3, year: 2022, mediaType: "tv" })
    ).resolves.toBe("3003");
  });

  it("maps a cumulative episode through the sequel chain", async () => {
    const sequelRef = anime(4002, "Chronicle II", 2020, 12);
    const first = anime(4001, "Chronicle", 2018, 25, {
      edges: [{ relationType: "SEQUEL", node: sequelRef }]
    });
    const second = anime(4002, "Chronicle II", 2020, 12);
    mockAniList([first], [first, second]);
    await expect(
      resolveAniListEpisodeAddress({
        anilistId: "4001",
        title: "Chronicle",
        season: 1,
        episode: 26,
        mediaType: "tv"
      })
    ).resolves.toEqual({ anilistId: "4002", malId: undefined, episode: 1 });
  });

  it("loads a known AniList media entry by id", async () => {
    const media = anime(5001, "Known Entry", 2021, 10);
    mockAniList([], [media]);
    await expect(getAniListMediaById("5001")).resolves.toEqual(media);
  });

  it("returns null without a title", async () => {
    await expect(resolveAniListId({ season: 1 })).resolves.toBeNull();
  });
});
