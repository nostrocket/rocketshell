import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (name: string) => readFileSync(new URL(`./${name}`, import.meta.url), "utf8");
const main = read("main.ts");
const styles = read("styles.css");
const selector = read("selector.css");

describe("request merits UX acceptance checklist", () => {
  it("marks rocket loading and offers a retry after load failure", () => {
    expect(main).toContain('aria-busy="true"');
    expect(main).toContain('id="rocket-retry"');
    expect(main).toContain("rocketRetry.hidden = false");
    expect(main).toContain("rocketRetry.addEventListener");
  });

  it("offers a next action after publishing instead of a dead end", () => {
    expect(main).toContain('id="review-success"');
    expect(main).toContain('id="request-another"');
    expect(main).toContain("reviewForm.hidden = true");
    expect(main).toContain("textarea(\"problem\").focus()");
  });

  it("keeps touch targets, visible focus, reduced motion, and theme tokens", () => {
    expect(styles).toMatch(/\.type-switch button\{min-height:44px/);
    expect(selector).toMatch(/\.rocket-retry \{[^}]*min-height: 44px/);
    expect(styles).toContain(":focus-visible");
    expect(styles).toContain("prefers-reduced-motion:reduce");
    expect(main).toContain("prefers-reduced-motion: reduce");
  });
});