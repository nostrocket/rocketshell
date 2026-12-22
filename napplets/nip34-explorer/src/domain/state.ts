import { getStateHead, getStateRefs, isValidEvent, isNewerEvent, type StateHead, type StateRef } from "./events";
import { getEventD } from "./events";
import { KINDS } from "./kinds";
import type { NostrEvent } from "./types";

export interface ExtractedState {
  event: NostrEvent;
  d: string;
  publisher: string;
  createdAt: number;
  refs: StateRef[];
  head?: StateHead;
  defaultBranch?: StateRef;
  refWarnings: string[];
}

export interface IgnoredState {
  event: NostrEvent;
  reason: "non-maintainer" | "not-active-at-time" | "wrong-identifier" | "malformed";
  detail: string;
  newerThanSelected: boolean;
}

export interface StateWarning {
  code: string;
  message: string;
  eventId?: string;
  pubkey?: string;
}

export type RefChangeStatus = "added" | "removed" | "unchanged" | "advanced" | "rewound" | "diverged";

export interface RefChange {
  name: string;
  type: "branch" | "tag";
  status: RefChangeStatus;
  from?: string;
  to?: string;
}

export interface StateSelection {
  selected?: ExtractedState;
  previous?: ExtractedState;
  states: ExtractedState[];
  ignored: IgnoredState[];
  warnings: StateWarning[];
  refChanges: RefChange[];
}

export function resolveDefaultBranch(refs: readonly StateRef[], head?: StateHead): StateRef | undefined {
  const branches = refs.filter((ref) => ref.type === "branch");
  if (head?.branch) {
    const target = branches.find((ref) => ref.name === `refs/heads/${head.branch}`);
    if (target) return target;
  }
  if (head?.commit) {
    const byCommit = branches.find((ref) => ref.commit === head.commit);
    if (byCommit) return byCommit;
  }
  return branches.find((ref) => ref.name === "refs/heads/main")
    ?? branches.find((ref) => ref.name === "refs/heads/master")
    ?? branches[0];
}

export function extractState(event: NostrEvent, identifier?: string): ExtractedState | undefined {
  if (!isValidEvent(event) || event.kind !== KINDS.REPO_STATE) return undefined;
  const d = getEventD(event) ?? "";
  if (identifier !== undefined && d !== identifier) return undefined;
  const parsedRefs = getStateRefs(event);
  const head = getStateHead(event);
  return {
    event,
    d,
    publisher: event.pubkey.toLowerCase(),
    createdAt: event.created_at,
    refs: parsedRefs.refs,
    ...(head ? { head } : {}),
    defaultBranch: resolveDefaultBranch(parsedRefs.refs, head),
    refWarnings: parsedRefs.warnings
  };
}

export function selectLatestState(
  rawStates: readonly unknown[],
  isMaintainerAt: (pubkey: string, timestamp: number) => boolean,
  options: { identifier?: string } = {}
): StateSelection {
  const warnings: StateWarning[] = [];
  const states: ExtractedState[] = [];
  const ignored: IgnoredState[] = [];

  for (const raw of rawStates) {
    if (!isValidEvent(raw) || raw.kind !== KINDS.REPO_STATE) continue;
    if (options.identifier !== undefined && getEventD(raw) !== options.identifier) {
      ignored.push({
        event: raw,
        reason: "wrong-identifier",
        detail: `State ${raw.id.slice(0, 8)} targets a different identifier`,
        newerThanSelected: false
      });
      continue;
    }
    const extracted = extractState(raw, options.identifier);
    if (!extracted) {
      ignored.push({
        event: raw,
        reason: "malformed",
        detail: `Malformed state event ${raw.id.slice(0, 8)}`,
        newerThanSelected: false
      });
      continue;
    }
    const pubkey = extracted.publisher;
    const everMaintainer = isMaintainerAt(pubkey, Number.MAX_SAFE_INTEGER);
    if (!isMaintainerAt(pubkey, extracted.createdAt)) {
      ignored.push({
        event: raw,
        reason: everMaintainer ? "not-active-at-time" : "non-maintainer",
        detail: everMaintainer
          ? `State ${raw.id.slice(0, 8)} was published when ${pubkey.slice(0, 8)} was not an active maintainer`
          : `State ${raw.id.slice(0, 8)} is from non-maintainer ${pubkey.slice(0, 8)}`,
        newerThanSelected: false
      });
      continue;
    }
    states.push(extracted);
  }

  states.sort((a, b) => (isNewerEvent(a.event, b.event) ? -1 : 1));
  const selected = states[0];
  const previous = states[1];

  if (selected) {
    for (const entry of ignored) {
      entry.newerThanSelected = isNewerEvent(entry.event, selected.event);
      if (entry.newerThanSelected) {
        warnings.push({
          code: "ignored-newer-state",
          message: `Ignored newer state from ${entry.reason === "non-maintainer" ? "non-maintainer" : "inactive maintainer"} ${entry.event.pubkey.slice(0, 8)}.`,
          eventId: entry.event.id,
          pubkey: entry.event.pubkey
        });
      }
    }
  } else {
    warnings.push({ code: "missing-state", message: "No authorized repository state (kind 30618) is available from confirmed maintainers." });
    if (ignored.length > 0) {
      warnings.push({
        code: "ignored-state",
        message: `Ignored ${ignored.length} unauthorized repository state${ignored.length === 1 ? "" : "s"}.`
      });
    }
  }

  for (const state of states) {
    for (const refWarning of state.refWarnings) {
      warnings.push({ code: "state-ref-warning", message: refWarning, eventId: state.event.id, pubkey: state.publisher });
    }
  }

  const refChanges = selected && previous ? diffStateRefs(selected.refs, previous.refs) : [];
  return {
    ...(selected ? { selected } : {}),
    ...(previous ? { previous } : {}),
    states,
    ignored,
    warnings,
    refChanges
  };
}

export function diffStateRefs(current: readonly StateRef[], previous: readonly StateRef[]): RefChange[] {
  const currentMap = new Map(current.map((ref) => [ref.name, ref]));
  const previousMap = new Map(previous.map((ref) => [ref.name, ref]));
  const names = [...new Set([...currentMap.keys(), ...previousMap.keys()])].sort();
  const changes: RefChange[] = [];
  for (const name of names) {
    const next = currentMap.get(name);
    const prev = previousMap.get(name);
    if (next && !prev) {
      changes.push({ name, type: next.type, status: "added", to: next.commit });
      continue;
    }
    if (!next && prev) {
      changes.push({ name, type: prev.type, status: "removed", from: prev.commit });
      continue;
    }
    if (!next || !prev) continue;
    if (next.commit === prev.commit) {
      changes.push({ name, type: next.type, status: "unchanged", from: prev.commit, to: next.commit });
    } else if (prev.commit === next.commit || next.parents.includes(prev.commit)) {
      changes.push({ name, type: next.type, status: "advanced", from: prev.commit, to: next.commit });
    } else if (prev.parents.includes(next.commit)) {
      changes.push({ name, type: next.type, status: "rewound", from: prev.commit, to: next.commit });
    } else {
      changes.push({ name, type: next.type, status: "diverged", from: prev.commit, to: next.commit });
    }
  }
  return changes;
}
