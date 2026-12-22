/*
  NAP-THEME color validation for View Problem. Theme colors become CSS custom
  properties, so only six-digit hex values are accepted.
*/
export interface ThemePalette {
  background: string;
  text: string;
  primary: string;
}

export interface ThemeTarget {
  style: {
    setProperty(name: string, value: string): void;
  };
}

const HEX_COLOR = /^#[0-9a-f]{6}$/i;

export function validateThemeColors(theme: unknown): ThemePalette | undefined {
  if (!theme || typeof theme !== "object") return undefined;
  const colors = (theme as { colors?: unknown }).colors;
  if (!colors || typeof colors !== "object") return undefined;
  const { background, text, primary } = colors as { background?: unknown; text?: unknown; primary?: unknown };
  if (typeof background !== "string" || typeof text !== "string" || typeof primary !== "string") return undefined;
  if (![background, text, primary].every((value) => HEX_COLOR.test(value))) return undefined;
  return { background, text, primary };
}

const mix = (color: string, weight: number, other: string): string =>
  `color-mix(in srgb, ${color} ${weight}%, ${other})`;

/** Applies the shell palette and contrast-safe derived tokens to the document root. */
export function applyThemeToRoot(target: ThemeTarget, theme: unknown): boolean {
  const palette = validateThemeColors(theme);
  if (!palette) return false;
  const { background, text, primary } = palette;
  const set = (name: string, value: string): void => { target.style.setProperty(name, value); };
  set("--bg", background);
  set("--fg", text);
  set("--fg-soft", mix(text, 88, background));
  set("--muted", mix(text, 62, background));
  set("--faint", mix(text, 44, background));
  set("--line", mix(text, 18, background));
  set("--surface", mix(text, 5, background));
  set("--surface-strong", mix(text, 9, background));
  set("--blue", primary);
  set("--blue-dark", mix(primary, 82, text));
  set("--on-blue", background);
  set("--error", mix("#d64545", 68, text));
  set("--error-bg", mix("#d64545", 14, background));
  set("--success", mix("#2e9e5b", 68, text));
  set("--success-bg", mix("#2e9e5b", 14, background));
  set("--open", mix("#2e9e5b", 68, text));
  set("--open-bg", mix("#2e9e5b", 14, background));
  set("--claimed", mix("#c58a24", 68, text));
  set("--claimed-bg", mix("#c58a24", 16, background));
  set("--patched", mix("#8b5cf6", 68, text));
  set("--patched-bg", mix("#8b5cf6", 16, background));
  set("--closed", mix("#8b93a1", 68, text));
  set("--closed-bg", mix("#8b93a1", 16, background));
  return true;
}
