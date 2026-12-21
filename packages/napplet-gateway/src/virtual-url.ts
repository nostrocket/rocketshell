import { isCatalogIdentifier, isSha256Hex } from "@platform/napplet-manifest";
import { NAPPLET_ARTIFACT_FILENAME } from "./types.js";

export const NAPPLET_ROUTE_SEGMENT = "__napplet__";

export interface VirtualNappletLocation {
  readonly catalogId: string;
  readonly artifactHash: string;
  readonly path: typeof NAPPLET_ARTIFACT_FILENAME;
}

const scopedPath = (pathname: string, scopePath: string): string | undefined => {
  const base = scopePath.endsWith("/") ? scopePath : scopePath + "/";
  return pathname.startsWith(base) ? pathname.slice(base.length) : undefined;
};

export function isVirtualNappletPath(url: URL, scopePath: string): boolean {
  const rest = scopedPath(url.pathname, scopePath);
  if (rest === undefined) return false;
  const first = rest.split("/", 1)[0];
  return first === NAPPLET_ROUTE_SEGMENT;
}

export function virtualNappletUrl(base: string, catalogId: string, artifactHash: string): string {
  if (!isCatalogIdentifier(catalogId)) throw new TypeError("Catalog identifier must be cat_<64 lowercase hex>");
  if (!isSha256Hex(artifactHash)) throw new TypeError("Artifact hash must be 64 lowercase hex characters");
  const normalizedBase = base.endsWith("/") ? base : base + "/";
  return normalizedBase + NAPPLET_ROUTE_SEGMENT + "/" + catalogId + "/" + artifactHash + "/" + NAPPLET_ARTIFACT_FILENAME;
}

export function parseVirtualNappletUrl(url: URL, scopePath: string): VirtualNappletLocation | undefined {
  const rest = scopedPath(url.pathname, scopePath);
  if (rest === undefined) return undefined;
  const parts = rest.split("/");
  if (parts.length !== 4) return undefined;
  const [segment, catalogId, artifactHash, path] = parts;
  if (segment !== NAPPLET_ROUTE_SEGMENT || catalogId === undefined || artifactHash === undefined || path === undefined) return undefined;
  if (!isCatalogIdentifier(catalogId)) return undefined;
  if (!isSha256Hex(artifactHash)) return undefined;
  if (path !== NAPPLET_ARTIFACT_FILENAME) return undefined;
  return { catalogId, artifactHash, path: NAPPLET_ARTIFACT_FILENAME };
}
