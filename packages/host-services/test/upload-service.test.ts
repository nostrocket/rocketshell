import type { Runtime, ServiceHandler } from "@kehto/runtime";
import { describe, expect, it, vi } from "vitest";
import {
  createUploadAllowanceStore,
  registerUploadService,
  type UploadConsentContext,
  type UploadHostOptions,
  type UploadServiceRegistration
} from "../src/index.js";

const defaultSignEvent: NonNullable<UploadHostOptions["signEvent"]> = async (template) => ({
  id: "11".repeat(32),
  pubkey: "aa".repeat(32),
  created_at: template.created_at,
  kind: template.kind,
  tags: template.tags.map((tag) => [...tag]),
  content: template.content,
  sig: "bb".repeat(64)
});

type WireMessage = { type?: string; [key: string]: unknown };

function setup(
  options: Partial<UploadHostOptions> & { readonly blossomServers: readonly string[] }
): {
  readonly handler: () => ServiceHandler;
  readonly registration: UploadServiceRegistration;
  readonly signEvent: UploadHostOptions["signEvent"];
} {
  const registered: ServiceHandler[] = [];
  const runtime = {
    registerService: (_name: string, value: ServiceHandler) => { registered.push(value); }
  } as unknown as Runtime;
  const { signEvent: suppliedSignEvent, ...rest } = options;
  const signEvent = suppliedSignEvent ?? defaultSignEvent;
  const registration = registerUploadService(runtime, {
    ...rest,
    blossomServers: options.blossomServers,
    signEvent
  });
  return { handler: () => registered[registered.length - 1]!, registration, signEvent };
}

let requestCounter = 0;
const nextRequestId = (): string => `request-${++requestCounter}`;

function messages(send: ReturnType<typeof vi.fn>): WireMessage[] {
  return send.mock.calls.map(([message]) => message as WireMessage);
}

async function waitForMessage(send: ReturnType<typeof vi.fn>, type: string): Promise<WireMessage> {
  await vi.waitFor(() => {
    expect(messages(send).some((message) => message.type === type)).toBe(true);
  });
  return messages(send).find((message) => message.type === type)!;
}

async function sendUpload(
  handler: ServiceHandler,
  request: Record<string, unknown>,
  options: { windowId?: string; id?: string } = {}
): Promise<{ send: ReturnType<typeof vi.fn>; result: WireMessage }> {
  const send = vi.fn();
  handler.handleMessage(
    options.windowId ?? "window-1",
    { type: "upload.upload", id: options.id ?? nextRequestId(), request } as never,
    send
  );
  const result = await waitForMessage(send, "upload.upload.result");
  return { send, result };
}

function blobPart(bytes: Uint8Array): ArrayBuffer {
  const copy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(copy).set(bytes);
  return copy;
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function bodyBytes(body: BodyInit | null | undefined): Promise<Uint8Array> {
  if (body instanceof ArrayBuffer) return new Uint8Array(body);
  if (ArrayBuffer.isView(body)) return new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
  if (body instanceof Blob) return new Uint8Array(await body.arrayBuffer());
  return new Uint8Array();
}

function blossomFetch(options: { status?: number; failWith?: Error; typeOverride?: string } = {}) {
  const calls: Array<{ url: string; method: string; headers: Record<string, string>; bytes: Uint8Array }> = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (options.failWith) throw options.failWith;
    const bytes = await bodyBytes(init?.body);
    const headers = (init?.headers ?? {}) as Record<string, string>;
    calls.push({ url: String(input), method: init?.method ?? "GET", headers, bytes });
    if (options.status !== undefined && options.status >= 400) {
      return new Response("upload rejected", { status: options.status });
    }
    const sha256 = await sha256Hex(bytes);
    const type = options.typeOverride ?? headers["Content-Type"] ?? "image/png";
    return new Response(JSON.stringify({
      url: "https://cdn.example/" + sha256,
      sha256,
      size: bytes.byteLength,
      type
    }), { status: 200, headers: { "content-type": "application/json" } });
  });
  return { fetchMock, calls };
}

function concatBytes(chunks: readonly Uint8Array[]): Uint8Array {
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const output = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { output.set(chunk, offset); offset += chunk.length; }
  return output;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const output = new Uint8Array(12 + data.length);
  output[0] = (data.length >>> 24) & 0xff;
  output[1] = (data.length >>> 16) & 0xff;
  output[2] = (data.length >>> 8) & 0xff;
  output[3] = data.length & 0xff;
  output.set(new TextEncoder().encode(type), 4);
  output.set(data, 8);
  return output;
}

function makePng(): { bytes: Uint8Array; stripped: Uint8Array } {
  const signature = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = pngChunk("IHDR", new Uint8Array([0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0]));
  const text = pngChunk("tEXt", new TextEncoder().encode("Comment\0secret-location"));
  const exif = pngChunk("eXIf", new Uint8Array([1, 2, 3, 4]));
  const idat = pngChunk("IDAT", new Uint8Array([0x78, 0x9c, 0x03, 0x00, 0x00, 0x00, 0x00, 0x01]));
  const iend = pngChunk("IEND", new Uint8Array());
  return {
    bytes: concatBytes([signature, ihdr, text, exif, idat, iend]),
    stripped: concatBytes([signature, ihdr, idat, iend])
  };
}

function jpegSegment(marker: number, data: number[]): number[] {
  const length = data.length + 2;
  return [0xff, marker, (length >>> 8) & 0xff, length & 0xff, ...data];
}

function makeJpeg(): { bytes: Uint8Array; stripped: Uint8Array } {
  const app0 = jpegSegment(0xe0, [0x4a, 0x46, 0x49, 0x46]);
  const app1 = jpegSegment(0xe1, [0x45, 0x78, 0x69, 0x66, 0x00, 0x00, 1, 2, 3]);
  const comment = jpegSegment(0xfe, Array.from(new TextEncoder().encode("secret-location")));
  const scan = [0xff, 0xda, 0x00, 0x02, 0x11, 0x22, 0xff, 0xd9];
  return {
    bytes: new Uint8Array([0xff, 0xd8, ...app0, ...app1, ...comment, ...scan]),
    stripped: new Uint8Array([0xff, 0xd8, ...app0, ...scan])
  };
}

function makeWebp(): { bytes: Uint8Array; stripped: Uint8Array } {
  const header = new Uint8Array(12);
  header.set(new TextEncoder().encode("RIFF"), 0);
  header.set(new TextEncoder().encode("WEBP"), 8);
  const chunk = (type: string, data: Uint8Array): Uint8Array => {
    const padded = data.length % 2 === 1 ? data.length + 1 : data.length;
    const output = new Uint8Array(8 + padded);
    output.set(new TextEncoder().encode(type), 0);
    output[4] = data.length & 0xff;
    output[5] = (data.length >>> 8) & 0xff;
    output[6] = (data.length >>> 16) & 0xff;
    output[7] = (data.length >>> 24) & 0xff;
    output.set(data, 8);
    return output;
  };
  const vp8x = chunk("VP8X", new Uint8Array(10).fill(7));
  const exif = chunk("EXIF", new Uint8Array([1, 2, 3]));
  const xmp = chunk("XMP ", new TextEncoder().encode("secret"));
  const image = chunk("VP8 ", new Uint8Array([9, 8, 7, 6]));
  const makeRiff = (chunks: readonly Uint8Array[]): Uint8Array => {
    const body = concatBytes(chunks);
    const out = new Uint8Array(12 + body.length);
    out.set(new TextEncoder().encode("RIFF"), 0);
    out.set(new TextEncoder().encode("WEBP"), 8);
    const size = out.length - 8;
    out[4] = size & 0xff;
    out[5] = (size >>> 8) & 0xff;
    out[6] = (size >>> 16) & 0xff;
    out[7] = (size >>> 24) & 0xff;
    out.set(body, 12);
    return out;
  };
  return {
    bytes: makeRiff([vp8x, exif, xmp, image]),
    stripped: makeRiff([vp8x, image])
  };
}

describe("upload service policy", () => {
  it("normalizes Blossom servers, rejects insecure remote origins, and advertises policy limits", async () => {
    expect(() => setup({ blossomServers: ["http://blossom.example"] })).toThrow("Blossom server scheme forbidden");
    expect(() => setup({ blossomServers: ["not a url"] })).toThrow();
    const installed = setup({
      blossomServers: ["https://blossom.example/", "https://user:pass@blossom.example/?ignored=1#frag", "http://127.0.0.1:9000/"],
      maxBytes: 1234,
      policy: { mimeTypes: ["text/plain"], allowedRails: ["blossom"], maxUploadsPerMinute: 2, quotaBytes: 99, stripMetadata: false }
    });
    expect(installed.registration.servers()).toEqual(["https://blossom.example", "http://127.0.0.1:9000"]);
    const send = vi.fn();
    installed.handler().handleMessage("window-1", { type: "upload.info", id: "info-1" } as never, send);
    const info = await waitForMessage(send, "upload.info.result");
    expect(info).toEqual({
      type: "upload.info.result",
      id: "info-1",
      info: {
        rails: [{ rail: "blossom", enabled: true, returns: ["url", "sha256", "size", "mimeType", "nip94"] }],
        maxBytes: 1234,
        mimeTypes: ["text/plain"]
      }
    });
    installed.registration.update([]);
    const emptyInfoSend = vi.fn();
    installed.handler().handleMessage("window-1", { type: "upload.info", id: "info-2" } as never, emptyInfoSend);
    const emptyInfo = await waitForMessage(emptyInfoSend, "upload.info.result");
    expect(emptyInfo.info).toMatchObject({ rails: [{ rail: "blossom", enabled: false }] });
  });

  it("rejects unsupported rails, unavailable servers, disallowed MIME types, and oversized data before signing", async () => {
    const signEvent = vi.fn(defaultSignEvent);
    const configured = setup({
      blossomServers: ["https://blossom.example"],
      maxBytes: 4,
      policy: { allowedRails: ["blossom"], mimeTypes: ["text/plain", "image/png"] },
      signEvent
    });
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ rail: "nip96", data: new Blob(["ok"]), mimeType: "text/plain" }, "policy denied"],
      [{ rail: "ftp", data: new Blob(["ok"]), mimeType: "text/plain" }, "unsupported rail"],
      [{ data: new Blob(["ok"]), mimeType: "image/svg+xml" }, "unsupported media type"],
      [{ data: new Blob(["12345"]), mimeType: "text/plain" }, "file too large"],
      [{ data: new Blob([new Uint8Array([1, 2, 3, 4])]), mimeType: "application/pdf" }, "unsupported media type"]
    ];
    for (const [request, error] of cases) {
      const { result } = await sendUpload(configured.handler(), request);
      expect(result).toMatchObject({ type: "upload.upload.result", error });
      expect(result.result).toBeUndefined();
    }
    const noServers = setup({ blossomServers: [], policy: { mimeTypes: ["text/plain"] } });
    for (const request of [
      { rail: "blossom", data: new Blob(["ok"]), mimeType: "text/plain" },
      { data: new Blob(["ok"]), mimeType: "text/plain" }
    ]) {
      const { result } = await sendUpload(noServers.handler(), request);
      expect(result.error).toBe("no server configured");
    }
    const policyNoRail = setup({
      blossomServers: ["https://blossom.example"],
      policy: { allowedRails: [], mimeTypes: ["text/plain"] }
    });
    expect((await sendUpload(policyNoRail.handler(), { data: new Blob(["ok"]), mimeType: "text/plain" })).result.error)
      .toBe("policy denied");
    const nip96Only = setup({
      blossomServers: ["https://blossom.example"],
      policy: { allowedRails: ["blossom", "nip96"], mimeTypes: ["text/plain"] }
    });
    expect((await sendUpload(nip96Only.handler(), { rail: "nip96", data: new Blob(["ok"]), mimeType: "text/plain" })).result.error)
      .toBe("no server configured");
    expect(signEvent).not.toHaveBeenCalled();
  });

  it("accepts normalized MIME parameters and sniffs MIME from bytes when omitted", async () => {
    const { fetchMock, calls } = blossomFetch();
    const installed = setup({
      blossomServers: ["https://blossom.example"],
      fetch: fetchMock as typeof fetch,
      policy: { mimeTypes: ["image/png", "text/plain"] }
    });
    const png = makePng();
    const success = await sendUpload(installed.handler(), {
      data: new Blob([blobPart(png.bytes)]),
      mimeType: " IMAGE/PNG ; charset=binary",
      filename: "pixel.png"
    });
    expect(success.result.result).toMatchObject({ ok: true, status: "complete", rail: "blossom", mimeType: "image/png" });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.headers["Content-Type"]).toBe("image/png");
    const unsniffable = await sendUpload(installed.handler(), { data: new Blob(["plain text"]) });
    expect(unsniffable.result.error).toBe("unsupported media type");
    expect(calls).toHaveLength(1);
  });

  it("enforces upload rate limits and byte quotas per scope", async () => {
    let now = 1_000;
    const { fetchMock } = blossomFetch();
    const installed = setup({
      blossomServers: ["https://blossom.example"],
      fetch: fetchMock as typeof fetch,
      now: () => now,
      policy: { mimeTypes: ["text/plain"], maxBytes: 10, maxUploadsPerMinute: 2, quotaBytes: 100 },
      scopeKey: (windowId) => "scope:" + windowId
    });
    expect((await sendUpload(installed.handler(), { data: new Blob(["hello"]), mimeType: "text/plain" })).result.result)
      .toMatchObject({ ok: true });
    expect((await sendUpload(installed.handler(), { data: new Blob(["hello"]), mimeType: "text/plain" })).result.result)
      .toMatchObject({ ok: true });
    expect((await sendUpload(installed.handler(), { data: new Blob(["hello"]), mimeType: "text/plain" })).result.error)
      .toBe("quota exceeded");
    expect((await sendUpload(installed.handler(), { data: new Blob(["hello"]), mimeType: "text/plain" }, { windowId: "window-2" })).result.result)
      .toMatchObject({ ok: true });
    now += 60_001;
    expect((await sendUpload(installed.handler(), { data: new Blob(["hello"]), mimeType: "text/plain" })).result.result)
      .toMatchObject({ ok: true });

    const smallQuota = setup({
      blossomServers: ["https://blossom.example"],
      fetch: blossomFetch().fetchMock as typeof fetch,
      policy: { mimeTypes: ["text/plain"], maxBytes: 10, quotaBytes: 4 }
    });
    expect((await sendUpload(smallQuota.handler(), { data: new Blob(["hello"]), mimeType: "text/plain" })).result.error)
      .toBe("quota exceeded");
  });

  it("requires consent with context and honors deny, allow-once, and persisted allowance", async () => {
    const contexts: UploadConsentContext[] = [];
    const signEvent = vi.fn(defaultSignEvent);
    let choice: "allow" | "allow-napplet" | "deny" = "deny";
    const { fetchMock } = blossomFetch();
    const installed = setup({
      blossomServers: ["https://blossom.example"],
      fetch: fetchMock as typeof fetch,
      signEvent,
      scopeKey: () => "catalog:hash",
      getIdentity: async () => ({ title: "Uploader", catalogId: "catalog-id", artifactHash: "artifact-hash", author: "aa".repeat(32) }),
      policy: { mimeTypes: ["text/plain"], maxBytes: 100 },
      requestConsent: async (context) => {
        contexts.push(context);
        return choice;
      }
    });
    const denied = await sendUpload(installed.handler(), {
      data: new Blob(["hello"]), mimeType: "text/plain", filename: "note.txt"
    });
    expect(denied.result.error).toBe("user cancelled");
    expect(signEvent).not.toHaveBeenCalled();
    expect(contexts[0]).toEqual({
      windowId: "window-1",
      rail: "blossom",
      destination: "https://blossom.example/upload",
      server: "https://blossom.example",
      mimeType: "text/plain",
      size: 5,
      filename: "note.txt",
      requester: { title: "Uploader", catalogId: "catalog-id", artifactHash: "artifact-hash", author: "aa".repeat(32) },
      metadataFound: false,
      metadataStripped: false,
      stripMetadataPolicy: true,
      preview: { mimeType: "text/plain", text: "hello" }
    });

    choice = "allow";
    expect((await sendUpload(installed.handler(), { data: new Blob(["once"]), mimeType: "text/plain" })).result.result)
      .toMatchObject({ ok: true });
    expect(contexts).toHaveLength(2);
    choice = "allow-napplet";
    expect((await sendUpload(installed.handler(), { data: new Blob(["always"]), mimeType: "text/plain" })).result.result)
      .toMatchObject({ ok: true });
    expect(contexts).toHaveLength(3);
    expect((await sendUpload(installed.handler(), { data: new Blob(["silent"]), mimeType: "text/plain" })).result.result)
      .toMatchObject({ ok: true });
    expect(contexts).toHaveLength(3);
    expect(signEvent).toHaveBeenCalledTimes(3);
  });

  it("attaches the signing pubkey to runtime-authorized upload plans", async () => {
    const { fetchMock } = blossomFetch();
    const consent = vi.fn(async () => "allow" as const);
    const registered: ServiceHandler[] = [];
    const runtime = {
      registerService: (_name: string, value: ServiceHandler) => { registered.push(value); },
      authorizeOperation: async (
        _windowId: string,
        _operation: string,
        _scopes: unknown,
        execute: (signal: AbortSignal) => Promise<unknown>
      ) => ({ status: "executed", value: await execute(new AbortController().signal) })
    } as unknown as Runtime;
    registerUploadService(runtime, {
      blossomServers: ["https://blossom.example"],
      fetch: fetchMock as typeof fetch,
      signEvent: defaultSignEvent,
      getSigningPubkey: () => "aa".repeat(32),
      policy: { mimeTypes: ["text/plain"] },
      requestConsent: consent
    });
    const handler = registered[registered.length - 1]!;
    handler.onRegistered?.(runtime as never);
    const { result } = await sendUpload(handler, {
      data: new Blob(["hello"]), mimeType: "text/plain", rail: "blossom"
    });
    expect(consent).toHaveBeenCalledOnce();
    expect(result.result).toMatchObject({ ok: true, status: "complete", rail: "blossom" });
    handler.onUnregistered?.();

    const signedOutConsent = vi.fn(async () => "allow" as const);
    const signedOut = setup({
      blossomServers: ["https://blossom.example"],
      fetch: fetchMock as typeof fetch,
      policy: { mimeTypes: ["text/plain"] },
      requestConsent: signedOutConsent
    });
    const signedOutHandler = signedOut.handler();
    signedOutHandler.onRegistered?.(runtime as never);
    const denied = await sendUpload(signedOutHandler, {
      data: new Blob(["hello"]), mimeType: "text/plain", rail: "blossom"
    });
    expect(denied.result.error).toBe("upload signing identity unavailable");
    expect(signedOutConsent).not.toHaveBeenCalled();
    signedOutHandler.onUnregistered?.();
  });

  it("persists upload allowances and tolerates unavailable or malformed storage", () => {
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => { values.set(key, value); }
    };
    const store = createUploadAllowanceStore(storage, "test:allowances");
    expect(store.has("scope")).toBe(false);
    store.allow("scope");
    store.allow("scope");
    expect(store.has("scope")).toBe(true);
    expect(JSON.parse(values.get("test:allowances") ?? "[]")).toEqual(["scope"]);
    const malformed = createUploadAllowanceStore({ getItem: () => "{not json", setItem: () => {} });
    expect(malformed.has("scope")).toBe(false);
    const failing = createUploadAllowanceStore({
      getItem: () => null,
      setItem: () => { throw new Error("storage unavailable"); }
    });
    expect(() => failing.allow("scope")).not.toThrow();
    expect(failing.has("scope")).toBe(false);
  });

  it("strips PNG, JPEG, and WebP metadata before upload and reports the changed bytes", async () => {
    for (const [name, mimeType, fixture] of [
      ["png", "image/png", makePng()],
      ["jpeg", "image/jpeg", makeJpeg()],
      ["webp", "image/webp", makeWebp()]
    ] as const) {
      const { fetchMock, calls } = blossomFetch();
      const contexts: UploadConsentContext[] = [];
      const installed = setup({
        blossomServers: ["https://blossom.example"],
        fetch: fetchMock as typeof fetch,
        requestConsent: (context) => { contexts.push(context); return "allow"; }
      });
      const strippedSha = await sha256Hex(fixture.stripped);
      const response = await sendUpload(installed.handler(), {
        data: new Blob([blobPart(fixture.bytes)], { type: mimeType }),
        filename: `file.${name}`
      });
      expect(response.result.error, name).toBeUndefined();
      expect(response.result.result, name).toMatchObject({
        ok: true,
        status: "complete",
        rail: "blossom",
        sha256: strippedSha,
        size: fixture.stripped.byteLength,
        mimeType
      });
      expect(calls[0]?.bytes, name).toEqual(fixture.stripped);
      expect(calls[0]?.bytes.length, name).toBeLessThan(fixture.bytes.length);
      expect(contexts[0], name).toMatchObject({ metadataFound: true, metadataStripped: true, stripMetadataPolicy: true });
    }
  });

  it("retains metadata bytes when policy disables stripping", async () => {
    const jpeg = makeJpeg();
    const { fetchMock, calls } = blossomFetch();
    const contexts: UploadConsentContext[] = [];
    const installed = setup({
      blossomServers: ["https://blossom.example"],
      fetch: fetchMock as typeof fetch,
      policy: { stripMetadata: false },
      requestConsent: (context) => { contexts.push(context); return "allow"; }
    });
    const sha = await sha256Hex(jpeg.bytes);
    const response = await sendUpload(installed.handler(), {
      data: new Blob([blobPart(jpeg.bytes)], { type: "image/jpeg" })
    });
    expect(response.result.result).toMatchObject({ ok: true, sha256: sha, size: jpeg.bytes.byteLength });
    expect(calls[0]?.bytes).toEqual(jpeg.bytes);
    expect(contexts[0]).toMatchObject({ metadataFound: true, metadataStripped: false, stripMetadataPolicy: false });
  });

  it("normalizes server rejection and transport failures", async () => {
    const rejected = setup({
      blossomServers: ["https://blossom.example"],
      fetch: blossomFetch({ status: 500 }).fetchMock as typeof fetch,
      policy: { mimeTypes: ["text/plain"] }
    });
    const rejectedResult = await sendUpload(rejected.handler(), { data: new Blob(["hello"]), mimeType: "text/plain" });
    expect(rejectedResult.result.result).toMatchObject({
      ok: false,
      status: "failed",
      rail: "blossom",
      error: "server rejected"
    });
    const network = setup({
      blossomServers: ["https://blossom.example"],
      fetch: blossomFetch({ failWith: new Error("network down") }).fetchMock as typeof fetch,
      policy: { mimeTypes: ["text/plain"] }
    });
    const networkResult = await sendUpload(network.handler(), { data: new Blob(["hello"]), mimeType: "text/plain" });
    expect(networkResult.result.result).toMatchObject({
      ok: false,
      status: "failed",
      rail: "blossom",
      error: "upload failed"
    });
  });

  it("exposes upload status and validates status queries", async () => {
    const { fetchMock } = blossomFetch();
    const installed = setup({
      blossomServers: ["https://blossom.example"],
      fetch: fetchMock as typeof fetch,
      policy: { mimeTypes: ["text/plain"] }
    });
    const uploaded = await sendUpload(installed.handler(), { data: new Blob(["hello"]), mimeType: "text/plain" });
    const uploadId = (uploaded.result.result as { uploadId: string }).uploadId;
    expect(typeof uploadId).toBe("string");
    const send = vi.fn();
    installed.handler().handleMessage("window-1", { type: "upload.status", id: "status-1", uploadId } as never, send);
    const status = await waitForMessage(send, "upload.status.result");
    expect(status).toMatchObject({ status: expect.objectContaining({ uploadId, ok: true, status: "complete" }) });
    handlerNoUploadId(installed.handler(), send);
    expect(messages(send).at(-1)).toEqual({ type: "upload.status.result", id: "status-invalid", error: "invalid uploadId" });
    installed.handler().handleMessage("window-1", { type: "upload.status", id: "status-unknown", uploadId: "unknown-id" } as never, send);
    expect(messages(send).at(-1)).toEqual({ type: "upload.status.result", id: "status-unknown", error: "unknown upload" });
  });
});

function handlerNoUploadId(handler: ServiceHandler, send: ReturnType<typeof vi.fn>): void {
  handler.handleMessage("window-1", { type: "upload.status", id: "status-invalid", uploadId: "" } as never, send);
}
