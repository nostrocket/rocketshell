import { describe, expect, it } from "vitest";
import { SHORTCUTS, formatShortcut, matchShortcut, platformForUserAgent, shortcutDefinitions, shortcutKeyLabel, shortcutMatches } from "./shortcuts.js";

describe("shortcuts", () => {
  it("detects the platform from the user agent", () => {
    expect(platformForUserAgent("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)")).toBe("mac");
    expect(platformForUserAgent("Mozilla/5.0 (X11; Linux x86_64)")).toBe("other");
    expect(platformForUserAgent("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)")).toBe("mac");
  });

  it("formats platform-appropriate modifier labels", () => {
    const keys = { mod: true, alt: true, key: "ArrowLeft" };
    expect(formatShortcut(keys, "mac")).toBe("⌘⌥←");
    expect(formatShortcut(keys, "other")).toBe("Ctrl+Alt+Left");
    expect(formatShortcut({ mod: true, shift: true, key: "k" }, "other")).toBe("Ctrl+Shift+K");
    expect(shortcutKeyLabel("Escape", "mac")).toBe("Esc");
  });

  it("matches only the active platform modifier and exact key shape", () => {
    const keys = { mod: true, alt: true, key: "d" };
    expect(shortcutMatches(keys, { key: "d", metaKey: true, altKey: true }, "mac")).toBe(true);
    expect(shortcutMatches(keys, { key: "d", ctrlKey: true, altKey: true }, "mac")).toBe(false);
    expect(shortcutMatches(keys, { key: "d", ctrlKey: true, altKey: true }, "other")).toBe(true);
    expect(shortcutMatches(keys, { key: "d", metaKey: true, altKey: true, shiftKey: true }, "mac")).toBe(false);
  });

  it("resolves every documented shortcut id", () => {
    expect(matchShortcut({ key: "k", metaKey: true }, "mac")).toBe("open-palette");
    expect(matchShortcut({ key: "Escape" }, "mac")).toBe("close-overlay");
    expect(matchShortcut({ key: "ArrowRight", metaKey: true, altKey: true }, "mac")).toBe("next-window");
    expect(matchShortcut({ key: "ArrowLeft", metaKey: true, altKey: true }, "mac")).toBe("previous-window");
    expect(matchShortcut({ key: "D", ctrlKey: true, altKey: true }, "other")).toBe("show-desktop");
    expect(matchShortcut({ key: "z", ctrlKey: true, altKey: true }, "other")).toBe("undo-close");
    expect(matchShortcut({ key: "z", metaKey: true }, "mac")).toBeUndefined();
  });

  it("provides labeled shortcut definitions for preferences", () => {
    const definitions = shortcutDefinitions("other");
    expect(definitions).toHaveLength(SHORTCUTS.length);
    expect(definitions.find((entry) => entry.id === "open-palette")?.keysLabel).toBe("Ctrl+K");
    expect(definitions.every((entry) => entry.label.length > 0 && entry.description.length > 0)).toBe(true);
  });
});
