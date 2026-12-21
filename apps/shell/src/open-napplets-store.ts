import type { WindowLaunchDescriptor } from "@platform/napplet-gateway";

const WINDOW_SESSION_KEY = "shell.window-session.v3";
const RETIRED_WINDOW_SESSION_KEYS = ["shell.window-session.v2", "shell.open-napplets"] as const;

export interface PersistedWindow {
  readonly windowId: string;
  /** Opaque catalog identifier of the verified installation. Never a bare d tag. */
  readonly catalogId: string;
  readonly launch: WindowLaunchDescriptor;
  readonly hidden: boolean;
  readonly replacesWindowId?: string;
}

export interface WindowSession {
  readonly version: 3;
  readonly windows: readonly PersistedWindow[];
  readonly focusedWindowId?: string;
}

export interface WindowSessionStore {
  get(): WindowSession;
  set(session: WindowSession): void;
}

const emptySession = (): WindowSession => ({ version: 3, windows: [] });

const validLaunch = (value: unknown): value is WindowLaunchDescriptor => {
  if (!value || typeof value !== "object") return false;
  const launch = value as Record<string, unknown>;
  return launch.type === "direct" && typeof launch.coordinate === "string" && launch.coordinate.length > 0 ||
    launch.type === "installed" && typeof launch.catalogId === "string" && launch.catalogId.length > 0 ||
    launch.type === "intent" && typeof launch.sender === "string" && launch.sender.length > 0 &&
      typeof launch.convention === "string" && launch.convention.length > 0;
};

const parseSession = (value: unknown): WindowSession | undefined => {
  if (!value || typeof value !== "object") return undefined;
  const session = value as Record<string, unknown>;
  if (session.version !== 3 || !Array.isArray(session.windows)) return undefined;
  const windows = session.windows.flatMap((value): PersistedWindow[] => {
    if (!value || typeof value !== "object") return [];
    const item = value as Record<string, unknown>;
    if (typeof item.windowId !== "string" || !item.windowId
      || typeof item.catalogId !== "string" || !item.catalogId
      || !validLaunch(item.launch)) return [];
    return [{
      windowId: item.windowId, catalogId: item.catalogId, launch: item.launch,
      hidden: item.hidden === true,
      ...(typeof item.replacesWindowId === "string" && item.replacesWindowId ? { replacesWindowId: item.replacesWindowId } : {})
    }];
  });
  const hiddenWindowIds = new Set(windows.filter(({ hidden }) => hidden).map(({ windowId }) => windowId));
  const normalizedWindows = windows.map(({ replacesWindowId, ...window }) =>
    replacesWindowId && hiddenWindowIds.has(replacesWindowId) ? { ...window, replacesWindowId } : window);
  return {
    version: 3, windows: normalizedWindows,
    ...(typeof session.focusedWindowId === "string" && session.focusedWindowId ? { focusedWindowId: session.focusedWindowId } : {})
  };
};

export const createWindowSessionStore = (storage: Storage): WindowSessionStore => ({
  get() {
    try {
      // Version 2 entries and the older open-napplets list keyed windows by bare
      // d tags, which cannot identify a publisher or manifest kind. Discard them
      // instead of guessing a catalog identity.
      const stored = storage.getItem(WINDOW_SESSION_KEY);
      if (stored !== null) return parseSession(JSON.parse(stored)) ?? emptySession();
      return emptySession();
    } catch (error) {
      console.warn("Unable to read saved Napplet window session", error);
      return emptySession();
    }
  },
  set(session) {
    try {
      storage.setItem(WINDOW_SESSION_KEY, JSON.stringify(session));
      for (const retired of RETIRED_WINDOW_SESSION_KEYS) storage.removeItem(retired);
    } catch (error) {
      console.warn("Unable to save Napplet window session", error);
    }
  }
});
