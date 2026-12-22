import type { ApprovalSignal, RelayOperationPlan, RelayPlanningServiceHandler, ServiceHandler } from "@kehto/runtime";
import { describe, expect, it, vi } from "vitest";
import { limitServiceSubscriptions } from "../src/index.js";

describe("service subscription limits", () => {
  it("bounds each window and releases slots on close and destruction", () => {
    const handleMessage = vi.fn(); const onWindowDestroyed = vi.fn();
    const handler = { descriptor: { name: "relay", version: "1" }, handleMessage, onWindowDestroyed } as ServiceHandler;
    const limited = limitServiceSubscriptions(handler, { subscribe: "relay.subscribe", close: "relay.close", closed: "relay.closed" }, 2);
    const send = vi.fn();
    limited.handleMessage("window-1", { type: "relay.subscribe", subId: "one" } as never, send);
    limited.handleMessage("window-1", { type: "relay.subscribe", subId: "two" } as never, send);
    limited.handleMessage("window-1", { type: "relay.subscribe", subId: "three" } as never, send);
    expect(handleMessage).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenCalledWith({ type: "relay.closed", subId: "three", reason: "subscription-limit" });
    limited.handleMessage("window-1", { type: "relay.close", subId: "one" } as never, send);
    limited.handleMessage("window-1", { type: "relay.subscribe", subId: "three" } as never, send);
    expect(handleMessage).toHaveBeenCalledTimes(4);
    limited.onWindowDestroyed?.("window-1");
    limited.handleMessage("window-1", { type: "relay.subscribe", subId: "four" } as never, send);
    expect(onWindowDestroyed).toHaveBeenCalledWith("window-1");
    expect(handleMessage).toHaveBeenCalledTimes(5);
  });

  it("preserves relay planning and enforces limits through planned execution", async () => {
    const plan = Object.freeze({ operation: "subscribe", relayUrls: Object.freeze(["wss://relay.example/"]), localOnly: false }) as RelayOperationPlan;
    const planRelayOperation = vi.fn(() => plan);
    const planRelayOperationAsync = vi.fn(async () => plan);
    const sentClosed = vi.fn();
    const executeRelayOperation = vi.fn((_windowId: string, message: unknown, _plan: unknown, _signal: unknown, send: (response: unknown) => void) => {
      if ((message as { subId?: string }).subId === "three") send({ type: "relay.closed", subId: "three", reason: "test" });
    });
    const handleMessage = vi.fn();
    const onWindowDestroyed = vi.fn();
    const onPermissionRevoked = vi.fn();
    const onUnregistered = vi.fn();
    const base: RelayPlanningServiceHandler = {
      descriptor: { name: "relay", version: "1.0.0", description: "relay" },
      handleMessage,
      planRelayOperation,
      planRelayOperationAsync,
      executeRelayOperation,
      onWindowDestroyed,
      onPermissionRevoked,
      onUnregistered
    };
    const limited = limitServiceSubscriptions(base, { subscribe: "relay.subscribe", close: "relay.close", closed: "relay.closed" }, 2);
    const signal: ApprovalSignal = { aborted: false, addEventListener() {}, removeEventListener() {} };
    expect(limited.descriptor).toBe(base.descriptor);
    expect(limited.planRelayOperation("window-1", { type: "relay.subscribe", subId: "one" } as never)).toBe(plan);
    await expect(limited.planRelayOperationAsync!("window-1", { type: "relay.subscribe", subId: "one" } as never)).resolves.toBe(plan);
    expect(planRelayOperation).toHaveBeenCalledWith("window-1", { type: "relay.subscribe", subId: "one" });
    expect(planRelayOperationAsync).toHaveBeenCalledWith("window-1", { type: "relay.subscribe", subId: "one" });

    limited.executeRelayOperation("window-1", { type: "relay.subscribe", subId: "one" } as never, plan, signal, sentClosed);
    limited.executeRelayOperation("window-1", { type: "relay.subscribe", subId: "two" } as never, plan, signal, sentClosed);
    limited.executeRelayOperation("window-1", { type: "relay.subscribe", subId: "three" } as never, plan, signal, sentClosed);
    expect(executeRelayOperation).toHaveBeenCalledTimes(2);
    expect(sentClosed).toHaveBeenCalledWith({ type: "relay.closed", subId: "three", reason: "subscription-limit" });

    limited.handleMessage("window-1", { type: "relay.close", subId: "one" } as never, sentClosed);
    expect(handleMessage).toHaveBeenCalledWith("window-1", { type: "relay.close", subId: "one" }, expect.any(Function));

    limited.executeRelayOperation("window-1", { type: "relay.subscribe", subId: "three" } as never, plan, signal, sentClosed);
    expect(executeRelayOperation).toHaveBeenCalledTimes(3);
    expect(sentClosed).toHaveBeenCalledWith({ type: "relay.closed", subId: "three", reason: "test" });

    limited.executeRelayOperation("window-1", { type: "relay.subscribe", subId: "four" } as never, plan, signal, sentClosed);
    limited.executeRelayOperation("window-1", { type: "relay.subscribe", subId: "five" } as never, plan, signal, sentClosed);
    expect(executeRelayOperation).toHaveBeenCalledTimes(4);
    expect(sentClosed).toHaveBeenLastCalledWith({ type: "relay.closed", subId: "five", reason: "subscription-limit" });

    limited.onPermissionRevoked?.("window-1");
    expect(onPermissionRevoked).toHaveBeenCalledWith("window-1");
    limited.executeRelayOperation("window-1", { type: "relay.subscribe", subId: "five" } as never, plan, signal, sentClosed);
    expect(executeRelayOperation).toHaveBeenCalledTimes(5);

    limited.onWindowDestroyed?.("window-1");
    expect(onWindowDestroyed).toHaveBeenCalledWith("window-1");
    limited.executeRelayOperation("window-1", { type: "relay.subscribe", subId: "six" } as never, plan, signal, sentClosed);
    expect(executeRelayOperation).toHaveBeenCalledTimes(6);

    limited.onUnregistered?.();
    expect(onUnregistered).toHaveBeenCalledOnce();
  });

  it("bounds each window independently and releases a slot when execution fails", () => {
    const handleMessage = vi.fn();
    const handler = { descriptor: { name: "relay", version: "1" }, handleMessage } as ServiceHandler;
    const limited = limitServiceSubscriptions(handler, { subscribe: "relay.subscribe", close: "relay.close", closed: "relay.closed" }, 1);
    const send = vi.fn();
    limited.handleMessage("window-1", { type: "relay.subscribe", subId: "one" } as never, send);
    limited.handleMessage("window-2", { type: "relay.subscribe", subId: "one" } as never, send);
    expect(handleMessage).toHaveBeenCalledTimes(2);
    limited.handleMessage("window-1", { type: "relay.subscribe", subId: "two" } as never, send);
    expect(send).toHaveBeenLastCalledWith({ type: "relay.closed", subId: "two", reason: "subscription-limit" });

    const failingHandle = vi.fn().mockImplementationOnce(() => { throw new Error("boom"); });
    const failing = { descriptor: { name: "relay", version: "1" }, handleMessage: failingHandle } as ServiceHandler;
    const failingLimited = limitServiceSubscriptions(failing, { subscribe: "relay.subscribe", close: "relay.close", closed: "relay.closed" }, 1);
    expect(() => failingLimited.handleMessage("window-1", { type: "relay.subscribe", subId: "one" } as never, send)).toThrow("boom");
    failingLimited.handleMessage("window-1", { type: "relay.subscribe", subId: "two" } as never, send);
    expect(failingHandle).toHaveBeenCalledTimes(2);
  });
});
