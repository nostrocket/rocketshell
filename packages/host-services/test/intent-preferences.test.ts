import { describe, expect, it } from "vitest";
import { createIntentPreferenceStore } from "../src/index.js";

function memoryStorage(): Pick<Storage, "getItem" | "setItem" | "removeItem"> {
  const values = new Map<string, string>();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key)
  };
}

describe("intent preferences", () => {
  const first = "cat_" + "a".repeat(64);
  const second = "cat_" + "b".repeat(64);
  it("isolates opaque catalog defaults by account and archetype", () => {
    const storage = memoryStorage();
    const store = createIntentPreferenceStore(storage);
    store.set("alice", "profile", first);
    expect(store.get("alice", "profile")).toBe(first);
    expect(store.get("bob", "profile")).toBeUndefined();
    expect(store.get("alice", "article")).toBeUndefined();
    store.remove("alice", "profile");
    expect(store.get("alice", "profile")).toBeUndefined();
    expect(() => store.set("alice", "profile", "viewer-a")).toThrow("opaque catalog identifier");
    storage.setItem("platform:intent-default:v2:alice:profile", "legacy-d-tag");
    expect(store.get("alice", "profile")).toBeUndefined();
  });
  it("ignores legacy v1 d-tag preferences instead of mapping them ambiguously", () => {
    const storage = memoryStorage();
    storage.setItem("platform:intent-default:v1:alice:profile", "viewer-a");
    const store = createIntentPreferenceStore(storage);
    expect(store.get("alice", "profile")).toBeUndefined();
    store.set("alice", "profile", second);
    expect(store.get("alice", "profile")).toBe(second);
  });
});
