import { describe, expect, it } from "vitest";
import { normalizeOutboundNappletMessage } from "../src/index.js";

describe("outbound napplet envelope normalization", () => {
  it("maps legacy relay.closed message fields onto the spec reason field", () => {
    expect(normalizeOutboundNappletMessage({ type: "relay.closed", subId: "s1", message: "overflow" }))
      .toEqual({ type: "relay.closed", subId: "s1", reason: "overflow" });
    expect(normalizeOutboundNappletMessage({ type: "relay.closed", subId: "s1", message: "" }))
      .toEqual({ type: "relay.closed", subId: "s1" });
    expect(normalizeOutboundNappletMessage({ type: "relay.closed", subId: "s1", message: 42 }))
      .toEqual({ type: "relay.closed", subId: "s1" });
  });

  it("preserves an existing reason field", () => {
    const message = { type: "relay.closed", subId: "s1", reason: "policy denied" };
    expect(normalizeOutboundNappletMessage(message)).toBe(message);
    const both = { type: "relay.closed", subId: "s1", reason: "kept", message: "legacy" };
    expect(normalizeOutboundNappletMessage(both)).toBe(both);
  });

  it("projects storage write results to the spec schema and reports failures", () => {
    expect(normalizeOutboundNappletMessage({ type: "storage.set.result", id: "1", ok: false }))
      .toEqual({ type: "storage.set.result", id: "1", error: "storage write failed" });
    expect(normalizeOutboundNappletMessage({ type: "storage.remove.result", id: "2", ok: false }))
      .toEqual({ type: "storage.remove.result", id: "2", error: "storage write failed" });
    expect(normalizeOutboundNappletMessage({ type: "storage.set.result", id: "1", ok: false, error: "quota exceeded" }))
      .toEqual({ type: "storage.set.result", id: "1", error: "quota exceeded" });
    expect(normalizeOutboundNappletMessage({ type: "storage.set.result", id: "1", ok: true }))
      .toEqual({ type: "storage.set.result", id: "1" });
    expect(normalizeOutboundNappletMessage({ type: "storage.remove.result", id: "2" }))
      .toEqual({ type: "storage.remove.result", id: "2" });
  });

  it("passes through unrelated and non-object values", () => {
    const config = { type: "config.values", values: {} };
    expect(normalizeOutboundNappletMessage(config)).toBe(config);
    expect(normalizeOutboundNappletMessage(null)).toBeNull();
    expect(normalizeOutboundNappletMessage("relay.closed")).toBe("relay.closed");
    const array = [{ type: "relay.closed", message: "x" }];
    expect(normalizeOutboundNappletMessage(array)).toBe(array);
  });
});
