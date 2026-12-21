import { isCatalogIdentifier } from "@platform/napplet-manifest";

export interface IntentPreferenceStore {
  get(account: string, archetype: string): string | undefined;
  set(account: string, archetype: string, catalogId: string): void;
  remove(account: string, archetype: string): void;
}

// Version 2 stores opaque NIP-5D catalog identifiers. Legacy v1 entries held bare
// d tags and cannot be mapped safely when publishers share a d tag, so they are
// intentionally ignored rather than guessed.
export function createIntentPreferenceStore(storage: Pick<Storage, "getItem" | "setItem" | "removeItem">, prefix = "platform:intent-default:v2:"): IntentPreferenceStore {
  const key = (account: string, archetype: string): string => `${prefix}${encodeURIComponent(account)}:${encodeURIComponent(archetype)}`;
  return {
    get: (account, archetype) => {
      const value = storage.getItem(key(account, archetype));
      return value !== null && isCatalogIdentifier(value) ? value : undefined;
    },
    set: (account, archetype, catalogId) => {
      if (!isCatalogIdentifier(catalogId)) throw new TypeError("Intent default handler must be an opaque catalog identifier");
      storage.setItem(key(account, archetype), catalogId);
    },
    remove: (account, archetype) => storage.removeItem(key(account, archetype))
  };
}
