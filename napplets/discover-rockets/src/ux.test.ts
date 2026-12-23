import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (name: string) => readFileSync(new URL(`./${name}`, import.meta.url), "utf8");
const main = read("main.ts");
const styles = read("styles.css");

describe("discover rockets UX acceptance checklist", () => {
  it("marks loading busy and gives empty states a clear action", () => {
    expect(main).toContain('role="status" aria-busy="true"');
    expect(main).toContain('id="clear-filter"');
    expect(main).toContain('id="empty-refresh"');
    expect(main).toContain("No rockets discovered in your web of trust yet.");
    expect(main).toContain("void load()");
  });

  it("keeps touch targets, visible focus, reduced motion, and theme tokens", () => {
    expect(styles).toMatch(/\.toggle \{[^}]*width: 44px; height: 44px; min-height: 44px/);
    expect(styles).toContain(":focus-visible { outline: 3px solid var(--primary)");
    expect(styles).not.toContain(".search input:focus { border-color: var(--primary); outline: none; }");
    expect(styles).toContain("prefers-reduced-motion: reduce");
    expect(main).toContain("prefers-reduced-motion: reduce");
  });
});