import type { ServiceHandler } from "@kehto/runtime";
import type { EventTemplate, NappletMessage, NostrEvent, NostrFilter } from "@napplet/core";
import type {
  OutboxEventOptions,
  OutboxEventResult,
  OutboxPublishOptions,
  OutboxPublishResult,
  OutboxQueryOptions,
  OutboxRelayPlan,
  OutboxResult,
  OutboxRouterSubscription,
  OutboxSubscriptionSink,
  OutboxTarget,
  StreamingOutboxRouter
} from "@kehto/services";
import type { RelayPolicy } from "@platform/nostr-engine";
import { decryptIncomingEvent } from "./incoming-decryption.js";
import { looksLikeNappletCiphertext } from "./napplet-ciphertext.js";

export interface OutboxPublishConsentContext {
  readonly windowId: string;
  readonly event: EventTemplate;
  readonly options?: OutboxPublishOptions;
  readonly relays: readonly string[];
  readonly requiredRelays: readonly string[];
  readonly author?: string;
}

export interface ShellOutboxServiceOptions {
  readonly router: StreamingOutboxRouter;
  /** Strict policy for napplet-supplied relay URLs (blocks private networks and plaintext). */
  readonly explicitRelayPolicy: RelayPolicy;
  /** Host-owned read fallback used when some author's NIP-65 list is missing. */
  readonly fallbackReadRelays: readonly string[];
  /** Host-owned write fallback for the shell user's own publish set when NIP-65 is absent. */
  readonly fallbackWriteRelays: readonly string[];
  readonly requestPublishConsent?: (context: OutboxPublishConsentContext) => boolean | Promise<boolean>;
  readonly decryptEvent?: (event: NostrEvent) => Promise<NostrEvent | null>;
  readonly defaultTimeoutMs?: number;
}

type Send = (message: NappletMessage) => void;

const OUTBOX_SERVICE_VERSION = "1.0.0";
const OUTBOX_DESCRIPTOR = {
  name: "outbox",
  version: OUTBOX_SERVICE_VERSION,
  description: "NAP-OUTBOX outbox-aware relay routing — getEvent/query/subscribe/publish/resolveRelays"
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const stringArray = (value: unknown): string[] | undefined => {
  if (!Array.isArray(value)) return undefined;
  const strings = value.filter((item): item is string => typeof item === "string");
  return strings.length > 0 ? strings : undefined;
};

const uint = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : undefined;

const unique = <T>(values: readonly T[]): T[] => [...new Set(values)];

const sanitizeEventOptions = (raw: unknown): OutboxEventOptions | undefined => {
  if (!isRecord(raw)) return undefined;
  const out: OutboxEventOptions = {};
  if (typeof raw.author === "string") out.author = raw.author;
  const relays = stringArray(raw.relays);
  if (relays) out.relays = relays;
  const timeoutMs = uint(raw.timeoutMs);
  if (timeoutMs !== undefined) out.timeoutMs = timeoutMs;
  return Object.keys(out).length > 0 ? out : undefined;
};

const sanitizeQueryOptions = (raw: unknown): OutboxQueryOptions | undefined => {
  if (!isRecord(raw)) return undefined;
  const out: OutboxQueryOptions = {};
  const authors = stringArray(raw.authors);
  if (authors) out.authors = authors;
  const relays = stringArray(raw.relays);
  if (relays) out.relays = relays;
  const limit = uint(raw.limit);
  if (limit !== undefined) out.limit = limit;
  const timeoutMs = uint(raw.timeoutMs);
  if (timeoutMs !== undefined) out.timeoutMs = timeoutMs;
  return Object.keys(out).length > 0 ? out : undefined;
};

const sanitizePublishOptions = (raw: unknown): OutboxPublishOptions | undefined => {
  if (!isRecord(raw)) return undefined;
  const out: OutboxPublishOptions = {};
  const relays = stringArray(raw.relays);
  if (relays) out.relays = relays;
  if (typeof raw.toOutbox === "boolean") out.toOutbox = raw.toOutbox;
  const toInboxes = stringArray(raw.toInboxes);
  if (toInboxes) out.toInboxes = toInboxes;
  return Object.keys(out).length > 0 ? out : undefined;
};

const sanitizeTarget = (raw: unknown): OutboxTarget | undefined => {
  if (!isRecord(raw)) return undefined;
  const out: OutboxTarget = {};
  const authors = stringArray(raw.authors);
  if (authors) out.authors = authors;
  if (typeof raw.pubkey === "string") out.pubkey = raw.pubkey;
  if (raw.direction === "read" || raw.direction === "write") out.direction = raw.direction;
  return out;
};

const normalizeFilters = (raw: unknown): NostrFilter[] | null => {
  if (Array.isArray(raw)) {
    const filters = raw.filter((filter): filter is NostrFilter => typeof filter === "object" && filter !== null && !Array.isArray(filter));
    return filters.length > 0 ? filters : null;
  }
  if (typeof raw === "object" && raw !== null && !Array.isArray(raw)) return [raw as NostrFilter];
  return null;
};

const PUBKEY_PATTERN = /^[a-f0-9]{64}$/;

/** NAP-OUTBOX: derive authors from filter authors, option authors, and tag hints. */
export const deriveOutboxAuthors = (filters: readonly NostrFilter[], optionAuthors?: readonly string[]): string[] => {
  const authors = new Set<string>();
  for (const filter of filters) {
    const record = filter as Record<string, unknown>;
    for (const author of Array.isArray(record.authors) ? record.authors : []) {
      if (typeof author === "string" && author.length > 0) authors.add(author);
    }
    for (const hint of Array.isArray(record["#p"]) ? record["#p"] : []) {
      if (typeof hint === "string" && PUBKEY_PATTERN.test(hint)) authors.add(hint);
    }
  }
  for (const author of optionAuthors ?? []) {
    if (author.length > 0) authors.add(author);
  }
  return [...authors];
};

const validationResult = (
  policy: RelayPolicy,
  rawRelays: readonly string[] | undefined
): { readonly ok: true; readonly relays: string[] } | { readonly ok: false } => {
  if (!rawRelays || rawRelays.length === 0) return { ok: true, relays: [] };
  const normalized: string[] = [];
  for (const raw of rawRelays) {
    if (typeof raw !== "string" || raw.length === 0) return { ok: false };
    try {
      normalized.push(policy.normalize(raw, "explicit"));
    } catch {
      return { ok: false };
    }
  }
  return { ok: true, relays: unique(normalized) };
};

const errorMessage = (error: unknown): string =>
  error instanceof Error && error.message ? error.message : "outbox failed";

const withTimeout = <T>(promise: Promise<T>, fallback: () => T, timeoutMs: number | undefined): Promise<T> => {
  if (timeoutMs === undefined) return promise;
  return new Promise<T>((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve(fallback());
    }, timeoutMs);
    void promise.then((value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    }, () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(fallback());
    });
  });
};

export function createShellOutboxService(options: ShellOutboxServiceOptions): ServiceHandler {
  const { router, explicitRelayPolicy, fallbackReadRelays, fallbackWriteRelays } = options;
  const decrypt = options.decryptEvent ?? decryptIncomingEvent;
  const subscriptions = new Map<string, OutboxRouterSubscription>();

  const closeWindowSubscriptions = (windowId: string): void => {
    const prefix = windowId + ":";
    for (const [key, subscription] of subscriptions) {
      if (!key.startsWith(prefix)) continue;
      try { subscription.close(); } catch { /* already closed */ }
      subscriptions.delete(key);
    }
  };

  const sendError = (send: Send, type: string, id: string, error: string, extra: Record<string, unknown> = {}): void => {
    send({ type, id, error, ...extra } as NappletMessage);
  };

  const decryptResult = async <T extends { readonly event: NostrEvent }>(item: T): Promise<T | undefined> => {
    const event = await decrypt(item.event);
    return event ? { ...item, event } : undefined;
  };

  const handleGetEvent = (windowId: string, msg: NappletMessage, send: Send): void => {
    void windowId;
    const m = msg as NappletMessage & { id?: string; eventId?: unknown; options?: unknown };
    const id = typeof m.id === "string" ? m.id : "";
    if (typeof m.eventId !== "string" || m.eventId.length === 0) {
      sendError(send, "outbox.getEvent.result", id, "invalid filter");
      return;
    }
    const eventId = m.eventId;
    const eventOptions = sanitizeEventOptions(m.options);
    const relayCheck = validationResult(explicitRelayPolicy, eventOptions?.relays);
    if (!relayCheck.ok) {
      sendError(send, "outbox.getEvent.result", id, "policy denied");
      return;
    }
    const filter: NostrFilter = { ids: [eventId] };
    const queryOptions: OutboxQueryOptions = { limit: 1 };
    if (eventOptions?.author) {
      filter.authors = [eventOptions.author];
      queryOptions.authors = [eventOptions.author];
    }
    if (relayCheck.relays.length > 0) queryOptions.relays = relayCheck.relays;
    if (eventOptions?.timeoutMs !== undefined) queryOptions.timeoutMs = eventOptions.timeoutMs;
    const timeoutMs = eventOptions?.timeoutMs ?? options.defaultTimeoutMs;
    void (async () => {
      let result: OutboxResult;
      let missing = false;
      if (router.planRead && router.queryWithPlan) {
        const planned = await planReadWithMissingFallback([filter], queryOptions, queryOptions.authors ?? []);
        missing = planned.missing;
        result = planned.plan
          ? await withTimeout(
              router.queryWithPlan([filter], queryOptions, planned.plan),
              () => ({ events: [], incomplete: true, error: "relay timeout" } as OutboxResult),
              timeoutMs
            )
          : await withTimeout(
              router.query([filter], queryOptions),
              () => ({ events: [], error: "relay timeout" } as OutboxResult),
              timeoutMs
            );
      } else {
        result = await withTimeout(
          router.query([filter], queryOptions),
          () => ({ events: [], error: "relay timeout" } as OutboxResult),
          timeoutMs
        );
      }
      const match = result.events.find((candidate) => candidate.event.id === eventId);
      const out: OutboxEventResult = {};
      if (match) {
        const decrypted = await decryptResult(match);
        if (decrypted) out.result = decrypted;
      }
      if (!out.result) out.error = result.error ?? "not found";
      else if (result.error !== undefined) out.error = result.error;
      if (result.incomplete === true || missing) out.incomplete = true;
      send({
        type: "outbox.getEvent.result",
        id,
        ...(out.result === undefined ? {} : { result: out.result }),
        ...(out.incomplete === undefined ? {} : { incomplete: out.incomplete }),
        ...(out.error === undefined ? {} : { error: out.error })
      } as NappletMessage);
    })().catch((error) => sendError(send, "outbox.getEvent.result", id, errorMessage(error)));
  };

  const planReadWithMissingFallback = async (
    filters: NostrFilter[],
    queryOptions: OutboxQueryOptions | undefined,
    authors: readonly string[]
  ): Promise<{ readonly plan?: OutboxRelayPlan; readonly missing: boolean }> => {
    if (!router.planRead || typeof router.planRead !== "function") return { missing: false };
    try {
      let plan = await router.planRead(filters, queryOptions);
      const missing = (plan.missingAuthors?.length ?? 0) > 0;
      if (missing && fallbackReadRelays.length > 0) {
        plan = { ...plan, relays: unique([...plan.relays, ...fallbackReadRelays]) };
      }
      void authors;
      return { plan, missing };
    } catch (error) {
      return { missing: true };
    }
  };

  const handleQuery = (windowId: string, msg: NappletMessage, send: Send): void => {
    void windowId;
    const m = msg as NappletMessage & { id?: string; filters?: unknown; options?: unknown };
    const id = typeof m.id === "string" ? m.id : "";
    const filters = normalizeFilters(m.filters);
    if (!filters) {
      sendError(send, "outbox.query.result", id, "invalid filter", { events: [] });
      return;
    }
    const queryOptions = sanitizeQueryOptions(m.options);
    const relayCheck = validationResult(explicitRelayPolicy, queryOptions?.relays);
    if (!relayCheck.ok) {
      sendError(send, "outbox.query.result", id, "policy denied", { events: [] });
      return;
    }
    const authors = deriveOutboxAuthors(filters, queryOptions?.authors);
    const effectiveOptions: OutboxQueryOptions = {
      ...(queryOptions ?? {}),
      ...(authors.length > 0 ? { authors } : {}),
      ...(relayCheck.relays.length > 0 ? { relays: relayCheck.relays } : {})
    };
    if (queryOptions?.relays && relayCheck.relays.length === 0) delete (effectiveOptions as { relays?: string[] }).relays;
    const timeoutMs = queryOptions?.timeoutMs ?? options.defaultTimeoutMs;
    void (async () => {
      let result: OutboxResult;
      let missing = false;
      if (router.planRead && router.queryWithPlan) {
        const planned = await planReadWithMissingFallback(filters, effectiveOptions, authors);
        missing = planned.missing;
        if (!planned.plan) {
          result = await withTimeout(router.query(filters, effectiveOptions), () => ({ events: [], error: "relay timeout" } as OutboxResult), timeoutMs);
        } else {
          result = await withTimeout(
            router.queryWithPlan(filters, effectiveOptions, planned.plan),
            () => ({ events: [], incomplete: true, error: "relay timeout" } as OutboxResult),
            timeoutMs
          );
        }
      } else {
        result = await withTimeout(router.query(filters, effectiveOptions), () => ({ events: [], error: "relay timeout" } as OutboxResult), timeoutMs);
      }
      const events = [];
      for (const item of result.events) {
        const decrypted = await decryptResult(item);
        if (decrypted) events.push(decrypted);
      }
      const incomplete = result.incomplete === true || missing;
      send({
        type: "outbox.query.result",
        id,
        events,
        ...(incomplete ? { incomplete: true } : {}),
        ...(result.error === undefined ? {} : { error: result.error })
      } as NappletMessage);
    })().catch((error) => sendError(send, "outbox.query.result", id, errorMessage(error), { events: [] }));
  };

  const handleSubscribe = (windowId: string, msg: NappletMessage, send: Send): void => {
    const m = msg as NappletMessage & { subId?: string; filters?: unknown; options?: unknown };
    const subId = typeof m.subId === "string" ? m.subId : "";
    if (!subId) return;
    const subKey = windowId + ":" + subId;
    subscriptions.get(subKey)?.close();
    subscriptions.delete(subKey);
    const filters = normalizeFilters(m.filters);
    if (!filters) {
      send({ type: "outbox.closed", subId, reason: "invalid filter" } as NappletMessage);
      return;
    }
    const subscribeOptions = sanitizeQueryOptions(m.options);
    const relayCheck = validationResult(explicitRelayPolicy, subscribeOptions?.relays);
    if (!relayCheck.ok) {
      send({ type: "outbox.closed", subId, reason: "policy denied" } as NappletMessage);
      return;
    }
    const authors = deriveOutboxAuthors(filters, subscribeOptions?.authors);
    const effectiveOptions: OutboxQueryOptions = {
      ...(subscribeOptions ?? {}),
      ...(authors.length > 0 ? { authors } : {}),
      ...(relayCheck.relays.length > 0 ? { relays: relayCheck.relays } : {})
    };
    if (subscribeOptions?.relays && relayCheck.relays.length === 0) delete (effectiveOptions as { relays?: string[] }).relays;
    let queue: Promise<void> = Promise.resolve();
    let closed = false;
    const finish = (reason?: string): void => {
      if (closed) return;
      closed = true;
      if (subscriptions.get(subKey) === subscription) subscriptions.delete(subKey);
      void queue.then(() => {
        send({ type: "outbox.closed", subId, ...(reason === undefined ? {} : { reason }) } as NappletMessage);
      });
    };
    const sink: OutboxSubscriptionSink = {
      event(result) {
        const item = result;
        queue = queue.then(async () => {
          if (closed) return;
          const decrypted = await decryptResult(item);
          if (decrypted) send({ type: "outbox.event", subId, result: decrypted } as NappletMessage);
        }).catch(() => {});
      },
      closed(reason) { finish(reason); }
    };
    let subscription: OutboxRouterSubscription = { close() { /* replaced when started */ } };
    const open = async (): Promise<void> => {
      if (closed) return;
      if (router.planRead && router.subscribeWithPlan) {
        const planned = await planReadWithMissingFallback(filters, effectiveOptions, authors);
        if (closed) return;
        if (planned.plan) subscription = router.subscribeWithPlan(filters, planned.plan, sink);
        else subscription = router.subscribe(filters, effectiveOptions, sink);
      } else {
        subscription = router.subscribe(filters, effectiveOptions, sink);
      }
      if (closed) {
        try { subscription.close(); } catch { /* window closed */ }
      } else {
        subscriptions.set(subKey, subscription);
      }
    };
    void open().catch((error) => {
      finish(errorMessage(error));
    });
  };

  const handleClose = (windowId: string, msg: NappletMessage, send: Send): void => {
    const m = msg as NappletMessage & { subId?: unknown };
    if (typeof m.subId !== "string") return;
    const subKey = windowId + ":" + m.subId;
    subscriptions.get(subKey)?.close();
    subscriptions.delete(subKey);
    send({ type: "outbox.closed", subId: m.subId } as NappletMessage);
  };

  const planPublish = async (publishOptions: OutboxPublishOptions | undefined): Promise<OutboxRelayPlan> => {
    if (!router.planPublish || !router.publishWithPlan) {
      throw new Error("outbox publish planning unavailable");
    }
    if (publishOptions?.toOutbox === false) return router.planPublish(publishOptions);
    const baseOptions: OutboxPublishOptions = { ...(publishOptions ?? {}), toOutbox: false };
    const basePlan = await router.planPublish(baseOptions);
    if (!basePlan.author) throw new Error("publish denied");
    const ownPlan = await router.resolveRelays({ pubkey: basePlan.author, direction: "read" });
    const ownRelays = ownPlan.source === "nip65" || ownPlan.source === "cache"
      ? ownPlan.relays
      : [...fallbackWriteRelays];
    if (ownRelays.length === 0) throw new Error("relay list unavailable");
    const relays = unique([...ownRelays, ...basePlan.relays]);
    const required = unique([...ownRelays, ...(basePlan.requiredRelays ?? [])]);
    return {
      ...basePlan,
      relays,
      requiredRelays: required,
      source: basePlan.source
    };
  };

  const handlePublish = (windowId: string, msg: NappletMessage, send: Send): void => {
    const m = msg as NappletMessage & { id?: string; event?: EventTemplate; options?: unknown };
    const id = typeof m.id === "string" ? m.id : "";
    if (!m.event || typeof m.event !== "object" || Array.isArray(m.event)) {
      sendError(send, "outbox.publish.result", id, "invalid filter", { ok: false });
      return;
    }
    if (looksLikeNappletCiphertext(m.event.content)) {
      sendError(send, "outbox.publish.result", id, "blocked: ciphertext from napplet", { ok: false });
      return;
    }
    const publishOptions = sanitizePublishOptions(m.options);
    const relayCheck = validationResult(explicitRelayPolicy, publishOptions?.relays);
    if (!relayCheck.ok) {
      sendError(send, "outbox.publish.result", id, "policy denied", { ok: false });
      return;
    }
    const effectiveOptions: OutboxPublishOptions | undefined = publishOptions || relayCheck.relays.length > 0
      ? {
          ...(publishOptions ?? {}),
          ...(relayCheck.relays.length > 0 ? { relays: relayCheck.relays } : {})
        }
      : undefined;
    if (effectiveOptions && publishOptions?.relays && relayCheck.relays.length === 0) delete effectiveOptions.relays;
    void (async (): Promise<void> => {
      let plan: OutboxRelayPlan;
      try {
        plan = await planPublish(effectiveOptions);
      } catch (error) {
        const reason = errorMessage(error);
        sendError(send, "outbox.publish.result", id, reason, { ok: false });
        return;
      }
      if (options.requestPublishConsent) {
        let allowed = false;
        try {
          allowed = await options.requestPublishConsent({
            windowId,
            event: m.event as EventTemplate,
            ...(effectiveOptions === undefined ? {} : { options: effectiveOptions }),
            relays: [...plan.relays],
            requiredRelays: [...(plan.requiredRelays ?? [])],
            ...(plan.author === undefined ? {} : { author: plan.author })
          });
        } catch {
          allowed = false;
        }
        if (!allowed) {
          sendError(send, "outbox.publish.result", id, "publish denied", { ok: false });
          return;
        }
      }
      let result: OutboxPublishResult;
      try {
        result = await router.publishWithPlan!(m.event as EventTemplate, plan);
      } catch (error) {
        const message = errorMessage(error);
        const reason = message === "publish denied" || message === "policy denied" || message === "relay list unavailable"
          ? message
          : "publish failed";
        sendError(send, "outbox.publish.result", id, reason, { ok: false });
        return;
      }
      send({
        type: "outbox.publish.result",
        id,
        ok: result.ok,
        ...(result.event === undefined ? {} : { event: result.event }),
        ...(result.eventId === undefined ? {} : { eventId: result.eventId }),
        ...(result.relays === undefined ? {} : { relays: result.relays }),
        ...(result.error === undefined ? {} : { error: result.error })
      } as NappletMessage);
    })().catch((error) => sendError(send, "outbox.publish.result", id, errorMessage(error), { ok: false }));
  };

  const handleResolveRelays = (msg: NappletMessage, send: Send): void => {
    const m = msg as NappletMessage & { id?: string; target?: unknown };
    const id = typeof m.id === "string" ? m.id : "";
    const target = sanitizeTarget(m.target);
    if (!target) {
      sendError(send, "outbox.resolveRelays.result", id, "invalid filter");
      return;
    }
    void router.resolveRelays(target).then(({ partial: _partial, ...plan }) => {
      send({ type: "outbox.resolveRelays.result", id, plan } as NappletMessage);
    }).catch((error) => {
      sendError(send, "outbox.resolveRelays.result", id, errorMessage(error));
    });
  };

  return {
    descriptor: OUTBOX_DESCRIPTOR,
    handleMessage(windowId, message, send) {
      switch (message.type) {
        case "outbox.getEvent":
          handleGetEvent(windowId, message, send);
          return;
        case "outbox.query":
          handleQuery(windowId, message, send);
          return;
        case "outbox.subscribe":
          handleSubscribe(windowId, message, send);
          return;
        case "outbox.close":
          handleClose(windowId, message, send);
          return;
        case "outbox.publish":
          handlePublish(windowId, message, send);
          return;
        case "outbox.resolveRelays":
          handleResolveRelays(message, send);
          return;
        default:
          return;
      }
    },
    onPermissionRevoked(windowId) { closeWindowSubscriptions(windowId); },
    onWindowDestroyed(windowId) { closeWindowSubscriptions(windowId); },
    onUnregistered() {
      for (const subscription of subscriptions.values()) {
        try { subscription.close(); } catch { /* already closed */ }
      }
      subscriptions.clear();
    }
  };
}
