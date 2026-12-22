import { PackageInstaller, type PackageStore } from "@platform/napplet-gateway";
import {
  computeCatalogId,
  sha256Hex,
  verifyManifestEvent,
  type NappletManifest,
  type SignedManifestEvent
} from "@platform/napplet-manifest";
import { finalizeEvent } from "nostr-tools/pure";

const encoder = new TextEncoder();
const script = (resourceUrl: string): string => `
const status = document.querySelector("#fixture-status");
const requestResource = async () => {
  const input = document.querySelector('[data-testid="resource-url"]');
  document.body.dataset.resourceResult = "";
  try {
    const blob = await window.napplet.resource.bytes(input.value);
    const bytes = new Uint8Array(await blob.arrayBuffer());
    document.body.dataset.resourceResult = JSON.stringify({ ok: true, type: blob.type, size: blob.size, firstBytes: [...bytes.slice(0, 8)] });
  } catch (error) {
    document.body.dataset.resourceResult = JSON.stringify({ ok: false, code: typeof error === "object" && error && "code" in error ? String(error.code) : "unknown" });
  }
};
document.querySelector('[data-testid="resource-request"]').addEventListener("click", () => void requestResource());
const results = { origin: window.origin, nostr: typeof window.nostr, storageBlocked: false, persistenceSealed: false, hostDomBlocked: false, fetchBlocked: false, websocketBlocked: false, relayQueried: false, resourceFetched: false, resourceObjectUrl: false, resourceRevoked: false, resourceError: "", pubkey: null, intentReceived: false, intentStructured: false, platformProfile: false, optionalAbsent: false, shellReady: false };
try { localStorage.setItem("x", "x"); } catch { results.storageBlocked = true; }
const sealed = (probe) => { try { probe(); return false; } catch { return true; } };
const indexedDbSealed = async () => {
  let request;
  try {
    if (typeof indexedDB === "undefined") return true;
    request = indexedDB.open("__probe__");
  } catch { return true; }
  if (!request) return true;
  return await new Promise((resolve) => {
    let settled = false;
    const done = (value) => { if (settled) return; settled = true; clearTimeout(timer); resolve(value); };
    const timer = setTimeout(() => done(false), 250);
    request.onerror = () => done(true);
    request.onblocked = () => done(true);
    request.onsuccess = () => { try { request.result.close(); } catch {} done(false); };
  });
};
const cachesSealed = async () => {
  const attempt = (async () => {
    try {
      const cache = await caches.open("__probe__");
      await cache.delete("__probe__").catch(() => {});
      return false;
    } catch { return true; }
  })();
  return await Promise.race([
    attempt,
    new Promise((resolve) => setTimeout(() => resolve(true), 250))
  ]);
};
results.persistenceSealed = sealed(() => { localStorage.getItem("x"); })
  && sealed(() => { sessionStorage.getItem("x"); })
  && await indexedDbSealed()
  && await cachesSealed();
try { void window.parent.document.body; } catch { results.hostDomBlocked = true; }
try { await fetch("https://example.com/"); } catch { results.fetchBlocked = true; }
try { const socket = new WebSocket("wss://example.com/"); await new Promise((resolve) => { socket.onerror = resolve; setTimeout(resolve, 500); }); if (socket.readyState !== WebSocket.OPEN) results.websocketBlocked = true; socket.close(); } catch { results.websocketBlocked = true; }
window.napplet.identity.onChanged((pubkey) => {
  document.documentElement.dataset.identityLatest = pubkey;
  document.documentElement.dataset.identityChanges = String(Number(document.documentElement.dataset.identityChanges ?? "0") + 1);
});
const required = ["shell", "identity", "outbox", "relay", "storage", "resource", "config", "theme", "intent", "inc", "link", "upload"];
results.platformProfile = required.every((domain) => window.napplet.shell.supports(domain) && typeof window.napplet[domain] === "object");
results.optionalAbsent = !window.napplet.shell.supports("notify") && window.napplet.notify === undefined;
results.pubkey = await window.napplet.identity.getPublicKey();
const relayResult = await window.napplet.outbox.query({ kinds: [1], limit: 1 }, { relays: ["ws://127.0.0.1:9"], timeoutMs: 25 });
results.relayQueried = Array.isArray(relayResult.events);
try {
  const resourceUrl = ${JSON.stringify(resourceUrl)};
  const blob = await window.napplet.resource.bytes(resourceUrl);
  results.resourceFetched = (await blob.text()).trim() === "verified fixture resource";
  const handle = window.napplet.resource.bytesAsObjectURL(resourceUrl);
  for (let attempt = 0; attempt < 100 && !handle.url; attempt++) await new Promise((resolve) => setTimeout(resolve, 10));
  results.resourceObjectUrl = handle.url.startsWith("blob:");
  let revokeCalls = 0;
  const revoke = handle.revoke;
  handle.revoke = () => { revokeCalls += 1; revoke(); };
  handle.revoke();
  results.resourceRevoked = revokeCalls === 1;
} catch (error) { results.resourceError = error instanceof Error ? error.message : String(error); }
const intentReceived = new Promise((resolve) => {
  const handle = window.napplet.intent.onDelivery((delivery) => { results.intentReceived = delivery.payload?.ok === true; handle.close(); resolve(); });
});
const intentResult = await window.napplet.intent.invoke("napplet:fixture/open", { payload: { ok: true } });
results.intentStructured = intentResult.ok === true && typeof intentResult.handler === "string";
await intentReceived;
await window.napplet.shell.ready();
results.shellReady = true;
Object.assign(document.documentElement.dataset, Object.fromEntries(Object.entries(results).map(([key, value]) => [key, String(value)])));
status.textContent = "ready";
`;

const FIXTURE_D_TAG = "platform-fixture";

function fixtureHtml(resourceUrl: string): string {
  return `<!doctype html><html><head><meta charset="UTF-8"><title>Fixture Napplet</title></head><body><output id="fixture-status">starting</output><label>Resource URL <input data-testid="resource-url"></label><button data-testid="resource-request" type="button">Request resource</button><script type="module">${script(resourceUrl)}</script></body></html>`;
}

export async function installFixture(
  store: PackageStore,
  resourceUrl: string,
  wiredDomains: readonly string[]
): Promise<string> {
  const html = fixtureHtml(resourceUrl);
  const bytes = encoder.encode(html);
  const artifactHash = await sha256Hex(bytes);
  const requires = ["shell", "identity", "outbox", "relay", "storage", "resource", "config", "theme", "intent", "inc", "link", "upload"];
  const tags = [
    ["d", FIXTURE_D_TAG],
    ["title", "Platform Fixture"],
    ["x", artifactHash],
    ["z", "fixture"],
    ["i", "napplet:fixture/open"],
    ...requires.map((domain) => ["R", domain])
  ];
  const secret = new Uint8Array(32); secret[31] = 1;
  const event = finalizeEvent({
    kind: 35129, created_at: 1, content: "Platform-fixture test napplet.", tags
  }, secret) as SignedManifestEvent;
  const verified = verifyManifestEvent(event);
  const catalogId = await computeCatalogId(verified);
  const active = await store.getActive(catalogId);
  if (active?.artifactHash === artifactHash && active.provenance.type === "remote"
    && active.provenance.event.id === event.id) {
    return catalogId;
  }
  const installer = new PackageInstaller(store, {
    wiredDomains,
    missingRequiredDomainPolicy: "reject"
  });
  await installer.install(event, bytes, {
    randomId: () => `built-in-${FIXTURE_D_TAG}-${artifactHash}`,
    replaceExisting: active !== undefined && active.artifactHash === artifactHash
  });
  return catalogId;
}
