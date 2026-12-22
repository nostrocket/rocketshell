/** NIP-34 and related Nostr event kinds used by the read-only NIP-34 browser. */
export const KINDS = {
  REPO: 30617,
  REPO_STATE: 30618,
  PATCH: 1617,
  PR: 1618,
  PR_UPDATE: 1619,
  ISSUE: 1621,
  LEGACY_REPLY: 1622,
  COVER_NOTE: 1624,
  COMMENT: 1111,
  STATUS_OPEN: 1630,
  STATUS_RESOLVED: 1631,
  STATUS_CLOSED: 1632,
  STATUS_DRAFT: 1633,
  LABEL: 1985,
  DELETION: 5,
  GIT_REPOS: 10018,
  GIT_AUTHORS: 10017,
  REACTION: 7
} as const;

export type StatusKind =
  | typeof KINDS.STATUS_OPEN
  | typeof KINDS.STATUS_RESOLVED
  | typeof KINDS.STATUS_CLOSED
  | typeof KINDS.STATUS_DRAFT;

export const STATUS_KINDS: readonly StatusKind[] = [
  KINDS.STATUS_OPEN,
  KINDS.STATUS_RESOLVED,
  KINDS.STATUS_CLOSED,
  KINDS.STATUS_DRAFT
];

export const STATUS_KIND_LABELS: Record<StatusKind, string> = {
  [KINDS.STATUS_OPEN]: "Open",
  [KINDS.STATUS_RESOLVED]: "Resolved",
  [KINDS.STATUS_CLOSED]: "Closed",
  [KINDS.STATUS_DRAFT]: "Draft"
};

/** Patch chain tags are protocol metadata, not user-visible labels. */
export const PATCH_CHAIN_TAGS: ReadonlySet<string> = new Set([
  "root",
  "root-revision",
  "revision-root",
  "cover-letter"
]);

export const ITEM_KINDS = [KINDS.ISSUE, KINDS.PATCH, KINDS.PR] as const;
