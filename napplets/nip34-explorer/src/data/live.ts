import { outbox } from "@napplet/sdk";
import type { NostrFilter, OutboxSubscription } from "@napplet/sdk";
import { isValidEvent } from "../domain/events";
import { KINDS } from "../domain/kinds";
import type { NostrEvent, PaneError } from "../domain/types";
import { boundQueryOptions, type QueryLogger } from "./query-runner";

export interface LiveStartInput {
  coords: string[];
  identifier: string;
  maintainers: string[];
  itemIds: string[];
  announcementIds: string[];
  relays?: string[];
  limit: number;
  onEvent(event: NostrEvent): void;
  onClosed(reason: string): void;
  logger?: QueryLogger;
}

export interface LiveStartResult {
  handles: OutboxSubscription[];
  errors: PaneError[];
}

const defaultLogger: QueryLogger = {
  warn: (message, context) => console.warn(message, context),
  error: (message, context) => console.error(message, context)
};

export function startRepoLive(input: LiveStartInput): LiveStartResult {
  const logger = input.logger ?? defaultLogger;
  const handles: OutboxSubscription[] = [];
  const errors: PaneError[] = [];
  const seen = new Set<string>();
  const relays = input.relays;

  const addSubscription = (pane: string, operation: string, filters: NostrFilter[], options: { limit: number; timeoutMs: number }): void => {
    const bounded = boundQueryOptions({ limit: options.limit, timeoutMs: options.timeoutMs, ...(relays ? { relays } : {}) }, options);
    try {
      const subscription = outbox.subscribe(filters, bounded);
      subscription.on("event", (result) => {
        const event = result?.event;
        if (!isValidEvent(event)) {
          logger.warn(`[nip34-explorer] ${operation} delivered a malformed event`, { eventId: (event as { id?: string } | undefined)?.id });
          return;
        }
        if (seen.has(event.id)) return;
        seen.add(event.id);
        input.onEvent(event);
      });
      subscription.on("closed", (reason) => {
        const message = typeof reason === "string" && reason.trim() ? reason : "closed by shell";
        logger.warn(`[nip34-explorer] ${operation} subscription closed`, { reason: message });
        input.onClosed(message);
      });
      handles.push(subscription);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logger.warn(`[nip34-explorer] ${operation} subscription failed`, { error: message });
      errors.push({ pane, operation, message: `${operation} failed: ${message}` });
    }
  };

  if (input.coords.length > 0) {
    addSubscription("live-items", "live items subscription", [{ kinds: [KINDS.ISSUE, KINDS.PATCH, KINDS.PR, KINDS.PR_UPDATE], "#a": input.coords }] as NostrFilter[], { limit: input.limit, timeoutMs: 8000 });
  }
  if (input.maintainers.length > 0 && input.identifier) {
    addSubscription("live-state", "live state subscription", [{ kinds: [KINDS.REPO_STATE], authors: input.maintainers, "#d": [input.identifier] }] as NostrFilter[], { limit: 50, timeoutMs: 8000 });
  }
  const activityFilters: NostrFilter[] = [];
  if (input.itemIds.length > 0) {
    activityFilters.push({ kinds: [KINDS.COMMENT], "#E": input.itemIds } as NostrFilter);
  }
  const parentTargets = [...new Set([...input.itemIds, ...input.announcementIds])].slice(0, 200);
  if (parentTargets.length > 0) {
    activityFilters.push({ kinds: [KINDS.COMMENT, KINDS.LEGACY_REPLY, 1, ...KINDS_STATUS_LIST, KINDS.COVER_NOTE, KINDS.DELETION], "#e": parentTargets } as NostrFilter);
  }
  if (activityFilters.length > 0) {
    addSubscription("live-activity", "live activity subscription", activityFilters, { limit: 200, timeoutMs: 6000 });
  }
  return { handles, errors };
}

const KINDS_STATUS_LIST = [KINDS.STATUS_OPEN, KINDS.STATUS_RESOLVED, KINDS.STATUS_CLOSED, KINDS.STATUS_DRAFT] as const;
