import type { EventStore } from "applesauce-core";
import { addSeenRelay, getSeenRelays, type Filter } from "applesauce-core/helpers";
import type {
  OutboxResult,
  OutboxRouter,
  OutboxSubscriptionSink,
  StreamingOutboxRouter
} from "@kehto/services";

const resultFromStore = (eventStore: EventStore, filters: Filter[]): OutboxResult => ({
  events: eventStore.getByFilters(filters).map((event) => {
    const relayHints = [...(getSeenRelays(event) ?? [])];
    return {
      event,
      ...(relayHints.length > 0 ? { sidecar: { relayHints } } : {})
    };
  })
});

const mergeResults = (local: OutboxResult, remote: OutboxResult, limit?: number): OutboxResult => {
  const events = Array.from(new Map(
    [...local.events, ...remote.events].map((result) => [result.event.id, result])
  ).values());
  return {
    events: limit === undefined ? events : events.slice(0, limit),
    ...(remote.incomplete === undefined ? {} : { incomplete: remote.incomplete }),
    ...(remote.error === undefined ? {} : { error: remote.error })
  };
};

const exactIdsSatisfied = (filters: Filter[], local: OutboxResult): boolean => {
  const requested = new Set(filters.flatMap((filter) => filter.ids ?? []));
  if (requested.size === 0 || filters.some((filter) => !filter.ids?.length)) return false;
  const found = new Set(local.events.map(({ event }) => event.id));
  return [...requested].every((id) => found.has(id));
};

const admitResults = (eventStore: EventStore, result: OutboxResult): void => {
  for (const { event, sidecar } of result.events) {
    for (const relay of sidecar?.relayHints ?? []) addSeenRelay(event, relay);
    eventStore.add(event);
  }
};

const createLiveSubscription = (
  eventStore: EventStore,
  filters: Filter[],
  openRemote: (sink: OutboxSubscriptionSink) => { close(): void },
  sink: OutboxSubscriptionSink
): { close(): void } => {
  const delivered = new Set<string>();
  let closed = false;

  const deliver: OutboxSubscriptionSink["event"] = (result) => {
    if (closed || delivered.has(result.event.id)) return;
    delivered.add(result.event.id);
    sink.event(result);
  };

  // Listen before opening relay work so an event admitted during relay setup
  // cannot fall between the two live sources.
  const storeSubscription = eventStore.filters(filters as Filter[]).subscribe((event) => {
    const relayHints = [...(getSeenRelays(event) ?? [])];
    deliver({
      event,
      ...(relayHints.length > 0 ? { sidecar: { relayHints } } : {})
    });
  });
  const relaySubscription = openRemote({
    event: deliver,
    closed(reason) {
      if (closed) return;
      closed = true;
      storeSubscription.unsubscribe();
      sink.closed(reason);
    }
  });

  return {
    close() {
      if (closed) return;
      closed = true;
      storeSubscription.unsubscribe();
      relaySubscription.close();
    }
  };
};

/**
 * Add shared-store ingress to live outbox delivery.
 *
 * Relay ingress is admitted to this same store, so one subscription-level ID
 * set also suppresses the relay callback that follows a store notification.
 */
export const createStoreAwareOutboxRouter = (
  router: StreamingOutboxRouter,
  eventStore: EventStore
): StreamingOutboxRouter => {
  const queryStoreAware = async (
    filters: Parameters<StreamingOutboxRouter["query"]>[0],
    options: Parameters<StreamingOutboxRouter["query"]>[1],
    runRemote: () => Promise<OutboxResult>
  ): Promise<OutboxResult> => {
    const local = resultFromStore(eventStore, filters as Filter[]);
    if (exactIdsSatisfied(filters as Filter[], local)) {
      // Event IDs are immutable. Return known matches now, while relay work keeps
      // shared-store provenance and downstream reactive views fresh.
      void runRemote().then((remote) => {
        admitResults(eventStore, remote);
      }).catch((error: unknown) => {
        console.warn("Background outbox refresh failed after cached query", {
          eventIds: filters.flatMap((filter) => filter.ids ?? []), error
        });
      });
      return mergeResults({ events: local.events.slice(0, options?.limit) }, { events: [] }, options?.limit);
    }
    const remote = await runRemote();
    admitResults(eventStore, remote);
    return mergeResults(resultFromStore(eventStore, filters as Filter[]), remote, options?.limit);
  };

  const routerWithStore: StreamingOutboxRouter = {
    ...router,
    query(filters, options) {
      return queryStoreAware(filters, options, () => router.query(filters, options));
    },
    subscribe(filters, options, sink: OutboxSubscriptionSink) {
      return createLiveSubscription(
        eventStore,
        filters as Filter[],
        (remoteSink) => router.subscribe(filters, options, remoteSink),
        sink
      );
    }
  };

  if (router.queryWithPlan) {
    const queryWithPlan = router.queryWithPlan.bind(router);
    routerWithStore.queryWithPlan = (filters, options, plan, signal) =>
      queryStoreAware(filters, options, () => queryWithPlan(filters, options, plan, signal));
  }
  if (router.subscribeWithPlan) {
    const subscribeWithPlan = router.subscribeWithPlan.bind(router);
    routerWithStore.subscribeWithPlan = (filters, plan, sink) =>
      createLiveSubscription(
        eventStore,
        filters as Filter[],
        (remoteSink) => subscribeWithPlan(filters, plan, remoteSink),
        sink
      );
  }
  return routerWithStore;
};

export type { OutboxRouter };
