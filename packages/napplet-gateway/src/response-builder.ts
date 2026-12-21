import type { StoredArtifact } from "./types.js";
import { consoleCapturePrelude } from "./console-prelude.js";

// Gap 1 preserves the existing restrictive embedding protection and nonce script
// injection. Full NIP-5D embedding policy (typed port handshake and associated
// frame/permission policy hardening) remains Gap 2 security work.
export const NAPPLET_CSP = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; media-src 'self' blob: data:; font-src 'self'; connect-src 'none'; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'";

const SEALED_GLOBALS = ["nostr", "fetch", "WebSocket", "EventSource", "XMLHttpRequest", "localStorage", "sessionStorage", "indexedDB", "caches", "__platformTestSignEvent"] as const;
const sealedGlobalsPrelude = `<script>(()=>{for(const key of ${JSON.stringify(SEALED_GLOBALS)}){try{Object.defineProperty(globalThis,key,{value:undefined,writable:false,configurable:false})}catch{try{globalThis[key]=undefined}catch{}}}})();</script>`;

const mediaTypeOf = (artifact: StoredArtifact): string => artifact.mediaType.split(";", 1)[0]!.trim().toLowerCase();

export function rawArtifactResponse(artifact: StoredArtifact): Response {
  return new Response(artifact.bytes.slice().buffer, {
    status: 200,
    headers: {
      "Content-Type": artifact.mediaType,
      "Content-Security-Policy": NAPPLET_CSP,
      "X-Content-Type-Options": "nosniff",
      "Access-Control-Allow-Origin": "*",
      "Cache-Control": "public, max-age=31536000, immutable",
    },
  });
}

export function artifactResponse(artifact: StoredArtifact, namespacePrelude = ""): Response {
  let body: BodyInit = artifact.bytes.slice().buffer;
  let csp = NAPPLET_CSP;
  if (mediaTypeOf(artifact) === "text/html") {
    const nonceBytes = crypto.getRandomValues(new Uint8Array(18));
    const nonce = btoa(String.fromCharCode(...nonceBytes));
    const html = new TextDecoder().decode(artifact.bytes);
    const prelude = sealedGlobalsPrelude + consoleCapturePrelude + namespacePrelude;
    const nonceScripts = (value: string): string => value.replace(/<script\b(?![^>]*\bnonce=)/gi, `<script nonce="${nonce}"`);
    csp = NAPPLET_CSP.replace("script-src 'self'", `script-src 'self' 'nonce-${nonce}'`);
    const meta = `<meta http-equiv="Content-Security-Policy" content="${csp.replaceAll('"', "&quot;")}">`;
    const head = /<head(?:\s[^>]*)?>/i.exec(html);
    const injected = head
      ? html.slice(0, head.index + head[0].length) + meta + prelude + html.slice(head.index + head[0].length)
      : meta + prelude + html;
    body = nonceScripts(injected);
  }
  return new Response(body, {
    status: 200,
    headers: {
      "Content-Type": artifact.mediaType,
      "Content-Security-Policy": csp,
      "X-Content-Type-Options": "nosniff",
      "Access-Control-Allow-Origin": "*",
      "Cache-Control": "public, max-age=31536000, immutable",
    },
  });
}
