import type { StreamingOutboxRouter } from "@kehto/services";
import { describe, expect, it, vi } from "vitest";
import { createRelayPolicy } from "@platform/nostr-engine";
import {
  createShellOutboxService,
  deriveOutboxAuthors,
  type ShellOutboxServiceOptions
} from "../src/index.js";

const AUTHOR = "aa".repeat(32);
const TAG_AUTHOR = "bb".repeat(32);
const OPTION_AUTHOR = "cc".repeat(32);
const OTHER_AUTHOR = "dd".repeat(32);
const EVENT = {
  id: "11".repeat(32),
  pubkey: AUTHOR,
  created_at: 1,
  kind: 1,
  tags: [],
  content: "hello",
  sig: "22".repeat(64)
};
const FALLBACK_READ = "wss://fallback-read.example/";
const FALLBACK_WRITE = "wss://fallback-write.example/";

function makeRouter() {
  const planRead = vi.fn(async (..._args: unknown[]): Promise<unknown> => ({ relays: [], source: "nip65" }));
  const queryWithPlan = vi.fn(async (..._args: unknown[]): Promise<unknown> => ({ events: [] }));
  const query = vi.fn(async (..._args: unknown[]): Promise<unknown> => ({ events: [] }));
  const subscribe = vi.fn((..._args: unknown[]): unknown => ({ close: vi.fn() }));
  const subscribeWithPlan = vi.fn((..._args: unknown[]): unknown => ({ close: vi.fn() }));
  const planPublish = vi.fn(async (..._args: unknown[]): Promise<unknown> => ({
    relays: ["wss://base.example/"],
    requiredRelays: ["wss://required.example/"],
    source: "nip65",
    author: AUTHOR
  }));
  const publishWithPlan = vi.fn(async (..._args: unknown[]): Promise<unknown> => ({
    ok: true,
    event: EVENT,
    eventId: EVENT.id,
    relays: { "wss://own.example/": true }
  }));
  const resolveRelays = vi.fn(async (..._args: unknown[]): Promise<unknown> => ({
    relays: ["wss://own.example/"],
    source: "nip65"
  }));
  const router = {
    planRead,
    queryWithPlan,
    query,
    subscribe,
    subscribeWithPlan,
    planPublish,
    publishWithPlan,
    resolveRelays
  } as unknown as StreamingOutboxRouter;
  return { router, planRead, queryWithPlan, query, subscribe, subscribeWithPlan, planPublish, publishWithPlan, resolveRelays };
}

function createService(
  router: StreamingOutboxRouter,
  extra: Partial<ShellOutboxServiceOptions> = {}
) {
  return createShellOutboxService({
    router,
    explicitRelayPolicy: createRelayPolicy(),
    fallbackReadRelays: [FALLBACK_READ],
    fallbackWriteRelays: [FALLBACK_WRITE],
    decryptEvent: async (event) => event,
    ...extra
  });
}

function sent(send: ReturnType<typeof vi.fn>): Array<Record<string, unknown>> {
  return send.mock.calls.map(([message]) => message as Record<string, unknown>);
}

async function waitForMessage(
  send: ReturnType<typeof vi.fn>,
  predicate: (message: Record<string, unknown>) => boolean
): Promise<Record<string, unknown>> {
  await vi.waitFor(() => expect(sent(send).some(predicate)).toBe(true));
  return sent(send).find(predicate)!;
}

type Sink = {
  event: (result: unknown) => void;
  closed: (reason?: string) => void;
};

function captureSubscription(register: (sink: Sink) => { close: ReturnType<typeof vi.fn> }) {
  let capturedSink: Sink | undefined;
  const close = vi.fn();
  const implementation = (...args: unknown[]): unknown => {
    capturedSink = args[2] as Sink;
    return register(capturedSink);
  };
  return {
    implementation,
    get sink() { return capturedSink!; },
    close
  };
}

describe("outbox author derivation", () => {
  it("derives and deduplicates authors from filters, valid #p hints, and options", () => {
    expect(deriveOutboxAuthors([
      { authors: [AUTHOR, ""], "#p": [TAG_AUTHOR, "not-a-pubkey", TAG_AUTHOR.toUpperCase(), AUTHOR] },
      { kinds: [1], "#p": [OTHER_AUTHOR] }
    ], [OPTION_AUTHOR, AUTHOR, ""])).toEqual([AUTHOR, TAG_AUTHOR, OTHER_AUTHOR, OPTION_AUTHOR]);
  });

  it("handles empty inputs and ignores invalid tag hints", () => {
    expect(deriveOutboxAuthors([])).toEqual([]);
    expect(deriveOutboxAuthors([{ authors: [TAG_AUTHOR] }, { kinds: [1] }], [])).toEqual([TAG_AUTHOR]);
    expect(deriveOutboxAuthors([{ "#p": [AUTHOR.slice(1), "zz".repeat(32)] }])).toEqual([]);
    expect(deriveOutboxAuthors([{ authors: [OTHER_AUTHOR] }], [OTHER_AUTHOR])).toEqual([OTHER_AUTHOR]);
  });
});

describe("outbox getEvent", () => {
  it("rejects missing event ids and disallowed explicit relays", () => {
    const { router, query, queryWithPlan, planRead } = makeRouter();
    const service = createService(router);
    const send = vi.fn();
    service.handleMessage("window-1", { type: "outbox.getEvent", id: "get-1" } as never, send);
    expect(send).toHaveBeenCalledWith({ type: "outbox.getEvent.result", id: "get-1", error: "invalid filter" });
    send.mockClear();
    service.handleMessage("window-1", {
      type: "outbox.getEvent", id: "get-2", eventId: EVENT.id, options: { relays: ["wss://127.0.0.1/"] }
    } as never, send);
    expect(send).toHaveBeenCalledWith({ type: "outbox.getEvent.result", id: "get-2", error: "policy denied" });
    expect(query).not.toHaveBeenCalled();
    expect(queryWithPlan).not.toHaveBeenCalled();
    expect(planRead).not.toHaveBeenCalled();
  });

  it("uses read planning with missing-author fallback and decrypts matching events", async () => {
    const mocks = makeRouter();
    mocks.planRead.mockResolvedValueOnce({
      relays: ["wss://plan.example/"],
      missingAuthors: [AUTHOR],
      source: "nip65"
    });
    mocks.queryWithPlan.mockResolvedValueOnce({ events: [{ event: EVENT, relays: { "wss://relay.example/": true } }] });
    const service = createService(mocks.router);
    const send = vi.fn();
    service.handleMessage("window-1", {
      type: "outbox.getEvent",
      id: "get-3",
      eventId: EVENT.id,
      options: { author: AUTHOR, relays: ["WSS://Explicit.Example:443/"], timeoutMs: 50 }
    } as never, send);
    const reply = await waitForMessage(send, (message) => message.type === "outbox.getEvent.result");
    expect(mocks.planRead).toHaveBeenCalledWith(
      [{ ids: [EVENT.id], authors: [AUTHOR] }],
      { limit: 1, authors: [AUTHOR], relays: ["wss://explicit.example/"], timeoutMs: 50 }
    );
    const planPassed = mocks.queryWithPlan.mock.calls[0]?.[2] as Record<string, unknown>;
    expect(planPassed).toEqual({
      relays: ["wss://plan.example/", FALLBACK_READ],
      missingAuthors: [AUTHOR],
      source: "nip65"
    });
    expect(reply).toEqual({
      type: "outbox.getEvent.result",
      id: "get-3",
      result: { event: EVENT, relays: { "wss://relay.example/": true } },
      incomplete: true
    });
  });

  it("falls back to direct query when read planning fails or is unavailable", async () => {
    const failingPlan = makeRouter();
    failingPlan.planRead.mockRejectedValueOnce(new Error("planner unavailable"));
    failingPlan.query.mockResolvedValueOnce({ events: [] });
    const service = createService(failingPlan.router);
    const send = vi.fn();
    service.handleMessage("window-1", { type: "outbox.getEvent", id: "get-4", eventId: EVENT.id } as never, send);
    const reply = await waitForMessage(send, (message) => message.type === "outbox.getEvent.result");
    expect(reply).toEqual({
      type: "outbox.getEvent.result", id: "get-4", error: "not found", incomplete: true
    });
    expect(failingPlan.query).toHaveBeenCalledWith([{ ids: [EVENT.id] }], { limit: 1 });

    const plain = makeRouter();
    Object.assign(plain.router as object, { planRead: undefined, queryWithPlan: undefined });
    plain.query.mockResolvedValueOnce({ events: [{ event: EVENT }], error: "partial timeout" });
    const plainService = createService(plain.router);
    const plainSend = vi.fn();
    plainService.handleMessage("window-1", { type: "outbox.getEvent", id: "get-5", eventId: EVENT.id } as never, plainSend);
    const plainReply = await waitForMessage(plainSend, (message) => message.type === "outbox.getEvent.result");
    expect(plainReply).toEqual({
      type: "outbox.getEvent.result",
      id: "get-5",
      result: { event: EVENT },
      error: "partial timeout"
    });
  });

  it("drops events that fail decryption instead of delivering ciphertext", async () => {
    const mocks = makeRouter();
    mocks.queryWithPlan.mockResolvedValueOnce({ events: [{ event: EVENT }] });
    mocks.planRead.mockResolvedValueOnce({ relays: ["wss://plan.example/"], source: "nip65" });
    const service = createService(mocks.router, { decryptEvent: async () => null });
    const send = vi.fn();
    service.handleMessage("window-1", { type: "outbox.getEvent", id: "get-6", eventId: EVENT.id } as never, send);
    const reply = await waitForMessage(send, (message) => message.type === "outbox.getEvent.result");
    expect(reply).toEqual({ type: "outbox.getEvent.result", id: "get-6", error: "not found" });
    expect(reply.result).toBeUndefined();
  });

  it("returns the matched event only when the id matches and maps lookup errors", async () => {
    const mocks = makeRouter();
    mocks.planRead.mockResolvedValueOnce({ relays: ["wss://plan.example/"], source: "nip65" });
    mocks.queryWithPlan.mockResolvedValueOnce({ events: [{ event: { ...EVENT, id: "33".repeat(32) } }] });
    const service = createService(mocks.router);
    const send = vi.fn();
    service.handleMessage("window-1", { type: "outbox.getEvent", id: "get-7", eventId: EVENT.id } as never, send);
    const reply = await waitForMessage(send, (message) => message.type === "outbox.getEvent.result");
    expect(reply).toEqual({ type: "outbox.getEvent.result", id: "get-7", error: "not found" });

    const failing = makeRouter();
    failing.planRead.mockResolvedValueOnce({ relays: ["wss://plan.example/"], source: "nip65" });
    failing.queryWithPlan.mockRejectedValueOnce(new Error("lookup exploded"));
    const failingService = createService(failing.router);
    const failingSend = vi.fn();
    failingService.handleMessage("window-1", { type: "outbox.getEvent", id: "get-8", eventId: EVENT.id } as never, failingSend);
    const failingReply = await waitForMessage(failingSend, (message) => message.type === "outbox.getEvent.result");
    expect(failingReply).toEqual({ type: "outbox.getEvent.result", id: "get-8", error: "lookup exploded" });
  });
});

describe("outbox query", () => {
  it("rejects invalid filters and disallowed explicit relays", () => {
    const mocks = makeRouter();
    const service = createService(mocks.router);
    for (const id of ["bad-1", "bad-2", "bad-3"]) {
      const send = vi.fn();
      const filters = id === "bad-1" ? undefined : id === "bad-2" ? [] : "invalid";
      service.handleMessage("window-1", { type: "outbox.query", id, filters } as never, send);
      expect(send).toHaveBeenCalledWith({ type: "outbox.query.result", id, error: "invalid filter", events: [] });
    }
    const send = vi.fn();
    service.handleMessage("window-1", {
      type: "outbox.query", id: "denied", filters: [{ kinds: [1] }], options: { relays: ["ws://relay.example"] }
    } as never, send);
    expect(send).toHaveBeenCalledWith({ type: "outbox.query.result", id: "denied", error: "policy denied", events: [] });
    expect(mocks.planRead).not.toHaveBeenCalled();
    expect(mocks.query).not.toHaveBeenCalled();
  });

  it("derives authors, validates options, and merges missing-author fallback relays", async () => {
    const mocks = makeRouter();
    const filters = [
      { authors: [AUTHOR], "#p": [TAG_AUTHOR, "invalid"] },
      { kinds: [1], "#p": [OTHER_AUTHOR] }
    ];
    mocks.planRead.mockResolvedValueOnce({
      relays: ["wss://plan.example/"],
      missingAuthors: [OTHER_AUTHOR],
      source: "nip65"
    });
    mocks.queryWithPlan.mockResolvedValueOnce({ events: [{ event: EVENT }, { event: { ...EVENT, id: "44".repeat(32) } }] });
    const service = createService(mocks.router);
    const send = vi.fn();
    service.handleMessage("window-1", {
      type: "outbox.query",
      id: "query-1",
      filters,
      options: {
        authors: [OPTION_AUTHOR, 7],
        relays: ["WSS://Relay.Example:443/?q=1", "WSS://relay.example"],
        limit: 5,
        timeoutMs: 120,
        extra: "ignored"
      }
    } as never, send);
    const reply = await waitForMessage(send, (message) => message.type === "outbox.query.result");
    const expectedOptions = {
      authors: [AUTHOR, TAG_AUTHOR, OTHER_AUTHOR, OPTION_AUTHOR],
      relays: ["wss://relay.example/"],
      limit: 5,
      timeoutMs: 120
    };
    expect(mocks.planRead).toHaveBeenCalledWith(filters, expectedOptions);
    const planPassed = mocks.queryWithPlan.mock.calls[0]?.[2] as Record<string, unknown>;
    expect(planPassed).toEqual({
      relays: ["wss://plan.example/", FALLBACK_READ],
      missingAuthors: [OTHER_AUTHOR],
      source: "nip65"
    });
    expect(reply).toEqual({
      type: "outbox.query.result",
      id: "query-1",
      events: [{ event: EVENT }, { event: { ...EVENT, id: "44".repeat(32) } }],
      incomplete: true
    });
  });

  it("filters decryption failures, preserves partial errors, and handles planning fallbacks", async () => {
    const rejecting = makeRouter();
    rejecting.planRead.mockResolvedValueOnce({ relays: ["wss://plan.example/"], source: "nip65" });
    const kept = { ...EVENT, id: "55".repeat(32) };
    const dropped = { ...EVENT, id: "66".repeat(32) };
    rejecting.queryWithPlan.mockResolvedValueOnce({
      events: [{ event: kept }, { event: dropped }],
      incomplete: true,
      error: "partial relay failure"
    });
    const service = createService(rejecting.router, {
      decryptEvent: async (event) => event.id === dropped.id ? null : event
    });
    const send = vi.fn();
    service.handleMessage("window-1", { type: "outbox.query", id: "query-2", filters: [{ kinds: [1] }] } as never, send);
    const reply = await waitForMessage(send, (message) => message.type === "outbox.query.result");
    expect(reply).toEqual({
      type: "outbox.query.result",
      id: "query-2",
      events: [{ event: kept }],
      incomplete: true,
      error: "partial relay failure"
    });

    const noPlan = makeRouter();
    Object.assign(noPlan.router as object, { planRead: undefined, queryWithPlan: undefined });
    noPlan.query.mockResolvedValueOnce({ events: [{ event: EVENT }], incomplete: true });
    const noPlanService = createService(noPlan.router);
    const noPlanSend = vi.fn();
    noPlanService.handleMessage("window-1", { type: "outbox.query", id: "query-3", filters: [{ kinds: [1] }] } as never, noPlanSend);
    const noPlanReply = await waitForMessage(noPlanSend, (message) => message.type === "outbox.query.result");
    expect(noPlanReply).toEqual({
      type: "outbox.query.result", id: "query-3", events: [{ event: EVENT }], incomplete: true
    });
  });

  it("falls back to query results and reports selection errors", async () => {
    const mocks = makeRouter();
    mocks.planRead.mockRejectedValueOnce(new Error("plan failed"));
    mocks.query.mockResolvedValueOnce({ events: [{ event: EVENT }] });
    const service = createService(mocks.router);
    const send = vi.fn();
    service.handleMessage("window-1", { type: "outbox.query", id: "query-4", filters: [{ kinds: [1] }] } as never, send);
    const reply = await waitForMessage(send, (message) => message.type === "outbox.query.result");
    expect(reply).toEqual({
      type: "outbox.query.result", id: "query-4", events: [{ event: EVENT }], incomplete: true
    });
    expect(mocks.query).toHaveBeenCalledWith([{ kinds: [1] }], {});

    const failing = makeRouter();
    failing.planRead.mockResolvedValueOnce({ relays: ["wss://plan.example/"], source: "nip65" });
    failing.queryWithPlan.mockRejectedValueOnce(new Error("query exploded"));
    const failingService = createService(failing.router);
    const failingSend = vi.fn();
    failingService.handleMessage("window-1", { type: "outbox.query", id: "query-5", filters: [{ kinds: [1] }] } as never, failingSend);
    const failingReply = await waitForMessage(failingSend, (message) => message.type === "outbox.query.result");
    expect(failingReply).toEqual({
      type: "outbox.query.result", id: "query-5", error: "query exploded", events: []
    });
  });
});

describe("outbox subscriptions", () => {
  it("rejects missing ids, invalid filters, and disallowed relays", () => {
    const mocks = makeRouter();
    const service = createService(mocks.router);
    const send = vi.fn();
    service.handleMessage("window-1", { type: "outbox.subscribe", filters: [{ kinds: [1] }] } as never, send);
    expect(send).not.toHaveBeenCalled();
    service.handleMessage("window-1", { type: "outbox.subscribe", subId: "bad", filters: [] } as never, send);
    expect(send).toHaveBeenCalledWith({ type: "outbox.closed", subId: "bad", reason: "invalid filter" });
    send.mockClear();
    service.handleMessage("window-1", {
      type: "outbox.subscribe", subId: "denied", filters: [{ kinds: [1] }], options: { relays: ["wss://10.0.0.1/"] }
    } as never, send);
    expect(send).toHaveBeenCalledWith({ type: "outbox.closed", subId: "denied", reason: "policy denied" });
    expect(mocks.planRead).not.toHaveBeenCalled();
  });

  it("streams decrypted events in order and sends a reasoned close", async () => {
    const mocks = makeRouter();
    mocks.planRead.mockResolvedValueOnce({
      relays: ["wss://plan.example/"],
      missingAuthors: [AUTHOR],
      source: "nip65"
    });
    const captured = captureSubscription(() => ({ close: vi.fn() }));
    mocks.subscribeWithPlan.mockImplementationOnce(captured.implementation);
    const dropped = { ...EVENT, id: "77".repeat(32) };
    const service = createService(mocks.router, {
      decryptEvent: async (event) => event.id === dropped.id ? null : event
    });
    const send = vi.fn();
    service.handleMessage("window-1", {
      type: "outbox.subscribe",
      subId: "sub-1",
      filters: [{ kinds: [1], "#p": [TAG_AUTHOR] }],
      options: { relays: ["WSS://Explicit.Example:443/"] }
    } as never, send);
    await vi.waitFor(() => expect(mocks.subscribeWithPlan).toHaveBeenCalledOnce());
    expect(mocks.planRead).toHaveBeenCalledWith(
      [{ kinds: [1], "#p": [TAG_AUTHOR] }],
      { authors: [TAG_AUTHOR], relays: ["wss://explicit.example/"] }
    );
    expect(mocks.subscribeWithPlan.mock.calls[0]?.[1]).toEqual({
      relays: ["wss://plan.example/", FALLBACK_READ],
      missingAuthors: [AUTHOR],
      source: "nip65"
    });
    captured.sink.event({ event: EVENT });
    captured.sink.event({ event: dropped });
    const eventMessage = await waitForMessage(send, (message) => message.type === "outbox.event");
    expect(eventMessage).toEqual({ type: "outbox.event", subId: "sub-1", result: { event: EVENT } });
    captured.sink.closed("engine closed");
    const closed = await waitForMessage(send, (message) => message.type === "outbox.closed");
    expect(closed).toEqual({ type: "outbox.closed", subId: "sub-1", reason: "engine closed" });
    expect(sent(send).filter((message) => message.type === "outbox.event")).toHaveLength(1);
    expect(mocks.subscribeWithPlan.mock.calls[0]?.[2]).toBe(captured.sink);
  });

  it("closes subscriptions on client close, window destruction, revocation, and unregistration", async () => {
    const mocks = makeRouter();
    const handles: Record<string, Array<{ close: ReturnType<typeof vi.fn> }>> = {};
    let currentWindow = "";
    mocks.subscribeWithPlan.mockImplementation((...args: unknown[]) => {
      const handle = { close: vi.fn() };
      handles[currentWindow] = [...(handles[currentWindow] ?? []), handle];
      return handle;
    });
    const service = createService(mocks.router);
    const send = vi.fn();
    currentWindow = "window-1";
    service.handleMessage("window-1", { type: "outbox.subscribe", subId: "s1", filters: [{ kinds: [1] }] } as never, send);
    await vi.waitFor(() => expect(handles["window-1"]).toHaveLength(1));
    service.handleMessage("window-1", { type: "outbox.subscribe", subId: "s2", filters: [{ kinds: [1] }] } as never, send);
    await vi.waitFor(() => expect(handles["window-1"]).toHaveLength(2));
    currentWindow = "window-2";
    service.handleMessage("window-2", { type: "outbox.subscribe", subId: "s3", filters: [{ kinds: [1] }] } as never, send);
    await vi.waitFor(() => expect(handles["window-2"]).toHaveLength(1));
    service.handleMessage("window-1", { type: "outbox.close", subId: "s1" } as never, send);
    expect(handles["window-1"]![0]!.close).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledWith({ type: "outbox.closed", subId: "s1" });
    service.handleMessage("window-1", { type: "outbox.close" } as never, send);
    service.onWindowDestroyed?.("window-1");
    expect(handles["window-1"]![1]!.close).toHaveBeenCalledOnce();
    expect(handles["window-2"]![0]!.close).not.toHaveBeenCalled();
    service.onPermissionRevoked?.("window-2");
    expect(handles["window-2"]![0]!.close).toHaveBeenCalledOnce();
    currentWindow = "window-3";
    service.handleMessage("window-3", { type: "outbox.subscribe", subId: "s4", filters: [{ kinds: [1] }] } as never, send);
    await vi.waitFor(() => expect(mocks.subscribeWithPlan).toHaveBeenCalledTimes(4));
    await vi.waitFor(() => expect(handles["window-3"]).toHaveLength(1));
    service.onUnregistered?.();
    expect(handles["window-3"]![0]!.close).toHaveBeenCalledOnce();
  });

  it("replaces an existing subscription with the same window id and reports subscription failures", async () => {
    const mocks = makeRouter();
    const closes: Array<ReturnType<typeof vi.fn>> = [];
    mocks.subscribeWithPlan.mockImplementation(() => {
      const close = vi.fn();
      closes.push(close);
      return { close };
    });
    const service = createService(mocks.router);
    const send = vi.fn();
    service.handleMessage("window-1", { type: "outbox.subscribe", subId: "same", filters: [{ kinds: [1] }] } as never, send);
    await vi.waitFor(() => expect(closes).toHaveLength(1));
    service.handleMessage("window-1", { type: "outbox.subscribe", subId: "same", filters: [{ kinds: [1] }] } as never, send);
    expect(closes[0]).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(closes).toHaveLength(2));

    const failing = makeRouter();
    failing.planRead.mockResolvedValueOnce({ relays: ["wss://plan.example/"], source: "nip65" });
    failing.subscribeWithPlan.mockImplementationOnce(() => { throw new Error("subscribe exploded"); });
    const failingService = createService(failing.router);
    const failingSend = vi.fn();
    failingService.handleMessage("window-1", { type: "outbox.subscribe", subId: "broken", filters: [{ kinds: [1] }] } as never, failingSend);
    const closed = await waitForMessage(failingSend, (message) => message.type === "outbox.closed");
    expect(closed).toEqual({ type: "outbox.closed", subId: "broken", reason: "subscribe exploded" });
  });

  it("uses direct subscribe when combining planners is unavailable", async () => {
    const mocks = makeRouter();
    Object.assign(mocks.router as object, { planRead: undefined, subscribeWithPlan: undefined });
    const captured = captureSubscription(() => ({ close: vi.fn() }));
    mocks.subscribe.mockImplementationOnce(captured.implementation);
    const service = createService(mocks.router);
    const send = vi.fn();
    service.handleMessage("window-1", {
      type: "outbox.subscribe", subId: "plain", filters: [{ kinds: [1] }], options: { authors: [AUTHOR] }
    } as never, send);
    await vi.waitFor(() => expect(mocks.subscribe).toHaveBeenCalledOnce());
    expect(mocks.subscribe.mock.calls[0]?.slice(0, 2)).toEqual([
      [{ kinds: [1] }],
      { authors: [AUTHOR] }
    ]);
    captured.sink.event({ event: EVENT });
    expect(await waitForMessage(send, (message) => message.type === "outbox.event")).toMatchObject({ subId: "plain" });
  });
});

describe("outbox publish", () => {
  it("refuses ciphertext-looking publish content before planning or consent", async () => {
    const mocks = makeRouter();
    const requestPublishConsent = vi.fn(async () => true);
    const service = createService(mocks.router, { requestPublishConsent });
    const send = vi.fn();
    service.handleMessage("window-1", {
      type: "outbox.publish",
      id: "pub-cipher",
      event: { kind: 1, created_at: 1, content: "Zm9v?iv=YmFy", tags: [] },
      options: { relays: ["wss://relay.example/"] }
    } as never, send);
    expect(send).toHaveBeenCalledWith({
      type: "outbox.publish.result",
      id: "pub-cipher",
      error: "blocked: ciphertext from napplet",
      ok: false
    });
    expect(requestPublishConsent).not.toHaveBeenCalled();
    expect(mocks.planPublish).not.toHaveBeenCalled();
    expect(mocks.publishWithPlan).not.toHaveBeenCalled();
  });

  it("validates event input and explicit relays before planning", async () => {
    const mocks = makeRouter();
    const service = createService(mocks.router);
    const send = vi.fn();
    service.handleMessage("window-1", { type: "outbox.publish", id: "pub-1", event: null } as never, send);
    expect(send).toHaveBeenCalledWith({
      type: "outbox.publish.result", id: "pub-1", error: "invalid filter", ok: false
    });
    send.mockClear();
    service.handleMessage("window-1", {
      type: "outbox.publish",
      id: "pub-2",
      event: { kind: 1, created_at: 1, content: "x", tags: [] },
      options: { relays: ["ws://relay.example"] }
    } as never, send);
    expect(send).toHaveBeenCalledWith({
      type: "outbox.publish.result", id: "pub-2", error: "policy denied", ok: false
    });
    expect(mocks.planPublish).not.toHaveBeenCalled();
  });

  it("plans own write relays, normalizes options, requests consent before publish, and returns the result", async () => {
    const mocks = makeRouter();
    const order: string[] = [];
    mocks.publishWithPlan.mockImplementationOnce(async () => {
      order.push("publish");
      return { ok: true, event: EVENT, eventId: EVENT.id, relays: { "wss://own.example/": true } };
    });
    const requestPublishConsent = vi.fn(async (context: { relays: readonly string[]; requiredRelays: readonly string[]; author?: string; options?: unknown }) => {
      order.push("consent");
      expect(context.author).toBe(AUTHOR);
      expect(context.relays).toEqual(["wss://own.example/", "wss://base.example/"]);
      expect(context.requiredRelays).toEqual(["wss://own.example/", "wss://required.example/"]);
      expect(context.options).toEqual({ relays: ["wss://explicit.example/"] });
      return true;
    });
    const service = createService(mocks.router, { requestPublishConsent });
    const send = vi.fn();
    service.handleMessage("window-1", {
      type: "outbox.publish",
      id: "pub-3",
      event: { kind: 1, created_at: 1, content: "x", tags: [] },
      options: { relays: ["WSS://Explicit.Example:443/"] }
    } as never, send);
    const reply = await waitForMessage(send, (message) => message.type === "outbox.publish.result");
    expect(mocks.planPublish).toHaveBeenCalledWith({ relays: ["wss://explicit.example/"], toOutbox: false });
    expect(mocks.resolveRelays).toHaveBeenCalledWith({ pubkey: AUTHOR, direction: "read" });
    expect(mocks.publishWithPlan).toHaveBeenCalledWith(
      { kind: 1, created_at: 1, content: "x", tags: [] },
      expect.objectContaining({
        relays: ["wss://own.example/", "wss://base.example/"],
        requiredRelays: ["wss://own.example/", "wss://required.example/"]
      })
    );
    expect(order).toEqual(["consent", "publish"]);
    expect(reply).toEqual({
      type: "outbox.publish.result",
      id: "pub-3",
      ok: true,
      event: EVENT,
      eventId: EVENT.id,
      relays: { "wss://own.example/": true }
    });
  });

  it("merges own NIP-65 or cached write targets and falls back to configured write relays", async () => {
    const mocks = makeRouter();
    const publishEvent = { kind: 1, created_at: 1, content: "x", tags: [] };
    mocks.planPublish.mockResolvedValueOnce({
      relays: ["wss://base.example/"],
      requiredRelays: ["wss://required.example/"],
      source: "nip65",
      author: AUTHOR
    });
    mocks.resolveRelays.mockResolvedValueOnce({ relays: ["wss://own.example/"], source: "nip65" });
    const service = createService(mocks.router);
    const send = vi.fn();
    service.handleMessage("window-1", { type: "outbox.publish", id: "pub-4", event: publishEvent } as never, send);
    await waitForMessage(send, (message) => message.type === "outbox.publish.result");
    expect(mocks.planPublish).toHaveBeenCalledWith({ toOutbox: false });
    expect(mocks.resolveRelays).toHaveBeenCalledWith({ pubkey: AUTHOR, direction: "read" });
    expect(mocks.publishWithPlan.mock.calls[0]?.[1]).toMatchObject({
      relays: ["wss://own.example/", "wss://base.example/"],
      requiredRelays: ["wss://own.example/", "wss://required.example/"],
      source: "nip65"
    });

    const cached = makeRouter();
    cached.planPublish.mockResolvedValueOnce({ relays: ["wss://base.example/"], source: "nip65", author: AUTHOR });
    cached.resolveRelays.mockResolvedValueOnce({ relays: ["wss://cached.example/"], source: "cache" });
    const cachedService = createService(cached.router);
    cachedService.handleMessage("window-1", { type: "outbox.publish", id: "pub-5", event: publishEvent } as never, vi.fn());
    await vi.waitFor(() => expect(cached.publishWithPlan).toHaveBeenCalledOnce());
    expect(cached.publishWithPlan.mock.calls[0]?.[1]).toMatchObject({
      relays: ["wss://cached.example/", "wss://base.example/"],
      requiredRelays: ["wss://cached.example/"]
    });

    const fallback = makeRouter();
    fallback.planPublish.mockResolvedValueOnce({ relays: ["wss://base.example/"], source: "policy", author: AUTHOR });
    fallback.resolveRelays.mockResolvedValueOnce({ relays: ["wss://stale.example/"], source: "fallback" });
    const fallbackService = createService(fallback.router);
    fallbackService.handleMessage("window-1", { type: "outbox.publish", id: "pub-6", event: publishEvent } as never, vi.fn());
    await vi.waitFor(() => expect(fallback.publishWithPlan).toHaveBeenCalledOnce());
    expect(fallback.publishWithPlan.mock.calls[0]?.[1]).toMatchObject({
      relays: [FALLBACK_WRITE, "wss://base.example/"],
      requiredRelays: [FALLBACK_WRITE]
    });
  });

  it("rejects publishes without an author or usable own write relays", async () => {
    const noAuthor = makeRouter();
    noAuthor.planPublish.mockResolvedValueOnce({ relays: ["wss://base.example/"], source: "nip65" });
    const service = createService(noAuthor.router);
    const send = vi.fn();
    service.handleMessage("window-1", { type: "outbox.publish", id: "pub-7", event: { kind: 1 } } as never, send);
    await waitForMessage(send, (message) => message.type === "outbox.publish.result");
    expect(send).toHaveBeenCalledWith({
      type: "outbox.publish.result", id: "pub-7", error: "publish denied", ok: false
    });
    expect(noAuthor.resolveRelays).not.toHaveBeenCalled();

    const noRelays = makeRouter();
    noRelays.planPublish.mockResolvedValueOnce({ relays: ["wss://base.example/"], source: "nip65", author: AUTHOR });
    noRelays.resolveRelays.mockResolvedValueOnce({ relays: [], source: "fallback" });
    const noRelaysService = createService(noRelays.router, {
      fallbackWriteRelays: [],
      fallbackReadRelays: []
    });
    const noRelaysSend = vi.fn();
    noRelaysService.handleMessage("window-1", { type: "outbox.publish", id: "pub-8", event: { kind: 1 } } as never, noRelaysSend);
    await waitForMessage(noRelaysSend, (message) => message.type === "outbox.publish.result");
    expect(noRelaysSend).toHaveBeenCalledWith({
      type: "outbox.publish.result", id: "pub-8", error: "relay list unavailable", ok: false
    });
  });

  it("denies publish when consent is withheld, throws, or is absent", async () => {
    const publishEvent = { kind: 1, created_at: 1, content: "x", tags: [] };
    for (const [label, consent] of [
      ["denied", vi.fn(async () => false)],
      ["throws", vi.fn(async () => { throw new Error("prompt failure"); })],
      ["absent", undefined]
    ] as const) {
      const mocks = makeRouter();
      const options: Partial<ShellOutboxServiceOptions> = consent === undefined ? {} : { requestPublishConsent: consent };
      const service = createService(mocks.router, options);
      const send = vi.fn();
      service.handleMessage("window-1", { type: "outbox.publish", id: "consent-" + label, event: publishEvent } as never, send);
      const reply = await waitForMessage(send, (message) => message.type === "outbox.publish.result");
      if (consent === undefined) {
        expect(mocks.publishWithPlan).toHaveBeenCalledOnce();
        expect(reply).toMatchObject({ ok: true });
      } else {
        expect(reply).toEqual({
          type: "outbox.publish.result", id: "consent-" + label, error: "publish denied", ok: false
        });
        expect(mocks.publishWithPlan).not.toHaveBeenCalled();
      }
    }
  });

  it("normalizes publish failures and planning errors", async () => {
    const publishEvent = { kind: 1, created_at: 1, content: "x", tags: [] };
    for (const [thrown, expected] of [
      ["policy denied", "policy denied"],
      ["publish denied", "publish denied"],
      ["relay list unavailable", "relay list unavailable"],
      ["socket closed", "publish failed"]
    ] as const) {
      const mocks = makeRouter();
      mocks.publishWithPlan.mockRejectedValueOnce(new Error(thrown));
      const service = createService(mocks.router);
      const send = vi.fn();
      service.handleMessage("window-1", { type: "outbox.publish", id: "fail", event: publishEvent } as never, send);
      const reply = await waitForMessage(send, (message) => message.type === "outbox.publish.result");
      expect(reply, thrown).toEqual({ type: "outbox.publish.result", id: "fail", error: expected, ok: false });
    }
    const failingPlan = makeRouter();
    failingPlan.planPublish.mockRejectedValueOnce(new Error("planner down"));
    const service = createService(failingPlan.router);
    const send = vi.fn();
    service.handleMessage("window-1", { type: "outbox.publish", id: "plan-fail", event: publishEvent } as never, send);
    const reply = await waitForMessage(send, (message) => message.type === "outbox.publish.result");
    expect(reply).toEqual({
      type: "outbox.publish.result", id: "plan-fail", error: "planner down", ok: false
    });
    expect(failingPlan.publishWithPlan).not.toHaveBeenCalled();
  });

  it("passes failed publish results through with normalized fields", async () => {
    const mocks = makeRouter();
    mocks.publishWithPlan.mockResolvedValueOnce({
      ok: false,
      error: "relay rejected",
      relays: { "wss://one.example/": false }
    });
    const service = createService(mocks.router);
    const send = vi.fn();
    service.handleMessage("window-1", {
      type: "outbox.publish", id: "partial", event: { kind: 1, created_at: 1, content: "x", tags: [] }
    } as never, send);
    const reply = await waitForMessage(send, (message) => message.type === "outbox.publish.result");
    expect(reply).toEqual({
      type: "outbox.publish.result",
      id: "partial",
      ok: false,
      error: "relay rejected",
      relays: { "wss://one.example/": false }
    });
  });
});

describe("outbox resolveRelays", () => {
  it("sanitizes targets and forwards relay plans without internal partial flags", async () => {
    const mocks = makeRouter();
    mocks.resolveRelays.mockResolvedValueOnce({
      relays: ["wss://read.example/", "wss://write.example/"],
      source: "cache",
      missingAuthors: [AUTHOR],
      requiredRelays: ["wss://write.example/"],
      partial: true
    });
    const service = createService(mocks.router);
    const send = vi.fn();
    service.handleMessage("window-1", {
      type: "outbox.resolveRelays",
      id: "resolve-1",
      target: { authors: [AUTHOR, 9, TAG_AUTHOR], pubkey: OTHER_AUTHOR, direction: "write", ignored: true }
    } as never, send);
    const reply = await waitForMessage(send, (message) => message.type === "outbox.resolveRelays.result");
    expect(mocks.resolveRelays).toHaveBeenCalledWith({
      authors: [AUTHOR, TAG_AUTHOR],
      pubkey: OTHER_AUTHOR,
      direction: "write"
    });
    expect(reply).toEqual({
      type: "outbox.resolveRelays.result",
      id: "resolve-1",
      plan: {
        relays: ["wss://read.example/", "wss://write.example/"],
        source: "cache",
        missingAuthors: [AUTHOR],
        requiredRelays: ["wss://write.example/"]
      }
    });
  });

  it("rejects malformed targets and maps resolver failures", async () => {
    const mocks = makeRouter();
    const service = createService(mocks.router);
    const send = vi.fn();
    service.handleMessage("window-1", { type: "outbox.resolveRelays", id: "resolve-bad", target: "bad" } as never, send);
    expect(send).toHaveBeenCalledWith({
      type: "outbox.resolveRelays.result", id: "resolve-bad", error: "invalid filter"
    });
    expect(mocks.resolveRelays).not.toHaveBeenCalled();
    send.mockClear();
    mocks.resolveRelays.mockRejectedValueOnce(new Error("no relays"));
    service.handleMessage("window-1", { type: "outbox.resolveRelays", id: "resolve-fail", target: { pubkey: AUTHOR } } as never, send);
    const reply = await waitForMessage(send, (message) => message.type === "outbox.resolveRelays.result");
    expect(reply).toEqual({ type: "outbox.resolveRelays.result", id: "resolve-fail", error: "no relays" });
    expect(mocks.resolveRelays).toHaveBeenCalledWith({ pubkey: AUTHOR });
  });

  it("ignores unknown message types and exposes the outbox descriptor", () => {
    const mocks = makeRouter();
    const service = createService(mocks.router);
    expect(service.descriptor).toMatchObject({
      name: "outbox",
      version: "1.0.0"
    });
    const send = vi.fn();
    service.handleMessage("window-1", { type: "outbox.unknown", id: "x" } as never, send);
    expect(send).not.toHaveBeenCalled();
  });
});
