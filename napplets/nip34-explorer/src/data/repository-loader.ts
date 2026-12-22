import type { NostrFilter } from "@napplet/sdk";
import {
  getRepoRelays,
  isValidEvent,
  selectLatestPerAuthor,
  type RepoAnnouncementFields
} from "../domain/events";
import {
  formatRepoCoordinate,
  normalizeRelayUrls,
  parseRepoCoordinate,
  type RepoCoordinate
} from "../domain/format";
import { KINDS } from "../domain/kinds";
import {
  applyDeletions,
  extractRepoItems,
  prUpdateApplication,
  type IssueItem,
  type PatchItem,
  type PrItem
} from "../domain/items";
import { resolveRepositoryGroup, type RepoGroup } from "../domain/maintainer-model";
import { clampList } from "../domain/selectors";
import { selectLatestState, type StateSelection } from "../domain/state";
import type { NostrEvent, PaneError } from "../domain/types";
import { QueryRunner, type QueryLogger, type QueryOutcome } from "./query-runner";

export interface LoadNotice {
  code: string;
  message: string;
  pane?: string;
}

export interface PaneResult<T> {
  items: T[];
  total: number;
  clipped: boolean;
  error?: PaneError;
}

export interface RepoShell {
  coordinate: string;
  identifier: string;
  selectedPubkey: string;
  group: RepoGroup;
  announcements: NostrEvent[];
  announcementIds: string[];
  seedAnnouncement: NostrEvent;
  fields: RepoAnnouncementFields;
  state: StateSelection;
  issues: PaneResult<IssueItem>;
  patches: PaneResult<PatchItem>;
  prs: PaneResult<PrItem>;
  repoDeleted: boolean;
  warnings: LoadNotice[];
  errors: PaneError[];
  relaysHints: string[];
  maxItems: number;
}

export type ShellOutcome =
  | { ok: true; shell: RepoShell }
  | { ok: false; error: PaneError; warnings: LoadNotice[] };

export interface LoadShellOptions {
  maxItems: number;
  selectedPubkey?: string;
}

export interface RepositoryLoader {
  runner: QueryRunner;
  loadShell(coordinate: string, options: LoadShellOptions): Promise<ShellOutcome>;
}

const EMPTY_OUTCOME: QueryOutcome = { ok: true, events: [], incomplete: false, rejected: 0 };

function paneError(pane: string, operation: string, prefix: string, outcome: QueryOutcome): PaneError {
  return { pane, operation, message: `${prefix}: ${outcome.error ?? "unknown error"}` };
}

function emptyPane<T>(error?: PaneError): PaneResult<T> {
  return { items: [], total: 0, clipped: false, ...(error ? { error } : {}) };
}

async function settledQuery(promise: Promise<QueryOutcome>, operation: string): Promise<QueryOutcome> {
  try {
    return await promise;
  } catch (error) {
    return {
      ok: false,
      events: [],
      incomplete: true,
      error: `${operation} threw: ${error instanceof Error ? error.message : String(error)}`,
      rejected: 0
    };
  }
}

export function createRepositoryLoader(options: { runner: QueryRunner; logger?: QueryLogger; now?: () => number }): RepositoryLoader {
  const { runner, logger } = options;
  const nowSec = options.now ?? (() => Math.floor(Date.now() / 1000));

  async function loadShell(coordinateRaw: string, loadOptions: LoadShellOptions): Promise<ShellOutcome> {
    const warnings: LoadNotice[] = [];
    const coordinate = parseRepoCoordinate(coordinateRaw);
    if (!coordinate) {
      const error: PaneError = { pane: "discovery", operation: "coordinate validation", message: "Invalid repository coordinate." };
      return { ok: false, error, warnings };
    }
    const identifier = coordinate.identifier;
    const selectedPubkey = loadOptions.selectedPubkey?.toLowerCase() ?? coordinate.pubkey;
    const maxItems = Math.min(200, Math.max(10, Math.trunc(loadOptions.maxItems)));

    // 1. Direct coordinate seed announcement.
    const seedQuery = await settledQuery(
      runner.query(
        [{ kinds: [KINDS.REPO], authors: [coordinate.pubkey], "#d": [identifier] }] as NostrFilter[],
        { authors: [coordinate.pubkey], limit: 5, timeoutMs: 8000 },
        { limit: 5, timeoutMs: 8000 },
        "repository seed query"
      ),
      "repository seed query"
    );
    const seedCandidates = seedQuery.events.filter((event) =>
      isValidEvent(event) && event.kind === KINDS.REPO && event.pubkey.toLowerCase() === coordinate.pubkey && event.tags.some((tag) => tag[0] === "d" && tag[1]?.trim() === identifier)
    );
    const seedEvent = selectLatestPerAuthor(seedCandidates)[0];
    if (!seedEvent) {
      const message = seedQuery.error
        ? `Repository seed query failed: ${seedQuery.error}`
        : `Repository announcement ${formatRepoCoordinate(coordinate.pubkey, identifier)} was not found.`;
      const error: PaneError = { pane: "discovery", operation: "repository seed query", message };
      return { ok: false, error, warnings };
    }
    if (!seedQuery.ok) {
      warnings.push({ code: "seed-partial", message: `Seed query was partial: ${seedQuery.error ?? "incomplete results"}`, pane: "discovery" });
    }

    // 2. Identifier discovery (authorless) for co-maintainer announcements.
    const seedRelays = normalizeRelayUrls(getRepoRelays(seedEvent), 10);
    const discovery = await settledQuery(
      runner.query(
        [{ kinds: [KINDS.REPO], "#d": [identifier] }] as NostrFilter[],
        { limit: 50, timeoutMs: 8000, ...(seedRelays.length > 0 ? { relays: seedRelays } : {}) },
        { limit: 50, timeoutMs: 8000 },
        "repository identifier discovery query"
      ),
      "repository identifier discovery query"
    );
    if (!discovery.ok) {
      warnings.push({
        code: "discovery-partial",
        message: `Co-maintainer announcements may be incomplete: identifier discovery failed (${discovery.error ?? "incomplete results"}).`,
        pane: "discovery"
      });
    } else if (discovery.incomplete) {
      warnings.push({ code: "discovery-incomplete", message: "Identifier discovery results are partial; some relays did not respond.", pane: "discovery" });
    }

    const mergedAnnouncementsRaw = [...seedCandidates, ...discovery.events].filter((event) =>
      isValidEvent(event) && event.kind === KINDS.REPO && event.tags.some((tag) => tag[0] === "d" && tag[1]?.trim() === identifier)
    );
    const announcements = selectLatestPerAuthor(mergedAnnouncementsRaw);
    const group = resolveRepositoryGroup(announcements, {
      identifier,
      selectedPubkey,
      now: nowSec()
    });
    for (const warning of group.warnings) {
      warnings.push({ code: `authority:${warning.code}`, message: warning.message, pane: "authority" });
    }
    if (group.confirmedMaintainers.length === 0) {
      warnings.push({ code: "no-confirmed-maintainers", message: "No confirmed maintainers were resolved; state and collaboration queries are limited.", pane: "authority" });
    }
    const announcementIds = announcements.map((event) => event.id);
    const errors: PaneError[] = [];

    // 3. Same-author deletions of repository announcements.
    let repoDeleted = false;
    if (announcementIds.length > 0) {
      const deletionQuery = await settledQuery(
        runner.query(
          [{ kinds: [KINDS.DELETION], "#e": announcementIds }] as NostrFilter[],
          { limit: 200, timeoutMs: 5000 },
          { limit: 200, timeoutMs: 5000 },
          "repository deletions query"
        ),
        "repository deletions query"
      );
      if (!deletionQuery.ok) {
        errors.push(paneError("deletions", "repository deletions query", "Repository deletions query failed", deletionQuery));
      }
      const deletions = applyDeletions(announcements, deletionQuery.events);
      if (deletions.deletedIds.has(seedEvent.id) || [...deletions.deletedCoordinates].some((raw) => raw.toLowerCase() === coordinate.raw.toLowerCase())) {
        repoDeleted = true;
        warnings.push({ code: "repo-deleted", message: "The repository announcement was deleted by its author.", pane: "deletions" });
      }
    }

    const mergedRelays = normalizeRelayUrls([...group.fields.relays, ...getRepoRelays(seedEvent)], 10);
    const fallbackFields: RepoAnnouncementFields = {
      d: identifier,
      name: identifier,
      description: "",
      web: [],
      clone: [],
      relays: mergedRelays,
      blossoms: [],
      upstreams: [],
      hashtags: [],
      isPrivate: false,
      hasBuzzChannel: false
    };

    if (repoDeleted) {
      const shell: RepoShell = {
        coordinate: coordinate.raw,
        identifier,
        selectedPubkey,
        group,
        announcements,
        announcementIds,
        seedAnnouncement: seedEvent,
        fields: { ...fallbackFields, ...group.fields },
        state: { states: [], ignored: [], warnings: [], refChanges: [] },
        issues: emptyPane(),
        patches: emptyPane(),
        prs: emptyPane(),
        repoDeleted,
        warnings,
        errors,
        relaysHints: mergedRelays,
        maxItems
      };
      return { ok: true, shell };
    }

    // 4. Winning repository state from confirmed maintainers.
    let state: StateSelection;
    if (group.confirmedMaintainers.length > 0) {
      const stateQuery = await settledQuery(
        runner.query(
          [{ kinds: [KINDS.REPO_STATE], authors: group.confirmedMaintainers, "#d": [identifier] }] as NostrFilter[],
          { limit: 50, timeoutMs: 8000, ...(mergedRelays.length > 0 ? { relays: mergedRelays } : {}) },
          { limit: 50, timeoutMs: 8000 },
          "repository state query"
        ),
        "repository state query"
      );
      if (!stateQuery.ok) errors.push(paneError("state", "repository state query", "Repository state query failed", stateQuery));
      state = selectLatestState(stateQuery.events, group.maintainerAtTime, { identifier });
    } else {
      state = selectLatestState([], group.maintainerAtTime, { identifier });
    }
    for (const warning of state.warnings) {
      warnings.push({ code: `state:${warning.code}`, message: warning.message, pane: "state", ...(warning.code === "missing-state" && group.confirmedMaintainers.length === 0 ? {} : {}) });
    }

    // 5. Issues, patches, PRs, and PR updates in parallel.
    const confirmedCoordinates = group.confirmedCoordinates;
    const itemQueryOptions = { limit: maxItems, timeoutMs: 8000, ...(mergedRelays.length > 0 ? { relays: mergedRelays } : {}) };
    let issuesOutcome = EMPTY_OUTCOME;
    let patchesOutcome = EMPTY_OUTCOME;
    let prsOutcome = EMPTY_OUTCOME;
    let updatesOutcome = EMPTY_OUTCOME;
    if (confirmedCoordinates.length > 0) {
      const settled = await Promise.allSettled([
        runner.query([{ kinds: [KINDS.ISSUE], "#a": confirmedCoordinates }] as NostrFilter[], itemQueryOptions, { limit: maxItems, timeoutMs: 8000 }, "issues query"),
        runner.query([{ kinds: [KINDS.PATCH], "#a": confirmedCoordinates }] as NostrFilter[], itemQueryOptions, { limit: maxItems, timeoutMs: 8000 }, "patches query"),
        runner.query([{ kinds: [KINDS.PR], "#a": confirmedCoordinates }] as NostrFilter[], itemQueryOptions, { limit: maxItems, timeoutMs: 8000 }, "pull requests query"),
        runner.query([{ kinds: [KINDS.PR_UPDATE], "#a": confirmedCoordinates }] as NostrFilter[], itemQueryOptions, { limit: maxItems, timeoutMs: 8000 }, "pull request updates query")
      ]);
      issuesOutcome = await settledQueryArg(settled[0], "issues query");
      patchesOutcome = await settledQueryArg(settled[1], "patches query");
      prsOutcome = await settledQueryArg(settled[2], "pull requests query");
      updatesOutcome = await settledQueryArg(settled[3], "pull request updates query");
    }

    const issuesExtracted = extractRepoItems(issuesOutcome.events, confirmedCoordinates);
    const patchesExtracted = extractRepoItems(patchesOutcome.events, confirmedCoordinates);
    const prsExtracted = extractRepoItems(prsOutcome.events, confirmedCoordinates);
    let updatesExtracted = extractRepoItems(updatesOutcome.events, confirmedCoordinates);
    let updatesFallbackError: string | undefined;
    const prIds = prsExtracted.prs.map((pr) => pr.id);
    if (prIds.length > 0) {
      const fallbackOutcome = await settledQuery(
        runner.query(
          [
            { kinds: [KINDS.PR_UPDATE], "#e": prIds } as NostrFilter,
            { kinds: [KINDS.PR_UPDATE], "#E": prIds } as NostrFilter
          ],
          itemQueryOptions,
          { limit: maxItems, timeoutMs: 8000 },
          "pull request updates fallback query"
        ),
        "pull request updates fallback query"
      );
      if (!fallbackOutcome.ok) {
        updatesFallbackError = fallbackOutcome.error ?? "unknown error";
      } else {
        const fallbackUpdates = extractRepoItems(fallbackOutcome.events, confirmedCoordinates).prUpdates;
        if (fallbackUpdates.length > 0) {
          const merged = new Map(updatesExtracted.prUpdates.map((update) => [update.id, update]));
          for (const update of fallbackUpdates) merged.set(update.id, update);
          updatesExtracted = { ...updatesExtracted, prUpdates: [...merged.values()] };
        }
      }
    }

    let issuesPane: PaneResult<IssueItem> = buildPane(issuesExtracted.issues, maxItems);
    if (!issuesOutcome.ok) {
      issuesPane = { ...issuesPane, error: paneError("issues", "issues query", "Issues query failed", issuesOutcome) };
    }
    let patchesPane: PaneResult<PatchItem> = buildPane(patchesExtracted.patches, maxItems);
    if (!patchesOutcome.ok) {
      patchesPane = { ...patchesPane, error: paneError("patches", "patches query", "Patches query failed", patchesOutcome) };
    }
    const prsWithUpdates = prsExtracted.prs.map((pr) => prUpdateApplication(pr, updatesExtracted.prUpdates));
    let prsPane: PaneResult<PrItem> = buildPane(prsWithUpdates, maxItems);
    if (!prsOutcome.ok || !updatesOutcome.ok || updatesFallbackError) {
      const messages = [
        !prsOutcome.ok ? `Pull requests query failed: ${prsOutcome.error ?? "unknown error"}` : "",
        !updatesOutcome.ok ? `Pull request updates query failed: ${updatesOutcome.error ?? "unknown error"}` : "",
        updatesFallbackError ? `Pull request updates fallback query failed: ${updatesFallbackError}` : ""
      ].filter(Boolean);
      prsPane = { ...prsPane, error: { pane: "prs", operation: "pull requests query", message: messages.join("; ") } };
    }
    const clippedNotices: Array<[string, PaneResult<unknown>]> = [
      ["issues", issuesPane],
      ["patches", patchesPane],
      ["pull-requests", prsPane]
    ];
    for (const [pane, result] of clippedNotices) {
      if (result.clipped) warnings.push({ code: "items-clipped", message: `Showing latest ${result.items.length} of ${result.total} ${pane}.`, pane });
    }
    if (discovery.rejected > 0 || issuesExtracted.ignored > 0 || patchesExtracted.ignored > 0 || prsExtracted.ignored > 0) {
      const ignored = discovery.rejected + issuesExtracted.ignored + patchesExtracted.ignored + prsExtracted.ignored;
      warnings.push({ code: "invalid-events-ignored", message: `Ignored ${ignored} invalid or unrelated events while loading repository data.`, pane: "discovery" });
    }

    const shell: RepoShell = {
      coordinate: coordinate.raw,
      identifier,
      selectedPubkey,
      group,
      announcements,
      announcementIds,
      seedAnnouncement: seedEvent,
      fields: { ...fallbackFields, ...group.fields },
      state,
      issues: issuesPane,
      patches: patchesPane,
      prs: prsPane,
      repoDeleted: false,
      warnings,
      errors,
      relaysHints: mergedRelays,
      maxItems
    };
    return { ok: true, shell };
  }

  return { runner, loadShell };
}

function buildPane<T extends { createdAt: number; id: string }>(items: readonly T[], maxItems: number): PaneResult<T> {
  const clamped = clampList(items, maxItems);
  return { items: clamped.items, total: clamped.total, clipped: clamped.clipped };
}

async function settledQueryArg(settled: PromiseSettledResult<QueryOutcome>, operation: string): Promise<QueryOutcome> {
  if (settled.status === "fulfilled") return settled.value;
  return {
    ok: false,
    events: [],
    incomplete: true,
    error: `${operation} threw: ${settled.reason instanceof Error ? settled.reason.message : String(settled.reason)}`,
    rejected: 0
  };
}

export type { RepoCoordinate };
