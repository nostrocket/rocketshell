import type { NappletMessage } from "@napplet/core";
import {
  isRelayPlanningServiceHandler,
  type ApprovalSignal,
  type RelayOperationPlan,
  type RelayPlanningServiceHandler,
  type ServiceHandler,
} from "@kehto/runtime";
import type { RelayPolicy } from "@platform/nostr-engine";

function isValidHint(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

/**
 * Validate napplet-supplied relay hints before the reference relay service
 * plans a subscription. Scoped relay hints must be public secure origins;
 * hints on other relay operations are not part of the NAP-RELAY surface.
 */
export function guardRelayServiceHandler(base: RelayPlanningServiceHandler, explicitPolicy: RelayPolicy): RelayPlanningServiceHandler;
export function guardRelayServiceHandler(base: ServiceHandler, explicitPolicy: RelayPolicy): ServiceHandler;
export function guardRelayServiceHandler(base: ServiceHandler, explicitPolicy: RelayPolicy): ServiceHandler {
  const normalizedExplicit = (relay: unknown): string => {
    if (!isValidHint(relay)) throw new Error("invalid relay destination");
    try {
      return explicitPolicy.normalize(relay, "explicit");
    } catch {
      throw new Error("invalid relay destination");
    }
  };

  const sanitize = (message: NappletMessage, allowExplicitHint: boolean): NappletMessage => {
    const incoming = message as NappletMessage & { relay?: unknown };
    if (!Object.prototype.hasOwnProperty.call(incoming, "relay")) return message;
    if (allowExplicitHint && incoming.type === "relay.subscribe") {
      return { ...message, relay: normalizedExplicit(incoming.relay) } as NappletMessage;
    }
    const { relay: _relay, ...rest } = incoming;
    return rest as NappletMessage;
  };

  const planningBase = isRelayPlanningServiceHandler(base) ? base : undefined;
  const guarded: ServiceHandler = {
    ...base,
    ...(planningBase
      ? {
          planRelayOperation(windowId: string, message: NappletMessage) {
            const sanitized = sanitize(message, message.type === "relay.subscribe");
            return planningBase.planRelayOperation(windowId, sanitized);
          },
          executeRelayOperation(
            windowId: string,
            message: NappletMessage,
            plan: RelayOperationPlan,
            signal: ApprovalSignal,
            send: (response: NappletMessage) => void
          ) {
            const sanitized = sanitize(message, plan.operation === "subscribe");
            planningBase.executeRelayOperation(windowId, sanitized, plan, signal, send);
          },
        }
      : {}),
    handleMessage(windowId, message, send) {
      const incoming = message as NappletMessage & { relay?: unknown; subId?: unknown };
      if (incoming.type === "relay.subscribe" && incoming.relay !== undefined) {
        const subId = typeof incoming.subId === "string" ? incoming.subId : "";
        let normalized: string;
        try {
          normalized = normalizedExplicit(incoming.relay);
        } catch {
          send({ type: "relay.closed", subId, reason: "policy denied" } as NappletMessage);
          return;
        }
        base.handleMessage(windowId, { ...message, relay: normalized } as NappletMessage, send);
        return;
      }
      if (incoming.type !== "relay.subscribe" && Object.prototype.hasOwnProperty.call(incoming, "relay")) {
        const { relay: _relay, ...rest } = incoming;
        base.handleMessage(windowId, rest as NappletMessage, send);
        return;
      }
      base.handleMessage(windowId, message, send);
    },
  };

  if (planningBase && typeof planningBase.planRelayOperationAsync === "function") {
    const asyncPlan = planningBase.planRelayOperationAsync;
    (guarded as RelayPlanningServiceHandler).planRelayOperationAsync = async (windowId: string, message: NappletMessage) => {
      const sanitized = sanitize(message, message.type === "relay.subscribe");
      return asyncPlan(windowId, sanitized);
    };
  }
  return guarded;
}
