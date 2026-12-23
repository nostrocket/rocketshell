import { describe, expect, it } from "vitest";
import { emptyWorkspaceVisible, nextWindowId, orderedWindowIds } from "./window-switcher.js";

describe("window switcher", () => {
  it("cycles forward and backward with wrap-around", () => {
    const ids = ["a", "b", "c"];
    expect(nextWindowId(ids, "a", "next")).toBe("b");
    expect(nextWindowId(ids, "c", "next")).toBe("a");
    expect(nextWindowId(ids, "a", "previous")).toBe("c");
    expect(nextWindowId(ids, "b", "previous")).toBe("a");
  });

  it("handles missing focus and empty window lists", () => {
    expect(nextWindowId([], undefined, "next")).toBeUndefined();
    expect(nextWindowId(["a"], "a", "next")).toBe("a");
    expect(nextWindowId(["a", "b"], undefined, "next")).toBe("a");
    expect(nextWindowId(["a", "b"], undefined, "previous")).toBe("b");
  });

  it("reorders ids without duplication or out-of-range positions", () => {
    expect(orderedWindowIds(["a", "b", "c"], "c", 0)).toEqual(["c", "a", "b"]);
    expect(orderedWindowIds(["a", "b", "c"], "a", 2)).toEqual(["b", "c", "a"]);
    expect(orderedWindowIds(["a", "b"], "a", -5)).toEqual(["a", "b"]);
    expect(orderedWindowIds(["a", "b"], "b", 99)).toEqual(["a", "b"]);
  });

  it("shows the empty workspace only when no windows remain", () => {
    expect(emptyWorkspaceVisible(0)).toBe(true);
    expect(emptyWorkspaceVisible(1)).toBe(false);
  });
});
