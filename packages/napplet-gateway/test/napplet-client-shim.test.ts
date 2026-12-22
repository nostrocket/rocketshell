import vm from "node:vm";
import { describe, expect, it, vi } from "vitest";
import { injectNappletClientShim } from "../src/index.js";

const SRCDOC = '<html><head><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'unsafe-inline\'; connect-src \'none\'"><script data-kehto-nip5d-injection>window.injected = true;</script></head><body></body></html>';
const PRE_PATTERN = /<script data-shell-napplet-shim-pre>([\s\S]*?)<\/script>/;
const POST_PATTERN = /<script data-shell-napplet-shim>([\s\S]*?)<\/script>/;

let idCounter = 0;
const nextUuid = (): string => `uuid-${++idCounter}`;

function extractScripts(): { injected: string; pre: string; post: string } {
  const injected = injectNappletClientShim(SRCDOC);
  const pre = PRE_PATTERN.exec(injected)?.[1];
  const post = POST_PATTERN.exec(injected)?.[1];
  if (!pre || !post) throw new Error("shim scripts were not injected");
  return { injected, pre, post };
}

function runShim(
  extraWindow: Record<string, unknown> = {},
  configure?: (window: Record<string, any>) => void
): { window: Record<string, any>; context: vm.Context } {
  const { pre, post } = extractScripts();
  class DefaultMessageChannel {
    port1: Record<string, unknown> = {};
    port2: Record<string, unknown> = {};
  }
  const window: Record<string, any> = {
    crypto: { randomUUID: vi.fn(nextUuid) },
    MessageChannel: DefaultMessageChannel,
    ...extraWindow
  };
  const context = vm.createContext({ window, setTimeout, clearTimeout });
  vm.runInContext(pre, context);
  configure?.(window);
  vm.runInContext(post, context);
  return { window, context };
}

function createPort() {
  const listeners = new Set<(event: unknown) => void>();
  const port: Record<string, any> = {
    listeners,
    postMessage: vi.fn((_message: unknown) => {}),
    addEventListener: vi.fn((type: string, listener: (event: unknown) => void) => {
      if (type === "message") listeners.add(listener);
    }),
    removeEventListener: vi.fn((type: string, listener: (event: unknown) => void) => {
      if (type === "message") listeners.delete(listener);
    })
  };
  port.dispatch = (data: unknown, currentTarget: unknown = port) => {
    for (const listener of [...listeners]) listener({ currentTarget, data });
  };
  return port as {
    listeners: Set<(event: unknown) => void>;
    postMessage: ReturnType<typeof vi.fn>;
    addEventListener: ReturnType<typeof vi.fn>;
    removeEventListener: ReturnType<typeof vi.fn>;
    dispatch: (data: unknown, currentTarget?: unknown) => void;
  };
}

describe("napplet client shim injection", () => {
  it("injects pre and post scripts around the NIP-5D injection script only", () => {
    const { injected, pre, post } = extractScripts();
    expect(pre).toContain("__shellNappletPort");
    expect(post).toContain("__shellRestoreMessageChannel");
    expect(injected).toContain("window.injected = true;");
    expect(injected.indexOf('<meta http-equiv="Content-Security-Policy"')).toBe(injected.indexOf("<head>") + 6);
    expect(injected.indexOf('<meta http-equiv="Content-Security-Policy"')).toBeLessThan(injected.indexOf("data-shell-napplet-shim-pre"));
    expect(injected.indexOf("data-shell-napplet-shim-pre")).toBeLessThan(injected.indexOf("data-kehto-nip5d-injection"));
    expect(injected.indexOf("data-shell-napplet-shim>")).toBeGreaterThan(injected.indexOf("data-kehto-nip5d-injection"));
    expect(injectNappletClientShim("<html></html>")).toBe("<html></html>");
    expect(injectNappletClientShim("<script data-kehto-nip5d-injection>unterminated")).toBe("<script data-kehto-nip5d-injection>unterminated");
  });

  it("captures the first MessageChannel port and restores the constructor", () => {
    const ports: Array<{ port1: { id: string }; port2: { id: string } }> = [];
    class OriginalMessageChannel {
      port1: { id: string };
      port2: { id: string };
      constructor() {
        const channel = { port1: { id: "port1-" + ports.length }, port2: { id: "port2-" + ports.length } };
        ports.push(channel);
        this.port1 = channel.port1;
        this.port2 = channel.port2;
      }
    }
    const { window } = runShim({ MessageChannel: OriginalMessageChannel });
    expect(window.MessageChannel).toBe(OriginalMessageChannel);

    const window2: Record<string, any> = { MessageChannel: OriginalMessageChannel };
    const context = vm.createContext({ window: window2, setTimeout, clearTimeout });
    const { pre } = extractScripts();
    vm.runInContext(pre, context);
    expect(window2.MessageChannel).not.toBe(OriginalMessageChannel);
    expect(window2.__shellNappletPort).toBeUndefined();
    const first = new window2.MessageChannel();
    const firstPort = window2.__shellNappletPort;
    expect(firstPort).toBe(first.port1);
    const second = new window2.MessageChannel();
    expect(window2.__shellNappletPort).toBe(firstPort);
    expect(second.port1).not.toBe(firstPort);
    expect(ports).toHaveLength(2);
    window2.__shellNappletPort = firstPort;
    window2.napplet = undefined;
    const { post } = extractScripts();
    vm.runInContext(post, context);
    expect(window2.MessageChannel).toBe(OriginalMessageChannel);
    expect(window2.__shellNappletPort).toBeUndefined();
    expect(window2.__shellRestoreMessageChannel).toBeUndefined();
  });

  it("leaves the window untouched when no napplet namespace exists", () => {
    const port = createPort();
    const { window } = runShim({ __shellNappletPort: port });
    expect(window.__shellNappletPort).toBeUndefined();
    expect(window.napplet).toBeUndefined();
  });
});

describe("shimmed resource API", () => {
  it("tracks object URLs, drops revoked late results, and swallows rejection", async () => {
    const create = vi.fn((blob: { id: string }) => "blob:" + blob.id);
    const revoke = vi.fn();
    const pending: Array<{ resolve: (blob: { id: string }) => void; reject: (error: Error) => void }> = [];
    const bytes = vi.fn(() => new Promise<{ id: string }>((resolve, reject) => { pending.push({ resolve, reject }); }));
    const { window } = runShim({}, (win) => {
      win.URL = { createObjectURL: create, revokeObjectURL: revoke };
      win.napplet = { resource: { bytes, bytesAsObjectURL: () => ({}) } };
    });
    const resource = window.napplet.resource;
    const first = resource.bytesAsObjectURL("data:text/plain,a");
    const second = resource.bytesAsObjectURL("data:text/plain,b");
    const revokedEarly = resource.bytesAsObjectURL("data:text/plain,c");
    revokedEarly.revoke();
    const failing = resource.bytesAsObjectURL("data:text/plain,d");
    pending[0]!.resolve({ id: "1" });
    pending[1]!.resolve({ id: "2" });
    pending[2]!.resolve({ id: "3" });
    pending[3]!.reject(new Error("denied"));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(first.url).toBe("blob:1");
    expect(second.url).toBe("blob:2");
    expect(revokedEarly.url).toBe("");
    expect(failing.url).toBe("");
    expect(create).toHaveBeenCalledTimes(2);
    first.revoke();
    first.revoke();
    expect(revoke).toHaveBeenCalledTimes(1);
    expect(revoke).toHaveBeenCalledWith("blob:1");
    expect(first.url).toBe("");
    resource.revokeAllObjectURLs();
    expect(revoke).toHaveBeenCalledTimes(2);
    expect(revoke).toHaveBeenCalledWith("blob:2");
    expect(bytes).toHaveBeenCalledTimes(4);
  });
});

describe("shimmed inc API", () => {
  it("rejects oversized routed topics before emission and preserves valid emits", () => {
    const emit = vi.fn();
    const { window } = runShim({}, (win) => { win.napplet = { inc: { emit } }; });
    const inc = window.napplet.inc;
    const boundary = "t".repeat(1024);
    inc.emit(boundary, { ok: true });
    expect(emit).toHaveBeenCalledWith(boundary, { ok: true });
    expect(emit.mock.contexts[0]).toBe(inc);
    inc.emit("napplet:profile/open?pubkey=" + "a".repeat(2048));
    expect(emit).toHaveBeenCalledTimes(2);
    expect(emit.mock.calls[1]![0]).toBe("napplet:profile/open?pubkey=" + "a".repeat(2048));
    expect(() => inc.emit("t".repeat(1025))).toThrow("INC topic exceeds 1024 bytes");
    expect(() => inc.emit("é".repeat(513))).toThrow("INC topic exceeds 1024 bytes");
    inc.emit("é".repeat(512));
    expect(emit).toHaveBeenCalledTimes(3);
    inc.emit(42);
    expect(emit).toHaveBeenLastCalledWith(42);
    expect(emit).toHaveBeenCalledTimes(4);
  });
});

describe("shimmed config API", () => {
  it("returns closeable schema-error subscriptions and preserves code/message", () => {
    const callbacks: Array<(message: unknown) => void> = [];
    const offs: Array<ReturnType<typeof vi.fn>> = [];
    const config = {
      onSchemaError: vi.fn((callback: (message: unknown) => void) => {
        callbacks.push(callback);
        const off = vi.fn();
        offs.push(off);
        return off;
      })
    };
    const { window } = runShim({}, (win) => { win.napplet = { config }; });
    const shimmed = window.napplet.config;
    const received: unknown[] = [];
    const subscription = shimmed.onSchemaError((error: unknown) => received.push(error));
    expect(typeof subscription.close).toBe("function");
    expect(typeof subscription).toBe("object");

    callbacks[1]!({ type: "config.schemaError", code: "schema-too-deep", error: "nested too far" });
    expect(received).toEqual([{ code: "schema-too-deep", message: "nested too far" }]);
    callbacks[1]!({ type: "config.schemaError" });
    expect(received[1]).toEqual({ code: "invalid-schema", message: "configuration schema error" });
    callbacks[1]!({ type: "config.values", values: {} });
    expect(received).toHaveLength(2);
    subscription.close();
    expect(offs[1]).toHaveBeenCalledOnce();
    expect(() => shimmed.onSchemaError("not a function")).toThrow("config.onSchemaError callback must be a function");
  });

  it("preserves error codes on registerSchema and config.get rejections", async () => {
    const callbacks: Array<(message: unknown) => void> = [];
    const config = {
      onSchemaError: vi.fn((callback: (message: unknown) => void) => {
        callbacks.push(callback);
        return () => {};
      }),
      registerSchema: vi.fn(async () => { throw new Error("registration rejected"); }),
      get: vi.fn(async () => { throw new Error("no configuration"); })
    };
    const { window } = runShim({}, (win) => { win.napplet = { config }; });
    const shimmed = window.napplet.config;
    callbacks[0]!({ type: "config.schemaError", code: "schema-too-deep", error: "too deep" });
    let registerFailure: Record<string, unknown> | undefined;
    try { await shimmed.registerSchema({ type: "object" }, 1); } catch (error) { registerFailure = error as Record<string, unknown>; }
    expect(registerFailure).toMatchObject({ message: "registration rejected", code: "schema-too-deep" });
    let getFailure: Record<string, unknown> | undefined;
    try { await shimmed.get(); } catch (error) { getFailure = error as Record<string, unknown>; }
    expect(getFailure).toMatchObject({ message: "no configuration", code: "schema-too-deep" });

    const plainCallbacks: Array<(message: unknown) => void> = [];
    const plainConfig = {
      onSchemaError: vi.fn((callback: (message: unknown) => void) => { plainCallbacks.push(callback); return () => {}; }),
      get: vi.fn(async () => { throw new Error("unavailable"); })
    };
    const plain = runShim({}, (win) => { win.napplet = { config: plainConfig }; });
    let plainFailure: Record<string, unknown> | undefined;
    try { await plain.window.napplet.config.get(); } catch (error) { plainFailure = error as Record<string, unknown>; }
    expect(plainFailure?.message).toBe("unavailable");
    expect(plainFailure?.code).toBeUndefined();
    expect(plainCallbacks).toHaveLength(1);
  });

  it("rejects pending config.get calls when config.schemaError arrives", async () => {
    const port = createPort();
    const callbacks: Array<(message: unknown) => void> = [];
    const never = new Promise(() => {});
    const originalGet = vi.fn(() => never);
    const config = {
      get: originalGet,
      onSchemaError: vi.fn((callback: (message: unknown) => void) => { callbacks.push(callback); return () => {}; })
    };
    const { window } = runShim({ __shellNappletPort: port }, (win) => { win.napplet = { config }; });
    const shimmed = window.napplet.config;
    const first = shimmed.get();
    const second = shimmed.get();
    port.dispatch({ type: "config.schemaError", code: "no-schema", error: "no schema registered" });
    await expect(first).rejects.toMatchObject({ code: "no-schema", message: "no schema registered" });
    await expect(second).rejects.toMatchObject({ code: "no-schema", message: "no schema registered" });
    const third = shimmed.get();
    callbacks[0]!({ type: "config.schemaError", code: "invalid-schema", error: "invalid values" });
    await expect(third).rejects.toMatchObject({ code: "invalid-schema", message: "invalid values" });
    expect(originalGet).toHaveBeenCalledTimes(3);
  });

  it("ref-counts local config subscribers over one wire subscription and replays latest values", () => {
    const wireCallbacks: Array<(values: unknown) => void> = [];
    const wireClose = vi.fn();
    const subscribe = vi.fn((callback: (values: unknown) => void) => {
      wireCallbacks.push(callback);
      return { close: wireClose };
    });
    const config = { subscribe };
    const { window } = runShim({}, (win) => { win.napplet = { config }; });
    const shimmed = window.napplet.config;
    expect(() => shimmed.subscribe("not a function")).toThrow("config.subscribe callback must be a function");
    const a = vi.fn();
    const b = vi.fn();
    const subA = shimmed.subscribe(a);
    expect(subscribe).toHaveBeenCalledTimes(1);
    wireCallbacks[0]!({ color: "red" });
    expect(a).toHaveBeenCalledWith({ color: "red" });
    const subB = shimmed.subscribe(b);
    expect(subscribe).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledWith({ color: "red" });
    wireCallbacks[0]!({ color: "blue" });
    expect(a).toHaveBeenLastCalledWith({ color: "blue" });
    expect(b).toHaveBeenLastCalledWith({ color: "blue" });
    subA.close();
    subA.close();
    wireCallbacks[0]!({ color: "green" });
    expect(a).toHaveBeenCalledTimes(2);
    expect(b).toHaveBeenLastCalledWith({ color: "green" });
    expect(wireClose).not.toHaveBeenCalled();
    subB.close();
    expect(wireClose).toHaveBeenCalledOnce();
    const c = vi.fn();
    const subC = shimmed.subscribe(c);
    expect(subscribe).toHaveBeenCalledTimes(2);
    expect(c).not.toHaveBeenCalled();
    wireCallbacks[1]!({ color: "yellow" });
    expect(c).toHaveBeenCalledWith({ color: "yellow" });
    subC.close();
    expect(wireClose).toHaveBeenCalledTimes(2);
  });

  it("projects config.openSettings to a non-empty section only", () => {
    const openSettings = vi.fn();
    const { window } = runShim({}, (win) => { win.napplet = { config: { openSettings } }; });
    const shimmed = window.napplet.config;
    shimmed.openSettings({ section: "repo", token: "secret", extra: true });
    shimmed.openSettings({ section: "" });
    shimmed.openSettings({ section: 42 });
    shimmed.openSettings({ nested: { section: "x" } });
    shimmed.openSettings();
    shimmed.openSettings({ section: "profile" });
    expect(openSettings.mock.calls.map(([options]) => options)).toEqual([
      { section: "repo" },
      {},
      {},
      {},
      {},
      { section: "profile" }
    ]);
  });
});

describe("shimmed link and outbox APIs", () => {
  it("projects link.open results and rejects error envelopes", async () => {
    const rawResults: unknown[] = [];
    const open = vi.fn(async (_url: string, _options?: unknown) => rawResults.shift());
    const { window } = runShim({}, (win) => { win.napplet = { link: { open } }; });
    const shimmed = window.napplet.link;

    rawResults.push({ type: "link.open.result", id: "1", status: "opened" });
    expect(await shimmed.open("https://example.com/a", { label: "A" })).toEqual({ status: "opened" });
    expect(open).toHaveBeenCalledWith("https://example.com/a", { label: "A" });

    rawResults.push({ type: "link.open.result", id: "2", status: "denied", error: "user-denied" });
    expect(await shimmed.open("https://example.com/b")).toEqual({ status: "denied", error: "user-denied" });

    rawResults.push({ type: "link.open.result", id: "3", status: "denied", error: "" });
    expect(await shimmed.open("https://example.com/c")).toEqual({ status: "denied" });

    rawResults.push({ type: "link.open.error", id: "4", error: "policy blocked" });
    await expect(shimmed.open("https://example.com/d")).rejects.toMatchObject({ message: "policy blocked" });

    rawResults.push({ type: "link.open.error", id: "5" });
    await expect(shimmed.open("https://example.com/e")).rejects.toMatchObject({ message: "link.open failed" });

    rawResults.push({ type: "link.open.result", status: "unknown" });
    await expect(shimmed.open("https://example.com/f")).rejects.toMatchObject({ message: "link.open result missing status" });

    rawResults.push(null);
    await expect(shimmed.open("https://example.com/g")).rejects.toMatchObject({ message: "link.open returned malformed result" });
  });

  it("projects outbox getEvent, query, publish, and resolveRelays results", async () => {
    const getEventRaw = { type: "outbox.getEvent.result", id: "r1", result: { event: { id: "e1" } }, incomplete: true };
    const queryRaw = {
      type: "outbox.query.result",
      id: "r2",
      events: [{ event: { id: "e1" } }],
      incomplete: true,
      error: "partial"
    };
    const publishRaw = {
      type: "outbox.publish.result",
      id: "r3",
      ok: true,
      eventId: "e1",
      relays: { "wss://relay.example/": true }
    };
    const resolveRaw = {
      type: "outbox.resolveRelays.result",
      id: "r4",
      relays: ["wss://relay.example/"],
      source: "nip65",
      missingAuthors: ["aa".repeat(32)],
      partial: true,
      extra: "ignored"
    };
    const getEvent = vi.fn(async () => getEventRaw);
    const query = vi.fn(async () => queryRaw);
    const publish = vi.fn(async () => publishRaw);
    const resolveRelays = vi.fn(async () => resolveRaw);
    const outbox = { getEvent, query, publish, resolveRelays };
    const { window } = runShim({}, (win) => { win.napplet = { outbox }; });
    const shimmed = window.napplet.outbox;
    expect(await shimmed.getEvent({ eventId: "e1" })).toEqual({ result: { event: { id: "e1" } }, incomplete: true });
    expect(getEvent).toHaveBeenCalledWith({ eventId: "e1" });
    expect(await shimmed.query([{ kinds: [1] }])).toEqual({
      events: [{ event: { id: "e1" } }],
      incomplete: true,
      error: "partial"
    });
    expect(query).toHaveBeenCalledWith([{ kinds: [1] }]);
    expect(await shimmed.publish({ kind: 1 })).toEqual({
      ok: true,
      eventId: "e1",
      relays: { "wss://relay.example/": true }
    });
    expect(publish).toHaveBeenCalledWith({ kind: 1 });
    const plan = await shimmed.resolveRelays({ pubkey: "aa".repeat(32), direction: "read" });
    expect(plan).toEqual({
      relays: ["wss://relay.example/"],
      source: "nip65",
      missingAuthors: ["aa".repeat(32)]
    });
    expect(plan.relays).not.toBe(resolveRaw.relays);
    expect(plan.missingAuthors).not.toBe(resolveRaw.missingAuthors);
    expect(resolveRelays).toHaveBeenCalledWith({ pubkey: "aa".repeat(32), direction: "read" });
  });

  it("rejects outbox error envelopes and malformed results", async () => {
    const responses: Record<string, unknown[]> = {
      getEvent: [
        { type: "outbox.getEvent.error", id: "1", error: "not found" },
        { type: "outbox.getEvent.error", id: "2" },
        null
      ],
      query: [
        { type: "outbox.query.error", id: "1", error: "query denied" },
        { type: "outbox.query.error", id: "2" }
      ],
      publish: [
        { type: "outbox.publish.error", id: "1", error: "publish denied" },
        { type: "outbox.publish.error", id: "2" }
      ],
      resolveRelays: [
        { type: "outbox.resolveRelays.error", id: "1", error: "no plan" },
        { type: "outbox.resolveRelays.error", id: "2" },
        { relays: ["wss://relay.example/"] },
        { relays: [], error: "bad plan" },
        null
      ]
    };
    const outbox = {
      getEvent: vi.fn(async () => responses.getEvent!.shift()),
      query: vi.fn(async () => responses.query!.shift()),
      publish: vi.fn(async () => responses.publish!.shift()),
      resolveRelays: vi.fn(async () => responses.resolveRelays!.shift())
    };
    const { window } = runShim({}, (win) => { win.napplet = { outbox }; });
    const shimmed = window.napplet.outbox;
    await expect(shimmed.getEvent({})).rejects.toMatchObject({ message: "not found" });
    await expect(shimmed.getEvent({})).rejects.toMatchObject({ message: "outbox.getEvent failed" });
    await expect(shimmed.getEvent({})).rejects.toMatchObject({ message: "outbox.getEvent returned malformed result" });
    await expect(shimmed.query({})).rejects.toMatchObject({ message: "query denied" });
    await expect(shimmed.query({})).rejects.toMatchObject({ message: "outbox.query failed" });
    await expect(shimmed.publish({})).rejects.toMatchObject({ message: "publish denied" });
    await expect(shimmed.publish({})).rejects.toMatchObject({ message: "outbox.publish failed" });
    await expect(shimmed.resolveRelays({})).rejects.toMatchObject({ message: "no plan" });
    await expect(shimmed.resolveRelays({})).rejects.toMatchObject({ message: "relay plan unavailable" });
    await expect(shimmed.resolveRelays({})).rejects.toMatchObject({ message: "relay plan unavailable" });
    await expect(shimmed.resolveRelays({})).rejects.toMatchObject({ message: "bad plan" });
    await expect(shimmed.resolveRelays({})).rejects.toMatchObject({ message: "outbox.resolveRelays returned malformed plan" });
  });
});

describe("shimmed relay subscriptions", () => {
  function setupRelay() {
    const port = createPort();
    const originalSubscribe = vi.fn(() => { throw new Error("legacy subscribe must be replaced"); });
    const { window } = runShim({ __shellNappletPort: port }, (win) => {
      win.napplet = { relay: { subscribe: originalSubscribe } };
    });
    return { port, window, relay: window.napplet.relay as Record<string, any>, originalSubscribe };
  }

  it("sends port wire requests and returns a subscription handle with event/eose/closed handlers", () => {
    const { port, relay, originalSubscribe } = setupRelay();
    const sub = relay.subscribe([{ kinds: [1] }], { relay: "wss://explicit.example/" });
    expect(originalSubscribe).not.toHaveBeenCalled();
    expect(port.postMessage).toHaveBeenCalledOnce();
    const wire = port.postMessage.mock.calls[0]![0] as Record<string, unknown>;
    expect(wire).toMatchObject({
      type: "relay.subscribe",
      filters: [{ kinds: [1] }],
      relay: "wss://explicit.example/"
    });
    expect(typeof wire.id).toBe("string");
    expect(typeof wire.subId).toBe("string");
    const subId = wire.subId as string;

    const events: unknown[] = [];
    const eoses: unknown[] = [];
    const closed: unknown[] = [];
    const firstEvent = vi.fn((result: unknown) => events.push(result));
    const firstHandle = sub.on("event", firstEvent);
    sub.on("event", (result: unknown) => events.push({ second: result }));
    sub.on("eose", () => eoses.push(true));
    sub.on("closed", (reason: unknown) => closed.push(reason));

    port.dispatch({ type: "relay.event", subId: "other", result: { id: "ignored" } });
    port.dispatch({ type: "relay.event", subId, result: { id: "event-1" } });
    expect(events).toEqual([{ id: "event-1" }, { second: { id: "event-1" } }]);
    firstHandle.close();
    port.dispatch({ type: "relay.event", subId, result: { id: "event-2" } });
    expect(events).toEqual([
      { id: "event-1" },
      { second: { id: "event-1" } },
      { second: { id: "event-2" } }
    ]);
    port.dispatch({ type: "relay.eose", subId });
    expect(eoses).toEqual([true]);
    port.dispatch({ type: "relay.closed", subId, reason: "server closed" });
    expect(closed).toEqual(["server closed"]);
    expect(port.listeners.size).toBe(0);
    const late = sub.on("event", () => {});
    expect(typeof late.close).toBe("function");
    late.close();
    expect(port.postMessage).toHaveBeenCalledTimes(1);
  });

  it("closes wire subscriptions once and cleans up listeners", () => {
    const { port, relay } = setupRelay();
    const sub = relay.subscribe([{ kinds: [1] }]);
    const wire = port.postMessage.mock.calls[0]![0] as Record<string, unknown>;
    const subId = wire.subId as string;
    expect(wire.relay).toBeUndefined();
    expect(port.listeners.size).toBe(1);
    const handler = vi.fn();
    sub.on("event", handler);
    sub.close();
    expect(port.postMessage).toHaveBeenCalledTimes(2);
    const closeWire = port.postMessage.mock.calls[1]![0] as Record<string, unknown>;
    expect(closeWire).toMatchObject({ type: "relay.close", subId });
    expect(typeof closeWire.id).toBe("string");
    expect(port.listeners.size).toBe(0);
    sub.close();
    expect(port.postMessage).toHaveBeenCalledTimes(2);
    port.dispatch({ type: "relay.event", subId, result: { id: "late" } });
    expect(handler).not.toHaveBeenCalled();
  });

  it("preserves the legacy positional callback form", () => {
    const { port, relay } = setupRelay();
    const onEvent = vi.fn();
    const onEose = vi.fn();
    const sub = relay.subscribe([{ kinds: [1] }], onEvent, onEose, { relay: "wss://legacy.example/" });
    const wire = port.postMessage.mock.calls[0]![0] as Record<string, unknown>;
    expect(wire.relay).toBe("wss://legacy.example/");
    const subId = wire.subId as string;
    port.dispatch({ type: "relay.event", subId, result: { id: "legacy-event" } });
    expect(onEvent).toHaveBeenCalledWith({ id: "legacy-event" });
    port.dispatch({ type: "relay.eose", subId });
    expect(onEose).toHaveBeenCalledOnce();
    expect(typeof sub.on).toBe("function");
    sub.close();
  });

  it("validates subscription arguments and cleans up a failed post", () => {
    const { port, relay } = setupRelay();
    expect(() => relay.subscribe([{ kinds: [1] }], "bad")).toThrow("relay.subscribe options must be an object");
    expect(() => relay.subscribe([{ kinds: [1] }], [])).toThrow("relay.subscribe options must be an object");
    expect(port.postMessage).not.toHaveBeenCalled();
    const sub = relay.subscribe({ kinds: [1] }, null);
    const wire = port.postMessage.mock.calls[0]![0] as Record<string, unknown>;
    expect(wire.filters).toEqual([{ kinds: [1] }]);
    expect(() => sub.on("bogus", () => {})).toThrow("relay subscription event must be event, eose, or closed");
    expect(() => sub.on("event", "not a function")).toThrow("relay subscription handler must be a function");
    sub.close();

    port.postMessage.mockImplementationOnce(() => { throw new Error("port closed"); });
    const before = port.listeners.size;
    expect(() => relay.subscribe([{ kinds: [1] }])).toThrow("port closed");
    expect(port.listeners.size).toBe(before);
  });
});
