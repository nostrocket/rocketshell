import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (name: string) => readFileSync(new URL(`./${name}`, import.meta.url), "utf8");
const main = read("main.ts");
const styles = read("styles.css");

describe("navigate problem tree UX acceptance checklist", () => {
  it("marks setup loading busy and gives empty or disconnected states a recovery action", () => {
    expect(main).toContain('aria-busy="false"');
    expect(main).toContain('aria-busy", "true"');
    expect(main).toContain('id="reload-tree"');
    expect(main).toContain('id="clear-filters"');
    expect(main).toContain("Choose Reload to reconnect.");
    expect(main).not.toContain("composer???");
  });

  it("keeps touch targets, visible focus, reduced motion, and theme tokens", () => {
    expect(styles).toMatch(/#log-child \{ flex: none; min-height: 44px/);
    expect(styles).toMatch(/\.filters button \{ min-width: 0; min-height: 44px/);
    expect(styles).toContain(":focus-visible { outline: 3px solid var(--blue)");
    expect(main).toContain("if (!reducedMotion.matches) gsap.fromTo");
  });
});