import type { InstallationRecord, PackageStore, StageOptions, StoredArtifact } from "./types.js";

const key = (catalogId: string, artifactHash: string): string => catalogId + "\0" + artifactHash;

export class MemoryPackageStore implements PackageStore {
  readonly #staged = new Map<string, InstallationRecord>();
  readonly #committed = new Map<string, InstallationRecord>();
  readonly #active = new Map<string, string>();

  async stage(record: InstallationRecord, options: StageOptions = {}): Promise<void> {
    if (this.#committed.has(key(record.catalogId, record.artifactHash)) && !options.replaceExisting) {
      throw new Error("Package version already committed");
    }
    this.#staged.set(record.installationId, structuredClone(record));
  }

  async commit(installationId: string): Promise<void> {
    const record = this.#staged.get(installationId);
    if (!record) throw new Error("Unknown staged installation");
    this.#committed.set(key(record.catalogId, record.artifactHash), record);
    this.#staged.delete(installationId);
  }

  async activate(catalogId: string, artifactHash: string): Promise<void> {
    if (!this.#committed.has(key(catalogId, artifactHash))) throw new Error("Cannot activate uncommitted package");
    this.#active.set(catalogId, artifactHash);
  }

  async deactivate(catalogId: string): Promise<void> {
    if (!this.#active.has(catalogId)) throw new Error("No active package for catalog id");
    this.#active.delete(catalogId);
  }

  async get(catalogId: string, artifactHash: string): Promise<InstallationRecord | undefined> {
    const record = this.#committed.get(key(catalogId, artifactHash));
    return record ? structuredClone(record) : undefined;
  }

  async getActive(catalogId: string): Promise<InstallationRecord | undefined> {
    const hash = this.#active.get(catalogId);
    return hash ? this.get(catalogId, hash) : undefined;
  }

  async listActive(): Promise<InstallationRecord[]> {
    return Promise.all([...this.#active].map(([catalogId, hash]) => this.get(catalogId, hash)))
      .then((records) => records.filter((record): record is InstallationRecord => Boolean(record)));
  }

  async getArtifact(catalogId: string, artifactHash: string): Promise<StoredArtifact | undefined> {
    return (await this.get(catalogId, artifactHash))?.artifact;
  }

  async discard(installationId: string): Promise<void> { this.#staged.delete(installationId); }
}
