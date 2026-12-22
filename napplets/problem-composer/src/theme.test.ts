import { describe, expect, it } from "vitest";
import { applyThemeToTarget, validateThemeColors, type ThemeTarget } from "./theme";

function makeTarget() {
  const properties = new Map<string, string>();
  const target: ThemeTarget = {
    style: {
      setProperty(name, value) { properties.set(name, value); },
      backgroundColor: "",
      color: ""
    }
  };
  return { target, properties };
}

describe("theme helpers", () => {
  it("accepts three- and six-digit hex colors", () => {
    expect(validateThemeColors({ colors: { background: "#101", text: "#F8FAFC", primary: "#0af" } }))
      .toEqual({ background: "#101", text: "#F8FAFC", primary: "#0af" });
  });

  it("rejects missing, non-hex, and injection-prone colors", () => {
    for (const theme of [
      undefined,
      null,
      {},
      { colors: { background: "#fff", text: "#000" } },
      { colors: { background: "black", text: "#fff", primary: "#fff" } },
      { colors: { background: "#ffffff; background: url(x)", text: "#fff", primary: "#fff" } },
      { colors: { background: "#ffff", text: "#fff", primary: "#fff" } }
    ]) {
      expect(validateThemeColors(theme)).toBeUndefined();
    }
  });

  it("applies validated palette to CSS properties and inline colors", () => {
    const { target, properties } = makeTarget();
    expect(applyThemeToTarget(target, { colors: { background: "#111827", text: "#f9fafb", primary: "#22c55e" } })).toBe(true);
    expect(properties.get("--bg")).toBe("#111827");
    expect(properties.get("--fg")).toBe("#f9fafb");
    expect(properties.get("--accent")).toBe("#22c55e");
    expect(target.style.backgroundColor).toBe("#111827");
    expect(target.style.color).toBe("#f9fafb");
  });

  it("leaves the target untouched for an invalid palette", () => {
    const { target, properties } = makeTarget();
    target.style.backgroundColor = "#000";
    target.style.color = "#fff";
    expect(applyThemeToTarget(target, { colors: { background: "red", text: "#fff", primary: "#fff" } })).toBe(false);
    expect(properties.size).toBe(0);
    expect(target.style.backgroundColor).toBe("#000");
    expect(target.style.color).toBe("#fff");
  });
});
