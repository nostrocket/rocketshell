import { MemoryPackageStore } from "@platform/napplet-gateway";
import { computeCatalogId, sha256Hex, verifyLocalManifestTemplate, type ManifestTemplate } from "@platform/napplet-manifest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { installBuiltInNapplets, type RegistryNapplet } from "./built-in-napplets.js";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

const encoder = new TextEncoder();

interface EntryOptions {
  title?: string;
  description?: string;
  requires?: readonly string[];
  optional?: readonly string[];
  archetypes?: readonly { slug: string; convention: string; params?: readonly string[] }[];
}

async function registryEntry(dTag: string, body: string, options: EntryOptions = {}, dev = false) {
  const bytes = encoder.encode(body);
  const artifactHash = await sha256Hex(bytes);
  const description = options.description ?? `${dTag} napplet`;
  const requires = [...(options.requires ?? [])];
  const optional = [...(options.optional ?? [])];
  const archetypes = (options.archetypes ?? []).map((item) => ({ ...item, params: [...(item.params ?? [])] }));
  const template: ManifestTemplate = {
    kind: 35129,
    tags: [
      ["d", dTag],
      ...(options.title !== undefined ? [["title", options.title]] : []),
      ["x", artifactHash],
      ...requires.map((domain) => ["R", domain]),
      ...optional.map((domain) => ["O", domain]),
      ...archetypes.flatMap((item) => [["z", item.slug], ["i", item.convention, ...item.params]])
    ],
    content: description
  };
  const catalogId = await computeCatalogId(verifyLocalManifestTemplate(template));
  const entry: RegistryNapplet = {
    name: dTag,
    dTag,
    ...(options.title !== undefined ? { title: options.title } : {}),
    description,
    artifactHash,
    url: `/napplets${dev ? ".dev" : ""}/${dTag}/index.html`,
    requires,
    optional,
    archetypes,
    template
  };
  return { entry, bytes, artifactHash, catalogId };
}

describe("built-in Napplet installation", () => {
  it("rejects a blocked development registry instead of retaining stale installs silently", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(
      JSON.stringify({ error: "stale-napplet-artifacts", napplets: ["viewer"] }),
      { status: 503, headers: { "Content-Type": "application/json" } }
    )));

    await expect(installBuiltInNapplets(new MemoryPackageStore(), "/", "napplets.dev.json", { wiredDomains: [] }))
      .rejects.toThrow("development registry unavailable: HTTP 503");
  });

  it("selects the live dev registry without consulting a packaged production snapshot", async () => {
    const { entry, bytes } = await registryEntry("viewer", "<!doctype html><title>Live dev</title>", {}, true);
    const requested: string[] = [];
    globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      requested.push(url);
      if (url === "/napplets.dev.json") return new Response(JSON.stringify({ version: 2, napplets: [entry] }));
      if (url === "/napplets.dev/viewer/index.html") return new Response(bytes);
      return new Response("stale production snapshot", { status: 200 });
    }) as typeof fetch;

    const store = new MemoryPackageStore();
    await installBuiltInNapplets(store, "/", "napplets.dev.json", { wiredDomains: [] });
    expect(requested).toEqual(["/napplets.dev.json", "/napplets.dev/viewer/index.html"]);
  });

  it("selects only the packaged production registry in production mode", async () => {
    const requested: string[] = [];
    globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
      requested.push(String(input));
      return new Response(JSON.stringify({ version: 2, napplets: [] }));
    }) as typeof fetch;
    await installBuiltInNapplets(new MemoryPackageStore(), "/", "napplets.json", { wiredDomains: [] });
    expect(requested).toEqual(["/napplets.json"]);
  });

  it("installs packaged artifacts through trusted-local provenance without fake signed events", async () => {
    const { entry, bytes, artifactHash, catalogId } = await registryEntry("viewer", "<!doctype html><title>Built in</title>", {
      title: "Viewer",
      requires: ["identity"],
      archetypes: [{ slug: "viewer", convention: "napplet:viewer/open", params: ["filters"] }]
    });
    globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (/napplets(?:\.dev)?\.json$/.test(url)) return new Response(JSON.stringify({ version: 2, napplets: [entry] }));
      if (url === "/napplets/viewer/index.html") return new Response(bytes);
      return new Response("missing", { status: 404 });
    }) as typeof fetch;
    const store = new MemoryPackageStore();

    await expect(installBuiltInNapplets(store, "/", "napplets.json", { wiredDomains: ["identity"] }))
      .resolves.toEqual([catalogId]);
    const active = await store.getActive(catalogId);
    expect(active).toMatchObject({
      catalogId, artifactHash, kind: 35129,
      provenance: { type: "local" },
      exposedDomains: ["identity"]
    });
    expect(active?.provenance.type).toBe("local");
    if (active?.provenance.type === "local") {
      expect(active.provenance.template).not.toHaveProperty("sig");
      expect(active.provenance.template).not.toHaveProperty("id");
      expect(active.provenance.template).not.toHaveProperty("pubkey");
    }
    expect(active?.manifest.requiredDomains).toEqual(["identity"]);
    expect(active?.manifest.archetypes).toEqual(["viewer"]);
    expect(active?.manifest.contracts).toEqual([{ convention: "napplet:viewer/open", params: ["filters"] }]);
    expect(active?.manifest.eventId).toBeUndefined();
    expect(active?.manifest.pubkey).toBeUndefined();
  });

  it("rejects unwired required domains and keeps optional-only absence non-blocking", async () => {
    const required = await registryEntry("needs-notify", "<html>required</html>", { requires: ["notify"] });
    const optional = await registryEntry("optional-notify", "<html>optional</html>", { optional: ["notify"] });
    globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith("napplets.json")) return new Response(JSON.stringify({ version: 2, napplets: [required.entry] }));
      return new Response(required.bytes);
    }) as typeof fetch;
    await expect(installBuiltInNapplets(new MemoryPackageStore(), "/", "napplets.json", { wiredDomains: ["identity"] }))
      .rejects.toThrow("unwired NAP domain: notify");

    globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith("napplets.json")) return new Response(JSON.stringify({ version: 2, napplets: [optional.entry] }));
      return new Response(optional.bytes);
    }) as typeof fetch;
    const store = new MemoryPackageStore();
    await expect(installBuiltInNapplets(store, "/", "napplets.json", { wiredDomains: ["identity"] }))
      .resolves.toEqual([optional.catalogId]);
    expect((await store.getActive(optional.catalogId))?.exposedDomains).toEqual([]);
  });

  it("rejects artifact bytes that disagree with registry", async () => {
    const { entry } = await registryEntry("bad", "original");
    globalThis.fetch = vi.fn(async (input: string | URL | Request) => /napplets(?:\.dev)?\.json$/.test(String(input))
      ? new Response(JSON.stringify({ version: 2, napplets: [entry] }))
      : new Response("changed")) as typeof fetch;

    await expect(installBuiltInNapplets(new MemoryPackageStore(), "/", "napplets.json", { wiredDomains: [] }))
      .rejects.toThrow("artifact changed");
  });

  it("reactivates an inactive committed built-in version", async () => {
    const versionA = await registryEntry("viewer", "<!doctype html><title>A</title>");
    const versionB = await registryEntry("viewer", "<!doctype html><title>B</title>");
    let current = versionA;
    const artifactFetches = vi.fn();
    globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (/napplets(?:\.dev)?\.json$/.test(url)) {
        return new Response(JSON.stringify({ version: 2, napplets: [current.entry] }));
      }
      if (url === "/napplets/viewer/index.html") {
        artifactFetches();
        return new Response(current.bytes);
      }
      return new Response("missing", { status: 404 });
    }) as typeof fetch;
    const store = new MemoryPackageStore();

    await expect(installBuiltInNapplets(store, "/", "napplets.json", { wiredDomains: [] })).resolves.toEqual([versionA.catalogId]);
    current = versionB;
    await expect(installBuiltInNapplets(store, "/", "napplets.json", { wiredDomains: [] })).resolves.toEqual([versionB.catalogId]);
    current = versionA;
    await expect(installBuiltInNapplets(store, "/", "napplets.json", { wiredDomains: [] })).resolves.toEqual([versionA.catalogId]);

    expect((await store.getActive(versionA.catalogId))?.artifactHash).toBe(versionA.artifactHash);
    expect(artifactFetches).toHaveBeenCalledTimes(2);
  });

  it("refreshes manifest metadata when artifact bytes are unchanged", async () => {
    const base = await registryEntry("request-merits", "<!doctype html><title>Composer</title>", { requires: ["inc"] });
    const updated = await registryEntry("request-merits", "<!doctype html><title>Composer</title>", {
      requires: ["inc"],
      archetypes: [{ slug: "composer", convention: "napplet:composer/merit-request" }]
    });
    let entry = base.entry;
    globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (/napplets(?:\.dev)?\.json$/.test(url)) return new Response(JSON.stringify({ version: 2, napplets: [entry] }));
      if (url === "/napplets/request-merits/index.html") return new Response(base.bytes);
      return new Response("missing", { status: 404 });
    }) as typeof fetch;
    const store = new MemoryPackageStore();

    await installBuiltInNapplets(store, "/", "napplets.json", { wiredDomains: ["inc"] });
    const before = await store.getActive(base.catalogId);
    entry = updated.entry;
    await installBuiltInNapplets(store, "/", "napplets.json", { wiredDomains: ["inc"] });

    const refreshed = await store.getActive(base.catalogId);
    expect(refreshed?.artifactHash).toBe(before?.artifactHash);
    expect(refreshed?.manifest.archetypes).toEqual(["composer"]);
    expect(refreshed?.manifest.contracts).toEqual([{ convention: "napplet:composer/merit-request", params: [] }]);
  });

  it("rejects a successful activation call that leaves the old version active", async () => {
    const { entry, bytes } = await registryEntry("viewer", "<!doctype html><title>Expected</title>");
    globalThis.fetch = vi.fn(async (input: string | URL | Request) => String(input).endsWith("napplets.json")
      ? new Response(JSON.stringify({ version: 2, napplets: [entry] }))
      : new Response(bytes)) as typeof fetch;
    const store = new MemoryPackageStore();
    store.activate = vi.fn(async () => undefined);
    await expect(installBuiltInNapplets(store, "/", "napplets.json", { wiredDomains: [] }))
      .rejects.toThrow("activation failed: viewer");
  });

  it("keeps shell startup available when registry is offline", async () => {
    globalThis.fetch = vi.fn(async () => { throw new TypeError("offline"); }) as typeof fetch;
    await expect(installBuiltInNapplets(new MemoryPackageStore(), "/", "napplets.json", { wiredDomains: [] }))
      .resolves.toEqual([]);
  });
});
