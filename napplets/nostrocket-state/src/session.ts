import { firstMatchingState } from "./load";
import { parseRocketCoordinate } from "./coordinates";
import { pendingMeritRequests, type PendingMeritRequest } from "./pending";
import { holderProfilesFromEvents, type HolderProfile } from "./profiles";
import { selectNip66Relays } from "./relays";
import { NOSTROCKET_AUTHOR, NOSTROCKET_COORDINATE, rocketsFromEvents, type RocketOption } from "./rockets";
import { aggregateMeritHoldings, firstTag, validateStateEvent, type MeritHolding, type NostrEvent } from "./state";
import {
  buildTrustSet,
  isTrustedAuthor,
  queryEventsByAuthors,
  readCachedFollows,
  resolveCachedTrustSet,
  resolveTrustSet,
  resolveViewerFollows,
  splitTrustedEvents,
  trustSummaryFor,
  trustedAuthors,
  type TrustDeps,
  type TrustSet,
  type TrustSource,
  type ViewerFollowsResolution
} from "./trust";

/** Relays that actually carry rocket state, used as hints rather than trusted routes. */
export const RELAY_HINTS = ["wss://nos.lol", "wss://relay.routstr.com", "wss://relay.redsh1ft.com", "wss://hypergolic.lol"];
export const IDENTITY_CHANGE_DEBOUNCE_MS = 100;

const HEX_64 = /^[0-9a-f]{64}$/;
const PROFILE_SUBSCRIPTION_TIMEOUT_MS = 8000;

export type SessionQuery = (filters: Record<string, unknown>[], options: Record<string, unknown>) => Promise<{
  events: { event: NostrEvent }[];
  incomplete?: boolean;
  error?: string;
}>;

export type SessionSubscribe = (filters: Record<string, unknown>[], options: Record<string, unknown>) => {
  on(type: "event", callback: (result: { event: NostrEvent }) => void): void;
  on(type: "closed", callback: (reason?: unknown) => void): void;
  close(): void;
};

export type SessionDeps = {
  query: SessionQuery;
  subscribe: SessionSubscribe;
  getPublicKey: () => Promise<string>;
  getFollows: () => Promise<string[]>;
  readCache: TrustDeps["readCache"];
  writeCache: TrustDeps["writeCache"];
  resourceBytes?: (url: string) => Promise<Blob>;
  createObjectUrl: (blob: Blob) => string;
  revokeObjectUrl: (url: string) => void;
  now?: () => number;
  debounceMs?: number;
};

export type StateView = {
  event: NostrEvent;
  relays: string[];
  animate: boolean;
  rockets: RocketOption[];
  selectedCoordinate: string;
  trust?: TrustSet;
  trustSummary: string;
  hiddenRockets: ReadonlySet<string>;
  hiddenPartial: boolean;
  profiles: ReadonlyMap<string, HolderProfile>;
  avatarUrls: ReadonlyMap<string, string>;
  pendingRequests: PendingMeritRequest[];
  pendingError?: string;
};

export type PickerView = {
  rockets: RocketOption[];
  selectedCoordinate: string;
  trust?: TrustSet;
  trustSummary: string;
  hiddenRockets: ReadonlySet<string>;
  hiddenPartial: boolean;
  relays: string[];
};

export type SessionListeners = {
  onBoot(): void;
  onRender(view: StateView): void;
  onPicker(view: PickerView): void;
  onAvatar(owner: string, url: string): void;
  onError(error: unknown, rocketName: string): void;
  onStatus(text: string): void;
};

export type SessionSnapshot = {
  event?: NostrEvent;
  rockets: RocketOption[];
  selectedCoordinate: string;
  trust?: TrustSet;
  trustSummary: string;
  hiddenRockets: Set<string>;
  hiddenPartial: boolean;
  profiles: Map<string, HolderProfile>;
  avatarUrls: Map<string, string>;
  pendingRequests: PendingMeritRequest[];
  pendingError?: string;
  relays: string[];
  initialLoadComplete: boolean;
};

export type NostrocketSession = {
  load(): Promise<void>;
  activateRocket(coordinate: string, relays?: string[]): Promise<void>;
  requestRocket(coordinate: string): void;
  notifyIdentityChanged(pubkey: string): void;
  dispose(): void;
  getSelectedCoordinate(): string;
  getCurrentRelays(): string[];
  getSnapshot(): SessionSnapshot;
};

type Activation = {
  id: number;
  coordinate: string;
  version: number;
  stateSettled: boolean;
  stateRendered: boolean;
  failed: boolean;
  abort?: AbortController;
  relayKey: string;
  promise: Promise<void>;
};

type PendingCacheEntry = { requests: PendingMeritRequest[]; error?: string };

const holderAuthors = (event: NostrEvent): string[] => {
  try {
    return aggregateMeritHoldings(event).map(({ owner }) => owner);
  } catch (error) {
    console.warn("Holder merit aggregation failed while reading profiles", { error });
    return [];
  }
};

export function createSession(deps: SessionDeps, listeners: SessionListeners): NostrocketSession {
  const trustDeps: TrustDeps = {
    getPublicKey: deps.getPublicKey,
    getFollows: deps.getFollows,
    query: deps.query,
    readCache: deps.readCache,
    writeCache: deps.writeCache,
    now: deps.now
  };
  const debounceMs = deps.debounceMs ?? IDENTITY_CHANGE_DEBOUNCE_MS;

  let profiles = new Map<string, HolderProfile>();
  let avatarUrls = new Map<string, string>();
  let avatarEpoch = 0;
  let avatarJobs = new Map<string, { activationId: number; version: number; key: string }>();
  let avatarRequested = new Map<string, string>();
  let warnedMissingResource = false;
  let profiledAuthors = new Set<string>();
  let profileStreamCleanups = new Set<() => void>();

  let loadVersion = 0;
  let activationVersion = 0;
  let identityRefreshVersion = 0;
  let activeStateAbort: AbortController | undefined;
  let activeActivation: Activation | undefined;
  let loadPromise: Promise<void> | undefined;
  let initialLoadComplete = false;
  let initialFinalized = false;
  let loadPreferredCoordinate = NOSTROCKET_COORDINATE;

  let rockets: RocketOption[] = [];
  let trust: TrustSet | undefined;
  let hiddenRockets = new Set<string>();
  let hiddenPartial = false;
  let selectedCoordinate = NOSTROCKET_COORDINATE;
  let pendingRequests: PendingMeritRequest[] = [];
  let pendingError: string | undefined;
  let stateEvent: NostrEvent | undefined;
  let currentRelays: string[] = [];
  let discoveredRelays: string[] | undefined;
  let requestedCoordinate: string | undefined;
  let observedEvents = new Map<string, NostrEvent>();
  let discoveredAuthors = new Set<string>();
  let discoveryIncomplete = false;
  let censusDone = false;
  let trustApplied = false;
  let pendingTrustedQueries = 0;
  let notifyDiscoveryProgress: () => void = () => {};
  let pendingCache = new Map<string, PendingCacheEntry>();

  let pendingIdentity: string | undefined;
  let identityTimer: ReturnType<typeof setTimeout> | undefined;

  const mergeRelays = (relays: readonly string[]): string[] =>
    [...new Set([...relays, ...currentRelays, ...RELAY_HINTS])].filter(Boolean);

  const trustSummary = () => trustSummaryFor(trust, hiddenRockets, hiddenPartial);

  function clearAvatars(): void {
    avatarEpoch += 1;
    for (const url of avatarUrls.values()) deps.revokeObjectUrl(url);
    avatarUrls = new Map();
    avatarJobs.clear();
    avatarRequested.clear();
  }

  function closeProfileStreams(): void {
    for (const cleanup of [...profileStreamCleanups]) {
      try { cleanup(); } catch { /* stream already closed */ }
    }
    profileStreamCleanups.clear();
  }

  function abortActiveState(): void {
    const controller = activeStateAbort;
    activeStateAbort = undefined;
    if (controller && !controller.signal.aborted) controller.abort("replaced");
  }

  function buildView(animate: boolean): StateView | undefined {
    if (!stateEvent) return undefined;
    return {
      event: stateEvent,
      relays: currentRelays,
      animate,
      rockets,
      selectedCoordinate,
      trust,
      trustSummary: trustSummary(),
      hiddenRockets,
      hiddenPartial,
      profiles,
      avatarUrls,
      pendingRequests,
      pendingError
    };
  }

  function emitPicker(): void {
    if (!stateEvent) return;
    listeners.onPicker({
      rockets,
      selectedCoordinate,
      trust,
      trustSummary: trustSummary(),
      hiddenRockets,
      hiddenPartial,
      relays: currentRelays
    });
  }

  function rememberRocketEvents(events: readonly NostrEvent[]): void {
    for (const event of events) {
      if (event && typeof event.id === "string" && event.kind === 31108) observedEvents.set(event.id, event);
    }
  }

  function adoptDiscoveredState(): void {
    const activation = activeActivation;
    if (!activation || activation.stateSettled || !activation.abort) return;
    const known = rockets.find((rocket) => rocket.coordinate === activation.coordinate)?.event;
    if (known) activation.abort.abort("discovered");
  }

  function recomputeRocketsAndHidden(): void {
    if (!trust) return;
    const split = splitTrustedEvents([...observedEvents.values()], trust);
    rockets = rocketsFromEvents(split.trusted);
    hiddenRockets = split.hidden;
    hiddenPartial = discoveryIncomplete;
    adoptDiscoveredState();
  }

  function switchToKnownRocket(rocket: RocketOption, animate: boolean): void {
    const event = rocket.event;
    if (!event) return;
    try {
      validateStateEvent(event, rocket.coordinate);
    } catch (error) {
      console.warn("Known rocket state rejected", { coordinate: rocket.coordinate, error });
      return;
    }
    abortActiveState();
    const activationId = ++activationVersion;
    selectedCoordinate = rocket.coordinate;
    const cached = pendingCache.get(rocket.coordinate);
    pendingRequests = cached?.requests ?? [];
    pendingError = cached?.error;
    stateEvent = event;
    activeActivation = {
      id: activationId,
      coordinate: rocket.coordinate,
      version: loadVersion,
      stateSettled: true,
      stateRendered: true,
      failed: false,
      relayKey: mergeRelays([]).join(","),
      promise: Promise.resolve()
    };
    const view = buildView(animate);
    if (view) listeners.onRender(view);
  }

  function reconcileSelectionForTrust(version: number): void {
    if (version !== loadVersion || !trust) return;
    const selectedRocket = rockets.find((rocket) => rocket.coordinate === selectedCoordinate);
    let author = selectedRocket?.author;
    if (!author) {
      try {
        author = parseRocketCoordinate(selectedCoordinate).author;
      } catch {
        author = undefined;
      }
    }
    if (author && isTrustedAuthor(trust, author)) {
      emitPicker();
      return;
    }
    const next = rockets.find((rocket) => rocket.event);
    if (next && next.coordinate !== selectedCoordinate) {
      switchToKnownRocket(next, false);
      return;
    }
    emitPicker();
  }

  function pumpTrustedDiscovery(version: number): void {
    if (version !== loadVersion || !trust) return;
    const delta = trustedAuthors(trust).filter((author) => !discoveredAuthors.has(author));
    if (!delta.length) return;
    delta.forEach((author) => discoveredAuthors.add(author));
    pendingTrustedQueries += 1;
    void (async () => {
      try {
        const response = await queryEventsByAuthors(deps.query, [31108], delta);
        if (version !== loadVersion) return;
        rememberRocketEvents(response.events);
        if (response.incomplete || response.error) discoveryIncomplete = true;
        recomputeRocketsAndHidden();
        if (initialFinalized) reconcileSelectionForTrust(version);
        else emitPicker();
      } catch (error) {
        console.warn("Trusted author discovery failed", { authors: delta.length, error });
        if (version === loadVersion) discoveryIncomplete = true;
      } finally {
        if (version === loadVersion) {
          pendingTrustedQueries -= 1;
          notifyDiscoveryProgress();
        }
      }
    })();
  }

  function applyTrust(nextTrust: TrustSet, version: number): void {
    if (version !== loadVersion) return;
    trust = nextTrust;
    trustApplied = true;
    recomputeRocketsAndHidden();
    if (initialFinalized) reconcileSelectionForTrust(version);
    pumpTrustedDiscovery(version);
    emitPicker();
    notifyDiscoveryProgress();
  }

  function loadAvatar(owner: string, picture: string, activationId: number, version: number): void {
    if (!deps.resourceBytes) return;
    const key = `${owner}\0${picture}`;
    if (avatarJobs.has(key)) return;
    if (avatarUrls.has(owner) && avatarRequested.get(owner) === picture) return;
    const token = { activationId, version, key };
    avatarJobs.set(key, token);
    avatarRequested.set(owner, picture);
    const epoch = avatarEpoch;
    const resourceBytes = deps.resourceBytes;
    void (async () => {
      try {
        const blob = await resourceBytes(picture);
        if (!blob.type.startsWith("image/")) {
          console.warn("Holder profile picture rejected; resource is not an image", { owner, picture, mimeType: blob.type });
          return;
        }
        const url = deps.createObjectUrl(blob);
        const current = version === loadVersion
          && activationId === activationVersion
          && epoch === avatarEpoch
          && profiles.get(owner)?.picture === picture;
        if (!current) {
          deps.revokeObjectUrl(url);
          return;
        }
        const previous = avatarUrls.get(owner);
        if (previous && previous !== url) deps.revokeObjectUrl(previous);
        avatarUrls.set(owner, url);
        listeners.onAvatar(owner, url);
      } catch (error) {
        console.warn("Holder profile picture fetch failed; using generated avatar", { owner, picture, error });
      } finally {
        if (avatarJobs.get(key) === token) avatarJobs.delete(key);
      }
    })();
  }

  function requestProfileAuthors(rawAuthors: readonly string[], activationId: number, version: number): void {
    if (version !== loadVersion || activationId !== activationVersion || !stateEvent) return;
    const authors = [...new Set(rawAuthors.map((author) => author.trim().toLowerCase()).filter((author) => HEX_64.test(author)))];
    const fresh = authors.filter((author) => !profiledAuthors.has(author));
    if (!fresh.length) return;
    fresh.forEach((author) => profiledAuthors.add(author));
    listeners.onStatus("Loading names and avatars…");

    const wanted = new Set(fresh);
    const latest = new Map<string, NostrEvent>();
    let settled = false;
    let subscription: ReturnType<SessionSubscribe> | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let renderTimer: ReturnType<typeof setTimeout> | undefined;

    const render = (): void => {
      renderTimer = undefined;
      if (version !== loadVersion || activationId !== activationVersion) return;
      const view = buildView(false);
      if (view) listeners.onRender(view);
    };

    const cleanup = (): void => {
      settled = true;
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      if (renderTimer !== undefined) {
        clearTimeout(renderTimer);
        renderTimer = undefined;
      }
      profileStreamCleanups.delete(cleanup);
      try {
        subscription?.close();
      } catch {
        // Stream is already closed.
      }
    };

    const finish = (): void => {
      if (settled) return;
      if (renderTimer !== undefined) {
        clearTimeout(renderTimer);
        render();
      }
      cleanup();
      if (version !== loadVersion || activationId !== activationVersion) return;
      listeners.onStatus(profiles.size ? "Profiles loaded." : "No profiles found; showing pubkeys.");
    };

    const scheduleRender = (): void => {
      if (renderTimer !== undefined) return;
      renderTimer = setTimeout(render, 0);
    };

    profileStreamCleanups.add(cleanup);

    const onEvent = ({ event }: { event: NostrEvent }): void => {
      if (settled || version !== loadVersion || activationId !== activationVersion) return;
      if (!event || event.kind !== 0 || !wanted.has(event.pubkey)) return;
      const current = latest.get(event.pubkey);
      if (current && (event.created_at < current.created_at || (event.created_at === current.created_at && event.id >= current.id))) return;
      latest.set(event.pubkey, event);
      const found = holderProfilesFromEvents(fresh, [...latest.values()]);
      let changed = false;
      for (const [author, profile] of found) {
        const previous = profiles.get(author);
        if (previous && previous.name === profile.name && previous.picture === profile.picture) continue;
        profiles.set(author, profile);
        changed = true;
        if (!profile.picture) continue;
        if (!deps.resourceBytes) {
          if (!warnedMissingResource) {
            warnedMissingResource = true;
            console.warn("Holder profile pictures unavailable; shell resource domain is missing", { holders: found.size });
          }
          continue;
        }
        loadAvatar(author, profile.picture, activationId, version);
      }
      if (changed) scheduleRender();
      if (latest.size === fresh.length) finish();
    };

    const onClosed = (reason?: unknown): void => {
      if (settled) return;
      if (reason) console.warn("Holder profile subscription closed early; using available profiles", { authors: fresh.length, reason });
      finish();
    };

    try {
      // NAP-OUTBOX draft napplet/naps#32 at
      // 8865f73d52a4864afee145f28d26520476273927
      // (https://github.com/napplet/naps/pull/32): subscribe opens a live
      // event stream and pushes matching outbox.event results until closed.
      // Holder profiles render as events arrive instead of waiting for EOSE.
      subscription = deps.subscribe(
        [{ kinds: [0], authors: fresh, limit: fresh.length }],
        { authors: fresh, limit: fresh.length, timeoutMs: PROFILE_SUBSCRIPTION_TIMEOUT_MS }
      );
      if (settled) {
        subscription.close();
        return;
      }
      subscription.on("event", onEvent);
      subscription.on("closed", onClosed);
    } catch (error) {
      console.warn("Holder profile metadata subscription failed; using pubkey fallbacks", { authors: fresh, error });
      cleanup();
      if (version === loadVersion && activationId === activationVersion) listeners.onStatus("Holder profiles unavailable; showing pubkeys.");
      return;
    }

    timer = setTimeout(() => finish(), PROFILE_SUBSCRIPTION_TIMEOUT_MS);
  }

  function loadPending(event: NostrEvent, coordinate: string, activationId: number, version: number): void {
    void (async () => {
      try {
        const response = await deps.query([{ kinds: [1409], "#a": [coordinate], limit: 500 }], { limit: 500, timeoutMs: 8000 });
        if (version !== loadVersion || activationId !== activationVersion) return;
        const requests = pendingMeritRequests(response.events.map(({ event: request }) => request as NostrEvent), event, coordinate);
        pendingRequests = requests;
        pendingError = undefined;
        pendingCache.set(coordinate, { requests });
        const view = buildView(false);
        if (view) listeners.onRender(view);
        requestProfileAuthors(requests.map(({ requester }) => requester), activationId, version);
      } catch (error) {
        if (version !== loadVersion || activationId !== activationVersion) return;
        console.warn("Pending merit request query failed", { coordinate, error });
        pendingRequests = [];
        pendingError = "Pending merit requests could not be loaded for this rocket.";
        pendingCache.set(coordinate, { requests: [], error: pendingError });
        const view = buildView(false);
        if (view) listeners.onRender(view);
      }
    })();
  }

  async function resolveStateEvent(coordinate: string, activation: Activation, version: number, initialRelays: readonly string[]): Promise<NostrEvent> {
    const known = rockets.find((rocket) => rocket.coordinate === coordinate)?.event;
    if (known) {
      validateStateEvent(known, coordinate);
      return known;
    }
    let relays = mergeRelays(initialRelays);
    while (version === loadVersion && activation.id === activationVersion) {
      const controller = new AbortController();
      activation.abort = controller;
      activeStateAbort = controller;
      activation.relayKey = relays.join(",");
      try {
        return await firstMatchingState(deps.subscribe as Parameters<typeof firstMatchingState>[0], coordinate, relays, 8000, controller.signal);
      } catch (error) {
        if (version !== loadVersion || activation.id !== activationVersion) throw error;
        const reason = controller.signal.reason;
        if (reason === "relays") {
          const nextRelays = mergeRelays([]);
          if (nextRelays.join(",") === activation.relayKey) throw error;
          relays = nextRelays;
          continue;
        }
        if (reason === "discovered") {
          const event = rockets.find((rocket) => rocket.coordinate === coordinate)?.event;
          if (event) {
            validateStateEvent(event, coordinate);
            return event;
          }
        }
        throw error;
      } finally {
        if (activeStateAbort === controller) activeStateAbort = undefined;
      }
    }
    throw new Error("Rocket state load was superseded.");
  }

  function startActivation(
    coordinate: string,
    initialRelays: readonly string[],
    options: { clearVisible: boolean; extras: boolean }
  ): Activation {
    abortActiveState();
    const activationId = ++activationVersion;
    const version = loadVersion;
    if (options.clearVisible) {
      profiles = new Map();
      pendingRequests = [];
      pendingError = undefined;
      profiledAuthors = new Set();
      warnedMissingResource = false;
      clearAvatars();
      closeProfileStreams();
    }
    selectedCoordinate = coordinate;
    const activation: Activation = {
      id: activationId,
      coordinate,
      version,
      stateSettled: false,
      stateRendered: false,
      failed: false,
      relayKey: "",
      promise: Promise.resolve()
    };
    activeActivation = activation;
    activation.promise = (async () => {
      try {
        const event = await resolveStateEvent(coordinate, activation, version, initialRelays);
        if (version !== loadVersion || activationId !== activationVersion) return;
        validateStateEvent(event, coordinate);
        const existing = rockets.find((rocket) => rocket.coordinate === coordinate);
        if (existing) existing.event = event;
        else rockets = [{ coordinate, name: firstTag(event, "d") ?? "Rocket", author: event.pubkey, event }, ...rockets];
        rememberRocketEvents([event]);
        stateEvent = event;
        activation.stateRendered = true;
        activation.stateSettled = true;
        const view = buildView(true);
        if (view) listeners.onRender(view);
        if (options.extras) {
          void loadPending(event, coordinate, activationId, version);
          requestProfileAuthors(holderAuthors(event), activationId, version);
        }
      } catch (error) {
        activation.stateSettled = true;
        activation.failed = true;
        if (version === loadVersion && activationId === activationVersion) {
          const rocketName = rockets.find((rocket) => rocket.coordinate === coordinate)?.name ?? "rocket";
          listeners.onError(error, rocketName);
        }
      }
    })();
    return activation;
  }

  function adoptDiscoveredRelays(version: number): void {
    if (version !== loadVersion || !discoveredRelays?.length) return;
    const activation = activeActivation;
    if (activation && !activation.stateSettled && activation.abort) {
      const nextKey = mergeRelays([]).join(",");
      if (nextKey !== activation.relayKey) activation.abort.abort("relays");
    }
    emitPicker();
  }

  async function finalizeInitialSelection(version: number): Promise<void> {
    if (version !== loadVersion || initialFinalized) return;
    const preferred = requestedCoordinate ?? loadPreferredCoordinate;
    let chosen = rockets.find((rocket) => rocket.coordinate === preferred);
    if (!chosen) {
      const firstWithEvent = rockets.find((rocket) => rocket.event);
      if (firstWithEvent) {
        chosen = firstWithEvent;
        if (requestedCoordinate) {
          console.warn("Requested rocket was not discovered; opening the first discovered rocket instead", { requested: requestedCoordinate, opening: chosen.coordinate });
        }
      }
    }
    initialFinalized = true;
    const active = activeActivation;
    if (chosen) {
      if (active && active.coordinate === chosen.coordinate && !active.failed) {
        emitPicker();
        await active.promise;
      } else {
        const activation = startActivation(chosen.coordinate, mergeRelays([]), { clearVisible: true, extras: true });
        await activation.promise;
      }
      return;
    }
    if (active && active.stateRendered) {
      emitPicker();
      await active.promise;
      return;
    }
    if (active) await active.promise;
    if (version === loadVersion && !stateEvent && !active?.failed) {
      listeners.onError(new Error(`No rockets were discovered; nothing to show for ${preferred}.`), "rocket");
    }
  }

  async function runLoad(): Promise<void> {
    const version = ++loadVersion;
    abortActiveState();
    activationVersion += 1;
    clearAvatars();
    closeProfileStreams();
    profiles = new Map();
    pendingRequests = [];
    pendingError = undefined;
    stateEvent = undefined;
    rockets = [];
    trust = undefined;
    hiddenRockets = new Set();
    hiddenPartial = false;
    observedEvents = new Map();
    discoveredAuthors = new Set();
    discoveryIncomplete = false;
    discoveredRelays = undefined;
    currentRelays = [];
    censusDone = false;
    trustApplied = false;
    pendingTrustedQueries = 0;
    initialFinalized = false;
    initialLoadComplete = false;
    pendingCache = new Map();
    profiledAuthors = new Set();
    warnedMissingResource = false;
    activeActivation = undefined;

    loadPreferredCoordinate = requestedCoordinate ?? selectedCoordinate;
    selectedCoordinate = loadPreferredCoordinate;
    listeners.onBoot();

    let readyResolved = false;
    let resolveReady!: () => void;
    const ready = new Promise<void>((resolve) => { resolveReady = resolve; });
    notifyDiscoveryProgress = () => {
      if (version !== loadVersion || readyResolved) return;
      if (censusDone && trustApplied && pendingTrustedQueries === 0) {
        readyResolved = true;
        resolveReady();
      }
    };

    const earlyActivation = startActivation(loadPreferredCoordinate, RELAY_HINTS, { clearVisible: false, extras: true });

    void (async () => {
      try {
        const discovery = await deps.query([{ kinds: [30166], limit: 500 }], { limit: 500, timeoutMs: 4500 });
        if (version !== loadVersion) return;
        const relays = selectNip66Relays(discovery.events.map(({ event }) => event as NostrEvent)).map(({ url }) => url);
        if (!relays.length) console.warn("No suitable NIP-66 observations found; using shell author-outbox routing");
        else {
          discoveredRelays = relays;
          currentRelays = relays;
          adoptDiscoveredRelays(version);
        }
      } catch (error) {
        if (version === loadVersion) console.warn("NIP-66 relay discovery failed; using shell author-outbox routing", { error });
      }
    })();

    void (async () => {
      try {
        const census = await deps.query([{ kinds: [31108], limit: 500 }], { limit: 500, timeoutMs: 8000, relays: RELAY_HINTS });
        if (version !== loadVersion) return;
        rememberRocketEvents(census.events.map(({ event }) => event as NostrEvent));
        if (census.incomplete || census.error || census.events.length >= 500) discoveryIncomplete = true;
        censusDone = true;
        recomputeRocketsAndHidden();
        if (initialFinalized) reconcileSelectionForTrust(version);
        emitPicker();
        notifyDiscoveryProgress();
      } catch (error) {
        if (version !== loadVersion) return;
        console.warn("Rocket discovery query failed; loading NOSTROCKET directly", { error });
        discoveryIncomplete = true;
        censusDone = true;
        recomputeRocketsAndHidden();
        emitPicker();
        notifyDiscoveryProgress();
      }
    })();

    void (async () => {
      let liveSettled = false;
      let liveTrust: TrustSet | undefined;
      const livePromise = resolveTrustSet(trustDeps)
        .then((resolved) => { liveSettled = true; liveTrust = resolved; return resolved; })
        .catch((error) => { liveSettled = true; console.warn("Trust resolution failed; using roots only", { error }); return undefined; });
      const cached = await resolveCachedTrustSet(trustDeps).catch((error) => {
        console.warn("Cached trust inputs could not be read", { error });
        return undefined;
      });
      if (version !== loadVersion) return;
      if (cached && !liveSettled && !liveTrust) applyTrust(cached, version);
      const live = await livePromise;
      if (version !== loadVersion) return;
      if (live) applyTrust(live, version);
      else if (!trust) {
        const fallback = buildTrustSet({
          anchor: NOSTROCKET_AUTHOR,
          viewer: "",
          anchorFollows: [],
          viewerFollows: [],
          anchorSource: "none",
          viewerSource: "signed-out",
          anchorDegraded: true,
          viewerDegraded: false,
          fetchedAt: deps.now?.() ?? Date.now()
        });
        applyTrust(fallback, version);
      }
      notifyDiscoveryProgress();
    })();

    await ready;
    if (version !== loadVersion) return;
    await finalizeInitialSelection(version);
    if (version !== loadVersion) return;
    initialLoadComplete = true;
    emitPicker();
  }

  function load(): Promise<void> {
    if (loadPromise) return loadPromise;
    let promise: Promise<void>;
    promise = runLoad()
      .catch((error) => {
        console.error("Rocket state load failed", { error });
        if (loadVersion) listeners.onError(error, rockets.find((rocket) => rocket.coordinate === selectedCoordinate)?.name ?? "rocket");
      })
      .finally(() => {
        if (loadPromise === promise) loadPromise = undefined;
      });
    loadPromise = promise;
    return promise;
  }

  function activeRelays(relays?: readonly string[]): string[] {
    return mergeRelays(relays ?? []);
  }

  function activateRocket(coordinate: string, relays?: string[]): Promise<void> {
    return startActivation(coordinate, activeRelays(relays), { clearVisible: true, extras: true }).promise;
  }

  function requestRocket(coordinate: string): void {
    requestedCoordinate = coordinate;
    if (!initialLoadComplete) return;
    void activateRocket(coordinate, currentRelays);
  }

  async function applyIdentityChange(target: string): Promise<void> {
    if (loadPromise) await loadPromise.catch(() => undefined);
    if (!trust) {
      void load();
      return;
    }
    if (target === trust.viewer && initialLoadComplete) return;
    const version = ++identityRefreshVersion;
    const loadAtStart = loadVersion;
    const anchor = trust.anchor ?? NOSTROCKET_AUTHOR;
    const anchorFollows = [...trust.anchorFollows];
    const anchorSource: TrustSource = trust.anchorSource;
    const anchorDegraded = trust.anchorDegraded;
    const anchorFetchedAt = trust.anchorSource === "cache" ? trust.fetchedAt : deps.now?.() ?? Date.now();

    let liveSettled = false;
    let liveResult: ViewerFollowsResolution | undefined;
    const livePromise = resolveViewerFollows(trustDeps, target)
      .then((resolution) => { liveSettled = true; liveResult = resolution; return resolution; })
      .catch((error) => {
        liveSettled = true;
        console.warn("Connected account follow list could not be read", { error });
        return { follows: [], source: "none", degraded: true, confirmed: false } as ViewerFollowsResolution;
      });
    const cachedPromise = target && target !== anchor
      ? readCachedFollows(deps.readCache, target)
      : Promise.resolve(undefined);
    const cached = await cachedPromise;
    if (version !== identityRefreshVersion || loadAtStart !== loadVersion) return;

    const applyViewer = (
      follows: readonly string[],
      viewerSource: TrustSource | "signed-out",
      viewerDegraded: boolean,
      anchorOverride?: { follows: readonly string[]; source: TrustSource; degraded: boolean; fetchedAt: number }
    ) => {
      if (version !== identityRefreshVersion || loadAtStart !== loadVersion) return;
      const nextTrust = buildTrustSet({
        anchor,
        viewer: target,
        anchorFollows: anchorOverride?.follows ?? anchorFollows,
        viewerFollows: follows,
        anchorSource: anchorOverride?.source ?? anchorSource,
        viewerSource,
        anchorDegraded: anchorOverride?.degraded ?? anchorDegraded,
        viewerDegraded,
        fetchedAt: anchorOverride?.fetchedAt ?? anchorFetchedAt
      });
      applyTrust(nextTrust, loadAtStart);
    };

    if (cached && !liveSettled && !liveResult && target !== anchor) {
      applyViewer(cached.pubkeys, "cache", true);
    }

    const live = await livePromise;
    if (version !== identityRefreshVersion || loadAtStart !== loadVersion) return;
    const liveNow = deps.now?.() ?? Date.now();
    if (target === anchor) {
      if (live.confirmed && live.follows.length) {
        applyViewer(live.follows, "identity", false, { follows: live.follows, source: "identity", degraded: false, fetchedAt: liveNow });
      } else if (live.confirmed && live.follows.length === 0) {
        applyViewer(anchorFollows, anchorSource, anchorDegraded);
      } else if (live.source === "cache") {
        applyViewer(live.follows, "cache", true, { follows: live.follows, source: "cache", degraded: true, fetchedAt: trust.fetchedAt });
      } else {
        applyViewer(anchorFollows, anchorSource, true);
      }
    } else {
      applyViewer(live.follows, live.source, live.degraded);
    }
  }

  function notifyIdentityChanged(pubkey: string): void {
    const normalized = typeof pubkey === "string" ? pubkey.trim().toLowerCase() : "";
    if (normalized && !HEX_64.test(normalized)) {
      console.warn("Identity change ignored; pubkey is malformed", { pubkey });
      return;
    }
    if (trust && normalized === trust.viewer) {
      if (pendingIdentity !== undefined) {
        if (identityTimer !== undefined) clearTimeout(identityTimer);
        identityTimer = undefined;
        pendingIdentity = undefined;
      }
      return;
    }
    if (pendingIdentity === normalized) return;
    pendingIdentity = normalized;
    if (identityTimer !== undefined) clearTimeout(identityTimer);
    identityTimer = setTimeout(() => {
      identityTimer = undefined;
      const target = pendingIdentity;
      pendingIdentity = undefined;
      if (target === undefined) return;
      void applyIdentityChange(target);
    }, debounceMs);
  }

  function dispose(): void {
    loadVersion += 1;
    activationVersion += 1;
    identityRefreshVersion += 1;
    if (identityTimer !== undefined) clearTimeout(identityTimer);
    identityTimer = undefined;
    pendingIdentity = undefined;
    abortActiveState();
    clearAvatars();
    closeProfileStreams();
  }

  return {
    load,
    activateRocket,
    requestRocket,
    notifyIdentityChanged,
    dispose,
    getSelectedCoordinate: () => selectedCoordinate,
    getCurrentRelays: () => currentRelays,
    getSnapshot: () => ({
      event: stateEvent,
      rockets,
      selectedCoordinate,
      trust,
      trustSummary: trustSummary(),
      hiddenRockets,
      hiddenPartial,
      profiles,
      avatarUrls,
      pendingRequests,
      pendingError,
      relays: currentRelays,
      initialLoadComplete
    })
  };
}
