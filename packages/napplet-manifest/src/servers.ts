import { ArtifactFetchError } from "./errors.js";

export interface ArtifactServerOptions {
  readonly allowLocalhostHttp?: boolean;
}

export function normalizeServerOrigin(raw: unknown): string | undefined {
  if (typeof raw !== "string" || raw.length === 0) return undefined;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return undefined;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return undefined;
  if (url.hostname.length === 0) return undefined;
  if (url.username.length > 0 || url.password.length > 0) return undefined;
  if (url.search.length > 0 || url.hash.length > 0) return undefined;
  if (url.pathname !== "" && url.pathname !== "/") return undefined;
  return url.origin;
}

export function parseArtifactServer(raw: string, options: ArtifactServerOptions = {}): string {
  const origin = normalizeServerOrigin(raw);
  if (origin === undefined) {
    throw new ArtifactFetchError("invalid-server", "Blossom server hint must be an HTTP(S) origin without credentials, query, fragment, or path");
  }
  const url = new URL(origin);
  if (url.protocol === "https:") return origin;
  const hostname = url.hostname.toLowerCase().replace(/^\[/, "").replace(/\]$/, "");
  const isLoopback = hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1";
  if (options.allowLocalhostHttp === true && isLoopback) return origin;
  throw new ArtifactFetchError("invalid-server", "Blossom server hint must use HTTPS");
}
