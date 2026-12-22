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

export function applyThemeToTarget(target: ThemeTarget, theme: unknown): boolean {
  const palette = validateThemeColors(theme);
  if (!palette) return false;
  target.style.setProperty("--bg", palette.background);
  target.style.setProperty("--fg", palette.text);
  target.style.setProperty("--accent", palette.primary);
  target.style.backgroundColor = palette.background;
  target.style.color = palette.text;
  return true;
}
