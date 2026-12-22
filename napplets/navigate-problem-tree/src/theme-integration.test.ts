import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const styles = readFileSync(new URL("./styles.css", import.meta.url), "utf8");
const main = readFileSync(new URL("./main.ts", import.meta.url), "utf8");

describe("navigate-problem-tree theme integration", () => {
  it("applies shell theme tokens before rendering and follows updates", () => {
    expect(main).toContain("subscribeTheme();");
    expect(main).toContain("themeGet()");
    expect(main).toContain("themeOnChanged(applyTheme)");
    expect(styles).toMatch(/html, body, #app \{[^}]*background: var\(--bg\)/);
    expect(styles).toContain("background: var(--panel)");
  });
});
