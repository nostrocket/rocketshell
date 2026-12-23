import { PLATFORM_COMPATIBILITY, PLATFORM_DATABASE_NAMES, type PlatformCompatibility } from "@project/platform-nap-contract";

const DATABASE_VERSION = 1;
const RECORDS = "records";
const COMPATIBILITY = "compatibility";

export interface PlatformMetadataRecord {
  readonly profile: string;
  readonly compatibility: PlatformCompatibility;
  readonly schemaVersions: {
    readonly metadata: 1;
    readonly packages: 2;
    readonly privateAccounts: 1;
  };
}

function transactionDone(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error ?? new Error("IndexedDB transaction aborted"));
    transaction.onerror = () => reject(transaction.error ?? new Error("IndexedDB transaction failed"));
  });
}

export class PlatformMetadataStore {
  private constructor(private readonly database: IDBDatabase) {}

  static async open(): Promise<PlatformMetadataStore> {
    const request = indexedDB.open(PLATFORM_DATABASE_NAMES.metadata, DATABASE_VERSION);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(RECORDS)) request.result.createObjectStore(RECORDS);
    };
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      let blocked = false;
      request.onblocked = () => {
        blocked = true;
        reject(new Error("Platform database upgrade is blocked by another open Rocketshell tab or worker; close it and reload"));
      };
      request.onsuccess = () => {
        if (blocked) request.result.close();
        else resolve(request.result);
      };
      request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed"));
    });
    const store = new PlatformMetadataStore(database);
    await store.writeCompatibility();
    return store;
  }

  private async writeCompatibility(): Promise<void> {
    const record: PlatformMetadataRecord = {
      profile: PLATFORM_COMPATIBILITY.profile,
      compatibility: PLATFORM_COMPATIBILITY,
      schemaVersions: { metadata: 1, packages: 2, privateAccounts: 1 }
    };
    const transaction = this.database.transaction(RECORDS, "readwrite");
    transaction.objectStore(RECORDS).put(record, COMPATIBILITY);
    await transactionDone(transaction);
  }

  close(): void { this.database.close(); }
}
