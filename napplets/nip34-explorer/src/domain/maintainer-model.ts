import {
  extractRepoAnnouncement,
  getEventD,
  getRepoLegacyMaintainers,
  getRepoRelays,
  getRepoCloneUrls,
  getRepoBlossoms,
  getRepoWebUrls,
  getRepoUpstreams,
  getRepoHashtags,
  getRepoIsPrivate,
  isValidEvent,
  isNewerEvent,
  selectLatestPerAuthor,
  type RepoAnnouncementFields,
  type UpstreamTarget
} from "./events";
import { formatRepoCoordinate, normalizePubkey, shortPubkey, dedupeStrings } from "./format";
import { KINDS } from "./kinds";
import type { DomainWarning, NostrEvent } from "./types";

export type RoleLetter = "M" | "m" | "o";
export type MaintainerRole = "lead" | "co-maintainer" | "moderator" | "legacy" | "sole";

export interface RoleInterval {
  start: number;
  end?: number;
  /** True for the interval declared by a non-self defer sentinel (historical only). */
  deferred?: boolean;
  /** True when the role tag had no numeric start boundary. */
  untimedStart?: boolean;
}

export interface ParsedRoleRecord {
  letter: RoleLetter;
  subject: string;
  intervals: RoleInterval[];
  /** True when the tag ends in an open start boundary (not deferred). */
  active: boolean;
  deferred: boolean;
  isSelf: boolean;
  raw: string[];
}

export interface InvalidRoleRecord {
  raw: string[];
  reason: string;
  code: "invalid-role-record" | "role-conflict" | "self-defer-invalid";
}

export interface ParsedAnnouncement {
  event: NostrEvent;
  author: string;
  identifier: string;
  mode: "roles" | "legacy" | "implicit";
  roleTagsPresent: boolean;
  legacyTagsPresent: boolean;
  records: ParsedRoleRecord[];
  invalidRecords: InvalidRoleRecord[];
  legacyMaintainers: string[];
  selfDeferPresent: boolean;
  createdAt: number;
  projectionMismatch: boolean;
}

export interface RoleWindow {
  start: number;
  end?: number;
  deferred?: boolean;
  untimedStart?: boolean;
}

export interface MaintainerEntry {
  pubkey: string;
  roles: MaintainerRole[];
  primaryRole: MaintainerRole;
  confirmed: boolean;
  source: "role" | "legacy" | "implicit";
  windows: RoleWindow[];
  announcementId?: string;
  activeNow: boolean;
}

export interface RepoGroupFields {
  d: string;
  name: string;
  description: string;
  web: string[];
  clone: string[];
  relays: string[];
  blossoms: string[];
  upstreams: UpstreamTarget[];
  hashtags: string[];
  private: boolean;
  buzzChannel: boolean;
}

export interface RepoGroup {
  identifier: string;
  announcements: NostrEvent[];
  confirmedAnnouncements: NostrEvent[];
  unconfirmedAnnouncements: NostrEvent[];
  confirmedMaintainers: string[];
  confirmedModerators: string[];
  confirmedMembers: string[];
  maintainers: MaintainerEntry[];
  moderators: MaintainerEntry[];
  latestAnnouncement?: NostrEvent;
  fields: RepoGroupFields;
  warnings: DomainWarning[];
  confirmedCoordinates: string[];
  legacyFallback: boolean;
  selectedPubkey?: string;
  membersAtTime(pubkey: string, timestamp: number): boolean;
  maintainerAtTime(pubkey: string, timestamp: number): boolean;
}

export interface ResolveGroupOptions {
  identifier?: string;
  selectedPubkey?: string;
  now?: number;
}

function emptyFields(identifier: string): RepoGroupFields {
  return {
    d: identifier,
    name: identifier,
    description: "",
    web: [],
    clone: [],
    relays: [],
    blossoms: [],
    upstreams: [],
    hashtags: [],
    private: false,
    buzzChannel: false
  };
}

function parseBoundaries(
  rawParts: string[],
  isSelf: boolean
): { ok: true; intervals: RoleInterval[]; active: boolean; deferred: boolean; selfDefer: boolean } | { ok: false; reason: string; selfDefer: boolean; code: InvalidRoleRecord["code"] } {
  if (rawParts.length > 64) return { ok: false, reason: "Too many role boundaries", selfDefer: false, code: "invalid-role-record" };
  const deferIndex = rawParts.indexOf("defer");
  if (deferIndex >= 0) {
    if (rawParts.filter((part) => part === "defer").length > 1 || deferIndex !== rawParts.length - 1) {
      return { ok: false, reason: "defer is only allowed as the final end boundary", selfDefer: isSelf, code: isSelf ? "self-defer-invalid" : "invalid-role-record" };
    }
    if (isSelf) {
      return { ok: false, reason: "A self role record cannot defer its boundary", selfDefer: true, code: "self-defer-invalid" };
    }
  }
  const numericParts = deferIndex >= 0 ? rawParts.slice(0, -1) : rawParts;
  const numbers: number[] = [];
  for (const part of numericParts) {
    if (!/^\d+$/.test(part)) return { ok: false, reason: `Malformed role boundary: ${part || "(empty)"}`, selfDefer: isSelf && part === "defer", code: "invalid-role-record" };
    const value = Number(part);
    if (!Number.isSafeInteger(value) || value < 0 || value > 99999999999) {
      return { ok: false, reason: `Out-of-range role boundary: ${part}`, selfDefer: false, code: "invalid-role-record" };
    }
    if (numbers.length > 0 && value <= numbers[numbers.length - 1]!) {
      return { ok: false, reason: "Role boundaries must be strictly increasing", selfDefer: false, code: "invalid-role-record" };
    }
    numbers.push(value);
  }
  if (deferIndex >= 0) {
    // Numeric boundaries must end with an unmatched start before the defer sentinel.
    if (numbers.length === 0 || numbers.length % 2 === 0) {
      return { ok: false, reason: "defer must replace an end boundary", selfDefer: false, code: "invalid-role-record" };
    }
  }
  if (numbers.length === 0) {
    return { ok: true, intervals: [{ start: 0, untimedStart: true }], active: true, deferred: false, selfDefer: false };
  }
  const intervals: RoleInterval[] = [];
  for (let i = 0; i < numbers.length; i += 2) {
    const start = numbers[i]!;
    if (i + 1 < numbers.length) {
      intervals.push({ start, end: numbers[i + 1]! });
    } else {
      intervals.push({ start, ...(deferIndex >= 0 ? { deferred: true } : {}) });
    }
  }
  const openEnd = deferIndex < 0 && numbers.length % 2 === 1;
  return { ok: true, intervals, active: openEnd, deferred: deferIndex >= 0, selfDefer: false };
}

export function recordActiveAt(record: ParsedRoleRecord, timestamp: number): boolean {
  if (record.deferred) return false;
  return record.intervals.some((interval) => !interval.deferred && timestamp >= interval.start && (interval.end === undefined || timestamp < interval.end));
}

export function recordHasWindow(record: ParsedRoleRecord): boolean {
  if (record.deferred) return false;
  return record.intervals.some((interval) => !interval.deferred);
}

export function parseAnnouncement(event: NostrEvent): ParsedAnnouncement | undefined {
  if (!isValidEvent(event) || event.kind !== KINDS.REPO) return undefined;
  const d = getEventD(event);
  const author = normalizePubkey(event.pubkey);
  if (!d || !author) return undefined;
  const roleTags = event.tags.filter((tag) => tag[0] === "M" || tag[0] === "m" || tag[0] === "o");
  const legacyTags = event.tags.filter((tag) => tag[0] === "maintainers");
  const roleTagsPresent = roleTags.length > 0;
  const legacyTagsPresent = legacyTags.length > 0;
  const mode: ParsedAnnouncement["mode"] = roleTagsPresent ? "roles" : legacyTagsPresent ? "legacy" : "implicit";
  const records: ParsedRoleRecord[] = [];
  const invalidRecords: InvalidRoleRecord[] = [];
  let selfDeferPresent = false;

  const grouped = new Map<string, { letter: RoleLetter; subject: string; tags: string[][] }>();
  for (const tag of roleTags) {
    const letter = tag[0] as RoleLetter;
    const subject = normalizePubkey(tag[1]);
    if (!subject) {
      invalidRecords.push({ raw: tag, reason: "Role tag has a missing or invalid pubkey", code: "invalid-role-record" });
      continue;
    }
    const key = `${letter}:${subject}`;
    const bucket = grouped.get(key) ?? { letter, subject, tags: [] };
    bucket.tags.push(tag);
    grouped.set(key, bucket);
  }

  for (const { letter, subject, tags } of grouped.values()) {
    if (tags.length > 1) {
      for (const raw of tags) invalidRecords.push({ raw, reason: `Conflicting duplicate ${letter} records for ${shortPubkey(subject)}`, code: "role-conflict" });
      continue;
    }
    const raw = tags[0]!;
    const isSelf = subject === author;
    if (raw.slice(2).includes("defer") && isSelf) selfDeferPresent = true;
    const parsed = parseBoundaries(raw.slice(2), isSelf);
    if (!parsed.ok) {
      if (parsed.selfDefer) selfDeferPresent = true;
      invalidRecords.push({ raw, reason: parsed.reason, code: parsed.code });
      continue;
    }
    records.push({
      letter,
      subject,
      intervals: parsed.intervals,
      active: parsed.active,
      deferred: parsed.deferred,
      isSelf,
      raw
    });
  }

  const legacyMaintainers = mode === "legacy" ? getRepoLegacyMaintainers(event).filter((pk) => pk !== author) : [];
  for (const tag of legacyTags) {
    for (const value of tag.slice(1)) {
      if (value.trim() && !normalizePubkey(value)) {
        invalidRecords.push({ raw: tag, reason: "Legacy maintainers tag contains an invalid pubkey", code: "invalid-role-record" });
        break;
      }
    }
  }

  let projectionMismatch = false;
  if (roleTagsPresent && legacyTagsPresent) {
    const activeSubjects = new Set(records.filter((record) => (record.letter === "M" || record.letter === "m") && record.active).map((record) => record.subject));
    const projected = new Set(getRepoLegacyMaintainers(event));
    if (activeSubjects.size !== projected.size || [...activeSubjects].some((pk) => !projected.has(pk))) projectionMismatch = true;
  }

  return {
    event,
    author,
    identifier: d,
    mode,
    roleTagsPresent,
    legacyTagsPresent,
    records,
    invalidRecords,
    legacyMaintainers,
    selfDeferPresent,
    createdAt: event.created_at,
    projectionMismatch
  };
}

interface Component {
  seedMembers: Set<string>;
  maintainers: Set<string>;
  moderators: Set<string>;
}

function mergeSeedGroups(groups: Array<Set<string>>): Array<Set<string>> {
  const merged: Array<Set<string>> = [];
  for (const group of groups) {
    const overlaps = merged.filter((existing) => [...group].some((member) => existing.has(member)));
    if (overlaps.length === 0) {
      merged.push(new Set(group));
    } else {
      const target = overlaps[0]!;
      for (const member of group) target.add(member);
      for (const other of overlaps.slice(1)) {
        for (const member of other) target.add(member);
        merged.splice(merged.indexOf(other), 1);
      }
    }
  }
  return merged;
}

function hasActiveRecordFrom(parsed: ParsedAnnouncement | undefined, subject: string, now: number, letters: readonly RoleLetter[] = ["M", "m"]): boolean {
  if (!parsed) return false;
  return parsed.records.some((record) => letters.includes(record.letter) && record.subject === subject && recordActiveAt(record, now));
}

function hasEverRecordFrom(parsed: ParsedAnnouncement | undefined, subject: string, letters: readonly RoleLetter[] = ["M", "m"]): boolean {
  if (!parsed) return false;
  return parsed.records.some((record) => letters.includes(record.letter) && record.subject === subject && recordHasWindow(record));
}

function hasEverRecordToAny(parsed: ParsedAnnouncement | undefined, subjects: ReadonlySet<string>): boolean {
  if (!parsed) return false;
  return parsed.records.some((record) => (record.letter === "M" || record.letter === "m") && subjects.has(record.subject) && recordHasWindow(record));
}

function hasActiveRecordToAny(parsed: ParsedAnnouncement | undefined, subjects: ReadonlySet<string>, now: number): boolean {
  if (!parsed) return false;
  return parsed.records.some((record) => (record.letter === "M" || record.letter === "m") && subjects.has(record.subject) && recordActiveAt(record, now));
}

function selfMaintainerVetoed(parsed: ParsedAnnouncement, now: number): boolean {
  const selfRecords = parsed.records.filter((record) => record.isSelf && (record.letter === "M" || record.letter === "m"));
  if (selfRecords.length === 0) return false;
  return !selfRecords.some((record) => recordActiveAt(record, now));
}

function selfEverVetoed(parsed: ParsedAnnouncement): boolean {
  const selfRecords = parsed.records.filter((record) => record.isSelf && (record.letter === "M" || record.letter === "m"));
  if (selfRecords.length === 0) return false;
  return !selfRecords.some(recordHasWindow);
}

function selfHasActiveLead(parsed: ParsedAnnouncement, now: number): boolean {
  return parsed.records.some((record) => record.letter === "M" && record.isSelf && recordActiveAt(record, now));
}

function expandComponent(seed: Set<string>, parsedByAuthor: Map<string, ParsedAnnouncement>, now: number): Component {
  const maintainers = new Set(seed);
  let changed = true;
  while (changed) {
    changed = false;
    for (const [author, parsed] of parsedByAuthor) {
      if (maintainers.has(author)) continue;
      if (parsed.mode !== "roles") continue;
      if (selfEverVetoed(parsed)) continue;
      const hasSelfRole = parsed.records.some((record) => record.isSelf && (record.letter === "M" || record.letter === "m") && recordHasWindow(record));
      if (!hasSelfRole) continue;
      const inbound = [...maintainers].some((member) => hasEverRecordFrom(parsedByAuthor.get(member), author));
      if (!inbound) continue;
      const outbound = maintainers.has(author) || hasEverRecordToAny(parsed, maintainers);
      if (!outbound) continue;
      maintainers.add(author);
      changed = true;
    }
  }

  const moderators = new Set<string>();
  let moderatorChanged = true;
  while (moderatorChanged) {
    moderatorChanged = false;
    const activeMembers = new Set([...maintainers, ...moderators]);
    for (const [author, parsed] of parsedByAuthor) {
      if (maintainers.has(author) || moderators.has(author)) continue;
      if (!parsed.records.some((record) => record.letter === "o" && record.isSelf && recordHasWindow(record))) continue;
      const invited = [...activeMembers].some((member) => member !== author && hasEverRecordFrom(parsedByAuthor.get(member), author, ["o"]));
      if (!invited) continue;
      moderators.add(author);
      moderatorChanged = true;
    }
  }

  return { seedMembers: new Set(seed), maintainers, moderators };
}

function detectCycle(parsedByAuthor: Map<string, ParsedAnnouncement>, now: number): boolean {
  const edges = new Map<string, string[]>();
  for (const [author, parsed] of parsedByAuthor) {
    const targets = parsed.records
      .filter((record) => (record.letter === "M" || record.letter === "m") && record.subject !== author && recordActiveAt(record, now))
      .map((record) => record.subject);
    edges.set(author, dedupeStrings(targets));
  }
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const visit = (node: string): boolean => {
    if (visiting.has(node)) return true;
    if (visited.has(node)) return false;
    visiting.add(node);
    for (const next of edges.get(node) ?? []) {
      if (visit(next)) return true;
    }
    visiting.delete(node);
    visited.add(node);
    return false;
  };
  for (const node of edges.keys()) {
    if (visit(node)) return true;
  }
  return false;
}

export function resolveRepositoryGroup(rawAnnouncements: readonly unknown[], options: ResolveGroupOptions = {}): RepoGroup {
  const now = options.now ?? Math.floor(Date.now() / 1000);
  const warnings: DomainWarning[] = [];
  const validInput: NostrEvent[] = [];
  for (const item of rawAnnouncements) {
    if (isValidEvent(item) && item.kind === KINDS.REPO && getEventD(item)) validInput.push(item);
  }
  if (validInput.length === 0) {
    const identifier = options.identifier ?? "";
    warnings.push({ code: "no-seed", message: "No valid repository announcement was found for this identifier." });
    return buildEmptyGroup(identifier, options, warnings);
  }
  let identifier = options.identifier;
  if (!identifier) {
    const latestOverall = [...validInput].sort((a, b) => (isNewerEvent(a, b) ? -1 : 1))[0]!;
    identifier = getEventD(latestOverall)!;
  }
  const matching = validInput.filter((event) => getEventD(event) === identifier);
  if (matching.length === 0) {
    warnings.push({ code: "no-seed", message: "No repository announcement matches the requested identifier." });
    return buildEmptyGroup(identifier, options, warnings);
  }
  const announcements = selectLatestPerAuthor(matching);
  const parsedList = announcements.map((event) => parseAnnouncement(event)).filter((parsed): parsed is ParsedAnnouncement => Boolean(parsed));
  const parsedByAuthor = new Map(parsedList.map((parsed) => [parsed.author, parsed]));

  const seedGroups: Array<Set<string>> = [];
  for (const parsed of parsedList) {
    if (parsed.mode === "legacy") {
      seedGroups.push(new Set([parsed.author, ...parsed.legacyMaintainers]));
    } else if (parsed.mode === "implicit") {
      seedGroups.push(new Set([parsed.author]));
    } else if (selfHasActiveLead(parsed, now)) {
      seedGroups.push(new Set([parsed.author]));
    }
  }
  const mergedSeeds = mergeSeedGroups(seedGroups);
  let components = mergedSeeds.map((seed) => expandComponent(seed, parsedByAuthor, now));

  if (components.length === 0) {
    warnings.push({ code: "no-seed", message: "No terminal lead or legacy maintainer seed found; repository membership is unconfirmed." });
    if (detectCycle(parsedByAuthor, now)) warnings.push({ code: "cycle-no-seed", message: "Reciprocal role records form a cycle without a terminal lead or legacy seed." });
    components = [{ seedMembers: new Set(), maintainers: new Set(), moderators: new Set() }];
  }

  const selected = options.selectedPubkey?.toLowerCase();
  let chosen: Component | undefined;
  if (selected) {
    chosen = components.find((component) => component.maintainers.has(selected) || component.moderators.has(selected));
    if (!chosen) {
      chosen = components.find((component) => {
        const parsed = parsedByAuthor.get(selected);
        if (parsed && [...component.maintainers, ...component.moderators].some((member) => hasActiveRecordFrom(parsed, member, now))) return true;
        return [...component.maintainers, ...component.moderators].some((member) => hasActiveRecordFrom(parsedByAuthor.get(member), selected, now));
      });
    }
  }
  if (!chosen) {
    const scored = [...components].sort((a, b) => {
      if (b.maintainers.size !== a.maintainers.size) return b.maintainers.size - a.maintainers.size;
      const latestA = [...a.maintainers, ...a.moderators].map((pk) => parsedByAuthor.get(pk)?.event).filter((event): event is NostrEvent => Boolean(event)).sort((x, y) => (isNewerEvent(x, y) ? -1 : 1))[0];
      const latestB = [...b.maintainers, ...b.moderators].map((pk) => parsedByAuthor.get(pk)?.event).filter((event): event is NostrEvent => Boolean(event)).sort((x, y) => (isNewerEvent(x, y) ? -1 : 1))[0];
      if (latestA && latestB) {
        if (latestA.created_at !== latestB.created_at) return latestB.created_at - latestA.created_at;
        return latestA.id.localeCompare(latestB.id);
      }
      return 0;
    });
    chosen = scored[0] ?? { seedMembers: new Set(), maintainers: new Set(), moderators: new Set() };
  }

  const confirmedMaintainers = [...chosen.maintainers].sort();
  const confirmedModerators = [...chosen.moderators].sort();
  const confirmedMembers = dedupeStrings([...confirmedMaintainers, ...confirmedModerators]).sort();
  const confirmedMemberSet = new Set(confirmedMembers);
  const confirmedAnnouncements = announcements.filter((event) => confirmedMemberSet.has(event.pubkey.toLowerCase()));
  const unconfirmedAnnouncements = announcements.filter((event) => !confirmedMemberSet.has(event.pubkey.toLowerCase()));

  // Warnings from parsing and unresolved role graph edges.
  for (const parsed of parsedList) {
    for (const invalid of parsed.invalidRecords) {
      warnings.push({
        code: invalid.code,
        message: `${invalid.reason} (announcement ${parsed.event.id.slice(0, 8)})`,
        eventId: parsed.event.id,
        pubkey: parsed.author
      });
    }
    if (parsed.selfDeferPresent) {
      warnings.push({
        code: "self-defer-invalid",
        message: `Announcement ${parsed.event.id.slice(0, 8)} uses defer on a self role boundary; the record grants no authority.`,
        eventId: parsed.event.id,
        pubkey: parsed.author
      });
    }
    if (parsed.projectionMismatch) {
      warnings.push({
        code: "legacy-projection-mismatch",
        message: `Legacy maintainers tag disagrees with active role records in announcement ${parsed.event.id.slice(0, 8)}; role records win.`,
        eventId: parsed.event.id,
        pubkey: parsed.author
      });
    }
  }
  for (const event of unconfirmedAnnouncements) {
    const parsed = parsedByAuthor.get(event.pubkey.toLowerCase());
    let reason = "not confirmed by reciprocal roles";
    if (parsed?.mode === "roles" && selfMaintainerVetoed(parsed, now)) reason = "self role has ended";
    else if (parsed?.mode === "roles" && !hasActiveRecordToAny(parsed, chosen.maintainers, now) && !parsed.records.some((record) => record.isSelf && (record.letter === "M" || record.letter === "m") && recordActiveAt(record, now))) reason = "no active acknowledgement of a confirmed member";
    else if (parsed?.mode === "roles") reason = "no reciprocal active role listing from a confirmed member";
    warnings.push({
      code: "unconfirmed-announcement",
      message: `Announcement from ${shortPubkey(event.pubkey)} is not confirmed (${reason}).`,
      eventId: event.id,
      pubkey: event.pubkey
    });
  }
  // Moderator invite without confirmation.
  for (const [author, parsed] of parsedByAuthor) {
    if (chosen.maintainers.has(author) || chosen.moderators.has(author)) continue;
    const invited = [...confirmedMemberSet].some((member) => member !== author && hasActiveRecordFrom(parsedByAuthor.get(member), author, now, ["o"]));
    if (invited) {
      warnings.push({
        code: "moderator-pending",
        message: `Moderator invite for ${shortPubkey(author)} is pending self-acknowledgement.`,
        pubkey: author
      });
    }
  }

  // Legacy membership start times for members without their own announcement or in legacy mode.
  const legacySince = new Map<string, number>();
  for (const parsed of parsedList) {
    if (parsed.mode === "legacy") {
      const members = [parsed.author, ...parsed.legacyMaintainers];
      for (const member of members) {
        const existing = legacySince.get(member);
        if (existing === undefined || parsed.createdAt < existing) legacySince.set(member, parsed.createdAt);
      }
    } else if (parsed.mode === "implicit") {
      const existing = legacySince.get(parsed.author);
      if (existing === undefined || parsed.createdAt < existing) legacySince.set(parsed.author, parsed.createdAt);
    }
  }

  const maintainerAtTime = (pubkeyRaw: string, timestamp: number): boolean => {
    const pubkey = pubkeyRaw.toLowerCase();
    if (!chosen!.maintainers.has(pubkey)) return false;
    const own = parsedByAuthor.get(pubkey);
    if (!own) {
      const since = legacySince.get(pubkey);
      return since !== undefined && timestamp >= since;
    }
    if (own.mode === "roles") {
      const selfRecords = own.records.filter((record) => record.isSelf && (record.letter === "M" || record.letter === "m"));
      const hasActiveSelf = selfRecords.some((record) => recordActiveAt(record, timestamp));
      if (selfRecords.length > 0 && !hasActiveSelf) return false;
      const ackRecords = own.records.filter((record) => (record.letter === "M" || record.letter === "m") && confirmedMemberSet.has(record.subject));
      if (ackRecords.some((record) => recordActiveAt(record, timestamp))) return true;
      const since = legacySince.get(pubkey);
      return selfRecords.length === 0 && since !== undefined && timestamp >= since;
    }
    const since = legacySince.get(pubkey) ?? own.createdAt;
    return timestamp >= since;
  };

  const moderatorAtTime = (pubkeyRaw: string, timestamp: number): boolean => {
    const pubkey = pubkeyRaw.toLowerCase();
    if (!chosen!.moderators.has(pubkey)) return false;
    const own = parsedByAuthor.get(pubkey);
    if (!own) return false;
    const selfO = own.records.some((record) => record.letter === "o" && record.isSelf && recordActiveAt(record, timestamp));
    if (!selfO) return false;
    return confirmedMembers.some((member) => member !== pubkey && hasOAt(parsedByAuthor.get(member), pubkey, timestamp));
  };

  const membersAtTime = (pubkey: string, timestamp: number): boolean => {
    const lower = pubkey.toLowerCase();
    if (chosen!.maintainers.has(lower)) return maintainerAtTime(lower, timestamp);
    if (chosen!.moderators.has(lower)) return moderatorAtTime(lower, timestamp);
    return false;
  };

  const buildMaintainerEntry = (pubkey: string): MaintainerEntry => {
    const own = parsedByAuthor.get(pubkey);
    const roles = new Set<MaintainerRole>();
    let source: MaintainerEntry["source"] = "role";
    let windows: RoleWindow[] = [];
    if (!own) {
      roles.add("legacy");
      source = "legacy";
      windows = [{ start: legacySince.get(pubkey) ?? 0, untimedStart: true }];
    } else if (own.mode === "implicit") {
      roles.add("sole");
      source = "implicit";
      windows = [{ start: own.createdAt }];
    } else if (own.mode === "legacy") {
      roles.add("legacy");
      source = "legacy";
      windows = [{ start: own.createdAt }];
    } else {
      source = "role";
      const selfRecords = own.records.filter((record) => record.isSelf && (record.letter === "M" || record.letter === "m"));
      if (selfRecords.some((record) => record.letter === "M" && recordActiveAt(record, now))) roles.add("lead");
      if (roles.size === 0) roles.add("co-maintainer");
      const sourceRecords = selfRecords.length > 0
        ? selfRecords
        : own.records.filter((record) => (record.letter === "M" || record.letter === "m") && confirmedMemberSet.has(record.subject));
      windows = sourceRecords.flatMap((record) => record.intervals.map((interval) => ({ ...interval })));
    }
    if (roles.size === 0) roles.add("co-maintainer");
    const roleList = [...roles];
    const primaryRole: MaintainerRole = roleList.includes("lead")
      ? "lead"
      : roleList.includes("sole")
        ? "sole"
        : roleList.includes("legacy")
          ? "legacy"
          : "co-maintainer";
    return {
      pubkey,
      roles: roleList,
      primaryRole,
      confirmed: true,
      source,
      windows,
      ...(own ? { announcementId: own.event.id } : {}),
      activeNow: maintainerAtTime(pubkey, now)
    };
  };

  const maintainers = confirmedMaintainers.map(buildMaintainerEntry);
  const moderators: MaintainerEntry[] = confirmedModerators.map((pubkey) => {
    const own = parsedByAuthor.get(pubkey);
    const windows = own
      ? own.records.filter((record) => record.letter === "o" && record.isSelf).flatMap((record) => record.intervals.map((interval) => ({ ...interval })))
      : [];
    return {
      pubkey,
      roles: ["moderator"],
      primaryRole: "moderator",
      confirmed: true,
      source: "role",
      windows,
      ...(own ? { announcementId: own.event.id } : {}),
      activeNow: moderatorAtTime(pubkey, now)
    };
  });

  const latestAnnouncement = [...confirmedAnnouncements].sort((a, b) => (isNewerEvent(a, b) ? -1 : 1))[0];
  const fields = emptyFields(identifier);
  if (latestAnnouncement) {
    const latestFields = extractRepoAnnouncement(latestAnnouncement);
    if (latestFields) {
      fields.name = latestFields.name;
      fields.description = latestFields.description;
      fields.web = [...latestFields.web];
      fields.upstreams = [...latestFields.upstreams];
      fields.hashtags = [...latestFields.hashtags];
    }
  }
  const clone: string[] = [];
  const relays: string[] = [];
  const blossoms: string[] = [];
  for (const event of confirmedAnnouncements) {
    for (const url of getRepoCloneUrls(event)) if (!clone.includes(url)) clone.push(url);
    for (const url of getRepoRelays(event)) if (!relays.includes(url)) relays.push(url);
    for (const url of getRepoBlossoms(event)) if (!blossoms.includes(url)) blossoms.push(url);
  }
  fields.clone = clone;
  fields.relays = relays;
  fields.blossoms = blossoms;
  fields.private = confirmedAnnouncements.some((event) => getRepoIsPrivate(event));
  fields.buzzChannel = confirmedAnnouncements.some((event) => event.tags.some((tag) => tag[0] === "buzz-channel"));

  // Confirm canonical fields used by the web/upstream/hashtag view come from the latest confirmed announcement only.
  void getRepoWebUrls;
  void getRepoUpstreams;
  void getRepoHashtags;

  const confirmedCoordinates = confirmedMembers.map((pubkey) => formatRepoCoordinate(pubkey, identifier));
  const legacyFallback = maintainers.some((entry) => entry.source !== "role");

  return {
    identifier,
    announcements,
    confirmedAnnouncements,
    unconfirmedAnnouncements,
    confirmedMaintainers,
    confirmedModerators,
    confirmedMembers,
    maintainers,
    moderators,
    ...(latestAnnouncement ? { latestAnnouncement } : {}),
    fields,
    warnings,
    confirmedCoordinates,
    legacyFallback,
    ...(selected ? { selectedPubkey: selected } : {}),
    membersAtTime,
    maintainerAtTime
  };
}

function hasOAt(parsed: ParsedAnnouncement | undefined, subject: string, timestamp: number): boolean {
  if (!parsed) return false;
  return parsed.records.some((record) => record.letter === "o" && record.subject === subject && !record.isSelf && recordActiveAt(record, timestamp));
}

function buildEmptyGroup(identifier: string, options: ResolveGroupOptions, warnings: DomainWarning[]): RepoGroup {
  const membersAtTime = () => false;
  return {
    identifier,
    announcements: [],
    confirmedAnnouncements: [],
    unconfirmedAnnouncements: [],
    confirmedMaintainers: [],
    confirmedModerators: [],
    confirmedMembers: [],
    maintainers: [],
    moderators: [],
    fields: emptyFields(identifier),
    warnings,
    confirmedCoordinates: [],
    legacyFallback: false,
    ...(options.selectedPubkey ? { selectedPubkey: options.selectedPubkey.toLowerCase() } : {}),
    membersAtTime,
    maintainerAtTime: membersAtTime
  };
}
