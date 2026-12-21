import { finalizeEvent, getPublicKey } from "nostr-tools/pure";
import { sha256Hex, type ManifestKind, type SignedManifestEvent } from "@platform/napplet-manifest";

const encoder = new TextEncoder();

export const TEST_SECRET_KEY = Uint8Array.from({ length: 32 }, (_, index) => (index === 31 ? 7 : 0));
export const SECOND_SECRET_KEY = Uint8Array.from({ length: 32 }, (_, index) => (index === 31 ? 9 : 0));
export const TEST_PUBKEY = getPublicKey(TEST_SECRET_KEY);
export const SECOND_PUBKEY = getPublicKey(SECOND_SECRET_KEY);

export interface ArtifactFixture {
  readonly bytes: Uint8Array;
  readonly html: string;
  readonly artifactHash: string;
  readonly event: SignedManifestEvent;
}

export function signManifest(input: {
  readonly kind: number;
  readonly tags: readonly (readonly string[])[];
  readonly content?: string | undefined;
  readonly created_at?: number | undefined;
  readonly secretKey?: Uint8Array | undefined;
}): SignedManifestEvent {
  const event = finalizeEvent({
    kind: input.kind,
    created_at: input.created_at ?? 1700000000,
    tags: input.tags.map((tag) => [...tag]),
    content: input.content ?? "A test napplet description",
  }, input.secretKey ?? TEST_SECRET_KEY);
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

export async function signedArtifact(input: {
  readonly html?: string | undefined;
  readonly d?: string | undefined;
  readonly kind?: ManifestKind | undefined;
  readonly extraTags?: readonly (readonly string[])[] | undefined;
  readonly content?: string | undefined;
  readonly created_at?: number | undefined;
  readonly secretKey?: Uint8Array | undefined;
} = {}): Promise<ArtifactFixture> {
  const html = input.html ?? "<!doctype html><html><head></head><body><h1>Hello</h1></body></html>";
  const bytes = encoder.encode(html);
  const artifactHash = await sha256Hex(bytes);
  const kind: ManifestKind = input.kind ?? 35129;
  const tags: string[][] = [];
  if (kind === 35129) tags.push(["d", input.d ?? "hello/world"]);
  tags.push(["x", artifactHash]);
  for (const tag of input.extraTags ?? []) tags.push([...tag]);
  const event = signManifest({
    kind,
    tags,
    ...(input.content !== undefined ? { content: input.content } : {}),
    ...(input.created_at !== undefined ? { created_at: input.created_at } : {}),
    ...(input.secretKey !== undefined ? { secretKey: input.secretKey } : {}),
  });
  return { bytes, html, artifactHash, event };
}
