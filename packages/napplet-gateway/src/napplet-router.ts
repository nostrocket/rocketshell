import { verifyArtifactBytes } from "@platform/napplet-manifest";
import { rawArtifactResponse } from "./response-builder.js";
import type { PackageStore } from "./types.js";
import { isVirtualNappletPath, parseVirtualNappletUrl } from "./virtual-url.js";

const notFound = (): Response => new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });

export async function routeNappletRequest(request: Request, scopePath: string, store: PackageStore): Promise<Response | undefined> {
  if (request.method !== "GET") return undefined;
  const url = new URL(request.url);
  if (!isVirtualNappletPath(url, scopePath)) return undefined;
  const location = parseVirtualNappletUrl(url, scopePath);
  if (!location) return notFound();
  const installation = await store.get(location.catalogId, location.artifactHash);
  if (!installation || installation.artifactHash !== location.artifactHash) return notFound();
  const artifact = installation.artifact;
  try {
    await verifyArtifactBytes(installation.manifest, artifact.bytes);
  } catch {
    return notFound();
  }
  return rawArtifactResponse(artifact);
}
