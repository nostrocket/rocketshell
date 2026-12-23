import type { Runtime } from "@kehto/runtime";
import { createHttpUploader, createUploadService } from "@kehto/services";
import type { UploadInfo, UploadRailInfo, UploadRequest, UploadResult, UploadStatus, Uploader, UploaderContext } from "@kehto/services";
import type { EventTemplate, NostrEvent } from "applesauce-core/helpers/event";

export const DEFAULT_UPLOAD_MAX_BYTES = 64 * 1024 * 1024;
export const DEFAULT_UPLOAD_QUOTA_BYTES = 50 * 1024 * 1024;
export const DEFAULT_UPLOAD_RATE_PER_MINUTE = 10;
export const DEFAULT_UPLOAD_MIME_TYPES = [
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/avif",
  "video/mp4",
  "video/webm",
  "video/quicktime",
  "audio/mpeg",
  "audio/ogg",
  "audio/wav",
  "audio/mp4",
  "audio/webm",
  "application/pdf",
  "text/plain"
] as const;

/** Host policy applied to every upload request from a napplet. */
export interface UploadPolicy {
  /** Rails this napplet may use. Omitted request rail selects from this list. */
  readonly allowedRails?: readonly string[];
  /** Maximum accepted upload size in bytes. */
  readonly maxBytes?: number;
  /** Exact normalized MIME types this napplet may upload. */
  readonly mimeTypes?: readonly string[];
  /** Maximum upload attempts per scope in a rolling minute. */
  readonly maxUploadsPerMinute?: number;
  /** Maximum total uploaded bytes per scope for this shell session. */
  readonly quotaBytes?: number;
  /** Remove EXIF/text metadata from supported image formats before upload. */
  readonly stripMetadata?: boolean;
}

export interface UploadIdentity {
  readonly title?: string;
  readonly catalogId?: string;
  readonly artifactHash?: string;
  readonly author?: string;
}

export interface UploadConsentContext {
  readonly windowId: string;
  readonly rail: string;
  readonly destination: string;
  readonly server: string;
  readonly mimeType: string;
  readonly size: number;
  readonly filename?: string;
  readonly requester?: UploadIdentity;
  readonly metadataFound: boolean;
  readonly metadataStripped: boolean;
  readonly stripMetadataPolicy: boolean;
  readonly preview?: { readonly mimeType: string; readonly bytes?: Uint8Array; readonly text?: string };
}

export type UploadConsentChoice = "allow" | "allow-napplet" | "deny";

export interface UploadAllowanceStore {
  has(scope: string): boolean;
  allow(scope: string): void;
}

export interface UploadHostOptions {
  readonly blossomServers: readonly string[];
  readonly signEvent: (template: EventTemplate) => Promise<NostrEvent>;
  /** Active signing identity; required by the runtime plan/authorize upload path. */
  readonly getSigningPubkey?: () => string | undefined | Promise<string | undefined>;
  readonly fetch?: typeof fetch;
  readonly maxBytes?: number;
  readonly policy?: UploadPolicy;
  readonly resolvePolicy?: (windowId: string) => UploadPolicy | undefined | Promise<UploadPolicy | undefined>;
  readonly getIdentity?: (windowId: string) => UploadIdentity | undefined | Promise<UploadIdentity | undefined>;
  readonly scopeKey?: (windowId: string) => string;
  readonly requestConsent?: (context: UploadConsentContext) => UploadConsentChoice | Promise<UploadConsentChoice>;
  readonly allowanceStore?: UploadAllowanceStore;
  /** Presentation-only callback after an upload attempt settles. */
  readonly onUploadResult?: (result: UploadResult) => void;
  readonly now?: () => number;
}

const normalizeServer = (raw: string): string => {
  const url = new URL(raw);
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) throw new TypeError("Blossom server scheme forbidden");
  url.username = ""; url.password = ""; url.hash = ""; url.search = "";
  return url.href.replace(/\/$/, "");
};

export function createUploadAllowanceStore(storage: Pick<Storage, "getItem" | "setItem">, key = "platform:upload-allowances:v1"): UploadAllowanceStore {
  const read = (): string[] => {
    try {
      const parsed: unknown = JSON.parse(storage.getItem(key) ?? "[]");
      return Array.isArray(parsed) ? parsed.filter((entry): entry is string => typeof entry === "string") : [];
    } catch { return []; }
  };
  return {
    has(scope) { return read().includes(scope); },
    allow(scope) {
      const current = read();
      if (current.includes(scope)) return;
      try { storage.setItem(key, JSON.stringify([...current, scope])); } catch { /* storage unavailable */ }
    }
  };
}

const normalizeMime = (value: string | undefined): string | undefined => {
  if (typeof value !== "string") return undefined;
  const normalized = value.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  return normalized.length > 0 ? normalized : undefined;
};

const sniffMime = (bytes: Uint8Array): string | undefined => {
  const starts = (prefix: readonly number[], offset = 0): boolean => prefix.every((byte, index) => bytes[offset + index] === byte);
  if (starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (starts([0xff, 0xd8, 0xff])) return "image/jpeg";
  if (bytes.length >= 6 && String.fromCharCode(...bytes.subarray(0, 4)) === "GIF8") return "image/gif";
  if (bytes.length >= 12 && String.fromCharCode(...bytes.subarray(0, 4)) === "RIFF") {
    const form = String.fromCharCode(...bytes.subarray(8, 12));
    if (form === "WEBP") return "image/webp";
    if (form === "WAVE") return "audio/wav";
  }
  if (starts([0x25, 0x50, 0x44, 0x46, 0x2d])) return "application/pdf";
  if (starts([0x1a, 0x45, 0xdf, 0xa3])) return "video/webm";
  if (bytes.length >= 12 && String.fromCharCode(...bytes.subarray(4, 8)) === "ftyp") return "video/mp4";
  if (starts([0x4f, 0x67, 0x67, 0x53])) return "audio/ogg";
  if (starts([0x49, 0x44, 0x33]) || starts([0xff, 0xfb])) return "audio/mpeg";
  return undefined;
};

const readBytes = async (data: ArrayBuffer | Blob): Promise<Uint8Array> =>
  data instanceof Blob ? new Uint8Array(await data.arrayBuffer()) : new Uint8Array(data.slice(0));

const removeJpegMetadata = (bytes: Uint8Array): { bytes: Uint8Array; found: boolean } => {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return { bytes, found: false };
  const output: Uint8Array[] = [bytes.subarray(0, 2)];
  let offset = 2;
  let found = false;
  while (offset < bytes.length) {
    const markerStart = offset;
    if (bytes[offset] !== 0xff) { output.push(bytes.subarray(markerStart)); break; }
    while (offset < bytes.length && bytes[offset] === 0xff) offset += 1;
    if (offset >= bytes.length) { output.push(bytes.subarray(markerStart)); break; }
    const marker = bytes[offset]!;
    offset += 1;
    if (marker === 0xd9 || marker === 0xda) { output.push(bytes.subarray(markerStart)); break; }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { output.push(bytes.subarray(markerStart, offset)); continue; }
    if (offset + 2 > bytes.length) { output.push(bytes.subarray(markerStart)); break; }
    const length = (bytes[offset]! << 8) | bytes[offset + 1]!;
    if (length < 2 || offset + length > bytes.length) { output.push(bytes.subarray(markerStart)); break; }
    const end = offset + length;
    // JPEG APP1 (EXIF/XMP), APP13 (IPTC) and COM segments can leak location/device metadata.
    if (marker === 0xe1 || marker === 0xed || marker === 0xfe) { found = true; offset = end; continue; }
    output.push(bytes.subarray(markerStart, end));
    offset = end;
  }
  return { bytes: found ? concatBytes(output, bytes.length) : bytes, found };
};

const removePngMetadata = (bytes: Uint8Array): { bytes: Uint8Array; found: boolean } => {
  if (bytes.length < 8) return { bytes, found: false };
  const output: Uint8Array[] = [bytes.subarray(0, 8)];
  let offset = 8;
  let found = false;
  while (offset + 8 <= bytes.length) {
    const length = ((bytes[offset]! << 24) | (bytes[offset + 1]! << 16) | (bytes[offset + 2]! << 8) | bytes[offset + 3]!) >>> 0;
    const total = 12 + length;
    if (offset + total > bytes.length) { output.push(bytes.subarray(offset)); offset = bytes.length; break; }
    const type = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8));
    if (type === "tEXt" || type === "zTXt" || type === "iTXt" || type === "eXIf") { found = true; }
    else output.push(bytes.subarray(offset, offset + total));
    offset += total;
  }
  if (offset < bytes.length) output.push(bytes.subarray(offset));
  return { bytes: found ? concatBytes(output, bytes.length) : bytes, found };
};

const removeWebpMetadata = (bytes: Uint8Array): { bytes: Uint8Array; found: boolean } => {
  if (bytes.length < 12) return { bytes, found: false };
  if (String.fromCharCode(...bytes.subarray(0, 4)) !== "RIFF" || String.fromCharCode(...bytes.subarray(8, 12)) !== "WEBP") return { bytes, found: false };
  const output: Uint8Array[] = [bytes.subarray(0, 12)];
  let offset = 12;
  let found = false;
  let keptBytes = 12;
  while (offset + 8 <= bytes.length) {
    const type = String.fromCharCode(...bytes.subarray(offset, offset + 4));
    const size = (bytes[offset + 4]! | (bytes[offset + 5]! << 8) | (bytes[offset + 6]! << 16) | (bytes[offset + 7]! << 24)) >>> 0;
    const total = 8 + size + (size % 2);
    if (offset + total > bytes.length) { output.push(bytes.subarray(offset)); keptBytes += bytes.length - offset; offset = bytes.length; break; }
    if (type === "EXIF" || type === "XMP ") { found = true; }
    else {
      const chunk = bytes.subarray(offset, offset + total);
      output.push(chunk);
      keptBytes += chunk.length;
    }
    offset += total;
  }
  if (offset < bytes.length) { output.push(bytes.subarray(offset)); keptBytes += bytes.length - offset; }
  if (!found) return { bytes, found: false };
  const merged = concatBytes(output, keptBytes);
  const riffSize = merged.length - 8;
  merged[4] = riffSize & 0xff;
  merged[5] = (riffSize >>> 8) & 0xff;
  merged[6] = (riffSize >>> 16) & 0xff;
  merged[7] = (riffSize >>> 24) & 0xff;
  return { bytes: merged, found: true };
};

const concatBytes = (chunks: readonly Uint8Array[], max: number): Uint8Array => {
  const output = new Uint8Array(max);
  let offset = 0;
  for (const chunk of chunks) { output.set(chunk, offset); offset += chunk.length; }
  return output.subarray(0, offset);
};

const stripMetadata = (bytes: Uint8Array, mimeType: string): { bytes: Uint8Array; found: boolean } => {
  if (mimeType === "image/jpeg") return removeJpegMetadata(bytes);
  if (mimeType === "image/png") return removePngMetadata(bytes);
  if (mimeType === "image/webp") return removeWebpMetadata(bytes);
  return { bytes, found: false };
};

interface ResolvedPolicy {
  readonly allowedRails: readonly string[];
  readonly maxBytes: number;
  readonly mimeTypes: readonly string[];
  readonly maxUploadsPerMinute: number;
  readonly quotaBytes: number;
  readonly stripMetadata: boolean;
}

const resolvePolicy = (base: ResolvedPolicy, patch: UploadPolicy | undefined): ResolvedPolicy => ({
  allowedRails: patch?.allowedRails ?? base.allowedRails,
  maxBytes: patch?.maxBytes ?? base.maxBytes,
  mimeTypes: patch?.mimeTypes ?? base.mimeTypes,
  maxUploadsPerMinute: patch?.maxUploadsPerMinute ?? base.maxUploadsPerMinute,
  quotaBytes: patch?.quotaBytes ?? base.quotaBytes,
  stripMetadata: patch?.stripMetadata ?? base.stripMetadata
});

const normalizeUploadError = (error: string | undefined, status: string): string => {
  if (status === "cancelled") return "user cancelled";
  const lower = (error ?? "").toLowerCase();
  if (lower.includes("user cancelled")) return "user cancelled";
  if (lower.includes("server rejected") || lower.includes("http ")) return "server rejected";
  if (lower.includes("unsupported rail")) return "unsupported rail";
  if (lower.includes("policy denied")) return "policy denied";
  if (lower.includes("no server configured")) return "no server configured";
  if (lower.includes("file too large")) return "file too large";
  if (lower.includes("unsupported media type")) return "unsupported media type";
  if (lower.includes("quota exceeded")) return "quota exceeded";
  return "upload failed";
};

export interface UploadServiceRegistration {
  /** Re-registers the service against a new server list, e.g. after the settings panel edits it. */
  update(blossomServers: readonly string[]): void;
  /** The server list currently backing the service. */
  servers(): readonly string[];
}

export function registerUploadService(runtime: Runtime, options: UploadHostOptions): UploadServiceRegistration {
  let current: string[] = [];
  const basePolicy = resolvePolicy({
    allowedRails: ["blossom"],
    maxBytes: options.maxBytes ?? DEFAULT_UPLOAD_MAX_BYTES,
    mimeTypes: DEFAULT_UPLOAD_MIME_TYPES,
    maxUploadsPerMinute: DEFAULT_UPLOAD_RATE_PER_MINUTE,
    quotaBytes: DEFAULT_UPLOAD_QUOTA_BYTES,
    stripMetadata: true
  }, options.policy);
  const now = options.now ?? (() => Date.now());
  const allowances = options.allowanceStore ?? (() => {
    const granted = new Set<string>();
    return { has: (scope: string) => granted.has(scope), allow: (scope: string) => { granted.add(scope); } };
  })();
  const attempts = new Map<string, number[]>();
  const usedBytes = new Map<string, number>();
  const scopeFor = (windowId: string): string => options.scopeKey?.(windowId) ?? windowId;

  const policyFor = async (windowId: string): Promise<ResolvedPolicy> =>
    resolvePolicy(basePolicy, options.resolvePolicy ? await options.resolvePolicy(windowId) : undefined);

  const checkQuota = (scope: string, size: number, policy: ResolvedPolicy): void => {
    const timestamp = now();
    const recent = (attempts.get(scope) ?? []).filter((at) => timestamp - at < 60_000);
    if (recent.length >= policy.maxUploadsPerMinute) throw new Error("quota exceeded");
    const total = (usedBytes.get(scope) ?? 0) + size;
    if (total > policy.quotaBytes) throw new Error("quota exceeded");
    recent.push(timestamp);
    attempts.set(scope, recent);
    usedBytes.set(scope, total);
  };

  const register = (blossomServers: readonly string[]): void => {
    const servers = [...new Set(blossomServers.map(normalizeServer))];
    current = servers;
    const inner: Uploader = createHttpUploader({
      rails: { blossom: { servers } }, defaultRail: "blossom",
      signEvent: options.signEvent,
      ...(options.fetch ? { fetch: options.fetch } : {})
    });

    const selectRail = (request: UploadRequest, policy: ResolvedPolicy): string => {
      const rail = request.rail;
      if (rail !== undefined) {
        if (rail !== "blossom" && rail !== "nip96") throw new Error("unsupported rail");
        if (!policy.allowedRails.includes(rail)) throw new Error("policy denied");
        if (rail === "blossom" && servers.length === 0) throw new Error("no server configured");
        if (rail === "nip96") throw new Error("no server configured");
        return rail;
      }
      const configured = ["blossom"].filter((candidate) => candidate === "blossom" ? servers.length > 0 : false);
      if (configured.length === 0) throw new Error("no server configured");
      const allowed = configured.filter((candidate) => policy.allowedRails.includes(candidate));
      if (allowed.length === 0) throw new Error("policy denied");
      return allowed[0]!;
    };

    const prepareUpload = async (
      request: UploadRequest,
      windowId: string,
      ctx: UploaderContext,
      policy: ResolvedPolicy
    ): Promise<{ request: UploadRequest; rail: string; server: string; destination: string; mimeType: string }> => {
      const rail = selectRail(request, policy);
      const bytesForType = request.mimeType || (request.data instanceof Blob ? request.data.type : "");
      const rawBytes = await readBytes(request.data);
      const mimeType = normalizeMime(bytesForType) ?? sniffMime(rawBytes) ?? "application/octet-stream";
      if (!policy.mimeTypes.includes(mimeType)) throw new Error("unsupported media type");
      const size = request.data instanceof Blob ? request.data.size : request.data.byteLength;
      if (size > policy.maxBytes) throw new Error("file too large");
      const scope = scopeFor(windowId);
      const server = servers[0] ?? "";
      const destination = server ? server.replace(/\/$/, "") + "/upload" : "";
      const inspected = stripMetadata(rawBytes, mimeType);
      const metadataStripped = inspected.found && policy.stripMetadata;
      const uploadBytes = metadataStripped ? inspected.bytes : rawBytes;
      const requester = options.getIdentity ? await options.getIdentity(windowId) : undefined;
      const needsConsent = !allowances.has(scope);
      if (needsConsent && options.requestConsent) {
        const preview = mimeType.startsWith("image/") && uploadBytes.length <= 512 * 1024
          ? { mimeType, bytes: uploadBytes.subarray(0, 512 * 1024) }
          : mimeType.startsWith("text/") && uploadBytes.length <= 4096
            ? { mimeType, text: new TextDecoder().decode(uploadBytes) }
            : mimeType.startsWith("text/")
              ? { mimeType, text: new TextDecoder().decode(uploadBytes.subarray(0, 4096)) + "…" }
              : undefined;
        const choice = await options.requestConsent({
          windowId, rail, destination, server: server || "(not configured)", mimeType, size,
          ...(request.filename === undefined ? {} : { filename: request.filename }),
          ...(requester === undefined ? {} : { requester }),
          metadataFound: inspected.found, metadataStripped,
          stripMetadataPolicy: policy.stripMetadata,
          ...(preview === undefined ? {} : { preview })
        });
        if (choice === "deny") throw new Error("user cancelled");
        if (choice === "allow-napplet") allowances.allow(scope);
      }
      checkQuota(scope, size, policy);
      const data = metadataStripped || mimeType !== normalizeMime(bytesForType)
        ? new Blob([uploadBytes.slice()], { type: mimeType })
        : request.data;
      const prepared: UploadRequest = {
        ...request,
        rail,
        data,
        mimeType,
        ...(request.metadata === undefined ? {} : { metadata: request.metadata })
      };
      return { request: prepared, rail, server, destination, mimeType };
    };

    const wrapResult = (result: UploadResult, rail: string): UploadResult => {
      const wrapped: UploadResult = result.ok ? { ...result, rail } : {
        ...result,
        rail,
        status: result.status === "cancelled" ? "cancelled" : result.status,
        error: normalizeUploadError(result.error, result.status)
      };
      try { options.onUploadResult?.(wrapped); } catch { /* UI reporting must not fail uploads */ }
      return wrapped;
    };

    const uploader: Uploader = {
      async planUpload(request, ctx) {
        const policy = await policyFor(ctx.windowId);
        const rail = selectRail(request, policy);
        const mimeType = normalizeMime(request.mimeType) ?? normalizeMime(request.data instanceof Blob ? request.data.type : undefined);
        if (mimeType && !policy.mimeTypes.includes(mimeType)) throw new Error("unsupported media type");
        const size = request.data instanceof Blob ? request.data.size : request.data.byteLength;
        if (size > policy.maxBytes) throw new Error("file too large");
        const innerPlan = await inner.planUpload?.({ ...request, rail }, ctx);
        if (!innerPlan) throw new Error("upload failed");
        const signingPubkey = await options.getSigningPubkey?.();
        return {
          ...innerPlan,
          rail,
          ...(signingPubkey ? { signingPubkey } : {}),
          execute: async (signal) => {
            if (signal.aborted) {
              return { ok: false, uploadId: ctx.uploadId, status: "cancelled", rail, error: "user cancelled" };
            }
            const prepared = await prepareUpload(request, ctx.windowId, ctx, policy);
            const abort = (): void => { inner.cancel?.(ctx.uploadId); };
            signal.addEventListener("abort", abort, { once: true });
            try {
              const result = await inner.upload(prepared.request, ctx);
              return wrapResult(result, prepared.rail);
            } finally {
              signal.removeEventListener("abort", abort);
            }
          }
        };
      },
      async upload(request, ctx) {
        const policy = await policyFor(ctx.windowId);
        const prepared = await prepareUpload(request, ctx.windowId, ctx, policy);
        const result = await inner.upload(prepared.request, ctx);
        return wrapResult(result, prepared.rail);
      },
      async status(uploadId): Promise<UploadStatus | undefined> {
        return inner.status?.(uploadId);
      },
      cancel(uploadId) { inner.cancel?.(uploadId); }
    };

    const uploadInfo = async ({ windowId }: { windowId: string }): Promise<UploadInfo> => {
      const policy = await policyFor(windowId);
      const rails: UploadRailInfo[] = [{
        rail: "blossom",
        enabled: servers.length > 0 && policy.allowedRails.includes("blossom"),
        returns: ["url", "sha256", "size", "mimeType", "nip94"]
      }];
      return { rails, maxBytes: policy.maxBytes, mimeTypes: [...policy.mimeTypes] };
    };
    runtime.registerService("upload", createUploadService({ uploader, uploadInfo }));
  };

  register(options.blossomServers);
  return { update: register, servers: () => current };
}
