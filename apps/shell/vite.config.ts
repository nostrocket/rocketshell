import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createLogger, defineConfig, type Logger, type Plugin } from "vite";
import { verifyEvent } from "nostr-tools/pure";
import { builtInNappletBuildId, builtInNapplets, DEV_ARTIFACT_RETRY_WINDOW_MS, retryDevArtifactRead } from "./vite.napplets.js";

export const sourceBuildId = (repositoryRoot: string, nappletBuildId: string): string => {
  const hash = createHash("sha256").update(nappletBuildId);
  const roots = [resolve(repositoryRoot, "apps/shell/src"), resolve(repositoryRoot, "packages/napplet-gateway/src")];
  const addTree = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true }).sort((left, right) => left.name.localeCompare(right.name))) {
      const path = resolve(directory, entry.name);
      if (entry.isDirectory()) addTree(path);
      else if (entry.isFile()) hash.update(path.slice(repositoryRoot.length)).update("\0").update(readFileSync(path));
    }
  };
  for (const root of roots) addTree(root);
  hash.update(readFileSync(resolve(repositoryRoot, "pnpm-lock.yaml")));
  return hash.digest("hex");
};

export const currentDevBuildId = (repositoryRoot: string): string =>
  sourceBuildId(repositoryRoot, builtInNappletBuildId(repositoryRoot));

export const currentGitCommit = (repositoryRoot: string): string => {
  try {
    return execFileSync("git", ["rev-parse", "--verify", "HEAD"], {
      cwd: repositoryRoot,
      stdio: ["ignore", "pipe", "ignore"]
    }).toString("utf8").trim();
  } catch {
    return "";
  }
};

export const devServiceWorker = (
  currentBuildId: () => string,
  retryWindowMs = DEV_ARTIFACT_RETRY_WINDOW_MS
): Plugin => ({
  name: "platform-dev-service-worker",
  apply: "serve",
  configureServer(server) {
    server.middlewares.use(async (request, response, next) => {
      try {
        const pathname = new URL(request.url ?? "/", "http://vite.local").pathname;
        const workerPath = `${server.config.base}service-worker.js`.replace(/\/+/g, "/");
        const identityPath = `${server.config.base}shell-build-id.json`.replace(/\/+/g, "/");
        if (pathname !== identityPath && pathname !== workerPath) {
          next();
          return;
        }

        let buildId: string;
        try {
          buildId = await retryDevArtifactRead(currentBuildId, retryWindowMs);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          response.statusCode = 503;
          response.setHeader("Content-Type", pathname === identityPath ? "application/json; charset=utf-8" : "application/javascript; charset=utf-8");
          response.setHeader("Cache-Control", "no-store");
          response.setHeader("Retry-After", "1");
          response.end(pathname === identityPath
            ? JSON.stringify({ error: "napplet-artifacts-rebuilding", message })
            : "// Shell build identity unavailable while Napplet artifacts rebuild; retry.\n");
          return;
        }

        if (pathname === identityPath) {
          response.statusCode = 200;
          response.setHeader("Content-Type", "application/json; charset=utf-8");
          response.setHeader("Cache-Control", "no-store");
          response.end(JSON.stringify({ buildId }));
          return;
        }

        try {
          const transformed = await server.transformRequest("/src/service-worker.ts");
          if (!transformed) {
            next();
            return;
          }
          response.statusCode = 200;
          response.setHeader("Content-Type", "application/javascript; charset=utf-8");
          response.setHeader("Cache-Control", "no-store");
          response.setHeader("Service-Worker-Allowed", server.config.base);
          response.end(transformed.code.replaceAll("__SHELL_BUILD_ID__", JSON.stringify(buildId)));
        } catch (error) {
          next(error as Error);
        }
      } catch (error) {
        if (!response.writableEnded) next(error as Error);
      }
    });
  }
});

const testBlossomServer = (): Plugin => ({
  name: "platform-test-blossom",
  apply: "serve",
  configurePreviewServer(server) {
    if (process.env.PLATFORM_TEST_BLOSSOM !== "true") return;
    server.middlewares.use((request, response, next) => {
      const pathname = new URL(request.url ?? "/", "http://vite.local").pathname;
      if (!pathname.startsWith("/mock-blossom")) { next(); return; }
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        try {
          const authorization = request.headers.authorization;
          if (!authorization?.startsWith("Nostr ")) throw new Error("missing authorization");
          const event = JSON.parse(Buffer.from(authorization.slice(6), "base64").toString("utf8"));
          if (!verifyEvent(event) || event.kind !== 24242 || !event.tags.some((tag: unknown) => Array.isArray(tag) && tag[0] === "t" && tag[1] === "upload")) throw new Error("invalid authorization");
          const bytes = Buffer.concat(chunks);
          response.statusCode = 200;
          response.setHeader("Content-Type", "application/json");
          response.end(JSON.stringify({
            url: `https://cdn.example/${event.pubkey}/uploaded.txt`,
            sha256: createHash("sha256").update(bytes).digest("hex"),
            size: bytes.length,
            type: request.headers["content-type"]
          }));
        } catch {
          response.statusCode = 401; response.end("invalid Blossom authorization");
        }
      });
    });
  }
});

const testResourceServer = (): Plugin => ({
  name: "platform-test-resource",
  apply: "serve",
  configurePreviewServer(server) {
    server.middlewares.use((request, response, next) => {
      const pathname = new URL(request.url ?? "/", "http://vite.local").pathname;
      if (pathname !== "/rocketshell/resource-test.png") { next(); return; }
      response.statusCode = 200;
      response.setHeader("Content-Type", "text/plain");
      response.end(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    });
  }
});

const testLegacyServiceWorker = (): Plugin => ({
  name: "platform-test-legacy-service-worker",
  apply: "serve",
  configurePreviewServer(server) {
    server.middlewares.use((request, response, next) => {
      const pathname = new URL(request.url ?? "/", "http://vite.local").pathname;
      const workerPath = `${server.config.base}legacy-service-worker.js`.replace(/\/+/g, "/");
      const v1WorkerPath = `${server.config.base}legacy-v1-worker.js`.replace(/\/+/g, "/");
      const v1PagePath = `${server.config.base}legacy-v1-worker.html`.replace(/\/+/g, "/");
      if (pathname === v1PagePath) {
        response.statusCode = 200;
        response.setHeader("Content-Type", "text/html; charset=utf-8");
        response.setHeader("Cache-Control", "no-store");
        response.end(`<!doctype html><script>
          (async () => {
            await navigator.serviceWorker.register("./legacy-v1-worker.js", { scope: "./", updateViaCache: "none" });
            if (!navigator.serviceWorker.controller) await new Promise((resolve) => navigator.serviceWorker.addEventListener("controllerchange", resolve, { once: true }));
            document.body.dataset.ready = "true";
          })();
        </script>`);
        return;
      }
      if (pathname === v1WorkerPath) {
        response.statusCode = 200;
        response.setHeader("Content-Type", "application/javascript; charset=utf-8");
        response.setHeader("Cache-Control", "no-store");
        response.setHeader("Service-Worker-Allowed", server.config.base);
        response.end(`
          let held;
          self.addEventListener("install", event => event.waitUntil(self.skipWaiting()));
          self.addEventListener("activate", event => event.waitUntil((async () => {
            held = await new Promise((resolve, reject) => {
              const request = indexedDB.open("napplet-packages", 1);
              request.onupgradeneeded = () => {
                const database = request.result;
                database.createObjectStore("staged", { keyPath: "installationId" });
                database.createObjectStore("packages", { keyPath: "packageKey" });
                database.createObjectStore("active", { keyPath: "dTag" });
              };
              request.onsuccess = () => resolve(request.result);
              request.onerror = () => reject(request.error);
            });
            await self.clients.claim();
          })()));
          self.addEventListener("fetch", event => { event.respondWith(fetch(event.request)); });
        `);
        return;
      }
      if (pathname !== workerPath) { next(); return; }
      response.statusCode = 200;
      response.setHeader("Content-Type", "application/javascript; charset=utf-8");
      response.setHeader("Cache-Control", "no-store");
      response.setHeader("Service-Worker-Allowed", server.config.base);
      response.end(`
        const CACHE = "platform-shell-legacy-test";
        self.addEventListener("install", event => event.waitUntil(self.skipWaiting()));
        self.addEventListener("activate", event => event.waitUntil(self.clients.claim()));
        self.addEventListener("fetch", event => {
          if (event.request.method !== "GET" || new URL(event.request.url).origin !== location.origin) return;
          if (new URL(event.request.url).pathname.endsWith("/napplets.json")) {
            event.waitUntil(caches.open("legacy-worker-observations").then(cache =>
              cache.put("/legacy-registry-read", new Response("read"))));
          }
          event.respondWith(caches.match(event.request).then(cached => cached || fetch(event.request).then(async response => {
            if (response.ok) await (await caches.open(CACHE)).put(event.request, response.clone());
            return response;
          })));
        });
      `);
    });
  }
});

const stripAnsi = (value: string): string => value.replace(/\u001b\[[0-9;]*m/g, "");

const quietDevLogger = (): { readonly logger: Logger; setQuiet(value: boolean): void } => {
  const infoLogger = createLogger("info");
  const errorLogger = createLogger("error");
  let quiet = false;
  const logger: Logger = {
    info(message, options) {
      if (!quiet) {
        infoLogger.info(message, options);
        return;
      }
      const plain = stripAnsi(message).trim();
      const local = /Local:\s*(https?:\/\/\S+)/.exec(plain);
      if (local) {
        process.stdout.write(`Shell: ${local[1] ?? plain}\n`);
        return;
      }
      // The root dev watcher reports which Napplet artifact changed.
      if (plain === "napplet artifact changed, reloading shell") return;
      const update = /^(?:\(client\)\s*)?(page reload|hmr update)\s+(.+)$/.exec(plain);
      if (update) {
        const kind = update[1];
        const target = update[2] ?? "";
        if (kind === "page reload" && /(?:^|[/\\])napplets[/\\][^/\\]+[/\\]dist[/\\]/.test(target)) return;
        process.stdout.write(`Updated shell (${kind}: ${target})\n`);
        return;
      }
      if (/server restarted|optimized dependencies changed/i.test(plain)) {
        process.stdout.write(`Updated shell (${plain})\n`);
      }
    },
    warn() {},
    warnOnce() {},
    error(message, options) {
      errorLogger.error(quiet ? `[shell] ${message}` : message, options);
    },
    clearScreen(type) {
      if (!quiet) infoLogger.clearScreen(type);
    },
    hasErrorLogged(error) {
      return errorLogger.hasErrorLogged(error);
    },
    get hasWarned() {
      return quiet ? errorLogger.hasWarned : infoLogger.hasWarned;
    }
  };
  return { logger, setQuiet: (value: boolean) => { quiet = value; } };
};

export default defineConfig(({ mode }) => {
  const repositoryRoot = resolve(__dirname, "../..");
  // Built-in Napplet bytes define cache identity. Rebuilding any artifact therefore
  // produces a new worker and retires every cache that could contain old pixels.
  const currentBuildId = (): string => currentDevBuildId(repositoryRoot);
  const buildId = currentBuildId();
  const quietLogger = quietDevLogger();
  const quietLogLevel: Plugin = {
    name: "platform-quiet-dev-logger",
    configResolved(config) {
      quietLogger.setQuiet(config.logLevel === "error");
    }
  };
  return {
    customLogger: quietLogger.logger,
    define: {
      __SHELL_BUILD_ID__: JSON.stringify(buildId),
      __GIT_COMMIT__: JSON.stringify(currentGitCommit(repositoryRoot))
    },
    base: mode === "pages" ? "/" : mode === "github" ? "/rocketshell/" : process.env.PLATFORM_BASE ?? "/",
    plugins: [quietLogLevel, devServiceWorker(currentBuildId), testBlossomServer(), testResourceServer(), testLegacyServiceWorker(), builtInNapplets(repositoryRoot)],
    build: {
      sourcemap: true,
      rollupOptions: {
        input: { shell: resolve(__dirname, "index.html"), "service-worker": resolve(__dirname, "src/service-worker.ts") },
        output: {
          entryFileNames: (chunk) => chunk.name === "service-worker" ? "service-worker.js" : "assets/[name]-[hash].js",
          chunkFileNames: "assets/[name]-[hash].js",
          assetFileNames: "assets/[name]-[hash][extname]"
        }
      }
    }
  };
});
