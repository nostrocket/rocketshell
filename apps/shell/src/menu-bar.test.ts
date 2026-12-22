import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

describe("shell menu bar", () => {
  const html = readFileSync(resolve(import.meta.dirname, "../index.html"), "utf8");

  it("keeps profile menu leftmost and groups Rocket actions before problems", () => {
    const cluster = html.slice(html.indexOf('<div class="menu-cluster">'), html.indexOf('<div id="account-popover"'));
    expect(cluster.indexOf('id="profile-menu-trigger"')).toBeGreaterThan(-1);
    expect(cluster.indexOf('id="profile-menu-trigger"')).toBeLessThan(cluster.indexOf('id="new-rocket-trigger"'));
    expect(cluster.indexOf('id="new-rocket-trigger"')).toBeLessThan(cluster.indexOf('id="rockets-viewer-trigger"'));
    expect(cluster.indexOf('id="rockets-viewer-trigger"')).toBeLessThan(cluster.indexOf('id="dag-viewer-trigger"'));
    expect(cluster).toContain("<span>New Rocket</span>");
    expect(cluster).toContain(">View Rockets</button>");
    expect(cluster).toContain('<svg viewBox="0 0 24 24" aria-hidden="true">');
    expect(cluster).toContain(">Problem Tracker</button>");
  });

  it("shows startup errors in full instead of truncating them", () => {
    const css = readFileSync(resolve(import.meta.dirname, "style.css"), "utf8");
    const main = readFileSync(resolve(import.meta.dirname, "main.ts"), "utf8");
    const errorRule = css.match(/#status\[data-state="error"\]\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(errorRule).toContain("white-space: normal");
    expect(errorRule).toContain("text-overflow: clip");
    expect(errorRule).toContain("overflow-wrap: anywhere");
    expect(main).toContain('status.dataset.state = "error"');
    expect(main).toContain("status.title = message");
  });

  it("shows a responsive commit link in the menu tools", () => {
    const style = readFileSync(resolve(import.meta.dirname, "style.css"), "utf8");
    const tools = html.slice(html.indexOf('<div class="menu-tools">'));
    expect(tools).toContain('id="commit-link"');
    expect(tools).toContain('target="_blank"');
    expect(style).toMatch(/@media \(max-width: 56rem\)\s*\{\s*\.commit-link\s*\{\s*display:\s*none;/);
  });
});
