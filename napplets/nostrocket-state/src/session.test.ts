import { afterEach, describe, expect, it, vi } from "vitest";
import fixture from "./fixtures/nostrocket-state.json";
import { NOSTROCKET_AUTHOR, NOSTROCKET_COORDINATE } from "./rockets";
import { createSession, IDENTITY_CHANGE_DEBOUNCE_MS, RELAY_HINTS, type NostrocketSession, type PickerView, type SessionDeps, type SessionListeners, type SessionQuery, type StateView } from "./session";
import type { NostrEvent } from "./state";
import { trustCacheKey } from "./trust";

const pk = (n: number): string => n.toString(16).padStart(64, "0");
const coordinateOf = (author: string, identifier: string): string => `31108:${author}:${identifier}`;
const anchorState = fixture as NostrEvent;

const makeStateEvent = (
  author: string,
  identifier: string,
  idChar: string,
  merits: Array<[owner: string, requestId: string, amount: string]> = []
): NostrEvent => ({
  id: idChar.repeat(64),
  pubkey: author,
  created_at: 100,
  kind: 31108,
  tags: [
    ["d", identifier],
    ["ruleset", "334000"],
    ["mission", `${identifier} mission`],
    ...merits.map(([owner, requestId, amount]) => ["merit", `${owner}:${requestId}:0:0:${amount}`])
  ],
  content: "",
  sig: "a".repeat(128)
});

const followEvent = (author: string, follows: string[]): NostrEvent => ({
  id: "f".repeat(64),
  pubkey: author,
  created_at: 10,
  kind: 3,
  tags: follows.map((follow) => ["p", follow]),
  content: "",
  sig: "0".repeat(128)
});

const relayObservation = (url: string): NostrEvent => ({
  id: "e".repeat(64),
  pubkey: pk(99),
  created_at: 1,
  kind: 30166,
  tags: [["d", url], ["n", "clearnet"], ["rtt-read", "25"]],
  content: "",
  sig: "0".repeat(128)
});

const profileEvent = (author: string, content: Record<string, unknown>, idChar = "b"): NostrEvent => ({
  id: idChar.repeat(64),
  pubkey: author,
  created_at: 1,
  kind: 0,
  tags: [],
  content: JSON.stringify(content),
  sig: "0".repeat(128)
});

const pendingRequestEvent = (coordinate: string, idChar: string, requester: string, merits: string): NostrEvent => ({
  id: idChar.repeat(64),
  pubkey: requester,
  created_at: 100,
  kind: 1409,
  tags: [["a", coordinate], ["merits", merits], ["problem", "", "Fix the thing"]],
  content: "",
  sig: "0".repeat(128)
});

type QueryResult = Awaited<ReturnType<SessionQuery>>;
type QueryHandler = (filters: Record<string, unknown>[], options: Record<string, unknown>) => Promise<QueryResult>;
type QueryCall = { filters: Record<string, unknown>[]; options: Record<string, unknown> };
type FakeSub = {
  filters: Record<string, unknown>[];
  options: Record<string, unknown>;
  close: ReturnType<typeof vi.fn>;
  emitEvent(event: NostrEvent): void;
  emitClosed(reason?: unknown): void;
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const wait = (ms = 0): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const flush = async (turns = 4): Promise<void> => {
  for (let index = 0; index < turns; index += 1) await wait(0);
};
const kindOf = (filters: Record<string, unknown>[]): number => {
  const kinds = (filters[0] as Record<string, unknown> | undefined)?.kinds;
  return Array.isArray(kinds) ? Number(kinds[0]) : NaN;
};
const callKind = (call: QueryCall): number => kindOf(call.filters);
const callAuthors = (call: QueryCall): string[] | undefined => {
  const authors = (call.filters[0] as Record<string, unknown>).authors;
  return Array.isArray(authors) ? authors as string[] : undefined;
};

function baseHandler(overrides: {
  nip66?: () => Promise<QueryResult>;
  anchor?: () => Promise<QueryResult>;
  census?: () => Promise<QueryResult>;
  trusted?: (authors: string[], options: Record<string, unknown>) => Promise<QueryResult>;
  pending?: (coordinate: string) => Promise<QueryResult>;
} = {}): QueryHandler {
  return async (filters, options) => {
    const filter = filters[0] as Record<string, unknown>;
    const kind = kindOf(filters);
    if (kind === 30166) return overrides.nip66 ? overrides.nip66() : { events: [] };
    if (kind === 3) return overrides.anchor ? overrides.anchor() : { events: [] };
    if (kind === 31108) {
      const authors = filter.authors;
      if (Array.isArray(authors)) return overrides.trusted ? overrides.trusted(authors as string[], options) : { events: [] };
      return overrides.census ? overrides.census() : { events: [] };
    }
    if (kind === 1409) return overrides.pending ? overrides.pending(((filter["#a"] as string[]) ?? [])[0]) : { events: [] };
    return { events: [] };
  };
}

const activeSessions: NostrocketSession[] = [];
afterEach(() => {
  while (activeSessions.length) activeSessions.pop()?.dispose();
});

function makeHarness(config: {
  query: QueryHandler;
  subscribe?: (filters: Record<string, unknown>[], options: Record<string, unknown>, sub: FakeSub) => void;
  getPublicKey?: () => Promise<string>;
  getFollows?: () => Promise<string[]>;
  readCache?: SessionDeps["readCache"];
  writeCache?: SessionDeps["writeCache"];
  resourceBytes?: (url: string) => Promise<Blob>;
  debounceMs?: number;
}): {
  session: NostrocketSession;
  listeners: SessionListeners & {
    onBoot: ReturnType<typeof vi.fn>;
    onRender: ReturnType<typeof vi.fn>;
    onPicker: ReturnType<typeof vi.fn>;
    onAvatar: ReturnType<typeof vi.fn>;
    onError: ReturnType<typeof vi.fn>;
    onStatus: ReturnType<typeof vi.fn>;
  };
  calls: QueryCall[];
  subscriptions: FakeSub[];
  setHandler(handler: QueryHandler): void;
  createObjectUrl: ReturnType<typeof vi.fn>;
  revokeObjectUrl: ReturnType<typeof vi.fn>;
  query: ReturnType<typeof vi.fn>;
} {
  let handler = config.query;
  const calls: QueryCall[] = [];
  const subscriptions: FakeSub[] = [];
  let urlCounter = 0;
  const createObjectUrl = vi.fn(() => `blob:test-${++urlCounter}`);
  const revokeObjectUrl = vi.fn();
  const query = vi.fn(async (filters: Record<string, unknown>[], options: Record<string, unknown>) => {
    calls.push({ filters, options });
    return handler(filters, options);
  });
  const subscribe = vi.fn((filters: Record<string, unknown>[], options: Record<string, unknown>) => {
    const callbacks = new Map<string, (value: unknown) => void>();
    let closed = false;
    const close = vi.fn(() => { closed = true; });
    const sub: FakeSub = {
      filters,
      options,
      close,
      emitEvent(event) { callbacks.get("event")?.({ event }); },
      emitClosed(reason) { callbacks.get("closed")?.(reason); }
    };
    subscriptions.push(sub);
    if (config.subscribe) {
      setTimeout(() => {
        if (!closed) config.subscribe!(filters, options, sub);
      }, 0);
    }
    return {
      on(type: "event" | "closed", callback: (value: unknown) => void) { callbacks.set(type, callback); },
      close
    };
  });
  const listeners = {
    onBoot: vi.fn(),
    onRender: vi.fn(),
    onPicker: vi.fn(),
    onAvatar: vi.fn(),
    onError: vi.fn(),
    onStatus: vi.fn()
  };
  const deps: SessionDeps = {
    query,
    subscribe: subscribe as unknown as SessionDeps["subscribe"],
    getPublicKey: config.getPublicKey ?? (async () => pk(7)),
    getFollows: config.getFollows ?? (async () => []),
    readCache: config.readCache ?? (async () => null),
    writeCache: config.writeCache ?? (async () => undefined),
    resourceBytes: config.resourceBytes,
    createObjectUrl,
    revokeObjectUrl,
    debounceMs: config.debounceMs
  };
  const session = createSession(deps, listeners);
  activeSessions.push(session);
  return { session, listeners, calls, subscriptions, setHandler: (next) => { handler = next; }, createObjectUrl, revokeObjectUrl, query };
}

describe("nostrocket session loading", () => {
  it("starts state with relay hints and runs discovery, census, and trust without waiting for NIP-66", async () => {
    const nip66 = deferred<QueryResult>();
    const anchor = deferred<QueryResult>();
    const follows = deferred<string[]>();
    const pending = deferred<QueryResult>();
    const getFollows = vi.fn(() => follows.promise);
    const state = makeStateEvent(NOSTROCKET_AUTHOR, "NOSTROCKET", "1", [[pk(21), pk(31), "10"]]);
    const h = makeHarness({
      getFollows,
      query: baseHandler({
        nip66: () => nip66.promise,
        anchor: () => anchor.promise,
        census: async () => ({ events: [{ event: state }] }),
        pending: () => pending.promise
      })
    });
    const loadPromise = h.session.load();
    await flush();

    expect(h.calls.some((call) => callKind(call) === 30166)).toBe(true);
    expect(h.calls.some((call) => callKind(call) === 3)).toBe(true);
    const censusCall = h.calls.find((call) => callKind(call) === 31108 && !callAuthors(call));
    expect(censusCall?.options).toMatchObject({ relays: RELAY_HINTS });
    expect(getFollows).toHaveBeenCalledTimes(1);
    expect(h.subscriptions).toHaveLength(1);
    expect(h.subscriptions[0].options).toMatchObject({ relays: RELAY_HINTS });

    nip66.resolve({ events: [{ event: relayObservation("wss://discovered.example/") }] });
    await flush();
    expect(h.subscriptions[0].close).toHaveBeenCalled();
    expect(h.subscriptions.length).toBeGreaterThanOrEqual(2);
    const adopted = h.subscriptions[h.subscriptions.length - 1];
    expect(adopted.options.relays).toEqual(expect.arrayContaining(["wss://discovered.example/", ...RELAY_HINTS]));

    adopted.emitEvent(state);
    await flush();
    expect(h.listeners.onRender).toHaveBeenCalledWith(expect.objectContaining({ event: state, animate: true }));
    expect(h.calls.some((call) => callKind(call) === 1409)).toBe(true);
    expect(h.calls.some((call) => callKind(call) === 0)).toBe(false);
    expect(h.subscriptions.some((sub) => kindOf(sub.filters) === 0)).toBe(true);

    pending.resolve({ events: [] });
    follows.resolve([]);
    anchor.resolve({ events: [{ event: followEvent(NOSTROCKET_AUTHOR, []) }] });
    await loadPromise;
  });

  it("renders profile names before avatars complete and patches each avatar independently", async () => {
    const alice = pk(21);
    const bob = pk(22);
    const state = makeStateEvent(NOSTROCKET_AUTHOR, "NOSTROCKET", "1", [[alice, pk(31), "10"], [bob, pk(32), "5"]]);
    const resources = new Map<string, ReturnType<typeof deferred<Blob>>>();
    const alicePicture = "https://img.example/alice.png";
    const bobPicture = "https://img.example/bob.png";
    resources.set(alicePicture, deferred<Blob>());
    resources.set(bobPicture, deferred<Blob>());
    const resourceBytes = vi.fn((url: string) => resources.get(url)!.promise);
    const h = makeHarness({
      resourceBytes,
      subscribe: (filters, _options, sub) => {
        if (kindOf(filters) !== 0) return;
        const authors = ((filters[0] as Record<string, unknown>).authors as string[] | undefined) ?? [];
        for (const author of authors) {
          if (author === alice) sub.emitEvent(profileEvent(alice, { name: "Alice", picture: alicePicture }, "b"));
          if (author === bob) sub.emitEvent(profileEvent(bob, { name: "Bob", picture: bobPicture }, "c"));
        }
      },
      query: baseHandler({
        anchor: async () => ({ events: [{ event: followEvent(NOSTROCKET_AUTHOR, []) }] }),
        census: async () => ({ events: [{ event: state }] })
      })
    });
    await h.session.load();
    await flush();

    expect(resourceBytes).toHaveBeenCalledTimes(2);
    const namedBeforeAvatars = h.listeners.onRender.mock.calls.some((call: unknown[]) => {
      const view = call[0] as StateView;
      return view.profiles.get(alice)?.name === "Alice"
        && view.profiles.get(bob)?.name === "Bob"
        && view.avatarUrls.size === 0;
    });
    expect(namedBeforeAvatars).toBe(true);
    expect(h.listeners.onAvatar).not.toHaveBeenCalled();

    resources.get(alicePicture)!.resolve(new Blob(["alice"], { type: "image/png" }));
    await flush();
    const firstUrl = h.createObjectUrl.mock.results[0]?.value as string;
    expect(h.listeners.onAvatar).toHaveBeenCalledWith(alice, firstUrl);
    expect(h.session.getSnapshot().avatarUrls.get(alice)).toBe(firstUrl);
    expect(h.session.getSnapshot().avatarUrls.has(bob)).toBe(false);
    expect(h.listeners.onAvatar).toHaveBeenCalledTimes(1);

    resources.get(bobPicture)!.resolve(new Blob(["bob"], { type: "image/png" }));
    await flush();
    const secondUrl = h.createObjectUrl.mock.results[1]?.value as string;
    expect(h.listeners.onAvatar).toHaveBeenCalledWith(bob, secondUrl);
    expect(h.session.getSnapshot().avatarUrls.size).toBe(2);
  });

  it("streams holder profiles from subscription events without waiting for the stream to close", async () => {
    const alice = pk(21);
    const bob = pk(22);
    const state = makeStateEvent(NOSTROCKET_AUTHOR, "NOSTROCKET", "1", [[alice, pk(31), "10"], [bob, pk(32), "5"]]);
    const h = makeHarness({
      query: baseHandler({
        anchor: async () => ({ events: [{ event: followEvent(NOSTROCKET_AUTHOR, []) }] }),
        census: async () => ({ events: [{ event: state }] })
      })
    });
    await h.session.load();
    await flush();

    const profileSub = h.subscriptions.find((sub) => kindOf(sub.filters) === 0);
    expect(profileSub).toBeDefined();
    expect(h.calls.some((call) => callKind(call) === 0)).toBe(false);
    expect(profileSub!.close).not.toHaveBeenCalled();
    h.listeners.onRender.mockClear();

    profileSub!.emitEvent(profileEvent(alice, { name: "Alice" }, "b"));
    await flush();
    const partial = h.listeners.onRender.mock.calls.at(-1)?.[0] as StateView | undefined;
    expect(partial?.profiles.get(alice)?.name).toBe("Alice");
    expect(partial?.profiles.has(bob)).toBe(false);
    expect(profileSub!.close).not.toHaveBeenCalled();

    profileSub!.emitEvent(profileEvent(bob, { name: "Bob" }, "c"));
    await flush();
    const complete = h.listeners.onRender.mock.calls.at(-1)?.[0] as StateView | undefined;
    expect(complete?.profiles.get(alice)?.name).toBe("Alice");
    expect(complete?.profiles.get(bob)?.name).toBe("Bob");
    expect(profileSub!.close).toHaveBeenCalledOnce();
  });

  it("uses cached viewer follows immediately while revalidating live and fetches the discovery delta", async () => {
    const viewer = pk(7);
    const cachedFollow = pk(2);
    const liveFollow = pk(5);
    const anchorFollow = pk(3);
    const liveFollows = deferred<string[]>();
    const anchorResponse = deferred<QueryResult>();
    const getFollows = vi.fn(() => liveFollows.promise);
    const state = makeStateEvent(NOSTROCKET_AUTHOR, "NOSTROCKET", "1", [[pk(21), pk(31), "10"]]);
    const writeCache = vi.fn(async (_key: string, _value: string) => undefined);
    const h = makeHarness({
      getFollows,
      getPublicKey: async () => viewer,
      writeCache,
      readCache: async (key) => key === trustCacheKey(viewer) ? JSON.stringify({ pubkeys: [cachedFollow], fetchedAt: 5 }) : null,
      query: baseHandler({
        anchor: () => anchorResponse.promise,
        census: async () => ({ events: [{ event: state }] })
      })
    });
    let loadDone = false;
    const loadPromise = h.session.load().then(() => { loadDone = true; });
    await flush();
    await flush();

    expect(loadDone).toBe(true);
    const cachedSnapshot = h.session.getSnapshot();
    expect(cachedSnapshot.trust?.viewerFollows).toEqual([cachedFollow]);
    expect(cachedSnapshot.trust?.viewerSource).toBe("cache");
    expect(cachedSnapshot.trustSummary).toContain("signed-in follow list offline, cached list in use");
    const firstTrusted = h.calls.find((call) => callKind(call) === 31108 && callAuthors(call)?.includes(viewer));
    expect(firstTrusted && callAuthors(firstTrusted)).toContain(cachedFollow);
    expect(firstTrusted && callAuthors(firstTrusted)).not.toContain(liveFollow);

    liveFollows.resolve([liveFollow]);
    anchorResponse.resolve({ events: [{ event: followEvent(NOSTROCKET_AUTHOR, [anchorFollow]) }] });
    await flush();
    await flush();

    const liveSnapshot = h.session.getSnapshot();
    expect(liveSnapshot.trust?.viewerFollows).toEqual([liveFollow]);
    expect(liveSnapshot.trust?.viewerSource).toBe("identity");
    expect(liveSnapshot.trust?.viewerDegraded).toBe(false);
    expect(liveSnapshot.trustSummary).not.toContain("cached list in use");
    const deltaCall = h.calls.filter((call) => callKind(call) === 31108 && callAuthors(call)).at(-1);
    expect(callAuthors(deltaCall!)).toEqual(expect.arrayContaining([anchorFollow, liveFollow]));
    const viewerWrite = writeCache.mock.calls.find(([key]) => key === trustCacheKey(viewer));
    expect(viewerWrite).toBeDefined();
    expect(JSON.parse(viewerWrite![1])).toMatchObject({ pubkeys: [liveFollow], fetchedAt: expect.any(Number) });
    await loadPromise;
  });
});

describe("nostrocket account changes", () => {
  it("coalesces duplicate identity events and refreshes incrementally without reloading discovery, profiles, pending, or avatars", async () => {
    const viewerA = pk(7);
    const viewerB = pk(8);
    const anchorFollow = pk(2);
    const followedByA = pk(3);
    const followedByB = pk(4);
    const holder = pk(21);
    const currentState = makeStateEvent(NOSTROCKET_AUTHOR, "NOSTROCKET", "1", [[holder, pk(31), "10"]]);
    const rocketR = makeStateEvent(followedByA, "R", "4", [[holder, pk(32), "5"]]);
    const rocketS = makeStateEvent(followedByB, "S", "5", [[holder, pk(33), "5"]]);
    const rocketU = makeStateEvent(pk(9), "U", "6", [[holder, pk(34), "5"]]);
    let currentViewer = viewerA;
    let currentFollows = [followedByA];
    const getFollows = vi.fn(async () => currentFollows);
    const resourceBytes = vi.fn(async () => new Blob(["avatar"], { type: "image/png" }));
    const writeCache = vi.fn(async (_key: string, _value: string) => undefined);
    const h = makeHarness({
      debounceMs: 15,
      getFollows,
      getPublicKey: async () => currentViewer,
      writeCache,
      resourceBytes,
      subscribe: (filters, _options, sub) => {
        if (kindOf(filters) !== 0) return;
        const authors = ((filters[0] as Record<string, unknown>).authors as string[] | undefined) ?? [];
        if (authors.includes(holder)) sub.emitEvent(profileEvent(holder, { name: "Alice", picture: "https://img.example/a.png" }));
      },
      query: baseHandler({
        anchor: async () => ({ events: [{ event: followEvent(NOSTROCKET_AUTHOR, [anchorFollow]) }] }),
        census: async () => ({ events: [{ event: currentState }, { event: rocketR }, { event: rocketU }] }),
        trusted: async (authors) => ({ events: authors.includes(followedByB) ? [{ event: rocketS }] : [] })
      })
    });
    await h.session.load();
    await flush();
    const initial = h.session.getSnapshot();
    const initialAvatar = initial.avatarUrls.get(holder);
    expect(initialAvatar).toBeDefined();
    expect(initial.profiles.get(holder)?.name).toBe("Alice");
    expect(initial.rockets.map((rocket) => rocket.coordinate)).toEqual(expect.arrayContaining([NOSTROCKET_COORDINATE, coordinateOf(followedByA, "R")]));

    h.calls.length = 0;
    h.listeners.onBoot.mockClear();
    h.listeners.onRender.mockClear();
    h.listeners.onPicker.mockClear();
    h.listeners.onAvatar.mockClear();
    resourceBytes.mockClear();
    h.createObjectUrl.mockClear();
    h.revokeObjectUrl.mockClear();
    getFollows.mockClear();
    writeCache.mockClear();

    h.session.notifyIdentityChanged(viewerA);
    await wait(IDENTITY_CHANGE_DEBOUNCE_MS + 15);
    await flush();
    expect(getFollows).not.toHaveBeenCalled();
    expect(h.calls).toHaveLength(0);
    expect(h.listeners.onPicker).not.toHaveBeenCalled();

    currentViewer = viewerB;
    currentFollows = [followedByB];
    h.session.notifyIdentityChanged(viewerB);
    h.session.notifyIdentityChanged(viewerB);
    h.session.notifyIdentityChanged(pk(9));
    h.session.notifyIdentityChanged(viewerB);
    await wait(IDENTITY_CHANGE_DEBOUNCE_MS + 15);
    await flush();

    expect(getFollows).toHaveBeenCalledTimes(1);
    expect(h.calls.every((call) => callKind(call) === 31108 && callAuthors(call))).toBe(true);
    const delta = h.calls.find((call) => callKind(call) === 31108 && callAuthors(call));
    expect(callAuthors(delta!)).toEqual(expect.arrayContaining([viewerB, followedByB]));
    expect(callAuthors(delta!)).not.toContain(followedByA);
    expect(resourceBytes).not.toHaveBeenCalled();
    expect(h.createObjectUrl).not.toHaveBeenCalled();
    expect(h.revokeObjectUrl).not.toHaveBeenCalled();
    expect(h.listeners.onBoot).not.toHaveBeenCalled();
    expect(h.listeners.onRender).not.toHaveBeenCalled();
    expect(h.listeners.onPicker).toHaveBeenCalled();

    const updated = h.session.getSnapshot();
    expect(updated.trust?.viewer).toBe(viewerB);
    expect(updated.trust?.viewerFollows).toEqual([followedByB]);
    expect(updated.trust?.viewerSource).toBe("identity");
    expect(updated.trustSummary).not.toContain("cached list in use");
    expect(updated.selectedCoordinate).toBe(NOSTROCKET_COORDINATE);
    expect(updated.event?.id).toBe(currentState.id);
    expect(updated.profiles.get(holder)?.name).toBe("Alice");
    expect(updated.avatarUrls.get(holder)).toBe(initialAvatar);
    expect(updated.rockets.map((rocket) => rocket.coordinate)).toEqual(expect.arrayContaining([NOSTROCKET_COORDINATE, coordinateOf(followedByB, "S")]));
    expect(updated.rockets.map((rocket) => rocket.coordinate)).not.toContain(coordinateOf(followedByA, "R"));
    expect(updated.hiddenRockets.has(coordinateOf(followedByA, "R"))).toBe(true);
    expect(updated.hiddenRockets.has(coordinateOf(pk(9), "U"))).toBe(true);
    expect(writeCache).toHaveBeenCalledTimes(1);
    const [writtenKey, writtenValue] = writeCache.mock.calls[0] as [string, string];
    expect(writtenKey).toBe(trustCacheKey(viewerB));
    expect(JSON.parse(writtenValue)).toMatchObject({ pubkeys: [followedByB], fetchedAt: expect.any(Number) });
    const pickerView = h.listeners.onPicker.mock.calls.at(-1)?.[0] as PickerView | undefined;
    expect(pickerView?.rockets.map((rocket) => rocket.coordinate)).toEqual(expect.arrayContaining([NOSTROCKET_COORDINATE, coordinateOf(followedByB, "S")]));
    expect(pickerView?.trustSummary).not.toContain("cached list in use");
  });

  it("selects the next valid trusted rocket and reuses profiles, avatars, and pending requests when the selected rocket becomes untrusted", async () => {
    const viewerA = pk(7);
    const viewerB = pk(8);
    const followedByA = pk(3);
    const followedByB = pk(5);
    const holder = pk(21);
    const requester = pk(25);
    const nostrocketState = makeStateEvent(NOSTROCKET_AUTHOR, "NOSTROCKET", "1", [[holder, pk(31), "10"]]);
    const rocketR = makeStateEvent(followedByA, "R", "4", [[holder, pk(32), "5"]]);
    const pendingNostrocket = pendingRequestEvent(NOSTROCKET_COORDINATE, "9", requester, "5");
    let currentViewer = viewerA;
    let currentFollows = [followedByA];
    const getFollows = vi.fn(async () => currentFollows);
    const resourceBytes = vi.fn(async () => new Blob(["avatar"], { type: "image/png" }));
    const h = makeHarness({
      debounceMs: 15,
      getFollows,
      getPublicKey: async () => currentViewer,
      resourceBytes,
      subscribe: (filters, _options, sub) => {
        if (kindOf(filters) !== 0) return;
        const authors = ((filters[0] as Record<string, unknown>).authors as string[] | undefined) ?? [];
        if (authors.includes(holder)) sub.emitEvent(profileEvent(holder, { name: "Alice", picture: "https://img.example/a.png" }));
      },
      query: baseHandler({
        anchor: async () => ({ events: [{ event: followEvent(NOSTROCKET_AUTHOR, []) }] }),
        census: async () => ({ events: [{ event: nostrocketState }, { event: rocketR }] }),
        pending: async (coordinate) => ({ events: coordinate === NOSTROCKET_COORDINATE ? [{ event: pendingNostrocket }] : [] })
      })
    });
    await h.session.load();
    await flush();
    expect(h.session.getSnapshot().pendingRequests.map((request) => request.id)).toEqual([pendingNostrocket.id]);
    expect(h.session.getSnapshot().avatarUrls.has(holder)).toBe(true);

    await h.session.activateRocket(coordinateOf(followedByA, "R"));
    await flush();
    const beforeChange = h.session.getSnapshot();
    const retainedAvatar = beforeChange.avatarUrls.get(holder);
    expect(retainedAvatar).toBeDefined();
    expect(beforeChange.pendingRequests).toEqual([]);

    h.calls.length = 0;
    h.listeners.onBoot.mockClear();
    h.listeners.onRender.mockClear();
    h.listeners.onPicker.mockClear();
    resourceBytes.mockClear();
    h.createObjectUrl.mockClear();
    h.revokeObjectUrl.mockClear();

    currentViewer = viewerB;
    currentFollows = [followedByB];
    h.session.notifyIdentityChanged(viewerB);
    await wait(IDENTITY_CHANGE_DEBOUNCE_MS + 15);
    await flush();

    expect(h.listeners.onBoot).not.toHaveBeenCalled();
    expect(h.listeners.onRender).toHaveBeenCalledTimes(1);
    const rendered = h.listeners.onRender.mock.calls[0]?.[0] as StateView;
    expect(rendered.selectedCoordinate).toBe(NOSTROCKET_COORDINATE);
    expect(rendered.event.id).toBe(nostrocketState.id);
    expect(rendered.profiles.get(holder)?.name).toBe("Alice");
    expect(rendered.avatarUrls.get(holder)).toBe(retainedAvatar);
    expect(rendered.pendingRequests.map((request) => request.id)).toEqual([pendingNostrocket.id]);
    expect(resourceBytes).not.toHaveBeenCalled();
    expect(h.createObjectUrl).not.toHaveBeenCalled();
    expect(h.revokeObjectUrl).not.toHaveBeenCalled();
    expect(h.calls.every((call) => callKind(call) === 31108 && callAuthors(call))).toBe(true);
    expect(h.calls.some((call) => callKind(call) === 1409)).toBe(false);
    expect(h.calls.some((call) => callKind(call) === 0)).toBe(false);
    expect(h.calls.some((call) => callKind(call) === 3)).toBe(false);
    expect(h.calls.some((call) => callKind(call) === 30166)).toBe(false);

    const afterChange = h.session.getSnapshot();
    expect(afterChange.selectedCoordinate).toBe(NOSTROCKET_COORDINATE);
    expect(afterChange.event?.id).toBe(nostrocketState.id);
    expect(afterChange.avatarUrls.get(holder)).toBe(retainedAvatar);
    expect(afterChange.pendingRequests.map((request) => request.id)).toEqual([pendingNostrocket.id]);
    expect(afterChange.hiddenRockets.has(coordinateOf(followedByA, "R"))).toBe(true);
  });

  it("applies a new viewer's cached follows immediately and revalidates live without widening", async () => {
    const viewerA = pk(7);
    const viewerB = pk(8);
    const cachedB = pk(4);
    const liveB = pk(5);
    const liveFollows = deferred<string[]>();
    let currentViewer = viewerA;
    const getFollows = vi.fn(() => currentViewer === viewerB ? liveFollows.promise : Promise.resolve([] as string[]));
    const state = makeStateEvent(NOSTROCKET_AUTHOR, "NOSTROCKET", "1", [[pk(21), pk(31), "10"]]);
    const h = makeHarness({
      debounceMs: 15,
      getFollows,
      getPublicKey: async () => currentViewer,
      readCache: async (key) => key === trustCacheKey(viewerB) ? JSON.stringify({ pubkeys: [cachedB], fetchedAt: 6 }) : null,
      query: baseHandler({
        anchor: async () => ({ events: [{ event: followEvent(NOSTROCKET_AUTHOR, []) }] }),
        census: async () => ({ events: [{ event: state }] })
      })
    });
    await h.session.load();
    await flush();
    h.calls.length = 0;

    currentViewer = viewerB;
    h.session.notifyIdentityChanged(viewerB);
    await wait(IDENTITY_CHANGE_DEBOUNCE_MS + 15);
    await flush();

    const provisional = h.session.getSnapshot();
    expect(provisional.trust?.viewer).toBe(viewerB);
    expect(provisional.trust?.viewerFollows).toEqual([cachedB]);
    expect(provisional.trust?.viewerSource).toBe("cache");
    expect(provisional.trustSummary).toContain("signed-in follow list offline, cached list in use");
    const trusted = h.calls.filter((call) => callKind(call) === 31108 && callAuthors(call));
    expect(trusted).toHaveLength(1);
    expect(callAuthors(trusted[0])).toEqual(expect.arrayContaining([viewerB, cachedB]));
    expect(callAuthors(trusted[0])).not.toContain(liveB);

    liveFollows.resolve([liveB]);
    await flush();
    await flush();
    const live = h.session.getSnapshot();
    expect(live.trust?.viewerFollows).toEqual([liveB]);
    expect(live.trust?.viewerSource).toBe("identity");
    expect(live.trust?.viewerDegraded).toBe(false);
    expect(live.trustSummary).not.toContain("cached list in use");
    const lastTrusted = h.calls.filter((call) => callKind(call) === 31108 && callAuthors(call)).at(-1);
    expect(callAuthors(lastTrusted!)).toContain(liveB);
  });
});

describe("nostrocket stale work guards", () => {
  it("ignores stale pending and avatar results and revokes stale avatar URLs", async () => {
    const holder = pk(21);
    const otherHolder = pk(22);
    const anchorFollow = pk(2);
    const nostrocketState = makeStateEvent(NOSTROCKET_AUTHOR, "NOSTROCKET", "1", [[holder, pk(31), "10"]]);
    const rocketR = makeStateEvent(anchorFollow, "R", "4", [[otherHolder, pk(32), "5"]]);
    const resource = deferred<Blob>();
    const pendingFirst = deferred<QueryResult>();
    const pendingSecond = deferred<QueryResult>();
    const picture = "https://img.example/alice.png";
    const resourceBytes = vi.fn(() => resource.promise);
    const h = makeHarness({
      resourceBytes,
      subscribe: (filters, _options, sub) => {
        if (kindOf(filters) !== 0) return;
        const authors = ((filters[0] as Record<string, unknown>).authors as string[] | undefined) ?? [];
        if (authors.includes(holder)) sub.emitEvent(profileEvent(holder, { name: "Alice", picture }, "b"));
        if (authors.includes(otherHolder)) sub.emitEvent(profileEvent(otherHolder, { name: "Bob" }, "c"));
      },
      query: baseHandler({
        anchor: async () => ({ events: [{ event: followEvent(NOSTROCKET_AUTHOR, [anchorFollow]) }] }),
        census: async () => ({ events: [{ event: nostrocketState }, { event: rocketR }] }),
        pending: (coordinate) => coordinate === NOSTROCKET_COORDINATE ? pendingFirst.promise : pendingSecond.promise
      })
    });
    await h.session.load();
    await flush();
    expect(resourceBytes).toHaveBeenCalledWith(picture);
    expect(h.createObjectUrl).not.toHaveBeenCalled();

    await h.session.activateRocket(coordinateOf(anchorFollow, "R"));
    await flush();

    pendingFirst.resolve({ events: [{ event: pendingRequestEvent(NOSTROCKET_COORDINATE, "9", pk(25), "5") }] });
    await flush();
    expect(h.session.getSnapshot().pendingRequests).toEqual([]);

    resource.resolve(new Blob(["stale"], { type: "image/png" }));
    await flush();
    expect(h.createObjectUrl).toHaveBeenCalledTimes(1);
    const staleUrl = h.createObjectUrl.mock.results[0]?.value as string;
    expect(h.revokeObjectUrl).toHaveBeenCalledWith(staleUrl);
    expect(h.listeners.onAvatar).not.toHaveBeenCalledWith(holder, staleUrl);
    expect(h.session.getSnapshot().avatarUrls.has(holder)).toBe(false);

    pendingSecond.resolve({ events: [] });
    await flush();
    expect(h.session.getSnapshot().pendingRequests).toEqual([]);
  });

  it("closes obsolete state subscriptions and ignores events from superseded lookups", async () => {
    const state = makeStateEvent(NOSTROCKET_AUTHOR, "NOSTROCKET", "1", [[pk(21), pk(31), "10"]]);
    const h = makeHarness({
      query: baseHandler({
        anchor: async () => ({ events: [{ event: followEvent(NOSTROCKET_AUTHOR, []) }] }),
        census: async () => ({ events: [] })
      })
    });
    const loadPromise = h.session.load();
    await flush();
    expect(h.subscriptions).toHaveLength(1);
    h.subscriptions[0].emitEvent(state);
    await flush();
    await loadPromise;
    expect(h.session.getSnapshot().event?.id).toBe(state.id);

    const rocketA = coordinateOf(NOSTROCKET_AUTHOR, "ALPHA");
    const rocketB = coordinateOf(NOSTROCKET_AUTHOR, "BETA");
    const stateA = makeStateEvent(NOSTROCKET_AUTHOR, "ALPHA", "7", [[pk(21), pk(31), "5"]]);
    const stateB = makeStateEvent(NOSTROCKET_AUTHOR, "BETA", "8", [[pk(21), pk(31), "5"]]);
    const first = h.session.activateRocket(rocketA);
    await flush();
    const subA = h.subscriptions.at(-1)!;
    const second = h.session.activateRocket(rocketB);
    await flush();
    expect(subA.close).toHaveBeenCalled();
    const subB = h.subscriptions.at(-1)!;
    expect(subB).not.toBe(subA);

    h.listeners.onRender.mockClear();
    subA.emitEvent(stateA);
    await flush();
    expect(h.listeners.onRender).not.toHaveBeenCalled();
    expect(h.session.getSnapshot().selectedCoordinate).toBe(rocketB);

    subB.emitEvent(stateB);
    await Promise.all([first, second]);
    await flush();
    expect(h.session.getSnapshot().selectedCoordinate).toBe(rocketB);
    expect(h.session.getSnapshot().event?.id).toBe(stateB.id);
    expect(h.listeners.onError).not.toHaveBeenCalled();
  });

  it("coalesces duplicate in-flight loads", async () => {
    const state = makeStateEvent(NOSTROCKET_AUTHOR, "NOSTROCKET", "1", [[pk(21), pk(31), "10"]]);
    const h = makeHarness({
      query: baseHandler({
        anchor: async () => ({ events: [{ event: followEvent(NOSTROCKET_AUTHOR, []) }] }),
        census: async () => ({ events: [{ event: state }] })
      })
    });
    const first = h.session.load();
    const second = h.session.load();
    expect(second).toBe(first);
    await flush();
    expect(h.calls.filter((call) => callKind(call) === 30166)).toHaveLength(1);
    expect(h.calls.filter((call) => callKind(call) === 31108 && !callAuthors(call))).toHaveLength(1);
    await first;
  });
});
