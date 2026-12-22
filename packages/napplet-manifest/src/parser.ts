import { verifyEvent } from "nostr-tools/pure";
import { decode as decodeNip19 } from "nostr-tools/nip19";
import { LegacyManifestError, ManifestSignatureError, ManifestStructureError } from "./errors.js";
import { isSha256Hex } from "./hashing.js";
import { normalizeServerOrigin } from "./servers.js";
import {
  MANIFEST_KINDS,
  NAPPLET_KIND_NAMED,
  NAPPLET_KIND_ROOT,
  NAPPLET_KIND_SNAPSHOT,
  type EventVerifier,
  type IntentContract,
  type ManifestIcon,
  type ManifestIntent,
  type ManifestKind,
  type ManifestMetadata,
  type ManifestPreview,
  type ManifestScreenshot,
  type ManifestSourceArchive,
  type ManifestTemplate,
  type NappletManifest,
  type SignedManifestEvent,
  type VerifiedManifest,
} from "./types.js";

const MIME_TYPE = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/i;
const IMAGE_FORMATS = new Set<string>(["image/png", "image/jpeg", "image/webp"]);
const CONVENTION_PATTERN = /^napplet:([^/?#\s]+)\/([^/?#\s]+)$/;
const ARCHETYPE_SLUG_PATTERN = /^[^\s/?#]+$/;
const PARAM_NAME_PATTERN = /^[^\t\n\v\f\r ]+$/;
const COMMIT_PATTERN = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const LEGACY_TAG_NAMES = new Set<string>(["path", "requires", "archetype"]);
const LEGACY_CONTENT_KEYS = ["aggregateHash", "artifacts", "entrypoint"];

function isManifestKind(kind: number): kind is ManifestKind {
  return MANIFEST_KINDS.includes(kind as ManifestKind);
}

function isStringArray(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function isBareDomain(value: string): boolean {
  return value.length > 0 && !/[.:\s]/.test(value) && !value.startsWith("NAP-");
}

function detectLegacy(tags: readonly (readonly string[])[], content: string): void {
  for (const tag of tags) {
    const name = tag[0];
    if (typeof name === "string" && LEGACY_TAG_NAMES.has(name)) {
      throw new LegacyManifestError("Legacy manifest tag \"" + name + "\" is not valid under NIP-5D; publish a single-artifact NIP-5D manifest with z/i tags and one x artifact hash");
    }
  }
  for (const tag of tags) {
    if (tag[0] === "x" && tag.length >= 3 && tag[2] === "aggregate") {
      throw new LegacyManifestError("Legacy aggregate x tag is not valid under NIP-5D; publish exactly one [\"x\", \"<sha256>\"] tag");
    }
  }
  if (content.trim().length > 0) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(content);
    } catch {
      parsed = undefined;
    }
    if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
      const record = parsed as Record<string, unknown>;
      if (LEGACY_CONTENT_KEYS.some((key) => Object.prototype.hasOwnProperty.call(record, key))) {
        throw new LegacyManifestError("Legacy JSON aggregate manifest content is not valid under NIP-5D; event content must be a plain-text description");
      }
    }
  }
}

const PERCENT_ENCODED_SEGMENT = /^(?:[A-Za-z0-9\-._~]|%[0-9A-Fa-f]{2})+$/;
const NIP05_ADDRESS = /^(?:[A-Za-z0-9._-]+@)?(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,}$/;

function decodeBech32Entity(value: string, type: "npub" | "naddr"): unknown {
  try {
    const decoded = decodeNip19(value);
    return decoded.type === type ? decoded.data : undefined;
  } catch {
    return undefined;
  }
}

function decodeCloneSegment(segment: string): string | undefined {
  if (!PERCENT_ENCODED_SEGMENT.test(segment)) return undefined;
  try {
    const decoded = decodeURIComponent(segment);
    return decoded.length > 0 ? decoded : undefined;
  } catch {
    return undefined;
  }
}

function isNostrAuthorSegment(segment: string): boolean {
  if (segment.startsWith("npub1")) {
    const pubkey = decodeBech32Entity(segment, "npub");
    return typeof pubkey === "string" && /^[a-f0-9]{64}$/.test(pubkey);
  }
  const decoded = decodeCloneSegment(segment) ?? segment;
  return NIP05_ADDRESS.test(decoded);
}

function isRelayHintSegment(segment: string): boolean {
  const decoded = decodeCloneSegment(segment);
  if (decoded === undefined || decoded.includes("?") || decoded.includes("#")) return false;
  try {
    const url = new URL(decoded.includes("://") ? decoded : "wss://" + decoded);
    return (url.protocol === "wss:" || url.protocol === "ws:") && url.hostname.length > 0;
  } catch {
    return false;
  }
}

/** NIP-34 Nostr clone URL format: naddr form or npub/nip05 with optional relay hint. */
function isNostrCloneSource(value: string): boolean {
  if (!value.startsWith("nostr://")) return false;
  const rest = value.slice("nostr://".length);
  if (rest.length === 0 || rest.includes("?") || rest.includes("#")) return false;
  const segments = rest.split("/");
  if (segments.some((segment) => segment.length === 0)) return false;
  if (segments.length === 1) {
    const naddr = decodeBech32Entity(segments[0] as string, "naddr") as { kind?: unknown; identifier?: unknown } | undefined;
    return naddr !== undefined
      && naddr.kind === 30617
      && typeof naddr.identifier === "string"
      && naddr.identifier.length > 0;
  }
  if (segments.length === 2) {
    return isNostrAuthorSegment(segments[0] as string)
      && decodeCloneSegment(segments[1] as string) !== undefined;
  }
  if (segments.length === 3) {
    return isNostrAuthorSegment(segments[0] as string)
      && isRelayHintSegment(segments[1] as string)
      && decodeCloneSegment(segments[2] as string) !== undefined;
  }
  return false;
}

function isSourceLocation(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0) return false;
  if (/^[a-z]:[\\/]/i.test(value)) return false;
  if (value.startsWith("nostr://")) return isNostrCloneSource(value);
  try {
    const url = new URL(value);
    const protocol = url.protocol;
    if (protocol === "http:" || protocol === "https:" || protocol === "ssh:" || protocol === "git:") {
      return url.hostname.length > 0;
    }
    if (protocol === "nostr:") return false;
    if (protocol === "file:") return false;
    if (value.includes("://")) return false;
  } catch {
    // Not an absolute URL; try Git scp-like syntax below.
  }
  return !value.includes("://") && /^(?:[^@\s/:]+@)?[^:\s/]+:[^\s]+$/.test(value);
}

function isArchiveUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0 || value.includes("#")) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname.length > 0 && url.username.length === 0 && url.password.length === 0;
  } catch {
    return false;
  }
}

function isNappletAddress(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0) return false;
  const firstColon = value.indexOf(":");
  if (firstColon < 0) return false;
  const kindPart = value.slice(0, firstColon);
  const rest = value.slice(firstColon + 1);
  const secondColon = rest.indexOf(":");
  if (kindPart === NAPPLET_KIND_ROOT.toString()) {
    const pubkey = secondColon < 0 ? rest : rest.slice(0, secondColon);
    const d = secondColon < 0 ? "" : rest.slice(secondColon + 1);
    return /^[a-f0-9]{64}$/.test(pubkey) && d.length === 0;
  }
  if (kindPart === NAPPLET_KIND_NAMED.toString()) {
    if (secondColon < 0) return false;
    const pubkey = rest.slice(0, secondColon);
    const d = rest.slice(secondColon + 1);
    return /^[a-f0-9]{64}$/.test(pubkey) && d.length > 0;
  }
  return false;
}

function parseMediaTag(tag: readonly string[], warnings: string[]): ManifestScreenshot | ManifestPreview | undefined {
  const name = tag[0] === "preview" ? "preview" : "screenshot";
  const fields = new Map<string, string[]>();
  for (let index = 1; index < tag.length; index += 1) {
    const field = tag[index];
    if (field === undefined) continue;
    const space = field.indexOf(" ");
    const key = space < 0 ? field : field.slice(0, space);
    const value = space < 0 ? "" : field.slice(space + 1);
    const existing = fields.get(key);
    if (existing === undefined) fields.set(key, [value]);
    else existing.push(value);
  }
  const xValues = fields.get("x");
  const xValue = xValues !== undefined && xValues.length === 1 ? xValues[0] : undefined;
  if (xValue === undefined || !isSha256Hex(xValue)) {
    warnings.push("Ignored " + name + " tag without exactly one valid lowercase sha256 x field");
    return undefined;
  }
  const optional = (key: string, accept: (value: string) => boolean): string | undefined => {
    const values = fields.get(key);
    if (values === undefined) return undefined;
    if (values.length !== 1) {
      warnings.push("Ignored repeated " + key + " field on " + name + " " + xValue);
      return undefined;
    }
    const value = values[0] ?? "";
    if (!accept(value)) {
      warnings.push("Ignored malformed " + key + " field on " + name + " " + xValue);
      return undefined;
    }
    return value;
  };
  const mimeType = optional("m", (value) => MIME_TYPE.test(value));
  if (mimeType !== undefined) {
    const allowed = name === "preview" ? mimeType.toLowerCase().startsWith("video/") : IMAGE_FORMATS.has(mimeType.toLowerCase());
    if (!allowed) {
      warnings.push("Ignored " + name + " tag with unsupported media type " + mimeType);
      return undefined;
    }
  }
  const dimValue = optional("dim", (value) => /^[1-9][0-9]*x[1-9][0-9]*$/.test(value));
  let dim: { readonly width: number; readonly height: number } | undefined;
  if (dimValue !== undefined) {
    const parts = dimValue.split("x");
    const width = Number(parts[0]);
    const height = Number(parts[1]);
    if (Number.isSafeInteger(width) && Number.isSafeInteger(height)) dim = { width, height };
  }
  const sizeValue = optional("size", (value) => /^(?:0|[1-9][0-9]*)$/.test(value) && Number.isSafeInteger(Number(value)));
  const size = sizeValue === undefined ? undefined : Number(sizeValue);
  const alt = optional("alt", (value) => value.trim().length > 0);
  let duration: number | undefined;
  if (name === "preview") {
    const durationValue = optional("duration", (value) => /^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/.test(value) && Number.isFinite(Number(value)));
    if (durationValue !== undefined) duration = Number(durationValue);
  }
  return {
    sha256: xValue,
    ...(mimeType !== undefined ? { mimeType } : {}),
    ...(dim !== undefined ? { dim } : {}),
    ...(size !== undefined ? { size } : {}),
    ...(alt !== undefined ? { alt } : {}),
    ...(duration !== undefined ? { duration } : {}),
  };
}

function parseStructure(rawInput: unknown): NappletManifest {
  if (rawInput === null || typeof rawInput !== "object" || Array.isArray(rawInput)) {
    throw new ManifestStructureError("invalid-structure", "Manifest event must be an object");
  }
  const input = rawInput as Record<string, unknown>;
  if (typeof input.kind !== "number" || !Number.isInteger(input.kind)) {
    throw new ManifestStructureError("invalid-kind", "Manifest kind must be an integer NIP-5D manifest kind");
  }
  if (!isManifestKind(input.kind)) {
    throw new ManifestStructureError("invalid-kind", "Manifest kind " + String(input.kind) + " is not a NIP-5D manifest kind (5129, 15129, 35129)");
  }
  const kind = input.kind;
  if (typeof input.content !== "string") {
    throw new ManifestStructureError("invalid-structure", "Manifest content must be a string");
  }
  if (!Array.isArray(input.tags) || !input.tags.every((tag) => isStringArray(tag))) {
    throw new ManifestStructureError("invalid-structure", "Manifest tags must be arrays of strings");
  }
  const content = input.content;
  const tags = input.tags as readonly (readonly string[])[];
  detectLegacy(tags, content);

  const dTags = tags.filter((tag) => tag[0] === "d");
  let dTag: string | undefined;
  if (kind === NAPPLET_KIND_NAMED) {
    if (dTags.length !== 1) {
      throw new ManifestStructureError("invalid-d-tag", "Named manifests (kind 35129) require exactly one d tag");
    }
    const dTagValue = dTags[0]?.[1];
    if (dTags[0]?.length !== 2 || typeof dTagValue !== "string" || dTagValue.length === 0) {
      throw new ManifestStructureError("invalid-d-tag", "Named manifest d tag must carry one non-empty identifier");
    }
    dTag = dTagValue;
  } else if (dTags.length > 0) {
    throw new ManifestStructureError("invalid-d-tag", "Only named manifests (kind 35129) may carry a d tag");
  }

  const xTags = tags.filter((tag) => tag[0] === "x");
  if (xTags.length !== 1) {
    throw new ManifestStructureError("invalid-x-tag", "NIP-5D manifest must carry exactly one x tag");
  }
  const xTag = xTags[0];
  const artifactHash = xTag !== undefined && xTag.length === 2 ? xTag[1] : undefined;
  if (typeof artifactHash !== "string" || !isSha256Hex(artifactHash)) {
    throw new ManifestStructureError("invalid-x-tag", "Manifest x tag must be [\"x\", \"<64 lowercase hex sha256>\"]");
  }

  if (content.trim().length === 0) {
    throw new ManifestStructureError("invalid-content", "Manifest content must be a non-empty plain-text description");
  }

  const requiredDomains: string[] = [];
  const optionalDomains: string[] = [];
  for (const tag of tags) {
    if (tag[0] !== "R" && tag[0] !== "O") continue;
    const domain = tag.length === 2 ? tag[1] : undefined;
    if (typeof domain !== "string" || !isBareDomain(domain)) {
      throw new ManifestStructureError("invalid-domain", tag[0] + " tag must name one bare NAP domain");
    }
    if (tag[0] === "R") requiredDomains.push(domain);
    else optionalDomains.push(domain);
  }

  const warnings: string[] = [];

  const titleTags = tags.filter((tag) => tag[0] === "title");
  let title: string | undefined;
  if (titleTags.length > 1) {
    warnings.push("Ignored repeated title tags");
  } else if (titleTags.length === 1) {
    const tag = titleTags[0];
    const value = tag?.[1];
    if (tag !== undefined && tag.length === 2 && typeof value === "string" && value.trim().length > 0) title = value;
    else warnings.push("Ignored malformed title tag");
  }

  const archetypes: string[] = [];
  const archetypeSet = new Set<string>();
  for (const tag of tags.filter((item) => item[0] === "z")) {
    const value = tag.length === 2 ? tag[1] : undefined;
    if (typeof value !== "string" || value.length === 0 || !ARCHETYPE_SLUG_PATTERN.test(value)) {
      warnings.push("Ignored malformed z archetype advertisement");
      continue;
    }
    if (!archetypeSet.has(value)) {
      archetypeSet.add(value);
      archetypes.push(value);
    }
  }

  const intents: ManifestIntent[] = [];
  const contracts: IntentContract[] = [];
  for (const tag of tags.filter((item) => item[0] === "i")) {
    if (tag.length < 2) {
      warnings.push("Ignored malformed i intent advertisement");
      continue;
    }
    const convention = tag[1];
    if (typeof convention !== "string") {
      warnings.push("Ignored malformed i intent advertisement");
      continue;
    }
    const match = CONVENTION_PATTERN.exec(convention);
    if (match === null) {
      warnings.push("Ignored unusable i intent convention " + convention);
      continue;
    }
    const archetype = match[1];
    const action = match[2];
    if (archetype === undefined || action === undefined) {
      warnings.push("Ignored unusable i intent convention " + convention);
      continue;
    }
    const params: string[] = [];
    let paramsValid = true;
    for (let index = 2; index < tag.length; index += 1) {
      const param = tag[index];
      if (typeof param !== "string" || param.length === 0 || !PARAM_NAME_PATTERN.test(param)) {
        paramsValid = false;
        break;
      }
      params.push(param);
    }
    if (!paramsValid) {
      warnings.push("Ignored i intent with malformed parameter names: " + convention);
      continue;
    }
    intents.push({ convention, archetype, action, params });
    if (archetypeSet.has(archetype)) {
      contracts.push({ convention, params });
    }
  }

  const servers: string[] = [];
  for (const tag of tags.filter((item) => item[0] === "server")) {
    const rawOrigin = tag.length === 2 ? tag[1] : undefined;
    const origin = normalizeServerOrigin(rawOrigin);
    if (origin === undefined) {
      warnings.push("Ignored malformed or unusable server origin hint");
      continue;
    }
    servers.push(origin);
  }

  let icon: ManifestIcon | undefined;
  const iconTags = tags.filter((tag) => tag[0] === "icon");
  if (iconTags.length > 1) {
    warnings.push("Ignored repeated icon tags");
  } else if (iconTags.length === 1) {
    const tag = iconTags[0];
    const hash = tag?.[1];
    const mimeType = tag?.[2];
    if (tag !== undefined && tag.length === 3 && isSha256Hex(hash) && typeof mimeType === "string" && IMAGE_FORMATS.has(mimeType)) {
      icon = { sha256: hash, mimeType };
    } else {
      warnings.push("Ignored malformed or unsupported icon tag");
    }
  }

  const screenshots: ManifestScreenshot[] = [];
  for (const tag of tags.filter((item) => item[0] === "screenshot")) {
    const media = parseMediaTag(tag, warnings);
    if (media !== undefined) screenshots.push(media);
  }
  let preview: ManifestPreview | undefined;
  const previewTags = tags.filter((tag) => tag[0] === "preview");
  if (previewTags.length > 1) {
    warnings.push("Ignored repeated preview tags");
  } else if (previewTags.length === 1) {
    const tag = previewTags[0];
    if (tag !== undefined) {
      const media = parseMediaTag(tag, warnings);
      if (media !== undefined) preview = media;
    }
  }

  let source: string | undefined;
  const sourceTags = tags.filter((tag) => tag[0] === "source");
  if (sourceTags.length > 1) {
    warnings.push("Ignored repeated source tags");
  } else if (sourceTags.length === 1) {
    const tag = sourceTags[0];
    const value = tag?.[1];
    if (tag !== undefined && tag.length === 2 && isSourceLocation(value)) source = value;
    else warnings.push("Ignored malformed source tag");
  }

  let sourceCommit: string | undefined;
  const commitTags = tags.filter((tag) => tag[0] === "source-commit");
  if (commitTags.length > 1) {
    warnings.push("Ignored repeated source-commit tags");
  } else if (commitTags.length === 1) {
    const tag = commitTags[0];
    const value = tag?.[1];
    if (tag !== undefined && tag.length === 2 && typeof value === "string" && COMMIT_PATTERN.test(value)) {
      if (source !== undefined) sourceCommit = value;
      else warnings.push("Ignored source-commit without a valid source location");
    } else {
      warnings.push("Ignored malformed source-commit tag");
    }
  }

  let sourceArchive: ManifestSourceArchive | undefined;
  const archiveTags = tags.filter((tag) => tag[0] === "source-archive");
  if (archiveTags.length > 1) {
    warnings.push("Ignored repeated source-archive tags");
  } else if (archiveTags.length === 1) {
    const tag = archiveTags[0];
    const url = tag?.[1];
    const hash = tag?.[2];
    const mimeType = tag?.[3];
    if (tag !== undefined && tag.length === 4 && isArchiveUrl(url) && isSha256Hex(hash) && typeof mimeType === "string" && MIME_TYPE.test(mimeType)) {
      sourceArchive = { url, sha256: hash, mimeType };
    } else {
      warnings.push("Ignored malformed source-archive tag");
    }
  }

  let lineageRoot: string | undefined;
  let lineageParent: string | undefined;
  for (const tag of tags) {
    if (tag[0] !== "a" && tag[0] !== "A") continue;
    if (kind !== NAPPLET_KIND_SNAPSHOT) {
      throw new ManifestStructureError("invalid-lineage", "Lineage tag \"" + tag[0] + "\" is only allowed on kind 5129 snapshots");
    }
  }
  const parentTags = tags.filter((tag) => tag[0] === "a");
  if (parentTags.length > 1) {
    warnings.push("Ignored repeated a lineage tags");
  } else if (parentTags.length === 1) {
    const tag = parentTags[0];
    const value = tag?.[1];
    if (tag !== undefined && tag.length === 2 && isNappletAddress(value)) lineageParent = value;
    else warnings.push("Ignored malformed a lineage tag");
  }
  const rootTags = tags.filter((tag) => tag[0] === "A");
  if (rootTags.length > 1) {
    warnings.push("Ignored repeated A lineage tags");
  } else if (rootTags.length === 1) {
    const tag = rootTags[0];
    const value = tag?.[1];
    if (tag !== undefined && tag.length === 2 && isNappletAddress(value)) lineageRoot = value;
    else warnings.push("Ignored malformed A lineage tag");
  }

  const metadata: ManifestMetadata = {
    screenshots,
    ...(icon !== undefined ? { icon } : {}),
    ...(preview !== undefined ? { preview } : {}),
    ...(source !== undefined ? { source } : {}),
    ...(sourceCommit !== undefined ? { sourceCommit } : {}),
    ...(sourceArchive !== undefined ? { sourceArchive } : {}),
    ...(lineageRoot !== undefined ? { lineageRoot } : {}),
    ...(lineageParent !== undefined ? { lineageParent } : {}),
  };

  const eventId = typeof input.id === "string" ? input.id : undefined;
  const pubkey = typeof input.pubkey === "string" ? input.pubkey : undefined;
  const createdAt = typeof input.created_at === "number" && Number.isFinite(input.created_at) ? input.created_at : undefined;

  const common = {
    artifactHash,
    description: content,
    ...(title !== undefined ? { title } : {}),
    archetypes,
    intents,
    contracts,
    requiredDomains,
    optionalDomains,
    servers,
    metadata,
    rawTags: tags,
    warnings,
    ...(eventId !== undefined ? { eventId } : {}),
    ...(pubkey !== undefined ? { pubkey } : {}),
    ...(createdAt !== undefined ? { createdAt } : {}),
  };

  if (kind === NAPPLET_KIND_NAMED) {
    return { ...common, kind: NAPPLET_KIND_NAMED, dTag: dTag as string };
  }
  if (kind === NAPPLET_KIND_SNAPSHOT) {
    return { ...common, kind: NAPPLET_KIND_SNAPSHOT };
  }
  return { ...common, kind: NAPPLET_KIND_ROOT };
}

export function parseManifestStructure(input: ManifestTemplate | SignedManifestEvent): NappletManifest {
  return parseStructure(input);
}

export const defaultEventVerifier: EventVerifier = (event) => {
  try {
    return verifyEvent({
      id: event.id,
      pubkey: event.pubkey,
      created_at: event.created_at,
      kind: event.kind,
      tags: event.tags.map((tag) => [...tag]),
      content: event.content,
      sig: event.sig,
    });
  } catch {
    return false;
  }
};

function assertSignedEventShape(event: unknown): asserts event is SignedManifestEvent {
  if (event === null || typeof event !== "object" || Array.isArray(event)) {
    throw new ManifestStructureError("invalid-structure", "Signed manifest event must be an object");
  }
  const record = event as Record<string, unknown>;
  if (
    typeof record.id !== "string" ||
    typeof record.pubkey !== "string" ||
    typeof record.created_at !== "number" ||
    !Number.isFinite(record.created_at) ||
    typeof record.kind !== "number" ||
    !Number.isInteger(record.kind) ||
    typeof record.content !== "string" ||
    typeof record.sig !== "string" ||
    !Array.isArray(record.tags) ||
    !record.tags.every((tag) => isStringArray(tag))
  ) {
    throw new ManifestStructureError("invalid-structure", "Signed manifest event is missing required NIP-01 fields");
  }
}

export function verifyManifestEvent(event: SignedManifestEvent, verifier: EventVerifier = defaultEventVerifier): VerifiedManifest {
  assertSignedEventShape(event);
  let verified = false;
  try {
    verified = verifier(event) === true;
  } catch {
    verified = false;
  }
  if (!verified) throw new ManifestSignatureError();
  const manifest = parseManifestStructure(event);
  return { manifest, provenance: { type: "remote", event } };
}

export function verifyLocalManifestTemplate(template: ManifestTemplate): VerifiedManifest {
  if (template === null || typeof template !== "object" || Array.isArray(template)) {
    throw new ManifestStructureError("invalid-structure", "Local manifest template must be an object");
  }
  const record = template as unknown as Record<string, unknown>;
  const clean = {
    kind: record.kind,
    tags: record.tags,
    content: record.content,
    ...(typeof record.created_at === "number" ? { created_at: record.created_at } : {}),
  };
  const manifest = parseStructure(clean);
  const templateView: ManifestTemplate = {
    kind: manifest.kind,
    tags: manifest.rawTags,
    content: manifest.description,
    ...(manifest.createdAt !== undefined ? { created_at: manifest.createdAt } : {}),
  };
  return { manifest, provenance: { type: "local", template: templateView } };
}
