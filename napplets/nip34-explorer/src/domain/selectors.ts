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
  selectLatestAddressable,
  selectLatestPerAuthor,
  type RepoAnnouncementFields
} from "./events";
import {
  decodeNaddr,
  displayRepoName,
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
  recentSearches: "nip34-explorer:v1:recentSearches",
  selectedItem: "nip34-explorer:v1:selectedItem",
  listFilters: "nip34-explorer:v1:listFilters",
  scrollPositions: "nip34-explorer:v1:scrollPositions",
  signedOutDismissed: "nip34-explorer:v1:signedOutDismissed"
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

export type RepoSource = "pinned" | "10018" | "followed" | "searched" | "discovered";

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

function repoSourceRank(item: RepoListItem): number {
  if (item.sources.includes("pinned")) return 0;
  if (item.sources.includes("10018")) return 1;
  if (item.sources.includes("followed")) return 2;
  return 3;
}

export function isUnnamedRepo(item: Pick<RepoListItem, "name" | "identifier">): boolean {
  return displayRepoName(item.name, item.identifier) === "Unnamed repository";
}

export function isSparseRepo(item: RepoListItem): boolean {
  const hasDescription = item.description.trim().length > 0;
  const hasLinks = item.cloneUrls.length > 0 || item.webUrls.length > 0;
  const hasState = item.lastStateAt !== undefined;
  return !hasDescription && !hasLinks && !hasState;
}

/** Lower is more informative: named with metadata > named > unnamed with metadata > empty/unnamed. */
function repoQualityRank(item: RepoListItem): number {
  const unnamed = isUnnamedRepo(item);
  const sparse = isSparseRepo(item);
  if (!unnamed && !sparse) return 0;
  if (!unnamed) return 1;
  if (!sparse) return 2;
  return 3;
}

export function sortRepos(items: readonly RepoListItem[]): RepoListItem[] {
  return [...items].sort((a, b) => {
    const rankCompare = repoSourceRank(a) - repoSourceRank(b);
    if (rankCompare !== 0) return rankCompare;
    const qualityCompare = repoQualityRank(a) - repoQualityRank(b);
    if (qualityCompare !== 0) return qualityCompare;
    const nameCompare = displayRepoName(a.name, a.identifier).localeCompare(displayRepoName(b.name, b.identifier), undefined, { sensitivity: "base" });
    if (nameCompare !== 0) return nameCompare;
    const dCompare = a.identifier.localeCompare(b.identifier);
    if (dCompare !== 0) return dCompare;
    return a.coordinate.localeCompare(b.coordinate);
  });
}

export function aggregateRepoList(items: readonly RepoListItem[]): RepoListItem[] {
  return sortRepos(dedupeRepoList(items));
}

/** Add or remove the "followed" source based on the viewer's kind 3 contacts and re-sort. */
export function applyFollowedAuthors(items: readonly RepoListItem[], followedAuthors: Iterable<string>): RepoListItem[] {
  const followed = new Set<string>();
  for (const value of followedAuthors) {
    const normalized = normalizePubkey(value);
    if (normalized) followed.add(normalized);
  }
  const next = items.map((item) => {
    const isFollowed = followed.has(item.pubkey);
    const hasFollowedSource = item.sources.includes("followed");
    if (isFollowed && !hasFollowedSource) return { ...item, sources: [...item.sources, "followed" as const] };
    if (!isFollowed && hasFollowedSource) return { ...item, sources: item.sources.filter((source) => source !== "followed") };
    return item;
  });
  return aggregateRepoList(next);
}

export interface FilterReposOptions {
  authorName?: (pubkey: string) => string | undefined;
}

export function filterRepos(items: readonly RepoListItem[], query: string, options: FilterReposOptions = {}): RepoListItem[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...items];
  return items.filter((item) =>
    item.name.toLowerCase().includes(needle)
    || item.identifier.toLowerCase().includes(needle)
    || item.pubkey.toLowerCase().includes(needle)
    || item.coordinate.toLowerCase().includes(needle)
    || item.description.toLowerCase().includes(needle)
    || (options.authorName?.(item.pubkey)?.toLowerCase().includes(needle) ?? false)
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
  return { events: selectLatestAddressable(valid), rejected };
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

export type ItemListTab = "issues" | "patches" | "pull-requests";
export const ITEM_LIST_TABS: readonly ItemListTab[] = ["issues", "patches", "pull-requests"];
export type ListSortValue = "newest" | "active" | "comments";
export const LIST_SORT_VALUES: readonly ListSortValue[] = ["newest", "active", "comments"];

export interface ListFilterState {
  query: string;
  author: string;
  label: string;
  status: StatusFilterValue;
  sort: ListSortValue;
}

export const DEFAULT_LIST_FILTER: ListFilterState = {
  query: "",
  author: "",
  label: "",
  status: "all",
  sort: "newest"
};

export const MAX_FILTER_QUERY_LENGTH = 120;
export const MAX_FILTER_LABEL_LENGTH = 64;
export const MAX_STORED_REPO_FILTERS = 20;
export const MAX_STORED_SCROLL_POSITIONS = 50;
export const MAX_SCROLL_POSITION = 5_000_000;

const STATUS_FILTER_VALUES: readonly StatusFilterValue[] = ["all", "open", "resolved", "closed", "draft", "unspecified"];
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

export interface ListFilterItemBase {
  id: string;
  pubkey: string;
  subject: string;
  content: string;
  labels: string[];
  createdAt: number;
}

export interface ListFilterCallbacks<T> {
  statusFor(item: T): ItemStatusResult;
  commentCountFor(item: T): number;
  lastActivityFor(item: T): number;
  authorName?(pubkey: string): string | undefined;
}

function matchesStatusFilter(value: ItemStatusResult["status"], filter: StatusFilterValue): boolean {
  if (filter === "all") return true;
  if (filter === "open") return value === "open" || value === "unspecified";
  return value === filter;
}

/**
 * Apply the shared triage toolbar filters and sort order used by Issues, Patches,
 * and Pull Requests. Status filtering is evaluated through the supplied callback so
 * kinds without status data can pass "all"/"unspecified" safely.
 */
export function applyListFilter<T extends ListFilterItemBase>(
  items: readonly T[],
  filters: ListFilterState,
  callbacks: ListFilterCallbacks<T>
): T[] {
  const query = filters.query.trim().toLowerCase();
  const author = filters.author.trim().toLowerCase();
  const label = filters.label.trim().toLowerCase();
  const filtered = items.filter((item) => {
    if (author && item.pubkey.toLowerCase() !== author) return false;
    if (label && !item.labels.some((candidate) => candidate.toLowerCase() === label)) return false;
    if (filters.status !== "all") {
      if (!matchesStatusFilter(callbacks.statusFor(item).status, filters.status)) return false;
    }
    if (!query) return true;
    const authorLabel = callbacks.authorName?.(item.pubkey)?.toLowerCase() ?? "";
    const haystack = [item.subject, item.content, item.pubkey, item.id, ...item.labels, authorLabel].join("\n").toLowerCase();
    return haystack.includes(query);
  });
  const sorted = [...filtered];
  sorted.sort((a, b) => {
    if (filters.sort === "comments") {
      const commentsCompare = callbacks.commentCountFor(b) - callbacks.commentCountFor(a);
      if (commentsCompare !== 0) return commentsCompare;
      const activeCompare = callbacks.lastActivityFor(b) - callbacks.lastActivityFor(a);
      if (activeCompare !== 0) return activeCompare;
    } else if (filters.sort === "active") {
      const activeCompare = callbacks.lastActivityFor(b) - callbacks.lastActivityFor(a);
      if (activeCompare !== 0) return activeCompare;
    }
    if (a.createdAt !== b.createdAt) return b.createdAt - a.createdAt;
    return a.id.localeCompare(b.id);
  });
  return sorted;
}

export function listItemCountText(shown: number, total: number, tab: ItemListTab): string {
  const noun = tab === "issues"
    ? (total === 1 ? "issue" : "issues")
    : tab === "patches"
      ? (total === 1 ? "patch" : "patches")
      : (total === 1 ? "pull request" : "pull requests");
  return `Showing ${shown} of ${total} ${noun}`;
}

function normalizeStoredListFilter(raw: unknown, context: string, warnings: string[]): ListFilterState {
  const next: ListFilterState = { ...DEFAULT_LIST_FILTER };
  if (raw === undefined) return next;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    warnings.push(`${context} filter state is not an object; using defaults.`);
    return next;
  }
  const source = raw as Record<string, unknown>;
  if (source.query !== undefined) {
    if (typeof source.query === "string") {
      const cleaned = source.query.replace(CONTROL_CHARS, " ").trim().slice(0, MAX_FILTER_QUERY_LENGTH);
      next.query = cleaned;
    } else {
      warnings.push(`${context} query is not a string; using empty query.`);
    }
  }
  if (source.author !== undefined) {
    if (typeof source.author === "string") {
      const trimmed = source.author.trim().toLowerCase();
      if (!trimmed) next.author = "";
      else if (/^[0-9a-f]{64}$/.test(trimmed)) next.author = trimmed;
      else warnings.push(`${context} author is not a 64-hex pubkey; clearing author filter.`);
    } else {
      warnings.push(`${context} author is not a string; clearing author filter.`);
    }
  }
  if (source.label !== undefined) {
    if (typeof source.label === "string") {
      const trimmed = source.label.trim();
      if (!trimmed) next.label = "";
      else if (trimmed.length <= MAX_FILTER_LABEL_LENGTH && !CONTROL_CHARS.test(trimmed)) next.label = trimmed;
      else warnings.push(`${context} label is invalid; clearing label filter.`);
    } else {
      warnings.push(`${context} label is not a string; clearing label filter.`);
    }
  }
  if (source.status !== undefined) {
    if (typeof source.status === "string" && (STATUS_FILTER_VALUES as readonly string[]).includes(source.status)) {
      next.status = source.status as StatusFilterValue;
    } else {
      warnings.push(`${context} status ${String(source.status)} is invalid; using all.`);
    }
  }
  if (source.sort !== undefined) {
    if (typeof source.sort === "string" && (LIST_SORT_VALUES as readonly string[]).includes(source.sort)) {
      next.sort = source.sort as ListSortValue;
    } else {
      warnings.push(`${context} sort ${String(source.sort)} is invalid; using newest.`);
    }
  }
  return next;
}

export interface StoredListFiltersResult {
  repos: Record<string, Partial<Record<ItemListTab, ListFilterState>>>;
  warnings: string[];
}

/**
 * Parse persisted per-repository/per-tab list filters. Corrupt containers or
 * values fall back to defaults while recording a warning for the caller to log.
 */
export function parseStoredListFilters(raw: string | null): StoredListFiltersResult {
  const warnings: string[] = [];
  const repos: Record<string, Partial<Record<ItemListTab, ListFilterState>>> = {};
  if (raw === null) return { repos, warnings };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    warnings.push("Stored list filters are not valid JSON; using defaults.");
    return { repos, warnings };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    warnings.push("Stored list filters are not an object; using defaults.");
    return { repos, warnings };
  }
  const entries = Object.entries(parsed as Record<string, unknown>).slice(0, MAX_STORED_REPO_FILTERS);
  if (Object.keys(parsed as Record<string, unknown>).length > MAX_STORED_REPO_FILTERS) {
    warnings.push(`Stored list filters exceeded ${MAX_STORED_REPO_FILTERS} repositories; extra entries were ignored.`);
  }
  for (const [coordinateKey, tabsRaw] of entries) {
    const coordinate = parseRepoCoordinate(coordinateKey);
    if (!coordinate) {
      warnings.push("Ignored stored list filters for an invalid repository coordinate.");
      continue;
    }
    if (!tabsRaw || typeof tabsRaw !== "object" || Array.isArray(tabsRaw)) {
      warnings.push(`Stored list filters for ${coordinate.identifier} are not an object; using defaults.`);
      continue;
    }
    const tabs: Partial<Record<ItemListTab, ListFilterState>> = {};
    const source = tabsRaw as Record<string, unknown>;
    for (const tab of ITEM_LIST_TABS) {
      if (source[tab] === undefined) continue;
      tabs[tab] = normalizeStoredListFilter(source[tab], `${coordinate.identifier} ${tab}`, warnings);
    }
    repos[coordinate.raw] = tabs;
  }
  return { repos, warnings };
}

export function getListFilterForRepo(
  repos: Readonly<Record<string, Partial<Record<ItemListTab, ListFilterState>>>>,
  coordinate: string,
  tab: ItemListTab
): ListFilterState {
  const stored = repos[coordinate]?.[tab];
  return stored ? { ...stored } : { ...DEFAULT_LIST_FILTER };
}

export function setListFilterForRepo(
  repos: Readonly<Record<string, Partial<Record<ItemListTab, ListFilterState>>>>,
  coordinate: string,
  tab: ItemListTab,
  filters: ListFilterState
): Record<string, Partial<Record<ItemListTab, ListFilterState>>> {
  const next: Record<string, Partial<Record<ItemListTab, ListFilterState>>> = {};
  const keys = Object.keys(repos).filter((key) => key !== coordinate);
  const keep = keys.slice(Math.max(0, keys.length - (MAX_STORED_REPO_FILTERS - 1)));
  for (const key of keep) next[key] = { ...(repos[key] ?? {}) };
  next[coordinate] = { ...(repos[coordinate] ?? {}), [tab]: { ...filters } };
  return next;
}

export interface StoredSelectedItem {
  coordinate: string;
  itemId: string;
}

export function parseStoredSelectedItem(raw: string | null): StoredSelectedItem | undefined {
  if (typeof raw !== "string" || !raw.trim()) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
  const source = parsed as Record<string, unknown>;
  if (typeof source.coordinate !== "string" || typeof source.itemId !== "string") return undefined;
  const coordinate = parseRepoCoordinate(source.coordinate);
  const itemId = source.itemId.trim().toLowerCase();
  if (!coordinate || !/^[0-9a-f]{64}$/.test(itemId)) return undefined;
  return { coordinate: coordinate.raw, itemId };
}

export interface StoredScrollPositionsResult {
  positions: Record<string, number>;
  warnings: string[];
}

export function parseStoredScrollPositions(raw: string | null): StoredScrollPositionsResult {
  const warnings: string[] = [];
  const positions: Record<string, number> = {};
  if (raw === null) return { positions, warnings };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    warnings.push("Stored scroll positions are not valid JSON; using defaults.");
    return { positions, warnings };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    warnings.push("Stored scroll positions are not an object; using defaults.");
    return { positions, warnings };
  }
  const entries = Object.entries(parsed as Record<string, unknown>);
  if (entries.length > MAX_STORED_SCROLL_POSITIONS) {
    warnings.push(`Stored scroll positions exceeded ${MAX_STORED_SCROLL_POSITIONS} repositories; extra entries were ignored.`);
  }
  for (const [coordinateKey, value] of entries.slice(0, MAX_STORED_SCROLL_POSITIONS)) {
    const coordinate = parseRepoCoordinate(coordinateKey);
    if (!coordinate) {
      warnings.push("Ignored a stored scroll position for an invalid repository coordinate.");
      continue;
    }
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
      warnings.push(`Ignored invalid stored scroll position for ${coordinate.identifier}.`);
      continue;
    }
    positions[coordinate.raw] = Math.min(MAX_SCROLL_POSITION, Math.trunc(value));
  }
  return { positions, warnings };
}

export function setScrollPositionForRepo(
  positions: Readonly<Record<string, number>>,
  coordinate: string,
  scrollY: number
): Record<string, number> {
  const parsed = parseRepoCoordinate(coordinate);
  if (!parsed || !Number.isFinite(scrollY) || scrollY < 0) return { ...positions };
  const next: Record<string, number> = {};
  const keys = Object.keys(positions).filter((key) => key !== parsed.raw);
  const keep = keys.slice(Math.max(0, keys.length - (MAX_STORED_SCROLL_POSITIONS - 1)));
  for (const key of keep) next[key] = positions[key] ?? 0;
  next[parsed.raw] = Math.min(MAX_SCROLL_POSITION, Math.trunc(scrollY));
  return next;
}

export interface StoredFlagResult {
  value: boolean;
  warning?: string;
}

export function parseStoredFlag(raw: string | null): StoredFlagResult {
  if (raw === null) return { value: false };
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed === true) return { value: true };
    if (parsed === false) return { value: false };
    return { value: false, warning: "Stored flag was not a boolean; using false." };
  } catch {
    return { value: false, warning: "Stored flag is not valid JSON; using false." };
  }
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
