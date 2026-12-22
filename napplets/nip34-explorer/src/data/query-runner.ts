import { outbox } from "@napplet/sdk";
import type { NostrFilter, OutboxQueryOptions, OutboxSubscription } from "@napplet/sdk";
import { normalizeEvents } from "../domain/events";
import type { NostrEvent } from "../domain/types";
import { normalizePubkey, normalizeRelayUrls } from "../domain/format";

export interface BoundedQueryOptions {
  authors?: string[];
  relays?: string[];
  limit: number;
  timeoutMs: number;
}

export interface QueryOutcome {
  ok: boolean;
  events: NostrEvent[];
  incomplete: boolean;
  error?: string;
  rejected: number;
  cached?: boolean;
}

export interface QueryLogger {
  warn(message: string, context?: Record<string, unknown>): void;
  error(message: string, context?: Record<string, unknown>): void;
}

const defaultLogger: QueryLogger = {
  warn: (message, context) => console.warn(message, context),
  error: (message, context) => console.error(message, context)
};

export const MAX_QUERY_LIMIT = 200;
export const MIN_TIMEOUT_MS = 10;
export const MAX_TIMEOUT_MS = 30_000;

export function boundQueryOptions(options: OutboxQueryOptions | undefined, defaults: { limit: number; timeoutMs: number }): BoundedQueryOptions {
  const requestedLimit = options?.limit ?? defaults.limit;
  const limit = Number.isFinite(requestedLimit) ? Math.min(MAX_QUERY_LIMIT, Math.max(1, Math.trunc(requestedLimit))) : defaults.limit;
  const requestedTimeout = options?.timeoutMs ?? defaults.timeoutMs;
  const timeoutMs = Number.isFinite(requestedTimeout) ? Math.min(MAX_TIMEOUT_MS, Math.max(MIN_TIMEOUT_MS, Math.trunc(requestedTimeout))) : defaults.timeoutMs;
  const relays = normalizeRelayUrls(options?.relays ?? [], 10);
  const authors = (options?.authors ?? []).map((value) => normalizePubkey(value)).filter((value): value is string => Boolean(value));
  const dedupedAuthors = [...new Set(authors)];
  return {
    ...(dedupedAuthors.length > 0 ? { authors: dedupedAuthors } : {}),
    ...(relays.length > 0 ? { relays } : {}),
    limit,
    timeoutMs
  };
}

export function normalizeFilters(filters: NostrFilter | NostrFilter[]): NostrFilter[] {
  return Array.isArray(filters) ? filters : [filters];
}

function cacheKey(filters: NostrFilter[], options: BoundedQueryOptions): string {
  return JSON.stringify({ filters, options });
}

export interface QueryRunnerOptions {
  logger?: QueryLogger;
  now?: () => number;
  cacheTtlMs?: number;
  cacheMaxEntries?: number;
  minTimeoutMs?: number;
}

export class QueryRunner {
  private readonly cache = new Map<string, { expiresAt: number; outcome: QueryOutcome }>();
  private readonly logger: QueryLogger;
  private readonly now: () => number;
  private readonly cacheTtlMs: number;
  private readonly cacheMaxEntries: number;

  constructor(options: QueryRunnerOptions = {}) {
    this.logger = options.logger ?? defaultLogger;
    this.now = options.now ?? (() => Date.now());
    this.cacheTtlMs = options.cacheTtlMs ?? 30_000;
    this.cacheMaxEntries = options.cacheMaxEntries ?? 64;
  }

  private pruneCache(): void {
    const now = this.now();
    for (const [key, entry] of this.cache) {
      if (entry.expiresAt <= now) this.cache.delete(key);
    }
    while (this.cache.size > this.cacheMaxEntries) {
      const oldest = this.cache.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      this.cache.delete(oldest);
    }
  }

  clearCache(): void {
    this.cache.clear();
  }

  async query(
    filters: NostrFilter | NostrFilter[],
    options: OutboxQueryOptions,
    defaults: { limit: number; timeoutMs: number },
    operation: string
  ): Promise<QueryOutcome> {
    const filterList = normalizeFilters(filters);
    const bounded = boundQueryOptions(options, defaults);
    const key = cacheKey(filterList, bounded);
    this.pruneCache();
    const cached = this.cache.get(key);
    if (cached && cached.expiresAt > this.now() && cached.outcome.ok) {
      return { ...cached.outcome, cached: true };
    }

    const budget = bounded.timeoutMs + 100;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const sdkCall = outbox.query(filterList, bounded as OutboxQueryOptions);
      const timeoutPromise = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`outbox query exceeded hard timeout of ${budget}ms`)), budget);
      });
      const response = await Promise.race([sdkCall, timeoutPromise]);
      const rawEvents = Array.isArray(response?.events) ? response.events.map((item) => item?.event) : [];
      const { events, rejected } = normalizeEvents(rawEvents);
      if (rejected > 0) {
        this.logger.warn(`[nip34-explorer] ${operation} query returned malformed events`, { count: rejected, filters: filterList, options: bounded });
      }
      const error = typeof response?.error === "string" && response.error.trim() ? response.error.trim() : undefined;
      const outcome: QueryOutcome = {
        ok: !error,
        events,
        incomplete: Boolean(response?.incomplete) || Boolean(error),
        ...(error ? { error } : {}),
        rejected
      };
      if (error) {
        this.logger.error(`[nip34-explorer] ${operation} query failed`, { error, filters: filterList, options: bounded });
      } else {
        this.storeCache(key, outcome);
      }
      return outcome;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(`[nip34-explorer] ${operation} query failed`, { error: message, filters: filterList, options: bounded });
      return { ok: false, events: [], incomplete: true, error: message, rejected: 0 };
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  private storeCache(key: string, outcome: QueryOutcome): void {
    if (this.cacheTtlMs <= 0 || this.cacheMaxEntries <= 0) return;
    this.cache.set(key, { expiresAt: this.now() + this.cacheTtlMs, outcome });
    while (this.cache.size > this.cacheMaxEntries) {
      const oldest = this.cache.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      this.cache.delete(oldest);
    }
  }
}

export type { OutboxSubscription };
