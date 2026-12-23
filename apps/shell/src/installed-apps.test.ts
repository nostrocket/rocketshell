import { describe, expect, it } from "vitest";
import { REMOVED_APPS_STORAGE_KEY, addRemovedAppId, clearRemovedAppIds, installedAppFromRecord, parseRemovedAppIds, readRemovedAppIds } from "./installed-apps.js";

const memoryStorage = () => {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); }
  };
};

describe("installed apps storage", () => {
  it("parses valid removed ids and ignores invalid data", () => {
    expect(parseRemovedAppIds(null)).toEqual([]);
    expect(parseRemovedAppIds("not json")).toEqual([]);
    expect(parseRemovedAppIds(JSON.stringify(["cat_a", 4, "", "cat_a", "cat_b"]))).toEqual(["cat_a", "cat_b"]);
  });

  it("tracks and clears removed apps in storage", () => {
    const storage = memoryStorage();
    expect(addRemovedAppId(storage, "cat_a")).toEqual(["cat_a"]);
    expect(addRemovedAppId(storage, "cat_b")).toEqual(["cat_a", "cat_b"]);
    expect(readRemovedAppIds(storage)).toEqual(["cat_a", "cat_b"]);
    clearRemovedAppIds(storage);
    expect(storage.getItem(REMOVED_APPS_STORAGE_KEY)).toBeNull();
    expect(readRemovedAppIds(storage)).toEqual([]);
  });
});

describe("installed app info", () => {
  it("maps a verified record to app info with provenance and declared domains", () => {
    const record = {
      catalogId: "cat_" + "a".repeat(64),
      artifactHash: "b".repeat(64),
      manifest: {
        title: "Demo",
        description: "A demo app",
        pubkey: "c".repeat(64),
        requiredDomains: ["shell"],
        optionalDomains: ["theme"]
      },
      provenance: { type: "remote" as const, event: { pubkey: "d".repeat(64), id: "e".repeat(64) } }
    } as unknown as Parameters<typeof installedAppFromRecord>[0];
    const info = installedAppFromRecord(record, false);
    expect(info.title).toBe("Demo");
    expect(info.builtIn).toBe(false);
    expect(info.provenance).toBe("remote");
    expect(info.authorPubkey).toBe("d".repeat(64));
    expect(info.requiredDomains).toEqual(["shell"]);
    expect(info.optionalDomains).toEqual(["theme"]);
  });
});
