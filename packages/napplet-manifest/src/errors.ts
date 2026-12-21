export type ManifestErrorCode =
  | "invalid-signature"
  | "legacy-manifest"
  | "invalid-kind"
  | "invalid-d-tag"
  | "invalid-x-tag"
  | "invalid-content"
  | "invalid-domain"
  | "invalid-lineage"
  | "invalid-structure";

export class ManifestError extends Error {
  readonly code: ManifestErrorCode;
  constructor(code: ManifestErrorCode, message: string) {
    super(message);
    this.name = "ManifestError";
    this.code = code;
  }
}

export class ManifestSignatureError extends ManifestError {
  constructor(message = "Napplet manifest signature verification failed") {
    super("invalid-signature", message);
    this.name = "ManifestSignatureError";
  }
}

export class LegacyManifestError extends ManifestError {
  constructor(message: string) {
    super("legacy-manifest", message);
    this.name = "LegacyManifestError";
  }
}

export class ManifestStructureError extends ManifestError {
  constructor(code: Exclude<ManifestErrorCode, "invalid-signature" | "legacy-manifest">, message: string) {
    super(code, message);
    this.name = "ManifestStructureError";
  }
}

export class ArtifactVerificationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ArtifactVerificationError";
  }
}

export type ArtifactFetchErrorCode = "no-servers" | "invalid-server" | "verified-artifact-unavailable";

export class ArtifactFetchError extends Error {
  readonly code: ArtifactFetchErrorCode;
  constructor(code: ArtifactFetchErrorCode, message: string) {
    super(message);
    this.name = "ArtifactFetchError";
    this.code = code;
  }
}
