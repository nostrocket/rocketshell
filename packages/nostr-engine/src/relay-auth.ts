import type { Relay, RelayPool } from "applesauce-relay";
import { NOOP_TELEMETRY, type PlatformTelemetry } from "@project/platform-nap-contract";
import { distinctUntilChanged, filter, Subscription } from "rxjs";
import type { AccountController } from "./accounts.js";

export interface RelayAuthenticator { close(): void }

/**
 * Watches relay connection telemetry. Some relays advertise NIP-42 AUTH challenges while still
 * serving public requests; the shell leaves them connected and ignores the challenge instead of
 * prompting the user for a signature or removing useful relays from the pool.
 */
export function createRelayAuthenticator(
  pool: RelayPool,
  _accounts: AccountController,
  _onError?: (relay: string, error: unknown) => void,
  telemetry: PlatformTelemetry = NOOP_TELEMETRY
): RelayAuthenticator {
  const watched = new Map<Relay, Subscription>();
  let closed = false;
  const watch = (relay: Relay): void => {
    if (closed || watched.has(relay)) return;
    const subscription = new Subscription();
    watched.set(relay, subscription);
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
