import type { Runtime, ServiceHandler, ServiceRuntimeContext } from "@kehto/runtime";
import type { NappletWindowManager, PackageStore, WindowLaunchDescriptor } from "@platform/napplet-gateway";
import { describe, expect, it, vi } from "vitest";
import { registerIntentService } from "../src/index.js";

const SENDER_ID = "cat_" + "1".repeat(64);
const TARGET_ID = "cat_" + "2".repeat(64);
const ALTERNATE_ID = "cat_" + "3".repeat(64);
const TARGET_HASH = "d".repeat(64);

function manifest(id: string, overrides: Record<string, unknown> = {}) {
  return {
    kind: 35129, dTag: id, artifactHash: TARGET_HASH, description: "Test napplet", title: id,
    archetypes: ["viewer"],
    intents: [{ convention: "napplet:viewer/open", archetype: "viewer", action: "open", params: [] }],
    contracts: [{ convention: "napplet:viewer/open", params: [] }],
    requiredDomains: [], optionalDomains: [], servers: [], metadata: { screenshots: [] }, rawTags: [], warnings: [],
    ...overrides,
  };
}

function installation(catalogId: string, overrides: Record<string, unknown> = {}) {
  return {
    installationId: "install-" + catalogId, catalogId, artifactHash: TARGET_HASH,
    kind: 35129, manifest: manifest("viewer-app"), provenance: { type: "local", template: { kind: 35129, tags: [], content: "test" } },
    namespacePrelude: "", exposedDomains: [], committedAt: 1,
    artifact: { artifactHash: TARGET_HASH, mediaType: "text/html", bytes: new Uint8Array() },
    ...overrides,
  };
}

function setup(options: Parameters<typeof registerIntentService>[3] = {}) {
  let handler: ServiceHandler | undefined;
  const runtime = { registerService: (_name: string, value: ServiceHandler) => { handler = value; } } as unknown as Runtime;
  const source = { postMessage: vi.fn() };
  const target = {
    identity: { catalogId: TARGET_ID, artifactHash: TARGET_HASH, windowId: "target-1", source },
    iframe: { focus: vi.fn() }, ready: Promise.resolve(),
    launch: undefined as WindowLaunchDescriptor | undefined,
  };
  const caller = { identity: { catalogId: SENDER_ID, artifactHash: "9".repeat(64), windowId: "caller-1", source: {} } };
  const sendToEligibleNapplet = vi.fn(() => true);
  const findByCatalogId = vi.fn((catalogId: string, artifactHash?: string) => {
    if (catalogId === SENDER_ID) return caller;
    if (catalogId === TARGET_ID) return artifactHash === undefined ? target : artifactHash === target.identity.artifactHash ? target : undefined;
    return undefined;
  });
  const windows = {
    findByCatalogId,
    create: vi.fn(async () => target),
    show: vi.fn(), focus: vi.fn(), setLaunchDescriptor: vi.fn()
  } as unknown as NappletWindowManager;
  const sourceInstallation = installation(SENDER_ID, {
    manifest: manifest("source-app", { archetypes: [], intents: [], contracts: [] }),
    provenance: { type: "local", template: { kind: 35129, tags: [], content: "source" } },
  });
  const targetInstallation = installation(TARGET_ID, {
    manifest: manifest("viewer-app", { title: "Viewer", contracts: [{ convention: "napplet:viewer/open", params: [] }] }),
    provenance: { type: "remote", event: { id: "e".repeat(64), pubkey: "f".repeat(64), created_at: 1, kind: 35129, tags: [["d", "viewer-app"]], content: "test", sig: "a".repeat(128) } },
  });
  const listActive = vi.fn(async () => [sourceInstallation, targetInstallation]);
  const active = new Map<string, unknown>([[TARGET_ID, targetInstallation]]);
  const store = {
    listActive,
    getActive: vi.fn(async (catalogId: string) => active.get(catalogId)),
  } as unknown as PackageStore;
  const delivered = vi.fn((_windowId: string, _delivery: { payload?: unknown }) => true);
  const resolver = registerIntentService(runtime, store, windows, { deliverIntent: delivered, ...options });
  const runtimeContext = {
    resolveDTag: () => SENDER_ID, listWindowIds: () => ["sender-1"],
    hasCapability: () => true, sendToEligibleNapplet
  } as ServiceRuntimeContext;
  handler!.onRegistered?.(runtimeContext);
  return { handler: handler!, resolver, windows, source, target, caller, store, listActive, findByCatalogId, sendToEligibleNapplet, runtimeContext, delivered };
}

function request(extra: Record<string, unknown> = {}) {
  return { type: "intent.invoke", id: "invoke", request: { archetype: "viewer", action: "open", convention: "napplet:viewer/open", ...extra } };
}

describe("intent host boundary", () => {
  it("rejects malformed intent before window work", async () => {
    const { handler, windows } = setup(); const send = vi.fn();
    handler.handleMessage("sender-1", {
      type: "intent.invoke", id: "bad", request: { archetype: "viewer", action: "open", convention: "napplet:viewer/open", forgedSender: "attacker" }
    } as never, send);
    await vi.waitFor(() => expect(send).toHaveBeenCalled());
    expect(windows.findByCatalogId).not.toHaveBeenCalled();
    expect(windows.create).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledWith({ type: "intent.invoke.result", id: "bad", result: { ok: false, error: "invoke rejected" } });
  });

  it("delivers the runtime-attested sender catalog id over the NAP port", async () => {
    const { handler, delivered } = setup(); const send = vi.fn();
    handler.handleMessage("sender-1", request({ payload: { id: 1 } }) as never, send);
    await vi.waitFor(() => expect(delivered).toHaveBeenCalled());
    expect(delivered).toHaveBeenCalledWith("target-1", {
      sender: SENDER_ID, archetype: "viewer", action: "open", convention: "napplet:viewer/open", payload: { id: 1 }
    });
    expect(send).toHaveBeenCalledWith({
      type: "intent.invoke.result", id: "invoke",
      result: { ok: true, archetype: "viewer", action: "open", convention: "napplet:viewer/open", handler: TARGET_ID }
    });
  });

  it("does not replace direct launch provenance when reusing a target", async () => {
    const { handler, target, windows } = setup(); const send = vi.fn();
    target.launch = { type: "direct", coordinate: "installed-coordinate" };
    handler.handleMessage("sender-1", request({ payload: { id: 2 } }) as never, send);
    await vi.waitFor(() => expect(send).toHaveBeenCalled());
    expect(windows.setLaunchDescriptor).not.toHaveBeenCalled();
  });

  it("stores intent launch descriptors with catalog identity", async () => {
    const { handler, windows } = setup(); const send = vi.fn();
    (windows.findByCatalogId as ReturnType<typeof vi.fn>).mockReturnValue(undefined);
    handler.handleMessage("sender-1", request({ payload: { id: 5 } }) as never, send);
    await vi.waitFor(() => expect(send).toHaveBeenCalled());
    expect(windows.setLaunchDescriptor).toHaveBeenCalledWith("target-1", {
      type: "intent", sender: SENDER_ID, convention: "napplet:viewer/open", payload: { id: 5 }
    });
  });

  it("rejects unsupported contracts before window work", async () => {
    const { handler, windows } = setup();
    for (const req of [
      { archetype: "unknown", action: "open", convention: "napplet:unknown/open" },
      { archetype: "viewer", action: "edit", convention: "napplet:viewer/edit" },
      { archetype: "viewer", action: "open", convention: "napplet:viewer/edit" },
      { archetype: "viewer", action: "open" }
    ]) {
      const send = vi.fn();
      handler.handleMessage("sender-1", { type: "intent.invoke", id: "reject", request: req } as never, send);
      await vi.waitFor(() => expect(send).toHaveBeenCalled());
      expect(send).toHaveBeenCalledWith(expect.objectContaining({ result: expect.objectContaining({ ok: false }) }));
      const [[reply]] = send.mock.calls as [[{ result: Record<string, unknown> }]];
      expect(reply.result).not.toHaveProperty("handled");
      expect(reply.result).not.toHaveProperty("windowId");
    }
    expect(windows.findByCatalogId).not.toHaveBeenCalled();
    expect(windows.create).not.toHaveBeenCalled();
  });

  it("honors target lifecycle hints without exposing a URL", async () => {
    const { handler, windows } = setup(); const send = vi.fn();
    handler.handleMessage("sender-1", request({
      payload: { id: 2 }, behavior: { reuse: false, focus: false }
    }) as never, send);
    await vi.waitFor(() => expect(send).toHaveBeenCalled());
    expect(windows.findByCatalogId).toHaveBeenCalledWith(SENDER_ID);
    expect(windows.findByCatalogId).not.toHaveBeenCalledWith(TARGET_ID, undefined);
    expect(windows.create).toHaveBeenCalledWith(TARGET_ID, false, { deferLayout: false });
    expect(windows.show).toHaveBeenCalledWith("target-1");
    expect(windows.focus).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledWith({
      type: "intent.invoke.result", id: "invoke",
      result: { ok: true, archetype: "viewer", action: "open", convention: "napplet:viewer/open", handler: TARGET_ID }
    });
  });

  it("surfaces a reused target without replacing its caller", async () => {
    const { handler, windows } = setup(); const send = vi.fn();
    handler.handleMessage("sender-1", request({ behavior: { focus: false, reuse: true } }) as never, send);
    await vi.waitFor(() => expect(send).toHaveBeenCalled());
    expect(windows.create).not.toHaveBeenCalled();
    expect(windows.show).toHaveBeenCalledWith("target-1");
    expect(windows.focus).not.toHaveBeenCalled();
  });

  it("does not reuse a target from an inactive package version", async () => {
    const { handler, windows, findByCatalogId, delivered, target } = setup(); const send = vi.fn();
    const staleTarget = {
      ...target,
      identity: { ...target.identity, artifactHash: "e".repeat(64), windowId: "stale-target" }
    };
    findByCatalogId.mockImplementation((catalogId: string, artifactHash?: string) => {
      if (catalogId === SENDER_ID) return { identity: { catalogId: SENDER_ID, artifactHash: "9".repeat(64), windowId: "caller-1", source: {} } };
      return catalogId === TARGET_ID && artifactHash === staleTarget.identity.artifactHash ? staleTarget : undefined;
    });
    handler.handleMessage("sender-1", request({ payload: { id: 4 }, behavior: { reuse: true } }) as never, send);
    await vi.waitFor(() => expect(send).toHaveBeenCalled());
    expect(findByCatalogId).toHaveBeenCalledWith(TARGET_ID, TARGET_HASH);
    expect(windows.create).toHaveBeenCalledWith(TARGET_ID, true, { deferLayout: true });
    expect(delivered).toHaveBeenCalledWith("target-1", expect.objectContaining({
      sender: SENDER_ID, convention: "napplet:viewer/open", payload: { id: 4 }
    }));
  });

  it("uses the account default before opening among multiple handlers", async () => {
    const getDefaultHandler = vi.fn(() => ALTERNATE_ID);
    const { handler, windows, store, listActive } = setup({ getDefaultHandler });
    const alternate = installation(ALTERNATE_ID);
    const sourceInstallation = installation(SENDER_ID, { manifest: manifest("source-app", { archetypes: [], intents: [], contracts: [] }) });
    const targetInstallation = installation(TARGET_ID);
    listActive.mockResolvedValue([sourceInstallation, targetInstallation, alternate]);
    (store.getActive as ReturnType<typeof vi.fn>).mockImplementation(async (id: string) => id === ALTERNATE_ID ? alternate : undefined);
    const send = vi.fn();
    handler.handleMessage("sender-1", request({ handler: "default" }) as never, send);
    await vi.waitFor(() => expect(send).toHaveBeenCalled());
    expect(getDefaultHandler).toHaveBeenCalledWith("viewer");
    expect(windows.findByCatalogId).toHaveBeenCalledWith(ALTERNATE_ID, TARGET_HASH);
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ result: expect.objectContaining({ ok: true, handler: ALTERNATE_ID }) }));
  });

  it("uses host user choice with catalog candidate identifiers", async () => {
    const chooseHandler = vi.fn(async () => ALTERNATE_ID);
    const { handler, store, listActive } = setup({ chooseHandler });
    const alternate = installation(ALTERNATE_ID);
    listActive.mockResolvedValue([
      installation(SENDER_ID, { manifest: manifest("source-app", { archetypes: [], intents: [], contracts: [] }) }),
      installation(TARGET_ID),
      alternate,
    ]);
    (store.getActive as ReturnType<typeof vi.fn>).mockImplementation(async (id: string) => id === ALTERNATE_ID ? alternate : undefined);
    const send = vi.fn();
    handler.handleMessage("sender-1", request({ handler: "choose" }) as never, send);
    await vi.waitFor(() => expect(send).toHaveBeenCalled());
    expect(chooseHandler).toHaveBeenCalledWith("viewer", expect.arrayContaining([
      expect.objectContaining({ id: TARGET_ID }), expect.objectContaining({ id: ALTERNATE_ID })
    ]), SENDER_ID);
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ result: expect.objectContaining({ ok: true, handler: ALTERNATE_ID }) }));
  });

  it("requires host authorization for an explicit handler and never falls back", async () => {
    const authorizeExplicitHandler = vi.fn(async () => false);
    const getDefaultHandler = vi.fn(() => TARGET_ID);
    const { handler, delivered } = setup({ authorizeExplicitHandler, getDefaultHandler });
    const send = vi.fn();
    handler.handleMessage("sender-1", request({ handler: TARGET_ID }) as never, send);
    await vi.waitFor(() => expect(send).toHaveBeenCalled());
    expect(authorizeExplicitHandler).toHaveBeenCalledWith(SENDER_ID, TARGET_ID);
    expect(delivered).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ result: expect.objectContaining({ ok: false }) }));
  });

  it("dispatches an authorized explicit handler", async () => {
    const authorizeExplicitHandler = vi.fn(async () => true);
    const { handler, windows } = setup({ authorizeExplicitHandler });
    const send = vi.fn();
    handler.handleMessage("sender-1", request({ handler: TARGET_ID }) as never, send);
    await vi.waitFor(() => expect(send).toHaveBeenCalled());
    expect(authorizeExplicitHandler).toHaveBeenCalledWith(SENDER_ID, TARGET_ID);
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ result: expect.objectContaining({ ok: true, handler: TARGET_ID }) }));
    expect(windows.create).not.toHaveBeenCalled();
  });

  it("defers cold target layout and replaces only its caller", async () => {
    const { handler, windows, findByCatalogId, caller } = setup();
    findByCatalogId.mockImplementation((catalogId: string) =>
      catalogId === SENDER_ID ? caller : undefined);
    const send = vi.fn();
    handler.handleMessage("sender-1", request() as never, send);
    await vi.waitFor(() => expect(send).toHaveBeenCalled());
    expect(windows.create).toHaveBeenCalledWith(TARGET_ID, true, { deferLayout: true });
    expect(windows.focus).toHaveBeenCalledWith("target-1", "caller-1");
  });

  it("buffers concurrent cold payloads and delivers each exactly once", async () => {
    const { handler, windows, delivered, target } = setup();
    let becomeReady: (() => void) | undefined;
    target.ready = new Promise<void>((resolve) => { becomeReady = resolve; });
    (windows.findByCatalogId as ReturnType<typeof vi.fn>).mockReturnValue(undefined);
    const firstSend = vi.fn(); const secondSend = vi.fn();
    handler.handleMessage("sender-1", request({ payload: { id: 1 } }) as never, firstSend);
    handler.handleMessage("sender-1", request({ payload: { id: 2 } }) as never, secondSend);
    await vi.waitFor(() => expect(windows.create).toHaveBeenCalledTimes(2));
    expect(delivered).not.toHaveBeenCalled();
    becomeReady?.();
    await vi.waitFor(() => expect(delivered).toHaveBeenCalledTimes(2));
    expect((delivered.mock.calls as Array<[string, { payload?: unknown }]>).map(([, delivery]) => delivery.payload)).toEqual(expect.arrayContaining([{ id: 1 }, { id: 2 }]));
    expect(firstSend).toHaveBeenCalledOnce(); expect(secondSend).toHaveBeenCalledOnce();
  });

  it("returns failure when target disappears before delivery", async () => {
    const { handler, target, delivered } = setup();
    target.ready = Promise.reject(new Error("window destroyed"));
    const send = vi.fn();
    handler.handleMessage("sender-1", request({ payload: { id: 3 } }) as never, send);
    await vi.waitFor(() => expect(send).toHaveBeenCalled());
    expect(delivered).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ result: expect.objectContaining({ ok: false }) }));
  });

  it("rejects an unknown or missing runtime-attested sender", async () => {
    const { handler, windows, runtimeContext } = setup();
    runtimeContext.resolveDTag = () => "cat_" + "9".repeat(64);
    const send = vi.fn();
    handler.handleMessage("sender-1", request() as never, send);
    await vi.waitFor(() => expect(send).toHaveBeenCalled());
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ result: expect.objectContaining({ ok: false }) }));
    expect(windows.findByCatalogId).not.toHaveBeenCalled();
    expect(windows.create).not.toHaveBeenCalled();
  });

  it("ignores caller-supplied sender and reserved handler names stay explicit", async () => {
    const getDefaultHandler = vi.fn(() => TARGET_ID);
    const { handler, windows } = setup({ getDefaultHandler });
    const send = vi.fn();
    handler.handleMessage("sender-1", { ...request({ handler: "default" }), sender: "attacker" } as never, send);
    await vi.waitFor(() => expect(send).toHaveBeenCalled());
    expect(getDefaultHandler).toHaveBeenCalledWith("viewer");
    expect(windows.findByCatalogId).toHaveBeenCalledWith(TARGET_ID, TARGET_HASH);
    const rejected = vi.fn();
    handler.handleMessage("sender-1", request({ handler: "not-a-catalog-id" }) as never, rejected);
    await vi.waitFor(() => expect(rejected).toHaveBeenCalled());
    expect(rejected).toHaveBeenCalledWith(expect.objectContaining({ result: expect.objectContaining({ ok: false }) }));
  });

  it("uses an applicable handler hint without overriding an explicit handler", async () => {
    const { handler, windows } = setup();
    const send = vi.fn();
    handler.handleMessage("sender-1", request({ handlerHint: { address: "35129:" + "f".repeat(64) + ":viewer-app" } }) as never, send);
    await vi.waitFor(() => expect(send).toHaveBeenCalled());
    expect(windows.findByCatalogId).toHaveBeenCalledWith(TARGET_ID, TARGET_HASH);
    const rejected = vi.fn();
    handler.handleMessage("sender-1", request({ handler: "invalid", handlerHint: { address: "35129:" + "f".repeat(64) + ":viewer-app" } }) as never, rejected);
    await vi.waitFor(() => expect(rejected).toHaveBeenCalled());
    expect(rejected).toHaveBeenCalledWith(expect.objectContaining({ result: expect.objectContaining({ ok: false }) }));
  });

  it("exposes ordered z/i contracts and pushes availability changes", async () => {
    const { handler, resolver, listActive, sendToEligibleNapplet } = setup();
    const rich = installation(TARGET_ID, {
      manifest: manifest("viewer-app", {
        title: "Viewer",
        archetypes: ["viewer", "composer"],
        intents: [
          { convention: "napplet:viewer/open", archetype: "viewer", action: "open", params: [] },
          { convention: "napplet:viewer/edit", archetype: "viewer", action: "edit", params: ["filters", "relays"] },
          { convention: "napplet:viewer/edit", archetype: "viewer", action: "edit", params: ["ignored-duplicate"] },
          { convention: "napplet:composer/open", archetype: "composer", action: "open", params: [] }
        ],
        contracts: []
      })
    });
    listActive.mockResolvedValue([rich]);
    const availability = await resolver.available("viewer");
    expect(availability).toEqual({
      archetype: "viewer", available: true, hasDefault: false,
      candidates: [{
        id: TARGET_ID, title: "Viewer", actions: ["open", "edit"], conventions: ["napplet:viewer/open", "napplet:viewer/edit"],
        contracts: [
          { convention: "napplet:viewer/open", params: [] },
          { convention: "napplet:viewer/edit", params: ["filters", "relays"] },
          { convention: "napplet:viewer/edit", params: ["ignored-duplicate"] }
        ]
      }]
    });
    expect((await resolver.handlers()).map((item) => item.archetype).sort()).toEqual(["composer", "viewer"]);
    const changed = vi.fn();
    const unsubscribe = resolver.onChanged(changed);
    resolver.notifyChanged("viewer");
    await vi.waitFor(() => expect(changed).toHaveBeenCalled());
    expect(sendToEligibleNapplet).toHaveBeenCalledWith("sender-1", expect.objectContaining({ type: "intent.changed" }));
    unsubscribe();
    const send = vi.fn();
    handler.handleMessage("sender-1", { type: "intent.available", id: "avail", archetype: "viewer" } as never, send);
    await vi.waitFor(() => expect(send).toHaveBeenCalledWith(expect.objectContaining({ type: "intent.available.result", id: "avail", availability: expect.objectContaining({ archetype: "viewer" }) })));
  });
});
