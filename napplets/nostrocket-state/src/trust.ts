/**
 * NIP-02 kind 3 follow-list trust gate for rocket discovery.
 *
 * A rocket is shown when its author is the NOSTROCKET author, the connected
 * shell user, or is followed by either of them. The two lists are independent:
 * membership in one is enough. No protocol field is added — the connected
 * user's list is read through NAP-IDENTITY and the NOSTROCKET author's list
 * through NAP-OUTBOX.
 */

export type NostrEvent = {
  id: string;
  pubkey: string;
  created_at: number;
  kind: number;
  tags: string[][];
  content: string;
  sig: string;
};

export const NOSTROCKET_AUTHOR = "d91191e30e00444b942c0e82cad470b32af171764c2275bee0bd99377efd4075";

const HEX_64 = /^[0-9a-f]{64}$/;
const FOLLOW_KIND = 3;
const ROCKET_KIND = 31108;
const QUERY_TIMEOUT_MS = 8000;
const QUERY_LIMIT = 500;
const CACHE_PREFIX = "wot:v1:";

/** Authors per outbox query; keeps NIP-65 relay fanout bounded for long follow lists. */
export const AUTHOR_CHUNK = 100;

export type TrustSource = "identity" | "outbox" | "cache" | "none";

export type TrustSet = {
  anchor: string;
  /** Connected shell user, or "" when no signer is connected. */
  viewer: string;
  anchorFollows: readonly string[];
  viewerFollows: readonly string[];
  /** Both roots plus both follow lists: every pubkey whose rockets are shown. */
  trusted: ReadonlySet<string>;
  anchorSource: TrustSource;
  viewerSource: TrustSource | "signed-out";
  /** True when a root's list could not be confirmed live. */
  anchorDegraded: boolean;
  viewerDegraded: boolean;
  fetchedAt: number;
};

export type OutboxQueryResult = {
  events: { event: NostrEvent }[];
  incomplete?: boolean;
  error?: string;
};

export type TrustDeps = {
  getPublicKey: () => Promise<string>;
  getFollows: () => Promise<string[]>;
  query: (filters: Record<string, unknown>[], options: Record<string, unknown>) => Promise<OutboxQueryResult>;
  /** NAP-STORAGE accessors; the key argument is already `trustCacheKey(root)`. */
  readCache?: (key: string) => Promise<string | null | undefined>;
  writeCache?: (key: string, value: string) => Promise<void>;
  now?: () => number;
};

const validPubkeys = (pubkeys: readonly unknown[]): string[] =>
  [...new Set(pubkeys.flatMap((pubkey) => {
    const normalized = typeof pubkey === "string" ? pubkey.trim().toLowerCase() : "";
    return HEX_64.test(normalized) ? [normalized] : [];
  }))];

/** NAP-STORAGE key holding a root's last confirmed follow list. */
export const trustCacheKey = (root: string): string => `${CACHE_PREFIX}${root}`;

/**
 * Pubkeys from the newest kind 3 event authored by `author`. Only well-formed
 * `p` tags count; relay hints and petnames are not part of the trust decision.
 */
export function contactPubkeysFromEvents(events: readonly NostrEvent[], author: string): string[] {
  let newest: NostrEvent | undefined;
  for (const event of events) {
    if (event.kind !== FOLLOW_KIND || event.pubkey !== author) continue;
    if (!newest || event.created_at > newest.created_at || (event.created_at === newest.created_at && event.id > newest.id)) newest = event;
  }
  if (!newest) return [];
  return validPubkeys(newest.tags.filter(([name]) => name === "p").map(([, pubkey]) => pubkey));
}

export function buildTrustSet(input: {
  anchor?: string;
  viewer: string;
  anchorFollows: readonly string[];
  viewerFollows: readonly string[];
  anchorSource: TrustSource;
  viewerSource: TrustSource | "signed-out";
  anchorDegraded: boolean;
  viewerDegraded: boolean;
  fetchedAt: number;
}): TrustSet {
  const anchor = input.anchor ?? NOSTROCKET_AUTHOR;
  const viewer = validPubkeys([input.viewer])[0] ?? "";
  const anchorFollows = validPubkeys(input.anchorFollows);
  const viewerFollows = validPubkeys(input.viewerFollows);
  const trusted = new Set<string>([anchor, ...anchorFollows, ...(viewer ? [viewer] : []), ...viewerFollows]);
  return {
    anchor,
    viewer,
    anchorFollows,
    viewerFollows,
    trusted,
    anchorSource: input.anchorSource,
    viewerSource: input.viewerSource,
    anchorDegraded: input.anchorDegraded,
    viewerDegraded: input.viewerDegraded,
    fetchedAt: input.fetchedAt
  };
}

export function isTrustedAuthor(trust: TrustSet, author: string): boolean {
  return trust.trusted.has(author.trim().toLowerCase());
}

export function trustedAuthors(trust: TrustSet): string[] {
  return [...trust.trusted];
}

/**
 * Summarize cached/degraded trust inputs and hidden-rocket accounting for the
 * picker and state view.
 */
export function trustSummaryFor(
  trust: TrustSet | undefined,
  hiddenRockets: ReadonlySet<string>,
  hiddenPartial: boolean
): string {
  const notes: string[] = [];
  if (trust?.anchorSource === "cache") notes.push("NOSTROCKET follow list offline, cached list in use");
  else if (trust?.anchorDegraded) notes.push("NOSTROCKET follow list unavailable");
  if (trust?.viewerSource === "cache") notes.push("signed-in follow list offline, cached list in use");
  else if (trust?.viewerDegraded) notes.push("signed-in follow list unavailable");
  notes.push(hiddenRockets.size
    ? `${hiddenPartial ? "at least " : ""}${hiddenRockets.size} hidden outside the web of trust`
    : "none hidden");
  return notes.join("; ");
}

/**
 * Split observed events into the ones a trusted author published and the rocket
 * coordinates hidden because their author is outside both web-of-trust roots.
 */
export function splitTrustedEvents(events: readonly NostrEvent[], trust: TrustSet): { trusted: NostrEvent[]; hidden: Set<string> } {
  const trusted: NostrEvent[] = [];
  const hidden = new Set<string>();
  for (const event of events) {
    if (isTrustedAuthor(trust, event.pubkey)) {
      trusted.push(event);
      continue;
    }
    if (event.kind !== ROCKET_KIND || !HEX_64.test(event.pubkey)) continue;
    const identifier = event.tags.find(([name]) => name === "d")?.[1]?.trim();
    if (identifier) hidden.add(`${ROCKET_KIND}:${event.pubkey}:${identifier}`);
  }
  return { trusted, hidden };
}

/**
 * Query one kind by a set of authors in bounded chunks. Every returned event
 * still has to pass `splitTrustedEvents`: relays may answer with other authors.
 */
export async function queryEventsByAuthors(
  query: TrustDeps["query"],
  kinds: readonly number[],
  authors: readonly string[],
  options: { limit?: number; timeoutMs?: number } = {}
): Promise<{ events: NostrEvent[]; incomplete: boolean; error?: string }> {
  const limit = options.limit ?? QUERY_LIMIT;
  const timeoutMs = options.timeoutMs ?? QUERY_TIMEOUT_MS;
  const unique = [...new Set(authors)];
  const chunks: string[][] = [];
  for (let index = 0; index < unique.length; index += AUTHOR_CHUNK) chunks.push(unique.slice(index, index + AUTHOR_CHUNK));
  const responses = await Promise.all(chunks.map(async (chunk) => {
    try {
      return await query([{ kinds: [...kinds], authors: chunk, limit }], { authors: chunk, limit, timeoutMs });
    } catch (cause) {
      console.warn("Trusted author query failed", { authors: chunk.length, error: cause });
      return { events: [] as { event: NostrEvent }[], failed: true, message: cause instanceof Error ? cause.message : String(cause) };
    }
  }));
  const byId = new Map<string, NostrEvent>();
  let incomplete = false;
  let error: string | undefined;
  for (const response of responses) {
    for (const { event } of response.events) byId.set(event.id, event);
    if ("failed" in response) {
      incomplete = true;
      error = response.message;
      continue;
    }
    if (response.incomplete) incomplete = true;
    if (response.error) error = response.error;
  }
  return { events: [...byId.values()], incomplete, error };
}

export type CachedFollows = { pubkeys: string[]; fetchedAt: number };

/** Read a root's last confirmed follow list from NAP-STORAGE. */
export async function readCachedFollows(read: TrustDeps["readCache"], root: string): Promise<CachedFollows | undefined> {
  if (!read) return undefined;
  try {
    const raw = await read(trustCacheKey(root));
    if (!raw) return undefined;
    const parsed = JSON.parse(raw) as { pubkeys?: unknown; fetchedAt?: unknown };
    if (!Array.isArray(parsed.pubkeys)) return undefined;
    const pubkeys = validPubkeys(parsed.pubkeys);
    return pubkeys.length ? { pubkeys, fetchedAt: typeof parsed.fetchedAt === "number" ? parsed.fetchedAt : 0 } : undefined;
  } catch (error) {
    console.warn("Cached follow list could not be read", { root, error });
    return undefined;
  }
}

/** Store a root's confirmed follow list in NAP-STORAGE. */
export async function writeCachedFollows(write: TrustDeps["writeCache"], root: string, pubkeys: readonly string[], fetchedAt: number): Promise<void> {
  if (!write) return;
  try {
    await write(trustCacheKey(root), JSON.stringify({ pubkeys, fetchedAt }));
  } catch (error) {
    console.warn("Follow list could not be cached", { root, error });
  }
}

export type ViewerFollowsResolution = {
  follows: string[];
  source: TrustSource | "signed-out";
  degraded: boolean;
  confirmed: boolean;
};

/**
 * Resolve a viewer's follow list through NAP-IDENTITY. A live success (even an
 * empty list) is authoritative and refreshes the root's cache. Only a failed
 * live read may fall back to that same root's previously confirmed cache; it
 * never substitutes another root's list or widens to every author.
 */
export async function resolveViewerFollows(deps: TrustDeps, viewer: string, now = deps.now?.() ?? Date.now()): Promise<ViewerFollowsResolution> {
  const normalized = validPubkeys([viewer])[0] ?? "";
  if (!normalized) return { follows: [], source: "signed-out", degraded: false, confirmed: false };
  try {
    const follows = validPubkeys(await deps.getFollows());
    if (follows.length) await writeCachedFollows(deps.writeCache, normalized, follows, now);
    return { follows, source: "identity", degraded: false, confirmed: true };
  } catch (error) {
    console.warn("Connected account follow list could not be read", { error });
    const cached = await readCachedFollows(deps.readCache, normalized);
    if (cached) return { follows: cached.pubkeys, source: "cache", degraded: true, confirmed: false };
    return { follows: [], source: "none", degraded: true, confirmed: false };
  }
}

type AnchorLive = { pubkeys: string[]; degraded: boolean };

async function queryAnchorLive(deps: TrustDeps, anchor: string): Promise<AnchorLive> {
  try {
    const response = await deps.query(
      [{ kinds: [FOLLOW_KIND], authors: [anchor], limit: 1 }],
      { authors: [anchor], limit: 1, timeoutMs: QUERY_TIMEOUT_MS }
    );
    return {
      pubkeys: contactPubkeysFromEvents(response.events.map(({ event }) => event), anchor),
      degraded: Boolean(response.error || response.incomplete)
    };
  } catch (error) {
    console.warn("NOSTROCKET follow list query failed", { error });
    return { pubkeys: [], degraded: true };
  }
}

/**
 * Resolve cached trust inputs immediately, before any live revalidation: useful
 * for rendering and discovery while kind 3 queries are still in flight. Returns
 * undefined when no previously confirmed list exists for either root.
 */
export async function resolveCachedTrustSet(deps: TrustDeps): Promise<TrustSet | undefined> {
  const now = deps.now?.() ?? Date.now();
  const anchor = NOSTROCKET_AUTHOR;
  let viewer = "";
  try {
    viewer = (await deps.getPublicKey()).trim().toLowerCase();
  } catch (error) {
    console.warn("Connected identity could not be read", { error });
  }
  if (!HEX_64.test(viewer)) viewer = "";

  const [anchorCache, viewerCache] = await Promise.all([
    readCachedFollows(deps.readCache, anchor),
    viewer && viewer !== anchor ? readCachedFollows(deps.readCache, viewer) : Promise.resolve(undefined)
  ]);
  const sameRoot = viewer === anchor;
  const effectiveAnchorCache = anchorCache;
  const effectiveViewerCache = sameRoot ? anchorCache : viewerCache;
  if (!effectiveAnchorCache && !effectiveViewerCache) return undefined;

  const anchorFollows = effectiveAnchorCache?.pubkeys ?? [];
  const viewerFollows = !viewer ? [] : sameRoot ? anchorFollows : effectiveViewerCache?.pubkeys ?? [];
  const anchorSource: TrustSource = effectiveAnchorCache ? "cache" : "none";
  const viewerSource: TrustSource | "signed-out" = !viewer
    ? "signed-out"
    : sameRoot
      ? anchorSource
      : effectiveViewerCache
        ? "cache"
        : "none";
  return buildTrustSet({
    anchor,
    viewer,
    anchorFollows,
    viewerFollows,
    anchorSource,
    viewerSource,
    anchorDegraded: true,
    viewerDegraded: Boolean(viewer),
    fetchedAt: effectiveAnchorCache?.fetchedAt ?? effectiveViewerCache?.fetchedAt ?? now
  });
}

/**
 * Resolve both web-of-trust roots. The connected user's list comes from
 * NAP-IDENTITY; the NOSTROCKET author's list from NAP-OUTBOX, or from
 * NAP-IDENTITY when the connected user is that author. Both live list reads run
 * concurrently. A root whose list cannot be confirmed falls back to its own
 * cached list, then to the root alone — it never widens to every author.
 */
export async function resolveTrustSet(deps: TrustDeps): Promise<TrustSet> {
  const anchor = NOSTROCKET_AUTHOR;
  const now = deps.now?.() ?? Date.now();
  let viewer = "";
  try {
    viewer = (await deps.getPublicKey()).trim().toLowerCase();
  } catch (error) {
    console.warn("Connected identity could not be read", { error });
  }
  if (!HEX_64.test(viewer)) viewer = "";

  let anchorFollows: string[] = [];
  let viewerFollows: string[] = [];
  let anchorSource: TrustSource = "none";
  let viewerSource: TrustSource | "signed-out" = viewer ? "none" : "signed-out";
  let anchorDegraded = false;
  let viewerDegraded = false;
  let fetchedAt = now;

  if (viewer === anchor) {
    let identityFollows: string[] = [];
    let identityRead = false;
    try {
      identityFollows = validPubkeys(await deps.getFollows());
      identityRead = true;
    } catch (error) {
      console.warn("Connected account follow list could not be read", { error });
    }
    if (identityFollows.length) {
      // One shell-resolved list serves both roots.
      anchorFollows = identityFollows;
      viewerFollows = identityFollows;
      anchorSource = "identity";
      viewerSource = "identity";
      await writeCachedFollows(deps.writeCache, anchor, identityFollows, now);
    } else {
      // An empty identity result is ambiguous, so the anchor list is confirmed through the outbox.
      const live = await queryAnchorLive(deps, anchor);
      anchorFollows = live.pubkeys;
      anchorDegraded = live.degraded;
      if (anchorFollows.length) {
        anchorSource = "outbox";
        await writeCachedFollows(deps.writeCache, anchor, anchorFollows, now);
      } else {
        const cached = await readCachedFollows(deps.readCache, anchor);
        if (cached) {
          anchorFollows = cached.pubkeys;
          anchorSource = "cache";
          fetchedAt = cached.fetchedAt;
        }
        anchorDegraded = true;
      }
      viewerFollows = anchorFollows;
      viewerSource = anchorSource;
      viewerDegraded = !identityRead || anchorSource !== "outbox";
    }
  } else {
    const anchorLivePromise = queryAnchorLive(deps, anchor);
    const viewerLivePromise: Promise<ViewerFollowsResolution> = viewer
      ? resolveViewerFollows(deps, viewer, now)
      : Promise.resolve({ follows: [], source: "signed-out", degraded: false, confirmed: false });
    const [anchorLive, viewerLive] = await Promise.all([anchorLivePromise, viewerLivePromise]);

    anchorFollows = anchorLive.pubkeys;
    anchorDegraded = anchorLive.degraded;
    if (anchorFollows.length) {
      anchorSource = "outbox";
      await writeCachedFollows(deps.writeCache, anchor, anchorFollows, now);
    } else {
      const cached = await readCachedFollows(deps.readCache, anchor);
      if (cached) {
        anchorFollows = cached.pubkeys;
        anchorSource = "cache";
        fetchedAt = cached.fetchedAt;
      }
      anchorDegraded = true;
    }
    viewerFollows = viewerLive.follows;
    viewerSource = viewerLive.source;
    viewerDegraded = viewerLive.degraded;
  }

  return buildTrustSet({
    anchor,
    viewer,
    anchorFollows,
    viewerFollows,
    anchorSource,
    viewerSource,
    anchorDegraded,
    viewerDegraded,
    fetchedAt
  });
}
