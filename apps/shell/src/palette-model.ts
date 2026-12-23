export type PaletteGroupId = "windows" | "apps" | "recents" | "actions";

export interface PaletteItem {
  readonly id: string;
  readonly group: PaletteGroupId;
  readonly label: string;
  readonly description?: string;
  readonly keywords?: readonly string[];
  /** Optional trailing hint such as "Window", "Built-in", or a shortcut. */
  readonly hint?: string;
  readonly iconUrl?: string;
  readonly initial?: string;
}

export interface PaletteGroup {
  readonly id: PaletteGroupId;
  readonly label: string;
  readonly items: readonly PaletteItem[];
}

export const PALETTE_GROUP_ORDER: readonly { readonly id: PaletteGroupId; readonly label: string }[] = [
  { id: "windows", label: "Open windows" },
  { id: "apps", label: "Installed apps" },
  { id: "recents", label: "Recent" },
  { id: "actions", label: "Shell actions" }
];

const normalize = (value: string): string => value.trim().toLocaleLowerCase();

const scoreItem = (item: PaletteItem, tokens: readonly string[]): number => {
  const label = normalize(item.label);
  const description = normalize(item.description ?? "");
  const keywords = (item.keywords ?? []).map(normalize);
  let total = 0;
  for (const token of tokens) {
    const labelIndex = label.indexOf(token);
    if (labelIndex === 0) total += 100;
    else if (labelIndex > 0) total += 60 - Math.min(labelIndex, 20);
    else if (keywords.some((keyword) => keyword.startsWith(token))) total += 45;
    else if (keywords.some((keyword) => keyword.includes(token))) total += 30;
    else if (description.includes(token)) total += 20;
    else return 0;
  }
  return total;
};

/** Filters and ranks each group while keeping the canonical group order. */
export const filterPaletteGroups = (
  groups: readonly PaletteGroup[],
  query: string
): readonly PaletteGroup[] => {
  const tokens = normalize(query).split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return groups.filter((group) => group.items.length > 0);
  return PALETTE_GROUP_ORDER.flatMap(({ id }) => {
    const group = groups.find((candidate) => candidate.id === id);
    if (!group) return [];
    const ranked = group.items
      .map((item, index) => ({ item, index, score: scoreItem(item, tokens) }))
      .filter((entry) => entry.score > 0)
      .sort((left, right) => right.score - left.score || left.index - right.index)
      .map((entry) => entry.item);
    return ranked.length > 0 ? [{ ...group, items: ranked }] : [];
  });
};

export const flattenPaletteGroups = (groups: readonly PaletteGroup[]): readonly PaletteItem[] =>
  groups.flatMap((group) => group.items);

export const paletteItemCount = (groups: readonly PaletteGroup[]): number =>
  groups.reduce((total, group) => total + group.items.length, 0);

/** Stable option ids for aria-activedescendant and pointer activation. */
export const paletteOptionId = (itemId: string): string => "palette-option-" + itemId.replace(/[^a-zA-Z0-9_-]/g, "_");
