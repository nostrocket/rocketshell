import { describe, expect, it } from "vitest";
import {
  ArtifactVerificationError,
  isSha256Hex,
  parseManifestStructure,
  sha256Hex,
  verifyArtifactBytes,
  type NappletManifest,
} from "../src/index.js";

const encoder = new TextEncoder();

describe("artifact hashing and verification", () => {
  it("matches the known SHA-256 answer for abc", async () => {
    expect(await sha256Hex(encoder.encode("abc"))).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    expect(isSha256Hex("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")).toBe(true);
    expect(isSha256Hex("BA7816BF8F01CFEA414140DE5DAE2223B00361A396177A9CB410FF61F20015AD")).toBe(false);
    expect(isSha256Hex("0".repeat(63))).toBe(false);
    expect(isSha256Hex("0".repeat(65))).toBe(false);
  });

  it("verifies exact bytes against the manifest artifact hash", async () => {
    const bytes = encoder.encode("abc");
    const hash = await sha256Hex(bytes);
    const manifest = parseManifestStructure({
      kind: 35129,
      tags: [["d", "artifact"], ["x", hash]],
      content: "Artifact test napplet",
    });
    await expect(verifyArtifactBytes(manifest, bytes)).resolves.toBeUndefined();
  });

  it("rejects one-byte tampering and truncated bytes", async () => {
    const bytes = encoder.encode("hello artifact bytes");
    const hash = await sha256Hex(bytes);
    const manifest = parseManifestStructure({
      kind: 35129,
      tags: [["d", "artifact"], ["x", hash]],
      content: "Artifact test napplet",
    });
    const tampered = new Uint8Array(bytes);
    tampered[tampered.length - 1] = (tampered[tampered.length - 1] ?? 0) ^ 1;
    await expect(verifyArtifactBytes(manifest, tampered)).rejects.toBeInstanceOf(ArtifactVerificationError);
    await expect(verifyArtifactBytes(manifest, bytes.slice(0, bytes.length - 1))).rejects.toBeInstanceOf(ArtifactVerificationError);
    await expect(verifyArtifactBytes(manifest, new Uint8Array())).rejects.toBeInstanceOf(ArtifactVerificationError);
  });

  it("rejects uppercase or whitespace-padded manifest hashes even when bytes match", async () => {
    const bytes = encoder.encode("abc");
    const hash = await sha256Hex(bytes);
    for (const artifactHash of [hash.toUpperCase(), " " + hash, hash + "\n"]) {
      const manifest = { artifactHash } as Pick<NappletManifest, "artifactHash">;
      await expect(verifyArtifactBytes(manifest, bytes)).rejects.toBeInstanceOf(ArtifactVerificationError);
    }
  });

  it("does not assume artifact bytes are HTML", async () => {
    const bytes = encoder.encode("not html at all");
    const hash = await sha256Hex(bytes);
    const manifest = parseManifestStructure({
      kind: 15129,
      tags: [["x", hash]],
      content: "Opaque bytes napplet",
    });
    await expect(verifyArtifactBytes(manifest, bytes)).resolves.toBeUndefined();
  });
});
