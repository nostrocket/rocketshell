import { describe, expect, it } from "vitest";
import { PALETTE_GROUP_ORDER, filterPaletteGroups, flattenPaletteGroups, paletteItemCount, paletteOptionId, type PaletteGroup } from "./palette-model.js";

const groups: readonly PaletteGroup[] = [
  { id: "windows", label: "Open windows", items: [{ id: "window:a", group: "windows", label: "Rocket viewer", description: "Open window" }] },
  { id: "apps", label: "Installed apps", items: [
    { id: "app:rocket", group: "apps", label: "Create Rocket", keywords: ["publish", "deploy"] },
    { id: "app:tree", group: "apps", label: "Problem Tracker", keywords: ["rocket", "dag"] }
  ] },
  { id: "recents", label: "Recent", items: [] },
  { id: "actions", label: "Shell actions", items: [{ id: "action:prefs", group: "actions", label: "Preferences", description: "Theme and relays" }] }
];

describe("palette model", () => {
  it("keeps canonical group order and drops empty groups for an empty query", () => {
    const filtered = filterPaletteGroups(groups, "   ");
    expect(filtered.map((group) => group.id)).toEqual(["windows", "apps", "actions"]);
    expect(PALETTE_GROUP_ORDER.map((group) => group.id)).toEqual(["windows", "apps", "recents", "actions"]);
  });

  it("ranks prefix matches above keyword and description matches", () => {
    const rocket = filterPaletteGroups(groups, "rocket");
    expect(rocket[0]?.id).toBe("windows");
    expect(rocket.find((group) => group.id === "apps")?.items.map((item) => item.id)).toEqual(["app:rocket", "app:tree"]);
  });

  it("requires every token to match across fields", () => {
    const result = filterPaletteGroups(groups, "rocket dag");
    expect(result).toHaveLength(1);
    expect(result[0]?.items.map((item) => item.id)).toEqual(["app:tree"]);
    expect(filterPaletteGroups(groups, "rocket nothing")).toEqual([]);
  });

  it("flattens and counts visible options", () => {
    const filtered = filterPaletteGroups(groups, "");
    expect(paletteItemCount(filtered)).toBe(4);
    expect(flattenPaletteGroups(filtered).map((item) => item.id)).toEqual(["window:a", "app:rocket", "app:tree", "action:prefs"]);
  });

  it("builds stable DOM-safe option ids", () => {
    expect(paletteOptionId("app:cat_123")).toBe("palette-option-app_cat_123");
    expect(paletteOptionId("recent:coordinate:30023:abc:dtag")).toBe("palette-option-recent_coordinate_30023_abc_dtag");
  });
});
