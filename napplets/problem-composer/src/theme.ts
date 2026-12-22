/*
  NAP-THEME color validation for Problem Composer. Theme colors are rendered as
  CSS custom properties, so only hex values are applied.
*/
export interface ThemePalette {
  background: string;
  text: string;
  primary: string;
}

export interface ThemeTarget {
  style: {
    setProperty(name: string, value: string): void;
    backgroundColor: string;
    color: string;
  };
}

const HEX_COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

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

/** Applies the shell palette and derived tokens shared by both composer modes. */
export function applyThemeToTarget(target: ThemeTarget, theme: unknown): boolean {
  const palette = validateThemeColors(theme);
  if (!palette) return false;
  const { background, text, primary } = palette;
  const set = (name: string, value: string): void => { target.style.setProperty(name, value); };
  const ground = mix(text, 5, background);
  const surface = mix(background, 96, text);
  const line = mix(text, 14, "transparent");
  const muted = mix(text, 62, "transparent");
  const accentHover = mix(primary, 82, text);
  const success = mix("#2e9e5b", 68, text);
  const error = mix("#d64545", 70, text);
  set("--bg", background);
  set("--fg", text);
  set("--accent", primary);
  set("--accent-hover", accentHover);
  set("--surface", surface);
  set("--line", line);
  set("--muted", muted);
  set("--error", error);
  set("--theme-bg", background);
  set("--theme-fg", text);
  set("--theme-accent", primary);
  set("--theme-accent-hover", accentHover);
  set("--theme-surface", surface);
  set("--theme-line", line);
  set("--theme-muted", muted);
  set("--theme-ground", ground);
  set("--theme-field", surface);
  set("--theme-success", success);
  set("--theme-error", error);
  target.style.backgroundColor = background;
  target.style.color = text;
  return true;
}
