import { describe, expect, it } from "vitest";
import { event, pk, commit } from "../test/helpers";
import { encodeNaddr } from "../test/helpers";
import {
  DEFAULT_CONFIG,
  DEFAULT_LIST_FILTER,
  MAX_SCROLL_POSITION,
  MAX_STORED_REPO_FILTERS,
  MAX_STORED_SCROLL_POSITIONS,
  aggregateRepoList,
  applyFollowedAuthors,
  applyListFilter,
  clampList,
  dedupeRepoList,
  filterItemsByStatus,
  filterRepos,
  getListFilterForRepo,
  isSparseRepo,
  isUnnamedRepo,
  listItemCountText,
  normalizeConfig,
  normalizePinList,
  parseKind10018Coordinates,
  parseRepoOpenInput,
  parseStoredFlag,
  parseStoredLastTab,
  parseStoredListFilters,
  parseStoredPins,
  parseStoredRecentSearches,
  parseStoredScrollPositions,
  parseStoredSelectedItem,
  parseStoredSelectedRepo,
  repoItemFromAnnouncement,
  setListFilterForRepo,
  setScrollPositionForRepo,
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

  it("ranks followed authors and deprioritizes sparse or unnamed repositories", () => {
    const complete = repoItemFromAnnouncement(event({
      kind: 30617, pubkey: bob, created_at: 300,
      tags: [["d", "complete"], ["name", "Complete"], ["description", "Useful repository with a description"], ["clone", "https://git.example/complete.git"]]
    }), ["discovered"])!;
    const namedSparse = repoItemFromAnnouncement(event({
      kind: 30617, pubkey: bob, created_at: 250,
      tags: [["d", "named-sparse"], ["name", "Named Sparse"]]
    }), ["discovered"])!;
    const unnamedWithMeta = repoItemFromAnnouncement(event({
      kind: 30617, pubkey: bob, created_at: 210,
      tags: [["d", "b".repeat(64)], ["clone", "https://git.example/hidden.git"]]
    }), ["discovered"])!;
    const unnamedSparse = repoItemFromAnnouncement(event({
      kind: 30617, pubkey: bob, created_at: 200,
      tags: [["d", "a".repeat(64)]],
      content: "A".repeat(160)
    }), ["discovered"])!;
    expect(isUnnamedRepo(unnamedSparse)).toBe(true);
    expect(isSparseRepo(namedSparse)).toBe(true);
    expect(isSparseRepo(complete)).toBe(false);
    expect(unnamedSparse.description).toBe("");
    expect(sortRepos([unnamedSparse, namedSparse, unnamedWithMeta, complete]).map((item) => item.identifier))
      .toEqual(["complete", "named-sparse", "b".repeat(64), "a".repeat(64)]);

    const followedAuthor = pk("carol");
    const pinnedItem = repoItemFromAnnouncement(event({
      kind: 30617, pubkey: bob, tags: [["d", "pinned"], ["name", "Pinned"]]
    }), ["pinned"])!;
    const repoFollowed = repoItemFromAnnouncement(event({
      kind: 30617, pubkey: bob, tags: [["d", "repo-followed"], ["name", "Repo Followed"]]
    }), ["10018"])!;
    const followedSparse = repoItemFromAnnouncement(event({
      kind: 30617, pubkey: followedAuthor, tags: [["d", "followed-sparse"], ["name", "Followed Sparse"]]
    }), ["discovered"])!;
    const ranked = applyFollowedAuthors([complete, followedSparse, repoFollowed, pinnedItem], [followedAuthor]);
    expect(ranked.map((item) => item.identifier)).toEqual(["pinned", "repo-followed", "followed-sparse", "complete"]);
    expect(ranked.find((item) => item.identifier === "followed-sparse")!.sources).toContain("followed");
    const unfollowed = applyFollowedAuthors(ranked, []);
    expect(unfollowed.find((item) => item.identifier === "followed-sparse")!.sources).not.toContain("followed");
    expect(unfollowed.map((item) => item.identifier)).toEqual(["pinned", "repo-followed", "complete", "followed-sparse"]);
    expect(filterRepos([followedSparse], "carolina", { authorName: (pubkey) => (pubkey === followedAuthor ? "Carolina Example" : undefined) })).toHaveLength(1);
    expect(filterRepos([followedSparse], "carolina")).toHaveLength(0);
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

describe("shared list filters", () => {
  const alice = pk("alice");
  const bob = pk("bob");
  const items = [
    { id: "a", pubkey: alice, subject: "Fix crash", content: "login bug", labels: ["bug"], createdAt: 100 },
    { id: "b", pubkey: bob, subject: "Add docs", content: "readme", labels: ["docs"], createdAt: 200 },
    { id: "c", pubkey: bob, subject: "Refactor", content: "core", labels: ["bug", "refactor"], createdAt: 300 }
  ];
  const callbacks = {
    statusFor: (item: { id: string }): ItemStatusResult => ({
      status: item.id === "a" ? "closed" : item.id === "c" ? "open" : "unspecified",
      label: "x",
      history: [],
      ignored: 0
    }),
    commentCountFor: (item: { id: string }): number => (item.id === "b" ? 5 : item.id === "a" ? 1 : 0),
    lastActivityFor: (item: { id: string }): number => (item.id === "a" ? 500 : item.id === "c" ? 400 : 300),
    authorName: (pubkey: string): string | undefined => (pubkey === alice ? "Alice Example" : undefined)
  };

  it("filters by query, author, label, and status while preserving defaults", () => {
    expect(applyListFilter(items, DEFAULT_LIST_FILTER, callbacks).map((item) => item.id)).toEqual(["c", "b", "a"]);
    expect(applyListFilter(items, { ...DEFAULT_LIST_FILTER, query: "alice example" }, callbacks).map((item) => item.id)).toEqual(["a"]);
    expect(applyListFilter(items, { ...DEFAULT_LIST_FILTER, query: "BUG" }, callbacks).map((item) => item.id)).toEqual(["c", "a"]);
    expect(applyListFilter(items, { ...DEFAULT_LIST_FILTER, author: bob.toUpperCase() }, callbacks).map((item) => item.id)).toEqual(["c", "b"]);
    expect(applyListFilter(items, { ...DEFAULT_LIST_FILTER, label: "BUG" }, callbacks).map((item) => item.id)).toEqual(["c", "a"]);
    expect(applyListFilter(items, { ...DEFAULT_LIST_FILTER, status: "open" }, callbacks).map((item) => item.id)).toEqual(["c", "b"]);
    expect(applyListFilter(items, { ...DEFAULT_LIST_FILTER, status: "closed" }, callbacks).map((item) => item.id)).toEqual(["a"]);
    expect(applyListFilter(items, { ...DEFAULT_LIST_FILTER, status: "draft" }, callbacks)).toEqual([]);
  });

  it("sorts by newest, last activity, and comment count", () => {
    expect(applyListFilter(items, { ...DEFAULT_LIST_FILTER, sort: "newest" }, callbacks).map((item) => item.id)).toEqual(["c", "b", "a"]);
    expect(applyListFilter(items, { ...DEFAULT_LIST_FILTER, sort: "active" }, callbacks).map((item) => item.id)).toEqual(["a", "c", "b"]);
    expect(applyListFilter(items, { ...DEFAULT_LIST_FILTER, sort: "comments" }, callbacks).map((item) => item.id)).toEqual(["b", "a", "c"]);
  });

  it("formats live counts for each tab", () => {
    expect(listItemCountText(0, 1, "issues")).toBe("Showing 0 of 1 issue");
    expect(listItemCountText(2, 3, "issues")).toBe("Showing 2 of 3 issues");
    expect(listItemCountText(1, 1, "patches")).toBe("Showing 1 of 1 patch");
    expect(listItemCountText(2, 5, "patches")).toBe("Showing 2 of 5 patches");
    expect(listItemCountText(2, 5, "pull-requests")).toBe("Showing 2 of 5 pull requests");
  });
});

describe("list filter persistence", () => {
  const coordinate = `30617:${pk("alice")}:repo`;
  const other = `30617:${pk("alice")}:other`;

  it("parses per-repository per-tab filters with strict fallbacks and warnings", () => {
    expect(parseStoredListFilters(null)).toEqual({ repos: {}, warnings: [] });
    expect(parseStoredListFilters("not json").warnings[0]).toContain("not valid JSON");
    expect(parseStoredListFilters("[]").warnings[0]).toContain("not an object");
    const raw = JSON.stringify({
      [coordinate]: {
        issues: { query: "  crash\u0000 ", author: pk("bob").toUpperCase(), label: "bug", status: "open", sort: "comments" },
        patches: { query: 42, author: "not-hex", label: 7, status: "bogus", sort: "slow" },
        ignored: { query: "x" }
      },
      "bad-coordinate": { issues: { query: "x" } }
    });
    const parsed = parseStoredListFilters(raw);
    expect(Object.keys(parsed.repos)).toEqual([coordinate]);
    expect(parsed.repos[coordinate]!.issues).toEqual({
      query: "crash",
      author: pk("bob"),
      label: "bug",
      status: "open",
      sort: "comments"
    });
    expect(parsed.repos[coordinate]!.patches).toEqual(DEFAULT_LIST_FILTER);
    expect(parsed.repos[coordinate]!["pull-requests"]).toBeUndefined();
    expect(parsed.warnings.some((warning) => warning.includes("invalid repository coordinate"))).toBe(true);
    expect(parsed.warnings.some((warning) => warning.includes("query is not a string"))).toBe(true);
    expect(parsed.warnings.some((warning) => warning.includes("sort slow"))).toBe(true);
  });

  it("caps stored repositories and keeps get/set immutable and per-tab", () => {
    const many: Record<string, unknown> = {};
    for (let i = 0; i < MAX_STORED_REPO_FILTERS + 5; i += 1) {
      many[`30617:${pk(`alice-${i}`)}:repo-${i}`] = { issues: { query: `q${i}` } };
    }
    const parsed = parseStoredListFilters(JSON.stringify(many));
    expect(Object.keys(parsed.repos)).toHaveLength(MAX_STORED_REPO_FILTERS);
    expect(parsed.warnings.some((warning) => warning.includes("exceeded"))).toBe(true);

    let stored: ReturnType<typeof setListFilterForRepo> = setListFilterForRepo({}, coordinate, "issues", { ...DEFAULT_LIST_FILTER, query: "crash" });
    stored = setListFilterForRepo(stored, coordinate, "patches", { ...DEFAULT_LIST_FILTER, sort: "comments" });
    expect(getListFilterForRepo(stored, coordinate, "issues")).toMatchObject({ query: "crash" });
    expect(getListFilterForRepo(stored, coordinate, "patches")).toMatchObject({ sort: "comments" });
    expect(getListFilterForRepo(stored, coordinate, "pull-requests")).toEqual(DEFAULT_LIST_FILTER);
    const copy = getListFilterForRepo(stored, coordinate, "issues");
    copy.query = "mutated";
    expect(getListFilterForRepo(stored, coordinate, "issues").query).toBe("crash");
    expect(getListFilterForRepo(stored, other, "issues")).toEqual(DEFAULT_LIST_FILTER);

    let capped: ReturnType<typeof setListFilterForRepo> = {};
    for (let i = 0; i < MAX_STORED_REPO_FILTERS + 3; i += 1) {
      capped = setListFilterForRepo(capped, `30617:${pk(`bob-${i}`)}:r${i}`, "issues", { ...DEFAULT_LIST_FILTER, query: `q${i}` });
    }
    expect(Object.keys(capped)).toHaveLength(MAX_STORED_REPO_FILTERS);
    expect(Object.keys(capped).some((key) => key.endsWith(":r0"))).toBe(false);
  });
});

describe("navigation persistence helpers", () => {
  const coordinate = `30617:${pk("alice")}:repo`;
  const itemId = "a".repeat(64);

  it("parses stored selected item and dismiss flag defensively", () => {
    expect(parseStoredSelectedItem(null)).toBeUndefined();
    expect(parseStoredSelectedItem("not json")).toBeUndefined();
    expect(parseStoredSelectedItem(JSON.stringify({ coordinate, itemId }))).toEqual({ coordinate, itemId });
    expect(parseStoredSelectedItem(JSON.stringify({ coordinate, itemId: itemId.toUpperCase() }))).toEqual({ coordinate, itemId });
    expect(parseStoredSelectedItem(JSON.stringify({ coordinate: "bad", itemId }))).toBeUndefined();
    expect(parseStoredSelectedItem(JSON.stringify({ coordinate, itemId: "short" }))).toBeUndefined();
    expect(parseStoredFlag(null)).toEqual({ value: false });
    expect(parseStoredFlag("true")).toEqual({ value: true });
    expect(parseStoredFlag("false")).toEqual({ value: false });
    expect(parseStoredFlag("1").value).toBe(false);
    expect(parseStoredFlag("1").warning).toContain("not a boolean");
    expect(parseStoredFlag("{").warning).toContain("not valid JSON");
  });

  it("parses and caps stored scroll positions per repository", () => {
    expect(parseStoredScrollPositions(null)).toEqual({ positions: {}, warnings: [] });
    expect(parseStoredScrollPositions("nope").warnings[0]).toContain("not valid JSON");
    expect(parseStoredScrollPositions("[]").warnings[0]).toContain("not an object");
    const raw = JSON.stringify({
      [coordinate]: 123.9,
      "30617:bad:x": 10,
      [`30617:${pk("bob")}:neg`]: -5,
      [`30617:${pk("bob")}:big`]: MAX_SCROLL_POSITION + 100,
      [`30617:${pk("bob")}:str`]: "10"
    });
    const parsed = parseStoredScrollPositions(raw);
    expect(parsed.positions[coordinate]).toBe(123);
    expect(parsed.positions[`30617:${pk("bob")}:big`]).toBe(MAX_SCROLL_POSITION);
    expect(parsed.positions[`30617:${pk("bob")}:neg`]).toBeUndefined();
    expect(parsed.positions[`30617:${pk("bob")}:str`]).toBeUndefined();
    expect(parsed.warnings.length).toBeGreaterThanOrEqual(3);
    const many: Record<string, number> = {};
    for (let i = 0; i < MAX_STORED_SCROLL_POSITIONS + 5; i += 1) {
      many[`30617:${pk(`scroll-${i}`)}:r`] = i;
    }
    const capped = parseStoredScrollPositions(JSON.stringify(many));
    expect(Object.keys(capped.positions)).toHaveLength(MAX_STORED_SCROLL_POSITIONS);
    expect(capped.warnings.some((warning) => warning.includes("exceeded"))).toBe(true);
  });

  it("updates scroll positions immutably and ignores invalid values", () => {
    const base = { [coordinate]: 10 };
    expect(setScrollPositionForRepo(base, "bad", 5)).toEqual(base);
    expect(setScrollPositionForRepo(base, coordinate, -1)).toEqual(base);
    expect(setScrollPositionForRepo(base, coordinate, Number.NaN)).toEqual(base);
    const updated = setScrollPositionForRepo(base, coordinate, 99.9);
    expect(updated[coordinate]).toBe(99);
    expect(base[coordinate]).toBe(10);
    let capped: Record<string, number> = {};
    for (let i = 0; i < MAX_STORED_SCROLL_POSITIONS + 2; i += 1) {
      capped = setScrollPositionForRepo(capped, `30617:${pk(`scroll-${i}`)}:r`, i);
    }
    expect(Object.keys(capped)).toHaveLength(MAX_STORED_SCROLL_POSITIONS);
  });

  it("exposes the v1 storage keys for new state", () => {
    expect(STORAGE_KEYS.selectedItem).toBe("nip34-explorer:v1:selectedItem");
    expect(STORAGE_KEYS.listFilters).toBe("nip34-explorer:v1:listFilters");
    expect(STORAGE_KEYS.scrollPositions).toBe("nip34-explorer:v1:scrollPositions");
    expect(STORAGE_KEYS.signedOutDismissed).toBe("nip34-explorer:v1:signedOutDismissed");
  });
});

void commit;
