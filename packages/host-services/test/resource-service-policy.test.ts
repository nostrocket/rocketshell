import type { Runtime, ServiceHandler } from "@kehto/runtime";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createPolicyFetch, registerResourceService } from "../src/index.js";

const encoder = new TextEncoder();
const text = (value: string): Uint8Array => encoder.encode(value);
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xdb]);
const signal = (): AbortSignal => new AbortController().signal;
const asBody = (bytes: Uint8Array): BodyInit => bytes as unknown as BodyInit;

const toBase64 = (bytes: Uint8Array): string => btoa(String.fromCharCode(...bytes));
const fromBase64 = (value: string): Uint8Array => Uint8Array.from(atob(value), (char) => char.charCodeAt(0));
const hexToBytes = (hex: string): Uint8Array => Uint8Array.from(hex.match(/../g) ?? [], (pair) => Number.parseInt(pair, 16));
const bytesToHex = (bytes: Uint8Array): string => [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
  return bytesToHex(new Uint8Array(digest));
}

const BECH32_CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
const BECH32_GENERATOR = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
function bech32Polymod(values: readonly number[]): number {
  let checksum = 1;
  for (const value of values) {
    const top = checksum >> 25;
    checksum = ((checksum & 0x1ffffff) << 5) ^ value;
    for (let bit = 0; bit < 5; bit += 1) if ((top >> bit) & 1) checksum ^= BECH32_GENERATOR[bit]!;
  }
  return checksum;
}
function bech32Hrp(prefix: string): number[] {
  const out: number[] = [];
  for (const char of prefix) out.push(char.charCodeAt(0) >> 5);
  out.push(0);
  for (const char of prefix) out.push(char.charCodeAt(0) & 31);
  return out;
}
function convertBits(data: readonly number[], from: number, to: number, pad: boolean): number[] {
  let accumulator = 0;
  let bits = 0;
  const out: number[] = [];
  const maxValue = (1 << to) - 1;
  for (const value of data) {
    accumulator = (accumulator << from) | value;
    bits += from;
    while (bits >= to) { bits -= to; out.push((accumulator >> bits) & maxValue); }
  }
  if (pad && bits > 0) out.push((accumulator << (to - bits)) & maxValue);
  return out;
}
function encodeBech32(prefix: string, bytes: Uint8Array): string {
  const words = convertBits([...bytes], 8, 5, true);
  const checksum = bech32Polymod([...bech32Hrp(prefix), ...words, 0, 0, 0, 0, 0, 0]) ^ 1;
  const checksumWords = Array.from({ length: 6 }, (_, index) => (checksum >> (5 * (5 - index))) & 31);
  return prefix + "1" + [...words, ...checksumWords].map((word) => BECH32_CHARSET[word]!).join("");
}
function tlv(entries: ReadonlyArray<readonly [number, Uint8Array]>): Uint8Array {
  const out: number[] = [];
  for (const [type, value] of entries) out.push(type, value.length, ...value);
  return Uint8Array.from(out);
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("resource HTTP policy", () => {
  it("rejects private, loopback, credentialed, fragment, and unsupported URLs before fetch", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const policy = createPolicyFetch({});
    for (const url of [
      "https://127.0.0.1/secret",
      "https://10.0.0.2/a",
      "https://169.254.169.254/latest",
      "https://user:pass@example.com/a",
      "https://example.com/a#fragment"
    ]) {
      await expect(policy(url, { signal: signal() }), url).rejects.toMatchObject({ code: "blocked-by-policy" });
    }
    await expect(policy("ftp://example.com/a", { signal: signal() })).rejects.toMatchObject({ code: "unsupported-scheme" });
    await expect(policy("not a url", { signal: signal() })).rejects.toMatchObject({ code: "invalid-request" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("follows validated HTTPS redirects and rejects unsafe or excessive redirect chains", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: "https://next.example/b" } }))
      .mockResolvedValueOnce(new Response(asBody(png)));
    vi.stubGlobal("fetch", fetchMock);
    const response = await createPolicyFetch({})("https://media.example/a", { signal: signal() });
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1]?.[0]).toEqual(new URL("https://next.example/b"));

    for (const [location, code] of [
      ["https://127.0.0.1/secret", "blocked-by-policy"],
      ["https://10.0.0.2/secret", "blocked-by-policy"],
      ["http://remote.example/a", "unsupported-scheme"],
      ["https://user:pass@next.example/a", "blocked-by-policy"]
    ] as const) {
      const redirectFetch = vi.fn().mockResolvedValueOnce(new Response(null, { status: 302, headers: { location } }));
      vi.stubGlobal("fetch", redirectFetch);
      await expect(createPolicyFetch({})("https://media.example/a", { signal: signal() }), location)
        .rejects.toMatchObject({ code });
      expect(redirectFetch).toHaveBeenCalledTimes(1);
    }

    const chain = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: "https://media.example/2" } }))
      .mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: "https://media.example/3" } }));
    vi.stubGlobal("fetch", chain);
    await expect(createPolicyFetch({ maxRedirects: 1 })("https://media.example/1", { signal: signal() }))
      .rejects.toMatchObject({ code: "network-error", message: "Resource redirect limit exceeded" });
    expect(chain).toHaveBeenCalledTimes(2);

    const missingLocation = vi.fn().mockResolvedValueOnce(new Response(null, { status: 302 }));
    vi.stubGlobal("fetch", missingLocation);
    await expect(createPolicyFetch({})("https://media.example/a", { signal: signal() }))
      .rejects.toMatchObject({ code: "network-error", message: "Resource redirect missing location" });

    const malformedLocation = vi.fn().mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: "http://[::1" } }));
    vi.stubGlobal("fetch", malformedLocation);
    await expect(createPolicyFetch({})("https://media.example/a", { signal: signal() }))
      .rejects.toMatchObject({ code: "network-error", message: "Resource redirect is malformed" });

    const opaqueFetch = vi.fn().mockResolvedValueOnce({ type: "opaqueredirect", status: 0 } as unknown as Response);
    vi.stubGlobal("fetch", opaqueFetch);
    await expect(createPolicyFetch({})("https://media.example/a", { signal: signal() }))
      .rejects.toMatchObject({ code: "blocked-by-policy", message: "Resource redirect cannot be inspected under browser policy" });
  });

  it("allows plaintext only for explicitly opted-in loopback hosts", async () => {
    const fetchMock = vi.fn(async () => new Response(asBody(png)));
    vi.stubGlobal("fetch", fetchMock);
    const disabled = createPolicyFetch({});
    await expect(disabled("http://localhost:8080/a", { signal: signal() })).rejects.toMatchObject({ code: "unsupported-scheme" });
    await expect(disabled("http://127.0.0.1:8080/a", { signal: signal() })).rejects.toMatchObject({ code: "unsupported-scheme" });
    expect(fetchMock).not.toHaveBeenCalled();
    const enabled = createPolicyFetch({ allowHttpLocalhost: true });
    expect((await enabled("http://localhost:8080/a", { signal: signal() })).headers.get("content-type")).toBe("image/png");
    expect((await enabled("http://127.0.0.1:8080/a", { signal: signal() })).headers.get("content-type")).toBe("image/png");
    expect((await enabled("http://[::1]:8080/a", { signal: signal() })).headers.get("content-type")).toBe("image/png");
    await expect(enabled("http://remote.example/a", { signal: signal() })).rejects.toMatchObject({ code: "unsupported-scheme" });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("strips credential headers, sniffs MIME over upstream headers, enforces byte caps, and maps status failures", async () => {
    const fetchMock = vi.fn(async () => new Response(asBody(png), { headers: { "content-type": "text/html" } }));
    vi.stubGlobal("fetch", fetchMock);
    const response = await createPolicyFetch({})("https://media.example/a", {
      signal: signal(),
      headers: { Authorization: "secret", Cookie: "sid=1", "Proxy-Authorization": "basic", "X-Test": "kept" }
    });
    expect(response.headers.get("content-type")).toBe("image/png");
    const firstCall = fetchMock.mock.calls[0] as unknown as [RequestInfo | URL, RequestInit];
    expect(firstCall[1]).toMatchObject({
      redirect: "manual", credentials: "omit", referrerPolicy: "no-referrer"
    });
    expect(firstCall[1].headers).toEqual({ "X-Test": "kept" });

    const headerCap = vi.fn(async () => new Response(asBody(png), { headers: { "content-length": "999" } }));
    vi.stubGlobal("fetch", headerCap);
    await expect(createPolicyFetch({ maximumBytes: 10 })("https://media.example/a", { signal: signal() }))
      .rejects.toMatchObject({ code: "too-large" });

    vi.stubGlobal("fetch", vi.fn(async () => new Response(asBody(new Uint8Array(20)))));
    await expect(createPolicyFetch({ maximumBytes: 10 })("https://media.example/a", { signal: signal() }))
      .rejects.toMatchObject({ code: "too-large" });

    vi.stubGlobal("fetch", vi.fn(async () => new Response("missing", { status: 404 })));
    await expect(createPolicyFetch({})("https://media.example/a", { signal: signal() })).rejects.toMatchObject({ code: "not-found" });
    vi.stubGlobal("fetch", vi.fn(async () => new Response("error", { status: 500 })));
    await expect(createPolicyFetch({})("https://media.example/a", { signal: signal() })).rejects.toMatchObject({ code: "network-error" });

    vi.stubGlobal("fetch", vi.fn(async () => new Response(asBody(new Uint8Array([0, 1, 2, 3])))));
    await expect(createPolicyFetch({})("https://media.example/bin", { signal: signal() }))
      .rejects.toMatchObject({ code: "decode-failed", message: "Resource media type denied" });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(asBody(text('{"a":1}')))));
    expect((await createPolicyFetch({})("https://media.example/json", { signal: signal() })).headers.get("content-type"))
      .toBe("application/json");
  });

  it("maps timeouts to timeout and propagates caller cancellation", async () => {
    let seenSignal: AbortSignal | undefined;
    const hangingFetch = vi.fn((_url: unknown, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      seenSignal = init?.signal ?? undefined;
      init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
    }));
    vi.stubGlobal("fetch", hangingFetch);
    await expect(createPolicyFetch({ timeoutMs: 10 })("https://media.example/a", { signal: signal() }))
      .rejects.toMatchObject({ code: "timeout", message: "Resource request timed out" });
    expect(seenSignal?.aborted).toBe(true);

    const abortableFetch = vi.fn((_url: unknown, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      if (init?.signal?.aborted) { reject(new DOMException("Aborted", "AbortError")); return; }
      init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
    }));
    vi.stubGlobal("fetch", abortableFetch);
    const controller = new AbortController();
    const pending = createPolicyFetch({})("https://media.example/a", { signal: controller.signal });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    const preAborted = new AbortController();
    preAborted.abort();
    await expect(createPolicyFetch({})("https://media.example/b", { signal: preAborted.signal }))
      .rejects.toMatchObject({ name: "AbortError" });
  });

  it("enforces in-flight, rate, and quota limits and shares single-flight requests", async () => {
    let releaseFirst: ((response: Response) => void) | undefined;
    const inflightFetch = vi.fn((_url: unknown) => {
      if (inflightFetch.mock.calls.length === 1) {
        return new Promise<Response>((resolve) => { releaseFirst = resolve; });
      }
      return Promise.resolve(new Response(asBody(jpeg)));
    });
    vi.stubGlobal("fetch", inflightFetch);
    const inflight = createPolicyFetch({ maxInflight: 1 });
    const first = inflight("https://media.example/a", { signal: signal(), windowId: "w1" });
    await expect(inflight("https://media.example/b", { signal: signal(), windowId: "w1" }))
      .rejects.toMatchObject({ code: "quota-exceeded", message: "Resource in-flight limit exceeded" });
    releaseFirst!(new Response(asBody(jpeg)));
    expect((await first).headers.get("content-type")).toBe("image/jpeg");
    expect((await inflight("https://media.example/c", { signal: signal(), windowId: "w1" })).headers.get("content-type"))
      .toBe("image/jpeg");

    const rateFetch = vi.fn(async () => new Response(asBody(jpeg)));
    vi.stubGlobal("fetch", rateFetch);
    const rate = createPolicyFetch({ requestsPerMinute: 1 });
    await rate("https://media.example/a", { signal: signal(), windowId: "w1" });
    await expect(rate("https://media.example/b", { signal: signal(), windowId: "w1" }))
      .rejects.toMatchObject({ code: "quota-exceeded", message: "Resource request rate limit exceeded" });
    await rate("https://media.example/c", { signal: signal(), windowId: "w2" });
    expect(rateFetch).toHaveBeenCalledTimes(2);

    const quotaFetch = vi.fn(async () => new Response(asBody(jpeg)));
    vi.stubGlobal("fetch", quotaFetch);
    const quota = createPolicyFetch({ quotaBytes: 4 });
    await quota("https://media.example/a", { signal: signal(), windowId: "w1" });
    await expect(quota("https://media.example/b", { signal: signal(), windowId: "w1" }))
      .rejects.toMatchObject({ code: "quota-exceeded", message: "Resource blob quota exceeded" });
    expect((await quota("https://media.example/c", { signal: signal(), windowId: "w2" })).headers.get("content-type"))
      .toBe("image/jpeg");

    let releaseSingle: ((response: Response) => void) | undefined;
    const singleFetch = vi.fn(() => new Promise<Response>((resolve) => { releaseSingle = resolve; }));
    vi.stubGlobal("fetch", singleFetch);
    const singlePolicy = createPolicyFetch({});
    const sharedA = singlePolicy("https://media.example/shared", { signal: signal(), windowId: "w1" });
    const sharedB = singlePolicy("https://media.example/shared", { signal: signal(), windowId: "w1" });
    expect(singleFetch).toHaveBeenCalledOnce();
    releaseSingle!(new Response(asBody(jpeg)));
    const [sharedResponseA, sharedResponseB] = await Promise.all([sharedA, sharedB]);
    expect(sharedResponseA.headers.get("content-type")).toBe("image/jpeg");
    expect(sharedResponseB.headers.get("content-type")).toBe("image/jpeg");
    expect(singleFetch).toHaveBeenCalledOnce();
  });

  it("rejects raw SVG delivery and unsafe SVG content", async () => {
    const safe = '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"></svg>';
    const dataUrl = "data:image/svg+xml," + encodeURIComponent(safe);
    await expect(createPolicyFetch({})(dataUrl, { signal: signal() }))
      .rejects.toMatchObject({ code: "decode-failed", message: "SVG rasterization is unavailable in this host" });
    const unsafe = '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>';
    await expect(createPolicyFetch({})("data:image/svg+xml," + encodeURIComponent(unsafe), { signal: signal() }))
      .rejects.toMatchObject({ code: "decode-failed", message: "SVG references scripts or external resources" });
    const external = '<svg xmlns="http://www.w3.org/2000/svg"><image href="https://evil.example/x.png"/></svg>';
    await expect(createPolicyFetch({})("data:image/svg+xml," + encodeURIComponent(external), { signal: signal() }))
      .rejects.toMatchObject({ code: "decode-failed", message: "SVG references scripts or external resources" });
  });

  it("rasterizes safe SVG through a worker and enforces SVG caps", async () => {
    const instances: Array<{ posted: unknown[]; terminated: boolean; respond: boolean }> = [];
    class FakeWorker {
      onmessage: ((event: { data: unknown }) => void) | null = null;
      onerror: (() => void) | null = null;
      posted: unknown[] = [];
      terminated = false;
      respond = true;
      readonly url: string;
      constructor(url: string) {
        this.url = url;
        instances.push(this);
      }
      postMessage(message: unknown): void {
        this.posted.push(message);
        if (this.respond) {
          queueMicrotask(() => {
            if (this.terminated) return;
            const buffer = png.buffer.slice(0) as ArrayBuffer;
            this.onmessage?.({ data: { ok: true, buffer } });
          });
        }
      }
      terminate(): void { this.terminated = true; }
    }
    vi.stubGlobal("Worker", FakeWorker);
    vi.stubGlobal("OffscreenCanvas", class {});
    vi.stubGlobal("createImageBitmap", async () => ({}));
    const createDescriptor = Object.getOwnPropertyDescriptor(URL, "createObjectURL");
    const revokeDescriptor = Object.getOwnPropertyDescriptor(URL, "revokeObjectURL");
    Object.defineProperty(URL, "createObjectURL", { value: vi.fn(() => "blob:worker"), configurable: true, writable: true });
    Object.defineProperty(URL, "revokeObjectURL", { value: vi.fn(), configurable: true, writable: true });
    try {
      const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"></svg>';
      const dataUrl = "data:image/svg+xml," + encodeURIComponent(svg);
      const response = await createPolicyFetch({})(dataUrl, { signal: signal() });
      expect(response.headers.get("content-type")).toBe("image/png");
      expect(new Uint8Array(await response.arrayBuffer())).toEqual(png);
      expect(instances).toHaveLength(1);
      expect(instances[0]!.posted[0]).toEqual({ svg });
      expect(instances[0]!.terminated).toBe(true);
      expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:worker");

      await expect(createPolicyFetch({ maxSvgBytes: 5 })(dataUrl, { signal: signal() }))
        .rejects.toMatchObject({ code: "too-large", message: "SVG exceeds rasterization byte cap" });
      const tinyDataUrl = "data:image/svg+xml," + encodeURIComponent("<svg >");
      await expect(createPolicyFetch({ maximumBytes: 7 })(tinyDataUrl, { signal: signal() }))
        .rejects.toMatchObject({ code: "too-large", message: "Rasterized SVG exceeds byte limit" });
    } finally {
      if (createDescriptor) Object.defineProperty(URL, "createObjectURL", createDescriptor);
      else delete (URL as unknown as Record<string, unknown>).createObjectURL;
      if (revokeDescriptor) Object.defineProperty(URL, "revokeObjectURL", revokeDescriptor);
      else delete (URL as unknown as Record<string, unknown>).revokeObjectURL;
    }
    const timedOutInstances: FakeWorker[] = [];
    class HangingWorker extends FakeWorker {
      override respond = false;
      override postMessage(message: unknown): void { timedOutInstances.push(this); this.posted.push(message); }
    }
    vi.stubGlobal("Worker", HangingWorker);
    const createDescriptor2 = Object.getOwnPropertyDescriptor(URL, "createObjectURL");
    const revokeDescriptor2 = Object.getOwnPropertyDescriptor(URL, "revokeObjectURL");
    Object.defineProperty(URL, "createObjectURL", { value: vi.fn(() => "blob:worker"), configurable: true, writable: true });
    Object.defineProperty(URL, "revokeObjectURL", { value: vi.fn(), configurable: true, writable: true });
    try {
      const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"></svg>';
      const dataUrl = "data:image/svg+xml," + encodeURIComponent(svg);
      await expect(createPolicyFetch({ svgTimeoutMs: 5 })(dataUrl, { signal: signal() }))
        .rejects.toMatchObject({ code: "timeout", message: "SVG rasterization timed out" });
      expect(timedOutInstances).toHaveLength(1);
      expect(timedOutInstances[0]!.terminated).toBe(true);
    } finally {
      if (createDescriptor2) Object.defineProperty(URL, "createObjectURL", createDescriptor2);
      else delete (URL as unknown as Record<string, unknown>).createObjectURL;
      if (revokeDescriptor2) Object.defineProperty(URL, "revokeObjectURL", revokeDescriptor2);
      else delete (URL as unknown as Record<string, unknown>).revokeObjectURL;
    }
  });
});

describe("resource schemes", () => {
  it("decodes, sniffs, and limits data URLs without network access", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const pngResponse = await createPolicyFetch({})("data:image/png;base64," + toBase64(png), { signal: signal() });
    expect(pngResponse.headers.get("content-type")).toBe("image/png");
    expect(new Uint8Array(await pngResponse.arrayBuffer())).toEqual(png);
    const textResponse = await createPolicyFetch({})("data:text/plain,hello%20world", { signal: signal() });
    expect(textResponse.headers.get("content-type")).toBe("text/plain");
    expect(new TextDecoder().decode(new Uint8Array(await textResponse.arrayBuffer()))).toBe("hello world");
    const jsonResponse = await createPolicyFetch({})("data:application/json," + encodeURIComponent('{"a":1}'), { signal: signal() });
    expect(jsonResponse.headers.get("content-type")).toBe("application/json");
    await expect(createPolicyFetch({})("data:image/png;base64,@@@", { signal: signal() }))
      .rejects.toMatchObject({ code: "decode-failed" });
    await expect(createPolicyFetch({})("data:text/plain,%ZZ", { signal: signal() }))
      .rejects.toMatchObject({ code: "decode-failed" });
    await expect(createPolicyFetch({ maximumBytes: 2 })("data:text/plain,hello", { signal: signal() }))
      .rejects.toMatchObject({ code: "too-large" });
    await expect(createPolicyFetch({ allowedMimeTypes: ["image/png"] })("data:text/plain,hello", { signal: signal() }))
      .rejects.toMatchObject({ code: "decode-failed", message: "Resource media type denied" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("resolves one-hop nostr NIP-19 references through the policy resolver", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const pubkey = "aa".repeat(32);
    const eventId = "bb".repeat(32);
    const npub = encodeBech32("npub", hexToBytes(pubkey));
    const note = encodeBech32("note", hexToBytes(eventId));
    const nevent = encodeBech32("nevent", tlv([[0, hexToBytes(eventId)], [1, text("wss://relay.example")]]));
    const references: unknown[] = [];
    const policy = createPolicyFetch({
      resolveNostrEvent: async (reference) => {
        references.push(reference);
        if ("pubkey" in reference) return "profile text";
        return { id: eventId, kind: 1 };
      }
    });
    const textResponse = await policy("nostr:" + npub, { signal: signal() });
    expect(textResponse.headers.get("content-type")).toBe("text/plain");
    expect(new TextDecoder().decode(new Uint8Array(await textResponse.arrayBuffer()))).toBe("profile text");
    const jsonResponse = await policy("nostr:" + note, { signal: signal() });
    expect(jsonResponse.headers.get("content-type")).toBe("application/json");
    expect(JSON.parse(new TextDecoder().decode(new Uint8Array(await jsonResponse.arrayBuffer())))).toEqual({ id: eventId, kind: 1 });
    await policy("nostr:" + nevent, { signal: signal() });
    expect(references).toEqual([{ pubkey }, { eventId }, { eventId }]);
    await expect(policy("nostr:notbech32", { signal: signal() })).rejects.toMatchObject({ code: "invalid-request" });
    await expect(policy("nostr:" + encodeBech32("naddr", tlv([[0, new Uint8Array(32)]])) , { signal: signal() }))
      .rejects.toMatchObject({ code: "not-found" });
    await expect(createPolicyFetch({})("nostr:" + note, { signal: signal() }))
      .rejects.toMatchObject({ code: "unsupported-scheme" });
    await expect(policy("nostr:" + encodeBech32("nevent", new Uint8Array(4)), { signal: signal() }))
      .rejects.toMatchObject({ code: "invalid-request" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("verifies blossom SHA-256 and size, falls back across servers, and enforces host policy", async () => {
    const hash = await sha256Hex(jpeg);
    const blobPath = "/" + hash + ".jpg";
    const uri = "blossom:" + hash + ".jpg";
    const fetchMock = vi.fn(async () => new Response(asBody(jpeg)));
    vi.stubGlobal("fetch", fetchMock);
    const response = await createPolicyFetch({
      getBlossomServers: () => ["https://configured.example"]
    })(uri, { signal: signal() });
    expect(response.headers.get("content-type")).toBe("image/jpeg");
    expect(fetchMock).toHaveBeenCalledWith(new URL("https://configured.example" + blobPath), expect.anything());

    const hintFetch = vi.fn(async () => new Response(asBody(jpeg)));
    vi.stubGlobal("fetch", hintFetch);
    await createPolicyFetch({})(
      uri + "?xs=https://user:pass@bad.example&xs=https://bad.example/path&xs=https://first.example&sz=" + jpeg.byteLength,
      { signal: signal() }
    );
    expect(hintFetch).toHaveBeenCalledOnce();
    expect((hintFetch.mock.calls[0] as unknown as [RequestInfo | URL])[0]).toEqual(new URL("https://first.example" + blobPath));

    const fallbackFetch = vi.fn()
      .mockRejectedValueOnce(new Error("origin down"))
      .mockResolvedValueOnce(new Response(asBody(jpeg)));
    vi.stubGlobal("fetch", fallbackFetch);
    await createPolicyFetch({})(
      uri + "?xs=https://one.example&xs=https://two.example",
      { signal: signal() }
    );
    expect(fallbackFetch).toHaveBeenCalledTimes(2);
    expect((fallbackFetch.mock.calls[1] as unknown as [RequestInfo | URL])[0]).toEqual(new URL("https://two.example" + blobPath));

    const mismatchFetch = vi.fn(async () => new Response(asBody(png)));
    vi.stubGlobal("fetch", mismatchFetch);
    await expect(createPolicyFetch({})(
      uri + "?xs=https://one.example&xs=https://two.example",
      { signal: signal() }
    )).rejects.toMatchObject({ code: "decode-failed", message: "Blossom SHA-256 mismatch" });
    expect(mismatchFetch).toHaveBeenCalledOnce();

    const sizeFetch = vi.fn(async () => new Response(asBody(jpeg)));
    vi.stubGlobal("fetch", sizeFetch);
    await expect(createPolicyFetch({})(uri + "?xs=https://one.example&sz=999", { signal: signal() }))
      .rejects.toMatchObject({ code: "decode-failed", message: "Blossom size mismatch" });
    for (const invalid of [
      "blossom:" + hash + ".jpg#frag",
      "blossom:" + hash,
      uri + "?sz=0",
      uri + "?sz=nope"
    ]) {
      await expect(createPolicyFetch({})(invalid, { signal: signal() }), invalid)
        .rejects.toMatchObject({ code: "invalid-request" });
    }
    await expect(createPolicyFetch({})(uri, { signal: signal() }))
      .rejects.toMatchObject({ code: "network-error", message: "No Blossom server available" });

    const localFetch = vi.fn(async () => new Response(asBody(jpeg)));
    vi.stubGlobal("fetch", localFetch);
    await expect(createPolicyFetch({ getBlossomServers: () => ["http://127.0.0.1:9000"] })(uri, { signal: signal() }))
      .rejects.toMatchObject({ code: "network-error", message: "No Blossom server available" });
    const localResponse = await createPolicyFetch({
      allowHttpLocalhost: true,
      getBlossomServers: () => ["http://127.0.0.1:9000"]
    })(uri, { signal: signal() });
    expect(localResponse.headers.get("content-type")).toBe("image/jpeg");
    expect(localFetch).toHaveBeenCalledWith(new URL("http://127.0.0.1:9000" + blobPath), expect.anything());
  });

  it("parses and validates hashtree references, filters private roots, and delegates resolution", async () => {
    const hash = "ab".repeat(32);
    const key = "cd".repeat(32);
    const pubkey = "ef".repeat(32);
    const npub = encodeBech32("npub", hexToBytes(pubkey));
    const nhash = encodeBech32("nhash", tlv([[0, hexToBytes(hash)]]));
    const nhashKey = encodeBech32("nhash", tlv([[0, hexToBytes(hash)], [5, hexToBytes(key)]]));
    const references: unknown[] = [];
    const policy = createPolicyFetch({
      resolveHashtree: async (reference) => {
        references.push(reference);
        return text("hashtree bytes");
      }
    });
    const nhashResponse = await policy(nhash, { signal: signal() });
    expect(nhashResponse.headers.get("content-type")).toBe("text/plain");
    expect(new TextDecoder().decode(new Uint8Array(await nhashResponse.arrayBuffer()))).toBe("hashtree bytes");
    await policy("hashtree:" + nhashKey, { signal: signal() });
    await policy("htree://" + npub + "/docs/readme.txt", { signal: signal() });
    await policy("htree://" + pubkey + "/tree/file#k=" + key, { signal: signal() });
    expect(references).toEqual([
      { kind: "nhash", hash },
      { kind: "nhash", hash, key },
      { kind: "htree", pubkey, tree: "docs", path: ["readme.txt"], fragment: "" },
      { kind: "htree", pubkey, tree: "tree", path: ["file"], fragment: "k=" + key, key }
    ]);

    const invalid = [
      nhash.slice(0, -1) + (nhash.endsWith("q") ? "p" : "q"),
      encodeBech32("nhash", tlv([[0, hexToBytes(hash)], [9, new Uint8Array([1])]])),
      encodeBech32("nhash", tlv([[0, new Uint8Array(31)]])),
      "htree://" + npub + "/tree/file?query=1",
      "htree://" + npub + "/tree/a:b",
      "htree://" + npub + "/tree/%ZZ",
      "htree://" + npub,
      "htree://not-an-npub/tree/file",
      "htree://" + npub + "/tree/file#unknown",
      "htree://" + npub + "/tree/file#link-visible"
    ];
    for (const url of invalid) {
      await expect(policy(url, { signal: signal() }), url).rejects.toMatchObject({ code: "invalid-request" });
    }
    await expect(policy("htree://" + npub + "/tree/file#private", { signal: signal() }))
      .rejects.toMatchObject({ code: "blocked-by-policy" });
    expect(references).toHaveLength(4);
    await expect(createPolicyFetch({})("htree://" + npub + "/tree/file", { signal: signal() }))
      .rejects.toMatchObject({ code: "unsupported-scheme", message: "Hashtree resolution is unavailable" });
    await expect(createPolicyFetch({ resolveHashtree: async () => undefined })("htree://" + npub + "/tree/file", { signal: signal() }))
      .rejects.toMatchObject({ code: "not-found" });
    await expect(createPolicyFetch({})( "ftp://example.com/a", { signal: signal() }))
      .rejects.toMatchObject({ code: "unsupported-scheme" });
  });

  it("registers resource service info, bytes, and bare nhash bytesMany behavior", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const registered: ServiceHandler[] = [];
      const runtime = { registerService: (_name: string, value: ServiceHandler) => { registered.push(value); } } as unknown as Runtime;
      const hash = "ab".repeat(32);
      const nhash = encodeBech32("nhash", tlv([[0, hexToBytes(hash)]]));
      const references: unknown[] = [];
      registerResourceService(runtime, {
        maximumBytes: 1024,
        maxUrls: 2,
        allowHttpLocalhost: true,
        resolveHashtree: async (reference) => { references.push(reference); return text("hello"); },
        resolveNostrEvent: async () => ({ id: "ab".repeat(32), kind: 1 })
      });
      const handler = registered[0]!;
      const send = vi.fn();
      handler.handleMessage("window-1", { type: "resource.info", id: "info-1" } as never, send);
      await vi.waitFor(() => expect(send.mock.calls.some(([message]) => (message as { type?: string }).type === "resource.info.result")).toBe(true));
      const info = send.mock.calls.map(([message]) => message as Record<string, unknown>)
        .find((message) => message.type === "resource.info.result")!;
      expect(info).toMatchObject({
        type: "resource.info.result",
        id: "info-1",
        info: {
          maxBytes: 1024,
          maxUrls: 2,
          schemes: expect.arrayContaining([
            { scheme: "data", enabled: true },
            { scheme: "https", enabled: true },
            { scheme: "http", enabled: true },
            { scheme: "blossom", enabled: true },
            { scheme: "htree", enabled: true },
            { scheme: "hashtree", enabled: true },
            { scheme: "nostr", enabled: true }
          ])
        }
      });

      const bytesSend = vi.fn();
      handler.handleMessage("window-1", { type: "resource.bytes", id: "bytes-1", url: nhash } as never, bytesSend);
      await vi.waitFor(() => expect(bytesSend.mock.calls.some(([message]) => (message as { type?: string }).type === "resource.bytes.result")).toBe(true));
      const bytesResult = bytesSend.mock.calls.map(([message]) => message as Record<string, unknown>)
        .find((message) => message.type === "resource.bytes.result")!;
      expect(bytesResult).toMatchObject({
        type: "resource.bytes.result",
        id: "bytes-1",
        mime: "text/plain",
        blob: toBase64(text("hello"))
      });
      expect(references).toEqual([{ kind: "nhash", hash }]);

      const manySend = vi.fn();
      const dataUrl = "data:text/plain,world";
      handler.handleMessage("window-1", {
        type: "resource.bytesMany",
        id: "many-1",
        urls: [nhash, dataUrl]
      } as never, manySend);
      await vi.waitFor(() => expect(manySend.mock.calls.some(([message]) => (message as { type?: string }).type === "resource.bytesMany.result")).toBe(true));
      const manyResult = manySend.mock.calls.map(([message]) => message as Record<string, unknown>)
        .find((message) => message.type === "resource.bytesMany.result")!;
      expect(manyResult).toMatchObject({
        type: "resource.bytesMany.result",
        id: "many-1",
        items: [
          { url: nhash, ok: true, mime: "text/plain", blob: toBase64(text("hello")) },
          { url: dataUrl, ok: true, mime: "text/plain", blob: toBase64(text("world")) }
        ]
      });
      expect(references).toHaveLength(2);

      const overCapSend = vi.fn();
      handler.handleMessage("window-1", {
        type: "resource.bytesMany",
        id: "many-over",
        urls: [dataUrl, dataUrl, dataUrl]
      } as never, overCapSend);
      await vi.waitFor(() => expect(overCapSend).toHaveBeenCalled());
      expect(overCapSend).toHaveBeenCalledWith(expect.objectContaining({
        type: "resource.bytesMany.error",
        id: "many-over",
        error: "too-large"
      }));

      const disabledRegistered: ServiceHandler[] = [];
      registerResourceService({
        registerService: (_name: string, value: ServiceHandler) => { disabledRegistered.push(value); }
      } as unknown as Runtime, {});
      const disabledSend = vi.fn();
      disabledRegistered[0]!.handleMessage("window-1", { type: "resource.info", id: "info-2" } as never, disabledSend);
      await vi.waitFor(() => expect(disabledSend).toHaveBeenCalled());
      expect(disabledSend.mock.calls[0]?.[0]).toMatchObject({
        type: "resource.info.result",
        id: "info-2",
        info: {
          schemes: expect.arrayContaining([
            { scheme: "http", enabled: false },
            { scheme: "htree", enabled: false },
            { scheme: "hashtree", enabled: false },
            { scheme: "nostr", enabled: false }
          ])
        }
      });
      expect(fromBase64(toBase64(text("hello")))).toEqual(text("hello"));
    } finally {
      warn.mockRestore();
    }
  });
});
