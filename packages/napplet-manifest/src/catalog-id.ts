import { ManifestStructureError } from "./errors.js";
import { sha256Text } from "./hashing.js";
import { NAPPLET_KIND_NAMED, NAPPLET_KIND_ROOT, NAPPLET_KIND_SNAPSHOT, type VerifiedManifest } from "./types.js";

export const RESERVED_HANDLER_NAMES = ["default", "choose"] as const;

const CATALOG_ID_PATTERN = /^cat_[a-f0-9]{64}$/;

export function isReservedHandlerName(value: string): boolean {
  return value === "default" || value === "choose";
}

export function isCatalogIdentifier(value: string): boolean {
  return typeof value === "string" && CATALOG_ID_PATTERN.test(value);
}

export async function computeCatalogId(verified: VerifiedManifest): Promise<string> {
  const { manifest, provenance } = verified;
  let parts: string[];
  if (provenance.type === "remote") {
    if (manifest.kind === NAPPLET_KIND_NAMED) {
      if (manifest.pubkey === undefined || manifest.pubkey.length === 0) {
        throw new ManifestStructureError("invalid-structure", "Remote named manifest requires a publisher pubkey for catalog identity");
      }
      parts = ["remote", "35129", manifest.pubkey, manifest.dTag];
    } else if (manifest.kind === NAPPLET_KIND_ROOT) {
      if (manifest.pubkey === undefined || manifest.pubkey.length === 0) {
        throw new ManifestStructureError("invalid-structure", "Remote root manifest requires a publisher pubkey for catalog identity");
      }
      parts = ["remote", "15129", manifest.pubkey];
    } else {
      if (manifest.eventId === undefined || manifest.eventId.length === 0) {
        throw new ManifestStructureError("invalid-structure", "Remote snapshot manifest requires a signed event id for catalog identity");
      }
      parts = ["remote", "5129", manifest.eventId];
    }
  } else if (manifest.kind === NAPPLET_KIND_NAMED) {
    parts = ["local", "35129", manifest.dTag];
  } else if (manifest.kind === NAPPLET_KIND_ROOT) {
    parts = ["local", "15129"];
  } else if (manifest.kind === NAPPLET_KIND_SNAPSHOT) {
    parts = ["local", "5129", manifest.artifactHash];
  } else {
    parts = [];
  }
  const material = "nip5d-catalog-v1:" + JSON.stringify(parts);
  const id = "cat_" + (await sha256Text(material));
  if (isReservedHandlerName(id) || !isCatalogIdentifier(id)) {
    throw new Error("Generated catalog identifier is not a valid opaque identifier");
  }
  return id;
}
