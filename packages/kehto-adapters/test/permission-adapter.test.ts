import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createPermissionPrincipal,
  createPlatformPermissionAdapter,
  INC_CHANNEL_OPEN_LIMIT,
  INC_CHANNEL_OPEN_WINDOW_MS
} from "../src/index.js";

const PUBKEY = "b".repeat(64);
const EVENT_ID = "c".repeat(64);
const HASH = "a".repeat(64);

afterEach(() => {
  vi.useRealTimers();
});

describe("platform permission principal", () => {
  it("derives verified NIP-5D catalog identities for remote manifests", () => {
    expect(createPermissionPrincipal({
      kind: 35129, catalogId: "remote-named", artifactHash: HASH, provenanceType: "remote", pubkey: PUBKEY, dTag: "notes"
    })).toEqual({ kind: "verified", manifestKey: `nip5d:35129:${PUBKEY}:notes`, artifactHash: HASH });
    expect(createPermissionPrincipal({
      kind: 15129, catalogId: "remote-root", artifactHash: HASH, provenanceType: "remote", pubkey: PUBKEY
    })).toEqual({ kind: "verified", manifestKey: `nip5d:15129:${PUBKEY}`, artifactHash: HASH });
    expect(createPermissionPrincipal({
      kind: 5129, catalogId: "remote-snapshot", artifactHash: HASH, provenanceType: "remote", eventId: EVENT_ID
    })).toEqual({ kind: "verified", manifestKey: `nip5d:5129:${EVENT_ID}`, artifactHash: HASH });
  });

  it("isolates local templates under a development principal", () => {
    expect(createPermissionPrincipal({
      kind: 35129, catalogId: "local-notes", artifactHash: HASH, provenanceType: "local"
    })).toEqual({ kind: "development", target: "local:local-notes", artifactHash: HASH });
  });

  it("rejects malformed remote identities and artifact hashes", () => {
    expect(() => createPermissionPrincipal({
      kind: 35129, catalogId: "bad-hash", artifactHash: "ABC", provenanceType: "local"
    })).toThrow("Invalid permission artifact identity");
    expect(() => createPermissionPrincipal({
      kind: 35129, catalogId: "no-dtag", artifactHash: HASH, provenanceType: "remote", pubkey: PUBKEY
    })).toThrow();
    expect(() => createPermissionPrincipal({
      kind: 35129, catalogId: "upper-pubkey", artifactHash: HASH, provenanceType: "remote", pubkey: PUBKEY.toUpperCase(), dTag: "notes"
    })).toThrow();
    expect(() => createPermissionPrincipal({
      kind: 15129, catalogId: "missing-pubkey", artifactHash: HASH, provenanceType: "remote"
    })).toThrow();
    expect(() => createPermissionPrincipal({
      kind: 5129, catalogId: "bad-event", artifactHash: HASH, provenanceType: "remote", eventId: "not-an-event"
    })).toThrow();
    expect(() => createPermissionPrincipal({
      kind: 1, catalogId: "unknown-kind", artifactHash: HASH, provenanceType: "remote", pubkey: PUBKEY, dTag: "notes"
    })).toThrow("Unsupported remote napplet permission identity kind");
  });
});

describe("platform permission adapter", () => {
  it("allows already shell-mediated interfaces without persistence", () => {
    const adapter = createPlatformPermissionAdapter();
    expect(adapter.defaultDecision?.({} as never, [] as never)).toBe("allow");
    expect(adapter.now()).toBeTypeOf("number");
    expect("persistence" in adapter).toBe(false);
  });

  it("creates abortable cancellations and cancellable schedules", () => {
    vi.useFakeTimers();
    const adapter = createPlatformPermissionAdapter();
    const cancellation = adapter.createCancellation();
    expect(cancellation.signal.aborted).toBe(false);
    cancellation.abort();
    expect(cancellation.signal.aborted).toBe(true);

    const cancelled = vi.fn();
    const cancel = adapter.schedule(cancelled, 100);
    cancel();
    vi.advanceTimersByTime(100);
    expect(cancelled).not.toHaveBeenCalled();

    const fired = vi.fn();
    const cancelFired = adapter.schedule(fired, 100);
    vi.advanceTimersByTime(99);
    expect(fired).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(fired).toHaveBeenCalledOnce();
    cancelFired();
  });

  it("rate-limits INC channel opens per subject lifecycle and retires counters", () => {
    let now = 1_000;
    const adapter = createPlatformPermissionAdapter({ now: () => now });
    const limiter = adapter.rateLimiter;
    expect(limiter).toBeDefined();
    const observation = (operation: string, lifecycle = "life-1", subject = "local:app") => ({
      subject, operation, lifecycle, elapsedSinceStartMs: 0, focused: true, now
    });
    expect(limiter!.evaluate(observation("config.get"))).toEqual({
      allowed: true, action: "flag", reason: "within-budget"
    });
    for (let index = 0; index < INC_CHANNEL_OPEN_LIMIT; index += 1) {
      expect(limiter!.evaluate(observation("inc.channel.open"))).toEqual({
        allowed: true, action: "flag", reason: "within-budget"
      });
      now += 1;
    }
    expect(limiter!.evaluate(observation("inc.channel.open"))).toEqual({
      allowed: false, action: "block", reason: "rate-exceeded"
    });
    expect(limiter!.evaluate(observation("inc.channel.open", "life-2"))).toEqual({
      allowed: true, action: "flag", reason: "within-budget"
    });
    now += INC_CHANNEL_OPEN_WINDOW_MS;
    expect(limiter!.evaluate(observation("inc.channel.open"))).toEqual({
      allowed: true, action: "flag", reason: "within-budget"
    });
    limiter!.retire("local:app", "life-1");
    expect(limiter!.evaluate(observation("inc.channel.open"))).toEqual({
      allowed: true, action: "flag", reason: "within-budget"
    });
  });
});
