import type { NappletMessage } from "@napplet/core";
import type { ServiceHandler } from "@kehto/runtime";

interface SubscriptionState { count: number }

/**
 * Host-side NAP-CONFIG adapter guard for reference-service gaps:
 * - pushes `config.schemaError` for rejected schema registration (CF-01)
 * - correlates no-schema failures for `config.get` so bindings reject instead of timing out (CF-02)
 * - ref-counts wire `config.subscribe`/`config.unsubscribe` so one local subscriber close
 *   does not detach the shared wire subscription (CF-04)
 * - strips non-spec `config.openSettings` options so only `section` crosses (CF-06)
 */
export function guardConfigServiceHandler(base: ServiceHandler): ServiceHandler {
  const subscriptions = new Map<string, SubscriptionState>();
  const stateFor = (windowId: string): SubscriptionState => {
    let state = subscriptions.get(windowId);
    if (!state) { state = { count: 0 }; subscriptions.set(windowId, state); }
    return state;
  };
  const destroy = (windowId: string): void => {
    subscriptions.delete(windowId);
  };
  return {
    descriptor: base.descriptor,
    ...(base.onRegistered ? { onRegistered: (context) => base.onRegistered?.(context) } : {}),
    ...(base.onUnregistered ? { onUnregistered: () => base.onUnregistered?.() } : {}),
    onWindowDestroyed(windowId) {
      destroy(windowId);
      base.onWindowDestroyed?.(windowId);
    },
    onPermissionRevoked(windowId) {
      destroy(windowId);
      base.onPermissionRevoked?.(windowId);
    },
    handleMessage(windowId, message, send) {
      const incoming = message as NappletMessage & { id?: unknown; section?: unknown; options?: unknown };
      if (incoming.type === "config.unsubscribe") {
        const state = stateFor(windowId);
        if (state.count <= 0) return;
        state.count -= 1;
        if (state.count > 0) return;
        base.handleMessage(windowId, message, send);
        return;
      }
      if (incoming.type === "config.subscribe") {
        const state = stateFor(windowId);
        if (state.count > 0) {
          // The reference binding holds one wire subscription; additional wire subscribes
          // are duplicate requests and must not multiply the single per-window subscriber.
          state.count += 1;
          return;
        }
        state.count = 1;
        base.handleMessage(windowId, message, send);
        return;
      }
      if (incoming.type === "config.get") {
        const requestId = typeof incoming.id === "string" ? incoming.id : undefined;
        base.handleMessage(windowId, message, (reply) => {
          const outgoing = reply as NappletMessage & { type?: unknown; code?: unknown; error?: unknown };
          send(reply);
          if (outgoing.type === "config.schemaError" && requestId !== undefined) {
            send({
              type: "config.get.error",
              id: requestId,
              error: typeof outgoing.error === "string" ? outgoing.error : "configuration unavailable",
              ...(typeof outgoing.code === "string" ? { code: outgoing.code } : {})
            } as NappletMessage);
          }
        });
        return;
      }
      if (incoming.type === "config.registerSchema") {
        base.handleMessage(windowId, message, (reply) => {
          const outgoing = reply as NappletMessage & { type?: unknown; ok?: unknown; code?: unknown; error?: unknown };
          if (outgoing.type === "config.registerSchema.result" && outgoing.ok === false) {
            // Deliver the schema error push before the correlated rejection so bindings
            // can attach the machine-readable `code` when rejecting `registerSchema`.
            send({
              type: "config.schemaError",
              error: typeof outgoing.error === "string" ? outgoing.error : "schema registration failed",
              ...(typeof outgoing.code === "string" ? { code: outgoing.code } : {})
            } as NappletMessage);
          }
          send(reply);
        });
        return;
      }
      if (incoming.type === "config.openSettings") {
        const section = typeof incoming.section === "string"
          ? incoming.section
          : typeof incoming.options === "object" && incoming.options !== null
            && typeof (incoming.options as { section?: unknown }).section === "string"
            ? (incoming.options as { section: string }).section
            : undefined;
        base.handleMessage(windowId, {
          type: "config.openSettings",
          ...(section === undefined ? {} : { section })
        } as NappletMessage, send);
        return;
      }
      base.handleMessage(windowId, message, send);
    }
  };
}
