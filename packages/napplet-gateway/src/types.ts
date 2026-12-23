import type { ManifestKind, ManifestProvenance, NappletManifest } from "@platform/napplet-manifest";

export const NAPPLET_ARTIFACT_FILENAME = "index.html" as const;

export interface StoredArtifact {
  readonly artifactHash: string;
  readonly mediaType: string;
  readonly bytes: Uint8Array;
}

export interface InstallationRecord {
  readonly installationId: string;
  readonly catalogId: string;
  readonly artifactHash: string;
  readonly kind: ManifestKind;
  readonly manifest: NappletManifest;
  readonly provenance: ManifestProvenance;
  readonly namespacePrelude: string;
  readonly exposedDomains: readonly string[];
  readonly artifact: StoredArtifact;
  readonly committedAt: number;
}

export interface ActiveVersion { readonly catalogId: string; readonly artifactHash: string }
export interface StageOptions { readonly replaceExisting?: boolean }

export interface PackageStore {
  stage(record: InstallationRecord, options?: StageOptions): Promise<void>;
  commit(installationId: string): Promise<void>;
  activate(catalogId: string, artifactHash: string): Promise<void>;
  /** Removes the active installation record without deleting committed verified bytes. */
  deactivate(catalogId: string): Promise<void>;
  get(catalogId: string, artifactHash: string): Promise<InstallationRecord | undefined>;
  getActive(catalogId: string): Promise<InstallationRecord | undefined>;
  listActive(): Promise<InstallationRecord[]>;
  getArtifact(catalogId: string, artifactHash: string): Promise<StoredArtifact | undefined>;
  discard(installationId: string): Promise<void>;
}
