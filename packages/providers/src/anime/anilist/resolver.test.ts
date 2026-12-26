import { afterEach, describe, expect, it, vi } from "vitest";
import { hasStrongTitleMatch, scoreMedia } from "./matching.js";
import {
  getAniListMediaById,
  getAniListSeasonFromRelations,
  resolveAniListEpisodeAddress,
  resolveAniListId
} from "./resolver.js";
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

  it("uses the main entry's sequel relation instead of searching for a numbered title", async () => {
    const sequel = anime(97765, "Isekai Quartet 2", 2020, 12);
    const main = anime(97668, "Isekai Quartet", 2019, 12, {
      edges: [{ relationType: "SEQUEL", node: sequel }]
    });
    mockAniList([main], [main, sequel]);
    await expect(
      resolveAniListId({ title: "Isekai Quartet", season: 2, year: 2020, mediaType: "tv" })
    ).resolves.toBe("97765");
  });

  it("does not select a sequel found by title when it is not related to the main entry", async () => {
    mockAniList([anime(97765, "Isekai Quartet 2", 2020, 12)]);
    await expect(
      resolveAniListId({ title: "Isekai Quartet", season: 2, year: 2020, mediaType: "tv" })
    ).resolves.toBeNull();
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
  it("resolves a season by following sequel relations from the main AniList entry", async () => {
    const secondRef = anime(20958, "Attack on Titan Season 2", 2017, 12);
    const first = anime(16498, "Attack on Titan", 2013, 25, {
      edges: [{ relationType: "SEQUEL", node: secondRef }]
    });
    const second = anime(20958, "Attack on Titan Season 2", 2017, 12, {
      edges: [{ relationType: "PREQUEL", node: first }]
    });
    mockAniList([], [first, second]);
    await expect(
      getAniListSeasonFromRelations("16498", { title: "Attack on Titan", season: 2 })
    ).resolves.toEqual(second);
  });

  it("uses explicit part and cour titles within the relation chain", async () => {
    const partOne = anime(6101, "Saga Final Part 1 Cour 1", 2022, 12);
    const partTwo = anime(6102, "Saga Final Part 2 Cour 2", 2022, 12);
    const main = anime(6001, "Saga", 2018, 12, {
      edges: [{ relationType: "SEQUEL", node: partOne }]
    });
    const partOneFull = anime(6101, "Saga Final Part 1 Cour 1", 2022, 12, {
      edges: [
        { relationType: "PREQUEL", node: main },
        { relationType: "SEQUEL", node: partTwo }
      ]
    });
    const partTwoFull = anime(6102, "Saga Final Part 2 Cour 2", 2022, 12, {
      edges: [{ relationType: "PREQUEL", node: partOne }]
    });
    mockAniList([], [main, partOneFull, partTwoFull]);
    await expect(
      getAniListSeasonFromRelations("6001", {
        title: "Saga",
        season: 4,
        seasonTitle: "Saga Final Part 2 Cour 2",
        year: 2022
      })
    ).resolves.toEqual(partTwoFull);
  });

  it("groups season parts and cours under their named season instead of counting each as a season", async () => {
    const s3Part2Ref = anime(3004, "Saga Season 3 Part 2", 2019, 10);
    const finalRef = anime(3005, "Saga Final Season", 2020, 16);
    const finalPart2Ref = anime(3006, "Saga Final Season Part 2", 2022, 12);
    const main = anime(3001, "Saga", 2017, 12, {
      edges: [{ relationType: "SEQUEL", node: anime(3002, "Saga Season 2", 2018, 12) }]
    });
    const s2 = anime(3002, "Saga Season 2", 2018, 12, {
      edges: [
        { relationType: "PREQUEL", node: main },
        { relationType: "SEQUEL", node: anime(3003, "Saga Season 3", 2019, 12) }
      ]
    });
    const s3 = anime(3003, "Saga Season 3", 2019, 12, {
      edges: [
        { relationType: "PREQUEL", node: s2 },
        { relationType: "SEQUEL", node: s3Part2Ref }
      ]
    });
    const s3Part2 = anime(3004, "Saga Season 3 Part 2", 2019, 10, {
      edges: [
        { relationType: "PREQUEL", node: s3 },
        { relationType: "SEQUEL", node: finalRef }
      ]
    });
    const final = anime(3005, "Saga Final Season", 2020, 16, {
      edges: [
        { relationType: "PREQUEL", node: s3Part2Ref },
        { relationType: "SEQUEL", node: finalPart2Ref }
      ]
    });
    const finalPart2 = anime(3006, "Saga Final Season Part 2", 2022, 12, {
      edges: [{ relationType: "PREQUEL", node: finalRef }]
    });
    mockAniList([], [main, s2, s3, s3Part2, final, finalPart2]);
    await expect(
      getAniListSeasonFromRelations("3001", {
        title: "Saga",
        season: 4,
        seasonTitle: "Season 4",
        year: 2020
      })
    ).resolves.toEqual(final);
  });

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
