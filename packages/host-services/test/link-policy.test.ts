import type { Runtime, ServiceHandler } from "@kehto/runtime";
import { describe, expect, it, vi } from "vitest";
import {
  createLinkDecisionStore,
  decodeIdnHostname,
  registerLinkService,
  type LinkPromptContext
} from "../src/index.js";

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); }
  };
}

function captureHandler(policy: Parameters<typeof registerLinkService>[1]): ServiceHandler {
  let handler: ServiceHandler | undefined;
  const runtime = { registerService: (_name: string, value: ServiceHandler) => { handler = value; } } as unknown as Runtime;
  registerLinkService(runtime, policy);
  return handler!;
}

async function open(handler: ServiceHandler, id: string, url: string, windowId = "window-1", options?: Record<string, unknown>) {
  const send = vi.fn();
  handler.handleMessage(windowId, {
    type: "link.open",
    id,
    url,
    ...(options === undefined ? {} : { options })
  } as never, send);
  await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
  return send.mock.calls[0]![0] as Record<string, unknown>;
}

describe("link policy helpers", () => {
  it("decodes punycode labels for display while flagging IDN hostnames", () => {
    expect(decodeIdnHostname("xn--bcher-kva.example")).toEqual({ display: "bücher.example", isIdn: true });
    expect(decodeIdnHostname("example.com")).toEqual({ display: "example.com", isIdn: false });
    expect(decodeIdnHostname("sub.example.com")).toEqual({ display: "sub.example.com", isIdn: false });
  });

  it("persists host and all-host decisions per scope and tolerates bad storage", () => {
    const storage = memoryStorage();
    const store = createLinkDecisionStore(storage, "test:links");
    expect(store.get("scope", "a.example")).toBeUndefined();
    store.set("scope", "a.example", "allow", "host");
    expect(store.get("scope", "a.example")).toBe("allow");
    expect(store.get("scope", "b.example")).toBeUndefined();
    store.set("scope", "b.example", "deny", "all");
    expect(store.get("scope", "b.example")).toBe("deny");
    expect(store.get("scope", "c.example")).toBe("deny");
    expect(store.get("scope", "a.example")).toBe("allow");
    store.set("scope", "a.example", "deny", "host");
    expect(store.get("scope", "a.example")).toBe("deny");
    const reloaded = createLinkDecisionStore(storage, "test:links");
    expect(reloaded.get("scope", "a.example")).toBe("deny");
    expect(JSON.parse(storage.values.get("test:links") ?? "{}")).toEqual({
      scope: { all: "deny", hosts: { "a.example": "deny" } }
    });
    const malformed = createLinkDecisionStore({ getItem: () => "{not json", setItem: () => {} });
    expect(malformed.get("scope", "a.example")).toBeUndefined();
    const failing = createLinkDecisionStore({ getItem: () => null, setItem: () => { throw new Error("unavailable"); } });
    expect(() => failing.set("scope", "a.example", "allow", "host")).not.toThrow();
    expect(failing.get("scope", "a.example")).toBeUndefined();
  });
});

describe("link confirmation policy", () => {
  it("passes full prompt context including label, identity, and IDN display", async () => {
    const contexts: LinkPromptContext[] = [];
    const openExternal = vi.fn(() => true);
    const identity = { title: "Linker", catalogId: "catalog-id", artifactHash: "hash-id", author: "aa".repeat(32) };
    const handler = captureHandler({
      openExternal,
      getIdentity: async () => identity,
      prompt: (context) => {
        contexts.push(context);
        return context.hostname === "xn--bcher-kva.example" ? "allow-host" : "cancel";
      }
    });
    const label = "x".repeat(600);
    const allowed = await open(handler, "label-1", "https://xn--bcher-kva.example/path", "window-1", { label });
    expect(allowed).toEqual({ type: "link.open.result", id: "label-1", status: "opened" });
    expect(contexts[0]).toMatchObject({
      windowId: "window-1",
      hostname: "xn--bcher-kva.example",
      displayHostname: "bücher.example",
      isIdn: true,
      label: "x".repeat(500),
      identity
    });
    expect(contexts[0]?.url).toEqual(new URL("https://xn--bcher-kva.example/path"));
    const cancelled = await open(handler, "label-2", "https://cancel.example/");
    expect(cancelled).toEqual({ type: "link.open.result", id: "label-2", status: "denied", error: "user-denied" });
    expect(openExternal).toHaveBeenCalledTimes(1);
  });

  it("persists allow-host and deny-host choices and bypasses prompts for stored decisions", async () => {
    const store = createLinkDecisionStore(memoryStorage());
    const openExternal = vi.fn(() => true);
    const prompt = vi.fn(async (context: LinkPromptContext) => {
      if (context.hostname === "allow.example") return "allow-host" as const;
      if (context.hostname === "deny.example") return "deny-host" as const;
      if (context.hostname === "throw.example") throw new Error("prompt failed");
      return "cancel" as const;
    });
    const handler = captureHandler({
      openExternal,
      decisionStore: store,
      scopeKey: () => "scope:shared",
      prompt
    });
    expect(await open(handler, "allow-1", "https://allow.example/")).toEqual({
      type: "link.open.result", id: "allow-1", status: "opened"
    });
    expect(store.get("scope:shared", "allow.example")).toBe("allow");
    expect(await open(handler, "allow-2", "https://allow.example/", "window-2")).toEqual({
      type: "link.open.result", id: "allow-2", status: "opened"
    });
    expect(prompt).toHaveBeenCalledTimes(1);
    expect(await open(handler, "deny-1", "https://deny.example/")).toEqual({
      type: "link.open.result", id: "deny-1", status: "denied", error: "user-denied"
    });
    expect(store.get("scope:shared", "deny.example")).toBe("deny");
    expect(await open(handler, "deny-2", "https://deny.example/", "window-2")).toEqual({
      type: "link.open.result", id: "deny-2", status: "denied", error: "user-denied"
    });
    expect(prompt).toHaveBeenCalledTimes(2);
    expect(await open(handler, "throw-1", "https://throw.example/")).toEqual({
      type: "link.open.result", id: "throw-1", status: "denied", error: "user-denied"
    });
    expect(openExternal).toHaveBeenCalledTimes(2);
  });

  it("uses stored allow and deny decisions without prompting or confirming", async () => {
    const storage = memoryStorage();
    const store = createLinkDecisionStore(storage);
    store.set("window-1", "allowed.example", "allow", "host");
    store.set("window-1", "denied.example", "deny", "all");
    const openExternal = vi.fn(() => true);
    const prompt = vi.fn(() => "cancel" as const);
    const confirm = vi.fn(() => false);
    const handler = captureHandler({ openExternal, decisionStore: store, prompt, confirm });
    expect(await open(handler, "stored-allow", "https://allowed.example/")).toEqual({
      type: "link.open.result", id: "stored-allow", status: "opened"
    });
    expect(await open(handler, "stored-deny", "https://anything.example/")).toEqual({
      type: "link.open.result", id: "stored-deny", status: "denied", error: "user-denied"
    });
    expect(prompt).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
  });

  it("passes label context to confirm when no prompt is configured", async () => {
    const seen: Array<string | undefined> = [];
    const handler = captureHandler({
      openExternal: () => true,
      confirm: (_windowId, _url, context) => {
        seen.push(context?.label);
        return context?.label === "trusted";
      }
    });
    expect(await open(handler, "confirm-allow", "https://example.com/", "window-1", { label: "trusted" }))
      .toMatchObject({ status: "opened" });
    expect(await open(handler, "confirm-deny", "https://example.com/", "window-1", { label: "untrusted" }))
      .toMatchObject({ status: "denied", error: "user-denied" });
    expect(seen).toEqual(["trusted", "untrusted"]);
  });

  it("rate-limits requests per window and resets on window destruction", async () => {
    const openExternal = vi.fn(() => true);
    const handler = captureHandler({ openExternal, rateLimitPerMinute: 2 });
    expect(await open(handler, "r1", "https://one.example/")).toMatchObject({ status: "opened" });
    expect(await open(handler, "r2", "https://two.example/")).toMatchObject({ status: "opened" });
    expect(await open(handler, "r3", "https://three.example/")).toEqual({
      type: "link.open.result", id: "r3", status: "denied", error: "blocked-by-policy"
    });
    expect(await open(handler, "r4", "https://one.example/", "window-2")).toMatchObject({ status: "opened" });
    expect(openExternal).toHaveBeenCalledTimes(3);
    handler.onWindowDestroyed?.("window-1");
    expect(await open(handler, "r5", "https://four.example/")).toMatchObject({ status: "opened" });
  });

  it("allows plaintext HTTP only for loopback when explicitly enabled", async () => {
    const enabled = captureHandler({ openExternal: () => true, allowHttpLocalhost: true });
    for (const url of ["http://localhost:8080/x", "http://127.0.0.1:9000/", "http://127.5.5.5/", "http://[::1]:7000/"]) {
      expect(await open(enabled, "local", url), url).toMatchObject({ status: "opened" });
    }
    expect(await open(enabled, "remote", "http://example.com/")).toEqual({
      type: "link.open.result", id: "remote", status: "denied", error: "blocked-by-policy"
    });
    expect(await open(enabled, "https", "https://example.com/")).toMatchObject({ status: "opened" });
    const disabled = captureHandler({ openExternal: () => true });
    expect(await open(disabled, "disabled", "http://localhost:8080/")).toEqual({
      type: "link.open.result", id: "disabled", status: "denied", error: "blocked-by-policy"
    });
  });

  it("rejects malformed requests and maps thrown browser opens to browser-failure", async () => {
    const handler = captureHandler({
      openExternal: (url) => {
        if (url.hostname === "throw.example") throw new Error("blocked");
        return true;
      }
    });
    const send = vi.fn();
    handler.handleMessage("window-1", { type: "link.open", id: "missing-url" } as never, send);
    expect(send).toHaveBeenCalledWith({ type: "link.open.result", id: "missing-url", status: "denied", error: "invalid-url" });
    send.mockClear();
    handler.handleMessage("window-1", { type: "link.open", id: "not-a-url", url: "::::" } as never, send);
    expect(send).toHaveBeenCalledWith({ type: "link.open.result", id: "not-a-url", status: "denied", error: "invalid-url" });
    expect(await open(handler, "throw", "https://throw.example/")).toEqual({
      type: "link.open.result", id: "throw", status: "denied", error: "browser-failure"
    });
    expect(await open(handler, "creds", "https://user:pass@example.com/")).toEqual({
      type: "link.open.result", id: "creds", status: "denied", error: "blocked-by-policy"
    });
  });
});
