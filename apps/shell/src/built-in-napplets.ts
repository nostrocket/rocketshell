import {
  PackageInstaller,
  type InstallationRecord,
  type PackageStore
} from "@platform/napplet-gateway";
import {
  computeCatalogId,
  sha256Hex,
  verifyLocalManifestTemplate,
  type ManifestTemplate,
  type NappletManifest
} from "@platform/napplet-manifest";

export interface BuiltInRegistryArchetype {
  readonly slug: string;
  readonly convention: string;
  readonly params: readonly string[];
}

export interface RegistryNapplet {
  readonly name: string;
  readonly dTag: string;
  readonly title?: string;
  readonly description: string;
  readonly artifactHash: string;
  readonly url: string;
  readonly requires: readonly string[];
  readonly optional: readonly string[];
  readonly archetypes: readonly BuiltInRegistryArchetype[];
  readonly template: ManifestTemplate;
}

interface NappletRegistry { readonly version: 2; readonly napplets: readonly RegistryNapplet[] }
export type BuiltInRegistryName = "napplets.json" | "napplets.dev.json";

export interface BuiltInInstallOptions {
  /** Bare NAP domains the shell policy actually wires into the injected namespace. */
  readonly wiredDomains: readonly string[];
  readonly missingRequiredDomainPolicy?: "reject" | "warn";
  readonly onWarning?: (warning: string) => void;
}

const readRegistry = async (base: string, name: BuiltInRegistryName): Promise<NappletRegistry> => {
  const registryUrl = `${base}${name}`;
  try {
    const response = await fetch(registryUrl, { cache: "no-store" });
    if (!response.ok) {
      console.warn("Built-in Napplet registry request failed", { registryUrl, status: response.status });
      if (name === "napplets.dev.json") {
        throw new Error(`Built-in Napplet development registry unavailable: HTTP ${response.status}`);
      }
      return { version: 2, napplets: [] };
    }
    const value = await response.json() as NappletRegistry;
    if (value.version === 2 && Array.isArray(value.napplets)) return value;
    console.warn("Built-in Napplet registry has invalid shape", { registryUrl });
  } catch (error) {
    console.warn("Built-in Napplet registry is unavailable", { registryUrl, error });
    if (name === "napplets.dev.json") throw error;
  }
  return { version: 2, napplets: [] };
};

const sameJson = (left: unknown, right: unknown): boolean => JSON.stringify(left) === JSON.stringify(right);

function validateEntry(entry: RegistryNapplet): void {
  if (!entry || typeof entry !== "object" || typeof entry.dTag !== "string" || entry.dTag.length === 0
    || typeof entry.url !== "string" || entry.url.length === 0
    || typeof entry.artifactHash !== "string"
    || !entry.template || typeof entry.template !== "object") {
    throw new Error("Built-in Napplet registry entry is invalid");
  }
}

function matchesRegistryMetadata(manifest: NappletManifest, entry: RegistryNapplet): boolean {
  if (manifest.kind !== 35129 || manifest.dTag !== entry.dTag) return false;
  if (manifest.artifactHash !== entry.artifactHash) return false;
  if (manifest.description !== entry.description) return false;
  if ((manifest.title ?? undefined) !== (entry.title ?? undefined)) return false;
  if (!sameJson(manifest.requiredDomains, entry.requires)) return false;
  if (!sameJson(manifest.optionalDomains, entry.optional)) return false;
  const expectedContracts = entry.archetypes
    .map((item) => JSON.stringify({ convention: item.convention, params: [...item.params] }))
    .sort();
  const actualContracts = manifest.contracts
    .map((item) => JSON.stringify({ convention: item.convention, params: [...item.params] }))
    .sort();
  const expectedSlugs = [...new Set(entry.archetypes.map((item) => item.slug))].sort();
  const actualSlugs = [...new Set(manifest.archetypes)].sort();
  return sameJson(expectedSlugs, actualSlugs) && sameJson(expectedContracts, actualContracts)
    && manifest.intents.length === entry.archetypes.length;
}

const matchesRecord = (record: InstallationRecord | undefined, verified: ReturnType<typeof verifyLocalManifestTemplate>, entry: RegistryNapplet, catalogId: string): boolean =>
  record !== undefined
  && record.catalogId === catalogId
  && record.artifactHash === entry.artifactHash
  && record.kind === 35129
  && record.provenance.type === "local"
  && sameJson(record.provenance.template.tags, entry.template.tags)
  && record.provenance.template.content === entry.template.content
  && matchesRegistryMetadata(record.manifest, entry)
  && record.manifest.rawTags.length === verified.manifest.rawTags.length;

export async function installBuiltInNapplets(
  store: PackageStore,
  applicationBase: string,
  registryName: BuiltInRegistryName = "napplets.json",
  options: BuiltInInstallOptions = { wiredDomains: [] }
): Promise<readonly string[]> {
  const registry = await readRegistry(applicationBase, registryName);
  const installed: string[] = [];
  for (const napplet of registry.napplets) {
    validateEntry(napplet);
    const verified = verifyLocalManifestTemplate(napplet.template);
    const manifest = verified.manifest;
    if (!matchesRegistryMetadata(manifest, napplet)) {
      throw new Error(`Built-in Napplet registry metadata does not match template: ${napplet.dTag}`);
    }
    const catalogId = await computeCatalogId(verified);
    const existing = await store.getActive(catalogId);
    if (matchesRecord(existing, verified, napplet, catalogId)) {
      installed.push(catalogId);
      continue;
    }
    const committed = await store.get(catalogId, napplet.artifactHash);
    if (matchesRecord(committed, verified, napplet, catalogId)) {
      await store.activate(catalogId, napplet.artifactHash);
      const active = await store.getActive(catalogId);
      if (!matchesRecord(active, verified, napplet, catalogId)) {
        throw new Error(`Built-in Napplet activation failed: ${napplet.dTag}`);
      }
      installed.push(catalogId);
      continue;
    }
    const response = await fetch(napplet.url, { cache: "no-store" });
    if (!response.ok) throw new Error(`Built-in Napplet artifact unavailable: ${napplet.dTag}/index.html`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (await sha256Hex(bytes) !== napplet.artifactHash) {
      throw new Error(`Built-in Napplet artifact changed: ${napplet.dTag}/index.html`);
    }
    const installer = new PackageInstaller(store, {
      wiredDomains: options.wiredDomains,
      missingRequiredDomainPolicy: options.missingRequiredDomainPolicy ?? "reject",
      allowTrustedLocalTemplates: true,
      ...(options.onWarning !== undefined ? { onWarning: options.onWarning } : {})
    });
    await installer.installLocal(napplet.template, bytes, {
      randomId: () => `built-in-${napplet.dTag}-${napplet.artifactHash}`,
      replaceExisting: committed !== undefined || existing !== undefined
    });
    const active = await store.getActive(catalogId);
    if (!matchesRecord(active, verified, napplet, catalogId)) {
      throw new Error(`Built-in Napplet activation failed: ${napplet.dTag}`);
    }
    installed.push(catalogId);
  }
  return installed;
}
