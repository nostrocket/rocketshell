import { verifyArtifactBytes } from "./artifact.js";
import { ManifestStructureError } from "./errors.js";
import { NAPPLET_KIND_NAMED, type Nip5dTuple, type RuntimeIdentity, type VerifiedManifest } from "./types.js";

export async function deriveRuntimeIdentity(verified: VerifiedManifest, bytes: Uint8Array): Promise<RuntimeIdentity> {
  const manifest = verified.manifest;
  await verifyArtifactBytes(manifest, bytes);
  return {
    kind: manifest.kind,
    artifactHash: manifest.artifactHash,
    ...(manifest.kind === NAPPLET_KIND_NAMED ? { dTag: manifest.dTag } : {}),
    ...(manifest.pubkey !== undefined ? { pubkey: manifest.pubkey } : {}),
    ...(manifest.eventId !== undefined ? { eventId: manifest.eventId } : {}),
  };
}

export function toNip5dTuple(identity: RuntimeIdentity): Nip5dTuple {
  if (identity.kind === NAPPLET_KIND_NAMED) {
    if (identity.dTag === undefined || identity.dTag.length === 0) {
      throw new ManifestStructureError("invalid-d-tag", "Named napplet identity requires a d tag");
    }
    return { artifactHash: identity.artifactHash, dTag: identity.dTag };
  }
  return { artifactHash: identity.artifactHash };
}
