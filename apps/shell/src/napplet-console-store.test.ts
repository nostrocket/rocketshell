import { describe, expect, it, vi } from "vitest";
import { createNappletConsoleStore } from "./napplet-console-store.js";

const message = (value: string, level: "log" | "error" = "log") => ({ level, timestamp: 100, args: [value] } as const);

describe("napplet console store", () => {
  it("keeps instance logs separate and bounded", () => {
    const store = createNappletConsoleStore(2);
    store.append("first", message("one"));
    store.append("second", message("other"));
    store.append("first", message("two"));
    store.append("first", message("three"));
    expect(store.list("first").map((entry) => entry.args[0])).toEqual(["two", "three"]);
    expect(store.list("second").map((entry) => entry.args[0])).toEqual(["other"]);
  });

  it("notifies subscribers and clears only requested instance", () => {
    const store = createNappletConsoleStore();
    const listener = vi.fn();
    store.subscribe(listener);
    store.append("first", message("one"));
    store.append("second", message("two"));
    store.clear("first");
    expect(store.list("first")).toEqual([]);
    expect(store.list("second")).toHaveLength(1);
    expect(listener).toHaveBeenLastCalledWith("first");
  });
});
