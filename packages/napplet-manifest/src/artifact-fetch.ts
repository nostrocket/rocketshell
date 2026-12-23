import { ArtifactFetchError, ArtifactVerificationError } from "./errors.js";
import { verifyArtifactBytes } from "./artifact.js";
import { isSha256Hex } from "./hashing.js";
import { parseArtifactServer } from "./servers.js";
import type { NappletManifest } from "./types.js";

export const DEFAULT_MAX_ARTIFACT_BYTES = 100 * 1024 * 1024;

export type ArtifactFetchProgress =
  | { readonly type: "attempt"; readonly server: string; readonly reason: "network-error" | "http-error" | "oversized" | "hash-mismatch"; readonly httpStatus?: number }
  | { readonly type: "downloaded"; readonly server: string }
  | { readonly type: "verified"; readonly server: string };

export interface FetchArtifactOptions {
  readonly allowLocalhostHttp?: boolean;
  /** Shell-configured Blossom servers tried after manifest hints (or when hints are absent). */
  readonly fallbackServers?: readonly string[];
  readonly maxBytes?: number;
  readonly fetchImpl?: typeof fetch;
  readonly signal?: AbortSignal;
  /** Presentation-only callback for reporting real attempt/verification progress. */
  readonly onProgress?: (progress: ArtifactFetchProgress) => void;
}

export interface VerifiedArtifact {
  readonly bytes: Uint8Array;
  readonly artifactHash: string;
  readonly server: string;
}

async function readResponseBytes(response: Response, maxBytes: number): Promise<Uint8Array | undefined> {
  const header = response.headers?.get?.("content-length");
  if (header !== null && header !== undefined) {
    const declared = Number(header);
    if (Number.isFinite(declared) && declared > maxBytes) {
      try {
        await response.body?.cancel();
      } catch {
        // Ignore cancellation failures for a rejected response.
      }
      return undefined;
    }
  }
  const body = response.body;
  if (body !== null && body !== undefined && typeof body.getReader === "function") {
    const reader = body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      for (;;) {
        const result = await reader.read();
        if (result.done) break;
        const value = result.value;
        if (value === undefined) continue;
        const chunk = value instanceof Uint8Array ? value : new Uint8Array(value);
        total += chunk.byteLength;
        if (total > maxBytes) {
          try {
            await reader.cancel();
          } catch {
            // Ignore cancellation failures for an oversized response.
          }
          return undefined;
        }
        chunks.push(chunk);
      }
    } catch {
      try {
        await reader.cancel();
      } catch {
        // Ignore cancellation failures for a failed read.
      }
      return undefined;
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return bytes;
  }
  if (typeof response.arrayBuffer === "function") {
    let buffer: ArrayBuffer;
    try {
      buffer = await response.arrayBuffer();
    } catch {
      return undefined;
    }
    const bytes = new Uint8Array(buffer);
    if (bytes.byteLength > maxBytes) return undefined;
    return bytes;
  }
  return undefined;
}

export async function fetchVerifiedArtifact(manifest: NappletManifest, options: FetchArtifactOptions = {}): Promise<VerifiedArtifact> {
  if (!isSha256Hex(manifest.artifactHash)) {
    throw new ArtifactVerificationError("Manifest artifact hash must be 64 lowercase hexadecimal characters");
  }
  const candidates = [...manifest.servers, ...(options.fallbackServers ?? [])];
  if (candidates.length === 0) {
    throw new ArtifactFetchError("no-servers", "Napplet manifest declares no Blossom server hints and no fallback artifact servers are configured");
  }
  const serverOptions = options.allowLocalhostHttp === true ? { allowLocalhostHttp: true } : {};
  const parsedServers: string[] = [];
  for (const raw of candidates) {
    try {
      const parsed = parseArtifactServer(raw, serverOptions);
      if (!parsedServers.includes(parsed)) parsedServers.push(parsed);
    } catch {
      // Invalid server hints are skipped; another valid hint may still succeed.
    }
  }
  if (parsedServers.length === 0) {
    throw new ArtifactFetchError("invalid-server", "Napplet manifest and configured fallback have no usable Blossom server origin");
  }
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_ARTIFACT_BYTES;
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) {
    throw new RangeError("maxBytes must be a positive safe integer");
  }
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== "function") {
    throw new ArtifactFetchError("verified-artifact-unavailable", "Fetch API is unavailable for verified artifact download");
  }
  const init: RequestInit = {
    method: "GET",
    // BUD-01 GET /<sha256> permits a 3xx redirect to a blob URL carrying the same hash
    // (for example a CDN); the SHA-256 verification below authenticates the final bytes.
    redirect: "follow",
    credentials: "omit",
    referrerPolicy: "no-referrer",
    ...(options.signal !== undefined ? { signal: options.signal } : {}),
  };
  for (const server of parsedServers) {
    if (options.signal?.aborted) break;
    let response: Response;
    try {
      response = await fetchImpl(server + "/" + manifest.artifactHash, init);
    } catch {
      options.onProgress?.({ type: "attempt", server, reason: "network-error" });
      continue;
    }
    if (!response.ok) {
      try {
        await response.body?.cancel();
      } catch {
        // Ignore cancellation failures for a rejected response.
      }
      options.onProgress?.({ type: "attempt", server, reason: "http-error", httpStatus: response.status });
      continue;
    }
    const bytes = await readResponseBytes(response, maxBytes);
    if (bytes === undefined) {
      options.onProgress?.({ type: "attempt", server, reason: "oversized" });
      continue;
    }
    options.onProgress?.({ type: "downloaded", server });
    try {
      await verifyArtifactBytes(manifest, bytes);
    } catch {
      options.onProgress?.({ type: "attempt", server, reason: "hash-mismatch" });
      continue;
    }
    options.onProgress?.({ type: "verified", server });
    return { bytes, artifactHash: manifest.artifactHash, server };
  }
  throw new ArtifactFetchError("verified-artifact-unavailable", "No Blossom server provided bytes matching the manifest artifact hash");
}
