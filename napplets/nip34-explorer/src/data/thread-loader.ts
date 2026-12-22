import type { NostrFilter } from "@napplet/sdk";
import { applyDeletions, buildThread, itemStatus, latestCoverNote, type CoverNoteResult, type ItemStatusResult, type ThreadResult } from "../domain/items";
import { KINDS, STATUS_KINDS } from "../domain/kinds";
import type { NostrEvent, PaneError } from "../domain/types";
import type { QueryOutcome } from "./query-runner";
import type { PaneResult, RepoShell } from "./repository-loader";

export interface RepoActivity {
  statuses: Map<string, ItemStatusResult>;
  covers: Map<string, CoverNoteResult>;
  threads: Map<string, ThreadResult>;
  deletedItemIds: Set<string>;
  deletedCommentIds: Set<string>;
  errors: PaneError[];
  notices: Array<{ code: string; message: string; pane?: string }>;
  partial: boolean;
}

export interface ActivityOptions {
  showLegacyReplies: boolean;
}

const EMPTY_OUTCOME: QueryOutcome = { ok: true, events: [], incomplete: false, rejected: 0 };

function errorFor(pane: string, operation: string, prefix: string, outcome: QueryOutcome): PaneError {
  return { pane, operation, message: `${prefix}: ${outcome.error ?? "unknown error"}` };
}

async function settle(promise: Promise<QueryOutcome>, operation: string): Promise<QueryOutcome> {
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

function outcomeFromSettled(settled: PromiseSettledResult<QueryOutcome>, operation: string): QueryOutcome {
  if (settled.status === "fulfilled") return settled.value;
  return {
    ok: false,
    events: [],
    incomplete: true,
    error: `${operation} threw: ${settled.reason instanceof Error ? settled.reason.message : String(settled.reason)}`,
    rejected: 0
  };
}

function allItems(shell: RepoShell) {
  return [
    ...shell.issues.items,
    ...shell.patches.items,
    ...shell.prs.items
  ];
}

function isDeletedBySameAuthor(
  target: { id: string; pubkey: string; createdAt: number },
  deletionEvents: readonly NostrEvent[]
): boolean {
  for (const deletion of deletionEvents) {
    if (deletion.kind !== KINDS.DELETION) continue;
    const author = deletion.pubkey.toLowerCase();
    if (author !== target.pubkey.toLowerCase()) continue;
    if (target.createdAt > deletion.created_at) continue;
    const matches = deletion.tags.some((tag) => tag[0] === "e" && tag[1] === target.id);
    if (matches) return true;
  }
  return false;
}

export async function loadRepoActivity(shell: RepoShell, runner: { query: import("./query-runner").QueryRunner["query"] }, options: ActivityOptions): Promise<RepoActivity> {
  const errors: PaneError[] = [];
  const notices: RepoActivity["notices"] = [];
  const items = allItems(shell);
  const itemIds = [...new Set(items.map((item) => item.id))];
  const statuses = new Map<string, ItemStatusResult>();
  const covers = new Map<string, CoverNoteResult>();
  const threads = new Map<string, ThreadResult>();
  const deletedItemIds = new Set<string>();
  const deletedCommentIds = new Set<string>();

  if (itemIds.length === 0) {
    return { statuses, covers, threads, deletedItemIds, deletedCommentIds, errors, notices, partial: false };
  }

  const statusFilters: NostrFilter[] = [{ kinds: [...STATUS_KINDS], "#e": itemIds }];
  const coverFilters: NostrFilter[] = [{ kinds: [KINDS.COVER_NOTE], "#e": itemIds }];
  const commentRootFilters: NostrFilter[] = [{ kinds: [KINDS.COMMENT], "#E": itemIds }];
  const commentParentFilters: NostrFilter[] = [{ kinds: [KINDS.COMMENT], "#e": itemIds }];
  const legacyFilters: NostrFilter[] = [{ kinds: [KINDS.LEGACY_REPLY, 1], "#e": itemIds }];

  const promises: Array<Promise<QueryOutcome>> = [
    runner.query(statusFilters, { limit: 200, timeoutMs: 6000 }, { limit: 200, timeoutMs: 6000 }, "statuses query"),
    runner.query(coverFilters, { limit: 50, timeoutMs: 6000 }, { limit: 50, timeoutMs: 6000 }, "cover notes query"),
    runner.query(commentRootFilters, { limit: 200, timeoutMs: 6000 }, { limit: 200, timeoutMs: 6000 }, "comments root query"),
    runner.query(commentParentFilters, { limit: 200, timeoutMs: 6000 }, { limit: 200, timeoutMs: 6000 }, "comments parent query")
  ];
  if (options.showLegacyReplies) {
    promises.push(runner.query(legacyFilters, { limit: 200, timeoutMs: 6000 }, { limit: 200, timeoutMs: 6000 }, "legacy comments query"));
  }
  const settled = await Promise.allSettled(promises);
  const statusOutcome = outcomeFromSettled(settled[0]!, "statuses query");
  const coverOutcome = outcomeFromSettled(settled[1]!, "cover notes query");
  const commentRootOutcome = outcomeFromSettled(settled[2]!, "comments root query");
  const commentParentOutcome = outcomeFromSettled(settled[3]!, "comments parent query");
  const legacyOutcome = options.showLegacyReplies ? outcomeFromSettled(settled[4]!, "legacy comments query") : EMPTY_OUTCOME;

  if (!statusOutcome.ok) errors.push(errorFor("statuses", "statuses query", "Statuses query failed", statusOutcome));
  if (!coverOutcome.ok) errors.push(errorFor("covers", "cover notes query", "Cover notes query failed", coverOutcome));
  const commentErrors: string[] = [];
  if (!commentRootOutcome.ok) commentErrors.push(`Comments root query failed: ${commentRootOutcome.error ?? "unknown error"}`);
  if (!commentParentOutcome.ok) commentErrors.push(`Comments parent query failed: ${commentParentOutcome.error ?? "unknown error"}`);
  if (!legacyOutcome.ok) commentErrors.push(`Legacy comments query failed: ${legacyOutcome.error ?? "unknown error"}`);
  if (commentErrors.length > 0) {
    errors.push({ pane: "comments", operation: "comments query", message: commentErrors.join("; ") });
  }

  const statusEventsRaw: NostrEvent[] = [...statusOutcome.events];
  const coverEventsRaw: NostrEvent[] = [...coverOutcome.events];
  const commentEventsRaw: NostrEvent[] = dedupeById([
    ...commentRootOutcome.events,
    ...commentParentOutcome.events,
    ...(options.showLegacyReplies ? legacyOutcome.events : [])
  ]);

  const targetIds = [...new Set([
    ...shell.announcementIds,
    ...itemIds,
    ...statusEventsRaw.map((event) => event.id),
    ...coverEventsRaw.map((event) => event.id),
    ...commentEventsRaw.map((event) => event.id)
  ])];
  let deletionOutcome = EMPTY_OUTCOME;
  if (targetIds.length > 0) {
    deletionOutcome = await settle(
      runner.query([{ kinds: [KINDS.DELETION], "#e": targetIds }] as NostrFilter[], { limit: 200, timeoutMs: 5000 }, { limit: 200, timeoutMs: 5000 }, "activity deletions query"),
      "activity deletions query"
    );
  }
  if (!deletionOutcome.ok) {
    errors.push(errorFor("deletions", "activity deletions query", "Deletions query failed", deletionOutcome));
  }
  const deletionEvents = deletionOutcome.events;
  const deletionResult = applyDeletions([...statusEventsRaw, ...coverEventsRaw, ...commentEventsRaw], deletionEvents);
  const deletedIds = deletionResult.deletedIds;
  for (const item of items) {
    if (isDeletedBySameAuthor(item, deletionEvents)) deletedItemIds.add(item.id);
  }
  const statusEvents = statusEventsRaw.filter((event) => !deletedIds.has(event.id)).sort((a, b) => (a.created_at !== b.created_at ? b.created_at - a.created_at : a.id.localeCompare(b.id)));
  const coverEvents = coverEventsRaw.filter((event) => !deletedIds.has(event.id));
  const commentEvents = commentEventsRaw;
  for (const id of deletedIds) {
    if (commentEvents.some((event) => event.id === id)) deletedCommentIds.add(id);
  }

  for (const item of items) {
    const authorityFn = (event: NostrEvent): boolean => {
      if (event.pubkey.toLowerCase() === item.pubkey.toLowerCase()) return true;
      return shell.group.membersAtTime(event.pubkey, event.created_at);
    };
    const status = itemStatus(item, statusEvents, authorityFn);
    statuses.set(item.id, status);
    const cover = latestCoverNote(coverEvents, item.id, authorityFn);
    covers.set(item.id, cover);
    const thread = buildThread(item.id, commentEvents, { deletedIds, maxPerRoot: 200, maxDepth: 32 });
    threads.set(item.id, thread);
    if (thread.clamped) {
      notices.push({ code: "comments-clamped", message: `Showing the latest 200 comments for item ${item.id.slice(0, 8)}.`, pane: "comments" });
    }
    if (thread.warnings.length > 0) {
      for (const warning of thread.warnings) notices.push({ code: "thread-warning", message: warning, pane: "comments" });
    }
  }

  if (statusOutcome.rejected > 0 || coverOutcome.rejected > 0 || commentRootOutcome.rejected + commentParentOutcome.rejected + legacyOutcome.rejected > 0) {
    const rejected = statusOutcome.rejected + coverOutcome.rejected + commentRootOutcome.rejected + commentParentOutcome.rejected + legacyOutcome.rejected;
    notices.push({ code: "invalid-events-ignored", message: `Ignored ${rejected} invalid status, cover note, or comment events.`, pane: "comments" });
  }

  const partial = errors.length > 0 || statusOutcome.incomplete || coverOutcome.incomplete || commentRootOutcome.incomplete || commentParentOutcome.incomplete || legacyOutcome.incomplete || deletionOutcome.incomplete;
  return { statuses, covers, threads, deletedItemIds, deletedCommentIds, errors, notices, partial };
}

function dedupeById(events: readonly NostrEvent[]): NostrEvent[] {
  const seen = new Set<string>();
  const result: NostrEvent[] = [];
  for (const event of events) {
    if (seen.has(event.id)) continue;
    seen.add(event.id);
    result.push(event);
  }
  return result;
}

export type { PaneResult };
