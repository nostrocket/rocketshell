import { describe, expect, it } from "vitest";
import { applyThemeToTarget, validateThemeColors, type ThemeTarget } from "./theme";

function createTarget(): ThemeTarget & { properties: Map<string, string> } {
  const properties = new Map<string, string>();
  return {
    properties,
    style: {
      setProperty(name, value) { properties.set(name, value); },
      backgroundColor: "",
      color: ""
    }
  };
}

describe("theme helpers", () => {
  it("accepts hex colors and rejects malformed payloads", () => {
    expect(validateThemeColors({ colors: { background: "#101", text: "#F8FAFC", primary: "#0af" } }))
      .toEqual({ background: "#101", text: "#F8FAFC", primary: "#0af" });
    for (const theme of [
      undefined,
      null,
      {},
      { colors: {} },
      { colors: { background: "#fff", text: "#000" } },
      { colors: { background: "black", text: "#fff", primary: "#fff" } },
      { colors: { background: "#ffffff; background: url(x)", text: "#fff", primary: "#fff" } },
      { colors: { background: "#ffff", text: "#fff", primary: "#fff" } }
    ]) {
      expect(validateThemeColors(theme)).toBeUndefined();
    }
  });

  it("applies shell palette and derived tokens for both modes", () => {
    const target = createTarget();
    expect(applyThemeToTarget(target, { colors: { background: "#111827", text: "#f9fafb", primary: "#22c55e" } })).toBe(true);
    expect(target.properties.get("--bg")).toBe("#111827");
    expect(target.properties.get("--fg")).toBe("#f9fafb");
    expect(target.properties.get("--accent")).toBe("#22c55e");
    expect(target.properties.get("--surface")).toBe("color-mix(in srgb, #111827 96%, #f9fafb)");
    expect(target.properties.get("--muted")).toBe("color-mix(in srgb, #f9fafb 62%, transparent)");
    expect(target.properties.get("--theme-bg")).toBe("#111827");
    expect(target.properties.get("--theme-fg")).toBe("#f9fafb");
    expect(target.properties.get("--theme-accent")).toBe("#22c55e");
    expect(target.properties.get("--theme-ground")).toBe("color-mix(in srgb, #f9fafb 5%, #111827)");
    expect(target.properties.get("--theme-error")).toBe("color-mix(in srgb, #d64545 70%, #f9fafb)");
    expect(target.style.backgroundColor).toBe("#111827");
    expect(target.style.color).toBe("#f9fafb");
  });

  it("leaves existing colors alone when validation fails", () => {
    const target = createTarget();
    target.style.backgroundColor = "#000";
    target.style.color = "#fff";
    expect(applyThemeToTarget(target, { colors: { background: "red", text: "#fff", primary: "#fff" } })).toBe(false);
    expect(target.properties.size).toBe(0);
    expect(target.style.backgroundColor).toBe("#000");
    expect(target.style.color).toBe("#fff");
  });
});
