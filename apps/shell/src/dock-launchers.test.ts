import { describe, expect, it } from "vitest";
import { nip19 } from "nostr-tools";
import type { InstallationRecord } from "@platform/napplet-gateway";
import type { ManifestProvenance, NappletManifest } from "@platform/napplet-manifest";
import { parseManifestStructure } from "@platform/napplet-manifest";
import { dockLauncherFromManifest } from "./dock-launchers.js";

const PUBKEY = "b".repeat(64);
const ARTIFACT_HASH = "d".repeat(64);
const CATALOG_ID = "cat_" + "e".repeat(64);
const EVENT_ID = "a".repeat(64);

const manifestFor = (kind: 5129 | 15129 | 35129, extraTags: string[][] = [], dTag = "example-napplet", remote = true): NappletManifest =>
  parseManifestStructure({
    kind,
    content: "Example napplet",
    tags: [
      ...(kind === 35129 ? [["d", dTag]] : []),
      ["x", ARTIFACT_HASH],
      ...extraTags
    ],
    ...(remote ? { id: EVENT_ID, pubkey: PUBKEY, created_at: 1, sig: "c".repeat(128) } : {})
  } as never);

const installation = (
  kind: 5129 | 15129 | 35129,
  options: {
    extraTags?: string[][];
    html?: string;
    provenance?: ManifestProvenance;
    title?: string;
    dTag?: string;
  } = {}
): InstallationRecord => {
  const provenance: ManifestProvenance = options.provenance ?? {
    type: "remote",
    event: {
      id: EVENT_ID, pubkey: PUBKEY, created_at: 1, kind,
      tags: [["d", options.dTag ?? "example-napplet"], ["x", ARTIFACT_HASH]],
      content: "Example napplet", sig: "c".repeat(128)
    }
  };
  const manifest = manifestFor(kind, options.extraTags ?? [], options.dTag, provenance.type === "remote");
  return {
    installationId: "installation",
    catalogId: CATALOG_ID,
    artifactHash: ARTIFACT_HASH,
    kind,
    manifest: options.title !== undefined ? { ...manifest, title: options.title } : manifest,
    provenance,
    namespacePrelude: "",
    exposedDomains: [],
    artifact: {
      artifactHash: ARTIFACT_HASH,
      mediaType: "text/html",
      bytes: new TextEncoder().encode(options.html ?? "<html></html>")
    },
    committedAt: 1
  };
};

const relays = ["wss://relay.example"];

describe("dock launcher manifest metadata", () => {
  it("builds a signed named coordinate from the verified manifest", () => {
    const launcher = dockLauncherFromManifest(installation(35129, { title: "Manifest title" }), relays, "/shell/");
    expect(launcher.catalogId).toBe(CATALOG_ID);
    expect(launcher.coordinate).toBeDefined();
    const decoded = nip19.decode(launcher.coordinate!);
    expect(decoded.type).toBe("naddr");
    if (decoded.type !== "naddr") return;
    expect(decoded.data).toMatchObject({
      kind: 35129, identifier: "example-napplet", pubkey: PUBKEY, relays
    });
  });

  it("does not fabricate a coordinate for trusted-local built-ins", () => {
    const manifest = manifestFor(35129, [], "example-napplet");
    const launcher = dockLauncherFromManifest(installation(35129, {
      provenance: { type: "local", template: { kind: 35129, tags: [["d", "example-napplet"], ["x", ARTIFACT_HASH]], content: "Example napplet" } }
    }), relays, "/shell/");
    expect(launcher.catalogId).toBe(CATALOG_ID);
    expect(launcher.dTag).toBe("example-napplet");
    expect(launcher.coordinate).toBeUndefined();
    expect(launcher.title).toBe("example-napplet");
    expect(manifest.dTag).toBe("example-napplet");
  });

  it("uses root and snapshot references for non-named remote manifests", () => {
    const root = dockLauncherFromManifest(installation(15129, {
      provenance: {
        type: "local", template: { kind: 15129, tags: [["x", ARTIFACT_HASH]], content: "Root" }
      }
    }), relays, "/");
    expect(root.coordinate).toBeUndefined();
    expect(root.dTag).toBeUndefined();

    const rootRemote = dockLauncherFromManifest(installation(15129), relays, "/");
    const decodedRoot = nip19.decode(rootRemote.coordinate!);
    expect(decodedRoot.type).toBe("naddr");
    if (decodedRoot.type === "naddr") expect(decodedRoot.data).toMatchObject({ kind: 15129, pubkey: PUBKEY, identifier: "" });

    const snapshot = dockLauncherFromManifest(installation(5129), relays, "/");
    const decodedSnapshot = nip19.decode(snapshot.coordinate!);
    expect(decodedSnapshot.type).toBe("nevent");
    if (decodedSnapshot.type === "nevent") expect(decodedSnapshot.data).toMatchObject({ id: EVENT_ID, kind: 5129 });
  });

  it("uses signed title and initial letter", () => {
    const launcher = dockLauncherFromManifest(installation(35129, { extraTags: [["title", "Discover prints"]] }), relays, "/shell/");
    expect(launcher).toMatchObject({ dTag: "example-napplet", title: "Discover prints", initial: "D" });
  });

  it("uses embedded data icon from the single verified artifact", () => {
    const icon = "data:image/svg+xml,%3Csvg%3E%3C/svg%3E";
    const launcher = dockLauncherFromManifest(installation(35129, {
      html: `<html><head><link href="${icon}" rel="shortcut icon"></head></html>`
    }), relays, "/shell/");
    expect(launcher.iconUrl).toBe(icon);
  });

  it("ignores non-embedded or external icon references", () => {
    expect(dockLauncherFromManifest(installation(35129, {
      html: '<link rel="icon" href="./assets/app.png?v=1">'
    }), relays, "/shell/")).not.toHaveProperty("iconUrl");
    expect(dockLauncherFromManifest(installation(35129, {
      html: '<link rel="icon" href="https://outside.example/icon.png">'
    }), relays, "/shell/")).not.toHaveProperty("iconUrl");
  });
});
