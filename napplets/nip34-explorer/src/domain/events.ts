import { KINDS, PATCH_CHAIN_TAGS } from "./kinds";
import type { NostrEvent } from "./types";
import {
  dedupeStrings,
  isHexEventId,
  isHexPubkey,
  isOpaqueBlob,
  isValidIdentifier,
  normalizeCloneUrl,
  normalizeCommitId,
  normalizeHttpUrl,
  normalizePubkey,
  normalizeRelayUrls,
  parseRepoCoordinate,
  validateCloneUrl,
  type RepoCoordinate
} from "./format";

export function isValidEvent(value: unknown): value is NostrEvent {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const event = value as Record<string, unknown>;
  if (!isHexEventId(event.id) || !isHexPubkey(event.pubkey)) return false;
  if (typeof event.created_at !== "number" || !Number.isFinite(event.created_at) || !Number.isInteger(event.created_at) || event.created_at < 0) return false;
  if (typeof event.kind !== "number" || !Number.isInteger(event.kind)) return false;
  if (typeof event.content !== "string") return false;
  if (!Array.isArray(event.tags)) return false;
  for (const tag of event.tags) {
    if (!Array.isArray(tag) || tag.some((part) => typeof part !== "string")) return false;
  }
  return true;
}

export function normalizeEvents(raw: readonly unknown[]): { events: NostrEvent[]; rejected: number } {
  const events: NostrEvent[] = [];
  let rejected = 0;
  for (const item of raw) {
    if (isValidEvent(item)) events.push(item);
    else rejected += 1;
  }
  return { events, rejected };
}

export function dedupeEventsById(events: readonly NostrEvent[]): NostrEvent[] {
  const byId = new Map<string, NostrEvent>();
  for (const event of events) {
    if (!byId.has(event.id)) byId.set(event.id, event);
  }
  return [...byId.values()];
}

/** NIP-01 latest replaceable selection: greatest created_at, then lexicographically lower event id. */
export function isNewerEvent(candidate: { created_at: number; id: string }, current: { created_at: number; id: string }): boolean {
  if (candidate.created_at !== current.created_at) return candidate.created_at > current.created_at;
  return candidate.id < current.id;
}

export function selectLatestPerAuthor(events: readonly NostrEvent[]): NostrEvent[] {
  const latest = new Map<string, NostrEvent>();
  for (const event of events) {
    const current = latest.get(event.pubkey);
    if (!current || isNewerEvent(event, current)) latest.set(event.pubkey, event);
  }
  return [...latest.values()];
}

export function selectLatestAddressable(events: readonly NostrEvent[]): NostrEvent[] {
  const latest = new Map<string, NostrEvent>();
  for (const event of events) {
    const d = getEventD(event) ?? "";
    const key = `${event.kind}:${event.pubkey}:${d}`;
    const current = latest.get(key);
    if (!current || isNewerEvent(event, current)) latest.set(key, event);
  }
  return [...latest.values()];
}

export function tagValues(event: NostrEvent, name: string): string[] {
  const values: string[] = [];
  for (const tag of event.tags) {
    if (tag[0] !== name) continue;
    for (let i = 1; i < tag.length; i += 1) {
      const value = tag[i]?.trim();
      if (value) values.push(value);
    }
  }
  return values;
}

export function firstTagValue(event: NostrEvent, name: string): string | undefined {
  return tagValues(event, name)[0];
}

export function getEventD(event: NostrEvent): string | undefined {
  const value = event.tags.find((tag) => tag[0] === "d")?.[1];
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return isValidIdentifier(trimmed) ? trimmed : undefined;
}

export function getRepoName(event: NostrEvent): string {
  return firstTagValue(event, "name") ?? getEventD(event) ?? "Untitled repository";
}

export function getRepoDescription(event: NostrEvent): string {
  const description = firstTagValue(event, "description");
  if (description && !isOpaqueBlob(description)) return description;
  const content = event.content.trim();
  if (content && !isOpaqueBlob(content)) return content;
  return "";
}

export function getRepoCloneUrls(event: NostrEvent): string[] {
  const urls: string[] = [];
  for (const value of tagValues(event, "clone")) {
    const valid = normalizeCloneUrl(value);
    if (valid && !urls.includes(valid)) urls.push(valid);
  }
  return urls;
}

export function getRepoWebUrls(event: NostrEvent): string[] {
  const urls: string[] = [];
  for (const value of tagValues(event, "web")) {
    const valid = normalizeHttpUrl(value);
    if (valid && !urls.includes(valid)) urls.push(valid);
  }
  return urls;
}

export function getRepoRelays(event: NostrEvent): string[] {
  return normalizeRelayUrls(tagValues(event, "relays"), 10);
}

export function getRawRepoRelays(event: NostrEvent): string[] {
  return tagValues(event, "relays");
}

export function getRepoBlossoms(event: NostrEvent): string[] {
  const urls: string[] = [];
  for (const value of tagValues(event, "blossoms")) {
    const valid = normalizeHttpUrl(value);
    if (valid && !urls.includes(valid)) urls.push(valid);
  }
  return urls;
}

export interface UpstreamTarget {
  raw: string;
  coordinate?: RepoCoordinate;
  gitUrl?: string;
}

export function parseUpstreamTarget(value: string): UpstreamTarget | undefined {
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  const [coordinatePart, urlPart, ...rest] = trimmed.split("|");
  if (rest.length > 0) return undefined;
  const coordinate = coordinatePart ? parseRepoCoordinate(coordinatePart.trim()) : null;
  if (!coordinate) return undefined;
  const gitUrl = urlPart ? validateCloneUrl(urlPart.trim()) : undefined;
  if (urlPart && !gitUrl) return undefined;
  return { raw: trimmed, coordinate, ...(gitUrl ? { gitUrl } : {}) };
}

export function getRepoUpstreams(event: NostrEvent): UpstreamTarget[] {
  const targets: UpstreamTarget[] = [];
  const seen = new Set<string>();
  for (const value of tagValues(event, "u")) {
    const parsed = parseUpstreamTarget(value);
    if (parsed && !seen.has(parsed.raw)) {
      seen.add(parsed.raw);
      targets.push(parsed);
    }
  }
  return targets;
}

export function getRepoHashtags(event: NostrEvent): string[] {
  return dedupeStrings(tagValues(event, "t"));
}

export function getRepoLegacyMaintainers(event: NostrEvent): string[] {
  const pubkeys: string[] = [];
  for (const value of tagValues(event, "maintainers")) {
    const pubkey = normalizePubkey(value);
    if (pubkey && !pubkeys.includes(pubkey)) pubkeys.push(pubkey);
  }
  return pubkeys;
}

export function getRepoIsPrivate(event: NostrEvent): boolean {
  const explicit = event.tags.some((tag) => tag[0] === "private" && tag.slice(1).some((value) => value.trim().toLowerCase() === "true"));
  const buzzChannel = event.tags.some((tag) => tag[0] === "buzz-channel");
  return explicit || buzzChannel;
}

export function getRepoHasBuzzChannel(event: NostrEvent): boolean {
  return event.tags.some((tag) => tag[0] === "buzz-channel");
}

/** Extract repository coordinates from a tags, excluding legacy mention markers. */
export function getRootRepositoryCoordinates(event: NostrEvent): string[] {
  const coordinates: string[] = [];
  for (const tag of event.tags) {
    if (tag[0] !== "a") continue;
    const value = tag[1];
    if (typeof value !== "string") continue;
    const markerElements = tag.slice(2).map((part) => part.trim().toLowerCase());
    if (markerElements.includes("mention")) continue;
    const coordinate = parseRepoCoordinate(value);
    if (coordinate && !coordinates.includes(coordinate.raw)) coordinates.push(coordinate.raw);
  }
  return coordinates;
}

export function getStatusRootId(event: NostrEvent): string | undefined {
  const eTags = event.tags.filter((tag) => tag[0] === "e" && typeof tag[1] === "string");
  const root = eTags.find((tag) => tag.slice(2).some((part) => part.trim().toLowerCase() === "root"));
  if (root) return root[1];
  return eTags[0]?.[1];
}

export function getSubject(event: NostrEvent): string | undefined {
  const subject = firstTagValue(event, "subject");
  return subject && subject.trim() ? subject.trim() : undefined;
}

export function getLabels(event: NostrEvent): string[] {
  return dedupeStrings(tagValues(event, "t"));
}

export function getPatchLabels(event: NostrEvent): string[] {
  return dedupeStrings(tagValues(event, "t").filter((label) => !PATCH_CHAIN_TAGS.has(label.toLowerCase())));
}

export function getRepoRecipientPubkeys(event: NostrEvent): string[] {
  const pubkeys: string[] = [];
  for (const value of tagValues(event, "p")) {
    const pubkey = normalizePubkey(value);
    if (pubkey && !pubkeys.includes(pubkey)) pubkeys.push(pubkey);
  }
  return pubkeys;
}

export function extractEmailSubject(content: string): string | undefined {
  const match = /(?:^|\n)Subject:[ \t]*([^\n]+)/i.exec(content);
  if (!match) return undefined;
  const value = match[1]!.trim();
  return value || undefined;
}

export function subjectIsCoverLetter(subject: string | undefined): boolean {
  if (!subject) return false;
  return /\[PATCH[^\]]*\b0\/\d+\b[^\]]*\]/i.test(subject) || /\[PATCH[^\]]*\b0\/\d+\b/i.test(subject);
}

export function stripPatchPrefix(subject: string): string {
  return subject.replace(/^\s*\[PATCH[^\]]*\]\s*/i, "").trim() || subject;
}

function findPatchDiffStart(content: string): number | undefined {
  const gitMatch = /^diff --git /m.exec(content);
  if (gitMatch && gitMatch.index !== undefined) return gitMatch.index;
  const plainMatch = /^--- [^\n]*\n\+\+\+ [^\n]*\n/m.exec(content);
  if (plainMatch && plainMatch.index !== undefined) return plainMatch.index;
  return undefined;
}

export function getPatchDiffText(content: string): string | undefined {
  const start = findPatchDiffStart(content);
  if (start === undefined) return undefined;
  return content.slice(start);
}

export function getPatchBodyText(content: string): string {
  const start = findPatchDiffStart(content);
  if (start === undefined) return content.trim();
  return content.slice(0, start).trim();
}

export interface PatchChainState {
  labels: string[];
  chainLabels: string[];
  isCoverLetter: boolean;
  isRoot: boolean;
  isRootRevision: boolean;
}

export function getPatchChainState(event: NostrEvent, subject?: string): PatchChainState {
  const allLabels = getLabels(event);
  const lower = allLabels.map((label) => label.toLowerCase());
  const chainLabels = allLabels.filter((label) => PATCH_CHAIN_TAGS.has(label.toLowerCase()));
  const labels = allLabels.filter((label) => !PATCH_CHAIN_TAGS.has(label.toLowerCase()));
  const isCoverLetter = lower.includes("cover-letter") || subjectIsCoverLetter(subject);
  const isRoot = lower.includes("root");
  const isRootRevision = lower.includes("root-revision") || lower.includes("revision-root");
  return { labels, chainLabels, isCoverLetter, isRoot, isRootRevision };
}

export interface StateRef {
  name: string;
  type: "branch" | "tag";
  commit: string;
  parents: string[];
  peeled?: string;
}

export interface StateRefsResult {
  refs: StateRef[];
  warnings: string[];
}

export function getStateRefs(event: NostrEvent): StateRefsResult {
  const warnings: string[] = [];
  const refs = new Map<string, StateRef>();
  const peeledTags: Array<{ name: string; peeled: string }> = [];
  for (const tag of event.tags) {
    const name = tag[0];
    if (typeof name !== "string") continue;
    if (!name.startsWith("refs/heads/") && !name.startsWith("refs/tags/")) {
      if (name.startsWith("refs/")) warnings.push(`Ignored non-heads/tags ref: ${name}`);
      continue;
    }
    const type: "branch" | "tag" | undefined = name.startsWith("refs/heads/") ? "branch" : name.startsWith("refs/tags/") ? "tag" : undefined;
    if (!type) continue;
    if (name.endsWith("^{}")) {
      const baseName = name.slice(0, -3);
      const peeled = normalizeCommitId(tag[1]);
      if (!peeled) {
        warnings.push(`Ignored peeled ref with invalid commit: ${name}`);
        continue;
      }
      peeledTags.push({ name: baseName, peeled });
      continue;
    }
    if (refs.has(name)) {
      warnings.push(`Ignored duplicate ref: ${name}`);
      continue;
    }
    const commit = normalizeCommitId(tag[1]);
    if (!commit) {
      warnings.push(`Ignored ref with invalid commit: ${name}`);
      continue;
    }
    const parents: string[] = [];
    for (const parentValue of tag.slice(2)) {
      const parent = normalizeCommitId(parentValue);
      if (parent) {
        if (!parents.includes(parent)) parents.push(parent);
      } else if (parentValue.trim()) {
        warnings.push(`Ignored invalid parent commit on ${name}`);
      }
    }
    const ref: StateRef = { name, type, commit, parents };
    if (type === "tag" && name.endsWith("^{}")) ref.peeled = commit;
    refs.set(name, ref);
  }
  for (const { name, peeled } of peeledTags) {
    const base = refs.get(name);
    if (base) base.peeled = peeled;
    else warnings.push(`Ignored orphan peeled ref: ${name}^{}`);
  }
  return { refs: [...refs.values()], warnings: dedupeStrings(warnings) };
}

export interface StateHead {
  raw: string;
  branch?: string;
  commit?: string;
}

export function getStateHead(event: NostrEvent): StateHead | undefined {
  for (const tag of event.tags) {
    if (tag[0] !== "HEAD") continue;
    const raw = tag[1]?.trim();
    if (!raw) continue;
    const match = /^ref:\s*refs\/heads\/(.+)$/.exec(raw);
    if (match && isValidIdentifier(match[1]!.trim())) return { raw, branch: match[1]!.trim() };
    if (raw.startsWith("refs/heads/")) {
      const branch = raw.slice("refs/heads/".length);
      if (branch) return { raw, branch };
    }
    const commit = normalizeCommitId(raw);
    if (commit) return { raw, commit };
  }
  return undefined;
}

export interface RepoAnnouncementFields {
  d: string;
  name: string;
  description: string;
  web: string[];
  clone: string[];
  relays: string[];
  blossoms: string[];
  upstreams: UpstreamTarget[];
  hashtags: string[];
  isPrivate: boolean;
  hasBuzzChannel: boolean;
}

export function extractRepoAnnouncement(event: NostrEvent): RepoAnnouncementFields | undefined {
  const d = getEventD(event);
  if (!d) return undefined;
  return {
    d,
    name: getRepoName(event),
    description: getRepoDescription(event),
    web: getRepoWebUrls(event),
    clone: getRepoCloneUrls(event),
    relays: getRepoRelays(event),
    blossoms: getRepoBlossoms(event),
    upstreams: getRepoUpstreams(event),
    hashtags: getRepoHashtags(event),
    isPrivate: getRepoIsPrivate(event),
    hasBuzzChannel: getRepoHasBuzzChannel(event)
  };
}

export type { RepoCoordinate };
