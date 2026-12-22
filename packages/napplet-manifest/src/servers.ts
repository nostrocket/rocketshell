import { ArtifactFetchError } from "./errors.js";

export interface ArtifactServerOptions {
  readonly allowLocalhostHttp?: boolean;
}

function isLoopbackHostname(hostname: string): boolean {
  const normalized = hostname.toLowerCase().replace(/^\[/, "").replace(/\]$/, "");
  return normalized === "localhost" || normalized === "127.0.0.1" || normalized === "::1";
}

/**
 * Normalize a Blossom server origin. Manifest server hints are HTTPS-only
 * (NIP-5D); a loopback HTTP origin is accepted only when the caller explicitly
 * enables the localhost development policy.
 */
export function normalizeServerOrigin(raw: unknown, options: ArtifactServerOptions = {}): string | undefined {
  if (typeof raw !== "string" || raw.length === 0) return undefined;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return undefined;
  }
  const secure = url.protocol === "https:";
  const allowedLocalHttp = url.protocol === "http:"
    && options.allowLocalhostHttp === true
    && isLoopbackHostname(url.hostname);
  if (!secure && !allowedLocalHttp) return undefined;
  if (url.hostname.length === 0) return undefined;
  if (url.username.length > 0 || url.password.length > 0) return undefined;
  if (url.search.length > 0 || url.hash.length > 0) return undefined;
  if (url.pathname !== "" && url.pathname !== "/") return undefined;
  return url.origin;
}

export function parseArtifactServer(raw: string, options: ArtifactServerOptions = {}): string {
  const origin = normalizeServerOrigin(raw, options);
  if (origin === undefined) {
    throw new ArtifactFetchError("invalid-server", "Blossom server hint must be an HTTPS origin (loopback HTTP only when explicitly enabled) without credentials, query, fragment, or path");
  }
  return origin;
}
