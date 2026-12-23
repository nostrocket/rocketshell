import { describe, expect, it } from "vitest";
import { RECENTS_LIMIT, RECENTS_STORAGE_KEY, addRecentEntry, createRecentsStore, parseRecents, recentEntryKey, removeRecentEntry, type RecentEntry } from "./recents-store.js";

const memoryStorage = (): Pick<Storage, "getItem" | "setItem" | "removeItem"> => {
  const values = new Map<string, string>();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value); },
    removeItem: (key) => { values.delete(key); }
  };
};

describe("recents store", () => {
  it("parses only valid unique entries and bounds their size", () => {
    const raw = JSON.stringify([
      { kind: "installed", catalogId: "cat_1", title: "One" },
      { kind: "installed", catalogId: "cat_1", title: "One" },
      { kind: "coordinate", coordinate: "30023:abc:dtag", title: "Coordinate" },
      { kind: "installed", catalogId: "", title: "Missing catalog" },
      { kind: "other", title: "Unknown" },
      { kind: "installed", catalogId: "cat_2", title: "" }
    ]);
    expect(parseRecents(raw)).toEqual([
      { kind: "installed", catalogId: "cat_1", title: "One" },
      { kind: "coordinate", coordinate: "30023:abc:dtag", title: "Coordinate" }
    ]);
    expect(parseRecents("not json")).toEqual([]);
    expect(parseRecents(null)).toEqual([]);
  });

  it("moves reopened entries to the front and trims to the limit", () => {
    let entries: readonly RecentEntry[] = [];
    for (let index = 0; index < RECENTS_LIMIT + 2; index += 1) {
      entries = addRecentEntry(entries, { kind: "installed", catalogId: "cat_" + index, title: "App " + index });
    }
    expect(entries).toHaveLength(RECENTS_LIMIT);
    expect(entries[0]?.kind === "installed" && entries[0].catalogId).toBe("cat_" + (RECENTS_LIMIT + 1));
    const existing = entries[entries.length - 1];
    if (!existing) throw new Error("expected an entry");
    const moved = addRecentEntry(entries, existing);
    expect(moved[0]).toEqual(existing);
    expect(moved).toHaveLength(RECENTS_LIMIT);
    expect(removeRecentEntry(moved, existing)).toHaveLength(RECENTS_LIMIT - 1);
  });

  it("persists, removes, and clears through the store", () => {
    const storage = memoryStorage();
    const store = createRecentsStore(storage);
    const entry: RecentEntry = { kind: "installed", catalogId: "cat_a", title: "Alpha" };
    store.add(entry);
    expect(recentEntryKey(entry)).toBe("installed:cat_a");
    expect(store.get()).toEqual([entry]);
    expect(storage.getItem(RECENTS_STORAGE_KEY)).toContain("cat_a");
    store.remove(entry);
    expect(store.get()).toEqual([]);
    expect(storage.getItem(RECENTS_STORAGE_KEY)).toBeNull();
    store.add(entry);
    store.clear();
    expect(storage.getItem(RECENTS_STORAGE_KEY)).toBeNull();
  });
});
