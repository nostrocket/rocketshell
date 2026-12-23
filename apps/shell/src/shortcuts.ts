export type ShortcutId =
  | "open-palette"
  | "close-overlay"
  | "previous-window"
  | "next-window"
  | "show-desktop"
  | "undo-close";

export interface ShortcutKeys {
  readonly mod?: boolean;
  readonly alt?: boolean;
  readonly shift?: boolean;
  readonly key: string;
}

export interface ShortcutDefinition {
  readonly id: ShortcutId;
  readonly label: string;
  readonly description: string;
  readonly keys: ShortcutKeys;
}

export interface KeyboardEventLike {
  readonly key: string;
  readonly metaKey?: boolean;
  readonly ctrlKey?: boolean;
  readonly altKey?: boolean;
  readonly shiftKey?: boolean;
}

export type ShortcutPlatform = "mac" | "other";

export const SHORTCUTS: readonly ShortcutDefinition[] = [
  { id: "open-palette", label: "Open command palette", description: "Search open windows, installed apps, recents, and shell actions.", keys: { mod: true, key: "k" } },
  { id: "close-overlay", label: "Close panel, palette, or dialog", description: "Dismiss the active shell overlay and return focus.", keys: { key: "Escape" } },
  { id: "previous-window", label: "Focus previous window", description: "Cycle focus to the previous open window without hiding others.", keys: { mod: true, alt: true, key: "ArrowLeft" } },
  { id: "next-window", label: "Focus next window", description: "Cycle focus to the next open window without hiding others.", keys: { mod: true, alt: true, key: "ArrowRight" } },
  { id: "show-desktop", label: "Show desktop / restore windows", description: "Hide all windows or restore them to their saved places.", keys: { mod: true, alt: true, key: "d" } },
  { id: "undo-close", label: "Undo last window close", description: "Reopen and restore the most recently closed window in this session.", keys: { mod: true, alt: true, key: "z" } }
];

export const platformForUserAgent = (value: string): ShortcutPlatform =>
  /mac|iphone|ipad|ipod/i.test(value) ? "mac" : "other";

const keyLabels: Readonly<Record<string, { readonly mac: string; readonly other: string }>> = {
  arrowleft: { mac: "←", other: "Left" },
  arrowright: { mac: "→", other: "Right" },
  arrowup: { mac: "↑", other: "Up" },
  arrowdown: { mac: "↓", other: "Down" },
  escape: { mac: "Esc", other: "Esc" }
};

export const shortcutKeyLabel = (key: string, platform: ShortcutPlatform): string => {
  const named = keyLabels[key.toLowerCase()];
  if (named) return named[platform];
  return key.length === 1 ? key.toUpperCase() : key;
};

export const formatShortcut = (keys: ShortcutKeys, platform: ShortcutPlatform): string => {
  const pieces: string[] = [];
  if (keys.mod) pieces.push(platform === "mac" ? "⌘" : "Ctrl");
  if (keys.alt) pieces.push(platform === "mac" ? "⌥" : "Alt");
  if (keys.shift) pieces.push(platform === "mac" ? "⇧" : "Shift");
  pieces.push(shortcutKeyLabel(keys.key, platform));
  return pieces.join(platform === "mac" ? "" : "+");
};

export const shortcutMatches = (keys: ShortcutKeys, event: KeyboardEventLike, platform: ShortcutPlatform): boolean => {
  const wantMod = keys.mod === true;
  const wantAlt = keys.alt === true;
  const wantShift = keys.shift === true;
  const mod = platform === "mac" ? event.metaKey === true : event.ctrlKey === true;
  const oppositeMod = platform === "mac" ? event.ctrlKey === true : event.metaKey === true;
  if (mod !== wantMod || oppositeMod) return false;
  if ((event.altKey === true) !== wantAlt) return false;
  if ((event.shiftKey === true) !== wantShift) return false;
  return event.key.toLowerCase() === keys.key.toLowerCase();
};

export const shortcutDefinitions = (
  platform: ShortcutPlatform
): readonly (ShortcutDefinition & { readonly keysLabel: string })[] =>
  SHORTCUTS.map((definition) => ({ ...definition, keysLabel: formatShortcut(definition.keys, platform) }));

export const matchShortcut = (event: KeyboardEventLike, platform: ShortcutPlatform): ShortcutId | undefined => {
  for (const definition of SHORTCUTS) {
    if (shortcutMatches(definition.keys, event, platform)) return definition.id;
  }
  return undefined;
};
