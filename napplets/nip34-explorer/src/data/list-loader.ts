import type { NostrFilter } from "@napplet/sdk";
import { getEventD, isValidEvent, selectLatestPerAuthor } from "../domain/events";
import { formatRepoCoordinate, isValidIdentifier, normalizePubkey, parseRepoCoordinate, type RepoCoordinate } from "../domain/format";
import { KINDS } from "../domain/kinds";
import { applyDeletions } from "../domain/items";
import {
  aggregateRepoList,
  parseKind10018Coordinates,
  repoItemFromAnnouncement,
  repoPlaceholder,
  selectLatestRepoAnnouncements,
  type RepoListItem,
  type RepoSource
} from "../domain/selectors";
import type { NostrEvent, PaneError } from "../domain/types";
import type { QueryOutcome, QueryRunner } from "./query-runner";
import type { LoadNotice } from "./repository-loader";

export const BROWSE_LIMIT = 100;
export const LIST_TIMEOUT_MS = 8000;
const MAX_DELETION_TARGETS = 200;

export interface RepoListLoadResult {
  items: RepoListItem[];
  errors: PaneError[];
  notices: LoadNotice[];
}

export interface RepoListLoadInput {
  viewerPubkey: string;
  pins: readonly string[];
}

export async function loadRepoList(runner: QueryRunner, input: RepoListLoadInput): Promise<RepoListLoadResult> {
  const errors: PaneError[] = [];
  const notices: LoadNotice[] = [];
  const pins = input.pins;
  const pinSet = new Set(pins);
  let followed: RepoCoordinate[] = [];
  const followedSet = new Set<string>();

  const followPromise: Promise<QueryOutcome | undefined> = input.viewerPubkey
    ? runner.query(
      [{ kinds: [KINDS.GIT_REPOS], authors: [input.viewerPubkey] }] as NostrFilter[],
      { authors: [input.viewerPubkey], limit: 1, timeoutMs: LIST_TIMEOUT_MS },
      { limit: 1, timeoutMs: LIST_TIMEOUT_MS },
      "10018 follow list query"
    )
    : Promise.resolve(undefined);
  const browsePromise = runner.query(
    [{ kinds: [KINDS.REPO], limit: BROWSE_LIMIT }] as NostrFilter[],
    { limit: BROWSE_LIMIT, timeoutMs: LIST_TIMEOUT_MS },
    { limit: BROWSE_LIMIT, timeoutMs: LIST_TIMEOUT_MS },
    "repository browse query"
  );
  const [followOutcome, browseOutcome] = await Promise.all([followPromise, browsePromise]);

  if (followOutcome) {
    if (!followOutcome.ok) {
      errors.push({ pane: "follow-list", operation: "10018 follow list query", message: `Repository follow list query failed: ${followOutcome.error ?? "unknown error"}` });
    }
    const followEvents = followOutcome.events.filter((event) => isValidEvent(event) && event.kind === KINDS.GIT_REPOS && event.pubkey.toLowerCase() === input.viewerPubkey.toLowerCase());
    const latestFollow = selectLatestPerAuthor(followEvents)[0];
    if (latestFollow) {
      const parsed = parseKind10018Coordinates(latestFollow, 100);
      followed = parsed.coordinates;
      for (const coordinate of followed) followedSet.add(coordinate.raw);
      if (parsed.truncated) notices.push({ code: "follow-list-clipped", message: "Repository follow list was capped at 100 entries.", pane: "list" });
      if (parsed.ignoredTags > 0) notices.push({ code: "follow-list-ignored", message: `Ignored ${parsed.ignoredTags} unsupported entries in the repository follow list.`, pane: "list" });
    }
  }

  let invalidAnnouncements = 0;
  const browseCoordinates = new Set<string>();
  const announcementsByCoordinate = new Map<string, NostrEvent>();

  const ingestLatestAnnouncements = (events: readonly NostrEvent[], fromBrowse: boolean): void => {
    for (const event of events) {
      const d = getEventD(event);
      if (!d) continue;
      const coordinate = formatRepoCoordinate(event.pubkey.toLowerCase(), d);
      if (fromBrowse) browseCoordinates.add(coordinate);
      const existing = announcementsByCoordinate.get(coordinate);
      if (!existing || (event.created_at > existing.created_at || (event.created_at === existing.created_at && event.id < existing.id))) {
        announcementsByCoordinate.set(coordinate, event);
      }
    }
  };

  if (!browseOutcome.ok) {
    errors.push({ pane: "list", operation: "repository browse query", message: `Repository browse query failed: ${browseOutcome.error ?? "unknown error"}` });
  }
  invalidAnnouncements += browseOutcome.rejected;
  const browseSelection = selectLatestRepoAnnouncements(browseOutcome.events);
  invalidAnnouncements += browseSelection.rejected;
  const boundedBrowseEvents = [...browseSelection.events]
    .sort((a, b) => b.created_at - a.created_at || a.id.localeCompare(b.id))
    .slice(0, BROWSE_LIMIT);
  ingestLatestAnnouncements(boundedBrowseEvents, true);

  const coordinateMap = new Map<string, RepoCoordinate>();
  for (const pin of pins) {
    const coordinate = parseRepoCoordinate(pin);
    if (coordinate) coordinateMap.set(coordinate.raw, coordinate);
  }
  for (const coordinate of followed) coordinateMap.set(coordinate.raw, coordinate);
  const coordinates = [...coordinateMap.values()].slice(0, 100);

  if (coordinates.length > 0) {
    const filters: NostrFilter[] = coordinates.map((coordinate) => ({ kinds: [KINDS.REPO], authors: [coordinate.pubkey], "#d": [coordinate.identifier], limit: 1 } as NostrFilter));
    const options = { authors: [...new Set(coordinates.map((coordinate) => coordinate.pubkey))], limit: coordinates.length, timeoutMs: LIST_TIMEOUT_MS };
    const outcome = await runner.query(filters, options, { limit: coordinates.length, timeoutMs: LIST_TIMEOUT_MS }, "repository list announcements query");
    if (!outcome.ok) {
      errors.push({ pane: "list", operation: "repository list announcements query", message: `Repository list query failed: ${outcome.error ?? "unknown error"}` });
    }
    invalidAnnouncements += outcome.rejected;
    const selection = selectLatestRepoAnnouncements(outcome.events.filter((event) => isValidEvent(event) && event.kind === KINDS.REPO && getEventD(event)));
    invalidAnnouncements += selection.rejected;
    ingestLatestAnnouncements(selection.events, false);
  }
  if (invalidAnnouncements > 0) {
    notices.push({ code: "list-invalid-events", message: `Ignored ${invalidAnnouncements} invalid announcement events.`, pane: "list" });
  }

  const announcementEvents = [...announcementsByCoordinate.values()];
  const deletedIds = new Set<string>();
  const deletedCoordinates = new Set<string>();
  if (announcementEvents.length > 0) {
    const ids = announcementEvents.map((event) => event.id).slice(0, MAX_DELETION_TARGETS);
    const deletionOutcome = await runner.query(
      [{ kinds: [KINDS.DELETION], "#e": ids }] as NostrFilter[],
      { limit: MAX_DELETION_TARGETS, timeoutMs: 5000 },
      { limit: MAX_DELETION_TARGETS, timeoutMs: 5000 },
      "repository list deletions query"
    );
    if (!deletionOutcome.ok) {
      errors.push({ pane: "list-deletions", operation: "repository list deletions query", message: `Repository list deletions query failed: ${deletionOutcome.error ?? "unknown error"}` });
    }
    const deleted = applyDeletions(announcementEvents, deletionOutcome.events);
    for (const id of deleted.deletedIds) deletedIds.add(id);
    for (const coordinate of deleted.deletedCoordinates) deletedCoordinates.add(coordinate.toLowerCase());
  }

  const items: RepoListItem[] = [];
  let hiddenDeleted = 0;
  const isDeleted = (event: NostrEvent, coordinate: string): boolean =>
    deletedIds.has(event.id) || deletedCoordinates.has(coordinate.toLowerCase());

  for (const coordinate of coordinates) {
    const sources: RepoSource[] = [];
    if (pinSet.has(coordinate.raw)) sources.push("pinned");
    if (followedSet.has(coordinate.raw)) sources.push("10018");
    if (browseCoordinates.has(coordinate.raw)) sources.push("discovered");
    const event = announcementsByCoordinate.get(coordinate.raw);
    if (event && isDeleted(event, coordinate.raw)) {
      hiddenDeleted += 1;
      continue;
    }
    if (event) {
      const item = repoItemFromAnnouncement(event, sources);
      if (item) items.push(item);
    } else {
      const placeholder = repoPlaceholder(coordinate.raw, sources);
      if (placeholder) items.push(placeholder);
    }
  }

  for (const coordinateRaw of browseCoordinates) {
    if (coordinateMap.has(coordinateRaw)) continue;
    const event = announcementsByCoordinate.get(coordinateRaw);
    if (!event) continue;
    if (isDeleted(event, coordinateRaw)) {
      hiddenDeleted += 1;
      continue;
    }
    const item = repoItemFromAnnouncement(event, ["discovered"]);
    if (item) items.push(item);
  }

  if (hiddenDeleted > 0) notices.push({ code: "repo-deleted", message: `${hiddenDeleted} repositor${hiddenDeleted === 1 ? "y was" : "ies were"} hidden because the announcement was deleted by its author.`, pane: "list" });
  return { items: aggregateRepoList(items), errors, notices };
}

export interface IdentifierSearchResult {
  items: RepoListItem[];
  error?: PaneError;
  notices: LoadNotice[];
}

export async function searchReposByIdentifier(runner: QueryRunner, identifierRaw: string): Promise<IdentifierSearchResult> {
  const identifier = identifierRaw.trim();
  if (!isValidIdentifier(identifier) || /\s/.test(identifier)) {
    return { items: [], error: { pane: "search", operation: "identifier search", message: "Enter a valid repository identifier (no spaces)." }, notices: [] };
  }
  const outcome = await runner.query(
    [{ kinds: [KINDS.REPO], "#d": [identifier] }] as NostrFilter[],
    { limit: 50, timeoutMs: LIST_TIMEOUT_MS },
    { limit: 50, timeoutMs: LIST_TIMEOUT_MS },
    "identifier search query"
  );
  const notices: LoadNotice[] = [];
  if (outcome.error) {
    notices.push({ code: "search-partial", message: `Identifier search was partial: ${outcome.error}`, pane: "search" });
  }
  const valid = outcome.events.filter((event) => isValidEvent(event) && event.kind === KINDS.REPO && getEventD(event) === identifier);
  const latest = selectLatestPerAuthor(valid);
  const items: RepoListItem[] = [];
  for (const event of latest) {
    const item = repoItemFromAnnouncement(event, ["searched"]);
    if (item) items.push(item);
  }
  return {
    items: aggregateRepoList(items),
    ...(outcome.error ? { error: { pane: "search", operation: "identifier search query", message: `Identifier search failed: ${outcome.error}` } } : {}),
    notices
  };
}

export function normalizeViewerPubkey(value: string): string {
  return normalizePubkey(value) ?? "";
}
