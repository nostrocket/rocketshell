export type RecentEntry =
  | { readonly kind: "installed"; readonly catalogId: string; readonly title: string }
  | { readonly kind: "coordinate"; readonly coordinate: string; readonly title: string };

export const RECENTS_STORAGE_KEY = "shell.palette-recents.v1";
export const RECENTS_LIMIT = 8;

export const recentEntryKey = (entry: RecentEntry): string =>
  entry.kind === "installed" ? "installed:" + entry.catalogId : "coordinate:" + entry.coordinate;

const parseEntry = (value: unknown): RecentEntry | undefined => {
  if (!value || typeof value !== "object") return undefined;
  const record = value as Record<string, unknown>;
  if (typeof record.title !== "string" || record.title.trim().length === 0) return undefined;
  if (record.kind === "installed" && typeof record.catalogId === "string" && record.catalogId.length > 0) {
    return { kind: "installed", catalogId: record.catalogId, title: record.title };
  }
  if (record.kind === "coordinate" && typeof record.coordinate === "string" && record.coordinate.length > 0) {
    return { kind: "coordinate", coordinate: record.coordinate, title: record.title };
  }
  return undefined;
};

export const parseRecents = (raw: string | null): readonly RecentEntry[] => {
  if (raw === null) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const entries: RecentEntry[] = [];
    for (const candidate of parsed) {
      const entry = parseEntry(candidate);
      if (!entry) continue;
      const key = recentEntryKey(entry);
      if (seen.has(key)) continue;
      seen.add(key);
      entries.push(entry);
      if (entries.length >= RECENTS_LIMIT) break;
    }
    return entries;
  } catch {
    return [];
  }
};

export const addRecentEntry = (
  entries: readonly RecentEntry[],
  entry: RecentEntry,
  limit = RECENTS_LIMIT
): readonly RecentEntry[] => {
  if (limit <= 0) return [];
  const key = recentEntryKey(entry);
  return [entry, ...entries.filter((candidate) => recentEntryKey(candidate) !== key)].slice(0, limit);
};

export const removeRecentEntry = (entries: readonly RecentEntry[], entry: RecentEntry): readonly RecentEntry[] => {
  const key = recentEntryKey(entry);
  return entries.filter((candidate) => recentEntryKey(candidate) !== key);
};

type RecentStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export interface RecentsStore {
  get(): readonly RecentEntry[];
  add(entry: RecentEntry): readonly RecentEntry[];
  remove(entry: RecentEntry): readonly RecentEntry[];
  clear(): readonly RecentEntry[];
}

export const createRecentsStore = (storage: RecentStorage, key = RECENTS_STORAGE_KEY, limit = RECENTS_LIMIT): RecentsStore => {
  const read = (): readonly RecentEntry[] => parseRecents(storage.getItem(key));
  const write = (entries: readonly RecentEntry[]): readonly RecentEntry[] => {
    try {
      if (entries.length === 0) storage.removeItem(key);
      else storage.setItem(key, JSON.stringify(entries));
    } catch {
      // Private mode or storage pressure must not break opening apps.
    }
    return entries;
  };
  return {
    get: read,
    add(entry) { return write(addRecentEntry(read(), entry, limit)); },
    remove(entry) { return write(removeRecentEntry(read(), entry)); },
    clear() { return write([]); }
  };
};
