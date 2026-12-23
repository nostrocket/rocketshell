import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (name: string) => readFileSync(new URL(`./${name}`, import.meta.url), "utf8");
const compose = read("compose-view.ts");
const revise = read("revise-view.ts");
const styles = read("styles.css");

describe("problem composer UX acceptance checklist", () => {
  it("gives parent loading and failure states a busy indicator and retry action", () => {
    expect(compose).toContain("aria-busy");
    expect(compose).toContain('id="retry-parent"');
    expect(compose).toContain("retryParent.hidden = false");
    expect(compose).toContain("loadParent(parentId)");
  });

  it("separates edit waiting loading states from retryable load failures", () => {
    expect(revise).toContain("renderWaiting(\"Loading problem…\", { loading: true })");
    expect(revise).toContain("renderWaiting(\"Problem unavailable\", { retry: true })");
    expect(revise).toContain('id="retry-load"');
    expect(revise).toContain('id="reload-problem"');
  });

  it("keeps touch targets, visible focus, reduced motion, and theme tokens", () => {
    expect(styles).toMatch(/\.parent-retry \{[^}]*min-height: 44px/);
    expect(styles).toMatch(/\.parent-row button, \.mode-revise \.parent-add button \{ min-height: 44px/);
    expect(styles).toContain(":focus-visible");
    expect(compose).toContain("prefers-reduced-motion: reduce");
    expect(revise).toContain("prefers-reduced-motion: reduce");
    expect(styles).toMatch(/\.mode-compose\s*\{[^}]*--c-paper:\s*var\(--theme-bg/);
    expect(styles).toMatch(/\.mode-revise\s*\{[^}]*--bg:\s*var\(--theme-bg/);
  });
});