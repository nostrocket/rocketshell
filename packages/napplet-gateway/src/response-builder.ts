import type { StoredArtifact } from "./types.js";

/**
 * Raw verified artifact response for the service worker route. The gateway
 * re-hashes these bytes and builds the sandboxed srcdoc with the living
 * NIP-5D CSP/namespace prelude at window creation time.
 */
export function rawArtifactResponse(artifact: StoredArtifact): Response {
  return new Response(artifact.bytes.slice().buffer, {
    status: 200,
    headers: {
      "Content-Type": artifact.mediaType,
      "X-Content-Type-Options": "nosniff",
      "Access-Control-Allow-Origin": "*",
      "Cache-Control": "public, max-age=31536000, immutable",
    },
  });
}
