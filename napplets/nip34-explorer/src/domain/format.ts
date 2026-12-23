import { KINDS } from "./kinds";

const HEX_PUBKEY = /^[0-9a-f]{64}$/i;
const HEX_EVENT_ID = /^[0-9a-f]{64}$/i;
const HEX_COMMIT = /^[0-9a-f]{7,64}$/i;
const HTTP_URL = /^https?:\/\//i;
const SCP_LIKE = /^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+:[^\s]+$/;
const CONTROL = /[\u0000-\u001f\u007f]/;

export function isHexPubkey(value: unknown): value is string {
  return typeof value === "string" && HEX_PUBKEY.test(value);
}

export function normalizePubkey(value: unknown): string | undefined {
  return isHexPubkey(value) ? value.toLowerCase() : undefined;
}

export function isHexEventId(value: unknown): value is string {
  return typeof value === "string" && HEX_EVENT_ID.test(value);
}

export function isCommitId(value: unknown): value is string {
  return typeof value === "string" && HEX_COMMIT.test(value);
}

export function normalizeCommitId(value: unknown): string | undefined {
  return isCommitId(value) ? value.toLowerCase() : undefined;
}

export function shortHex(value: string, head = 8, tail = 8): string {
  if (value.length <= head + tail + 1) return value;
  return `${value.slice(0, head)}…${value.slice(-tail)}`;
}

export function shortPubkey(pubkey: string): string {
  return shortHex(pubkey, 8, 8);
}

export function shortEventId(id: string): string {
  return shortHex(id, 8, 6);
}

export function shortCommit(commit: string, length = 8): string {
  return commit.length <= length ? commit : commit.slice(0, length);
}

export function relativeTime(timestampSec: number, nowSec: number = Math.floor(Date.now() / 1000)): string {
  if (!Number.isFinite(timestampSec)) return "unknown time";
  const delta = Math.trunc(nowSec) - Math.trunc(timestampSec);
  if (delta < 0) {
    const ahead = Math.abs(delta);
    if (ahead < 60) return "in a moment";
    if (ahead < 3600) return `in ${Math.floor(ahead / 60)}m`;
    if (ahead < 86400) return `in ${Math.floor(ahead / 3600)}h`;
    return `in ${Math.floor(ahead / 86400)}d`;
  }
  if (delta < 45) return "just now";
  if (delta < 3600) return `${Math.max(1, Math.floor(delta / 60))}m ago`;
  if (delta < 86400) return `${Math.floor(delta / 3600)}h ago`;
  if (delta < 86400 * 30) return `${Math.floor(delta / 86400)}d ago`;
  if (delta < 86400 * 365) return `${Math.floor(delta / (86400 * 30))}mo ago`;
  return `${Math.floor(delta / (86400 * 365))}y ago`;
}

export function formatUtc(timestampSec: number): string {
  if (!Number.isFinite(timestampSec)) return "unknown time";
  const date = new Date(timestampSec * 1000);
  if (Number.isNaN(date.getTime())) return "unknown time";
  return `${date.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

/** Validate and return a user-openable external link URL. Only http(s) is allowed for link.open. */
export function validateLinkUrl(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 2048 || CONTROL.test(trimmed) || /\s/.test(trimmed)) return undefined;
  if (!HTTP_URL.test(trimmed)) return undefined;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
    if (!url.hostname) return undefined;
    return url.toString();
  } catch {
    return undefined;
  }
}

export function isAllowedLinkUrl(value: unknown): boolean {
  return validateLinkUrl(value) !== undefined;
}

/** Clone URL display allowlist: http(s), ssh, git, nostr, and scp-like user@host:path. */
export function validateCloneUrl(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 2048 || CONTROL.test(trimmed) || /\s/.test(trimmed)) return undefined;
  if (SCP_LIKE.test(trimmed)) {
    const host = trimmed.slice(trimmed.indexOf("@") + 1, trimmed.indexOf(":"));
    if (!host || host.startsWith("-")) return undefined;
    return trimmed;
  }
  try {
    const url = new URL(trimmed);
    const protocol = url.protocol.toLowerCase();
    if (!["http:", "https:", "ssh:", "git:", "nostr:"].includes(protocol)) return undefined;
    if (protocol === "nostr:") return url.href.length > "nostr:".length ? trimmed : undefined;
    if (!url.hostname) return undefined;
    return trimmed;
  } catch {
    return undefined;
  }
}

export const normalizeCloneUrl = validateCloneUrl;

export function validateRelayUrl(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 2048 || CONTROL.test(trimmed) || /\s/.test(trimmed)) return undefined;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== "ws:" && url.protocol !== "wss:") return undefined;
    if (!url.hostname) return undefined;
    return trimmed;
  } catch {
    return undefined;
  }
}

export function normalizeHttpUrl(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 2048 || CONTROL.test(trimmed) || /\s/.test(trimmed)) return undefined;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
    if (!url.hostname) return undefined;
    return trimmed;
  } catch {
    return undefined;
  }
}

export function dedupeStrings(values: readonly string[]): string[] {
  return [...new Set(values)];
}

export function normalizeRelayUrls(values: readonly unknown[], cap = 10): string[] {
  const result: string[] = [];
  for (const value of values) {
    const valid = validateRelayUrl(value);
    if (valid && !result.includes(valid)) result.push(valid);
    if (result.length >= cap) break;
  }
  return result;
}

function parseIpv4Host(hostname: string): number[] | null {
  const parts = hostname.split(".");
  if (parts.length !== 4) return null;
  const bytes: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const value = Number(part);
    if (value > 255) return null;
    bytes.push(value);
  }
  return bytes;
}

function isPrivateIpv4(bytes: readonly number[]): boolean {
  const [a = 0, b = 0] = bytes;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 0) return true;
  if (a === 192 && b === 168) return true;
  if (a === 198 && (b === 18 || b === 19 || b === 51 || b === 100 || b === 101 || b === 102)) return true;
  if (a === 203 && b === 0) return true;
  return a >= 224;
}

function isBlockedHintHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (!host) return true;
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) return true;
  if (host === "metadata.google.internal" || host === "metadata.goog") return true;
  // Literal IPv6 hosts are not expected for public relay hints; defer them to shell routing.
  if (host.includes(":")) return true;
  const ipv4 = parseIpv4Host(host);
  if (ipv4) return isPrivateIpv4(ipv4);
  return false;
}

/** Return a relay hint only when the shell's strict explicit-relay policy can accept it. */
export function publicRelayHint(value: unknown): string | undefined {
  const valid = validateRelayUrl(value);
  if (!valid) return undefined;
  try {
    const url = new URL(valid);
    if (url.protocol !== "wss:") return undefined;
    if (url.username || url.password || url.hash) return undefined;
    if (isBlockedHintHost(url.hostname)) return undefined;
    return valid;
  } catch {
    return undefined;
  }
}

export function publicRelayHints(values: readonly unknown[], cap = 10): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    const valid = publicRelayHint(value);
    if (!valid) continue;
    let key = valid;
    try { key = new URL(valid).href; } catch { /* keep raw key */ }
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(valid);
    if (result.length >= cap) break;
  }
  return result;
}

/** Long unbroken encoded payloads (base64/hex-like blobs) are not human-readable descriptions. */
export function isOpaqueBlob(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed.length < 120) return false;
  if (/\s/.test(trimmed)) return false;
  return /^[A-Za-z0-9+/=_-]+$/.test(trimmed);
}

/** Identifiers that are opaque hashes rather than human-chosen repository names. */
export function isOpaqueIdentifier(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (/^[0-9a-f]{40,}$/i.test(trimmed)) return true;
  return isOpaqueBlob(trimmed);
}

export function displayRepoName(name: string, identifier: string): string {
  const trimmedName = name.trim();
  if (trimmedName && !isOpaqueIdentifier(trimmedName) && trimmedName !== identifier) return trimmedName;
  const trimmedIdentifier = identifier.trim();
  if (trimmedIdentifier && !isOpaqueIdentifier(trimmedIdentifier)) return trimmedIdentifier;
  return "Unnamed repository";
}

export function shortIdentifier(value: string, max = 32): string {
  const trimmed = value.trim();
  if (trimmed.length <= max) return trimmed;
  const head = Math.max(8, max - 10);
  return `${trimmed.slice(0, head)}…${trimmed.slice(-6)}`;
}

export interface RepoCoordinate {
  kind: 30617;
  pubkey: string;
  identifier: string;
  raw: string;
}

export function parseRepoCoordinate(value: unknown): RepoCoordinate | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  const first = trimmed.indexOf(":");
  if (first <= 0) return null;
  const second = trimmed.indexOf(":", first + 1);
  if (second < 0) return null;
  const kindText = trimmed.slice(0, first);
  const pubkey = trimmed.slice(first + 1, second);
  const identifier = trimmed.slice(second + 1);
  if (kindText !== String(KINDS.REPO)) return null;
  if (!isHexPubkey(pubkey)) return null;
  if (!isValidIdentifier(identifier)) return null;
  const normalizedPubkey = pubkey.toLowerCase();
  return {
    kind: KINDS.REPO,
    pubkey: normalizedPubkey,
    identifier,
    raw: `${KINDS.REPO}:${normalizedPubkey}:${identifier}`
  };
}

export function isValidIdentifier(identifier: unknown): identifier is string {
  if (typeof identifier !== "string") return false;
  if (!identifier || identifier.length > 512) return false;
  if (identifier.trim() !== identifier) return false;
  if (CONTROL.test(identifier)) return false;
  return true;
}

export function formatRepoCoordinate(pubkey: string, identifier: string): string {
  return `${KINDS.REPO}:${pubkey.toLowerCase()}:${identifier}`;
}

// Minimal bech32 decoder for NIP-19 naddr values (no signing/crypto dependency).
const BECH32_CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
const BECH32_GENERATOR = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];

function bech32Polymod(values: number[]): number {
  let chk = 1;
  for (const value of values) {
    const top = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ value;
    for (let i = 0; i < 5; i += 1) {
      if ((top >>> i) & 1) chk ^= BECH32_GENERATOR[i]!;
    }
  }
  return chk >>> 0;
}

function bech32HrpExpand(hrp: string): number[] {
  const result: number[] = [];
  for (let i = 0; i < hrp.length; i += 1) result.push(hrp.charCodeAt(i) >>> 5);
  result.push(0);
  for (let i = 0; i < hrp.length; i += 1) result.push(hrp.charCodeAt(i) & 31);
  return result;
}

function bech32Decode(input: string): { ok: true; hrp: string; words: number[] } | { ok: false; error: string } {
  const trimmed = input.trim();
  if (!trimmed) return { ok: false, error: "Empty bech32 value" };
  if (trimmed.length > 2048) return { ok: false, error: "Bech32 value is too long" };
  if (trimmed !== trimmed.toLowerCase() && trimmed !== trimmed.toUpperCase()) {
    return { ok: false, error: "Mixed-case bech32 value is invalid" };
  }
  const lower = trimmed.toLowerCase();
  const separator = lower.lastIndexOf("1");
  if (separator < 1 || separator + 7 > lower.length) return { ok: false, error: "Invalid bech32 separator or checksum length" };
  const hrp = lower.slice(0, separator);
  const dataPart = lower.slice(separator + 1);
  const words: number[] = [];
  for (const char of dataPart) {
    const index = BECH32_CHARSET.indexOf(char);
    if (index < 0) return { ok: false, error: "Invalid bech32 character" };
    words.push(index);
  }
  const checksum = bech32Polymod([...bech32HrpExpand(hrp), ...words]);
  if (checksum !== 1) return { ok: false, error: "Invalid bech32 checksum" };
  return { ok: true, hrp, words: words.slice(0, -6) };
}

function convertBits(words: number[], fromBits: number, toBits: number, pad: boolean): number[] | null {
  let acc = 0;
  let bits = 0;
  const maxValue = (1 << toBits) - 1;
  const maxAcc = (1 << (fromBits + toBits - 1)) - 1;
  const result: number[] = [];
  for (const word of words) {
    if (word < 0 || word >> fromBits !== 0) return null;
    acc = ((acc << fromBits) | word) & maxAcc;
    bits += fromBits;
    while (bits >= toBits) {
      bits -= toBits;
      result.push((acc >> bits) & maxValue);
    }
  }
  if (pad) {
    if (bits > 0) result.push((acc << (toBits - bits)) & maxValue);
  } else if (bits >= fromBits || ((acc << (toBits - bits)) & maxValue) !== 0) {
    return null;
  }
  return result;
}

function bytesToHex(bytes: number[]): string {
  return bytes.map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function decodeUtf8(bytes: number[]): string | null {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(new Uint8Array(bytes));
  } catch {
    return null;
  }
}

function bech32Encode(hrp: string, words: number[]): string {
  const values = [...bech32HrpExpand(hrp), ...words, 0, 0, 0, 0, 0, 0];
  const mod = bech32Polymod(values) ^ 1;
  const checksum: number[] = [];
  for (let i = 0; i < 6; i += 1) checksum.push((mod >>> (5 * (5 - i))) & 31);
  return `${hrp}1${[...words, ...checksum].map((word) => BECH32_CHARSET[word]).join("")}`;
}

function hexToByteArray(hex: string): number[] | null {
  if (!/^[0-9a-f]{64}$/i.test(hex)) return null;
  const bytes: number[] = [];
  for (let i = 0; i < hex.length; i += 2) bytes.push(parseInt(hex.slice(i, i + 2), 16));
  return bytes;
}

function utf8ToBytes(text: string): number[] | null {
  try {
    return [...new TextEncoder().encode(text)];
  } catch {
    return null;
  }
}

/**
 * Encode a kind 30617 repository coordinate as a NIP-19 naddr (identifier, author,
 * kind TLV entries; no relay hints). Returns undefined for invalid inputs.
 */
export function encodeRepoNaddr(pubkey: string, identifier: string): string | undefined {
  if (!isHexPubkey(pubkey) || !isValidIdentifier(identifier)) return undefined;
  const identifierBytes = utf8ToBytes(identifier);
  const pubkeyBytes = hexToByteArray(pubkey);
  if (!identifierBytes || !pubkeyBytes) return undefined;
  const payload: number[] = [];
  payload.push(0, identifierBytes.length, ...identifierBytes);
  payload.push(2, 32, ...pubkeyBytes);
  payload.push(3, 4, (KINDS.REPO >>> 24) & 255, (KINDS.REPO >>> 16) & 255, (KINDS.REPO >>> 8) & 255, KINDS.REPO & 255);
  const words = convertBits(payload, 8, 5, true);
  if (!words) return undefined;
  return bech32Encode("naddr", words);
}

export function naddrFromCoordinate(coordinate: string): string | undefined {
  const parsed = parseRepoCoordinate(coordinate);
  if (!parsed) return undefined;
  return encodeRepoNaddr(parsed.pubkey, parsed.identifier);
}

export type NaddrDecodeResult =
  | { ok: true; kind: 30617; pubkey: string; identifier: string; relays: string[]; coordinate: string }
  | { ok: false; error: string; code: "format" | "hrp" | "tlv" | "wrong-kind" | "missing-field" };

export function decodeNaddr(value: unknown): NaddrDecodeResult {
  if (typeof value !== "string") return { ok: false, error: "naddr must be a string", code: "format" };
  const decoded = bech32Decode(value);
  if (!decoded.ok) return { ok: false, error: decoded.error, code: "format" };
  if (decoded.hrp !== "naddr") return { ok: false, error: `Expected naddr, received ${decoded.hrp}`, code: "hrp" };
  const bytes = convertBits(decoded.words, 5, 8, false);
  if (!bytes) return { ok: false, error: "Invalid bech32 data padding", code: "format" };
  let identifier: string | undefined;
  let pubkeyBytes: number[] | undefined;
  let kind: number | undefined;
  const relays: string[] = [];
  let offset = 0;
  while (offset < bytes.length) {
    if (offset + 2 > bytes.length) return { ok: false, error: "Truncated naddr TLV entry", code: "tlv" };
    const type = bytes[offset]!;
    const length = bytes[offset + 1]!;
    offset += 2;
    if (offset + length > bytes.length) return { ok: false, error: "naddr TLV length exceeds payload", code: "tlv" };
    const data = bytes.slice(offset, offset + length);
    offset += length;
    if (type === 0) {
      if (identifier !== undefined) return { ok: false, error: "Duplicate naddr identifier entry", code: "tlv" };
      const text = decodeUtf8(data);
      if (text === null || !isValidIdentifier(text)) return { ok: false, error: "Invalid naddr identifier", code: "tlv" };
      identifier = text;
    } else if (type === 1) {
      const text = decodeUtf8(data);
      const relay = validateRelayUrl(text ?? undefined);
      if (relay && !relays.includes(relay)) relays.push(relay);
    } else if (type === 2) {
      if (pubkeyBytes !== undefined) return { ok: false, error: "Duplicate naddr author entry", code: "tlv" };
      if (data.length !== 32) return { ok: false, error: "naddr author must be 32 bytes", code: "tlv" };
      pubkeyBytes = data;
    } else if (type === 3) {
      if (kind !== undefined) return { ok: false, error: "Duplicate naddr kind entry", code: "tlv" };
      if (data.length !== 4) return { ok: false, error: "naddr kind must be 4 bytes", code: "tlv" };
      kind = ((data[0]! << 24) | (data[1]! << 16) | (data[2]! << 8) | data[3]!) >>> 0;
    }
  }
  if (kind === undefined) return { ok: false, error: "naddr is missing the kind entry", code: "missing-field" };
  if (kind !== KINDS.REPO) return { ok: false, error: `Only kind ${KINDS.REPO} repository naddrs are supported (got ${kind})`, code: "wrong-kind" };
  if (!pubkeyBytes) return { ok: false, error: "naddr is missing the author entry", code: "missing-field" };
  if (identifier === undefined) return { ok: false, error: "naddr is missing the identifier entry", code: "missing-field" };
  const pubkey = bytesToHex(pubkeyBytes);
  return {
    ok: true,
    kind: KINDS.REPO,
    pubkey,
    identifier,
    relays: normalizeRelayUrls(relays, 10),
    coordinate: formatRepoCoordinate(pubkey, identifier)
  };
}
