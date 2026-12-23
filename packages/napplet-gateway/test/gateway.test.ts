import { beforeEach, describe, expect, it, vi } from "vitest";
import { IDBFactory } from "fake-indexeddb";
import {
  ArtifactFetchError,
  ArtifactVerificationError,
  LegacyManifestError,
  ManifestSignatureError,
  isCatalogIdentifier,
  type ManifestTemplate,
} from "@platform/napplet-manifest";
import { createPlatformTelemetry } from "@project/platform-nap-contract";
import {
  IndexedDbPackageStore,
  MemoryPackageStore,
  MissingRequiredDomainError,
  NappletWindowManager,
  PackageInstaller,
  SERVICE_WORKER_PROTOCOL_VERSION,
  TrustedLocalInstallationError,
  installRemotePackage,
  parseWorkerRequest,
  rawArtifactResponse,
  routeNappletRequest,
  sha256Hex,
  virtualNappletUrl,
  type InstallationRecord,
  type PackageStore,
  type StoredArtifact,
} from "../src/index.js";
import { SECOND_SECRET_KEY, signedArtifact, signManifest } from "./fixtures.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const WIRED_DOMAINS = ["identity", "theme", "relay", "outbox", "storage", "resource", "config", "intent", "inc", "link", "upload"] as const;

function stubDom() {
  interface StubElement {
    append: ReturnType<typeof vi.fn>;
    remove: ReturnType<typeof vi.fn>;
    className: string;
    hidden: boolean;
    dataset: Record<string, string>;
    style: { gridColumn: string; gridRow: string };
  }
  interface StubIframe {
    setAttribute: ReturnType<typeof vi.fn>;
    dataset: Record<string, string>;
    contentWindow: object;
    title: string;
    srcdoc: string;
    focus: ReturnType<typeof vi.fn>;
    onload: null | (() => void);
  }
  const elements: StubElement[] = [];
  const iframes: StubIframe[] = [];
  const createElement = vi.fn((tag: string) => {
    if (tag === "article") {
      const element: StubElement = { append: vi.fn(), remove: vi.fn(), className: "", hidden: false, dataset: {}, style: { gridColumn: "", gridRow: "" } };
      elements.push(element);
      return element;
    }
    if (tag === "iframe") {
      const iframe: StubIframe = { setAttribute: vi.fn(), dataset: {}, contentWindow: {}, title: "", srcdoc: "", focus: vi.fn(), onload: null };
      iframes.push(iframe);
      return iframe;
    }
    return { append: vi.fn(), remove: vi.fn(), className: "", textContent: "", innerHTML: "", dataset: {}, setAttribute: vi.fn(), addEventListener: vi.fn(), type: "", style: {} };
  });
  vi.stubGlobal("document", { createElement });
  return { elements, iframes, createElement };
}

async function installFixture(store: PackageStore, input: Parameters<typeof signedArtifact>[0] = {}, options: { wiredDomains?: readonly string[]; randomId?: string } = {}): Promise<{ installed: InstallationRecord; fixture: Awaited<ReturnType<typeof signedArtifact>> }> {
  const fixture = await signedArtifact(input);
  const installer = new PackageInstaller(store, { wiredDomains: options.wiredDomains ?? WIRED_DOMAINS });
  const installed = await installer.install(fixture.event, fixture.bytes, {
    ...(options.randomId !== undefined ? { randomId: () => options.randomId as string } : {}),
  });
  return { installed, fixture };
}

function installBare(store: PackageStore, event: Awaited<ReturnType<typeof signedArtifact>>["event"], bytes: Uint8Array, extra: ConstructorParameters<typeof PackageInstaller>[1] = {}) {
  return new PackageInstaller(store, { wiredDomains: WIRED_DOMAINS, ...extra }).install(event, bytes);
}

describe("package gateway", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("verifies, commits, and atomically activates package by catalog identity", async () => {
    const store = new MemoryPackageStore();
    const { installed, fixture } = await installFixture(store, {}, { randomId: "install-1" });
    expect(isCatalogIdentifier(installed.catalogId)).toBe(true);
    expect(installed.artifactHash).toBe(fixture.artifactHash);
    expect(installed.artifact.bytes).toEqual(fixture.bytes);
    expect(installed.provenance).toEqual({ type: "remote", event: fixture.event });
    const active = await store.getActive(installed.catalogId);
    expect(active?.installationId).toBe("install-1");
    expect(active?.artifactHash).toBe(installed.artifactHash);
    expect(active?.artifactHash).toBe(fixture.artifactHash);
  });

  it("rejects invalid signatures by default and allows only explicit test verifier injection", async () => {
    const store = new MemoryPackageStore();
    const fixture = await signedArtifact();
    const tampered = { ...fixture.event, content: fixture.event.content + " tampered" };
    await expect(new PackageInstaller(store, { wiredDomains: WIRED_DOMAINS }).install(tampered, fixture.bytes)).rejects.toBeInstanceOf(ManifestSignatureError);
    const injected = new PackageInstaller(store, { wiredDomains: WIRED_DOMAINS, verifyEvent: () => true });
    await expect(injected.install(tampered, fixture.bytes)).resolves.toBeDefined();
  });

  it("replaces same-artifact metadata only when explicitly requested", async () => {
    const store = new MemoryPackageStore();
    const fixture = await signedArtifact();
    const installer = new PackageInstaller(store, { wiredDomains: WIRED_DOMAINS });
    const first = await installer.install(fixture.event, fixture.bytes, { randomId: () => "install-1" });
    const updated = signManifest({
      kind: 35129,
      tags: [["d", "hello/world"], ["x", fixture.artifactHash], ["title", "Updated title"]],
      content: "Updated description",
    });
    await expect(installer.install(updated, fixture.bytes, { randomId: () => "install-2" })).rejects.toThrow("already committed");
    const replaced = await installer.install(updated, fixture.bytes, { randomId: () => "install-3", replaceExisting: true });
    expect(replaced.catalogId).toBe(first.catalogId);
    expect(replaced.manifest.title).toBe("Updated title");
    expect((await store.getActive(first.catalogId))?.installationId).toBe("install-3");
    expect((await store.getActive(first.catalogId))?.manifest.title).toBe("Updated title");
  });

  it("installs trusted local templates without fabricating event identity", async () => {
    const store = new MemoryPackageStore();
    const fixture = await signedArtifact({ extraTags: [["R", "identity"], ["O", "theme"]] });
    const template: ManifestTemplate = {
      kind: 35129,
      tags: [["d", "hello/world"], ["x", fixture.artifactHash], ["R", "identity"], ["O", "theme"]],
      content: "A built-in local napplet",
    };
    const denylisted = new PackageInstaller(store, { wiredDomains: WIRED_DOMAINS });
    await expect(denylisted.installLocal(template, fixture.bytes)).rejects.toBeInstanceOf(TrustedLocalInstallationError);
    const installer = new PackageInstaller(store, { wiredDomains: WIRED_DOMAINS, allowTrustedLocalTemplates: true });
    const installed = await installer.installLocal(template, fixture.bytes);
    expect(installed.provenance.type).toBe("local");
    if (installed.provenance.type !== "local") throw new Error("expected local provenance");
    expect(installed.provenance.template).toEqual({ kind: 35129, tags: template.tags.map((tag) => [...tag]), content: template.content });
    expect(installed.provenance.template).not.toHaveProperty("id");
    expect(installed.provenance.template).not.toHaveProperty("pubkey");
    expect(installed.provenance.template).not.toHaveProperty("sig");
    expect(installed.manifest.eventId).toBeUndefined();
    expect(installed.manifest.pubkey).toBeUndefined();
    expect(isCatalogIdentifier(installed.catalogId)).toBe(true);
    expect(await store.getActive(installed.catalogId)).toBeDefined();
    await expect(installer.installLocal(template, encoder.encode("wrong bytes"))).rejects.toBeInstanceOf(ArtifactVerificationError);
    const legacyTemplate: ManifestTemplate = {
      kind: 35129,
      tags: [["d", "legacy"], ["x", fixture.artifactHash], ["path", "/index.html", fixture.artifactHash]],
      content: "Legacy built-in",
    };
    await expect(installer.installLocal(legacyTemplate, fixture.bytes)).rejects.toBeInstanceOf(LegacyManifestError);
  });

  it("rejects legacy manifest tags and JSON aggregate content", async () => {
    const store = new MemoryPackageStore();
    const fixture = await signedArtifact();
    const legacyTags = signManifest({
      kind: 35129,
      tags: [["d", "legacy"], ["x", fixture.artifactHash], ["requires", "identity"]],
      content: "Legacy tags",
    });
    await expect(installBare(store, legacyTags, fixture.bytes)).rejects.toBeInstanceOf(LegacyManifestError);
    const legacyContent = signManifest({
      kind: 35129,
      tags: [["d", "legacy"], ["x", fixture.artifactHash]],
      content: JSON.stringify({ aggregateHash: fixture.artifactHash, entrypoint: "index.html", artifacts: [] }),
    });
    await expect(installBare(store, legacyContent, fixture.bytes)).rejects.toBeInstanceOf(LegacyManifestError);
    const legacyAggregateX = signManifest({
      kind: 35129,
      tags: [["d", "legacy"], ["x", fixture.artifactHash, "aggregate"]],
      content: "Legacy aggregate x tag",
    });
    await expect(installBare(store, legacyAggregateX, fixture.bytes)).rejects.toBeInstanceOf(LegacyManifestError);
  });

  it("validates R/O declarations against wired shell domains without treating them as grants", async () => {
    const fixture = await signedArtifact({
      extraTags: [["R", "identity"], ["O", "theme"], ["O", "notify"], ["O", "unknown-optional"]],
    });
    const store = new MemoryPackageStore();
    const installer = new PackageInstaller(store, { wiredDomains: ["identity", "theme"] });
    const installed = await installer.install(fixture.event, fixture.bytes);
    expect(installed.exposedDomains).toEqual(["identity", "theme"]);
    expect(installed.manifest.requiredDomains).toEqual(["identity"]);
    expect(installed.manifest.optionalDomains).toEqual(["theme", "notify", "unknown-optional"]);

    const optionalOnly = await signedArtifact({ extraTags: [["O", "notify"], ["O", "unknown"]] });
    const optionalStore = new MemoryPackageStore();
    const optionalInstalled = await new PackageInstaller(optionalStore, { wiredDomains: ["identity"] }).install(optionalOnly.event, optionalOnly.bytes);
    expect(optionalInstalled.exposedDomains).toEqual([]);

    const unknownRequired = await signedArtifact({ extraTags: [["R", "unknown-required"]] });
    await expect(new PackageInstaller(new MemoryPackageStore(), { wiredDomains: ["identity"] }).install(unknownRequired.event, unknownRequired.bytes))
      .rejects.toBeInstanceOf(MissingRequiredDomainError);

    const missingRequired = await signedArtifact({ extraTags: [["R", "identity"]] });
    const warnings: string[] = [];
    const warned = await new PackageInstaller(new MemoryPackageStore(), {
      wiredDomains: ["theme"],
      missingRequiredDomainPolicy: "warn",
      onWarning: (warning) => warnings.push(warning),
    }).install(missingRequired.event, missingRequired.bytes);
    expect(warned.exposedDomains).toEqual([]);
    expect(warnings).toEqual(["Napplet requires an unwired NAP domain: identity"]);
  });

  it("downloads signed manifest from server hints before atomic install", async () => {
    const fixture = await signedArtifact({
      html: "<!doctype html><html><head></head><body><h1>Remote</h1></body></html>",
      extraTags: [["server", "https://cdn.example/"], ["R", "identity"]],
    });
    const fetcher = vi.fn(async () => new Response(fixture.bytes.slice().buffer, { headers: { "content-type": "text/html" } }));
    const store = new MemoryPackageStore();
    const installed = await installRemotePackage(store, fixture.event, { fetch: fetcher as typeof fetch, wiredDomains: WIRED_DOMAINS });
    expect(fetcher).toHaveBeenCalledWith("https://cdn.example/" + fixture.artifactHash, expect.objectContaining({ credentials: "omit", redirect: "follow", referrerPolicy: "no-referrer" }));
    expect((await store.getActive(installed.catalogId))?.artifactHash).toBe(fixture.artifactHash);
  });

  it("rejects remote manifests with invalid signatures before network work", async () => {
    const fixture = await signedArtifact({ extraTags: [["server", "https://cdn.example/"]] });
    const tampered = { ...fixture.event, content: fixture.event.content + " tampered" };
    const fetcher = vi.fn(async () => new Response(fixture.bytes.slice().buffer));
    await expect(installRemotePackage(new MemoryPackageStore(), tampered, { fetch: fetcher as typeof fetch, wiredDomains: WIRED_DOMAINS }))
      .rejects.toBeInstanceOf(ManifestSignatureError);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("deduplicates remote install by event id and verified artifact", async () => {
    const fixture = await signedArtifact({ extraTags: [["server", "https://cdn.example/"]] });
    const fetcher = vi.fn(async () => new Response(fixture.bytes.slice().buffer));
    const store = new MemoryPackageStore();
    const first = await installRemotePackage(store, fixture.event, { fetch: fetcher as typeof fetch, wiredDomains: WIRED_DOMAINS });
    const second = await installRemotePackage(store, fixture.event, { fetch: fetcher as typeof fetch, wiredDomains: WIRED_DOMAINS });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(second.catalogId).toBe(first.catalogId);
    expect(second.installationId).toBe(first.installationId);
    expect((await store.getActive(first.catalogId))?.installationId).toBe(first.installationId);
  });

  it("falls back when a signed server returns corrupt artifact bytes", async () => {
    const fixture = await signedArtifact({
      html: "<!doctype html><html><head></head><body><h1>Verified</h1></body></html>",
      extraTags: [["server", "https://bad.example/"], ["server", "https://good.example/"]],
    });
    const fetcher = vi.fn(async (url: string | URL | Request) => new Response(String(url).includes("bad.example") ? "corrupt" : fixture.bytes.slice().buffer));
    const store = new MemoryPackageStore();
    const installed = await installRemotePackage(store, fixture.event, { fetch: fetcher as typeof fetch, wiredDomains: WIRED_DOMAINS });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(installed.artifact.bytes).toEqual(fixture.bytes);
  });

  it("rejects manifests with only insecure artifact server hints before network work", async () => {
    const fixture = await signedArtifact({ extraTags: [["server", "http://example.com/"]] });
    const fetcher = vi.fn(async () => new Response(fixture.bytes.slice().buffer));
    const error = await installRemotePackage(new MemoryPackageStore(), fixture.event, { fetch: fetcher as typeof fetch, wiredDomains: WIRED_DOMAINS }).catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(ArtifactFetchError);
    expect((error as ArtifactFetchError).code).toBe("no-servers");
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("uses shell fallback artifact servers when the manifest has no server tags", async () => {
    const fixture = await signedArtifact();
    const fetcher = vi.fn(async () => new Response(fixture.bytes.slice().buffer));
    const store = new MemoryPackageStore();
    await expect(installRemotePackage(store, fixture.event, { fetch: fetcher as typeof fetch, wiredDomains: WIRED_DOMAINS }))
      .rejects.toMatchObject({ code: "no-servers" });
    expect(fetcher).not.toHaveBeenCalled();
    const installed = await installRemotePackage(store, fixture.event, {
      fetch: fetcher as typeof fetch,
      fallbackServers: ["https://configured.example"],
      wiredDomains: WIRED_DOMAINS,
    });
    expect(fetcher).toHaveBeenCalledWith("https://configured.example/" + fixture.artifactHash, expect.objectContaining({ credentials: "omit" }));
    expect((await store.getActive(installed.catalogId))?.artifactHash).toBe(fixture.artifactHash);
  });

  it("allows loopback HTTP fallback artifact servers only when explicitly enabled", async () => {
    const fixture = await signedArtifact();
    const fetcher = vi.fn(async () => new Response(fixture.bytes.slice().buffer));
    const store = new MemoryPackageStore();
    await installRemotePackage(store, fixture.event, {
      fetch: fetcher as typeof fetch,
      fallbackServers: ["http://127.0.0.1:9000"],
      allowHttpLocalhost: true,
      wiredDomains: WIRED_DOMAINS,
    });
    expect(fetcher).toHaveBeenCalledWith("http://127.0.0.1:9000/" + fixture.artifactHash, expect.objectContaining({ credentials: "omit" }));
    await expect(installRemotePackage(new MemoryPackageStore(), fixture.event, {
      fetch: fetcher as typeof fetch,
      fallbackServers: ["http://127.0.0.1:9000"],
      wiredDomains: WIRED_DOMAINS,
    })).rejects.toBeInstanceOf(ArtifactFetchError);
  });

  it("accepts large single artifacts within the configured byte limit", async () => {
    const fixture = await signedArtifact({
      html: "<!doctype html><html><head></head><body><h1>Large game</h1></body></html>",
      extraTags: [["server", "https://cdn.example/"]],
    });
    const fetcher = vi.fn(async () => new Response(fixture.bytes.slice().buffer, { headers: { "content-length": "82953403" } }));
    const store = new MemoryPackageStore();
    await installRemotePackage(store, fixture.event, { fetch: fetcher as typeof fetch, wiredDomains: WIRED_DOMAINS });
    expect((await store.listActive()).length).toBe(1);
  });

  it("rejects oversized artifact responses without installing", async () => {
    const fixture = await signedArtifact({ extraTags: [["server", "https://cdn.example/"]] });
    const fetcher = vi.fn(async () => new Response(fixture.bytes.slice().buffer, { headers: { "content-length": String(fixture.bytes.byteLength + 100) } }));
    await expect(installRemotePackage(new MemoryPackageStore(), fixture.event, { fetch: fetcher as typeof fetch, maxBytes: 10, wiredDomains: WIRED_DOMAINS }))
      .rejects.toBeInstanceOf(ArtifactFetchError);
  });

  it("does not route failed staging", async () => {
    const store = new MemoryPackageStore();
    const fixture = await signedArtifact();
    await expect(installBare(store, fixture.event, encoder.encode("tampered"))).rejects.toBeInstanceOf(ArtifactVerificationError);
    expect(await store.listActive()).toEqual([]);
  });

  it("keeps old and new immutable versions after active update", async () => {
    const store = new MemoryPackageStore();
    const first = await installFixture(store, { html: "<!doctype html><html><body>Version one</body></html>" }, { randomId: "install-1" });
    const second = await installFixture(store, { html: "<!doctype html><html><body>Version two</body></html>" }, { randomId: "install-2" });
    expect(first.installed.catalogId).toBe(second.installed.catalogId);
    expect(first.installed.artifactHash).not.toBe(second.installed.artifactHash);
    expect((await store.getActive(first.installed.catalogId))?.artifactHash).toBe(second.installed.artifactHash);
    expect(decoder.decode((await store.get(first.installed.catalogId, first.installed.artifactHash))?.artifact.bytes)).toBe("<!doctype html><html><body>Version one</body></html>");
    expect(decoder.decode((await store.get(second.installed.catalogId, second.installed.artifactHash))?.artifact.bytes)).toBe("<!doctype html><html><body>Version two</body></html>");
    const returned = await store.get(first.installed.catalogId, first.installed.artifactHash);
    returned!.artifact.bytes[0] = 0;
    expect(decoder.decode((await store.get(first.installed.catalogId, first.installed.artifactHash))?.artifact.bytes)).toContain("Version one");
    expect(decoder.decode((await store.getArtifact(first.installed.catalogId, first.installed.artifactHash))?.bytes)).toContain("Version one");
  });

  it("coexists same-d different-publisher packages and keeps distinct snapshots distinct", async () => {
    const store = new MemoryPackageStore();
    const publisherA = await signedArtifact({ d: "shared-name", secretKey: Uint8Array.from({ length: 32 }, (_, index) => (index === 31 ? 7 : 0)) });
    const publisherB = await signedArtifact({ d: "shared-name", secretKey: SECOND_SECRET_KEY });
    const installer = new PackageInstaller(store, { wiredDomains: WIRED_DOMAINS });
    const installedA = await installer.install(publisherA.event, publisherA.bytes);
    const installedB = await installer.install(publisherB.event, publisherB.bytes);
    expect(installedA.catalogId).not.toBe(installedB.catalogId);
    expect((await store.getActive(installedA.catalogId))?.artifactHash).toBe(publisherA.artifactHash);
    expect((await store.getActive(installedB.catalogId))?.artifactHash).toBe(publisherB.artifactHash);

    const rootOne = await signedArtifact({ kind: 15129, html: "<!doctype html><html><body>Root one</body></html>" });
    const rootTwo = await signedArtifact({ kind: 15129, html: "<!doctype html><html><body>Root two</body></html>" });
    const installedRootOne = await installer.install(rootOne.event, rootOne.bytes);
    const installedRootTwo = await installer.install(rootTwo.event, rootTwo.bytes);
    expect(installedRootOne.catalogId).toBe(installedRootTwo.catalogId);
    expect(installedRootOne.artifactHash).not.toBe(installedRootTwo.artifactHash);
    expect((await store.getActive(installedRootOne.catalogId))?.artifactHash).toBe(rootTwo.artifactHash);

    const snapshotOne = await signedArtifact({ kind: 5129, html: "<!doctype html><html><body>Snapshot one</body></html>", created_at: 1700000001 });
    const snapshotTwo = await signedArtifact({ kind: 5129, html: "<!doctype html><html><body>Snapshot two</body></html>", created_at: 1700000002 });
    const installedSnapshotOne = await installer.install(snapshotOne.event, snapshotOne.bytes);
    const installedSnapshotTwo = await installer.install(snapshotTwo.event, snapshotTwo.bytes);
    expect(installedSnapshotOne.catalogId).not.toBe(installedSnapshotTwo.catalogId);
    expect(await store.getActive(installedSnapshotOne.catalogId)).toBeDefined();
    expect(await store.getActive(installedSnapshotTwo.catalogId)).toBeDefined();
  });

  it("matches memory store semantics, including stage/discard/replace lifecycle", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    const stores: PackageStore[] = [new MemoryPackageStore(), await IndexedDbPackageStore.open("parity-" + Math.random())];
    for (const store of stores) {
      const fixture = await signedArtifact();
      const installer = new PackageInstaller(store, { wiredDomains: WIRED_DOMAINS });
      const installed = await installer.install(fixture.event, fixture.bytes, { activate: false, randomId: () => "install-1" });
      expect(await store.getActive(installed.catalogId)).toBeUndefined();
      expect((await store.get(installed.catalogId, installed.artifactHash))?.installationId).toBe("install-1");
      await store.activate(installed.catalogId, installed.artifactHash);
      expect((await store.getActive(installed.catalogId))?.installationId).toBe("install-1");

      await expect(store.activate(installed.catalogId, "f".repeat(64))).rejects.toThrow("uncommitted");

      const stagedBackup: InstallationRecord = { ...installed, installationId: "staged-discard" };
      await store.stage(stagedBackup, { replaceExisting: true });
      await store.discard("staged-discard");
      await expect(store.commit("staged-discard")).rejects.toThrow("Unknown staged installation");
      expect((await store.getActive(installed.catalogId))?.installationId).toBe("install-1");

      const replacement = await signedArtifact({ d: "hello/world", content: "Replacement description", created_at: 1700000100 });
      const replaced = await new PackageInstaller(store, { wiredDomains: WIRED_DOMAINS }).install(replacement.event, replacement.bytes, { replaceExisting: true, randomId: () => "install-2" });
      expect(replaced.catalogId).toBe(installed.catalogId);
      expect((await store.getActive(installed.catalogId))?.installationId).toBe("install-2");
      if (store instanceof IndexedDbPackageStore) store.close();
    }
  });

  it("upgrades IndexedDB v1 stores by discarding legacy aggregate records", async () => {
    const factory = new IDBFactory();
    vi.stubGlobal("indexedDB", factory);
    const name = "upgrade-" + Math.random();
    const legacyHash = "a".repeat(64);
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open(name, 1);
      request.onupgradeneeded = () => {
        const database = request.result;
        database.createObjectStore("staged", { keyPath: "installationId" });
        database.createObjectStore("packages", { keyPath: "packageKey" });
        database.createObjectStore("active", { keyPath: "dTag" });
        const transaction = request.transaction!;
        transaction.objectStore("packages").put({
          packageKey: "legacy-d\0" + legacyHash,
          installationId: "legacy-install",
          dTag: "legacy-d",
          aggregateHash: legacyHash,
          manifestEvent: { id: "0".repeat(64), pubkey: "1".repeat(64), created_at: 1, kind: 35129, tags: [], content: "", sig: "2".repeat(128) },
          manifest: { dTag: "legacy-d", aggregateHash: legacyHash, entrypoint: "index.html", requires: [], artifacts: [] },
          namespacePrelude: "",
          artifacts: [{ path: "index.html", sha256: legacyHash, mediaType: "text/html", bytes: new Uint8Array([1]) }],
          committedAt: 1,
        });
        transaction.objectStore("active").put({ dTag: "legacy-d", aggregateHash: legacyHash });
      };
      request.onsuccess = () => { request.result.close(); resolve(); };
      request.onerror = () => reject(request.error);
    });

    const store = await IndexedDbPackageStore.open(name);
    expect(await store.listActive()).toEqual([]);
    expect(await store.get("legacy-d", legacyHash)).toBeUndefined();
    expect(await store.getActive("legacy-d")).toBeUndefined();
    const { installed } = await installFixture(store, { d: "fresh" }, { randomId: "fresh-install" });
    expect((await store.getActive(installed.catalogId))?.installationId).toBe("fresh-install");
    store.close();
    const reopened = await IndexedDbPackageStore.open(name);
    expect((await reopened.getActive(installed.catalogId))?.artifactHash).toBe(installed.artifactHash);
    reopened.close();
  });

  it("rejects when another open connection blocks the package schema upgrade", async () => {
    const factory = new IDBFactory();
    vi.stubGlobal("indexedDB", factory);
    const name = "blocked-upgrade-" + Math.random();
    const legacy = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(name, 1);
      request.onupgradeneeded = () => {
        const database = request.result;
        database.createObjectStore("staged", { keyPath: "installationId" });
        database.createObjectStore("packages", { keyPath: "packageKey" });
        database.createObjectStore("active", { keyPath: "dTag" });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      await expect(IndexedDbPackageStore.open(name)).rejects.toThrow(/blocked by another open Rocketshell tab or worker/);
    } finally {
      legacy.close();
    }
  });

  it("serves only the exact immutable catalog route and rejects legacy or malformed routes", async () => {
    const store = new MemoryPackageStore();
    const { installed, fixture } = await installFixture(store);
    const url = virtualNappletUrl("/project/", installed.catalogId, installed.artifactHash);
    const response = await routeNappletRequest(new Request("https://host.test" + url), "/project/", store);
    expect(response?.status).toBe(200);
    expect(response?.headers.get("content-type")).toBe("text/html");
    expect(response?.headers.get("content-security-policy")).toBeNull();
    expect(response?.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response?.headers.get("access-control-allow-origin")).toBe("*");
    expect(new Uint8Array(await response!.arrayBuffer())).toEqual(fixture.bytes);
    expect(await routeNappletRequest(new Request("https://host.test" + url + "x"), "/project/", store)).toMatchObject({ status: 404 });
    expect(await routeNappletRequest(new Request("https://host.test" + url + "/extra"), "/project/", store)).toMatchObject({ status: 404 });
    expect(await routeNappletRequest(new Request("https://host.test/project/__napplet__/hello%2Fworld/" + installed.artifactHash + "/index.html"), "/project/", store)).toMatchObject({ status: 404 });
    expect(await routeNappletRequest(new Request("https://host.test/project/__napplet__/cat_" + "f".repeat(64) + "/" + installed.artifactHash + "/index.html"), "/project/", store)).toMatchObject({ status: 404 });
    expect(await routeNappletRequest(new Request("https://host.test/project/__napplet__/" + installed.catalogId + "/../index.html"), "/project/", store)).toMatchObject({ status: 404 });
    expect(await routeNappletRequest(new Request("https://host.test/other/" + installed.catalogId), "/project/", store)).toBeUndefined();
    expect(await routeNappletRequest(new Request("https://host.test" + url, { method: "POST" }), "/project/", store)).toBeUndefined();

    const tamperedStore: PackageStore = {
      stage: store.stage.bind(store),
      commit: store.commit.bind(store),
      activate: store.activate.bind(store),
      get: async (catalogId, artifactHash) => {
        const record = await store.get(catalogId, artifactHash);
        return record ? { ...record, artifact: { ...record.artifact, bytes: encoder.encode("tampered") } } : undefined;
      },
      getActive: store.getActive.bind(store),
      listActive: store.listActive.bind(store),
      getArtifact: store.getArtifact.bind(store),
      discard: store.discard.bind(store),
      deactivate: store.deactivate.bind(store),
    };
    expect(await routeNappletRequest(new Request("https://host.test" + url), "/project/", tamperedStore)).toMatchObject({ status: 404 });
  });

  it("builds injected srcdoc responses from trusted bytes while keeping raw route bytes untouched", async () => {
    const html = "<!doctype html><html><head><title>T</title></head><body><h1>Hello</h1><script>console.log('app')</script></body></html>";
    const store = new MemoryPackageStore();
    const { installed } = await installFixture(store, { html });
    const raw = rawArtifactResponse(installed.artifact);
    expect(decoder.decode(new Uint8Array(await raw.arrayBuffer()))).toBe(html);
    expect(raw.headers.get("content-security-policy")).toBeNull();

    const { iframes } = stubDom();
    const manager = new NappletWindowManager(store, {
      register: vi.fn(), waitUntilReady: vi.fn(async () => {}), unregister: vi.fn(),
    }, { append: vi.fn() } as unknown as HTMLElement, "/shell/");
    await manager.create(installed.catalogId);
    const renderedHtml = iframes[0]?.srcdoc ?? "";
    expect(renderedHtml).toContain("<h1>Hello</h1>");
    expect(renderedHtml).toContain("content=\"default-src 'none'");
    expect(renderedHtml).toContain("wasm-unsafe-eval");
    expect(renderedHtml).not.toContain("__rocketshell.console");
    expect(renderedHtml).not.toContain("original.apply(console, args)");
    expect(renderedHtml).toContain("data-kehto-nip5d-injection");
    expect(renderedHtml).not.toContain("<base ");
    expect(renderedHtml).not.toContain("importmap");
    expect(renderedHtml.indexOf("data-kehto-nip5d-injection")).toBeLessThan(renderedHtml.indexOf("<h1>Hello</h1>"));
    manager.close();
  });

  it("bumps the worker protocol to catalog identity and rejects legacy aggregate messages", () => {
    expect(SERVICE_WORKER_PROTOCOL_VERSION).toBe(2);
    expect(parseWorkerRequest({ protocolVersion: 2, requestId: "r1", type: "PING" })).toEqual({ protocolVersion: 2, requestId: "r1", type: "PING" });
    expect(parseWorkerRequest({ protocolVersion: 2, requestId: "r1", type: "ACTIVATE_UPDATE" })).toEqual({ protocolVersion: 2, requestId: "r1", type: "ACTIVATE_UPDATE" });
    const catalogId = "cat_" + "a".repeat(64);
    const artifactHash = "b".repeat(64);
    expect(parseWorkerRequest({ protocolVersion: 2, requestId: "r1", type: "PACKAGE_COMMITTED", catalogId, artifactHash }))
      .toEqual({ protocolVersion: 2, requestId: "r1", type: "PACKAGE_COMMITTED", catalogId, artifactHash });
    expect(parseWorkerRequest({ protocolVersion: 1, requestId: "r1", type: "PACKAGE_COMMITTED", dTag: "legacy", aggregateHash: artifactHash })).toBeUndefined();
    expect(parseWorkerRequest({ protocolVersion: 2, requestId: "r1", type: "PACKAGE_COMMITTED", dTag: "legacy", aggregateHash: artifactHash })).toBeUndefined();
    expect(parseWorkerRequest({ protocolVersion: 2, requestId: "r1", type: "PACKAGE_COMMITTED", catalogId: "bad", artifactHash })).toBeUndefined();
    expect(parseWorkerRequest({ protocolVersion: 2, requestId: "r1", type: "PACKAGE_COMMITTED", catalogId, artifactHash: "short" })).toBeUndefined();
  });

  it("removes a registered window when bridge readiness fails", async () => {
    const store = new MemoryPackageStore();
    const { installed } = await installFixture(store);
    const { elements } = stubDom();
    const telemetry = createPlatformTelemetry();
    const manager = new NappletWindowManager(store, {
      register: vi.fn(), waitUntilReady: vi.fn(async () => { throw new Error("not ready"); }), unregister: vi.fn(),
    }, { append: vi.fn() } as unknown as HTMLElement, "/shell/", telemetry);
    await expect(manager.create(installed.catalogId)).rejects.toThrow("not ready");
    expect(manager.listWindowIds()).toEqual([]);
    expect(elements[0]?.remove).toHaveBeenCalledOnce();
    expect(telemetry.snapshot().filter((record) => record.name === "window.active").map((record) => record.value)).toEqual([1, -1]);
    vi.unstubAllGlobals();
  });

  it("rejects tampered virtual responses and cleans up the window", async () => {
    const store = new MemoryPackageStore();
    const { installed } = await installFixture(store);
    const { elements } = stubDom();
    vi.stubGlobal("fetch", vi.fn(async () => new Response(encoder.encode("<!doctype html><html><body><h1>Tampered</h1></body></html>"), { status: 200 })));
    const unregister = vi.fn();
    const manager = new NappletWindowManager(store, {
      register: vi.fn(), waitUntilReady: vi.fn(async () => {}), unregister,
    }, { append: vi.fn() } as unknown as HTMLElement, "/shell/");
    await expect(manager.create(installed.catalogId)).rejects.toThrow("Artifact SHA-256 does not match");
    expect(manager.listWindowIds()).toEqual([]);
    expect(unregister).toHaveBeenCalledOnce();
    expect(elements[0]?.remove).toHaveBeenCalledOnce();
    vi.unstubAllGlobals();
  });

  it("shares one cold start across concurrent opens", async () => {
    const store = new MemoryPackageStore();
    const { installed } = await installFixture(store);
    const { elements, iframes, createElement } = stubDom();
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("offline"); }));
    let ready: (() => void) | undefined;
    const manager = new NappletWindowManager(store, {
      register: vi.fn(), waitUntilReady: vi.fn(() => new Promise<void>((resolve) => { ready = resolve; })), unregister: vi.fn(),
    }, { append: vi.fn() } as unknown as HTMLElement, "/shell/");
    const first = manager.create(installed.catalogId);
    const second = manager.create(installed.catalogId);
    await vi.waitFor(() => expect(ready).toBeTypeOf("function"));
    ready?.();
    expect(await first).toBe(await second);
    expect(elements[0]?.hidden).toBe(true);
    iframes[0]!.onload?.();
    expect(elements[0]?.hidden).toBe(false);
    expect(elements[0]?.dataset.startupPending).toBeUndefined();
    expect(elements[0]?.dataset.layoutPending).toBeUndefined();
    expect(createElement).toHaveBeenCalledTimes(6);
    expect(iframes[0]?.srcdoc).toContain("target.napplet");
    manager.close();
    vi.unstubAllGlobals();
  });

  it("reuses a persisted window id for stable instance scoping", async () => {
    const store = new MemoryPackageStore();
    const { installed } = await installFixture(store);
    const { elements } = stubDom();
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("offline"); }));
    const manager = new NappletWindowManager(store, {
      register: vi.fn(), waitUntilReady: vi.fn(async () => {}), unregister: vi.fn(),
    }, { append: vi.fn() } as unknown as HTMLElement, "/shell/");
    const created = await manager.create(installed.catalogId, false, { windowId: "stable-instance-id" });
    expect(created.identity.windowId).toBe("stable-instance-id");
    expect(elements[0]?.dataset.windowId).toBe("stable-instance-id");
    manager.close();
    vi.unstubAllGlobals();
  });

  it("replaces only the intent caller without moving peers", async () => {
    const store = new MemoryPackageStore();
    const { installed } = await installFixture(store);
    const { elements, iframes } = stubDom();
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("offline"); }));
    const manager = new NappletWindowManager(store, {
      register: vi.fn(), waitUntilReady: vi.fn(async () => {}), unregister: vi.fn(),
    }, { append: vi.fn() } as unknown as HTMLElement, "/shell/");
    const windowsChanged = vi.fn();
    manager.onWindowsChanged(windowsChanged);
    const first = await manager.create(installed.catalogId, false);
    iframes[0]!.onload?.();
    const second = await manager.create(installed.catalogId, false, { deferLayout: true });
    iframes[1]!.onload?.();
    await manager.create(installed.catalogId, false);
    iframes[2]!.onload?.();
    expect(windowsChanged).toHaveBeenCalledTimes(3);
    elements[0]!.style.gridColumn = "1 / span 2";
    elements[0]!.style.gridRow = "2 / span 3";
    elements[1]!.style.gridColumn = "3 / span 2";
    elements[1]!.style.gridRow = "2 / span 3";
    elements[2]!.style.gridColumn = "3 / span 2";
    elements[2]!.style.gridRow = "1 / span 1";

    manager.show(second.identity.windowId);
    expect(elements.map(({ hidden }) => hidden)).toEqual([false, false, false]);
    expect(elements[0]!.style).toEqual({ gridColumn: "1 / span 2", gridRow: "2 / span 3" });
    expect(elements[1]!.style).toEqual({ gridColumn: "3 / span 2", gridRow: "2 / span 3" });
    expect(iframes[1]?.focus).not.toHaveBeenCalled();

    manager.focus(second.identity.windowId, first.identity.windowId);
    expect(elements.map(({ hidden }) => hidden)).toEqual([true, false, false]);
    expect(elements[1]!.style).toEqual({ gridColumn: "1 / span 2", gridRow: "2 / span 3" });
    expect(elements[1]!.dataset.layoutPending).toBeUndefined();
    expect(elements[2]!.style).toEqual({ gridColumn: "3 / span 2", gridRow: "1 / span 1" });
    expect(iframes[1]?.focus).toHaveBeenCalledOnce();
    expect(manager.findByWindowId(second.identity.windowId)?.replacesWindowId).toBe(first.identity.windowId);
    expect(manager.findByCatalogId(installed.catalogId, installed.artifactHash)?.identity.catalogId).toBe(installed.catalogId);

    manager.show(first.identity.windowId);
    expect(elements.map(({ hidden }) => hidden)).toEqual([false, false, false]);
    expect(iframes[0]?.focus).not.toHaveBeenCalled();

    delete elements[1]!.dataset.replacesWindowId;
    manager.destroy(second.identity.windowId);
    expect(elements[0]!.hidden).toBe(false);
    expect(elements[0]!.dataset.replacesWindowId).toBe(second.identity.windowId);
    expect(elements[0]!.style).toEqual({ gridColumn: "1 / span 2", gridRow: "2 / span 3" });
    expect(elements[2]!.hidden).toBe(false);

    manager.close();
    vi.unstubAllGlobals();
  });

  it("tears down a cold start that misses readiness timeout", async () => {
    const store = new MemoryPackageStore();
    const { installed } = await installFixture(store);
    const { elements } = stubDom();
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("offline"); }));
    const unregister = vi.fn();
    const manager = new NappletWindowManager(store, {
      register: vi.fn(), waitUntilReady: vi.fn(() => new Promise<void>(() => {})), unregister,
    }, { append: vi.fn() } as unknown as HTMLElement, "/shell/", undefined, 5);
    await expect(manager.create(installed.catalogId)).rejects.toThrow("readiness timed out");
    expect(manager.listWindowIds()).toEqual([]);
    expect(unregister).toHaveBeenCalledOnce();
    expect(elements[0]?.remove).toHaveBeenCalledOnce();
    vi.unstubAllGlobals();
  });

  it("announces the opening motion once at first reveal", async () => {
    const store = new MemoryPackageStore();
    const { installed } = await installFixture(store);
    const { elements, iframes } = stubDom();
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("offline"); }));
    const manager = new NappletWindowManager(store, {
      register: vi.fn(), waitUntilReady: vi.fn(async () => {}), unregister: vi.fn(),
    }, { append: vi.fn() } as unknown as HTMLElement, "/shell/");
    const open = vi.fn();
    manager.setWindowMotion({ open });
    const first = await manager.create(installed.catalogId, false);
    expect(open).not.toHaveBeenCalled();
    iframes[0]!.onload?.();
    expect(open).toHaveBeenCalledOnce();
    expect(open).toHaveBeenCalledWith(first);
    manager.show(first.identity.windowId);
    manager.focus(first.identity.windowId);
    expect(open).toHaveBeenCalledOnce();

    const second = await manager.create(installed.catalogId, false, { deferLayout: true });
    iframes[1]!.onload?.();
    expect(elements[1]!.hidden).toBe(true);
    expect(open).toHaveBeenCalledOnce();
    manager.show(second.identity.windowId);
    expect(open).toHaveBeenCalledTimes(2);
    expect(open).toHaveBeenLastCalledWith(second);
    manager.close();
    vi.unstubAllGlobals();
  });

  it("defers element removal until close motion settles and bypasses it on teardown", async () => {
    const store = new MemoryPackageStore();
    const { installed } = await installFixture(store);
    const { elements, iframes } = stubDom();
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("offline"); }));
    const unregister = vi.fn();
    const manager = new NappletWindowManager(store, {
      register: vi.fn(), waitUntilReady: vi.fn(async () => {}), unregister,
    }, { append: vi.fn() } as unknown as HTMLElement, "/shell/");
    const release: Array<() => void> = [];
    const closing = vi.fn(() => new Promise<void>((resolve) => { release.push(resolve); }));
    const cancel = vi.fn();
    manager.setWindowMotion({ closing, cancel });

    const first = await manager.create(installed.catalogId, false);
    iframes[0]!.onload?.();
    manager.destroy(first.identity.windowId);
    expect(manager.listWindowIds()).toEqual([]);
    expect(unregister).toHaveBeenCalledOnce();
    expect(closing).toHaveBeenCalledWith(first);
    expect(elements[0]!.remove).not.toHaveBeenCalled();
    release[0]!();
    await vi.waitFor(() => expect(elements[0]!.remove).toHaveBeenCalledOnce());

    const second = await manager.create(installed.catalogId, false);
    iframes[1]!.onload?.();
    manager.destroy(second.identity.windowId);
    expect(elements[1]!.remove).not.toHaveBeenCalled();
    manager.close();
    expect(cancel).toHaveBeenCalledWith(second);
    expect(elements[1]!.remove).toHaveBeenCalledOnce();
    release[1]!();
    await Promise.resolve();
    expect(elements[1]!.remove).toHaveBeenCalledOnce();
    vi.unstubAllGlobals();
  });
});
