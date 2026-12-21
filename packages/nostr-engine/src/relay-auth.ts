import type { Relay, RelayPool } from "applesauce-relay";
import { NOOP_TELEMETRY, type PlatformTelemetry } from "@project/platform-nap-contract";
import { distinctUntilChanged, filter, Subscription } from "rxjs";
import type { AccountController } from "./accounts.js";

export interface RelayAuthenticator { close(): void }

/**
 * Watches relay AUTH challenges. A relay that asks for NIP-42 authentication is disconnected and
 * removed from the pool instead of prompting the user to sign a challenge event.
 */
export function createRelayAuthenticator(
  pool: RelayPool,
  _accounts: AccountController,
  _onError?: (relay: string, error: unknown) => void,
  telemetry: PlatformTelemetry = NOOP_TELEMETRY
): RelayAuthenticator {
  const watched = new Map<Relay, Subscription>();
  let closed = false;
  const unwatch = (relay: Relay): void => {
    const subscription = watched.get(relay);
    if (!subscription) return;
    watched.delete(relay);
    subscription.unsubscribe();
  };
  const disconnect = (relay: Relay): void => {
    unwatch(relay);
    pool.remove(relay, false);
    relay.close();
  };
  const watch = (relay: Relay): void => {
    if (closed || watched.has(relay)) return;
    const subscription = new Subscription();
    watched.set(relay, subscription);
    subscription.add(relay.challenge$.pipe(
      filter((challenge): challenge is string => typeof challenge === "string" && challenge.length > 0),
      distinctUntilChanged()
    ).subscribe(() => disconnect(relay)));
    subscription.add(relay.connected$.pipe(distinctUntilChanged()).subscribe((connected) => {
      telemetry.record("relay.connection", connected ? 1 : 0, { relay: relay.url });
    }));
    subscription.add(relay.attempts$.pipe(distinctUntilChanged(), filter((attempts) => attempts > 0)).subscribe((attempts) => {
      telemetry.record("relay.reconnect", attempts, { relay: relay.url });
    }));
  };
  for (const relay of pool.relays.values()) watch(relay);
  const additions = pool.add$.subscribe(watch);
  return { close() {
    if (closed) return;
    closed = true; additions.unsubscribe();
    for (const subscription of watched.values()) subscription.unsubscribe();
    watched.clear();
  } };
}
