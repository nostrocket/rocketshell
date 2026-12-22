export interface OutboxPublishAllowanceStore {
  has(scope: string): boolean;
  allow(scope: string): void;
}

/** Persist per-napplet approval for NAP-OUTBOX publishing after an explicit user choice. */
export function createOutboxPublishAllowanceStore(
  storage: Pick<Storage, "getItem" | "setItem">,
  key = "platform:outbox-publish-allowances:v1"
): OutboxPublishAllowanceStore {
  const read = (): string[] => {
    try {
      const parsed: unknown = JSON.parse(storage.getItem(key) ?? "[]");
      return Array.isArray(parsed) ? parsed.filter((entry): entry is string => typeof entry === "string") : [];
    } catch { return []; }
  };
  return {
    has(scope) { return read().includes(scope); },
    allow(scope) {
      const current = read();
      if (current.includes(scope)) return;
      try { storage.setItem(key, JSON.stringify([...current, scope])); } catch { /* storage unavailable */ }
    }
  };
}
