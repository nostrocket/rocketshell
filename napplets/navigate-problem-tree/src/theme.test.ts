import { describe, expect, it } from "vitest";
import { applyThemeToRoot, validateThemeColors } from "./theme";

function target() {
  const properties = new Map<string, string>();
  return {
    properties,
    style: { setProperty(name: string, value: string) { properties.set(name, value); } }
  };
}

describe("navigate-problem-tree theme", () => {
  it("validates six-digit shell hex colors", () => {
    expect(validateThemeColors({ colors: { background: "#141413", text: "#f5f5f0", primary: "#bef264" } }))
      .toEqual({ background: "#141413", text: "#f5f5f0", primary: "#bef264" });
    expect(validateThemeColors({ colors: { background: "#141413", text: "#f5f5f0", primary: "lime" } }))
      .toBeUndefined();
    expect(validateThemeColors(null)).toBeUndefined();
  });

  it("applies dark tokens and opaque derived surfaces", () => {
    const sink = target();
    expect(applyThemeToRoot(sink, { colors: { background: "#141413", text: "#f5f5f0", primary: "#bef264" } })).toBe(true);
    expect(sink.properties.get("--bg")).toBe("#141413");
    expect(sink.properties.get("--fg")).toBe("#f5f5f0");
    expect(sink.properties.get("--blue")).toBe("#bef264");
    expect(sink.properties.get("--on-blue")).toBe("#141413");
    expect(sink.properties.get("--surface")).toBe("color-mix(in srgb, #f5f5f0 2%, #141413)");
    expect(sink.properties.get("--panel")).toBe("color-mix(in srgb, #f5f5f0 6%, #141413)");
    expect(sink.properties.get("--line")).toBe("color-mix(in srgb, #f5f5f0 18%, #141413)");
  });

  it("leaves existing tokens alone for an invalid theme", () => {
    const sink = target();
    sink.properties.set("--bg", "#fff");
    expect(applyThemeToRoot(sink, { colors: { background: "#fff", text: "black", primary: "#fff" } })).toBe(false);
    expect(sink.properties.get("--bg")).toBe("#fff");
  });
});
