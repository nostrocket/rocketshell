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
import type { QueryRunner } from "./query-runner";
import type { LoadNotice } from "./repository-loader";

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

  if (input.viewerPubkey) {
    const followOutcome = await runner.query(
      [{ kinds: [KINDS.GIT_REPOS], authors: [input.viewerPubkey] }] as NostrFilter[],
      { authors: [input.viewerPubkey], limit: 1, timeoutMs: 8000 },
      { limit: 1, timeoutMs: 8000 },
      "10018 follow list query"
    );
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

  const coordinateMap = new Map<string, RepoCoordinate>();
  for (const pin of pins) {
    const coordinate = parseRepoCoordinate(pin);
    if (coordinate) coordinateMap.set(coordinate.raw, coordinate);
  }
  for (const coordinate of followed) coordinateMap.set(coordinate.raw, coordinate);
  const coordinates = [...coordinateMap.values()].slice(0, 100);

  let announcementEvents: NostrEvent[] = [];
  const announcementsByCoordinate = new Map<string, NostrEvent>();
  if (coordinates.length > 0) {
    const filters: NostrFilter[] = coordinates.map((coordinate) => ({ kinds: [KINDS.REPO], authors: [coordinate.pubkey], "#d": [coordinate.identifier], limit: 1 } as NostrFilter));
    const options = { authors: [...new Set(coordinates.map((coordinate) => coordinate.pubkey))], limit: coordinates.length, timeoutMs: 8000 };
    const outcome = await runner.query(filters, options, { limit: coordinates.length, timeoutMs: 8000 }, "repository list announcements query");
    if (!outcome.ok) {
      errors.push({ pane: "list", operation: "repository list announcements query", message: `Repository list query failed: ${outcome.error ?? "unknown error"}` });
    }
    const { events, rejected } = selectLatestRepoAnnouncements(outcome.events.filter((event) => isValidEvent(event) && event.kind === KINDS.REPO && getEventD(event)));
    announcementEvents = events;
    if (rejected + outcome.rejected > 0) notices.push({ code: "list-invalid-events", message: `Ignored ${rejected + outcome.rejected} invalid announcement events.`, pane: "list" });
    for (const event of events) {
      const d = getEventD(event);
      if (!d) continue;
      const coordinate = formatRepoCoordinate(event.pubkey.toLowerCase(), d);
      const existing = announcementsByCoordinate.get(coordinate);
      if (!existing || (event.created_at > existing.created_at || (event.created_at === existing.created_at && event.id < existing.id))) {
        announcementsByCoordinate.set(coordinate, event);
      }
    }
  }

  const deletedIds = new Set<string>();
  const deletedCoordinates = new Set<string>();
  if (announcementEvents.length > 0) {
    const ids = announcementEvents.map((event) => event.id);
    const deletionOutcome = await runner.query(
      [{ kinds: [KINDS.DELETION], "#e": ids }] as NostrFilter[],
      { limit: 200, timeoutMs: 5000 },
      { limit: 200, timeoutMs: 5000 },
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
  for (const coordinate of coordinates) {
    const sources: RepoSource[] = [];
    if (pinSet.has(coordinate.raw)) sources.push("pinned");
    if (followedSet.has(coordinate.raw)) sources.push("10018");
    const event = announcementsByCoordinate.get(coordinate.raw);
    if (event && (deletedIds.has(event.id) || deletedCoordinates.has(coordinate.raw.toLowerCase()))) {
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
    { limit: 50, timeoutMs: 8000 },
    { limit: 50, timeoutMs: 8000 },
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
