import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import type { Plugin, ViteDevServer } from "vite";
import { NAPPLET_KIND_NAMED, parseManifestStructure, type ManifestTemplate } from "../../packages/napplet-manifest/src/index.js";

const SIDECAR_FILE = ".nip5a-manifest.json";

export interface BuiltInArchetype {
  readonly slug: string;
  readonly convention: string;
  readonly params: readonly string[];
}

interface PackageNappletMetadata {
  readonly dTag: string;
  readonly title?: string;
  readonly description: string;
  readonly requires: readonly string[];
  readonly optional?: readonly string[];
  readonly archetypes?: readonly { readonly slug: string; readonly convention: string; readonly params?: readonly string[] }[];
}

export interface BuiltInNapplet {
  readonly name: string;
  readonly dTag: string;
  readonly title?: string;
  readonly description: string;
  readonly requires: readonly string[];
  readonly optional: readonly string[];
  readonly archetypes: readonly BuiltInArchetype[];
  readonly dist: string;
  readonly artifactHash: string;
  readonly template: ManifestTemplate;
}

const sha256 = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

const walk = (root: string, current = root): string[] => readdirSync(current, { withFileTypes: true }).flatMap((entry) => {
  const path = join(current, entry.name);
  return entry.isDirectory() ? walk(root, path) : [relative(root, path).split(sep).join("/")];
});

export const isRuntimeArtifact = (path: string): boolean => path === "index.html";

const statExists = (path: string): boolean => existsSync(path) && statSync(path).isFile();

const stringArray = (value: unknown, field: string, dTag: string): readonly string[] => {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string" || item.trim().length === 0)) {
    throw new Error(`Built-in Napplet ${dTag} package metadata field "${field}" must be an array of non-empty strings`);
  }
  return [...value] as string[];
};

function parsePackageMetadata(raw: unknown, dirName: string): PackageNappletMetadata {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(`Built-in Napplet ${dirName} package.json is missing napplet metadata`);
  }
  const value = raw as Record<string, unknown>;
  const dTag = value.dTag;
  if (typeof dTag !== "string" || dTag.length === 0) throw new Error(`Built-in Napplet ${dirName} metadata requires a non-empty dTag`);
  const description = value.description;
  if (typeof description !== "string" || description.trim().length === 0) {
    throw new Error(`Built-in Napplet ${dTag} metadata requires a plain-text description`);
  }
  const title = value.title;
  if (title !== undefined && (typeof title !== "string" || title.trim().length === 0)) {
    throw new Error(`Built-in Napplet ${dTag} metadata title must be a non-empty string`);
  }
  const requires = stringArray(value.requires ?? [], "requires", dTag);
  const optional = value.optional === undefined ? [] : stringArray(value.optional, "optional", dTag);
  const archetypesRaw = value.archetypes;
  if (archetypesRaw !== undefined && !Array.isArray(archetypesRaw)) {
    throw new Error(`Built-in Napplet ${dTag} metadata archetypes must be an array`);
  }
  const archetypes = (archetypesRaw ?? []).map((item): { slug: string; convention: string; params: string[] } => {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new Error(`Built-in Napplet ${dTag} metadata archetype entry is invalid`);
    }
    const entry = item as Record<string, unknown>;
    if (typeof entry.slug !== "string" || entry.slug.length === 0
      || typeof entry.convention !== "string" || entry.convention.length === 0) {
      throw new Error(`Built-in Napplet ${dTag} metadata archetype requires slug and convention`);
    }
    const params = entry.params === undefined ? [] : stringArray(entry.params, "archetypes.params", dTag);
    return { slug: entry.slug, convention: entry.convention, params: [...params] };
  });
  return {
    dTag,
    ...(typeof title === "string" ? { title } : {}),
    description,
    requires,
    optional,
    archetypes
  };
}

const sortedUnique = (values: readonly string[]): string[] => [...new Set(values)].sort();
const sortedDomains = (values: readonly string[]): string[] => [...values].sort();

function assertDomainsMatch(label: string, actual: readonly string[], expected: readonly string[], dTag: string): void {
  if (JSON.stringify(sortedDomains(actual)) !== JSON.stringify(sortedDomains(expected))) {
    throw new Error(`Built-in Napplet ${dTag} package metadata ${label} does not match generated sidecar: expected ${JSON.stringify(expected)}, found ${JSON.stringify(actual)}`);
  }
}

export function discoverBuiltInNapplets(repositoryRoot: string): BuiltInNapplet[] {
  const nappletsRoot = join(repositoryRoot, "napplets");
  return readdirSync(nappletsRoot, { withFileTypes: true }).filter((entry) => entry.isDirectory()).flatMap((entry) => {
    const appRoot = join(nappletsRoot, entry.name);
    const packagePath = join(appRoot, "package.json");
    const indexHtml = join(appRoot, "dist", "index.html");
    if (!statExists(packagePath) || !statExists(indexHtml)) return [];
    const packageJson = JSON.parse(readFileSync(packagePath, "utf8")) as { name?: string; napplet?: unknown };
    if (!packageJson.napplet) return [];
    const metadata = parsePackageMetadata(packageJson.napplet, entry.name);
    const dist = dirname(indexHtml);
    const runtimeFiles = walk(dist).filter((path) => path !== SIDECAR_FILE);
    if (runtimeFiles.length !== 1 || runtimeFiles[0] !== "index.html") {
      throw new Error(`Built-in Napplet ${metadata.dTag} dist must contain one self-contained index.html; found ${runtimeFiles.join(", ") || "(none)"}`);
    }
    const sidecarPath = join(dist, SIDECAR_FILE);
    if (!statExists(sidecarPath)) {
      throw new Error(`Built-in Napplet ${metadata.dTag} is missing generated ${SIDECAR_FILE}; rebuild with the current NIP-5D Vite plugin`);
    }
    let sidecar: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(readFileSync(sidecarPath, "utf8"));
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
      sidecar = parsed as Record<string, unknown>;
    } catch {
      throw new Error(`Built-in Napplet ${metadata.dTag} has an unreadable generated ${SIDECAR_FILE}`);
    }
    const template: ManifestTemplate = {
      kind: sidecar.kind as number,
      tags: sidecar.tags as string[][],
      content: sidecar.content as string,
      ...(typeof sidecar.created_at === "number" ? { created_at: sidecar.created_at } : {})
    };
    const manifest = parseManifestStructure(template);
    if (manifest.kind !== NAPPLET_KIND_NAMED) {
      throw new Error(`Built-in Napplet ${metadata.dTag} generated sidecar must be a named kind 35129 manifest`);
    }
    const indexHash = sha256(readFileSync(indexHtml));
    if (manifest.artifactHash !== indexHash) {
      throw new Error(`Built-in Napplet ${metadata.dTag} generated x hash does not match dist/index.html; rebuild the Napplet`);
    }
    if (manifest.dTag !== metadata.dTag) {
      throw new Error(`Built-in Napplet ${metadata.dTag} generated d tag does not match package metadata`);
    }
    if (manifest.description !== metadata.description) {
      throw new Error(`Built-in Napplet ${metadata.dTag} package description does not match generated sidecar`);
    }
    if ((manifest.title ?? undefined) !== (metadata.title ?? undefined)) {
      throw new Error(`Built-in Napplet ${metadata.dTag} package title does not match generated sidecar`);
    }
    assertDomainsMatch("requires", manifest.requiredDomains, metadata.requires, metadata.dTag);
    assertDomainsMatch("optional", manifest.optionalDomains, metadata.optional ?? [], metadata.dTag);
    const expectedArchetypes = (metadata.archetypes ?? []).map((item) => ({
      slug: item.slug, convention: item.convention, params: [...(item.params ?? [])]
    }));
    const expectedContracts = expectedArchetypes
      .map((item) => JSON.stringify({ convention: item.convention, params: item.params }))
      .sort();
    const actualContracts = manifest.contracts
      .map((item) => JSON.stringify({ convention: item.convention, params: [...item.params] }))
      .sort();
    if (JSON.stringify(sortedUnique(manifest.archetypes)) !== JSON.stringify(sortedUnique(expectedArchetypes.map((item) => item.slug)))
      || JSON.stringify(expectedContracts) !== JSON.stringify(actualContracts)
      || manifest.intents.length !== expectedArchetypes.length) {
      throw new Error(`Built-in Napplet ${metadata.dTag} package archetypes do not match generated z/i sidecar tags`);
    }
    return [{
      name: metadata.dTag,
      dTag: metadata.dTag,
      ...(metadata.title !== undefined ? { title: metadata.title } : {}),
      description: metadata.description,
      requires: [...manifest.requiredDomains],
      optional: [...manifest.optionalDomains],
      archetypes: expectedArchetypes,
      dist,
      artifactHash: indexHash,
      template
    }];
  });
}

export function builtInNappletBuildId(repositoryRoot: string): string {
  const artifacts = discoverBuiltInNapplets(repositoryRoot).map(({ dTag, artifactHash, template }) => ({
    dTag, artifactHash, template
  })).sort((left, right) => left.dTag.localeCompare(right.dTag));
  return createHash("sha256").update(JSON.stringify(artifacts)).digest("hex").slice(0, 20);
}

export const nappletRegistryJson = (napplets: readonly BuiltInNapplet[], base: string, development: boolean): string => JSON.stringify({
  version: 2,
  napplets: [...napplets].sort((left, right) => left.dTag.localeCompare(right.dTag)).map((napplet) => ({
    name: napplet.name,
    dTag: napplet.dTag,
    ...(napplet.title !== undefined ? { title: napplet.title } : {}),
    description: napplet.description,
    artifactHash: napplet.artifactHash,
    requires: napplet.requires,
    optional: napplet.optional,
    archetypes: napplet.archetypes,
    url: `${base}${development ? "napplets.dev" : "napplets"}/${encodeURIComponent(napplet.dTag)}/index.html`,
    template: napplet.template
  }))
}, null, 2);

const isStaleNapplet = (napplet: BuiltInNapplet): boolean => {
  const source = newestMtime(resolve(napplet.dist, "..", "src"));
  const artifact = newestMtime(napplet.dist);
  return source > 0 && artifact > 0 && source > artifact;
};

export function staleNapplets(repositoryRoot: string): string[] {
  return discoverBuiltInNapplets(repositoryRoot).filter(isStaleNapplet).map((napplet) => napplet.name);
}

const newestMtime = (root: string): number => {
  if (!existsSync(root)) return 0;
  return walk(root).reduce((newest, path) => Math.max(newest, statSync(join(root, path)).mtimeMs), 0);
};

export const DEV_ARTIFACT_RETRY_WINDOW_MS = 1_000;
const DEV_ARTIFACT_RETRY_INTERVAL_MS = 25;

const sleep = (ms: number): Promise<void> => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));

/* A Napplet watcher rewrites dist/index.html and .nip5a-manifest.json separately.
   During that window the artifact and sidecar can disagree. Keep retrying briefly so
   development requests wait for the rebuild instead of failing or crashing the shell. */
export async function retryDevArtifactRead<T>(
  read: () => T,
  retryWindowMs = DEV_ARTIFACT_RETRY_WINDOW_MS
): Promise<T> {
  const deadline = Date.now() + retryWindowMs;
  for (;;) {
    try {
      return read();
    } catch (error) {
      if (Date.now() >= deadline) throw error;
      await sleep(DEV_ARTIFACT_RETRY_INTERVAL_MS);
    }
  }
}

/* Chokidar 4 has no glob support, so each dist directory is registered by path.
   Registration repeats whenever the registry is read, which picks up Napplets built after startup.
   Files present at registration are inventoried: chokidar replays them as "add" events, and those
   describe the state the page is already loading, not a rebuild worth reloading for. */
const artifactWatchers = new WeakMap<ViteDevServer, Set<string>>();

/* Watcher events and configured paths can disagree about symlinked parents
   (macOS /var vs /private/var), so every path is compared as a real path. */
const realPath = (path: string): string => {
  return existsSync(path) ? realpathSync(path) : resolve(path);
};

const recordNappletArtifacts = (server: ViteDevServer, napplets: readonly BuiltInNapplet[]): void => {
  let inventory = artifactWatchers.get(server);
  if (!inventory) {
    inventory = new Set<string>();
    artifactWatchers.set(server, inventory);
  }
  for (const napplet of napplets) {
    inventory.add(realPath(join(napplet.dist, "index.html")));
    server.watcher.add(napplet.dist);
  }
};

const watchNappletArtifacts = (server: ViteDevServer, repositoryRoot: string): void => {
  try {
    recordNappletArtifacts(server, discoverBuiltInNapplets(repositoryRoot));
  } catch {
    // Watchers already registered stay active, and later reads register new artifacts.
  }
};

const reloadOnArtifactChange = (server: ViteDevServer, repositoryRoot: string): void => {
  const nappletsRoot = realPath(join(repositoryRoot, "napplets"));
  let pending: NodeJS.Timeout | undefined;
  server.watcher.on("all", (event, changed) => {
    const path = realPath(changed);
    if (!path.startsWith(`${nappletsRoot}${sep}`) || !path.includes(`${sep}dist${sep}`)) return;
    const inventory = artifactWatchers.get(server);
    if (event === "add" && inventory?.delete(path)) return;
    clearTimeout(pending);
    pending = setTimeout(() => {
      server.config.logger.info("napplet artifact changed, reloading shell");
      server.hot.send({ type: "full-reload", path: "*" });
    }, 120);
  });
};

export function packagedRegistryDrift(repositoryRoot: string, outDir: string, base: string): string | undefined {
  const packagedPath = join(outDir, "napplets.json");
  let packaged: string;
  try {
    packaged = readFileSync(packagedPath, "utf8");
  } catch {
    return `${packagedPath} is missing — build the shell before previewing it`;
  }
  const current = nappletRegistryJson(discoverBuiltInNapplets(repositoryRoot), base, false);
  if (packaged === current) return undefined;
  return `${packagedPath} packages different Napplet artifacts than napplets/*/dist — rebuild the shell`;
}

export interface BuiltInNappletsOptions {
  readonly retryWindowMs?: number;
}

export function builtInNapplets(repositoryRoot: string, options: BuiltInNappletsOptions = {}): Plugin {
  let base = "/";
  let outDir = "dist";
  const retryWindowMs = options.retryWindowMs ?? DEV_ARTIFACT_RETRY_WINDOW_MS;
  const serve = (server: ViteDevServer): void => {
    watchNappletArtifacts(server, repositoryRoot);
    reloadOnArtifactChange(server, repositoryRoot);
    server.middlewares.use(async (request, response, next) => {
      try {
        const pathname = new URL(request.url ?? "/", "http://vite.local").pathname;
        const registryPath = `${base}napplets.dev.json`.replace(/\/+/g, "/");
        const artifactBase = `${base}napplets.dev/`.replace(/\/+/g, "/");
        const isRegistry = pathname === registryPath;
        if (!isRegistry && !pathname.startsWith(artifactBase)) { next(); return; }

        let napplets: BuiltInNapplet[];
        try {
          napplets = await retryDevArtifactRead(() => discoverBuiltInNapplets(repositoryRoot), retryWindowMs);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          response.statusCode = 503;
          response.setHeader("Content-Type", isRegistry ? "application/json; charset=utf-8" : "text/plain; charset=utf-8");
          response.setHeader("Cache-Control", "no-store");
          response.setHeader("Retry-After", "1");
          response.end(isRegistry
            ? JSON.stringify({ error: "napplet-artifacts-rebuilding", message })
            : `Napplet artifacts are being rebuilt: ${message}`);
          return;
        }
        recordNappletArtifacts(server, napplets);

        if (isRegistry) {
          const stale = napplets.filter(isStaleNapplet).map((napplet) => napplet.name);
          if (stale.length > 0) {
            const message = `Napplet dist is older than src: ${stale.join(", ")}. Rebuild stale Napplet artifacts before loading the shell.`;
            server.config.logger.error(message);
            response.statusCode = 503;
            response.setHeader("Content-Type", "application/json; charset=utf-8");
            response.setHeader("Cache-Control", "no-store");
            response.setHeader("Retry-After", "1");
            response.setHeader("X-Napplet-Stale", stale.join(","));
            response.end(JSON.stringify({ error: "stale-napplet-artifacts", message, napplets: stale }));
            return;
          }
          response.setHeader("Content-Type", "application/json; charset=utf-8");
          response.setHeader("Cache-Control", "no-store");
          response.setHeader("X-Napplet-Stale", "none");
          response.end(nappletRegistryJson(napplets, base, true));
          return;
        }

        const [encodedName, ...segments] = pathname.slice(artifactBase.length).split("/");
        if (!encodedName) { response.statusCode = 404; response.end("Napplet name missing"); return; }
        const napplet = napplets.find((item) => item.dTag === decodeURIComponent(encodedName));
        const stale = napplets.filter(isStaleNapplet).map((item) => item.name);
        if (napplet && stale.includes(napplet.dTag)) {
          response.statusCode = 503;
          response.setHeader("Content-Type", "text/plain; charset=utf-8");
          response.setHeader("Cache-Control", "no-store");
          response.setHeader("Retry-After", "1");
          response.setHeader("X-Napplet-Stale", napplet.dTag);
          response.end(`Napplet dist is older than src: ${napplet.dTag}. Rebuild stale Napplet artifacts before loading it.`);
          return;
        }
        const path = segments.map(decodeURIComponent).join("/");
        if (!napplet || !isRuntimeArtifact(path)) {
          response.statusCode = 404;
          response.end("Napplet dist file is not built yet");
          return;
        }
        try {
          const html = readFileSync(join(napplet.dist, "index.html"));
          response.setHeader("Content-Type", "text/html; charset=utf-8");
          response.setHeader("Cache-Control", "no-store");
          response.end(html);
        } catch {
          response.statusCode = 503;
          response.setHeader("Content-Type", "text/plain; charset=utf-8");
          response.setHeader("Cache-Control", "no-store");
          response.setHeader("Retry-After", "1");
          response.end("Napplet artifact is being rebuilt; retry.");
        }
      } catch (error) {
        if (!response.writableEnded) next(error as Error);
      }
    });
  };
  return {
    name: "platform-built-in-napplets",
    configResolved(config) { base = config.base; outDir = resolve(config.root, config.build.outDir); },
    configureServer: serve,
    configurePreviewServer() {
      const drift = packagedRegistryDrift(repositoryRoot, outDir, base);
      if (drift) throw new Error(`Refusing to preview a stale shell build: ${drift}`);
    },
    generateBundle() {
      const napplets = discoverBuiltInNapplets(repositoryRoot);
      if (napplets.length === 0) this.warn("No built Napplets found");
      const stale = staleNapplets(repositoryRoot);
      if (stale.length > 0) {
        this.error(`Refusing to package stale Napplet artifacts: ${stale.join(", ")}. Run pnpm --filter '@platform/*-napplet' build first.`);
      }
      for (const napplet of napplets) {
        this.emitFile({ type: "asset", fileName: `napplets/${napplet.dTag}/index.html`, source: readFileSync(join(napplet.dist, "index.html")) });
      }
      this.emitFile({ type: "asset", fileName: "napplets.json", source: nappletRegistryJson(napplets, base, false) });
    }
  };
}
