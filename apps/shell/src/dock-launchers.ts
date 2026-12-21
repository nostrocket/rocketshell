import { nip19 } from "nostr-tools";
import type { InstallationRecord } from "@platform/napplet-gateway";

export interface DockLauncher {
  readonly catalogId: string;
  /** Signed-manifest reference for remote installs; absent for trusted-local built-ins. */
  readonly coordinate?: string;
  /** Display-only named manifest identifier. Never used as catalog or window identity. */
  readonly dTag?: string;
  readonly title: string;
  readonly iconUrl?: string;
  readonly initial: string;
  readonly builtIn?: boolean;
}

const linkAttribute = (tag: string, name: string): string | undefined => {
  const match = tag.match(new RegExp(`\\s${name}\\s*=\\s*(["'])(.*?)\\1`, "i"));
  return match?.[2];
};

const documentFavicon = (record: InstallationRecord): string | undefined => {
  const document = new TextDecoder().decode(record.artifact.bytes);
  for (const match of document.matchAll(/<link\b[^>]*>/gi)) {
    const rel = linkAttribute(match[0], "rel")?.toLowerCase().split(/\s+/);
    const href = linkAttribute(match[0], "href")?.trim();
    if (!rel?.includes("icon") || !href) continue;
    // A NIP-5D artifact is one self-contained index.html; only embedded icons
    // are usable without separate routed assets.
    if (/^data:image\//i.test(href)) return href;
  }
  return undefined;
};

const remoteCoordinate = (record: InstallationRecord, relays: readonly string[]): string | undefined => {
  if (record.provenance.type !== "remote") return undefined;
  const manifest = record.manifest;
  if (manifest.pubkey === undefined) return undefined;
  if (manifest.kind === 35129) {
    return nip19.naddrEncode({
      kind: 35129, pubkey: manifest.pubkey, identifier: manifest.dTag, relays: [...relays]
    });
  }
  if (manifest.kind === 15129) {
    return nip19.naddrEncode({
      kind: 15129, pubkey: manifest.pubkey, identifier: "", relays: [...relays]
    });
  }
  if (manifest.eventId === undefined) return undefined;
  return nip19.neventEncode({ id: manifest.eventId, kind: 5129, relays: [...relays] });
};

export const dockLauncherFromManifest = (
  record: InstallationRecord,
  relays: readonly string[],
  _applicationBase: string
): DockLauncher => {
  const coordinate = remoteCoordinate(record, relays);
  const title = record.manifest.title ?? (record.manifest.kind === 35129 ? record.manifest.dTag : record.catalogId);
  const iconUrl = documentFavicon(record);
  return {
    catalogId: record.catalogId,
    ...(coordinate !== undefined ? { coordinate } : {}),
    ...(record.manifest.kind === 35129 ? { dTag: record.manifest.dTag } : {}),
    title,
    ...(iconUrl ? { iconUrl } : {}),
    initial: Array.from(title.trim())[0]?.toLocaleUpperCase() ?? "?"
  };
};
