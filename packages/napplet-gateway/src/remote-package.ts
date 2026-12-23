import {
  DEFAULT_MAX_ARTIFACT_BYTES,
  computeCatalogId,
  fetchVerifiedArtifact,
  verifyManifestEvent,
  type ArtifactFetchProgress,
  type EventVerifier,
  type SignedManifestEvent,
} from "@platform/napplet-manifest";
import { PackageInstaller } from "./package-installer.js";
import type { InstallationRecord, PackageStore } from "./types.js";

export const MAX_REMOTE_ARTIFACT_BYTES = DEFAULT_MAX_ARTIFACT_BYTES;
const FETCH_TIMEOUT_MS = 120_000;

export interface RemotePackageOptions {
  readonly fetch?: typeof fetch;
  readonly verifyEvent?: EventVerifier;
  readonly allowHttpLocalhost?: boolean;
  /** Shell-configured Blossom servers used when a manifest has no usable server hints. */
  readonly fallbackServers?: readonly string[];
  readonly maxBytes?: number;
  readonly signal?: AbortSignal;
  readonly wiredDomains?: readonly string[];
  readonly missingRequiredDomainPolicy?: "reject" | "warn";
  readonly onWarning?: (warning: string) => void;
  /** Presentation-only observation of real artifact fetch and verification attempts. */
  readonly onArtifactProgress?: (progress: ArtifactFetchProgress) => void;
  readonly now?: () => number;
  readonly randomId?: () => string;
  /** Explicitly replace a committed record with the same catalog id and artifact hash. */
  readonly replaceExisting?: boolean;
}

export async function installRemotePackage(
  store: PackageStore,
  event: SignedManifestEvent,
  options: RemotePackageOptions = {}
): Promise<InstallationRecord> {
  const verified = verifyManifestEvent(event, options.verifyEvent);
  const catalogId = await computeCatalogId(verified);
  const existing = await store.get(catalogId, verified.manifest.artifactHash);
  if (existing?.provenance.type === "remote" && existing.provenance.event.id === event.id) {
    await store.activate(existing.catalogId, existing.artifactHash);
    return existing;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  const externalSignal = options.signal;
  const onAbort = (): void => controller.abort();
  if (externalSignal?.aborted) controller.abort();
  else externalSignal?.addEventListener("abort", onAbort, { once: true });
  let fetched;
  try {
    fetched = await fetchVerifiedArtifact(verified.manifest, {
      ...(options.allowHttpLocalhost !== undefined ? { allowLocalhostHttp: options.allowHttpLocalhost } : {}),
      ...(options.fallbackServers !== undefined ? { fallbackServers: options.fallbackServers } : {}),
      ...(options.maxBytes !== undefined ? { maxBytes: options.maxBytes } : {}),
      ...(options.fetch !== undefined ? { fetchImpl: options.fetch } : {}),
      ...(options.onArtifactProgress !== undefined ? { onProgress: options.onArtifactProgress } : {}),
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
    externalSignal?.removeEventListener("abort", onAbort);
  }
  if (fetched.artifactHash !== verified.manifest.artifactHash) throw new Error("Fetched artifact hash does not match manifest");
  const installer = new PackageInstaller(store, {
    ...(options.verifyEvent !== undefined ? { verifyEvent: options.verifyEvent } : {}),
    ...(options.wiredDomains !== undefined ? { wiredDomains: options.wiredDomains } : {}),
    ...(options.missingRequiredDomainPolicy !== undefined ? { missingRequiredDomainPolicy: options.missingRequiredDomainPolicy } : {}),
    ...(options.onWarning !== undefined ? { onWarning: options.onWarning } : {}),
  });
  return installer.install(event, fetched.bytes, {
    ...(options.now !== undefined ? { now: options.now } : {}),
    ...(options.randomId !== undefined ? { randomId: options.randomId } : {}),
    ...(options.replaceExisting !== undefined ? { replaceExisting: options.replaceExisting } : {}),
  });
}
