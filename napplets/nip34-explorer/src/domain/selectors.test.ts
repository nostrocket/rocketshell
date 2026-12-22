import { describe, expect, it } from "vitest";
import { event, pk, commit } from "../test/helpers";
import { encodeNaddr } from "../test/helpers";
import {
  DEFAULT_CONFIG,
  aggregateRepoList,
  clampList,
  dedupeRepoList,
  filterItemsByStatus,
  filterRepos,
  normalizeConfig,
  normalizePinList,
  parseKind10018Coordinates,
  parseRepoOpenInput,
  parseStoredLastTab,
  parseStoredPins,
  parseStoredRecentSearches,
  parseStoredSelectedRepo,
  repoItemFromAnnouncement,
  sortRepos,
  STORAGE_KEYS
} from "./selectors";
import type { ItemStatusResult } from "./items";

describe("config normalization", () => {
  it("uses defaults and clamps values", () => {
    expect(normalizeConfig(undefined).config).toEqual(DEFAULT_CONFIG);
    expect(normalizeConfig({ defaultView: "refs", maxItems: 999, showLegacyReplies: "yes" })).toMatchObject({
      config: { defaultView: "overview", maxItems: 200, showLegacyReplies: true }
    });
    expect(normalizeConfig({ defaultView: "issues", maxItems: 3, showLegacyReplies: false })).toMatchObject({
      config: { defaultView: "issues", maxItems: 10, showLegacyReplies: false }
    });
    expect(normalizeConfig({ maxItems: 42.9 }).config.maxItems).toBe(42);
  });
});

describe("storage schema helpers", () => {
  it("validates selected repo coordinates, naddr, and tabs", () => {
    const coordinate = `30617:${pk("alice")}:repo`;
    expect(parseStoredSelectedRepo(coordinate)).toBe(coordinate);
    const naddr = encodeNaddr({ kind: 30617, pubkey: pk("alice"), identifier: "repo" });
    expect(parseStoredSelectedRepo(naddr)).toBe(coordinate);
    expect(parseStoredSelectedRepo("bad")).toBeUndefined();
    expect(parseStoredLastTab("issues")).toBe("issues");
    expect(parseStoredLastTab("bogus")).toBeUndefined();
    expect(STORAGE_KEYS.selectedRepo).toBe("nip34-explorer:v1:selectedRepo");
  });

  it("validates and caps pins and recent searches", () => {
    const coordinate = `30617:${pk("alice")}:repo`;
    expect(parseStoredPins(null)).toEqual({ value: [] });
    expect(parseStoredPins("not json").value).toBeNull();
    expect(parseStoredPins(JSON.stringify(["bad", coordinate, coordinate]))).toEqual({ value: [coordinate] });
    const many = Array.from({ length: 150 }, (_, i) => `30617:${pk("alice")}:repo-${i}`);
    expect(normalizePinList(many).length).toBe(100);
    expect(parseStoredRecentSearches(JSON.stringify(["a", "b", "a", 3, "c"].concat(Array.from({ length: 20 }, (_, i) => `q${i}`))))).toHaveLength(10);
    expect(parseStoredRecentSearches("bad")).toEqual([]);
  });
});

describe("repo list selectors", () => {
  const alice = pk("alice");
  const bob = pk("bob");
  const repoA = event({ kind: 30617, pubkey: alice, created_at: 100, tags: [["d", "alpha"], ["name", "Alpha"], ["description", "First"]], content: "" });
  const repoB = event({ kind: 30617, pubkey: bob, created_at: 200, tags: [["d", "beta"], ["name", "Beta"]], content: "Second" });

  it("parses kind 10018 follow lists defensively", () => {
    const list = event({ kind: 10018, pubkey: alice, tags: [["a", `30617:${alice}:alpha`], ["a", "30617:bad:x"], ["a", `30617:${alice}:alpha`], ["e", "a".repeat(64)], ["a", `30618:${alice}:wrong`]] });
    const parsed = parseKind10018Coordinates(list);
    expect(parsed.coordinates.map((c) => c.raw)).toEqual([`30617:${alice}:alpha`]);
    expect(parsed.ignoredTags).toBe(3);
    expect(parseKind10018Coordinates(list, 0).truncated).toBe(true);
  });

  it("deduplicates, merges sources, sorts pinned first, and filters", () => {
    const a = repoItemFromAnnouncement(repoA, ["10018"])!;
    const b = repoItemFromAnnouncement(repoB, ["searched"])!;
    const aPinned = { ...a, sources: ["pinned" as const] };
    const merged = aggregateRepoList([a, b, aPinned]);
    expect(merged).toHaveLength(2);
    expect(merged[0]!.coordinate).toBe(a.coordinate);
    expect(merged[0]!.sources).toEqual(["10018", "pinned"]);
    expect(merged[1]!.name).toBe("Beta");
    expect(filterRepos(merged, "first")).toHaveLength(1);
    expect(filterRepos(merged, "BETA")).toHaveLength(1);
    expect(sortRepos(merged)).toEqual(merged);
    expect(dedupeRepoList([a, aPinned])[0]!.sources).toHaveLength(2);
  });

  it("clamps lists and filters by status and search text", () => {
    const items = Array.from({ length: 5 }, (_, i) => ({ id: `id${i}`, subject: `Subject ${i}`, content: i % 2 ? "even" : "odd", labels: [], pubkey: alice, createdAt: i }));
    expect(clampList(items, 2)).toMatchObject({ total: 5, clipped: true });
    expect(clampList(items, 2).items).toHaveLength(2);
    const status = (item: { id: string }): ItemStatusResult => ({ status: item.id === "id1" ? "closed" : item.id === "id2" ? "open" : "unspecified", label: "x", history: [], ignored: 0 });
    expect(filterItemsByStatus(items, status, { status: "open" }).map((i) => i.id)).toEqual(["id0", "id2", "id3", "id4"]);
    expect(filterItemsByStatus(items, status, { status: "closed" }).map((i) => i.id)).toEqual(["id1"]);
    expect(filterItemsByStatus(items, status, { query: "even" }).map((i) => i.id)).toEqual(["id1", "id3"]);
  });

  it("parses user open input", () => {
    const coordinate = `30617:${alice}:alpha`;
    expect(parseRepoOpenInput(coordinate)).toMatchObject({ kind: "coordinate", coordinate });
    expect(parseRepoOpenInput(encodeNaddr({ kind: 30617, pubkey: alice, identifier: "alpha" }))).toMatchObject({ kind: "naddr", coordinate });
    expect(parseRepoOpenInput("alpha")).toMatchObject({ kind: "identifier", identifier: "alpha" });
    expect(parseRepoOpenInput("has space").kind).toBe("invalid");
    expect(parseRepoOpenInput("30617:bad:x").kind).toBe("invalid");
    expect(parseRepoOpenInput("   ").kind).toBe("invalid");
  });
});

void commit;
