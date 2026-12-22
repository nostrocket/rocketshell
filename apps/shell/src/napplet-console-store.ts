export const NAPPLET_LOG_LIMIT = 500;

export type NappletLogLevel = "debug" | "log" | "info" | "warn" | "error";
export interface NappletLog {
  readonly id: number;
  readonly windowId: string;
  readonly level: NappletLogLevel;
  readonly timestamp: number;
  readonly args: readonly string[];
}
export interface NappletConsoleEntry {
  readonly level: NappletLogLevel;
  readonly timestamp: number;
  readonly args: readonly string[];
}

export interface NappletConsoleStore {
  append(windowId: string, message: NappletConsoleEntry): void;
  list(windowId: string): readonly NappletLog[];
  clear(windowId: string): void;
  remove(windowId: string): void;
  subscribe(listener: (windowId: string) => void): () => void;
}

export const createNappletConsoleStore = (limit = NAPPLET_LOG_LIMIT): NappletConsoleStore => {
  const logs = new Map<string, NappletLog[]>();
  const listeners = new Set<(windowId: string) => void>();
  let nextId = 1;
  const notify = (windowId: string): void => { for (const listener of listeners) listener(windowId); };
  return {
    append(windowId, message) {
      const entries = logs.get(windowId) ?? [];
      entries.push({ id: nextId++, windowId, level: message.level, timestamp: message.timestamp, args: message.args });
      if (entries.length > limit) entries.splice(0, entries.length - limit);
      logs.set(windowId, entries);
      notify(windowId);
    },
    list: (windowId) => Object.freeze([...(logs.get(windowId) ?? [])]),
    clear(windowId) { logs.delete(windowId); notify(windowId); },
    remove(windowId) { logs.delete(windowId); notify(windowId); },
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); }
  };
};
