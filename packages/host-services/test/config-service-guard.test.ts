import type { ServiceHandler } from "@kehto/runtime";
import { describe, expect, it, vi } from "vitest";
import { guardConfigServiceHandler } from "../src/index.js";

function baseHandler(overrides: Partial<ServiceHandler> = {}): ServiceHandler {
  return {
    descriptor: { name: "config", version: "1.0.0", description: "config" },
    handleMessage: () => {},
    ...overrides
  } as ServiceHandler;
}

describe("config service guard", () => {
  it("pushes config.schemaError before a rejected registerSchema result", () => {
    const send = vi.fn();
    const base = baseHandler({
      handleMessage: (_windowId, _message, reply) => {
        reply({ type: "config.registerSchema.result", id: "schema-1", ok: false, code: "schema-too-deep", error: "too deep" } as never);
      }
    });
    guardConfigServiceHandler(base).handleMessage("window-1", { type: "config.registerSchema", id: "schema-1", schema: {} } as never, send);
    expect(send.mock.calls.map(([message]) => message)).toEqual([
      { type: "config.schemaError", error: "too deep", code: "schema-too-deep" },
      { type: "config.registerSchema.result", id: "schema-1", ok: false, code: "schema-too-deep", error: "too deep" }
    ]);
  });

  it("does not push schemaError for successful schema registration", () => {
    const send = vi.fn();
    const base = baseHandler({
      handleMessage: (_windowId, _message, reply) => {
        reply({ type: "config.registerSchema.result", id: "schema-1", ok: true } as never);
      }
    });
    guardConfigServiceHandler(base).handleMessage("window-1", { type: "config.registerSchema", id: "schema-1", schema: {} } as never, send);
    expect(send).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledWith({ type: "config.registerSchema.result", id: "schema-1", ok: true });
  });

  it("turns a config.get schemaError into a correlated rejection while preserving the schema error", () => {
    const send = vi.fn();
    const base = baseHandler({
      handleMessage: (_windowId, _message, reply) => {
        reply({ type: "config.schemaError", code: "no-schema", error: "no schema registered" } as never);
      }
    });
    guardConfigServiceHandler(base).handleMessage("window-1", { type: "config.get", id: "get-1" } as never, send);
    expect(send.mock.calls.map(([message]) => message)).toEqual([
      { type: "config.schemaError", code: "no-schema", error: "no schema registered" },
      { type: "config.get.error", id: "get-1", error: "no schema registered", code: "no-schema" }
    ]);
  });

  it("uses fallback text and omits unknown codes for config.get failures", () => {
    const send = vi.fn();
    const base = baseHandler({
      handleMessage: (_windowId, _message, reply) => {
        reply({ type: "config.schemaError" } as never);
      }
    });
    guardConfigServiceHandler(base).handleMessage("window-1", { type: "config.get", id: "get-2" } as never, send);
    expect(send.mock.calls[1]?.[0]).toEqual({ type: "config.get.error", id: "get-2", error: "configuration unavailable" });
  });

  it("leaves normal config.get responses untouched", () => {
    const send = vi.fn();
    const base = baseHandler({
      handleMessage: (_windowId, _message, reply) => {
        reply({ type: "config.get.result", id: "get-1", values: { color: "red" } } as never);
      }
    });
    guardConfigServiceHandler(base).handleMessage("window-1", { type: "config.get", id: "get-1" } as never, send);
    expect(send).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledWith({ type: "config.get.result", id: "get-1", values: { color: "red" } });
  });

  it("ref-counts wire config subscribe and unsubscribe per window", () => {
    const send = vi.fn();
    const baseHandle = vi.fn();
    const guard = guardConfigServiceHandler(baseHandler({ handleMessage: baseHandle }));
    guard.handleMessage("window-1", { type: "config.unsubscribe", id: "unexpected" } as never, send);
    expect(baseHandle).not.toHaveBeenCalled();
    guard.handleMessage("window-1", { type: "config.subscribe", id: "sub-1" } as never, send);
    guard.handleMessage("window-1", { type: "config.subscribe", id: "sub-2" } as never, send);
    expect(baseHandle).toHaveBeenCalledTimes(1);
    guard.handleMessage("window-1", { type: "config.unsubscribe", id: "close-1" } as never, send);
    expect(baseHandle).toHaveBeenCalledTimes(1);
    guard.handleMessage("window-1", { type: "config.unsubscribe", id: "close-2" } as never, send);
    expect(baseHandle).toHaveBeenCalledTimes(2);
    expect(baseHandle.mock.calls[1]?.[1]).toEqual({ type: "config.unsubscribe", id: "close-2" });
    guard.handleMessage("window-2", { type: "config.subscribe", id: "other" } as never, send);
    expect(baseHandle).toHaveBeenCalledTimes(3);
    guard.handleMessage("window-1", { type: "config.unsubscribe", id: "extra" } as never, send);
    expect(baseHandle).toHaveBeenCalledTimes(3);
  });

  it("resets subscription ref-counts on window destruction and permission revocation", () => {
    const baseHandle = vi.fn();
    const baseDestroyed = vi.fn();
    const baseRevoked = vi.fn();
    const guard = guardConfigServiceHandler(baseHandler({
      handleMessage: baseHandle,
      onWindowDestroyed: baseDestroyed,
      onPermissionRevoked: baseRevoked
    }));
    guard.handleMessage("window-1", { type: "config.subscribe", id: "s1" } as never, vi.fn());
    guard.onWindowDestroyed?.("window-1");
    expect(baseDestroyed).toHaveBeenCalledWith("window-1");
    guard.handleMessage("window-1", { type: "config.unsubscribe", id: "u1" } as never, vi.fn());
    expect(baseHandle).toHaveBeenCalledTimes(1);
    guard.handleMessage("window-1", { type: "config.subscribe", id: "s2" } as never, vi.fn());
    guard.onPermissionRevoked?.("window-1");
    expect(baseRevoked).toHaveBeenCalledWith("window-1");
    guard.handleMessage("window-1", { type: "config.unsubscribe", id: "u2" } as never, vi.fn());
    expect(baseHandle).toHaveBeenCalledTimes(2);
  });

  it("forwards only the section option to config.openSettings", () => {
    const received: unknown[] = [];
    const base = baseHandler({
      handleMessage: (_windowId, message) => { received.push(message); }
    });
    const guard = guardConfigServiceHandler(base);
    const send = vi.fn();
    guard.handleMessage("window-1", { type: "config.openSettings", section: "repo", options: { section: "ignored" }, extra: true } as never, send);
    guard.handleMessage("window-1", { type: "config.openSettings", options: { section: "profile", token: "secret" } } as never, send);
    guard.handleMessage("window-1", { type: "config.openSettings", options: { section: "" } } as never, send);
    guard.handleMessage("window-1", { type: "config.openSettings", id: "legacy" } as never, send);
    expect(received).toEqual([
      { type: "config.openSettings", section: "repo" },
      { type: "config.openSettings", section: "profile" },
      { type: "config.openSettings", section: "" },
      { type: "config.openSettings" }
    ]);
  });

  it("passes through unrelated messages and preserves handler fields", () => {
    const base = baseHandler({ handleMessage: vi.fn() });
    const guard = guardConfigServiceHandler(base);
    expect(guard.descriptor).toBe(base.descriptor);
    const send = vi.fn();
    guard.handleMessage("window-1", { type: "config.schema.get", id: "x" } as never, send);
    expect(base.handleMessage).toHaveBeenCalledWith("window-1", { type: "config.schema.get", id: "x" }, send);
  });
});
