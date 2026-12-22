import {
  extractRepoAnnouncement,
  getEventD,
  getRepoCloneUrls,
  getRepoDescription,
  getRepoIsPrivate,
  getRepoName,
  getRepoRelays,
  getRepoWebUrls,
  isValidEvent,
  isNewerEvent,
  selectLatestPerAuthor,
  type RepoAnnouncementFields
} from "./events";
import {
  decodeNaddr,
  formatRepoCoordinate,
  normalizePubkey,
  parseRepoCoordinate,
  type RepoCoordinate
} from "./format";
import { KINDS } from "./kinds";
import type { IssueItem, ItemStatusResult, PatchItem, PrItem } from "./items";
import type { NostrEvent } from "./types";

export type ExplorerTab = "overview" | "refs" | "issues" | "patches" | "pull-requests";
export const EXPLORER_TABS: readonly ExplorerTab[] = ["overview", "refs", "issues", "patches", "pull-requests"];
export type DefaultView = "overview" | "issues" | "patches" | "pull-requests";
const DEFAULT_VIEWS: readonly DefaultView[] = ["overview", "issues", "patches", "pull-requests"];

export interface ExplorerConfig {
  defaultView: DefaultView;
  maxItems: number;
  showLegacyReplies: boolean;
}

export const DEFAULT_CONFIG: ExplorerConfig = {
  defaultView: "overview",
  maxItems: 50,
  showLegacyReplies: true
};

export interface ConfigNormalization {
  config: ExplorerConfig;
  warnings: string[];
}

export function normalizeConfig(raw: unknown): ConfigNormalization {
  const warnings: string[] = [];
  const source = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) warnings.push("Config values were not an object; using defaults.");
  let defaultView: DefaultView = DEFAULT_CONFIG.defaultView;
  if (typeof source.defaultView === "string" && (DEFAULT_VIEWS as readonly string[]).includes(source.defaultView)) {
    defaultView = source.defaultView as DefaultView;
  } else if (source.defaultView !== undefined) {
    warnings.push(`Invalid defaultView ${String(source.defaultView)}; using ${DEFAULT_CONFIG.defaultView}.`);
  }
  let maxItems = DEFAULT_CONFIG.maxItems;
  if (typeof source.maxItems === "number" && Number.isFinite(source.maxItems)) {
    maxItems = Math.min(200, Math.max(10, Math.trunc(source.maxItems)));
    if (maxItems !== source.maxItems) warnings.push(`maxItems clamped to ${maxItems}.`);
  } else if (source.maxItems !== undefined) {
    warnings.push(`Invalid maxItems ${String(source.maxItems)}; using ${DEFAULT_CONFIG.maxItems}.`);
  }
  let showLegacyReplies = DEFAULT_CONFIG.showLegacyReplies;
  if (typeof source.showLegacyReplies === "boolean") showLegacyReplies = source.showLegacyReplies;
  else if (source.showLegacyReplies !== undefined) {
    warnings.push(`Invalid showLegacyReplies ${String(source.showLegacyReplies)}; using ${DEFAULT_CONFIG.showLegacyReplies}.`);
  }
  return { config: { defaultView, maxItems, showLegacyReplies }, warnings };
}

export const CONFIG_SCHEMA = {
  type: "object",
  title: "NIP-34 Explorer",
  properties: {
    defaultView: {
      type: "string",
      enum: ["overview", "issues", "patches", "pull-requests"],
      default: "overview",
      description: "Default repository detail tab."
    },
    maxItems: {
      type: "integer",
      minimum: 10,
      maximum: 200,
      default: 50,
      description: "Maximum items displayed per list."
    },
    showLegacyReplies: {
      type: "boolean",
      default: true,
      description: "Show legacy kind 1622/1 replies alongside NIP-22 comments."
    }
  }
} as const;

export const STORAGE_KEYS = {
  selectedRepo: "nip34-explorer:v1:selectedRepo",
  lastTab: "nip34-explorer:v1:lastTab",
  pinnedRepos: "nip34-explorer:v1:pinnedRepos",
  recentSearches: "nip34-explorer:v1:recentSearches"
} as const;

export const MAX_PINS = 100;
export const MAX_PIN_BYTES = 32 * 1024;
export const MAX_RECENT_SEARCHES = 10;

export function parseStoredSelectedRepo(raw: string | null): string | undefined {
  if (typeof raw !== "string" || !raw.trim()) return undefined;
  const trimmed = raw.trim();
  if (trimmed.startsWith("naddr")) {
    const decoded = decodeNaddr(trimmed);
    return decoded.ok ? decoded.coordinate : undefined;
  }
  const coordinate = parseRepoCoordinate(trimmed);
  return coordinate?.raw;
}

export function parseStoredLastTab(raw: string | null): ExplorerTab | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  return (EXPLORER_TABS as readonly string[]).includes(trimmed) ? trimmed as ExplorerTab : undefined;
}

export function normalizePinList(values: readonly unknown[]): string[] {
  const pins: string[] = [];
  for (const value of values) {
    if (typeof value !== "string") continue;
    let coordinate: string | undefined;
    if (value.trim().startsWith("naddr")) {
      const decoded = decodeNaddr(value);
      coordinate = decoded.ok ? decoded.coordinate : undefined;
    } else {
      coordinate = parseRepoCoordinate(value)?.raw;
    }
    if (coordinate && !pins.includes(coordinate)) pins.push(coordinate);
    if (pins.length >= MAX_PINS) break;
  }
  while (pins.length > 0 && JSON.stringify(pins).length >= MAX_PIN_BYTES) pins.pop();
  return pins;
}

export interface StoredPinsResult {
  value: string[] | null;
  warning?: string;
}

export function parseStoredPins(raw: string | null): StoredPinsResult {
  if (raw === null) return { value: [] };
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return { value: null, warning: "Stored pins are not a JSON array; resetting pinned repositories." };
    return { value: normalizePinList(parsed) };
  } catch {
    return { value: null, warning: "Stored pins are not valid JSON; resetting pinned repositories." };
  }
}

export function parseStoredRecentSearches(raw: string | null): string[] {
  if (typeof raw !== "string") return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const searches: string[] = [];
    for (const value of parsed) {
      if (typeof value !== "string") continue;
      const trimmed = value.trim();
      if (!trimmed || searches.includes(trimmed)) continue;
      searches.push(trimmed.slice(0, 120));
      if (searches.length >= MAX_RECENT_SEARCHES) break;
    }
    return searches;
  } catch {
    return [];
  }
}

export type RepoSource = "pinned" | "10018" | "searched";

export interface RepoListItem {
  coordinate: string;
  identifier: string;
  pubkey: string;
  name: string;
  description: string;
  isPrivate: boolean;
  sources: RepoSource[];
  announcementCreatedAt?: number;
  eventId?: string;
  cloneUrls: string[];
  relays: string[];
  webUrls: string[];
  lastStateAt?: number;
}

export function repoItemFromAnnouncement(event: NostrEvent, sources: readonly RepoSource[] = []): RepoListItem | undefined {
  if (!isValidEvent(event) || event.kind !== KINDS.REPO) return undefined;
  const d = getEventD(event);
  if (!d) return undefined;
  const pubkey = event.pubkey.toLowerCase();
  return {
    coordinate: formatRepoCoordinate(pubkey, d),
    identifier: d,
    pubkey,
    name: getRepoName(event),
    description: getRepoDescription(event),
    isPrivate: getRepoIsPrivate(event),
    sources: [...new Set(sources)],
    announcementCreatedAt: event.created_at,
    eventId: event.id,
    cloneUrls: getRepoCloneUrls(event),
    relays: getRepoRelays(event),
    webUrls: getRepoWebUrls(event)
  };
}

export function repoPlaceholder(coordinate: string, sources: readonly RepoSource[]): RepoListItem | undefined {
  const parsed = parseRepoCoordinate(coordinate);
  if (!parsed) return undefined;
  return {
    coordinate: parsed.raw,
    identifier: parsed.identifier,
    pubkey: parsed.pubkey,
    name: parsed.identifier,
    description: "",
    isPrivate: false,
    sources: [...new Set(sources)],
    cloneUrls: [],
    relays: [],
    webUrls: []
  };
}

export function dedupeRepoList(items: readonly RepoListItem[]): RepoListItem[] {
  const byCoordinate = new Map<string, RepoListItem>();
  for (const item of items) {
    const existing = byCoordinate.get(item.coordinate);
    if (!existing) {
      byCoordinate.set(item.coordinate, { ...item, sources: [...new Set(item.sources)] });
      continue;
    }
    const sources = [...new Set([...existing.sources, ...item.sources])];
    const preferNew = (item.announcementCreatedAt ?? -1) > (existing.announcementCreatedAt ?? -1)
      || ((item.announcementCreatedAt ?? -1) === (existing.announcementCreatedAt ?? -1) && item.name !== item.identifier && existing.name === existing.identifier);
    byCoordinate.set(item.coordinate, { ...(preferNew ? item : existing), sources });
  }
  return [...byCoordinate.values()];
}

export function sortRepos(items: readonly RepoListItem[]): RepoListItem[] {
  return [...items].sort((a, b) => {
    const aPinned = a.sources.includes("pinned") ? 0 : 1;
    const bPinned = b.sources.includes("pinned") ? 0 : 1;
    if (aPinned !== bPinned) return aPinned - bPinned;
    const nameCompare = a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
    if (nameCompare !== 0) return nameCompare;
    const dCompare = a.identifier.localeCompare(b.identifier);
    if (dCompare !== 0) return dCompare;
    return a.coordinate.localeCompare(b.coordinate);
  });
}

export function aggregateRepoList(items: readonly RepoListItem[]): RepoListItem[] {
  return sortRepos(dedupeRepoList(items));
}

export function filterRepos(items: readonly RepoListItem[], query: string): RepoListItem[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...items];
  return items.filter((item) =>
    item.name.toLowerCase().includes(needle)
    || item.identifier.toLowerCase().includes(needle)
    || item.pubkey.toLowerCase().includes(needle)
    || item.coordinate.toLowerCase().includes(needle)
    || item.description.toLowerCase().includes(needle)
  );
}

export interface RepoListParseResult {
  coordinates: RepoCoordinate[];
  ignoredTags: number;
  truncated: boolean;
}

export function parseKind10018Coordinates(event: NostrEvent, cap = 100): RepoListParseResult {
  const coordinates: RepoCoordinate[] = [];
  const seen = new Set<string>();
  let ignoredTags = 0;
  let truncated = false;
  if (!isValidEvent(event) || event.kind !== KINDS.GIT_REPOS) return { coordinates, ignoredTags: 0, truncated: false };
  for (const tag of event.tags) {
    if (tag[0] !== "a") {
      if (tag[0] === "e") ignoredTags += 1;
      continue;
    }
    const parsed = parseRepoCoordinate(tag[1]);
    if (!parsed) {
      ignoredTags += 1;
      continue;
    }
    if (seen.has(parsed.raw)) continue;
    if (coordinates.length >= cap) {
      truncated = true;
      continue;
    }
    seen.add(parsed.raw);
    coordinates.push(parsed);
  }
  return { coordinates, ignoredTags, truncated };
}

export interface RepoListAnnouncementResult {
  items: RepoListItem[];
  rejected: number;
}

export function selectLatestRepoAnnouncements(rawEvents: readonly unknown[]): { events: NostrEvent[]; rejected: number } {
  const valid: NostrEvent[] = [];
  let rejected = 0;
  for (const raw of rawEvents) {
    if (isValidEvent(raw) && raw.kind === KINDS.REPO && getEventD(raw)) valid.push(raw);
    else rejected += 1;
  }
  return { events: selectLatestPerAuthor(valid), rejected };
}

export interface ClampResult<T> {
  items: T[];
  total: number;
  clipped: boolean;
}

export function clampList<T>(items: readonly T[], maxItems: number): ClampResult<T> {
  const limit = Math.min(200, Math.max(1, Math.trunc(maxItems)));
  if (items.length <= limit) return { items: [...items], total: items.length, clipped: false };
  return { items: items.slice(0, limit), total: items.length, clipped: true };
}

export type StatusFilterValue = "all" | "open" | "resolved" | "closed" | "draft" | "unspecified";

export function filterItemsByStatus<T extends { subject: string; content: string; labels: string[]; pubkey: string; id: string }>(
  items: readonly T[],
  statusFor: (item: T) => ItemStatusResult,
  options: { status?: StatusFilterValue; query?: string } = {}
): T[] {
  const statusFilter = options.status ?? "all";
  const needle = (options.query ?? "").trim().toLowerCase();
  return items.filter((item) => {
    if (statusFilter !== "all") {
      const value = statusFor(item).status;
      if (statusFilter === "open") {
        if (value !== "open" && value !== "unspecified") return false;
      } else if (value !== statusFilter) return false;
    }
    if (!needle) return true;
    const haystack = [item.subject, item.content, item.pubkey, item.id, ...item.labels].join("\n").toLowerCase();
    return haystack.includes(needle);
  });
}

export function sortItemsNewest<T extends { createdAt: number; id: string }>(items: readonly T[]): T[] {
  return [...items].sort((a, b) => (a.createdAt !== b.createdAt ? b.createdAt - a.createdAt : a.id.localeCompare(b.id)));
}

export interface ParsedRepoInput {
  kind: "coordinate" | "naddr" | "identifier" | "invalid";
  coordinate?: string;
  identifier?: string;
  relays?: string[];
  error?: string;
}

export function parseRepoOpenInput(raw: string): ParsedRepoInput {
  const trimmed = raw.trim();
  if (!trimmed) return { kind: "invalid", error: "Enter an naddr, repository coordinate, or identifier." };
  if (trimmed.startsWith("naddr")) {
    const decoded = decodeNaddr(trimmed);
    if (!decoded.ok) return { kind: "invalid", error: decoded.error };
    return { kind: "naddr", coordinate: decoded.coordinate, identifier: decoded.identifier, relays: decoded.relays };
  }
  if (trimmed.includes(":")) {
    const coordinate = parseRepoCoordinate(trimmed);
    if (!coordinate) return { kind: "invalid", error: "Repository coordinate must be 30617:<64-hex-pubkey>:<identifier>." };
    return { kind: "coordinate", coordinate: coordinate.raw, identifier: coordinate.identifier };
  }
  if (!/^[^\s\u0000-\u001f\u007f]{1,512}$/.test(trimmed)) {
    return { kind: "invalid", error: "Identifier contains unsupported characters." };
  }
  return { kind: "identifier", identifier: trimmed };
}

export function repoFieldsFromEvent(event: NostrEvent): RepoAnnouncementFields | undefined {
  return extractRepoAnnouncement(event);
}

export function orderingKey(event: { created_at: number; id: string }): string {
  return `${String(event.created_at).padStart(16, "0")}:${event.id}`;
}

export function newestFirst<T extends NostrEvent>(events: readonly T[]): T[] {
  return [...events].sort((a, b) => (isNewerEvent(a, b) ? -1 : 1));
}

export type { IssueItem, PatchItem, PrItem, RepoCoordinate };
