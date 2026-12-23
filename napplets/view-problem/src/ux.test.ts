import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (name: string) => readFileSync(new URL(`./${name}`, import.meta.url), "utf8");
const main = read("main.ts");
const styles = read("styles.css");

describe("view problem UX acceptance checklist", () => {
  it("marks loading as busy and gives failed views a reload action", () => {
    expect(main).toContain('role="status" aria-busy="true"');
    expect(main).toContain('id="reload-problem"');
    expect(main).toContain("void loadProblem(problem.coordinate)");
    expect(main).not.toContain("reopen to retry");
    expect(main).toContain("Use Reload to try again.");
  });

  it("keeps touch targets, visible focus, reduced motion, and theme tokens", () => {
    expect(styles).toMatch(/\.topbar button,\.related-action \{[^}]*min-height:44px/);
    expect(styles).toMatch(/\.comment-entry button \{[^}]*min-height:44px/);
    expect(styles).toContain(":focus-visible");
    expect(styles).toContain("@media(prefers-reduced-motion:reduce)");
    expect(main).toContain("prefers-reduced-motion: reduce");
  });
});