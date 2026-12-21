import { ArtifactVerificationError } from "./errors.js";
import { isSha256Hex, sha256Hex } from "./hashing.js";

export interface ArtifactHashSource {
  readonly artifactHash: string;
}

export async function verifyArtifactBytes(manifest: ArtifactHashSource, bytes: Uint8Array): Promise<void> {
  if (!isSha256Hex(manifest.artifactHash)) {
    throw new ArtifactVerificationError("Manifest artifact hash must be 64 lowercase hexadecimal characters");
  }
  if (!(bytes instanceof Uint8Array)) {
    throw new ArtifactVerificationError("Artifact bytes must be a Uint8Array");
  }
  const actual = await sha256Hex(bytes);
  if (actual !== manifest.artifactHash) {
    throw new ArtifactVerificationError("Artifact SHA-256 does not match the manifest x tag");
  }
}
