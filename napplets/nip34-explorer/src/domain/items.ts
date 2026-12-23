import {
  extractEmailSubject,
  firstTagValue,
  getEventD,
  getLabels,
  getPatchBodyText,
  getPatchChainState,
  getPatchDiffText,
  getRepoRecipientPubkeys,
  getRootRepositoryCoordinates,
  getStatusRootId,
  getSubject,
  isValidEvent,
  isNewerEvent,
  normalizeEvents,
  stripPatchPrefix,
  tagValues
} from "./events";
import { normalizeCloneUrl, normalizeCommitId, normalizePubkey, validateLinkUrl, type RepoCoordinate } from "./format";
import { KINDS, STATUS_KIND_LABELS, STATUS_KINDS, type StatusKind } from "./kinds";
import type { NostrEvent } from "./types";

export interface ItemBase {
  id: string;
  pubkey: string;
  createdAt: number;
  kind: number;
  repoCoordinates: string[];
  subject: string;
  content: string;
  labels: string[];
  recipients: string[];
  deleted?: boolean;
}

export interface IssueItem extends ItemBase {
  type: "issue";
  kind: typeof KINDS.ISSUE;
}

export interface PatchItem extends ItemBase {
  type: "patch";
  kind: typeof KINDS.PATCH;
  diffText?: string;
  bodyText: string;
  emailSubject?: string;
  commit?: string;
  parentCommit?: string;
  isCoverLetter: boolean;
  isRoot: boolean;
  isRootRevision: boolean;
  chainLabels: string[];
}

export interface PrItem extends ItemBase {
  type: "pr";
  kind: typeof KINDS.PR;
  diffText?: string;
  /** Initial revision metadata preserved before update events override the latest tip. */
  initialTipCommit?: string;
  initialMergeBase?: string;
  tipCommit?: string;
  mergeBase?: string;
  targetBranch?: string;
  branchName?: string;
  cloneUrls: string[];
  rootPatchIds: string[];
  updates: PrUpdate[];
}

export interface PrUpdate {
  id: string;
  pubkey: string;
  createdAt: number;
  rootPrId: string;
  tipCommit?: string;
  mergeBase?: string;
  cloneUrls: string[];
  content: string;
  diffText?: string;
}

export type RepoItem = IssueItem | PatchItem | PrItem;

const MENTION = "mention";

export function filterRepositoryCoordinates(coordinates: readonly string[], confirmed: ReadonlySet<string>): string[] {
  return coordinates.filter((coordinate) => confirmed.has(coordinate));
}

export function extractIssue(event: NostrEvent): IssueItem | undefined {
  if (!isValidEvent(event) || event.kind !== KINDS.ISSUE) return undefined;
  const repoCoordinates = getRootRepositoryCoordinates(event);
  const subject = getSubject(event) ?? "";
  return {
    id: event.id,
    pubkey: event.pubkey.toLowerCase(),
    createdAt: event.created_at,
    kind: KINDS.ISSUE,
    type: "issue",
    repoCoordinates,
    subject,
    content: event.content,
    labels: getLabels(event),
    recipients: getRepoRecipientPubkeys(event)
  };
}

export function extractPatch(event: NostrEvent): PatchItem | undefined {
  if (!isValidEvent(event) || event.kind !== KINDS.PATCH) return undefined;
  const repoCoordinates = getRootRepositoryCoordinates(event);
  const emailSubject = extractEmailSubject(event.content);
  const tagSubject = getSubject(event);
  const rawSubject = tagSubject ?? emailSubject;
  const subject = rawSubject ? stripPatchPrefix(rawSubject) : "";
  const chain = getPatchChainState(event, rawSubject);
  const diffText = getPatchDiffText(event.content);
  const bodyText = getPatchBodyText(event.content);
  const commit = normalizeCommitId(firstTagValue(event, "commit"));
  const parentCommit = normalizeCommitId(firstTagValue(event, "parent-commit"));
  return {
    id: event.id,
    pubkey: event.pubkey.toLowerCase(),
    createdAt: event.created_at,
    kind: KINDS.PATCH,
    type: "patch",
    repoCoordinates,
    subject,
    content: event.content,
    labels: chain.labels,
    chainLabels: chain.chainLabels,
    recipients: getRepoRecipientPubkeys(event),
    ...(diffText ? { diffText } : {}),
    bodyText,
    ...(emailSubject ? { emailSubject } : {}),
    ...(commit ? { commit } : {}),
    ...(parentCommit ? { parentCommit } : {}),
    isCoverLetter: chain.isCoverLetter,
    isRoot: chain.isRoot,
    isRootRevision: chain.isRootRevision
  };
}

export function extractPr(event: NostrEvent): PrItem | undefined {
  if (!isValidEvent(event) || event.kind !== KINDS.PR) return undefined;
  const repoCoordinates = getRootRepositoryCoordinates(event);
  const subject = getSubject(event) ?? firstNonEmptyLine(event.content) ?? "Untitled pull request";
  const tipCommit = normalizeCommitId(firstTagValue(event, "c"));
  const mergeBase = normalizeCommitId(firstTagValue(event, "merge-base"));
  const targetBranch = firstTagValue(event, "b") ?? firstTagValue(event, "target-branch");
  const branchName = firstTagValue(event, "branch-name");
  const cloneUrls: string[] = [];
  for (const value of tagValues(event, "clone")) {
    const valid = normalizeCloneUrl(value);
    if (valid && !cloneUrls.includes(valid)) cloneUrls.push(valid);
  }
  const rootPatchIds = tagValues(event, "e").filter((value) => /^[0-9a-f]{64}$/i.test(value));
  const diffText = getPatchDiffText(event.content);
  return {
    id: event.id,
    pubkey: event.pubkey.toLowerCase(),
    createdAt: event.created_at,
    kind: KINDS.PR,
    type: "pr",
    repoCoordinates,
    subject,
    content: event.content,
    labels: getLabels(event),
    recipients: getRepoRecipientPubkeys(event),
    ...(diffText ? { diffText } : {}),
    ...(tipCommit ? { tipCommit } : {}),
    ...(mergeBase ? { mergeBase } : {}),
    ...(targetBranch ? { targetBranch } : {}),
    ...(branchName ? { branchName } : {}),
    cloneUrls,
    rootPatchIds,
    updates: []
  };
}

function firstNonEmptyLine(content: string): string | undefined {
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed) return trimmed.slice(0, 200);
  }
  return undefined;
}

export function extractPrUpdate(event: NostrEvent): PrUpdate | undefined {
  if (!isValidEvent(event) || event.kind !== KINDS.PR_UPDATE) return undefined;
  const eTags = event.tags.filter((tag) => tag[0] === "E" || tag[0] === "e");
  const rootPrId = eTags.find((tag) => tag[0] === "E")?.[1] ?? eTags[0]?.[1];
  if (!rootPrId || !/^[0-9a-f]{64}$/i.test(rootPrId)) return undefined;
  const tipCommit = normalizeCommitId(firstTagValue(event, "c"));
  const mergeBase = normalizeCommitId(firstTagValue(event, "merge-base"));
  const cloneUrls: string[] = [];
  for (const value of tagValues(event, "clone")) {
    const valid = normalizeCloneUrl(value);
    if (valid && !cloneUrls.includes(valid)) cloneUrls.push(valid);
  }
  const diffText = getPatchDiffText(event.content);
  return {
    id: event.id,
    pubkey: event.pubkey.toLowerCase(),
    createdAt: event.created_at,
    rootPrId,
    ...(tipCommit ? { tipCommit } : {}),
    ...(mergeBase ? { mergeBase } : {}),
    cloneUrls,
    content: event.content,
    ...(diffText ? { diffText } : {})
  };
}

export interface ExtractedItems {
  issues: IssueItem[];
  patches: PatchItem[];
  prs: PrItem[];
  prUpdates: PrUpdate[];
  ignored: number;
}

export function sortNewest<T extends { createdAt: number; id: string }>(items: readonly T[]): T[] {
  return [...items].sort((a, b) => {
    if (a.createdAt !== b.createdAt) return b.createdAt - a.createdAt;
    return a.id.localeCompare(b.id);
  });
}

function filterByCoordinates<T extends { repoCoordinates: string[] }>(items: readonly T[], confirmed: ReadonlySet<string>): T[] {
  return items.filter((item) => item.repoCoordinates.some((coordinate) => confirmed.has(coordinate) && !coordinate.toLowerCase().includes(MENTION)));
}

export function extractRepoItems(rawEvents: readonly unknown[], confirmedCoordinates: readonly string[]): ExtractedItems {
  const confirmed = new Set(confirmedCoordinates);
  const { events, rejected } = normalizeEvents(rawEvents);
  const issueMap = new Map<string, IssueItem>();
  const patchMap = new Map<string, PatchItem>();
  const prMap = new Map<string, PrItem>();
  const updateMap = new Map<string, PrUpdate>();
  let ignored = rejected;
  for (const event of events) {
    if (event.kind === KINDS.ISSUE) {
      const item = extractIssue(event);
      if (!item) { ignored += 1; continue; }
      if (!filterByCoordinates([item], confirmed).length) { ignored += 1; continue; }
      if (!issueMap.has(item.id)) issueMap.set(item.id, item);
    } else if (event.kind === KINDS.PATCH) {
      const item = extractPatch(event);
      if (!item) { ignored += 1; continue; }
      if (!filterByCoordinates([item], confirmed).length) { ignored += 1; continue; }
      if (!patchMap.has(item.id)) patchMap.set(item.id, item);
    } else if (event.kind === KINDS.PR) {
      const item = extractPr(event);
      if (!item) { ignored += 1; continue; }
      if (!filterByCoordinates([item], confirmed).length) { ignored += 1; continue; }
      if (!prMap.has(item.id)) prMap.set(item.id, item);
    } else if (event.kind === KINDS.PR_UPDATE) {
      const update = extractPrUpdate(event);
      if (!update) { ignored += 1; continue; }
      if (!updateMap.has(update.id)) updateMap.set(update.id, update);
    } else {
      ignored += 1;
    }
  }
  return {
    issues: sortNewest([...issueMap.values()]),
    patches: sortNewest([...patchMap.values()]),
    prs: sortNewest([...prMap.values()]),
    prUpdates: sortNewest([...updateMap.values()]),
    ignored
  };
}

export function prUpdateApplication(pr: PrItem, updates: readonly PrUpdate[]): PrItem {
  const relevant = updates
    .filter((update) => update.rootPrId === pr.id)
    .sort((a, b) => (a.createdAt !== b.createdAt ? a.createdAt - b.createdAt : a.id.localeCompare(b.id)));
  if (relevant.length === 0) return { ...pr, updates: [] };
  const initialTipCommit = pr.initialTipCommit ?? pr.tipCommit;
  const initialMergeBase = pr.initialMergeBase ?? pr.mergeBase;
  let tipCommit = pr.tipCommit;
  let mergeBase = pr.mergeBase;
  const cloneUrls = [...pr.cloneUrls];
  for (const update of relevant) {
    if (update.tipCommit) tipCommit = update.tipCommit;
    if (update.mergeBase) mergeBase = update.mergeBase;
    for (const url of update.cloneUrls) if (!cloneUrls.includes(url)) cloneUrls.push(url);
  }
  return {
    ...pr,
    ...(initialTipCommit ? { initialTipCommit } : {}),
    ...(initialMergeBase ? { initialMergeBase } : {}),
    ...(tipCommit ? { tipCommit } : {}),
    ...(mergeBase ? { mergeBase } : {}),
    cloneUrls,
    updates: relevant
  };
}

export interface PrVersion {
  index: number;
  label: string;
  id: string;
  createdAt: number;
  kind: "initial" | "update";
  tipCommit?: string;
  mergeBase?: string;
  diffText?: string;
}

/** Ordered PR revisions (initial kind 1618 plus kind 1619 updates) for the diff timeline. */
export function prVersions(pr: PrItem): PrVersion[] {
  const updates = [...pr.updates].sort((a, b) => (a.createdAt !== b.createdAt ? a.createdAt - b.createdAt : a.id.localeCompare(b.id)));
  const versions: PrVersion[] = [{
    index: 1,
    label: "Version 1 (initial)",
    id: pr.id,
    createdAt: pr.createdAt,
    kind: "initial",
    ...(pr.initialTipCommit ?? pr.tipCommit ? { tipCommit: pr.initialTipCommit ?? pr.tipCommit } : {}),
    ...(pr.initialMergeBase ?? pr.mergeBase ? { mergeBase: pr.initialMergeBase ?? pr.mergeBase } : {}),
    ...(pr.diffText ? { diffText: pr.diffText } : {})
  }];
  for (const update of updates) {
    versions.push({
      index: versions.length + 1,
      label: `Version ${versions.length + 1} (update ${update.id.slice(0, 8)})`,
      id: update.id,
      createdAt: update.createdAt,
      kind: "update",
      ...(update.tipCommit ? { tipCommit: update.tipCommit } : {}),
      ...(update.mergeBase ? { mergeBase: update.mergeBase } : {}),
      ...(update.diffText ? { diffText: update.diffText } : {})
    });
  }
  return versions;
}

export type ItemStatusValue = "open" | "resolved" | "closed" | "draft" | "unspecified";

export interface ItemStatusResult {
  status: ItemStatusValue;
  kind?: StatusKind;
  label: string;
  event?: NostrEvent;
  updatedAt?: number;
  history: NostrEvent[];
  ignored: number;
}

export function statusKindToValue(kind: StatusKind): Exclude<ItemStatusValue, "unspecified"> {
  if (kind === KINDS.STATUS_OPEN) return "open";
  if (kind === KINDS.STATUS_RESOLVED) return "resolved";
  if (kind === KINDS.STATUS_CLOSED) return "closed";
  return "draft";
}

export function itemStatus(
  item: { id: string },
  statusEvents: readonly unknown[],
  authorityFn: (event: NostrEvent) => boolean
): ItemStatusResult {
  const authorized: NostrEvent[] = [];
  let ignored = 0;
  for (const raw of statusEvents) {
    if (!isValidEvent(raw) || !(STATUS_KINDS as readonly number[]).includes(raw.kind)) { ignored += 1; continue; }
    if (getStatusRootId(raw) !== item.id) { ignored += 1; continue; }
    if (!authorityFn(raw)) { ignored += 1; continue; }
    if (!authorized.some((existing) => existing.id === raw.id)) authorized.push(raw);
  }
  authorized.sort((a, b) => (isNewerEvent(a, b) ? -1 : 1));
  const latest = authorized[0];
  if (!latest) {
    return { status: "unspecified", label: "Open (default)", history: [], ignored };
  }
  const kind = latest.kind as StatusKind;
  return {
    status: statusKindToValue(kind),
    kind,
    label: STATUS_KIND_LABELS[kind],
    event: latest,
    updatedAt: latest.created_at,
    history: authorized,
    ignored
  };
}

export interface CoverNoteResult {
  note?: NostrEvent;
  content?: string;
  author?: string;
  createdAt?: number;
  ignored: number;
}

export function latestCoverNote(
  notes: readonly unknown[],
  rootId: string,
  authorityFn: (event: NostrEvent) => boolean
): CoverNoteResult {
  const authorized: NostrEvent[] = [];
  let ignored = 0;
  for (const raw of notes) {
    if (!isValidEvent(raw) || raw.kind !== KINDS.COVER_NOTE) { ignored += 1; continue; }
    if (getStatusRootId(raw) !== rootId) { ignored += 1; continue; }
    if (!authorityFn(raw)) { ignored += 1; continue; }
    if (!authorized.some((existing) => existing.id === raw.id)) authorized.push(raw);
  }
  authorized.sort((a, b) => (isNewerEvent(a, b) ? -1 : 1));
  const latest = authorized[0];
  if (!latest) return { ignored };
  return {
    note: latest,
    content: latest.content,
    author: latest.pubkey.toLowerCase(),
    createdAt: latest.created_at,
    ignored
  };
}

export interface DeletionNotice {
  deletionId: string;
  author: string;
  targetId?: string;
  coordinate?: string;
  createdAt: number;
}

export interface DeletionResult {
  visible: NostrEvent[];
  deletedIds: Set<string>;
  deletedCoordinates: Set<string>;
  notices: DeletionNotice[];
}

export function applyDeletions(events: readonly NostrEvent[], deletionEvents: readonly unknown[]): DeletionResult {
  const targetById = new Map(events.map((event) => [event.id, event]));
  const deletedIds = new Set<string>();
  const deletedCoordinates = new Set<string>();
  const notices: DeletionNotice[] = [];
  const validEvents = events.filter(isValidEvent);
  for (const raw of deletionEvents) {
    if (!isValidEvent(raw) || raw.kind !== KINDS.DELETION) continue;
    const author = raw.pubkey.toLowerCase();
    for (const tag of raw.tags) {
      if (tag[0] === "e" && typeof tag[1] === "string") {
        const target = targetById.get(tag[1]);
        if (target && target.pubkey.toLowerCase() === author && target.created_at <= raw.created_at) {
          deletedIds.add(target.id);
          notices.push({ deletionId: raw.id, author, targetId: target.id, createdAt: raw.created_at });
        }
      } else if (tag[0] === "a" && typeof tag[1] === "string") {
        const parts = tag[1].split(":");
        if (parts.length >= 3 && parts[0] === String(KINDS.REPO)) {
          const coordinatePubkey = parts[1]?.toLowerCase();
          const coordinateD = parts.slice(2).join(":");
          if (coordinatePubkey === author) {
            for (const event of validEvents) {
              if (event.kind === KINDS.REPO && event.pubkey.toLowerCase() === author && getEventD(event) === coordinateD && event.created_at <= raw.created_at) {
                deletedIds.add(event.id);
                deletedCoordinates.add(tag[1]);
                notices.push({ deletionId: raw.id, author, targetId: event.id, coordinate: tag[1], createdAt: raw.created_at });
              }
            }
          }
        }
      }
    }
  }
  return {
    visible: events.filter((event) => !deletedIds.has(event.id)),
    deletedIds,
    deletedCoordinates,
    notices
  };
}

export interface ThreadComment {
  id: string;
  event: NostrEvent;
  author: string;
  createdAt: number;
  content: string;
  kind: number;
  parentId: string;
  legacy: boolean;
  deleted: boolean;
  depth: number;
  children: ThreadComment[];
}

export interface ThreadResult {
  roots: ThreadComment[];
  all: ThreadComment[];
  total: number;
  ignored: number;
  clamped: boolean;
  warnings: string[];
}

interface LegacyThreadInfo {
  rootId?: string;
  parentId?: string;
}

function getLegacyThreadInfo(event: NostrEvent): LegacyThreadInfo {
  const eTags = event.tags.filter((tag) => tag[0] === "e" && typeof tag[1] === "string" && /^[0-9a-f]{64}$/i.test(tag[1]));
  if (eTags.length === 0) return {};
  const rootTag = eTags.find((tag) => tag.slice(2).some((part) => part.trim().toLowerCase() === "root"));
  const replyTags = eTags.filter((tag) => tag.slice(2).some((part) => part.trim().toLowerCase() === "reply"));
  const rootId = rootTag?.[1] ?? eTags[0]?.[1];
  let parentId: string | undefined;
  if (replyTags.length > 0) parentId = replyTags[replyTags.length - 1]?.[1];
  else if (eTags.length > 1) parentId = eTags[eTags.length - 1]?.[1];
  if (!parentId || parentId === rootId) parentId = rootId;
  return { rootId, parentId };
}

function getCommentTagValue(event: NostrEvent, name: string): string | undefined {
  const tag = event.tags.find((candidate) => candidate[0] === name && typeof candidate[1] === "string");
  const value = tag?.[1]?.trim();
  return value && /^[0-9a-f]{64}$/i.test(value) ? value : undefined;
}

export function buildThread(
  rootId: string,
  rawEvents: readonly unknown[],
  options: { deletedIds?: ReadonlySet<string>; maxPerRoot?: number; maxDepth?: number } = {}
): ThreadResult {
  const maxPerRoot = options.maxPerRoot ?? 200;
  const maxDepth = options.maxDepth ?? 32;
  const warnings: string[] = [];
  const accepted: Array<{ event: NostrEvent; parentId: string; legacy: boolean }> = [];
  let ignored = 0;
  const seen = new Set<string>();
  for (const raw of rawEvents) {
    if (!isValidEvent(raw)) { ignored += 1; continue; }
    if (seen.has(raw.id)) continue;
    if (raw.kind === KINDS.COMMENT) {
      const root = getCommentTagValue(raw, "E");
      if (!root || root !== rootId) { ignored += 1; continue; }
      const parent = getCommentTagValue(raw, "e");
      const parentId = parent && parent !== rootId ? parent : rootId;
      seen.add(raw.id);
      accepted.push({ event: raw, parentId, legacy: false });
    } else if ((raw.kind === KINDS.LEGACY_REPLY || raw.kind === 1) && options.maxPerRoot !== 0) {
      const info = getLegacyThreadInfo(raw);
      if (!info.rootId || info.rootId !== rootId) { ignored += 1; continue; }
      seen.add(raw.id);
      accepted.push({ event: raw, parentId: info.parentId ?? rootId, legacy: true });
    } else {
      ignored += 1;
    }
  }
  accepted.sort((a, b) => (a.event.created_at !== b.event.created_at ? a.event.created_at - b.event.created_at : a.event.id.localeCompare(b.event.id)));
  const total = accepted.length;
  let clamped = false;
  let kept = accepted;
  if (total > maxPerRoot) {
    kept = accepted.slice(total - maxPerRoot);
    clamped = true;
  }
  const nodeById = new Map<string, ThreadComment>();
  const parentById = new Map<string, string>();
  for (const entry of kept) {
    const node: ThreadComment = {
      id: entry.event.id,
      event: entry.event,
      author: entry.event.pubkey.toLowerCase(),
      createdAt: entry.event.created_at,
      content: entry.event.content,
      kind: entry.event.kind,
      parentId: entry.parentId,
      legacy: entry.legacy,
      deleted: Boolean(options.deletedIds?.has(entry.event.id)),
      depth: 0,
      children: []
    };
    nodeById.set(node.id, node);
    parentById.set(node.id, entry.parentId);
  }
  const roots: ThreadComment[] = [];
  for (const node of nodeById.values()) {
    let parentId = parentById.get(node.id) ?? rootId;
    if (parentId === node.id) {
      warnings.push(`Comment ${node.id.slice(0, 8)} references itself as parent; attached at root.`);
      parentId = rootId;
    }
    let parent = parentId === rootId ? undefined : nodeById.get(parentId);
    if (parentId !== rootId && !parent) {
      parent = undefined;
      parentId = rootId;
    }
    if (parent) {
      // Cycle guard: walk upward to ensure this node is not an ancestor of the parent.
      let cursor: ThreadComment | undefined = parent;
      let cycle = false;
      while (cursor) {
        if (cursor.id === node.id) { cycle = true; break; }
        cursor = cursor.parentId === rootId ? undefined : nodeById.get(cursor.parentId);
      }
      if (cycle) {
        warnings.push(`Comment ${node.id.slice(0, 8)} creates a parent cycle; attached at root.`);
        node.parentId = rootId;
        parent = undefined;
      } else if (parent.depth >= maxDepth) {
        warnings.push(`Comment ${node.id.slice(0, 8)} exceeds maximum thread depth; attached at root.`);
        node.parentId = rootId;
        parent = undefined;
      }
    }
    if (parent) {
      node.parentId = parent.id;
      node.depth = parent.depth + 1;
      parent.children.push(node);
    } else {
      node.parentId = rootId;
      node.depth = 0;
      roots.push(node);
    }
  }
  const sortNodes = (nodes: ThreadComment[]): void => {
    nodes.sort((a, b) => (a.createdAt !== b.createdAt ? a.createdAt - b.createdAt : a.id.localeCompare(b.id)));
    for (const node of nodes) sortNodes(node.children);
  };
  sortNodes(roots);
  const all: ThreadComment[] = [];
  const walk = (node: ThreadComment): void => {
    all.push(node);
    for (const child of node.children) walk(child);
  };
  for (const root of roots) walk(root);
  return {
    roots,
    all,
    total,
    ignored,
    clamped,
    warnings: [...new Set(warnings)]
  };
}

export interface ExtractedLabel {
  label: string;
  eventId: string;
  author: string;
  createdAt: number;
}

export function authorizeLabelEvents(
  events: readonly unknown[],
  authorityFn: (event: NostrEvent) => boolean
): { labels: ExtractedLabel[]; ignored: number } {
  const labels: ExtractedLabel[] = [];
  let ignored = 0;
  for (const raw of events) {
    if (!isValidEvent(raw) || raw.kind !== KINDS.LABEL) { ignored += 1; continue; }
    if (!authorityFn(raw)) { ignored += 1; continue; }
    for (const label of getLabels(raw)) {
      labels.push({ label, eventId: raw.id, author: raw.pubkey.toLowerCase(), createdAt: raw.created_at });
    }
  }
  return { labels, ignored };
}

export function isAuthorizedItemAuthor(event: NostrEvent, item: { pubkey: string }): boolean {
  return event.pubkey.toLowerCase() === item.pubkey.toLowerCase();
}

export function extractRepoListItemLauncher(event: NostrEvent): { coordinate: string; identifier: string; pubkey: string } | undefined {
  if (!isValidEvent(event) || event.kind !== KINDS.REPO) return undefined;
  const d = getEventD(event);
  if (!d) return undefined;
  return { coordinate: `${KINDS.REPO}:${event.pubkey.toLowerCase()}:${d}`, identifier: d, pubkey: event.pubkey.toLowerCase() };
}

export function isSafeLabel(label: string): boolean {
  return label.length > 0 && label.length <= 64 && !/[\u0000-\u001f\u007f]/.test(label);
}

export interface ItemActivitySource {
  statuses?: ReadonlyMap<string, ItemStatusResult>;
  covers?: ReadonlyMap<string, CoverNoteResult>;
  threads?: ReadonlyMap<string, ThreadResult>;
}

export interface ItemActivitySummary {
  commentCount: number;
  lastActivityAt: number;
}

/** Derive row metadata (comment count and latest activity) from loaded items and activity. */
export function itemActivitySummary(item: RepoItem, activity: ItemActivitySource | undefined): ItemActivitySummary {
  let lastActivityAt = item.createdAt;
  let commentCount = 0;
  if (activity) {
    const status = activity.statuses?.get(item.id);
    if (status?.updatedAt !== undefined) lastActivityAt = Math.max(lastActivityAt, status.updatedAt);
    for (const event of status?.history ?? []) lastActivityAt = Math.max(lastActivityAt, event.created_at);
    const cover = activity.covers?.get(item.id);
    if (cover?.createdAt !== undefined) lastActivityAt = Math.max(lastActivityAt, cover.createdAt);
    const thread = activity.threads?.get(item.id);
    if (thread) {
      commentCount = thread.total;
      for (const node of thread.all) lastActivityAt = Math.max(lastActivityAt, node.createdAt);
    }
  }
  if (item.type === "pr") {
    for (const update of item.updates) lastActivityAt = Math.max(lastActivityAt, update.createdAt);
  }
  return { commentCount, lastActivityAt };
}

export type { RepoCoordinate };
