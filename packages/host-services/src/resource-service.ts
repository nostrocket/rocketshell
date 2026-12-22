import type { NappletMessage } from "@napplet/core";
import { ResourceServiceError, createResourceService, type ResourceInfo, type ResourceService } from "@kehto/services";
import type { Runtime } from "@kehto/runtime";
import { isBlockedHostname, NOOP_TELEMETRY, type PlatformTelemetry } from "@project/platform-nap-contract";

const rewriteBareNhash = (url: string): string =>
  url.startsWith("nhash1") ? "hashtree:" + url : url;

export interface ResourcePolicy {
  readonly maximumBytes?: number;
  readonly timeoutMs?: number;
  readonly allowedMimeTypes?: readonly string[];
  /** Explicit opt-in for loopback HTTP resources; never derived from environment or hostname. */
  readonly allowHttpLocalhost?: boolean;
  readonly maxUrls?: number;
  readonly maxInflight?: number;
  readonly requestsPerMinute?: number;
  readonly quotaBytes?: number;
  readonly maxRedirects?: number;
  readonly maxSvgBytes?: number;
  readonly svgTimeoutMs?: number;
  readonly getBlossomServers?: () => readonly string[];
  readonly resolveNostrEvent?: (reference: { readonly eventId?: string; readonly pubkey?: string }) => Promise<unknown>;
  readonly resolveHashtree?: (reference: HashtreeReference) => Promise<Uint8Array | undefined>;
  readonly telemetry?: PlatformTelemetry;
}

export interface HashtreeReference {
  readonly kind: "nhash" | "htree";
  readonly hash?: string;
  readonly key?: string;
  readonly pubkey?: string;
  readonly tree?: string;
  readonly path?: readonly string[];
  readonly fragment?: string;
}

const DEFAULT_MAX_BYTES = 10 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_URLS = 100;
const DEFAULT_MAX_INFLIGHT = 10;
const DEFAULT_REQUESTS_PER_MINUTE = 60;
const DEFAULT_QUOTA_BYTES = 50 * 1024 * 1024;
const DEFAULT_MAX_REDIRECTS = 5;
const DEFAULT_MAX_SVG_BYTES = 5 * 1024 * 1024;
const DEFAULT_SVG_TIMEOUT_MS = 2_000;
const MAX_SVG_DIMENSION = 4096;
const DEFAULT_ALLOWED_MIME_TYPES = [
  "image/png", "image/jpeg", "image/gif", "image/webp",
  "video/mp4", "video/webm",
  "audio/mpeg", "audio/ogg", "audio/wav",
  "text/plain", "application/json"
] as const;

const isLoopbackHostname = (hostname: string): boolean => {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  return host === "localhost" || host === "::1" || host.startsWith("127.") || host === "0:0:0:0:0:0:0:1";
};

const validateHttpUrl = (raw: string, policy: ResourcePolicy): URL => {
  let url: URL;
  try { url = new URL(raw); } catch { throw new ResourceServiceError("invalid-request", "Invalid resource URL"); }
  if (url.username || url.password || url.hash) throw new ResourceServiceError("blocked-by-policy", "Resource URL contains forbidden components");
  if (url.protocol === "http:") {
    const allowed = policy.allowHttpLocalhost === true && isLoopbackHostname(url.hostname);
    if (!allowed) throw new ResourceServiceError("unsupported-scheme", "Resource URL scheme denied");
    return url;
  }
  if (url.protocol !== "https:") throw new ResourceServiceError("unsupported-scheme", "Resource URL scheme denied");
  if (isBlockedHostname(url.hostname)) throw new ResourceServiceError("blocked-by-policy", "Private or loopback host blocked by policy");
  return url;
};

const sniffMime = (bytes: Uint8Array): string => {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "image/png";
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.length >= 6 && new TextDecoder().decode(bytes.slice(0, 6)).startsWith("GIF8")) return "image/gif";
  if (bytes.length >= 12 && new TextDecoder().decode(bytes.slice(0, 4)) === "RIFF" && new TextDecoder().decode(bytes.slice(8, 12)) === "WEBP") return "image/webp";
  if (bytes.length >= 12 && new TextDecoder().decode(bytes.slice(4, 8)) === "ftyp") return "video/mp4";
  if (bytes.length >= 4 && bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) return "video/webm";
  if (bytes.length >= 4 && bytes[0] === 0x4f && bytes[1] === 0x67 && bytes[2] === 0x67 && bytes[3] === 0x53) return "audio/ogg";
  if (bytes.length >= 12 && new TextDecoder().decode(bytes.slice(0, 4)) === "RIFF" && new TextDecoder().decode(bytes.slice(8, 12)) === "WAVE") return "audio/wav";
  if (bytes.length >= 3 && bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) return "audio/mpeg";
  if (bytes.length >= 2 && bytes[0] === 0xff && (bytes[1]! & 0xe0) === 0xe0) return "audio/mpeg";
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    const head = text.slice(0, 4096).replace(/^\uFEFF/, "").trimStart();
    if (/^(?:<\?xml[\s\S]*?\?>\s*)?(?:<!--[\s\S]*?-->\s*)*(?:<!DOCTYPE[^>]*>\s*)?<svg[\s>]/i.test(head)) return "image/svg+xml";
    if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(text.slice(0, 4096))) return "application/octet-stream";
    const trimmed = text.trim();
    if ((trimmed.startsWith("{") && trimmed.endsWith("}")) || (trimmed.startsWith("[") && trimmed.endsWith("]"))) {
      try { JSON.parse(trimmed); return "application/json"; } catch { /* plain text */ }
    }
    return "text/plain";
  } catch {
    return "application/octet-stream";
  }
};

const bytesToHex = (bytes: Uint8Array): string => [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");

const sha256Hex = async (bytes: Uint8Array): Promise<string> => {
  const digest = await crypto.subtle.digest("SHA-256", bytes as unknown as BufferSource);
  return bytesToHex(new Uint8Array(digest));
};

const parseIpv4 = (hostname: string): number[] | null => {
  const parts = hostname.split(".");
  if (parts.length !== 4) return null;
  const out: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const value = Number(part);
    if (value > 255) return null;
    out.push(value);
  }
  return out;
};

// ---- NIP-19 / HTS-01 Bech32 + TLV helpers ----
const BECH32_CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
const BECH32_GENERATOR = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];

const polymod = (values: readonly number[]): number => {
  let checksum = 1;
  for (const value of values) {
    const top = checksum >> 25;
    checksum = ((checksum & 0x1ffffff) << 5) ^ value;
    for (let bit = 0; bit < 5; bit += 1) if ((top >> bit) & 1) checksum ^= BECH32_GENERATOR[bit]!;
  }
  return checksum;
};
const hrpExpand = (prefix: string): number[] => {
  const out: number[] = [];
  for (const char of prefix) out.push(char.charCodeAt(0) >> 5);
  out.push(0);
  for (const char of prefix) out.push(char.charCodeAt(0) & 31);
  return out;
};
const convertBits = (data: readonly number[], from: number, to: number, pad: boolean): number[] | null => {
  let accumulator = 0;
  let bits = 0;
  const out: number[] = [];
  const maxValue = (1 << to) - 1;
  for (const value of data) {
    accumulator = (accumulator << from) | value;
    bits += from;
    while (bits >= to) { bits -= to; out.push((accumulator >> bits) & maxValue); }
  }
  if (pad) { if (bits > 0) out.push((accumulator << (to - bits)) & maxValue); }
  else if (bits >= from || ((accumulator << (to - bits)) & maxValue) !== 0) return null;
  return out;
};
const decodeBech32 = (text: string): { prefix: string; bytes: Uint8Array } | null => {
  if (text !== text.toLowerCase() && text !== text.toUpperCase()) return null;
  const lower = text.toLowerCase();
  const separator = lower.lastIndexOf("1");
  if (separator < 1 || separator + 7 > lower.length) return null;
  const prefix = lower.slice(0, separator);
  const words: number[] = [];
  for (const char of lower.slice(separator + 1)) {
    const value = BECH32_CHARSET.indexOf(char);
    if (value === -1) return null;
    words.push(value);
  }
  if (polymod([...hrpExpand(prefix), ...words]) !== 1) return null;
  const bytes = convertBits(words.slice(0, -6), 5, 8, false);
  return bytes ? { prefix, bytes: new Uint8Array(bytes) } : null;
};
const parseTlv = (bytes: Uint8Array): Map<number, Uint8Array[]> | null => {
  const out = new Map<number, Uint8Array[]>();
  let index = 0;
  while (index < bytes.length) {
    if (index + 2 > bytes.length) return null;
    const type = bytes[index]!;
    const length = bytes[index + 1]!;
    if (index + 2 + length > bytes.length) return null;
    const value = bytes.subarray(index + 2, index + 2 + length);
    out.set(type, [...(out.get(type) ?? []), value]);
    index += 2 + length;
  }
  return out;
};

const decodeNhash = (text: string): { hash: string; key?: string } | null => {
  const decoded = decodeBech32(text);
  if (!decoded || decoded.prefix !== "nhash") return null;
  const tlv = parseTlv(decoded.bytes);
  if (!tlv) return null;
  for (const type of tlv.keys()) if (type !== 0 && type !== 5) return null;
  const hashes = tlv.get(0);
  if (!hashes || hashes.length !== 1 || hashes[0]!.length !== 32) return null;
  const keys = tlv.get(5);
  if (keys && (keys.length !== 1 || keys[0]!.length !== 32)) return null;
  return { hash: bytesToHex(hashes[0]!), ...(keys ? { key: bytesToHex(keys[0]!) } : {}) };
};

const decodeHtreeUrl = (raw: string): HashtreeReference => {
  if (!raw.startsWith("htree://")) throw new ResourceServiceError("invalid-request", "Malformed htree URL");
  const afterScheme = raw.slice("htree://".length);
  if (afterScheme.includes("?")) throw new ResourceServiceError("invalid-request", "htree URLs cannot carry a query");
  const hashIndex = afterScheme.indexOf("#");
  const body = hashIndex === -1 ? afterScheme : afterScheme.slice(0, hashIndex);
  const fragment = hashIndex === -1 ? "" : afterScheme.slice(hashIndex + 1);
  if (fragment !== "" && fragment !== "private" && fragment !== "link-visible" && !/^k=[0-9a-f]{64}$/.test(fragment)) {
    throw new ResourceServiceError("invalid-request", "Unknown htree fragment");
  }
  if (fragment === "link-visible") throw new ResourceServiceError("invalid-request", "#link-visible is creation-only");
  if (fragment === "private") throw new ResourceServiceError("blocked-by-policy", "Private htree roots require authorization");
  if (body.includes(":")) throw new ResourceServiceError("invalid-request", "Colon-separated htree paths are invalid");
  const rawSegments = body.split("/");
  if (rawSegments.length < 2 || rawSegments.some((segment) => segment.length === 0)) {
    throw new ResourceServiceError("invalid-request", "htree URL requires identifier and tree");
  }
  let decoded: string[];
  try { decoded = rawSegments.map((segment) => decodeURIComponent(segment)); }
  catch { throw new ResourceServiceError("invalid-request", "Malformed htree escape"); }
  const [identifier, tree, ...path] = decoded;
  if (!identifier || !tree) throw new ResourceServiceError("invalid-request", "htree URL requires identifier and tree");
  let pubkey: string;
  if (/^[0-9a-f]{64}$/.test(identifier)) pubkey = identifier;
  else {
    const npub = decodeBech32(identifier);
    if (!npub || npub.prefix !== "npub" || npub.bytes.length !== 32) {
      throw new ResourceServiceError("invalid-request", "htree identifier must be an npub or 64-hex pubkey");
    }
    pubkey = bytesToHex(npub.bytes);
  }
  if (path.some((segment) => segment.length === 0)) throw new ResourceServiceError("invalid-request", "Malformed htree entry path");
  return {
    kind: "htree", pubkey, tree, path,
    ...(fragment.startsWith("k=") ? { fragment, key: fragment.slice(2) } : { fragment })
  };
};

const decodeDataUrl = (raw: string, maxBytes: number): Uint8Array => {
  const comma = raw.indexOf(",");
  if (comma === -1) throw new ResourceServiceError("invalid-request", "data URL has no payload");
  const header = raw.slice(5, comma);
  const payload = raw.slice(comma + 1);
  if (header.split(";").some((part) => part.toLowerCase() === "base64")) {
    if (payload.length > Math.ceil(maxBytes / 3) * 4 + 4) throw new ResourceServiceError("too-large", "data URL exceeds byte limit");
    let binary: string;
    try { binary = atob(decodeURIComponent(payload)); }
    catch { throw new ResourceServiceError("decode-failed", "data URL payload is not valid base64"); }
    if (binary.length > maxBytes) throw new ResourceServiceError("too-large", "data URL exceeds byte limit");
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return bytes;
  }
  const out: number[] = [];
  const encoder = new TextEncoder();
  let literal = "";
  const flush = (): void => { if (!literal) return; for (const byte of encoder.encode(literal)) out.push(byte); literal = ""; };
  for (let i = 0; i < payload.length; i += 1) {
    const char = payload[i]!;
    if (char === "%") {
      const pair = payload.slice(i + 1, i + 3);
      if (!/^[0-9a-fA-F]{2}$/.test(pair)) throw new ResourceServiceError("decode-failed", "data URL has malformed escape");
      flush(); out.push(Number.parseInt(pair, 16)); i += 2;
    } else {
      literal += char;
      if (literal.length >= 1024) flush();
    }
    if (out.length > maxBytes) throw new ResourceServiceError("too-large", "data URL exceeds byte limit");
  }
  flush();
  if (out.length > maxBytes) throw new ResourceServiceError("too-large", "data URL exceeds byte limit");
  return Uint8Array.from(out);
};

const decodeNostrReference = (raw: string): { eventId?: string; pubkey?: string } => {
  const decoded = decodeBech32(raw.slice("nostr:".length));
  if (!decoded) throw new ResourceServiceError("invalid-request", "nostr URI is not valid bech32");
  if (decoded.prefix === "note" && decoded.bytes.length === 32) return { eventId: bytesToHex(decoded.bytes) };
  if (decoded.prefix === "npub" && decoded.bytes.length === 32) return { pubkey: bytesToHex(decoded.bytes) };
  if (decoded.prefix === "nevent" || decoded.prefix === "nprofile") {
    const tlv = parseTlv(decoded.bytes);
    const special = tlv?.get(0)?.[0];
    if (!special || special.length !== 32) throw new ResourceServiceError("invalid-request", "TLV special field missing");
    return decoded.prefix === "nevent" ? { eventId: bytesToHex(special) } : { pubkey: bytesToHex(special) };
  }
  throw new ResourceServiceError("not-found", "Unsupported NIP-19 prefix");
};

const parseBlossomUri = (raw: string): { hash: string; ext: string; servers: string[]; size?: number; authors: string[] } => {
  if (raw.includes("#")) throw new ResourceServiceError("invalid-request", "blossom URI cannot carry a fragment");
  const rest = raw.slice("blossom:".length);
  const queryStart = rest.indexOf("?");
  const pathPart = queryStart === -1 ? rest : rest.slice(0, queryStart);
  const query = queryStart === -1 ? "" : rest.slice(queryStart + 1);
  const match = /^([0-9a-f]{64})\.([A-Za-z0-9]+)$/.exec(pathPart);
  if (!match) throw new ResourceServiceError("invalid-request", "blossom URI must be blossom:<sha256>.<ext>");
  const hash = match[1]!;
  const ext = match[2]!;
  const servers: string[] = [];
  const authors: string[] = [];
  let size: number | undefined;
  const params = new URLSearchParams(query);
  for (const value of params.getAll("xs")) {
    const candidate = value.trim();
    if (!candidate) continue;
    try {
      const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(candidate) ? candidate : "https://" + candidate;
      const url = new URL(withScheme);
      if (url.username || url.password || url.hash || url.search) continue;
      if (url.pathname !== "/" && url.pathname !== "") continue;
      if (url.protocol !== "https:" && !(url.protocol === "http:" && isLoopbackHostname(url.hostname))) continue;
      if (isBlockedHostname(url.hostname) && !isLoopbackHostname(url.hostname)) continue;
      servers.push(url.origin);
    } catch { /* ignore invalid hint */ }
  }
  for (const value of params.getAll("as")) if (/^[0-9a-f]{64}$/.test(value)) authors.push(value);
  const sizeRaw = params.get("sz");
  if (sizeRaw !== null) {
    if (!/^\d+$/.test(sizeRaw) || Number(sizeRaw) <= 0) throw new ResourceServiceError("invalid-request", "blossom sz hint must be a positive integer");
    size = Number(sizeRaw);
  }
  return { hash, ext, servers, authors, ...(size === undefined ? {} : { size }) };
};

const hasUnsafeSvg = (svg: string): boolean => {
  if (/<\s*(script|foreignObject|iframe|object|embed)\b/i.test(svg)) return true;
  if (/(?:href|xlink:href)\s*=\s*["']\s*(?:https?:|\/\/)/i.test(svg)) return true;
  if (/url\(\s*["']?\s*(?:https?:|\/\/)/i.test(svg)) return true;
  if (/@import/i.test(svg)) return true;
  if (/<!ENTITY/i.test(svg)) return true;
  return false;
};

const rasterizeSvg = async (bytes: Uint8Array, policy: ResourcePolicy, signal: AbortSignal): Promise<Uint8Array> => {
  const maxSvgBytes = policy.maxSvgBytes ?? DEFAULT_MAX_SVG_BYTES;
  if (bytes.length > maxSvgBytes) throw new ResourceServiceError("too-large", "SVG exceeds rasterization byte cap");
  let svg: string;
  try { svg = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
  catch { throw new ResourceServiceError("decode-failed", "SVG is not valid UTF-8"); }
  if (hasUnsafeSvg(svg)) throw new ResourceServiceError("decode-failed", "SVG references scripts or external resources");
  if (typeof Worker === "undefined" || typeof OffscreenCanvas === "undefined" || typeof createImageBitmap === "undefined") {
    throw new ResourceServiceError("decode-failed", "SVG rasterization is unavailable in this host");
  }
  const workerSource = [
    "self.onmessage = async (event) => {",
    "  try {",
    "    const blob = new Blob([event.data.svg], { type: 'image/svg+xml' });",
    "    const bitmap = await createImageBitmap(blob);",
    "    if (bitmap.width > 4096 || bitmap.height > 4096) throw new Error('SVG dimensions exceed limit');",
    "    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);",
    "    const ctx = canvas.getContext('2d');",
    "    if (!ctx) throw new Error('no canvas context');",
    "    ctx.drawImage(bitmap, 0, 0);",
    "    const out = await canvas.convertToBlob({ type: 'image/png' });",
    "    const buffer = await out.arrayBuffer();",
    "    self.postMessage({ ok: true, buffer }, [buffer]);",
    "  } catch (error) {",
    "    self.postMessage({ ok: false, message: error && error.message ? error.message : String(error) });",
    "  }",
    "};"
  ].join("\n");
  const workerUrl = URL.createObjectURL(new Blob([workerSource], { type: "text/javascript" }));
  const worker = new Worker(workerUrl);
  try {
    const result = await new Promise<Uint8Array>((resolve, reject) => {
      const timeoutMs = policy.svgTimeoutMs ?? DEFAULT_SVG_TIMEOUT_MS;
      const timer = setTimeout(() => reject(new ResourceServiceError("timeout", "SVG rasterization timed out")), timeoutMs);
      const onAbort = (): void => reject(new DOMException("Aborted", "AbortError"));
      signal.addEventListener("abort", onAbort, { once: true });
      const cleanup = (): void => { clearTimeout(timer); signal.removeEventListener("abort", onAbort); worker.terminate(); URL.revokeObjectURL(workerUrl); };
      worker.onmessage = (event: MessageEvent) => {
        const data = event.data as { ok?: boolean; buffer?: ArrayBuffer; message?: string };
        cleanup();
        if (!data?.ok || !(data.buffer instanceof ArrayBuffer)) {
          reject(new ResourceServiceError("decode-failed", data?.message ?? "SVG rasterization failed"));
          return;
        }
        resolve(new Uint8Array(data.buffer));
      };
      worker.onerror = () => { cleanup(); reject(new ResourceServiceError("decode-failed", "SVG rasterization failed")); };
      worker.postMessage({ svg });
    });
    if (result.length > (policy.maximumBytes ?? DEFAULT_MAX_BYTES)) throw new ResourceServiceError("too-large", "Rasterized SVG exceeds byte limit");
    return result;
  } catch (error) {
    worker.terminate();
    URL.revokeObjectURL(workerUrl);
    throw error;
  }
};

interface WindowState {
  timestamps: number[];
  inFlight: number;
  quotaUsed: number;
}

interface ResolvedBytes {
  readonly bytes: Uint8Array;
  readonly mime: string;
}

const readResponseBytes = async (response: Response, maximumBytes: number, signal: AbortSignal): Promise<Uint8Array> => {
  if (!response.ok || !response.body) {
    if (response.status === 404 || response.status === 410) throw new ResourceServiceError("not-found", "Resource not found");
    throw new ResourceServiceError("network-error", "Resource request failed");
  }
  const lengthHeader = response.headers.get("content-length");
  if (lengthHeader && /^\d+$/.test(lengthHeader) && Number(lengthHeader) > maximumBytes) {
    await response.body.cancel().catch(() => {});
    throw new ResourceServiceError("too-large", "Resource exceeds byte limit");
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      if (signal.aborted) { await reader.cancel().catch(() => {}); throw new DOMException("Aborted", "AbortError"); }
      const item = await reader.read();
      if (item.done) break;
      total += item.value.byteLength;
      if (total > maximumBytes) { await reader.cancel(); throw new ResourceServiceError("too-large", "Resource exceeds byte limit"); }
      chunks.push(item.value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return bytes;
};

const resolveNostr = async (raw: string, policy: ResourcePolicy): Promise<Uint8Array> => {
  if (!policy.resolveNostrEvent) throw new ResourceServiceError("unsupported-scheme", "nostr resource resolution unavailable");
  const reference = decodeNostrReference(raw);
  const resolved = await policy.resolveNostrEvent(reference);
  if (resolved === undefined || resolved === null) throw new ResourceServiceError("not-found", "No event found for nostr reference");
  if (resolved instanceof Uint8Array) return resolved;
  if (typeof resolved === "string") return new TextEncoder().encode(resolved);
  return new TextEncoder().encode(JSON.stringify(resolved));
};

const resolveHashtree = async (raw: string, policy: ResourcePolicy): Promise<Uint8Array> => {
  if (!policy.resolveHashtree) throw new ResourceServiceError("unsupported-scheme", "Hashtree resolution is unavailable");
  let reference: HashtreeReference;
  if (raw.startsWith("nhash1")) {
    const decoded = decodeNhash(raw);
    if (!decoded) throw new ResourceServiceError("invalid-request", "nhash failed bech32 or TLV validation");
    reference = { kind: "nhash", hash: decoded.hash, ...(decoded.key ? { key: decoded.key } : {}) };
  } else if (raw.startsWith("hashtree:")) {
    const decoded = decodeNhash(raw.slice("hashtree:".length));
    if (!decoded) throw new ResourceServiceError("invalid-request", "nhash failed bech32 or TLV validation");
    reference = { kind: "nhash", hash: decoded.hash, ...(decoded.key ? { key: decoded.key } : {}) };
  } else {
    reference = decodeHtreeUrl(raw);
  }
  const bytes = await policy.resolveHashtree(reference);
  if (!bytes) throw new ResourceServiceError("not-found", "Hashtree object not found");
  return bytes;
};

export function createPolicyFetch(policy: ResourcePolicy): (url: string, init: { method?: string; headers?: Record<string, string>; signal: AbortSignal; windowId?: string }) => Promise<Response> {
  const maximumBytes = policy.maximumBytes ?? DEFAULT_MAX_BYTES;
  const timeoutMs = policy.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const allowedMimeTypes = new Set(policy.allowedMimeTypes ?? DEFAULT_ALLOWED_MIME_TYPES);
  const maxInflight = policy.maxInflight ?? DEFAULT_MAX_INFLIGHT;
  const requestsPerMinute = policy.requestsPerMinute ?? DEFAULT_REQUESTS_PER_MINUTE;
  const quotaBytes = policy.quotaBytes ?? DEFAULT_QUOTA_BYTES;
  const maxRedirects = policy.maxRedirects ?? DEFAULT_MAX_REDIRECTS;
  const telemetry = policy.telemetry ?? NOOP_TELEMETRY;
  const windowStates = new Map<string, WindowState>();
  const singleFlight = new Map<string, Promise<ResolvedBytes>>();

  const stateFor = (windowId: string): WindowState => {
    let state = windowStates.get(windowId);
    if (!state) { state = { timestamps: [], inFlight: 0, quotaUsed: 0 }; windowStates.set(windowId, state); }
    return state;
  };
  const beginRequest = (windowId: string): WindowState => {
    const state = stateFor(windowId);
    const now = Date.now();
    state.timestamps = state.timestamps.filter((stamp) => now - stamp < 60_000);
    if (state.timestamps.length >= requestsPerMinute) throw new ResourceServiceError("quota-exceeded", "Resource request rate limit exceeded");
    if (state.inFlight >= maxInflight) throw new ResourceServiceError("quota-exceeded", "Resource in-flight limit exceeded");
    state.timestamps.push(now);
    state.inFlight += 1;
    return state;
  };

  const fetchHttpBytes = async (raw: string, init: { headers?: Record<string, string>; signal: AbortSignal }): Promise<Uint8Array> => {
    let current = validateHttpUrl(raw, policy);
    const headers = Object.fromEntries(Object.entries(init.headers ?? {}).filter(([name]) =>
      !["authorization", "cookie", "cookie2", "proxy-authorization"].includes(name.toLowerCase())
    ));
    for (let hop = 0; hop <= maxRedirects; hop += 1) {
      const response = await fetch(current, {
        method: "GET", headers, signal: init.signal, redirect: "manual", credentials: "omit", referrerPolicy: "no-referrer"
      });
      if (response.type === "opaqueredirect") {
        throw new ResourceServiceError("blocked-by-policy", "Resource redirect cannot be inspected under browser policy");
      }
      if (response.status === 301 || response.status === 302 || response.status === 303 || response.status === 307 || response.status === 308) {
        if (hop === maxRedirects) throw new ResourceServiceError("network-error", "Resource redirect limit exceeded");
        const location = response.headers.get("location");
        if (!location) throw new ResourceServiceError("network-error", "Resource redirect missing location");
        let next: URL;
        try { next = new URL(location, current); } catch { throw new ResourceServiceError("network-error", "Resource redirect is malformed"); }
        current = validateHttpUrl(next.href, policy);
        continue;
      }
      return readResponseBytes(response, maximumBytes, init.signal);
    }
    throw new ResourceServiceError("network-error", "Resource redirect limit exceeded");
  };

  const resolveBlossom = async (raw: string, init: { signal: AbortSignal }): Promise<ResolvedBytes> => {
    const parsed = parseBlossomUri(raw);
    const servers: string[] = [];
    for (const server of [...parsed.servers, ...(policy.getBlossomServers?.() ?? [])]) {
      try {
        const url = new URL(server);
        if (url.protocol !== "https:" && !(url.protocol === "http:" && policy.allowHttpLocalhost === true && isLoopbackHostname(url.hostname))) continue;
        if (isBlockedHostname(url.hostname) && url.protocol === "https:") continue;
        servers.push(url.origin);
      } catch { /* skip bad configured server */ }
    }
    const unique = [...new Set(servers)];
    if (unique.length === 0) throw new ResourceServiceError("network-error", "No Blossom server available");
    let lastError: unknown;
    for (const server of unique) {
      const blobUrl = server + "/" + parsed.hash + "." + parsed.ext;
      try {
        const bytes = await fetchHttpBytes(blobUrl, { signal: init.signal });
        const digest = await sha256Hex(bytes);
        if (digest !== parsed.hash) throw new ResourceServiceError("decode-failed", "Blossom SHA-256 mismatch");
        if (parsed.size !== undefined && bytes.length !== parsed.size) throw new ResourceServiceError("decode-failed", "Blossom size mismatch");
        return finalizeBytes(bytes, policy, init.signal);
      } catch (error) {
        if (error instanceof ResourceServiceError && (error.code === "decode-failed" || error.code === "too-large" || error.code === "timeout")) throw error;
        lastError = error;
      }
    }
    if (lastError instanceof ResourceServiceError) throw lastError;
    throw new ResourceServiceError("not-found", "Blossom blob not found");
  };

  const finalizeBytes = async (bytes: Uint8Array, policyValue: ResourcePolicy, signal: AbortSignal): Promise<ResolvedBytes> => {
    if (bytes.length > maximumBytes) throw new ResourceServiceError("too-large", "Resource exceeds byte limit");
    let mime = sniffMime(bytes);
    let output = bytes;
    if (mime === "image/svg+xml") {
      output = await rasterizeSvg(bytes, policyValue, signal);
      mime = "image/png";
    }
    if (!allowedMimeTypes.has(mime)) throw new ResourceServiceError("decode-failed", "Resource media type denied");
    return { bytes: output, mime };
  };

  const resolveUncached = async (url: string, init: { headers?: Record<string, string>; signal: AbortSignal }, requestSignal: AbortSignal): Promise<ResolvedBytes> => {
    if (typeof url !== "string" || url.length === 0) throw new ResourceServiceError("invalid-request", "url must be a non-empty string");
    if (url.startsWith("nhash1") || url.startsWith("hashtree:") || url.startsWith("htree://")) {
      const bytes = await resolveHashtree(url, policy);
      return finalizeBytes(bytes, policy, requestSignal);
    }
    if (url.startsWith("data:")) {
      const bytes = decodeDataUrl(url, maximumBytes);
      return finalizeBytes(bytes, policy, requestSignal);
    }
    if (url.startsWith("blossom:")) return resolveBlossom(url, { signal: requestSignal });
    if (url.startsWith("nostr:")) {
      const bytes = await resolveNostr(url, policy);
      return finalizeBytes(bytes, policy, requestSignal);
    }
    let parsed: URL;
    try { parsed = new URL(url); } catch { throw new ResourceServiceError("invalid-request", "Invalid resource URL"); }
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") throw new ResourceServiceError("unsupported-scheme", "Resource URL scheme denied");
    const bytes = await fetchHttpBytes(url, init);
    return finalizeBytes(bytes, policy, requestSignal);
  };

  return async (raw, init) => {
    const windowId = init.windowId ?? "global";
    const state = beginRequest(windowId);
    const controller = new AbortController();
    let timedOut = false;
    const onCallerAbort = (): void => controller.abort();
    if (init.signal.aborted) controller.abort();
    else init.signal.addEventListener("abort", onCallerAbort, { once: true });
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
    const flightKey = windowId + "\u0000" + raw;
    try {
      let pending = singleFlight.get(flightKey);
      if (!pending) {
        pending = resolveUncached(raw, { ...(init.headers ? { headers: init.headers } : {}), signal: controller.signal }, controller.signal);
        singleFlight.set(flightKey, pending);
      }
      let resolved: ResolvedBytes;
      try {
        resolved = await pending;
      } finally {
        if (singleFlight.get(flightKey) === pending) singleFlight.delete(flightKey);
      }
      if (controller.signal.aborted) {
        if (timedOut) throw new ResourceServiceError("timeout", "Resource request timed out");
        throw new DOMException("Aborted", "AbortError");
      }
      if (state.quotaUsed + resolved.bytes.length > quotaBytes) {
        throw new ResourceServiceError("quota-exceeded", "Resource blob quota exceeded");
      }
      state.quotaUsed += resolved.bytes.length;
      telemetry.record("resource.bytes", resolved.bytes.length, { mime: resolved.mime });
      return new Response(resolved.bytes as unknown as BodyInit, {
        status: 200,
        headers: { "Content-Type": resolved.mime, "Content-Length": String(resolved.bytes.length) }
      });
    } catch (error) {
      if (error instanceof ResourceServiceError) {
        if (error.code !== "timeout" && timedOut) {
          telemetry.record("resource.timeout", 1);
          const timeoutError = new ResourceServiceError("timeout", "Resource request timed out");
          telemetry.record("resource.denied", 1, { reason: timeoutError.code });
          throw timeoutError;
        }
        telemetry.record("resource.denied", 1, { reason: error.code });
        throw error;
      }
      if (timedOut) {
        telemetry.record("resource.timeout", 1);
        throw new ResourceServiceError("timeout", "Resource request timed out");
      }
      if (controller.signal.aborted || (error instanceof Error && error.name === "AbortError")) {
        throw error;
      }
      telemetry.record("resource.denied", 1, { reason: "network-error" });
      throw new ResourceServiceError("network-error", "Resource request failed");
    } finally {
      clearTimeout(timer);
      init.signal.removeEventListener("abort", onCallerAbort);
      state.inFlight -= 1;
    }
  };
}

function resourceInfoFor(policy: ResourcePolicy): ResourceInfo {
  return {
    schemes: [
      { scheme: "data", enabled: true },
      { scheme: "https", enabled: true },
      { scheme: "http", enabled: policy.allowHttpLocalhost === true },
      { scheme: "blossom", enabled: true },
      { scheme: "htree", enabled: policy.resolveHashtree !== undefined },
      { scheme: "hashtree", enabled: policy.resolveHashtree !== undefined },
      { scheme: "nostr", enabled: policy.resolveNostrEvent !== undefined }
    ],
    maxBytes: policy.maximumBytes ?? DEFAULT_MAX_BYTES,
    maxUrls: policy.maxUrls ?? DEFAULT_MAX_URLS
  };
}

export function registerResourceService(runtime: Runtime, policy: ResourcePolicy): void {
  const service: ResourceService = createResourceService({
    fetch: createPolicyFetch(policy),
    resourceInfo: () => resourceInfoFor(policy)
  });
  // @kehto/services pre-parses every URL with new URL(); the spec's bare nhash1...
  // alias is not URL-parseable, so route it through hashtree: and restore reported URLs.
  const handler: ResourceService = {
    ...service,
    handleMessage(windowId, message, send) {
      const record = message as unknown as Record<string, unknown>;
      if (record.type === "resource.bytes" && typeof record.url === "string" && record.url.startsWith("nhash1")) {
        service.handleMessage(windowId, {
          ...record,
          url: rewriteBareNhash(record.url)
        } as unknown as NappletMessage, send);
        return;
      }
      if (record.type === "resource.bytesMany" && Array.isArray(record.urls)) {
        const originalUrls = record.urls;
        const rewritten = originalUrls.map((url) => typeof url === "string" ? rewriteBareNhash(url) : url);
        if (rewritten.some((url, index) => url !== originalUrls[index])) {
          service.handleMessage(windowId, {
            ...record,
            urls: rewritten
          } as unknown as NappletMessage, (reply) => {
            const replyRecord = reply as unknown as Record<string, unknown>;
            if (replyRecord.type === "resource.bytesMany.result" && Array.isArray(replyRecord.items)) {
              const items = (replyRecord.items as Array<Record<string, unknown>>).map((item, index) => {
                const original = originalUrls[index];
                return typeof item.url === "string" && typeof original === "string"
                  ? { ...item, url: original }
                  : item;
              });
              send({ ...replyRecord, items } as unknown as NappletMessage);
              return;
            }
            send(reply);
          });
          return;
        }
      }
      service.handleMessage(windowId, message, send);
    }
  };
  runtime.registerService("resource", handler);
}
