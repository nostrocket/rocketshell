import type { Runtime, ServiceHandler } from "@kehto/runtime";
import type { ShellBridge } from "@kehto/shell";
import { createIdentityService, createRelayPoolOutboxRouter, createRelayPoolService } from "@kehto/services";
import { getInboxes, getOutboxes, kinds } from "applesauce-core/helpers";
import type { NostrEvent as CoreNostrEvent } from "applesauce-core/helpers/event";
import type { Filter } from "applesauce-core/helpers/filter";
import { accounts, createRelayPolicy, eventStore, ingress, openRelayStream, publisher, relayPolicy, relayPool, telemetry, validateFilters } from "@platform/nostr-engine";
import { verifyEvent } from "nostr-tools/pure";
import { createRelayConfiguration, type PlatformRelayConfiguration } from "./relay-configuration.js";
import { castUser } from "applesauce-common/casts";
import { createIdentityProviders } from "./identity-providers.js";
import type { IdentityProviders } from "./identity-providers.js";
import { limitServiceSubscriptions } from "./subscription-limit.js";
import { createStoreAwareOutboxRouter } from "./store-aware-outbox-router.js";
import { decryptIncomingEvent } from "./incoming-decryption.js";
import { guardRelayServiceHandler } from "./relay-service-guard.js";
import { createShellOutboxService, type OutboxPublishConsentContext } from "./outbox-service.js";

/** How long to wait for another user's NIP-65 list before routing without it. */
const RELAY_LIST_TIMEOUT_MS = 4_000;
const NIP_65_RELAYS_PER_CATEGORY = 4;
/**
 * Per-plan cap on NIP-65-derived relay origins. The Services default is the
 * Firewall approval budget (127 origins), which lets a broad author set fan
 * one query across a hundred relays. Authority: NAP-OUTBOX draft PR
 * https://github.com/napplet/naps/pull/32 at
 * 8865f73d52a4864afee145f28d26520476273927, Security Considerations:
 * "Shells SHOULD limit broad outbox queries" and "Unbounded author sets,
 * missing limits, and broad subscriptions can exhaust shell and relay
 * resources. Shells SHOULD enforce limits, timeouts, and maximum subscription
 * counts."
 */
export const MAX_NIP65_READ_RELAY_ORIGINS = 16;

/** Strict policy for napplet-supplied relay URLs; host-configured relays stay shell-owned. */
const nappletRelayPolicy = createRelayPolicy();

export const limitNip65RelayList = (relays: readonly string[]): string[] =>
  [...new Set(relays)].slice(0, NIP_65_RELAYS_PER_CATEGORY);

interface RelayList {
  readonly read: string[];
  readonly write: string[];
}

interface RelayListFallback {
  readonly activePubkey: string;
  readonly ephemeral: boolean;
  readonly readRelays: readonly string[];
  readonly writeRelays: readonly string[];
}

/** A disposable identity uses shell policy until it has declared NIP-65 mailboxes of its own. */
export function resolveRelayList(
  pubkey: string,
  discovered: RelayList,
  fallback: RelayListFallback
): RelayList {
  const read = limitNip65RelayList(discovered.read);
  const write = limitNip65RelayList(discovered.write);
  if (read.length > 0 || write.length > 0 || !fallback.ephemeral || pubkey !== fallback.activePubkey) {
    return { read, write };
  }
  return {
    read: limitNip65RelayList(fallback.readRelays),
    write: limitNip65RelayList(fallback.writeRelays)
  };
}

const storedRelayList = (pubkey: string): RelayList | undefined => {
  const stored = eventStore.getReplaceable(kinds.RelayList, pubkey);
  return stored ? { read: getInboxes(stored), write: getOutboxes(stored) } : undefined;
};

const usesEphemeralFallback = (pubkey: string, fallback: RelayListFallback): boolean => {
  if (!fallback.ephemeral || pubkey !== fallback.activePubkey) return false;
  const stored = storedRelayList(pubkey);
  return !stored || (stored.read.length === 0 && stored.write.length === 0);
};

export interface CoreServiceOptions {
  readonly discoveryRelays?: readonly string[];
  readonly directReadRelays: readonly string[];
  readonly directWriteRelays: readonly string[];
  readonly relayConfiguration?: PlatformRelayConfiguration;
  /** Shell consent gate invoked before NAP-OUTBOX signs and publishes an event. */
  readonly requestOutboxPublishConsent?: (context: OutboxPublishConsentContext) => boolean | Promise<boolean>;
}
export interface CoreServiceRegistration { readonly identity: IdentityProviders; close(): void }

export function createOutboxRelayPool(readRelays: readonly string[], writeRelays: readonly string[]) {
  return {
    subscribe(filters: Filter[], relayUrls: string[], callback: (item: CoreNostrEvent | "EOSE") => void) {
      const selected = relayPolicy.select(relayUrls, "read");
      const handle = openRelayStream(relayPool, ingress, selected, validateFilters(filters), { event: callback, eose: () => callback("EOSE") }, 15_000, telemetry);
      return { unsubscribe: () => handle.close() };
    },
    async publish(event: CoreNostrEvent, relayUrls: string[]) {
      if (!ingress.verify(event)) throw new Error("invalid-event");
      const selected = relayPolicy.select(relayUrls, "write");
      const { outcomes } = await publisher.publishSigned(selected, event);
      return Object.fromEntries(outcomes.map((outcome) => [outcome.from, outcome.ok]));
    },
    isAvailable: () => readRelays.length > 0 || writeRelays.length > 0
  };
}

export function registerCoreServices(shell: Pick<ShellBridge, "runtime" | "publishIdentityChanged">, options: CoreServiceOptions): CoreServiceRegistration {
  const { runtime } = shell;
  const configuration = options.relayConfiguration ?? createRelayConfiguration(relayPolicy, {
    discovery: [...(options.discoveryRelays ?? [])], super: [...options.directReadRelays], outbox: [...options.directWriteRelays]
  });
  const readRelays = configuration.values("super");
  const writeRelays = configuration.values("outbox");
  const discoveryRelays = configuration.values("discovery");
  const currentRelayFallback = (): RelayListFallback => ({
    activePubkey: accounts.publicKey,
    ephemeral: accounts.ephemeral,
    readRelays,
    writeRelays
  });
  const relayBaseService = limitServiceSubscriptions(createRelayPoolService({
    subscribe(filters, callback, relayUrls, fromHint) {
      let selected: string[];
      try {
        selected = fromHint
          ? nappletRelayPolicy.select(relayUrls ?? [], "explicit")
          : relayPolicy.select(relayUrls?.length ? relayUrls : readRelays, "read");
      } catch {
        return { unsubscribe() { /* policy denied */ } };
      }
      let queue: Promise<void> = Promise.resolve();
      const handle = openRelayStream(relayPool, ingress, selected, validateFilters(filters as Filter[]), {
        event: (event) => {
          queue = queue.then(async () => {
            const decrypted = await decryptIncomingEvent(event as CoreNostrEvent);
            if (decrypted) callback(decrypted);
          }).catch(() => {});
        },
        eose: () => { void queue.then(() => callback("EOSE")); }
      }, 15_000, telemetry);
      return { unsubscribe: () => handle.close() };
    },
    async publish(event) { await publisher.publishSigned(writeRelays, event as CoreNostrEvent); },
    async publishToRelays(relayUrls, event) {
      const selected = relayPolicy.select([...relayUrls], "write");
      if (selected.length === 0) throw new Error("no relay configured");
      await publisher.publishSigned(selected, event as CoreNostrEvent);
    },
    selectRelayTier() { return [...readRelays]; },
    selectPublishRelayTier() { return [...writeRelays]; },
    isAvailable() { return readRelays.length > 0 || writeRelays.length > 0; }
  }), { subscribe: "relay.subscribe", close: "relay.close", closed: "relay.closed" });
  const relayService = guardRelayServiceHandler(relayBaseService, nappletRelayPolicy);
  runtime.registerService("relay", relayService);
  const identityProviders = createIdentityProviders(readRelays);
  // Kehto's identity guard compares options.getSigner() by reference, so return one
  // stable signer object while the active account is unchanged.
  const buildIdentitySigner = () => ({
    getPublicKey: () => accounts.manager.signer.getPublicKey(),
    getRelays: () => identityProviders.getRelays(accounts.publicKey)
  });
  let signerAccount: unknown;
  let signer: ReturnType<typeof buildIdentitySigner> | null = null;
  const getIdentitySigner = () => {
    const active = accounts.manager.active;
    if (!active) {
      signerAccount = undefined;
      signer = null;
      return null;
    }
    if (active !== signerAccount || !signer) {
      signerAccount = active;
      signer = buildIdentitySigner();
    }
    return signer;
  };
  runtime.registerService("identity", createIdentityService({
    getSigner: getIdentitySigner,
    getProfile: (pubkey) => identityProviders.getProfile(pubkey),
    getFollows: (pubkey) => identityProviders.getFollows(pubkey),
    getList: (type, pubkey) => identityProviders.getList(type, pubkey),
    getZaps: (pubkey) => identityProviders.getZaps(pubkey),
    getMutes: (pubkey) => identityProviders.getMutes(pubkey),
    getBlocked: (pubkey) => identityProviders.getBlocked(pubkey),
    getBadges: (pubkey) => identityProviders.getBadges(pubkey)
  }));
  const outboxPool = createOutboxRelayPool(readRelays, writeRelays);
  const relayListSources = new Map<string, "cache" | "nip65" | "fallback">();
  const relayOutboxRouter = createRelayPoolOutboxRouter({
    relayPool: outboxPool,
    // Account NIP-65 lists already present in the shared EventStore are cache-sourced and
    // resolved synchronously; only uncached authors open network discovery.
    loadRelayLists: (pubkeys) => {
      const fallback = currentRelayFallback();
      const requested = [...new Set(pubkeys)];
      const entries = new Map<string, RelayList>();
      const pending: Promise<[string, RelayList]>[] = [];
      const toMap = (source: Map<string, RelayList>): Map<string, RelayList> =>
        new Map([...source].filter(([, list]) => list.read.length > 0 || list.write.length > 0));
      for (const pubkey of requested) {
        const stored = storedRelayList(pubkey);
        if (stored && (stored.read.length > 0 || stored.write.length > 0)) {
          entries.set(pubkey, {
            read: limitNip65RelayList(stored.read),
            write: limitNip65RelayList(stored.write)
          });
          relayListSources.set(pubkey, "cache");
          continue;
        }
        if (fallback.ephemeral && pubkey === fallback.activePubkey) {
          const resolved = resolveRelayList(pubkey, stored ?? { read: [], write: [] }, fallback);
          if (resolved.read.length > 0 || resolved.write.length > 0) entries.set(pubkey, resolved);
          relayListSources.set(pubkey, "fallback");
          continue;
        }
        pending.push((async (): Promise<[string, RelayList]> => {
          const user = castUser(pubkey, eventStore);
          const [read, write] = await Promise.all([
            user.inboxes$.$first<string[]>(RELAY_LIST_TIMEOUT_MS, []),
            user.outboxes$.$first<string[]>(RELAY_LIST_TIMEOUT_MS, [])
          ]);
          const resolved = resolveRelayList(pubkey, { read, write }, fallback);
          relayListSources.set(pubkey, resolved.read.length > 0 || resolved.write.length > 0 ? "nip65" : "fallback");
          return [pubkey, resolved];
        })());
      }
      if (pending.length === 0) return toMap(entries);
      return Promise.all(pending).then((loaded) => {
        for (const [pubkey, list] of loaded) entries.set(pubkey, list);
        return toMap(entries);
      });
    },
    fallbackRelays: readRelays,
    getSignerPubkey: () => accounts.publicKey,
    signEvent: (template) => accounts.sign(template),
    verifyEvent: (event) => verifyEvent({ id: event.id, pubkey: event.pubkey, created_at: event.created_at, kind: event.kind, tags: event.tags.map((tag) => [...tag]), content: event.content, sig: event.sig }),
    isRelayAllowed: (url) => {
      // Host-configured tiers stay usable (including local development relays); napplet-supplied
      // explicit relays and discovered NIP-65 URLs must pass the strict public-relay policy.
      if (readRelays.includes(url) || writeRelays.includes(url)) return true;
      try { nappletRelayPolicy.normalize(url, "explicit"); return true; } catch { return false; }
    },
    defaultTimeoutMs: 4_000,
    maxRelayOrigins: MAX_NIP65_READ_RELAY_ORIGINS
  });
  const outboxRouter = createStoreAwareOutboxRouter({
    ...relayOutboxRouter,
    resolveRelays: async (target) => {
      const plan = await relayOutboxRouter.resolveRelays(target);
      const fallback = currentRelayFallback();
      const targets = target.authors ?? (target.pubkey ? [target.pubkey] : []);
      let source = plan.source;
      if (source === "nip65" && targets.length > 0) {
        if (targets.every((pubkey) => relayListSources.get(pubkey) === "cache")) {
          source = "cache";
        } else if (targets.every((pubkey) => usesEphemeralFallback(pubkey, fallback)) && plan.relays.length > 0) {
          source = "fallback";
        }
      }
      return source === plan.source ? plan : { ...plan, source };
    }
  }, eventStore);
  const outboxService = limitServiceSubscriptions(createShellOutboxService({
    router: outboxRouter,
    explicitRelayPolicy: nappletRelayPolicy,
    fallbackReadRelays: readRelays,
    fallbackWriteRelays: writeRelays,
    decryptEvent: decryptIncomingEvent,
    ...(options.requestOutboxPublishConsent ? { requestPublishConsent: options.requestOutboxPublishConsent } : {})
  }), {
    subscribe: "outbox.subscribe", close: "outbox.close", closed: "outbox.closed"
  });
  runtime.registerService("outbox", outboxService);
  const accountSensitiveServices: ServiceHandler[] = [relayService, outboxService];
  let initialAccount = true; let closed = false;
  const accountChanges = accounts.manager.active$.subscribe(() => {
    if (initialAccount) { initialAccount = false; return; }
    for (const entry of runtime.sessionRegistry.getAllEntries()) {
      for (const service of accountSensitiveServices) service.onWindowDestroyed?.(entry.windowId);
    }
    shell.publishIdentityChanged(accounts.publicKey);
  });
  return { identity: identityProviders, close() {
    if (closed) return;
    closed = true; accountChanges.unsubscribe();
  } };
}
