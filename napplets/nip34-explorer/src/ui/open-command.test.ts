import { describe, expect, it } from "vitest";
import { encodeNaddr, pk } from "../test/helpers";
import {
  MAX_OPEN_SUGGESTIONS,
  buildOpenSuggestions,
  describeOpenInput,
  nextSuggestionIndex,
  planOpenSubmit,
  reduceSuggestionKey,
  validatedRecentSearches
} from "./open-command";

const ALICE = pk("alice");
const BOB = pk("bob");
const COORD = `30617:${ALICE}:alpha`;
const OTHER = `30617:${BOB}:beta`;

describe("describeOpenInput", () => {
  it("classifies empty, naddr, coordinate, identifier, and invalid values", () => {
    expect(describeOpenInput("   ")).toMatchObject({ kind: "empty", label: "Ready" });
    const naddr = encodeNaddr({ kind: 30617, pubkey: ALICE, identifier: "alpha" });
    const naddrStatus = describeOpenInput(naddr);
    expect(naddrStatus).toMatchObject({ kind: "naddr", label: "Repository address (naddr)", parsed: { coordinate: COORD } });
    expect(naddrStatus.message).toContain("alpha");
    const coordinateStatus = describeOpenInput(COORD);
    expect(coordinateStatus).toMatchObject({ kind: "coordinate", label: "Repository coordinate", parsed: { coordinate: COORD } });
    expect(coordinateStatus.message).toContain("alpha");
    const identifierStatus = describeOpenInput("alpha");
    expect(identifierStatus).toMatchObject({ kind: "identifier", label: "Bare identifier", parsed: { identifier: "alpha" } });
    expect(identifierStatus.message).toContain("alpha");
    const invalid = describeOpenInput("has space");
    expect(invalid.kind).toBe("invalid");
    expect(invalid.error).toBeTruthy();
    expect(invalid.message).toBe(invalid.error);
    const badCoordinate = describeOpenInput("30617:bad:x");
    expect(badCoordinate.kind).toBe("invalid");
    expect(badCoordinate.message).toContain("30617:");
  });
});

describe("planOpenSubmit", () => {
  it("routes coordinates and naddr to open and identifiers to search", () => {
    expect(planOpenSubmit(`  ${COORD}  `)).toEqual({ action: "open", coordinate: COORD });
    const naddr = encodeNaddr({ kind: 30617, pubkey: ALICE, identifier: "alpha" });
    expect(planOpenSubmit(naddr)).toEqual({ action: "open", coordinate: COORD });
    expect(planOpenSubmit("my-repo")).toEqual({ action: "search", identifier: "my-repo" });
    expect(planOpenSubmit("   ").action).toBe("invalid");
    expect(planOpenSubmit("30617:bad:x").action).toBe("invalid");
    expect(planOpenSubmit("bad value").action).toBe("invalid");
  });
});

describe("buildOpenSuggestions", () => {
  const repos = [
    { coordinate: OTHER, identifier: "beta", name: "Beta Repo", pubkey: BOB, description: "second repo" },
    { coordinate: COORD, identifier: "alpha", name: "Alpha Repo", pubkey: ALICE, description: "first repo" }
  ];
  const authorName = (pubkey: string): string | undefined => (pubkey === BOB ? "Bob Example" : undefined);

  it("shows recents and pinned repositories for an empty query, bounded to the limit", () => {
    const suggestions = buildOpenSuggestions({
      raw: "",
      recentSearches: ["alpha", "beta", "alpha", ""],
      pins: [COORD, COORD, "bad"],
      repos,
      authorName
    });
    expect(suggestions.map((item) => item.kind)).toEqual(["recent", "recent", "pinned"]);
    expect(suggestions[0]).toMatchObject({ label: "alpha", action: { type: "search", identifier: "alpha" } });
    expect(suggestions[2]).toMatchObject({ label: "alpha", action: { type: "open", coordinate: COORD } });
    expect(suggestions.find((item) => item.kind === "repo")).toBeUndefined();
    const limited = buildOpenSuggestions({
      raw: "",
      recentSearches: ["alpha", "beta"],
      pins: [COORD],
      repos,
      limit: 2
    });
    expect(limited).toHaveLength(2);
    expect(buildOpenSuggestions({ raw: "", recentSearches: [], pins: [], repos, limit: 100 })).toHaveLength(0);
  });

  it("filters bounded local repository matches and includes author names", () => {
    const suggestions = buildOpenSuggestions({ raw: "beta", recentSearches: ["alpha"], pins: [], repos, authorName });
    expect(suggestions).toHaveLength(1);
    expect(suggestions[0]).toMatchObject({
      kind: "repo",
      label: "Beta Repo",
      detail: "Repository · Bob Example",
      action: { type: "open", coordinate: OTHER }
    });
    const byDescription = buildOpenSuggestions({ raw: "first repo", recentSearches: [], pins: [], repos });
    expect(byDescription.map((item) => item.label)).toEqual(["Alpha Repo"]);
    const byPinCoordinate = buildOpenSuggestions({ raw: "30617", recentSearches: [], pins: [COORD], repos: [] });
    expect(byPinCoordinate).toHaveLength(1);
    expect(byPinCoordinate[0]!.kind).toBe("pinned");
    const manyRepos = Array.from({ length: 20 }, (_, index) => ({
      coordinate: `30617:${pk(`repo-${index}`)}:match-${index}`,
      identifier: `match-${index}`,
      name: `Match ${index}`,
      pubkey: pk(`repo-${index}`)
    }));
    const capped = buildOpenSuggestions({ raw: "match", recentSearches: [], pins: [], repos: manyRepos, limit: 99 });
    expect(capped).toHaveLength(MAX_OPEN_SUGGESTIONS);
  });

  it("validates stored recent searches defensively", () => {
    expect(validatedRecentSearches(["alpha", " ", "alpha", 7, "bad id!!", COORD, "beta"] as unknown as string[])).toEqual(["alpha", "beta"]);
  });
});

describe("suggestion keyboard reducer", () => {
  it("wraps active index movement and handles empty lists", () => {
    expect(nextSuggestionIndex(0, 1, 0)).toBe(-1);
    expect(nextSuggestionIndex(-1, 1, 3)).toBe(0);
    expect(nextSuggestionIndex(-1, -1, 3)).toBe(2);
    expect(nextSuggestionIndex(2, 1, 3)).toBe(0);
    expect(nextSuggestionIndex(0, -1, 3)).toBe(2);
    expect(nextSuggestionIndex(1, 5, 3)).toBe(0);
  });

  it("moves with arrows, commits with Enter, and closes with Escape", () => {
    const closed = { open: false, activeIndex: -1, count: 3 };
    const down = reduceSuggestionKey("ArrowDown", closed);
    expect(down).toMatchObject({ handled: true, state: { open: true, activeIndex: 0 } });
    const up = reduceSuggestionKey("ArrowUp", down.state);
    expect(up.state).toMatchObject({ open: true, activeIndex: 2 });
    const entered = reduceSuggestionKey("Enter", { open: true, activeIndex: 1, count: 3 });
    expect(entered).toMatchObject({ handled: true, commit: "active" });
    expect(reduceSuggestionKey("Enter", { open: false, activeIndex: 1, count: 3 }).handled).toBe(false);
    expect(reduceSuggestionKey("Escape", { open: true, activeIndex: 1, count: 3 })).toMatchObject({
      handled: true,
      state: { open: false, activeIndex: -1 },
      close: true
    });
    expect(reduceSuggestionKey("Escape", closed).handled).toBe(false);
    expect(reduceSuggestionKey("Tab", closed).handled).toBe(false);
    expect(reduceSuggestionKey("ArrowDown", { open: false, activeIndex: -1, count: 0 })).toMatchObject({
      handled: true,
      state: { open: false, activeIndex: -1 }
    });
  });
});
