export const NAPPLET_KIND_SNAPSHOT = 5129 as const;
export const NAPPLET_KIND_ROOT = 15129 as const;
export const NAPPLET_KIND_NAMED = 35129 as const;
export type ManifestKind = typeof NAPPLET_KIND_SNAPSHOT | typeof NAPPLET_KIND_ROOT | typeof NAPPLET_KIND_NAMED;
export const MANIFEST_KINDS: readonly ManifestKind[] = [5129, 15129, 35129];

export interface ManifestIntent {
  readonly convention: string;
  readonly archetype: string;
  readonly action: string;
  readonly params: readonly string[];
}

export interface IntentContract {
  readonly convention: string;
  readonly params: readonly string[];
}

export interface ManifestIcon {
  readonly sha256: string;
  readonly mimeType: string;
}

export interface ManifestScreenshot {
  readonly sha256: string;
  readonly mimeType?: string;
  readonly dim?: { readonly width: number; readonly height: number };
  readonly size?: number;
  readonly alt?: string;
}

export interface ManifestPreview extends ManifestScreenshot {
  readonly duration?: number;
}

export interface ManifestSourceArchive {
  readonly url: string;
  readonly sha256: string;
  readonly mimeType: string;
}

/**
 * Presentation and provenance metadata parsed per NIP-5D. Current shell UI
 * intentionally renders generic artwork and does not fetch/display icons,
 * screenshots, or previews (M-05); any future renderer must verify SHA-256 and
 * decode the declared type before display.
 */
export interface ManifestMetadata {
  readonly icon?: ManifestIcon;
  readonly screenshots: readonly ManifestScreenshot[];
  readonly preview?: ManifestPreview;
  readonly source?: string;
  readonly sourceCommit?: string;
  readonly sourceArchive?: ManifestSourceArchive;
  readonly lineageRoot?: string;
  readonly lineageParent?: string;
}

interface NappletManifestBase {
  readonly kind: ManifestKind;
  readonly artifactHash: string;
  readonly description: string;
  readonly title?: string;
  readonly archetypes: readonly string[];
  readonly intents: readonly ManifestIntent[];
  readonly contracts: readonly IntentContract[];
  readonly requiredDomains: readonly string[];
  readonly optionalDomains: readonly string[];
  readonly servers: readonly string[];
  readonly metadata: ManifestMetadata;
  readonly rawTags: readonly (readonly string[])[];
  readonly warnings: readonly string[];
  readonly eventId?: string;
  readonly pubkey?: string;
  readonly createdAt?: number;
}

export interface NamedNappletManifest extends NappletManifestBase {
  readonly kind: typeof NAPPLET_KIND_NAMED;
  readonly dTag: string;
}

export interface RootNappletManifest extends NappletManifestBase {
  readonly kind: typeof NAPPLET_KIND_ROOT;
  readonly dTag?: never;
}

export interface SnapshotNappletManifest extends NappletManifestBase {
  readonly kind: typeof NAPPLET_KIND_SNAPSHOT;
  readonly dTag?: never;
}

export type NappletManifest = NamedNappletManifest | RootNappletManifest | SnapshotNappletManifest;

export interface SignedManifestEvent {
  readonly id: string;
  readonly pubkey: string;
  readonly created_at: number;
  readonly kind: number;
  readonly tags: readonly (readonly string[])[];
  readonly content: string;
  readonly sig: string;
}

export interface ManifestTemplate {
  readonly kind: number;
  readonly tags: readonly (readonly string[])[];
  readonly content: string;
  readonly created_at?: number;
}

export type ManifestProvenance =
  | { readonly type: "remote"; readonly event: SignedManifestEvent }
  | { readonly type: "local"; readonly template: ManifestTemplate };

export interface VerifiedManifest {
  readonly manifest: NappletManifest;
  readonly provenance: ManifestProvenance;
}

export type EventVerifier = (event: SignedManifestEvent) => boolean;

export interface RuntimeIdentity {
  readonly kind: ManifestKind;
  readonly artifactHash: string;
  readonly dTag?: string;
  readonly pubkey?: string;
  readonly eventId?: string;
}

export interface Nip5dTuple {
  readonly artifactHash: string;
  readonly dTag?: string;
}
