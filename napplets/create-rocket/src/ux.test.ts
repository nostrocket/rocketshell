import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (name: string) => readFileSync(new URL(`./${name}`, import.meta.url), "utf8");
const main = read("main.ts");
const styles = read("styles.css");

describe("create rocket UX acceptance checklist", () => {
  it("keeps stable loading boxes and actionable empty reference states", () => {
    expect(main).toContain('aria-busy="true"');
    expect(main).toContain("No problems found. Create a problem in the tree, then try again.");
    expect(main).toContain("No git repositories found for this account. Add one in your Nostr client, then try again.");
    expect(main).toContain("retryReferences.hidden = problems.length > 0 && repositories.length > 0");
  });

  it("offers a next action after publishing instead of a dead end", () => {
    expect(main).toContain('id="review-success"');
    expect(main).toContain('id="ignite-another"');
    expect(main).toContain("publishedEventId.textContent = id");
    expect(main).toContain("identifierInput.focus()");
  });

  it("keeps touch targets, visible focus, reduced motion, and theme tokens", () => {
    expect(styles).toMatch(/\.text-button \{ min-height:44px/);
    expect(styles).toMatch(/\.choice \{[^}]*min-height:44px/);
    expect(styles).toContain(":focus-visible");
    expect(main).toContain("prefers-reduced-motion: reduce");
  });
});