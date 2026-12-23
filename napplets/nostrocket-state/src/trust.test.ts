import { describe, expect, it, vi } from "vitest";
import {
  AUTHOR_CHUNK,
  NOSTROCKET_AUTHOR,
  buildTrustSet,
  contactPubkeysFromEvents,
  isTrustedAuthor,
  queryEventsByAuthors,
  resolveCachedTrustSet,
  resolveTrustSet,
  splitTrustedEvents,
  trustCacheKey,
  trustSummaryFor,
  type NostrEvent,
  type TrustDeps
} from "./trust";

const pubkey = (n: number): string => n.toString(16).padStart(64, "0");

const event = (changes: Partial<NostrEvent> = {}): NostrEvent => ({
  id: "1".repeat(64),
  pubkey: pubkey(1),
  created_at: 1,
  kind: 3,
  tags: [],
  content: "",
  sig: "0".repeat(128),
  ...changes
});

const followList = (author: string, follows: string[], createdAt = 1, id = "1".repeat(64)): NostrEvent =>
  event({ id, pubkey: author, created_at: createdAt, tags: follows.map((p) => ["p", p, "wss://relay.example", "pet"]) });

const rocket = (author: string, identifier: string, id = "2".repeat(64)): NostrEvent =>
  event({ id, pubkey: author, kind: 31108, tags: [["d", identifier]] });

const emptyTrust = buildTrustSet({
  viewer: "",
  anchorFollows: [],
  viewerFollows: [],
  anchorSource: "none",
  viewerSource: "signed-out",
  anchorDegraded: false,
  viewerDegraded: false,
  fetchedAt: 0
});

type Recorded = { filters: Record<string, unknown>[]; options: Record<string, unknown> };

const deps = (overrides: Partial<TrustDeps> = {}): TrustDeps & { queries: Recorded[] } => {
  const queries: Recorded[] = [];
  return {
    queries,
    getPublicKey: async () => "",
    getFollows: async () => [],
    query: async (filters, options) => {
      queries.push({ filters, options });
      return { events: [] };
    },
    ...overrides
  };
};

describe("contactPubkeysFromEvents", () => {
  it("reads the newest kind 3 list for the requested author", () => {
    const stale = followList(NOSTROCKET_AUTHOR, [pubkey(2)], 1, "1".repeat(64));
    const fresh = followList(NOSTROCKET_AUTHOR, [pubkey(3)], 2, "2".repeat(64));
    expect(contactPubkeysFromEvents([stale, fresh], NOSTROCKET_AUTHOR)).toEqual([pubkey(3)]);
    expect(contactPubkeysFromEvents([fresh, stale], NOSTROCKET_AUTHOR)).toEqual([pubkey(3)]);
  });

  it("breaks equal timestamps with the lexically larger event id", () => {
    const low = followList(NOSTROCKET_AUTHOR, [pubkey(2)], 5, "a".repeat(64));
    const high = followList(NOSTROCKET_AUTHOR, [pubkey(3)], 5, "f".repeat(64));
    expect(contactPubkeysFromEvents([low, high], NOSTROCKET_AUTHOR)).toEqual([pubkey(3)]);
  });

  it("ignores other kinds and other authors", () => {
    const otherAuthor = followList(pubkey(9), [pubkey(2)]);
    const otherKind = event({ pubkey: NOSTROCKET_AUTHOR, kind: 1, tags: [["p", pubkey(2)]] });
    expect(contactPubkeysFromEvents([otherAuthor, otherKind], NOSTROCKET_AUTHOR)).toEqual([]);
  });

  it("keeps only well-formed p tags and removes duplicates", () => {
    const list = event({
      pubkey: NOSTROCKET_AUTHOR,
      tags: [["p", pubkey(2)], ["p", pubkey(2)], ["p", "not-hex"], ["p", " "], ["p"], ["e", pubkey(3)], ["p", pubkey(4).toUpperCase()]]
    });
    expect(contactPubkeysFromEvents([list], NOSTROCKET_AUTHOR)).toEqual([pubkey(2), pubkey(4)]);
  });
});

describe("buildTrustSet", () => {
  it("unions both roots with both follow lists", () => {
    const trust = buildTrustSet({
      viewer: pubkey(7),
      anchorFollows: [pubkey(2), pubkey(3)],
      viewerFollows: [pubkey(3), pubkey(4)],
      anchorSource: "outbox",
      viewerSource: "identity",
      anchorDegraded: false,
      viewerDegraded: false,
      fetchedAt: 1
    });
    expect([...trust.trusted].sort()).toEqual([NOSTROCKET_AUTHOR, pubkey(2), pubkey(3), pubkey(4), pubkey(7)].sort());
    expect(isTrustedAuthor(trust, NOSTROCKET_AUTHOR)).toBe(true);
    expect(isTrustedAuthor(trust, pubkey(7))).toBe(true);
    expect(isTrustedAuthor(trust, pubkey(5))).toBe(false);
  });

  it("drops malformed entries and normalizes case", () => {
    const trust = buildTrustSet({
      viewer: "nope",
      anchorFollows: ["nope", pubkey(2).toUpperCase()],
      viewerFollows: [""],
      anchorSource: "outbox",
      viewerSource: "signed-out",
      anchorDegraded: false,
      viewerDegraded: false,
      fetchedAt: 1
    });
    expect(trust.viewer).toBe("");
    expect(trust.anchorFollows).toEqual([pubkey(2)]);
    expect([...trust.trusted]).toEqual([NOSTROCKET_AUTHOR, pubkey(2)]);
  });
});

describe("splitTrustedEvents", () => {
  it("keeps trusted authors and counts untrusted rocket coordinates once", () => {
    const trust = buildTrustSet({
      viewer: "",
      anchorFollows: [pubkey(2)],
      viewerFollows: [],
      anchorSource: "outbox",
      viewerSource: "signed-out",
      anchorDegraded: false,
      viewerDegraded: false,
      fetchedAt: 1
    });
    const trusted = rocket(pubkey(2), "KEEP");
    const spam = rocket(pubkey(9), "SPAM");
    const spamRevision = rocket(pubkey(9), "SPAM", "3".repeat(64));
    const otherSpam = rocket(pubkey(9), "OTHER");
    const result = splitTrustedEvents([trusted, spam, spamRevision, otherSpam], trust);
    expect(result.trusted).toEqual([trusted]);
    expect([...result.hidden].sort()).toEqual([`31108:${pubkey(9)}:OTHER`, `31108:${pubkey(9)}:SPAM`].sort());
  });

  it("ignores untrusted events that are not well-formed rockets", () => {
    const note = event({ pubkey: pubkey(9), kind: 1, tags: [["d", "SPAM"]] });
    const noIdentifier = event({ pubkey: pubkey(9), kind: 31108, tags: [["mission", "none"]] });
    const badPubkey = event({ pubkey: "not-hex", kind: 31108, tags: [["d", "SPAM"]] });
    expect(splitTrustedEvents([note, noIdentifier, badPubkey], emptyTrust).hidden.size).toBe(0);
  });
});

describe("queryEventsByAuthors", () => {
  it("chunks authors and deduplicates events by id", async () => {
    const authors = Array.from({ length: AUTHOR_CHUNK * 2 + 5 }, (_, index) => pubkey(index + 2));
    const shared = rocket(pubkey(2), "SHARED");
    const query = vi.fn(async (filters: Record<string, unknown>[], options: Record<string, unknown>) => {
      const requested = filters[0].authors as string[];
      expect(options).toMatchObject({ authors: requested, limit: 500, timeoutMs: 8000 });
      expect(requested.length).toBeLessThanOrEqual(AUTHOR_CHUNK);
      return { events: [{ event: shared }, { event: rocket(requested[0], `R${requested[0].slice(-2)}`) }] };
    });
    const result = await queryEventsByAuthors(query, [31108], authors);
    expect(query).toHaveBeenCalledTimes(3);
    expect(result.events.filter(({ id }) => id === shared.id)).toHaveLength(1);
    expect(result.incomplete).toBe(false);
    expect(result.error).toBeUndefined();
  });

  it("does not query without authors", async () => {
    const query = vi.fn(async () => ({ events: [] }));
    await expect(queryEventsByAuthors(query, [31108], [])).resolves.toEqual({ events: [], incomplete: false, error: undefined });
    expect(query).not.toHaveBeenCalled();
  });

  it("surfaces partial results and thrown queries", async () => {
    const authors = Array.from({ length: AUTHOR_CHUNK + 1 }, (_, index) => pubkey(index + 2));
    let call = 0;
    const query = vi.fn(async (_filters: Record<string, unknown>[], options: Record<string, unknown>) => {
      call += 1;
      expect(options).toMatchObject({ limit: 10, timeoutMs: 100 });
      if (call === 1) return { events: [{ event: rocket(authors[0], "OK") }], incomplete: true };
      throw new Error("relay refused");
    });
    const result = await queryEventsByAuthors(query, [31108], authors, { limit: 10, timeoutMs: 100 });
    expect(query).toHaveBeenCalledTimes(2);
    expect(result.events).toHaveLength(1);
    expect(result.incomplete).toBe(true);
    expect(result.error).toBe("relay refused");
  });
});

describe("resolveTrustSet", () => {
  const anchorList = (follows: string[]): NostrEvent => followList(NOSTROCKET_AUTHOR, follows);

  it("uses only the NOSTROCKET list when signed out", async () => {
    const getFollows = vi.fn(async () => [pubkey(4)]);
    const d = deps({ getFollows });
    d.query = async (filters, options) => {
      d.queries.push({ filters, options });
      return { events: [{ event: anchorList([pubkey(2), pubkey(3)]) }] };
    };
    const trust = await resolveTrustSet(d);
    expect(getFollows).not.toHaveBeenCalled();
    expect(trust.viewer).toBe("");
    expect(trust.viewerSource).toBe("signed-out");
    expect(trust.anchorSource).toBe("outbox");
    expect([...trust.trusted].sort()).toEqual([NOSTROCKET_AUTHOR, pubkey(2), pubkey(3)].sort());
    expect(d.queries[0].filters[0]).toEqual({ kinds: [3], authors: [NOSTROCKET_AUTHOR], limit: 1 });
  });

  it("reads one shell-resolved list when the connected user is the NOSTROCKET author", async () => {
    const query = vi.fn(async () => ({ events: [] }));
    const writeCache = vi.fn(async () => undefined);
    const d = deps({
      getPublicKey: async () => NOSTROCKET_AUTHOR,
      getFollows: async () => [pubkey(2), pubkey(3)],
      query,
      writeCache,
      now: () => 42
    });
    const trust = await resolveTrustSet(d);
    expect(query).not.toHaveBeenCalled();
    expect(trust.anchorSource).toBe("identity");
    expect(trust.viewerSource).toBe("identity");
    expect(trust.anchorFollows).toEqual([pubkey(2), pubkey(3)]);
    expect(trust.viewerFollows).toEqual([pubkey(2), pubkey(3)]);
    expect(trust.anchorDegraded).toBe(false);
    expect(writeCache).toHaveBeenCalledWith(trustCacheKey(NOSTROCKET_AUTHOR), JSON.stringify({ pubkeys: [pubkey(2), pubkey(3)], fetchedAt: 42 }));
  });

  it("confirms an empty identity list through the outbox for the NOSTROCKET author", async () => {
    const d = deps({
      getPublicKey: async () => NOSTROCKET_AUTHOR,
      getFollows: async () => [],
      query: async () => ({ events: [{ event: anchorList([pubkey(2)]) }] })
    });
    const trust = await resolveTrustSet(d);
    expect(trust.anchorSource).toBe("outbox");
    expect(trust.viewerSource).toBe("outbox");
    expect([...trust.trusted].sort()).toEqual([NOSTROCKET_AUTHOR, pubkey(2)].sort());
  });

  it("unions both lists when another account is signed in", async () => {
    const d = deps({
      getPublicKey: async () => pubkey(7),
      getFollows: async () => [pubkey(4)],
      query: async () => ({ events: [{ event: anchorList([pubkey(2)]) }] })
    });
    const trust = await resolveTrustSet(d);
    expect(trust.viewer).toBe(pubkey(7));
    expect(trust.viewerSource).toBe("identity");
    expect(trust.anchorSource).toBe("outbox");
    expect([...trust.trusted].sort()).toEqual([NOSTROCKET_AUTHOR, pubkey(2), pubkey(4), pubkey(7)].sort());
  });

  it("falls back to the cached NOSTROCKET list when its query fails", async () => {
    const d = deps({
      getPublicKey: async () => pubkey(7),
      getFollows: async () => [pubkey(4)],
      query: async () => { throw new Error("offline"); },
      readCache: async (root) => JSON.stringify({ pubkeys: [pubkey(2)], fetchedAt: 7 })
    });
    const trust = await resolveTrustSet(d);
    expect(trust.anchorSource).toBe("cache");
    expect(trust.anchorDegraded).toBe(true);
    expect(trust.fetchedAt).toBe(7);
    expect(isTrustedAuthor(trust, pubkey(2))).toBe(true);
    expect(isTrustedAuthor(trust, pubkey(4))).toBe(true);
  });

  it("fails closed to both roots when no NOSTROCKET list can be confirmed", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const d = deps({
      getPublicKey: async () => pubkey(7),
      getFollows: async () => [],
      query: async () => ({ events: [], error: "relay timeout" })
    });
    const trust = await resolveTrustSet(d);
    expect(trust.anchorSource).toBe("none");
    expect(trust.anchorDegraded).toBe(true);
    expect([...trust.trusted].sort()).toEqual([NOSTROCKET_AUTHOR, pubkey(7)].sort());
    warn.mockRestore();
  });

  it("marks an incomplete NOSTROCKET answer as degraded", async () => {
    const d = deps({ query: async () => ({ events: [{ event: anchorList([pubkey(2)]) }], incomplete: true }) });
    const trust = await resolveTrustSet(d);
    expect(trust.anchorSource).toBe("outbox");
    expect(trust.anchorDegraded).toBe(true);
  });

  it("keeps the signed-in root trusted when its follow list cannot be read", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const d = deps({
      getPublicKey: async () => pubkey(7),
      getFollows: async () => { throw new Error("denied"); },
      query: async () => ({ events: [{ event: anchorList([pubkey(2)]) }] })
    });
    const trust = await resolveTrustSet(d);
    expect(trust.viewerSource).toBe("none");
    expect(trust.viewerDegraded).toBe(true);
    expect(isTrustedAuthor(trust, pubkey(7))).toBe(true);
    expect(isTrustedAuthor(trust, pubkey(2))).toBe(true);
    warn.mockRestore();
  });

  it("treats an unreadable identity as signed out", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const getFollows = vi.fn(async () => [pubkey(4)]);
    const d = deps({ getPublicKey: async () => { throw new Error("no identity domain"); }, getFollows });
    const trust = await resolveTrustSet(d);
    expect(getFollows).not.toHaveBeenCalled();
    expect(trust.viewer).toBe("");
    expect(trust.viewerSource).toBe("signed-out");
    warn.mockRestore();
  });

  it("survives storage failures", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const d = deps({
      query: async () => ({ events: [{ event: anchorList([pubkey(2)]) }] }),
      readCache: async () => { throw new Error("storage denied"); },
      writeCache: async () => { throw new Error("storage denied"); }
    });
    const trust = await resolveTrustSet(d);
    expect(trust.anchorSource).toBe("outbox");
    expect(isTrustedAuthor(trust, pubkey(2))).toBe(true);
    warn.mockRestore();
  });
});

describe("concurrent and cached trust resolution", () => {
  const anchorList = (follows: string[]): NostrEvent => followList(NOSTROCKET_AUTHOR, follows);

  it("starts the anchor and viewer follow reads concurrently", async () => {
    let resolveAnchor!: (value: { events: { event: NostrEvent }[] }) => void;
    let resolveFollows!: (value: string[]) => void;
    const anchorResponse = new Promise<{ events: { event: NostrEvent }[] }>((resolve) => { resolveAnchor = resolve; });
    const followsResponse = new Promise<string[]>((resolve) => { resolveFollows = resolve; });
    const query = vi.fn(() => anchorResponse);
    const getFollows = vi.fn(() => followsResponse);
    const d = deps({ getPublicKey: async () => pubkey(7), query, getFollows, now: () => 20 });
    let settled = false;
    const promise = resolveTrustSet(d).then((trust) => { settled = true; return trust; });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(query).toHaveBeenCalledTimes(1);
    expect(getFollows).toHaveBeenCalledTimes(1);
    expect(settled).toBe(false);

    resolveFollows([pubkey(4)]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(settled).toBe(false);
    resolveAnchor({ events: [{ event: anchorList([pubkey(2)]) }] });
    const trust = await promise;
    expect(trust.anchorSource).toBe("outbox");
    expect(trust.viewerSource).toBe("identity");
    expect([...trust.trusted].sort()).toEqual([NOSTROCKET_AUTHOR, pubkey(2), pubkey(4), pubkey(7)].sort());
  });

  it("uses live viewer follows instead of stale viewer cache and refreshes the viewer cache", async () => {
    const readCache = vi.fn(async () => JSON.stringify({ pubkeys: [pubkey(5)], fetchedAt: 9 }));
    const writeCache = vi.fn(async () => undefined);
    const d = deps({
      getPublicKey: async () => pubkey(7),
      getFollows: async () => [pubkey(4)],
      query: async () => ({ events: [{ event: anchorList([pubkey(2)]) }] }),
      readCache,
      writeCache,
      now: () => 30
    });
    const trust = await resolveTrustSet(d);
    expect(trust.viewerFollows).toEqual([pubkey(4)]);
    expect(trust.viewerSource).toBe("identity");
    expect(trust.viewerDegraded).toBe(false);
    expect(isTrustedAuthor(trust, pubkey(5))).toBe(false);
    expect(readCache).not.toHaveBeenCalled();
    expect(writeCache).toHaveBeenCalledWith(trustCacheKey(pubkey(7)), JSON.stringify({ pubkeys: [pubkey(4)], fetchedAt: 30 }));
    expect(writeCache).toHaveBeenCalledWith(trustCacheKey(NOSTROCKET_AUTHOR), JSON.stringify({ pubkeys: [pubkey(2)], fetchedAt: 30 }));
  });

  it("falls back to cached viewer follows for the same pubkey when identity fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const readCache = vi.fn(async (key: string) => key === trustCacheKey(pubkey(7)) ? JSON.stringify({ pubkeys: [pubkey(5)], fetchedAt: 11 }) : null);
    const d = deps({
      getPublicKey: async () => pubkey(7),
      getFollows: async () => { throw new Error("identity offline"); },
      query: async () => ({ events: [{ event: anchorList([pubkey(2)]) }] }),
      readCache
    });
    const trust = await resolveTrustSet(d);
    expect(trust.viewerSource).toBe("cache");
    expect(trust.viewerDegraded).toBe(true);
    expect(trust.viewerFollows).toEqual([pubkey(5)]);
    expect(isTrustedAuthor(trust, pubkey(5))).toBe(true);
    expect(isTrustedAuthor(trust, pubkey(2))).toBe(true);
    expect(readCache).toHaveBeenCalledWith(trustCacheKey(pubkey(7)));
    expect(trustSummaryFor(trust, new Set(), false)).toContain("signed-in follow list offline, cached list in use");
    warn.mockRestore();
  });

  it("does not widen a confirmed empty viewer list with stale cache", async () => {
    const readCache = vi.fn(async () => JSON.stringify({ pubkeys: [pubkey(5)], fetchedAt: 12 }));
    const d = deps({
      getPublicKey: async () => pubkey(7),
      getFollows: async () => [],
      query: async () => ({ events: [{ event: anchorList([pubkey(2)]) }] }),
      readCache
    });
    const trust = await resolveTrustSet(d);
    expect(trust.viewerFollows).toEqual([]);
    expect(trust.viewerSource).toBe("identity");
    expect(trust.viewerDegraded).toBe(false);
    expect(isTrustedAuthor(trust, pubkey(5))).toBe(false);
    expect(readCache).not.toHaveBeenCalled();
  });

  it("never uses another root's cached list as viewer follows", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const readCache = vi.fn(async (key: string) => key === trustCacheKey(NOSTROCKET_AUTHOR) ? JSON.stringify({ pubkeys: [pubkey(2)], fetchedAt: 8 }) : null);
    const d = deps({
      getPublicKey: async () => pubkey(7),
      getFollows: async () => { throw new Error("identity offline"); },
      query: async () => { throw new Error("relay offline"); },
      readCache
    });
    const trust = await resolveTrustSet(d);
    expect(trust.anchorSource).toBe("cache");
    expect(trust.anchorDegraded).toBe(true);
    expect(trust.anchorFollows).toEqual([pubkey(2)]);
    expect(trust.viewerSource).toBe("none");
    expect(trust.viewerDegraded).toBe(true);
    expect(trust.viewerFollows).toEqual([]);
    expect(isTrustedAuthor(trust, pubkey(2))).toBe(true);
    expect(readCache).toHaveBeenCalledWith(trustCacheKey(NOSTROCKET_AUTHOR));
    expect(readCache).toHaveBeenCalledWith(trustCacheKey(pubkey(7)));
    warn.mockRestore();
  });

  it("returns cached trust inputs immediately with cached degradation", async () => {
    const readCache = vi.fn(async (key: string) => key === trustCacheKey(NOSTROCKET_AUTHOR)
      ? JSON.stringify({ pubkeys: [pubkey(2)], fetchedAt: 3 })
      : key === trustCacheKey(pubkey(7))
        ? JSON.stringify({ pubkeys: [pubkey(4)], fetchedAt: 4 })
        : null);
    const trust = await resolveCachedTrustSet(deps({ getPublicKey: async () => pubkey(7), readCache, now: () => 99 }));
    expect(trust).toBeDefined();
    expect(trust!.anchorFollows).toEqual([pubkey(2)]);
    expect(trust!.viewerFollows).toEqual([pubkey(4)]);
    expect(trust!.anchorSource).toBe("cache");
    expect(trust!.viewerSource).toBe("cache");
    expect(trust!.anchorDegraded).toBe(true);
    expect(trust!.viewerDegraded).toBe(true);
    expect(trust!.fetchedAt).toBe(3);
    const summary = trustSummaryFor(trust, new Set(["31108:" + pubkey(9) + ":SPAM"]), true);
    expect(summary).toContain("NOSTROCKET follow list offline, cached list in use");
    expect(summary).toContain("signed-in follow list offline, cached list in use");
    expect(summary).toContain("at least 1 hidden outside the web of trust");
  });

  it("returns undefined cached trust when no confirmed list exists", async () => {
    await expect(resolveCachedTrustSet(deps({ getPublicKey: async () => pubkey(7), readCache: async () => null }))).resolves.toBeUndefined();
  });
});
