import { beforeEach, describe, expect, it, vi } from "vitest";
import { finalizeEvent, generateSecretKey, getPublicKey } from "nostr-tools/pure";
import { nip19 } from "nostr-tools";
import type { SignedManifestEvent } from "@platform/napplet-manifest";
import { createManifestResolver } from "../src/manifest-resolver.js";

const mocks = vi.hoisted(() => ({
  loaderResult: undefined as SignedManifestEvent | undefined,
  cached: undefined as SignedManifestEvent | undefined,
  loaderCalls: [] as unknown[],
  replaceableCalls: [] as unknown[][],
  eventCalls: [] as string[],
}));

vi.mock("@platform/nostr-engine", () => ({
  relayPolicy: { select: (relays: readonly string[]) => [...relays] },
  eventLoader: (pointer: unknown) => {
    mocks.loaderCalls.push(pointer);
    return {
      pipe() { return this; },
      [Symbol.observable || "@@observable"]() { return this; },
      subscribe(observer: { next?: (value: unknown) => void; complete?: () => void }) {
        if (mocks.loaderResult !== undefined) observer.next?.(mocks.loaderResult);
        observer.complete?.();
        return { unsubscribe() {} };
      },
    };
  },
  eventStore: {
    getEvent: (id: string) => { mocks.eventCalls.push(id); return mocks.cached; },
    getReplaceable: (kind: number, pubkey: string, d?: string) => {
      mocks.replaceableCalls.push([kind, pubkey, d]);
      return mocks.cached;
    },
  },
}));

const secret = generateSecretKey();
const pubkey = getPublicKey(secret);
const artifactHash = "a".repeat(64);

function sign(kind: number, tags: string[][], content = "Plain text description"): SignedManifestEvent {
  return finalizeEvent({ kind, created_at: 100, tags, content }, secret) as SignedManifestEvent;
}

function named(id: string): SignedManifestEvent {
  return sign(35129, [["d", id], ["x", artifactHash], ["z", "viewer"], ["i", "napplet:viewer/open"]]);
}
function root(): SignedManifestEvent {
  return sign(15129, [["x", artifactHash], ["z", "viewer"], ["i", "napplet:viewer/open"]]);
}
function snapshot(): SignedManifestEvent {
  return sign(5129, [["x", artifactHash], ["z", "viewer"], ["i", "napplet:viewer/open"]]);
}

describe("manifest event resolution", () => {
  beforeEach(() => {
    mocks.loaderResult = undefined;
    mocks.cached = undefined;
    mocks.loaderCalls.length = 0;
    mocks.replaceableCalls.length = 0;
    mocks.eventCalls.length = 0;
  });

  it("resolves and verifies named coordinates while preserving opaque d", async () => {
    const event = named("Case-Sensitive-Id ");
    mocks.loaderResult = event;
    const resolve = createManifestResolver(["wss://relay.example/"]);
    const resolved = await resolve(`35129:${pubkey}:Case-Sensitive-Id `);
    expect(resolved).toEqual(event);
    expect(mocks.loaderCalls[0]).toMatchObject({ kind: 35129, pubkey, identifier: "Case-Sensitive-Id " });
  });

  it("resolves named naddr pointers", async () => {
    const event = named("good-morning");
    mocks.cached = event;
    const resolve = createManifestResolver(["wss://relay.example/"]);
    const pointer = nip19.naddrEncode({ kind: 35129, pubkey, identifier: "good-morning" });
    await expect(resolve(pointer)).resolves.toEqual(event);
    expect(mocks.replaceableCalls[0]).toEqual([35129, pubkey, "good-morning"]);
  });

  it("resolves root manifests by coordinate and replaces without d", async () => {
    const event = root();
    mocks.loaderResult = event;
    const resolve = createManifestResolver(["wss://relay.example/"]);
    await expect(resolve(`15129:${pubkey}`)).resolves.toEqual(event);
    expect(mocks.loaderCalls[0]).toMatchObject({ kind: 15129, pubkey });
    expect(mocks.loaderCalls[0]).not.toHaveProperty("identifier");
  });

  it("resolves snapshot manifests by nevent and raw event id", async () => {
    const event = snapshot();
    mocks.loaderResult = event;
    const resolve = createManifestResolver(["wss://relay.example/"]);
    await expect(resolve(nip19.neventEncode({ id: event.id, kind: 5129 }))).resolves.toEqual(event);
    await expect(resolve(event.id)).resolves.toEqual(event);
    expect(mocks.loaderCalls[1]).toMatchObject({ id: event.id });
  });

  it("rejects forged signatures and mismatched resolved events", async () => {
    const event = named("viewer");
    mocks.loaderResult = { ...event, content: "tampered" };
    const resolve = createManifestResolver(["wss://relay.example/"]);
    await expect(resolve(`35129:${pubkey}:viewer`)).rejects.toThrow();

    const otherSecret = generateSecretKey();
    const other = finalizeEvent({
      kind: 35129, created_at: 100, tags: [["d", "viewer"], ["x", artifactHash]], content: "Other"
    }, otherSecret) as SignedManifestEvent;
    mocks.loaderResult = other;
    await expect(resolve(`35129:${pubkey}:viewer`)).rejects.toThrow("pubkey does not match");

    mocks.loaderResult = named("different");
    await expect(resolve(`35129:${pubkey}:viewer`)).rejects.toThrow("identifier does not match");

    mocks.loaderResult = snapshot();
    await expect(resolve(`5129:${"1".repeat(64)}`)).rejects.toThrow("nevent or event id");
  });

  it("rejects resolution without discovery relays", async () => {
    const resolve = createManifestResolver([]);
    await expect(resolve(`35129:${pubkey}:viewer`)).rejects.toThrow("No discovery relays configured");
  });
});
