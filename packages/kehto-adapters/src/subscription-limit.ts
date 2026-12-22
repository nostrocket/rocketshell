import type { NappletMessage } from "@napplet/core";
import { isRelayPlanningServiceHandler, type RelayPlanningServiceHandler, type ServiceHandler } from "@kehto/runtime";

export interface SubscriptionProtocol {
  readonly subscribe: string;
  readonly close: string;
  readonly closed: string;
}

export function limitServiceSubscriptions(handler: RelayPlanningServiceHandler, protocol: SubscriptionProtocol, maximum?: number): RelayPlanningServiceHandler;
export function limitServiceSubscriptions(handler: ServiceHandler, protocol: SubscriptionProtocol, maximum?: number): ServiceHandler;
export function limitServiceSubscriptions(handler: ServiceHandler, protocol: SubscriptionProtocol, maximum = 32): ServiceHandler {
  const active = new Map<string, Set<string>>();
  const forget = (windowId: string, subId: string): void => {
    const subscriptions = active.get(windowId); subscriptions?.delete(subId);
    if (subscriptions?.size === 0) active.delete(windowId);
  };
  const claim = (windowId: string, subId: string): "already" | "added" | "limit" => {
    const subscriptions = active.get(windowId) ?? new Set<string>();
    if (subscriptions.has(subId)) return "already";
    if (subscriptions.size >= maximum) return "limit";
    subscriptions.add(subId);
    active.set(windowId, subscriptions);
    return "added";
  };
  const limited: ServiceHandler = {
    ...handler,
    onRegistered: (context) => handler.onRegistered?.(context),
    onUnregistered() { active.clear(); handler.onUnregistered?.(); },
    handleMessage(windowId, message, send) {
      const envelope = message as NappletMessage & { subId?: unknown };
      const subId = typeof envelope.subId === "string" ? envelope.subId : "";
      let added = false;
      if (message.type === protocol.subscribe && subId) {
        const claimed = claim(windowId, subId);
        if (claimed === "limit") {
          send({ type: protocol.closed, subId, reason: "subscription-limit" } as NappletMessage);
          return;
        }
        added = claimed === "added";
      } else if (message.type === protocol.close && subId) forget(windowId, subId);
      try {
        handler.handleMessage(windowId, message, (response) => {
          const result = response as NappletMessage & { subId?: unknown };
          if (response.type === protocol.closed && typeof result.subId === "string") forget(windowId, result.subId);
          send(response);
        });
      } catch (error) {
        if (added) forget(windowId, subId);
        throw error;
      }
    },
    onWindowDestroyed(windowId) { active.delete(windowId); handler.onWindowDestroyed?.(windowId); }
  };
  if (handler.onPermissionRevoked) {
    limited.onPermissionRevoked = (windowId) => { active.delete(windowId); handler.onPermissionRevoked?.(windowId); };
  }
  if (isRelayPlanningServiceHandler(handler)) {
    const base = handler;
    const planned: RelayPlanningServiceHandler = {
      ...limited,
      planRelayOperation: (windowId, message) => base.planRelayOperation(windowId, message),
      executeRelayOperation(windowId, message, plan, signal, send) {
        const envelope = message as NappletMessage & { subId?: unknown };
        const subId = typeof envelope.subId === "string" ? envelope.subId : "";
        let added = false;
        if (message.type === protocol.subscribe && subId) {
          const claimed = claim(windowId, subId);
          if (claimed === "limit") {
            send({ type: protocol.closed, subId, reason: "subscription-limit" } as NappletMessage);
            return;
          }
          added = claimed === "added";
        } else if (message.type === protocol.close && subId) forget(windowId, subId);
        try {
          base.executeRelayOperation(windowId, message, plan, signal, (response) => {
            const result = response as NappletMessage & { subId?: unknown };
            if (response.type === protocol.closed && typeof result.subId === "string") forget(windowId, result.subId);
            send(response);
          });
        } catch (error) {
          if (added) forget(windowId, subId);
          throw error;
        }
      }
    };
    if (typeof base.planRelayOperationAsync === "function") {
      const asyncPlan = base.planRelayOperationAsync;
      planned.planRelayOperationAsync = (windowId, message) => asyncPlan(windowId, message);
    }
    return planned;
  }
  return limited;
}
