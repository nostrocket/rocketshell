import type { EventTemplate, NostrEvent } from "applesauce-core/helpers/event";
import { BehaviorSubject, Subject } from "rxjs";
import { describe, expect, it, vi } from "vitest";
import { createRelayAuthenticator, type AccountController } from "../src/index.js";
import { createPlatformTelemetry } from "@project/platform-nap-contract";

const createRelay = (url: string, challenge: string | null = null) => {
  const challenge$ = new BehaviorSubject<string | null>(challenge);
  const close = vi.fn();
  const authenticate = vi.fn(async () => ({ from: url, ok: true, message: "authenticated" }));
  return {
    url, challenge$, close, authenticate,
    connected$: new BehaviorSubject(false),
    attempts$: new BehaviorSubject(0),
    get challenge() { return challenge$.value; }
  };
};

const createPool = (initial: ReturnType<typeof createRelay>[] = []) => {
  const remove = vi.fn((relay: ReturnType<typeof createRelay>) => { relays.delete(relay.url); });
  const relays = new Map(initial.map((relay) => [relay.url, relay]));
  const pool = { relays, add$: new Subject<ReturnType<typeof createRelay>>(), remove };
  return pool;
};

describe("relay challenge handling", () => {
  it("disconnects a challenged relay once and never asks for a signature", async () => {
    const relay = createRelay("wss://relay.example/");
    const pool = createPool();
    const sign = vi.fn(async (_template: EventTemplate) => ({ id: "signed" }) as NostrEvent);
    const accounts = { manager: { active: {}, active$: new BehaviorSubject({}) }, generation: 0, sign } as unknown as AccountController;
    const telemetry = createPlatformTelemetry();
    const authenticator = createRelayAuthenticator(pool as never, accounts, undefined, telemetry);
    pool.add$.next(relay);
    relay.challenge$.next("challenge-1"); relay.challenge$.next("challenge-1");
    expect(pool.remove).toHaveBeenCalledOnce();
    expect(pool.remove).toHaveBeenCalledWith(relay, false);
    expect(relay.close).toHaveBeenCalledOnce();
    expect(relay.authenticate).not.toHaveBeenCalled();
    expect(sign).not.toHaveBeenCalled();
    expect(telemetry.snapshot()).not.toContainEqual(expect.objectContaining({ name: "relay.authentication" }));
    authenticator.close(); relay.challenge$.next("challenge-2");
    expect(pool.remove).toHaveBeenCalledOnce();
    expect(relay.close).toHaveBeenCalledOnce();
  });

  it("disconnects an already challenged relay when first watched while signed out", () => {
    const relay = createRelay("wss://relay.example/", "challenge");
    const pool = createPool([relay]);
    const sign = vi.fn(async () => ({ id: "signed" }));
    const accounts = { manager: { active: undefined, active$: new BehaviorSubject(undefined) }, generation: 0, sign } as unknown as AccountController;
    const authenticator = createRelayAuthenticator(pool as never, accounts);
    expect(pool.remove).toHaveBeenCalledWith(relay, false);
    expect(relay.close).toHaveBeenCalledOnce();
    expect(relay.authenticate).not.toHaveBeenCalled();
    expect(sign).not.toHaveBeenCalled();
    authenticator.close();
  });
});
