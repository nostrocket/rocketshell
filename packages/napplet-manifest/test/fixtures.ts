import { finalizeEvent, getPublicKey } from "nostr-tools/pure";
import { sha256Hex, type ManifestKind, type SignedManifestEvent } from "../src/index.js";

const encoder = new TextEncoder();

export const ARTIFACT_BYTES = encoder.encode("<!doctype html><title>Test</title><p>Hello</p>");
export const TEST_SECRET_KEY = Uint8Array.from({ length: 32 }, (_, index) => (index === 31 ? 7 : 0));
export const SECOND_SECRET_KEY = Uint8Array.from({ length: 32 }, (_, index) => (index === 31 ? 9 : 0));
export const TEST_PUBKEY = getPublicKey(TEST_SECRET_KEY);
export const SECOND_PUBKEY = getPublicKey(SECOND_SECRET_KEY);

export async function artifactHashFor(bytes: Uint8Array = ARTIFACT_BYTES): Promise<string> {
  return sha256Hex(bytes);
}

export function signManifest(input: {
  kind: ManifestKind | number;
  content?: string | undefined;
  tags?: string[][] | undefined;
  created_at?: number | undefined;
  secretKey?: Uint8Array | undefined;
}): SignedManifestEvent {
  const event = finalizeEvent(
    {
      kind: input.kind,
      created_at: input.created_at ?? 1700000000,
      tags: input.tags ?? [],
      content: input.content ?? "A test napplet description",
    },
    input.secretKey ?? TEST_SECRET_KEY,
  );
  return {
    id: event.id,
    pubkey: event.pubkey,
    created_at: event.created_at,
    kind: event.kind,
    tags: event.tags,
    content: event.content,
    sig: event.sig,
  };
}

export function namedManifestEvent(input: {
  d: string;
  x: string;
  extraTags?: string[][] | undefined;
  content?: string | undefined;
  created_at?: number | undefined;
  secretKey?: Uint8Array | undefined;
}): SignedManifestEvent {
  return signManifest({
    kind: 35129,
    content: input.content,
    created_at: input.created_at,
    secretKey: input.secretKey,
    tags: [["d", input.d], ["x", input.x], ...(input.extraTags ?? [])],
  });
}

export function rootManifestEvent(input: {
  x: string;
  extraTags?: string[][] | undefined;
  content?: string | undefined;
  created_at?: number | undefined;
  secretKey?: Uint8Array | undefined;
}): SignedManifestEvent {
  return signManifest({
    kind: 15129,
    content: input.content,
    created_at: input.created_at,
    secretKey: input.secretKey,
    tags: [["x", input.x], ...(input.extraTags ?? [])],
  });
}

export function snapshotManifestEvent(input: {
  x: string;
  extraTags?: string[][] | undefined;
  content?: string | undefined;
  created_at?: number | undefined;
  secretKey?: Uint8Array | undefined;
}): SignedManifestEvent {
  return signManifest({
    kind: 5129,
    content: input.content,
    created_at: input.created_at,
    secretKey: input.secretKey,
    tags: [["x", input.x], ...(input.extraTags ?? [])],
  });
}

export function rawTemplate(input: { kind?: unknown; tags?: unknown; content?: unknown; id?: unknown; pubkey?: unknown; sig?: unknown; created_at?: unknown }): never {
  return input as never;
}
