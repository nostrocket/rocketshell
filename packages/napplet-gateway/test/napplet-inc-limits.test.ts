import { describe, expect, it } from "vitest";
import {
  NAP_INC_TOPIC_MAX_BYTES,
  exceedsIncTopicLimit,
  incTopicByteLength,
  shouldDropNappletMessage
} from "../src/index.js";

describe("NAP-INC topic limits", () => {
  it("measures UTF-8 bytes at the policy ceiling", () => {
    expect(NAP_INC_TOPIC_MAX_BYTES).toBe(1024);
    expect(incTopicByteLength("a".repeat(1024))).toBe(1024);
    expect(incTopicByteLength("é".repeat(512))).toBe(1024);
    expect(exceedsIncTopicLimit("a".repeat(1024))).toBe(false);
    expect(exceedsIncTopicLimit("a".repeat(1025))).toBe(true);
    expect(exceedsIncTopicLimit("é".repeat(513))).toBe(true);
    expect(exceedsIncTopicLimit(undefined)).toBe(false);
    expect(exceedsIncTopicLimit(42)).toBe(false);
  });

  it("drops only oversized inc.emit wire messages", () => {
    expect(shouldDropNappletMessage({ type: "inc.emit", topic: "a".repeat(1025) })).toBe(true);
    expect(shouldDropNappletMessage({ type: "inc.emit", topic: "a".repeat(1024) })).toBe(false);
    expect(shouldDropNappletMessage({ type: "inc.subscribe", topic: "a".repeat(1025) })).toBe(false);
    expect(shouldDropNappletMessage({ type: "inc.emit" })).toBe(false);
    expect(shouldDropNappletMessage(null)).toBe(false);
    expect(shouldDropNappletMessage("inc.emit")).toBe(false);
  });
});
