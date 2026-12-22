import type { ApprovalSignal, RelayOperationPlan, RelayPlanningServiceHandler, ServiceHandler } from "@kehto/runtime";
import { describe, expect, it, vi } from "vitest";
import { createRelayPolicy } from "@platform/nostr-engine";
import { guardRelayServiceHandler } from "../src/index.js";

function baseHandler(overrides: Partial<ServiceHandler> = {}): ServiceHandler {
  return {
    descriptor: { name: "relay", version: "1.0.0", description: "relay" },
    handleMessage: vi.fn(),
    ...overrides
  } as ServiceHandler;
}

describe("relay service guard", () => {
  it("rejects invalid or private explicit relay hints with a policy close", () => {
    const base = baseHandler();
    const guard = guardRelayServiceHandler(base, createRelayPolicy());
    const send = vi.fn();
    for (const [relay, label] of [
      ["ws://relay.example", "insecure"],
      ["wss://127.0.0.1/", "loopback"],
      ["wss://10.0.0.1/", "private"],
      ["", "empty"],
      [42, "number"]
    ] as const) {
      send.mockClear();
      guard.handleMessage("window-1", { type: "relay.subscribe", id: "1", subId: "s1", filters: [], relay } as never, send);
      expect(send, label).toHaveBeenCalledWith({ type: "relay.closed", subId: "s1", reason: "policy denied" });
    }
    expect(base.handleMessage).not.toHaveBeenCalled();
  });

  it("normalizes valid explicit relay hints before delegating", () => {
    const base = baseHandler();
    const guard = guardRelayServiceHandler(base, createRelayPolicy());
    const send = vi.fn();
    const filters = [{ kinds: [1] }];
    guard.handleMessage("window-1", {
      type: "relay.subscribe", id: "1", subId: "s1", filters, relay: "WSS://Relay.Example:443/?ignored=1"
    } as never, send);
    expect(base.handleMessage).toHaveBeenCalledWith(
      "window-1",
      { type: "relay.subscribe", id: "1", subId: "s1", filters, relay: "wss://relay.example/" },
      send
    );
  });

  it("leaves unscoped subscriptions unchanged", () => {
    const base = baseHandler();
    const guard = guardRelayServiceHandler(base, createRelayPolicy());
    const send = vi.fn();
    const message = { type: "relay.subscribe", id: "1", subId: "s1", filters: [{ kinds: [1] }] };
    guard.handleMessage("window-1", message as never, send);
    expect(base.handleMessage).toHaveBeenCalledWith("window-1", message, send);
  });

  it("strips non-spec relay fields from other relay operations", () => {
    const base = baseHandler();
    const guard = guardRelayServiceHandler(base, createRelayPolicy());
    const send = vi.fn();
    guard.handleMessage("window-1", {
      type: "relay.publish", id: "p1", relay: "wss://hidden.example/", event: { id: "event-1" }
    } as never, send);
    expect(base.handleMessage).toHaveBeenCalledWith(
      "window-1",
      { type: "relay.publish", id: "p1", event: { id: "event-1" } },
      send
    );
    guard.handleMessage("window-1", { type: "relay.close", id: "c1", subId: "s1", relay: "wss://hidden.example/" } as never, send);
    expect(base.handleMessage).toHaveBeenLastCalledWith("window-1", { type: "relay.close", id: "c1", subId: "s1" }, send);
  });

  it("preserves base handler metadata and lifecycle hooks", () => {
    const onWindowDestroyed = vi.fn();
    const base = baseHandler({ onWindowDestroyed });
    const guard = guardRelayServiceHandler(base, createRelayPolicy());
    expect(guard.descriptor).toBe(base.descriptor);
    guard.onWindowDestroyed?.("window-1");
    expect(onWindowDestroyed).toHaveBeenCalledWith("window-1");
  });

  it("validates explicit hints while planning and strips non-subscription relay fields", () => {
    const planRelayOperation = vi.fn((_windowId: string, message: { relay?: string }) => {
      const operation = message.relay === undefined ? "publish" : "subscribe";
      return Object.freeze({ operation, relayUrls: Object.freeze(message.relay ? [message.relay] : ["wss://write.example/"]), localOnly: false }) as RelayOperationPlan;
    });
    const executeRelayOperation = vi.fn();
    const base = {
      descriptor: { name: "relay", version: "1.0.0", description: "relay" },
      handleMessage: vi.fn(),
      planRelayOperation,
      executeRelayOperation
    } as RelayPlanningServiceHandler;
    const guard = guardRelayServiceHandler(base, createRelayPolicy());
    expect(() => guard.planRelayOperation("window-1", {
      type: "relay.subscribe", id: "1", subId: "s1", filters: [], relay: "ws://relay.example"
    } as never)).toThrow("invalid relay destination");
    expect(() => guard.planRelayOperation("window-1", {
      type: "relay.subscribe", id: "1", subId: "s1", filters: [], relay: "wss://127.0.0.1/"
    } as never)).toThrow("invalid relay destination");
    expect(() => guard.planRelayOperation("window-1", {
      type: "relay.subscribe", id: "1", subId: "s1", filters: [], relay: 7
    } as never)).toThrow("invalid relay destination");
    expect(planRelayOperation).not.toHaveBeenCalled();

    const plan = guard.planRelayOperation("window-1", {
      type: "relay.subscribe", id: "1", subId: "s1", filters: [], relay: "WSS://Relay.Example:443/?ignored=1"
    } as never);
    expect(planRelayOperation).toHaveBeenLastCalledWith("window-1", expect.objectContaining({ relay: "wss://relay.example/" }));
    expect(plan.relayUrls).toEqual(["wss://relay.example/"]);

    const publishPlan = guard.planRelayOperation("window-1", {
      type: "relay.publish", id: "p1", relay: "wss://hidden.example/", event: { id: "event-1" }
    } as never);
    expect(planRelayOperation).toHaveBeenLastCalledWith(
      "window-1",
      { type: "relay.publish", id: "p1", event: { id: "event-1" } }
    );
    expect(publishPlan.relayUrls).toEqual(["wss://write.example/"]);

    const queryPlan = guard.planRelayOperation("window-1", {
      type: "relay.query", id: "q1", relay: "wss://hidden.example/", filters: []
    } as never);
    expect(planRelayOperation).toHaveBeenLastCalledWith("window-1", { type: "relay.query", id: "q1", filters: [] });
    expect(queryPlan.relayUrls).toEqual(["wss://write.example/"]);

    const signal: ApprovalSignal = { aborted: false, addEventListener() {}, removeEventListener() {} };
    const send = vi.fn();
    guard.executeRelayOperation("window-1", {
      type: "relay.subscribe", id: "1", subId: "s1", filters: [], relay: "WSS://Relay.Example:443/"
    } as never, plan, signal, send);
    expect(executeRelayOperation).toHaveBeenLastCalledWith(
      "window-1",
      { type: "relay.subscribe", id: "1", subId: "s1", filters: [], relay: "wss://relay.example/" },
      plan,
      signal,
      send
    );
    guard.executeRelayOperation("window-1", {
      type: "relay.subscribe", id: "q1", subId: "__query__:q1", filters: [], relay: "wss://hidden.example/"
    } as never, queryPlan, signal, send);
    expect(executeRelayOperation).toHaveBeenLastCalledWith(
      "window-1",
      { type: "relay.subscribe", id: "q1", subId: "__query__:q1", filters: [] },
      queryPlan,
      signal,
      send
    );
  });

  it("preserves and guards the asynchronous planner", async () => {
    const planRelayOperationAsync = vi.fn(async (_windowId: string, message: { relay?: string }) => {
      if (message.relay === "wss://blocked.example/") throw new Error("invalid relay destination");
      return Object.freeze({ operation: "subscribe", relayUrls: Object.freeze(message.relay ? [message.relay] : []), localOnly: false }) as RelayOperationPlan;
    });
    const base = {
      descriptor: { name: "relay", version: "1.0.0", description: "relay" },
      handleMessage: vi.fn(),
      planRelayOperation: vi.fn(),
      planRelayOperationAsync,
      executeRelayOperation: vi.fn()
    } as RelayPlanningServiceHandler;
    const guard = guardRelayServiceHandler(base, createRelayPolicy());
    await expect(guard.planRelayOperationAsync!("window-1", {
      type: "relay.subscribe", id: "1", subId: "s1", filters: [], relay: "wss://127.0.0.1/"
    } as never)).rejects.toThrow("invalid relay destination");
    await expect(guard.planRelayOperationAsync!("window-1", {
      type: "relay.subscribe", id: "1", subId: "s1", filters: [], relay: "WSS://Relay.Example:443/"
    } as never)).resolves.toMatchObject({ relayUrls: ["wss://relay.example/"] });
    expect(planRelayOperationAsync).toHaveBeenLastCalledWith("window-1", expect.objectContaining({ relay: "wss://relay.example/" }));
  });
});
