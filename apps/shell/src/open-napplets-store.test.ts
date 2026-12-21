import { describe, expect, it, vi } from "vitest";
import { createWindowSessionStore, type WindowSession } from "./open-napplets-store.js";

const memoryStorage = (): Storage => {
  const values = new Map<string, string>();
  return {
    get length() { return values.size; },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => [...values.keys()][index] ?? null,
    removeItem: (key) => { values.delete(key); },
    setItem: (key, value) => { values.set(key, value); }
  };
};

const TREE_ID = "cat_" + "1".repeat(64);
const VIEWER_ID = "cat_" + "2".repeat(64);
const SENDER_ID = "cat_" + "3".repeat(64);

const session: WindowSession = {
  version: 3,
  windows: [
    { windowId: "tree-1", catalogId: TREE_ID, launch: { type: "installed", catalogId: TREE_ID }, hidden: true },
    {
      windowId: "viewer-1", catalogId: VIEWER_ID, hidden: false, replacesWindowId: "tree-1",
      launch: {
        type: "intent", sender: SENDER_ID, convention: "napplet:note/open",
        payload: { target: { type: "event", id: "problem-id" } }
      }
    }
  ],
  focusedWindowId: "viewer-1"
};

describe("window session store", () => {
  it("preserves adjacent DAG and viewer order across refresh", () => {
    const storage = memoryStorage();
    const adjacent: WindowSession = {
      version: 3,
      windows: [
        { windowId: "tree-1", catalogId: TREE_ID, launch: { type: "direct", coordinate: "tree-coordinate" }, hidden: false },
        {
          windowId: "viewer-1", catalogId: VIEWER_ID, hidden: false,
          launch: {
            type: "intent", sender: SENDER_ID, convention: "napplet:note/open",
            payload: { target: { type: "event", id: "problem-id" } }
          }
        }
      ]
    };
    createWindowSessionStore(storage).set(adjacent);
    expect(createWindowSessionStore(storage).get()).toEqual(adjacent);
    expect(createWindowSessionStore(storage).get().windows.map(({ catalogId }) => catalogId)).toEqual([TREE_ID, VIEWER_ID]);
  });

  it("drops stale replacement state when DAG and viewer are both visible", () => {
    const storage = memoryStorage();
    storage.setItem("shell.window-session.v3", JSON.stringify({
      version: 3,
      windows: [
        { windowId: "tree-1", catalogId: TREE_ID, launch: { type: "installed", catalogId: TREE_ID }, hidden: false },
        {
          windowId: "viewer-1", catalogId: VIEWER_ID, hidden: false, replacesWindowId: "tree-1",
          launch: {
            type: "intent", sender: SENDER_ID, convention: "napplet:note/open",
            payload: { target: { type: "event", id: "problem-id" } }
          }
        }
      ]
    }));
    expect(createWindowSessionStore(storage).get().windows).toEqual([
      { windowId: "tree-1", catalogId: TREE_ID, launch: { type: "installed", catalogId: TREE_ID }, hidden: false },
      {
        windowId: "viewer-1", catalogId: VIEWER_ID, hidden: false,
        launch: {
          type: "intent", sender: SENDER_ID, convention: "napplet:note/open",
          payload: { target: { type: "event", id: "problem-id" } }
        }
      }
    ]);
  });

  it("persists direct, installed, and intent-created windows with focus state", () => {
    const storage = memoryStorage();
    createWindowSessionStore(storage).set(session);
    expect(createWindowSessionStore(storage).get()).toEqual(session);
  });

  it("ignores corrupt session entries while retaining valid windows", () => {
    const storage = memoryStorage();
    storage.setItem("shell.window-session.v3", JSON.stringify({
      version: 3,
      windows: [session.windows[0], { windowId: "bad", catalogId: 3, launch: null }],
      focusedWindowId: "tree-1"
    }));
    expect(createWindowSessionStore(storage).get()).toEqual({
      version: 3, windows: [session.windows[0]], focusedWindowId: "tree-1"
    });
  });

  it("discards legacy d-tag-keyed sessions instead of guessing catalog identities", () => {
    const storage = memoryStorage();
    storage.setItem("shell.window-session.v2", JSON.stringify({
      version: 2,
      windows: [{ windowId: "tree-1", dTag: "navigate-problem-tree", launch: { type: "direct", coordinate: "tree-coordinate" }, hidden: false }]
    }));
    storage.setItem("shell.open-napplets", JSON.stringify([{ coordinate: "tree-coordinate", dTag: "navigate-problem-tree" }]));
    expect(createWindowSessionStore(storage).get()).toEqual({ version: 3, windows: [] });

    const store = createWindowSessionStore(storage);
    store.set(session);
    expect(storage.getItem("shell.window-session.v2")).toBeNull();
    expect(storage.getItem("shell.open-napplets")).toBeNull();
  });

  it("reports storage failures without breaking startup", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const storage = memoryStorage();
    storage.getItem = () => { throw new Error("blocked"); };
    expect(createWindowSessionStore(storage).get()).toEqual({ version: 3, windows: [] });
    expect(warn).toHaveBeenCalledWith("Unable to read saved Napplet window session", expect.any(Error));
    warn.mockRestore();
  });
});
