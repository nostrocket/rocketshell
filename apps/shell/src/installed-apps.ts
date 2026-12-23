import type { ManifestProvenance, NappletManifest } from "@platform/napplet-manifest";

export interface InstalledAppInfo {
  readonly catalogId: string;
  readonly artifactHash: string;
  readonly title: string;
  readonly description: string;
  readonly builtIn: boolean;
  readonly provenance: ManifestProvenance["type"];
  readonly authorPubkey?: string;
  readonly requiredDomains: readonly string[];
  readonly optionalDomains: readonly string[];
}

export const REMOVED_APPS_STORAGE_KEY = "shell.removed-apps.v1";

type RemovedStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export const parseRemovedAppIds = (raw: string | null): readonly string[] => {
  if (raw === null) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return [...new Set(parsed.filter((value): value is string => typeof value === "string" && value.length > 0))];
  } catch {
    return [];
  }
};

export const readRemovedAppIds = (storage: RemovedStorage): readonly string[] =>
  parseRemovedAppIds(storage.getItem(REMOVED_APPS_STORAGE_KEY));

export const addRemovedAppId = (storage: RemovedStorage, catalogId: string): readonly string[] => {
  const next = [...new Set([...readRemovedAppIds(storage), catalogId])];
  try { storage.setItem(REMOVED_APPS_STORAGE_KEY, JSON.stringify(next)); } catch { /* storage unavailable */ }
  return next;
};

export const clearRemovedAppIds = (storage: RemovedStorage): void => {
  try { storage.removeItem(REMOVED_APPS_STORAGE_KEY); } catch { /* storage unavailable */ }
};

export const appTitle = (manifest: NappletManifest, fallback: string): string =>
  manifest.title ?? (manifest.kind === 35129 ? manifest.dTag : fallback);

export const installedAppFromRecord = (
  record: {
    readonly catalogId: string;
    readonly artifactHash: string;
    readonly manifest: NappletManifest;
    readonly provenance: ManifestProvenance;
  },
  builtIn: boolean
): InstalledAppInfo => {
  const authorPubkey = record.provenance.type === "remote"
    ? record.provenance.event.pubkey
    : record.manifest.pubkey;
  return {
    catalogId: record.catalogId,
    artifactHash: record.artifactHash,
    title: appTitle(record.manifest, record.catalogId),
    description: record.manifest.description,
    builtIn,
    provenance: record.provenance.type,
    ...(authorPubkey ? { authorPubkey } : {}),
    requiredDomains: record.manifest.requiredDomains,
    optionalDomains: record.manifest.optionalDomains
  };
};
