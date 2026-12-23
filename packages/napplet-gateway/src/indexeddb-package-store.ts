import type { InstallationRecord, PackageStore, StageOptions, StoredArtifact } from "./types.js";
import { PLATFORM_DATABASE_NAMES } from "@project/platform-nap-contract";

const DATABASE_VERSION = 2;
export const PACKAGE_DATABASE_NAME = PLATFORM_DATABASE_NAMES.packages;
const STAGED = "staged";
const PACKAGES = "packages";
const ACTIVE = "active";
const packageKey = (catalogId: string, artifactHash: string): string => catalogId + "\0" + artifactHash;

interface StoredPackage extends InstallationRecord { readonly packageKey: string }
interface ActiveRecord { readonly catalogId: string; readonly artifactHash: string }

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed"));
  });
}

function transactionDone(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error ?? new Error("IndexedDB transaction aborted"));
    transaction.onerror = () => reject(transaction.error ?? new Error("IndexedDB transaction failed"));
  });
}

export class IndexedDbPackageStore implements PackageStore {
  private constructor(private readonly database: IDBDatabase) {}

  static async open(name: string = PACKAGE_DATABASE_NAME): Promise<IndexedDbPackageStore> {
    const request = indexedDB.open(name, DATABASE_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      // Version 1 stored legacy aggregate records. Never let them be interpreted as
      // NIP-5D catalog records: recreate all three stores on upgrade.
      for (const storeName of [STAGED, PACKAGES, ACTIVE]) {
        if (database.objectStoreNames.contains(storeName)) database.deleteObjectStore(storeName);
      }
      database.createObjectStore(STAGED, { keyPath: "installationId" });
      database.createObjectStore(PACKAGES, { keyPath: "packageKey" });
      database.createObjectStore(ACTIVE, { keyPath: "catalogId" });
    };
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      let blocked = false;
      request.onblocked = () => {
        blocked = true;
        reject(new Error("Package database upgrade is blocked by another open Rocketshell tab or worker; close it and reload"));
      };
      request.onsuccess = () => {
        if (blocked) request.result.close();
        else resolve(request.result);
      };
      request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed"));
    });
    return new IndexedDbPackageStore(database);
  }

  close(): void { this.database.close(); }

  async stage(record: InstallationRecord, options: StageOptions = {}): Promise<void> {
    const transaction = this.database.transaction([STAGED, PACKAGES], "readwrite");
    const existing = await requestResult(
      transaction.objectStore(PACKAGES).get(packageKey(record.catalogId, record.artifactHash)) as IDBRequest<StoredPackage | undefined>
    );
    if (existing && !options.replaceExisting) { transaction.abort(); throw new Error("Package version already committed"); }
    transaction.objectStore(STAGED).add(structuredClone(record));
    await transactionDone(transaction);
  }

  async commit(installationId: string): Promise<void> {
    const transaction = this.database.transaction([STAGED, PACKAGES], "readwrite");
    const staged = await requestResult(
      transaction.objectStore(STAGED).get(installationId) as IDBRequest<InstallationRecord | undefined>
    );
    if (!staged) { transaction.abort(); throw new Error("Unknown staged installation"); }
    const stored: StoredPackage = { ...staged, packageKey: packageKey(staged.catalogId, staged.artifactHash) };
    transaction.objectStore(PACKAGES).put(stored);
    transaction.objectStore(STAGED).delete(installationId);
    await transactionDone(transaction);
  }

  async activate(catalogId: string, artifactHash: string): Promise<void> {
    const transaction = this.database.transaction([PACKAGES, ACTIVE], "readwrite");
    const stored = await requestResult(
      transaction.objectStore(PACKAGES).get(packageKey(catalogId, artifactHash)) as IDBRequest<StoredPackage | undefined>
    );
    if (!stored) { transaction.abort(); throw new Error("Cannot activate uncommitted package"); }
    transaction.objectStore(ACTIVE).put({ catalogId, artifactHash } satisfies ActiveRecord);
    await transactionDone(transaction);
  }

  async deactivate(catalogId: string): Promise<void> {
    const transaction = this.database.transaction(ACTIVE, "readwrite");
    const active = await requestResult(
      transaction.objectStore(ACTIVE).get(catalogId) as IDBRequest<ActiveRecord | undefined>
    );
    if (!active) { transaction.abort(); throw new Error("No active package for catalog id"); }
    transaction.objectStore(ACTIVE).delete(catalogId);
    await transactionDone(transaction);
  }

  async get(catalogId: string, artifactHash: string): Promise<InstallationRecord | undefined> {
    const transaction = this.database.transaction(PACKAGES, "readonly");
    const stored = await requestResult(
      transaction.objectStore(PACKAGES).get(packageKey(catalogId, artifactHash)) as IDBRequest<StoredPackage | undefined>
    );
    await transactionDone(transaction);
    if (!stored) return undefined;
    const { packageKey: _packageKey, ...record } = stored;
    return record;
  }

  async getActive(catalogId: string): Promise<InstallationRecord | undefined> {
    const transaction = this.database.transaction(ACTIVE, "readonly");
    const active = await requestResult(
      transaction.objectStore(ACTIVE).get(catalogId) as IDBRequest<ActiveRecord | undefined>
    );
    await transactionDone(transaction);
    return active ? this.get(active.catalogId, active.artifactHash) : undefined;
  }

  async listActive(): Promise<InstallationRecord[]> {
    const transaction = this.database.transaction(ACTIVE, "readonly");
    const active = await requestResult(transaction.objectStore(ACTIVE).getAll() as IDBRequest<ActiveRecord[]>);
    await transactionDone(transaction);
    const records = await Promise.all(active.map((item) => this.get(item.catalogId, item.artifactHash)));
    return records.filter((record): record is InstallationRecord => Boolean(record));
  }

  async getArtifact(catalogId: string, artifactHash: string): Promise<StoredArtifact | undefined> {
    return (await this.get(catalogId, artifactHash))?.artifact;
  }

  async discard(installationId: string): Promise<void> {
    const transaction = this.database.transaction(STAGED, "readwrite");
    transaction.objectStore(STAGED).delete(installationId);
    await transactionDone(transaction);
  }
}
