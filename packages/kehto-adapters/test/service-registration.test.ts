import type { RelayPlanningServiceHandler, Runtime, ServiceHandler } from "@kehto/runtime";
import { describe, expect, it, vi } from "vitest";
import { freshAdapters } from "./fresh.js";
import { finalizeEvent, generateSecretKey } from "nostr-tools/pure";
import { getSeenRelays } from "applesauce-core/helpers";
import type { StreamingOutboxRouter } from "@kehto/services";
import { EMPTY, delay, of } from "rxjs";

describe("core service lifecycle", () => {
  it("bounds oversized NIP-65 relay categories", async () => {
    const { engine, adapters } = await freshAdapters();
    const relays = Array.from({ length: 12 }, (_, index) => `wss://relay-${index}.example`);
    expect(adapters.limitNip65RelayList([...relays, relays[0]!])).toEqual(relays.slice(0, 4));
    engine.shutdownNostrServices();
  });
  it("uses shell relay tiers for an ephemeral identity without NIP-65 mailboxes", async () => {
    const { engine, adapters } = await freshAdapters();
    const pubkey = await engine.accounts.connectEphemeral();
    const resolved = adapters.resolveRelayList(pubkey, { read: [], write: [] }, {
      activePubkey: pubkey,
      ephemeral: true,
      readRelays: ["wss://read.example/"],
      writeRelays: ["wss://write.example/"]
    });
    expect(resolved).toEqual({
      read: ["wss://read.example/"],
      write: ["wss://write.example/"]
    });
    engine.shutdownNostrServices();
  });
  it("publishes an ephemeral identity through the configured write tier", async () => {
    const handlers = new Map<string, ServiceHandler>();
    const runtime = {
      registerService: (name: string, handler: ServiceHandler) => handlers.set(name, handler),
      sessionRegistry: { getAllEntries: () => [] }
    } as unknown as Runtime;
    const { engine, adapters } = await freshAdapters();
    vi.spyOn(engine.relayPool, "request").mockReturnValue(EMPTY);
    const publish = vi.spyOn(engine.relayPool, "publish").mockImplementation(async (relays) => {
      if (!Array.isArray(relays)) throw new Error("expected fixed relay list");
      return relays.map((relay: string) => ({ from: relay, ok: true, message: "saved" }));
    });
    await engine.accounts.connectEphemeral();
    const registration = adapters.registerCoreServices({ runtime, publishIdentityChanged: vi.fn() }, {
      directReadRelays: ["wss://read.example/"],
      directWriteRelays: ["wss://write.example/"]
    });
    const send = vi.fn();
    handlers.get("outbox")!.handleMessage("window-1", {
      type: "outbox.publish",
      id: "publish-1",
      event: { kind: 1, created_at: 1, content: "ephemeral", tags: [] }
    } as never, send);

    await vi.waitFor(() => expect(send).toHaveBeenCalledOnce(), { timeout: 6_000 });

    expect(publish).toHaveBeenCalledOnce();
    expect(publish.mock.calls[0]?.[0]).toEqual(["wss://write.example/"]);
    expect(send).toHaveBeenCalledWith(expect.objectContaining({
      type: "outbox.publish.result",
      id: "publish-1",
      ok: true,
      relays: { "wss://write.example/": true }
    }));
    registration.close(); engine.shutdownNostrServices();
  }, 7_000);
  it("does not replace declared or third-party NIP-65 relay lists", async () => {
    const { engine, adapters } = await freshAdapters();
    const fallback = {
      activePubkey: "11".repeat(32),
      ephemeral: true,
      readRelays: ["wss://fallback-read.example/"],
      writeRelays: ["wss://fallback-write.example/"]
    };
    expect(adapters.resolveRelayList(fallback.activePubkey, {
      read: ["wss://declared-read.example/"],
      write: ["wss://declared-write.example/"]
    }, fallback)).toEqual({
      read: ["wss://declared-read.example/"],
      write: ["wss://declared-write.example/"]
    });
    expect(adapters.resolveRelayList("22".repeat(32), { read: [], write: [] }, fallback))
      .toEqual({ read: [], write: [] });
    expect(adapters.resolveRelayList(fallback.activePubkey, { read: [], write: [] }, {
      ...fallback,
      ephemeral: false
    })).toEqual({ read: [], write: [] });
    engine.shutdownNostrServices();
  });
  it("routes ephemeral outbox queries through the write tier without NIP-65 discovery", async () => {
    const handlers = new Map<string, ServiceHandler>();
    const runtime = {
      registerService: (name: string, handler: ServiceHandler) => handlers.set(name, handler),
      sessionRegistry: { getAllEntries: () => [] }
    } as unknown as Runtime;
    const { engine, adapters } = await freshAdapters();
    const pubkey = await engine.accounts.connectEphemeral();
    const request = vi.spyOn(engine.relayPool, "request");
    const queried: string[][] = [];
    vi.spyOn(engine.relayPool, "req").mockImplementation((relays) => {
      const urls = (Array.isArray(relays) ? relays : []).map(String);
      queried.push(urls);
      return of(...urls.map((from) => ({ type: "EOSE", from }) as never)).pipe(delay(0));
    });
    const registration = adapters.registerCoreServices({ runtime, publishIdentityChanged: vi.fn() }, {
      directReadRelays: ["wss://read.example/"],
      directWriteRelays: ["wss://write.example/"]
    });
    const send = vi.fn();
    handlers.get("outbox")!.handleMessage("window-1", {
      type: "outbox.query",
      id: "query-1",
      filters: [{ kinds: [1], authors: [pubkey] }]
    } as never, send);

    await vi.waitFor(() => expect(send).toHaveBeenCalledOnce(), { timeout: 1_500 });

    expect(send).toHaveBeenCalledWith({ type: "outbox.query.result", id: "query-1", events: [] });
    expect(request).not.toHaveBeenCalled();
    expect(queried).toEqual([["wss://write.example/"]]);
    registration.close(); engine.shutdownNostrServices();
  });
  it("caps NIP-65-derived relay fanout per outbox read plan", async () => {
    const handlers = new Map<string, ServiceHandler>();
    const runtime = {
      registerService: (name: string, handler: ServiceHandler) => handlers.set(name, handler),
      sessionRegistry: { getAllEntries: () => [] }
    } as unknown as Runtime;
    const { engine, adapters } = await freshAdapters();
    const authors: string[] = [];
    for (let index = 0; index < adapters.MAX_NIP65_READ_RELAY_ORIGINS + 4; index += 1) {
      const relayList = finalizeEvent({
        kind: 10002,
        created_at: 2,
        content: "",
        tags: [["r", "wss://relay-" + String(index) + ".test/"]]
      }, generateSecretKey());
      engine.ingress.admit(relayList, "local:test");
      authors.push(relayList.pubkey);
    }
    const queried: string[] = [];
    vi.spyOn(engine.relayPool, "req").mockImplementation((relays) => {
      const selected = (Array.isArray(relays) ? relays : []).map(String);
      queried.push(...selected);
      return of(...selected.map((from) => ({ type: "EOSE", from }) as never)).pipe(delay(0));
    });
    const registration = adapters.registerCoreServices({ runtime, publishIdentityChanged: vi.fn() }, {
      directReadRelays: ["wss://read.example/"],
      directWriteRelays: ["wss://write.example/"]
    });
    const send = vi.fn();
    handlers.get("outbox")!.handleMessage("window-1", {
      type: "outbox.resolveRelays", id: "plan", target: { authors, direction: "read" }
    } as never, send);
    handlers.get("outbox")!.handleMessage("window-1", {
      type: "outbox.query", id: "query", filters: [{ kinds: [0], authors }], options: { limit: authors.length, timeoutMs: 1_000 }
    } as never, send);

    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2), { timeout: 1_500 });

    const planReply = send.mock.calls.find(([message]) => message.id === "plan")?.[0] as { plan?: { relays?: string[] } };
    expect(planReply.plan?.relays).toHaveLength(adapters.MAX_NIP65_READ_RELAY_ORIGINS);
    expect(new Set(queried).size).toBe(adapters.MAX_NIP65_READ_RELAY_ORIGINS);
    registration.close(); engine.shutdownNostrServices();
  });
  it("labels ephemeral outbox relay plans as shell fallback", async () => {
    const handlers = new Map<string, ServiceHandler>();
    const runtime = {
      registerService: (name: string, handler: ServiceHandler) => handlers.set(name, handler),
      sessionRegistry: { getAllEntries: () => [] }
    } as unknown as Runtime;
    const { engine, adapters } = await freshAdapters();
    const pubkey = await engine.accounts.connectEphemeral();
    const registration = adapters.registerCoreServices({ runtime, publishIdentityChanged: vi.fn() }, {
      directReadRelays: ["wss://read.example/"],
      directWriteRelays: ["wss://write.example/"]
    });
    const send = vi.fn();
    handlers.get("outbox")!.handleMessage("window-1", {
      type: "outbox.resolveRelays", id: "read-plan", target: { pubkey, direction: "read" }
    } as never, send);
    handlers.get("outbox")!.handleMessage("window-1", {
      type: "outbox.resolveRelays", id: "write-plan", target: { pubkey, direction: "write" }
    } as never, send);

    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2), { timeout: 1_500 });

    expect(send).toHaveBeenCalledWith({
      type: "outbox.resolveRelays.result", id: "read-plan",
      plan: { relays: ["wss://write.example/"], source: "fallback" }
    });
    expect(send).toHaveBeenCalledWith({
      type: "outbox.resolveRelays.result", id: "write-plan",
      plan: { relays: ["wss://read.example/"], source: "fallback" }
    });
    registration.close(); engine.shutdownNostrServices();
  });
  it("honors an ephemeral identity's cached NIP-65 relay list", async () => {
    const handlers = new Map<string, ServiceHandler>();
    const runtime = {
      registerService: (name: string, handler: ServiceHandler) => handlers.set(name, handler),
      sessionRegistry: { getAllEntries: () => [] }
    } as unknown as Runtime;
    const { engine, adapters } = await freshAdapters();
    const pubkey = await engine.accounts.connectEphemeral();
    const declared = await engine.accounts.sign({
      kind: 10002, created_at: 2, content: "", tags: [["r", "wss://declared.test/"]]
    });
    engine.ingress.admit(declared, "local:test");
    const request = vi.spyOn(engine.relayPool, "request");
    const publish = vi.spyOn(engine.relayPool, "publish").mockImplementation(async (relays) => {
      if (!Array.isArray(relays)) throw new Error("expected fixed relay list");
      return relays.map((relay: string) => ({ from: relay, ok: true, message: "saved" }));
    });
    const registration = adapters.registerCoreServices({ runtime, publishIdentityChanged: vi.fn() }, {
      directReadRelays: ["wss://read.example/"],
      directWriteRelays: ["wss://write.example/"]
    });
    const send = vi.fn();
    handlers.get("outbox")!.handleMessage("window-1", {
      type: "outbox.resolveRelays", id: "plan", target: { pubkey, direction: "read" }
    } as never, send);
    handlers.get("outbox")!.handleMessage("window-1", {
      type: "outbox.publish", id: "publish-1",
      event: { kind: 1, created_at: 1, content: "declared", tags: [] }
    } as never, send);

    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2), { timeout: 1_500 });

    expect(send).toHaveBeenCalledWith({
      type: "outbox.resolveRelays.result", id: "plan",
      plan: { relays: ["wss://declared.test/"], source: "cache" }
    });
    expect(publish).toHaveBeenCalledWith(
      ["wss://declared.test/"], expect.objectContaining({ content: "declared" }),
      { retries: true, timeout: 4_000 }
    );
    expect(request).not.toHaveBeenCalled();
    registration.close(); engine.shutdownNostrServices();
  });
  it("notifies account-sensitive services for every live window on account change", async () => {
    const handlers = new Map<string, ServiceHandler>();
    const publishIdentityChanged = vi.fn();
    const runtime = {
      registerService: (name: string, handler: ServiceHandler) => handlers.set(name, handler),
      sessionRegistry: { getAllEntries: () => [{ windowId: "window-1" }, { windowId: "window-2" }] },
      injectEvent: vi.fn()
    } as unknown as Runtime;
    const { engine, adapters } = await freshAdapters();
    const registration = adapters.registerCoreServices({ runtime, publishIdentityChanged }, { directReadRelays: [], directWriteRelays: [] });
    const relayCleanup = vi.fn(); const outboxCleanup = vi.fn();
    handlers.get("relay")!.onWindowDestroyed = relayCleanup;
    handlers.get("outbox")!.onWindowDestroyed = outboxCleanup;
    engine.accounts.manager.active$.next(undefined);
    expect(relayCleanup.mock.calls).toEqual([["window-1"], ["window-2"]]);
    expect(outboxCleanup.mock.calls).toEqual([["window-1"], ["window-2"]]);
    expect(publishIdentityChanged).toHaveBeenCalledWith("");
    registration.close(); engine.shutdownNostrServices();
  });
  it("maps each Applesauce publish outcome to its relay", async () => {
    const { engine, adapters } = await freshAdapters();
    const publish = vi.spyOn(engine.relayPool, "publish").mockResolvedValue([
      { from: "wss://one.example/", ok: true, message: "saved" },
      { from: "wss://two.example/", ok: false, message: "blocked" }
    ]);
    const pool = adapters.createOutboxRelayPool([], ["wss://one.example/", "wss://two.example/"]);
    const event = finalizeEvent({ kind: 1, created_at: 1, content: "publish", tags: [] }, generateSecretKey());
    await expect(pool.publish(event, ["wss://one.example/", "wss://two.example/"])).resolves.toEqual({
      "wss://one.example/": true, "wss://two.example/": false
    });
    expect(publish).toHaveBeenCalledWith(["wss://one.example/", "wss://two.example/"], event, { retries: true, timeout: 4_000 });
    expect(engine.eventStore.getEvent(event.id)?.id).toBe(event.id);
    const invalid = { ...event, content: "tampered" };
    await expect(pool.publish(invalid, ["wss://one.example/"])).rejects.toThrow("invalid-event");
    expect(publish).toHaveBeenCalledOnce();
    engine.shutdownNostrServices();
  });
  it("records every relay accepting an outbox publication", async () => {
    const { engine, adapters } = await freshAdapters();
    vi.spyOn(engine.relayPool, "publish").mockResolvedValue([
      { from: "wss://one.example/", ok: true, message: "saved" },
      { from: "wss://two.example/", ok: true, message: "saved" }
    ]);
    const pool = adapters.createOutboxRelayPool([], ["wss://one.example/", "wss://two.example/"]);
    const event = finalizeEvent({ kind: 1, created_at: 1, content: "publish", tags: [] }, generateSecretKey());
    await pool.publish(event, ["wss://one.example/", "wss://two.example/"]);
    expect([...getSeenRelays(engine.eventStore.getEvent(event.id)!)!].sort()).toEqual(["wss://one.example/", "wss://two.example/"]);
    engine.shutdownNostrServices();
  });
  it("delivers successful local publications without relay echo", async () => {
    const { engine, adapters } = await freshAdapters();
    vi.spyOn(engine.relayPool, "publish").mockResolvedValue([
      { from: "wss://one.example/", ok: true, message: "saved" }
    ]);
    const relaySubscription = { close: vi.fn() };
    const relayRouter = {
      subscribe: vi.fn(() => relaySubscription),
      query: vi.fn(), queryStream: vi.fn(), publish: vi.fn(), resolveRelays: vi.fn()
    } as unknown as StreamingOutboxRouter;
    const sink = { event: vi.fn(), closed: vi.fn() };
    const subscription = adapters.createStoreAwareOutboxRouter(relayRouter, engine.eventStore)
      .subscribe([{ kinds: [31971] }], undefined, sink);
    const pool = adapters.createOutboxRelayPool([], ["wss://one.example/"]);
    const revision = finalizeEvent({ kind: 31971, created_at: 1, content: "updated", tags: [] }, generateSecretKey());

    await pool.publish(revision, ["wss://one.example/"]);

    expect(sink.event).toHaveBeenCalledOnce();
    expect(sink.event).toHaveBeenCalledWith({
      event: expect.objectContaining({ id: revision.id, content: "updated", kind: 31971 }),
      sidecar: { relayHints: ["wss://one.example/"] }
    });
    subscription.close();
    expect(relaySubscription.close).toHaveBeenCalledOnce();
    engine.shutdownNostrServices();
  });
  it("rejects excessive outbox filters before opening relay work", async () => {
    const { engine, adapters } = await freshAdapters(); const req = vi.spyOn(engine.relayPool, "req");
    const pool = adapters.createOutboxRelayPool(["wss://relay.example/"], []);
    expect(() => pool.subscribe(Array.from({ length: 9 }, () => ({})), ["wss://relay.example/"], vi.fn())).toThrow("invalid-filter");
    expect(req).not.toHaveBeenCalled();
    engine.shutdownNostrServices();
  });
  it("keeps service relay tiers synchronized with shell mutations", async () => {
    const { engine, adapters } = await freshAdapters();
    const configuration = adapters.createRelayConfiguration(engine.relayPolicy, { discovery: [], super: [], outbox: [] });
    const pool = adapters.createOutboxRelayPool(configuration.values("super"), configuration.values("outbox"));
    expect(pool.isAvailable()).toBe(false);
    const liveReadRelays = configuration.values("super");
    configuration.add("super", "wss://read.example");
    configuration.add("outbox", "wss://relay.example");
    expect(pool.isAvailable()).toBe(true);
    expect(liveReadRelays).toEqual(["wss://read.example/"]);
    expect(configuration.snapshot().outbox).toEqual(["wss://relay.example/"]);
    engine.shutdownNostrServices();
  });
  it("serves current profile and follows from the shared EventStore", async () => {
    const handlers = new Map<string, ServiceHandler>();
    const runtime = {
      registerService: (name: string, handler: ServiceHandler) => handlers.set(name, handler),
      sessionRegistry: { getAllEntries: () => [] }
    } as unknown as Runtime;
    const { engine, adapters } = await freshAdapters();
    const secret = generateSecretKey();
    const profile = finalizeEvent({ kind: 0, created_at: 2, content: JSON.stringify({ name: "alice", display_name: "Alice" }), tags: [] }, secret);
    const contacts = finalizeEvent({ kind: 3, created_at: 2, content: "", tags: [["p", "11".repeat(32)], ["p", "22".repeat(32)]] }, secret);
    engine.ingress.admit(profile, "local:test"); engine.ingress.admit(contacts, "local:test");
    const account = {
      id: "identity", type: "test", pubkey: profile.pubkey, signer: undefined as never,
      getPublicKey: async () => profile.pubkey, signEvent: vi.fn(), toJSON: () => ({})
    };
    account.signer = account as never; engine.accounts.manager.addAccount(account as never); engine.accounts.manager.setActive(account as never);
    const registration = adapters.registerCoreServices({ runtime, publishIdentityChanged: vi.fn() }, { directReadRelays: [], directWriteRelays: [] });
    const identity = handlers.get("identity")!;
    const profileSend = vi.fn(); const followsSend = vi.fn();
    identity.handleMessage("window-1", { type: "identity.getProfile", id: "profile" } as never, profileSend);
    identity.handleMessage("window-1", { type: "identity.getFollows", id: "follows" } as never, followsSend);
    await vi.waitFor(() => expect(profileSend).toHaveBeenCalledOnce());
    await vi.waitFor(() => expect(followsSend).toHaveBeenCalledOnce());
    expect(profileSend).toHaveBeenCalledWith({ type: "identity.getProfile.result", id: "profile", profile: { name: "alice", displayName: "Alice" } });
    expect(followsSend).toHaveBeenCalledWith({ type: "identity.getFollows.result", id: "follows", pubkeys: ["11".repeat(32), "22".repeat(32)] });
    registration.close(); engine.shutdownNostrServices();
  });
  it("answers identity queries with a stable signer while the active account is unchanged", async () => {
    const handlers = new Map<string, ServiceHandler>();
    const runtime = {
      registerService: (name: string, handler: ServiceHandler) => handlers.set(name, handler),
      sessionRegistry: { getAllEntries: () => [] }
    } as unknown as Runtime;
    const { engine, adapters } = await freshAdapters();
    const pubkey = await engine.accounts.connectEphemeral();
    const registration = adapters.registerCoreServices({ runtime, publishIdentityChanged: vi.fn() }, {
      directReadRelays: [], directWriteRelays: []
    });
    const identity = handlers.get("identity")!;
    identity.onRegistered?.({} as never);
    const send = vi.fn();
    identity.handleMessage("window-1", { type: "identity.getPublicKey", id: "pubkey" } as never, send);
    await vi.waitFor(() => expect(send).toHaveBeenCalledOnce(), { timeout: 1_500 });
    expect(send).toHaveBeenCalledWith({ type: "identity.getPublicKey.result", id: "pubkey", pubkey });
    registration.close(); engine.shutdownNostrServices();
  });
  it("plans relay operations through shell tiers and enforces explicit relay hints", async () => {
    const handlers = new Map<string, ServiceHandler>();
    const runtime = {
      registerService: (name: string, handler: ServiceHandler) => handlers.set(name, handler),
      sessionRegistry: { getAllEntries: () => [] }
    } as unknown as Runtime;
    const { engine, adapters } = await freshAdapters();
    const publish = vi.spyOn(engine.relayPool, "publish").mockImplementation(async (relays) => {
      if (!Array.isArray(relays)) throw new Error("expected fixed relay list");
      return relays.map((relay: string) => ({ from: relay, ok: true, message: "saved" }));
    });
    const registration = adapters.registerCoreServices({ runtime, publishIdentityChanged: vi.fn() }, {
      directReadRelays: ["wss://read.example/"],
      directWriteRelays: ["wss://write.example/"]
    });
    const relay = handlers.get("relay") as RelayPlanningServiceHandler;
    expect(typeof relay.planRelayOperation).toBe("function");
    expect(typeof relay.executeRelayOperation).toBe("function");

    expect(relay.planRelayOperation("window-1", {
      type: "relay.subscribe", id: "1", subId: "s1", filters: [{ kinds: [1] }], relay: "WSS://Public.Example:443/"
    } as never)).toMatchObject({ operation: "subscribe", relayUrls: ["wss://public.example/"] });
    for (const relayHint of ["ws://public.example/", "wss://127.0.0.1/", "wss://10.0.0.1/", "", 7]) {
      expect(() => relay.planRelayOperation("window-1", {
        type: "relay.subscribe", id: "1", subId: "s1", filters: [{ kinds: [1] }], relay: relayHint
      } as never)).toThrow("invalid relay destination");
    }

    const publishPlan = relay.planRelayOperation("window-1", {
      type: "relay.publish", id: "p1", relay: "wss://hidden.example/", event: { kind: 1 }
    } as never);
    expect(publishPlan).toMatchObject({ operation: "publish", relayUrls: ["wss://write.example/"] });
    const queryPlan = relay.planRelayOperation("window-1", {
      type: "relay.query", id: "q1", relay: "wss://hidden.example/", filters: [{ kinds: [1] }]
    } as never);
    expect(queryPlan).toMatchObject({ operation: "query", relayUrls: ["wss://read.example/"] });

    const event = finalizeEvent({ kind: 1, created_at: 1, content: "relay", tags: [] }, generateSecretKey());
    const signal = { aborted: false, addEventListener() {}, removeEventListener() {} };
    const send = vi.fn();
    relay.executeRelayOperation("window-1", {
      type: "relay.publish", id: "p1", relay: "wss://hidden.example/", event
    } as never, publishPlan, signal as never, send);
    await vi.waitFor(() => expect(send).toHaveBeenCalledOnce(), { timeout: 1_500 });
    expect(publish).toHaveBeenCalledWith(["wss://write.example/"], event, { retries: true, timeout: 4_000 });
    expect(send).toHaveBeenCalledWith({ type: "relay.publish.result", id: "p1", ok: true, event, eventId: event.id });
    registration.close(); engine.shutdownNostrServices();
  });
});
