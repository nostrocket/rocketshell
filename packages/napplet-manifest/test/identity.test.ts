import { describe, expect, it } from "vitest";
import {
  ManifestStructureError,
  RESERVED_HANDLER_NAMES,
  computeCatalogId,
  deriveRuntimeIdentity,
  isCatalogIdentifier,
  isReservedHandlerName,
  toNip5dTuple,
  verifyLocalManifestTemplate,
  verifyManifestEvent,
  type RuntimeIdentity,
  type VerifiedManifest,
} from "../src/index.js";
import {
  ARTIFACT_BYTES,
  SECOND_SECRET_KEY,
  artifactHashFor,
  namedManifestEvent,
  rootManifestEvent,
  snapshotManifestEvent,
} from "./fixtures.js";

async function remoteNamed(options: { d?: string; secretKey?: Uint8Array; createdAt?: number; content?: string } = {}): Promise<VerifiedManifest> {
  const hash = await artifactHashFor();
  return verifyManifestEvent(
    namedManifestEvent({
      d: options.d ?? "my-app",
      x: hash,
      created_at: options.createdAt ?? 1700000000,
      content: options.content ?? "Named napplet",
      secretKey: options.secretKey,
    }),
  );
}

async function remoteRoot(options: { secretKey?: Uint8Array; createdAt?: number; content?: string } = {}): Promise<VerifiedManifest> {
  const hash = await artifactHashFor();
  return verifyManifestEvent(
    rootManifestEvent({
      x: hash,
      created_at: options.createdAt ?? 1700000000,
      content: options.content ?? "Root napplet",
      secretKey: options.secretKey,
    }),
  );
}

async function remoteSnapshot(options: { createdAt?: number; content?: string } = {}): Promise<VerifiedManifest> {
  const hash = await artifactHashFor();
  return verifyManifestEvent(
    snapshotManifestEvent({
      x: hash,
      created_at: options.createdAt ?? 1700000000,
      content: options.content ?? "Snapshot napplet",
    }),
  );
}

describe("runtime NIP-5D identity helpers", () => {
  it("includes dTag only for named manifests and never invents one for root or snapshot", async () => {
    const hash = await artifactHashFor();
    const named = await remoteNamed({ d: "only-named" });
    const namedIdentity = await deriveRuntimeIdentity(named, ARTIFACT_BYTES);
    expect(namedIdentity.dTag).toBe("only-named");
    expect(toNip5dTuple(namedIdentity)).toEqual({ artifactHash: hash, dTag: "only-named" });

    const root = await remoteRoot();
    const rootIdentity = await deriveRuntimeIdentity(root, ARTIFACT_BYTES);
    expect(rootIdentity.kind).toBe(15129);
    expect("dTag" in rootIdentity).toBe(false);
    const rootTuple = toNip5dTuple(rootIdentity);
    expect(Object.prototype.hasOwnProperty.call(rootTuple, "dTag")).toBe(false);
    expect(rootTuple).toEqual({ artifactHash: hash });

    const snapshot = await remoteSnapshot();
    const snapshotIdentity = await deriveRuntimeIdentity(snapshot, ARTIFACT_BYTES);
    expect(snapshotIdentity.kind).toBe(5129);
    expect("dTag" in snapshotIdentity).toBe(false);
    const snapshotTuple = toNip5dTuple(snapshotIdentity);
    expect(Object.prototype.hasOwnProperty.call(snapshotTuple, "dTag")).toBe(false);
    expect(snapshotTuple).toEqual({ artifactHash: hash });
  });

  it("never emits a dTag for non-named identities and rejects named identities without one", () => {
    const injected = { kind: 15129, artifactHash: "a".repeat(64), dTag: "attacker" } as RuntimeIdentity;
    const tuple = toNip5dTuple(injected);
    expect(Object.prototype.hasOwnProperty.call(tuple, "dTag")).toBe(false);
    expect(tuple).toEqual({ artifactHash: "a".repeat(64) });
    const missingNamed = { kind: 35129, artifactHash: "a".repeat(64) } as RuntimeIdentity;
    try {
      toNip5dTuple(missingNamed);
      throw new Error("expected missing d tag failure");
    } catch (error) {
      expect(error).toBeInstanceOf(ManifestStructureError);
      expect((error as ManifestStructureError).code).toBe("invalid-d-tag");
    }
  });

  it("omits event identity for local templates and verifies bytes for every provenance", async () => {
    const hash = await artifactHashFor();
    const local = verifyLocalManifestTemplate({ kind: 35129, tags: [["d", "local-only"], ["x", hash]], content: "Local napplet" });
    const identity = await deriveRuntimeIdentity(local, ARTIFACT_BYTES);
    expect(identity).toEqual({ kind: 35129, artifactHash: hash, dTag: "local-only" });
    expect("pubkey" in identity).toBe(false);
    expect("eventId" in identity).toBe(false);
    const tampered = new Uint8Array(ARTIFACT_BYTES);
    tampered[0] = (tampered[0] ?? 0) ^ 0xff;
    await expect(deriveRuntimeIdentity(local, tampered)).rejects.toThrow();
  });
});

describe("NAP-INTENT catalog identifiers", () => {
  it("distinguishes publishers and manifest kinds and rejects bare d identity", async () => {
    const sameDOtherPublisher = await computeCatalogId(await remoteNamed({ d: "shared-d" }));
    const sameDOwnPublisher = await computeCatalogId(await remoteNamed({ d: "shared-d", secretKey: SECOND_SECRET_KEY }));
    expect(sameDOtherPublisher).not.toBe(sameDOwnPublisher);
    expect(sameDOtherPublisher).not.toBe("shared-d");
    expect(isCatalogIdentifier(sameDOtherPublisher)).toBe(true);
    expect(sameDOtherPublisher.length).toBe(68);
    expect(sameDOtherPublisher.startsWith("cat_")).toBe(true);
    expect(isCatalogIdentifier("shared-d")).toBe(false);

    const named = await computeCatalogId(await remoteNamed({ d: "kind-check" }));
    const root = await computeCatalogId(await remoteRoot());
    const snapshot = await computeCatalogId(await remoteSnapshot());
    expect(new Set([named, root, snapshot]).size).toBe(3);
  });

  it("preserves catalog identity across root and named updates", async () => {
    const namedBefore = await computeCatalogId(await remoteNamed({ d: "stable", createdAt: 1700000000, content: "v1" }));
    const namedAfter = await computeCatalogId(await remoteNamed({ d: "stable", createdAt: 1700000001, content: "v2" }));
    expect(namedAfter).toBe(namedBefore);
    const rootBefore = await computeCatalogId(await remoteRoot({ createdAt: 1700000000, content: "v1" }));
    const rootAfter = await computeCatalogId(await remoteRoot({ createdAt: 1700000001, content: "v2" }));
    expect(rootAfter).toBe(rootBefore);
  });

  it("keeps distinct snapshots distinct while preserving case-sensitive d values", async () => {
    const first = await computeCatalogId(await remoteSnapshot({ createdAt: 1700000000 }));
    const second = await computeCatalogId(await remoteSnapshot({ createdAt: 1700000001 }));
    expect(first).not.toBe(second);
    const upper = await computeCatalogId(await remoteNamed({ d: "Case" }));
    const lower = await computeCatalogId(await remoteNamed({ d: "case" }));
    expect(upper).not.toBe(lower);
    const opaque = await computeCatalogId(await remoteNamed({ d: "Hello/World+1" }));
    expect(isCatalogIdentifier(opaque)).toBe(true);
    expect(opaque).not.toBe("Hello/World+1");
  });

  it("uses a separate local provenance namespace and keeps local updates stable or distinct as appropriate", async () => {
    const hash = await artifactHashFor();
    const localNamed = verifyLocalManifestTemplate({ kind: 35129, tags: [["d", "local-app"], ["x", hash]], content: "Local v1" });
    const localNamedAgain = verifyLocalManifestTemplate({ kind: 35129, tags: [["d", "local-app"], ["x", hash]], content: "Local v1 updated" });
    const localId = await computeCatalogId(localNamed);
    expect(await computeCatalogId(localNamedAgain)).toBe(localId);
    const remoteSameD = await computeCatalogId(await remoteNamed({ d: "local-app" }));
    expect(localId).not.toBe(remoteSameD);

    const localRootA = verifyLocalManifestTemplate({ kind: 15129, tags: [["x", hash]], content: "Root" });
    const localRootB = verifyLocalManifestTemplate({ kind: 15129, tags: [["x", hash]], content: "Root updated" });
    expect(await computeCatalogId(localRootA)).toBe(await computeCatalogId(localRootB));

    const hashB = await artifactHashFor(new TextEncoder().encode("different local snapshot artifact"));
    const localSnapshotA = verifyLocalManifestTemplate({ kind: 5129, tags: [["x", hash]], content: "Snapshot A" });
    const localSnapshotB = verifyLocalManifestTemplate({ kind: 5129, tags: [["x", hashB]], content: "Snapshot B" });
    expect(await computeCatalogId(localSnapshotA)).not.toBe(await computeCatalogId(localSnapshotB));
  });

  it("never issues reserved handler selection names", async () => {
    expect(isReservedHandlerName("default")).toBe(true);
    expect(isReservedHandlerName("choose")).toBe(true);
    expect(isReservedHandlerName("cat_example")).toBe(false);
    expect(RESERVED_HANDLER_NAMES).toEqual(["default", "choose"]);
    for (const d of ["default", "choose"]) {
      const id = await computeCatalogId(await remoteNamed({ d }));
      expect(isReservedHandlerName(id)).toBe(false);
      expect(isCatalogIdentifier(id)).toBe(true);
    }
    const localDefault = verifyLocalManifestTemplate({ kind: 35129, tags: [["d", "default"], ["x", await artifactHashFor()]], content: "Local default d" });
    const localId = await computeCatalogId(localDefault);
    expect(isReservedHandlerName(localId)).toBe(false);
    expect(localId).not.toBe("default");
  });

  it("refuses to key a remote manifest without its publisher or signed event id", async () => {
    const base = await remoteNamed({ d: "missing-pubkey" });
    const noPubkey: VerifiedManifest = {
      manifest: { ...base.manifest, pubkey: undefined } as unknown as VerifiedManifest["manifest"],
      provenance: base.provenance,
    };
    await expect(computeCatalogId(noPubkey)).rejects.toBeInstanceOf(ManifestStructureError);
    const snapshot = await remoteSnapshot();
    const noEventId: VerifiedManifest = {
      manifest: { ...snapshot.manifest, eventId: undefined } as unknown as VerifiedManifest["manifest"],
      provenance: snapshot.provenance,
    };
    await expect(computeCatalogId(noEventId)).rejects.toBeInstanceOf(ManifestStructureError);
  });
});
