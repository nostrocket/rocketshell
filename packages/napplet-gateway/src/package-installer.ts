import {
  computeCatalogId,
  verifyArtifactBytes,
  verifyLocalManifestTemplate,
  verifyManifestEvent,
  type EventVerifier,
  type ManifestKind,
  type ManifestTemplate,
  type SignedManifestEvent,
  type VerifiedManifest,
} from "@platform/napplet-manifest";
import type { InstallationRecord, PackageStore, StoredArtifact } from "./types.js";

export interface InstallOptions {
  readonly activate?: boolean;
  readonly now?: () => number;
  readonly randomId?: () => string;
  readonly replaceExisting?: boolean;
}

export interface PackageInstallerOptions {
  /** Test-only injection point. Production defaults to real NIP-01 event verification. */
  readonly verifyEvent?: EventVerifier;
  /** Bare NAP domains the shell policy actually wires into the injected namespace. */
  readonly wiredDomains?: readonly string[];
  readonly missingRequiredDomainPolicy?: "reject" | "warn";
  readonly onWarning?: (warning: string) => void;
  /**
   * Explicit trusted-local policy for built-in napplets. Remote installs verify
   * signed manifest events and never enable this exception.
   */
  readonly allowTrustedLocalTemplates?: boolean;
}

export class TrustedLocalInstallationError extends Error {
  constructor() {
    super("Trusted-local manifest templates require an explicit built-in installation policy");
    this.name = "TrustedLocalInstallationError";
  }
}

export class MissingRequiredDomainError extends Error {
  readonly domain: string;
  constructor(domain: string) {
    super("Napplet requires an unwired NAP domain: " + domain);
    this.name = "MissingRequiredDomainError";
    this.domain = domain;
  }
}

function resolveDomains(
  manifest: VerifiedManifest["manifest"],
  wiredDomains: readonly string[],
  policy: "reject" | "warn"
): { readonly exposedDomains: readonly string[]; readonly warnings: readonly string[] } {
  const wired = new Set(wiredDomains);
  const warnings: string[] = [];
  for (const domain of manifest.requiredDomains) {
    if (wired.has(domain)) continue;
    if (policy === "reject") throw new MissingRequiredDomainError(domain);
    warnings.push("Napplet requires an unwired NAP domain: " + domain);
  }
  const exposed: string[] = [];
  const seen = new Set<string>();
  // NAP-SHELL is mandatory for every napplet when the host wires it.
  if (wired.has("shell")) { seen.add("shell"); exposed.push("shell"); }
  for (const domain of [...manifest.requiredDomains, ...manifest.optionalDomains]) {
    if (!wired.has(domain) || seen.has(domain)) continue;
    seen.add(domain);
    exposed.push(domain);
  }
  return { exposedDomains: exposed, warnings };
}

export class PackageInstaller {
  readonly #store: PackageStore;
  readonly #options: PackageInstallerOptions;

  constructor(store: PackageStore, options: PackageInstallerOptions = {}) {
    this.#store = store;
    this.#options = options;
  }

  /** Install a signed remote manifest after real NIP-01 signature verification. */
  async install(event: SignedManifestEvent, bytes: Uint8Array, options: InstallOptions = {}): Promise<InstallationRecord> {
    const verified = verifyManifestEvent(event, this.#options.verifyEvent);
    return this.#persist(verified, bytes, options);
  }

  /** Install a trusted-local manifest template without fabricating event identity. */
  async installLocal(template: ManifestTemplate, bytes: Uint8Array, options: InstallOptions = {}): Promise<InstallationRecord> {
    if (this.#options.allowTrustedLocalTemplates !== true) throw new TrustedLocalInstallationError();
    const verified = verifyLocalManifestTemplate(template);
    return this.#persist(verified, bytes, options);
  }

  async #persist(verified: VerifiedManifest, bytes: Uint8Array, options: InstallOptions): Promise<InstallationRecord> {
    const { manifest } = verified;
    await verifyArtifactBytes(manifest, bytes);
    const { exposedDomains, warnings } = resolveDomains(
      manifest,
      this.#options.wiredDomains ?? [],
      this.#options.missingRequiredDomainPolicy ?? "reject"
    );
    for (const warning of warnings) this.#options.onWarning?.(warning);
    const catalogId = await computeCatalogId(verified);
    const installationId = options.randomId?.() ?? crypto.randomUUID();
    const artifact: StoredArtifact = {
      artifactHash: manifest.artifactHash,
      mediaType: "text/html",
      bytes: bytes.slice(),
    };
    const kind: ManifestKind = manifest.kind;
    const record: InstallationRecord = {
      installationId,
      catalogId,
      artifactHash: manifest.artifactHash,
      kind,
      manifest,
      provenance: verified.provenance,
      namespacePrelude: "",
      exposedDomains,
      artifact,
      committedAt: options.now?.() ?? Date.now(),
    };
    await this.#store.stage(record, options.replaceExisting === undefined ? {} : { replaceExisting: options.replaceExisting });
    try {
      await this.#store.commit(installationId);
      if (options.activate !== false) await this.#store.activate(record.catalogId, record.artifactHash);
      return record;
    } catch (error) {
      await this.#store.discard(installationId);
      throw error;
    }
  }
}
