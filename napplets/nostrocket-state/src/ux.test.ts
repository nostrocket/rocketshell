import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (name: string) => readFileSync(new URL(`./${name}`, import.meta.url), "utf8");
const main = read("main.ts");
const styles = read("styles.css");

describe("nostrocket state UX acceptance checklist", () => {
  it("marks loading busy and gives pending-request failures a retry action", () => {
    expect(main).toContain('role="status" aria-busy="true"');
    expect(main).toContain('id="retry-pending"');
    expect(main).toContain("void activateRocket(selectedCoordinate, currentRelays)");
  });

  it("keeps visible focus, reduced motion, and theme tokens", () => {
    expect(styles).toContain(":focus-visible { outline: 3px solid var(--primary)");
    expect(styles).toContain("prefers-reduced-motion: reduce");
    expect(main).toContain("prefers-reduced-motion: reduce");
    expect(main).toContain("themeOnChanged(applyTheme)");
  });
});