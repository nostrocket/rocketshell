import { describe, expect, it } from "vitest";
import {
  ArtifactFetchError,
  DEFAULT_MAX_ARTIFACT_BYTES,
  fetchVerifiedArtifact,
  parseArtifactServer,
  parseManifestStructure,
  sha256Hex,
  type NappletManifest,
} from "../src/index.js";

const encoder = new TextEncoder();
const GOOD_BYTES = encoder.encode("<!doctype html><p>verified artifact</p>");
const OTHER_BYTES = encoder.encode("<!doctype html><p>tampered artifact</p>");

async function manifestFor(servers: string[], bytes: Uint8Array = GOOD_BYTES): Promise<NappletManifest> {
  const hash = await sha256Hex(bytes);
  return parseManifestStructure({
    kind: 35129,
    tags: [["d", "fetch-test"], ["x", hash], ...servers.map((server) => ["server", server])],
    content: "Fetch test napplet",
  });
}

function bodyResponse(bytes: Uint8Array, init: ResponseInit = {}): Response {
  return new Response(bytes as unknown as BodyInit, init);
}

describe("artifact server policy", () => {
  it("normalizes valid origins and enforces HTTPS and localhost development policy", () => {
    expect(parseArtifactServer("https://blossom.example.com/")).toBe("https://blossom.example.com");
    expect(parseArtifactServer("https://Blossom.Example.COM:443")).toBe("https://blossom.example.com");
    expect(() => parseArtifactServer("http://blossom.example.com")).toThrow(ArtifactFetchError);
    expect(() => parseArtifactServer("http://localhost:9000")).toThrow(ArtifactFetchError);
    expect(parseArtifactServer("http://localhost:9000", { allowLocalhostHttp: true })).toBe("http://localhost:9000");
    expect(parseArtifactServer("http://127.0.0.1:9000/", { allowLocalhostHttp: true })).toBe("http://127.0.0.1:9000");
    expect(() => parseArtifactServer("http://127.0.0.1:9000/path/", { allowLocalhostHttp: true })).toThrow(ArtifactFetchError);
  });

  it("rejects credentials, query, fragment, path, relative and non-HTTP servers", () => {
    const invalid = [
      "https://user:pass@blossom.example.com",
      "https://blossom.example.com/?q=1",
      "https://blossom.example.com/#frag",
      "https://blossom.example.com/blob",
      "blossom.example.com",
      "ftp://blossom.example.com",
      "file:///tmp/blossom",
      "data:text/plain,hello",
    ];
    for (const value of invalid) {
      expect(() => parseArtifactServer(value, { allowLocalhostHttp: true })).toThrow(ArtifactFetchError);
    }
    try {
      parseArtifactServer("https://user:pass@blossom.example.com");
    } catch (error) {
      expect((error as ArtifactFetchError).code).toBe("invalid-server");
    }
  });

  it("uses configured fallback servers for manifests without server tags", async () => {
    const manifest = await manifestFor([]);
    expect(manifest.servers).toEqual([]);
    await expect(fetchVerifiedArtifact(manifest)).rejects.toMatchObject({ name: "ArtifactFetchError", code: "no-servers" });
    const fetchImpl = (async () => bodyResponse(GOOD_BYTES)) as typeof fetch;
    const result = await fetchVerifiedArtifact(manifest, { fetchImpl, fallbackServers: ["https://configured.example"] });
    expect(result.server).toBe("https://configured.example");
    expect(new TextDecoder().decode(result.bytes)).toContain("verified artifact");
  });

  it("rejects manifests whose only server hints violate URL policy", async () => {
    const manifest = await manifestFor([]);
    const bad = { ...manifest, servers: ["https://user:pass@blossom.example.com"] } as NappletManifest;
    await expect(fetchVerifiedArtifact(bad)).rejects.toMatchObject({ code: "invalid-server" });
    const http = await manifestFor(["http://blossom.example.com"]);
    expect(http.servers).toEqual([]);
    expect(http.warnings.length).toBeGreaterThan(0);
    await expect(fetchVerifiedArtifact(http)).rejects.toMatchObject({ code: "no-servers" });
    const remoteHttp = { ...manifest, servers: ["http://blossom.example.com"] } as NappletManifest;
    await expect(fetchVerifiedArtifact(remoteHttp)).rejects.toMatchObject({ code: "invalid-server" });
  });

  it("allows loopback fallback HTTP only when explicitly enabled", async () => {
    const manifest = await manifestFor([]);
    const fetchImpl = (async () => bodyResponse(GOOD_BYTES)) as typeof fetch;
    await expect(fetchVerifiedArtifact(manifest, { fetchImpl, fallbackServers: ["http://localhost:9000"] }))
      .rejects.toMatchObject({ code: "invalid-server" });
    const result = await fetchVerifiedArtifact(manifest, {
      fetchImpl,
      fallbackServers: ["http://localhost:9000"],
      allowLocalhostHttp: true,
    });
    expect(result.server).toBe("http://localhost:9000");
    expect(new TextDecoder().decode(result.bytes)).toContain("verified artifact");
  });
});

describe("verified artifact fetching", () => {
  it("fetches by SHA-256 with credential-free manual requests and falls back after bad servers", async () => {
    const hash = await sha256Hex(GOOD_BYTES);
    const manifest = await manifestFor([
      "https://fail.example",
      "https://tamper.example",
      "https://good.example",
    ]);
    const requests: Array<{ url: string; init: RequestInit | undefined }> = [];
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      requests.push({ url, init });
      if (url.startsWith("https://fail.example/")) return new Response("nope", { status: 500 });
      if (url.startsWith("https://tamper.example/")) return bodyResponse(OTHER_BYTES);
      return bodyResponse(GOOD_BYTES);
    }) as typeof fetch;
    const result = await fetchVerifiedArtifact(manifest, { fetchImpl });
    expect(result.artifactHash).toBe(hash);
    expect(result.server).toBe("https://good.example");
    expect(new TextDecoder().decode(result.bytes)).toBe(new TextDecoder().decode(GOOD_BYTES));
    expect(requests.map((request) => request.url)).toEqual([
      "https://fail.example/" + hash,
      "https://tamper.example/" + hash,
      "https://good.example/" + hash,
    ]);
    for (const request of requests) {
      expect(request.init?.method).toBe("GET");
      expect(request.init?.redirect).toBe("follow");
      expect(request.init?.credentials).toBe("omit");
      expect(request.init?.referrerPolicy).toBe("no-referrer");
    }
  });

  it("fails opaquely when every server returns mismatched bytes", async () => {
    const manifest = await manifestFor(["https://bad.example"]);
    const fetchImpl = (async () => bodyResponse(OTHER_BYTES)) as typeof fetch;
    try {
      await fetchVerifiedArtifact(manifest, { fetchImpl });
      throw new Error("expected fetch failure");
    } catch (error) {
      expect(error).toBeInstanceOf(ArtifactFetchError);
      expect((error as ArtifactFetchError).code).toBe("verified-artifact-unavailable");
      expect((error as Error).message).not.toContain("https://bad.example");
    }
  });

  it("enforces the size limit and can fall back to a smaller valid response", async () => {
    const manifest = await manifestFor(["https://large.example", "https://good.example"]);
    const largeBytes = new Uint8Array(DEFAULT_MAX_ARTIFACT_BYTES + 1);
    const fetchImpl = (async (input: RequestInfo | URL): Promise<Response> => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.startsWith("https://large.example/")) return bodyResponse(largeBytes);
      return bodyResponse(GOOD_BYTES);
    }) as typeof fetch;
    const result = await fetchVerifiedArtifact(manifest, { fetchImpl, maxBytes: 64 });
    expect(result.server).toBe("https://good.example");

    const onlyLarge = await manifestFor(["https://large.example"]);
    await expect(fetchVerifiedArtifact(onlyLarge, { fetchImpl, maxBytes: 64 })).rejects.toMatchObject({
      name: "ArtifactFetchError",
      code: "verified-artifact-unavailable",
    });
  });

  it("rejects oversized content-length headers before reading the body", async () => {
    const manifest = await manifestFor(["https://large.example"]);
    const fetchImpl = (async () =>
      bodyResponse(GOOD_BYTES, { headers: { "content-length": "100000" } })) as typeof fetch;
    await expect(fetchVerifiedArtifact(manifest, { fetchImpl, maxBytes: 64 })).rejects.toMatchObject({
      code: "verified-artifact-unavailable",
    });
  });

  it("accepts Blossom redirects whose final bytes match the manifest hash", async () => {
    const manifest = await manifestFor(["https://redirect.example"]);
    const fetchImpl = (async () => {
      const response = bodyResponse(GOOD_BYTES);
      Object.defineProperty(response, "redirected", { value: true });
      return response;
    }) as typeof fetch;
    const result = await fetchVerifiedArtifact(manifest, { fetchImpl });
    expect(result.server).toBe("https://redirect.example");
    expect(result.artifactHash).toBe(manifest.artifactHash);
    expect(new TextDecoder().decode(result.bytes)).toBe(new TextDecoder().decode(GOOD_BYTES));
  });

  it("rejects mismatched bytes behind a redirect and falls back to another server", async () => {
    const manifest = await manifestFor(["https://redirect.example", "https://good.example"]);
    const requested: string[] = [];
    const fetchImpl = (async (input: RequestInfo | URL): Promise<Response> => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      requested.push(url);
      if (url.startsWith("https://redirect.example/")) {
        const response = bodyResponse(OTHER_BYTES);
        Object.defineProperty(response, "redirected", { value: true });
        return response;
      }
      return bodyResponse(GOOD_BYTES);
    }) as typeof fetch;
    const result = await fetchVerifiedArtifact(manifest, { fetchImpl });
    expect(result.server).toBe("https://good.example");
    expect(requested).toEqual([
      "https://redirect.example/" + manifest.artifactHash,
      "https://good.example/" + manifest.artifactHash,
    ]);
  });

  it("rejects tampered bytes with one byte changed", async () => {
    const manifest = await manifestFor(["https://tamper.example"]);
    const tampered = new Uint8Array(GOOD_BYTES);
    tampered[tampered.length - 1] = (tampered[tampered.length - 1] ?? 0) ^ 1;
    const fetchImpl = (async () => bodyResponse(tampered)) as typeof fetch;
    await expect(fetchVerifiedArtifact(manifest, { fetchImpl })).rejects.toMatchObject({
      code: "verified-artifact-unavailable",
    });
  });
});
