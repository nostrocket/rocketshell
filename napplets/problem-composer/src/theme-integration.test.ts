import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const styles = readFileSync(new URL("./styles.css", import.meta.url), "utf8");
const main = readFileSync(new URL("./main.ts", import.meta.url), "utf8");

describe("composer theme integration", () => {
  it("routes shell theme tokens into both compose and revise modes", () => {
    expect(styles).toMatch(/\.mode-compose\s*\{[^}]*--c-paper:\s*var\(--theme-bg/);
    expect(styles).toMatch(/\.mode-compose\s*\{[^}]*--c-ink:\s*var\(--theme-fg/);
    expect(styles).toMatch(/\.mode-revise\s*\{[^}]*--bg:\s*var\(--theme-bg/);
    expect(main).toContain("applyThemeToTarget(document.documentElement, theme)");
    expect(main).toContain("themeGet()");
    expect(main).toContain("themeOnChanged(applyTheme)");
  });
});
