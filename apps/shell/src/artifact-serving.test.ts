import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { createServer as createHttpServer, type Server } from "node:http";
import { createServer, type ViteDevServer } from "vite";
import { builtInNapplets } from "../vite.napplets.js";
import { writeBuiltInNapplet } from "../test-support/napplet-fixture.js";

let server: ViteDevServer | undefined;
let http: Server | undefined;
afterEach(async () => {
  await new Promise<void>((done) => http ? http.close(() => done()) : done());
  await server?.close();
  server = undefined;
  http = undefined;
});

const start = async (root: string, options?: Parameters<typeof builtInNapplets>[1]) => {
  mkdirSync(join(root, "app"), { recursive: true });
  writeFileSync(join(root, "app", "index.html"), "<html></html>");
  server = await createServer({
    configFile: false,
    root: join(root, "app"),
    logLevel: "silent",
    server: { middlewareMode: true },
    plugins: [builtInNapplets(root, options)]
  });
  const instance = server;
  http = createHttpServer(instance.middlewares);
  await new Promise<void>((listening) => http!.listen(0, "127.0.0.1", listening));
  const address = http.address();
  if (!address || typeof address === "string") throw new Error("test server did not bind a port");
  return { instance, origin: `http://127.0.0.1:${address.port}` };
};

const get = async (origin: string, path: string) => {
  const response = await fetch(`${origin}${path}`);
  return { status: response.status, body: await response.text(), header: (name: string) => response.headers.get(name) };
};

it("serves the bytes currently on disk, never a cached copy", async () => {
  const root = mkdtempSync(join(tmpdir(), "artifact-serving-"));
  writeBuiltInNapplet(root, "alpha", { body: "<html>first</html>" });
  const { origin } = await start(root);

  const first = await get(origin, "/napplets.dev/alpha/index.html");
  expect(first.body).toBe("<html>first</html>");
  expect(first.header("cache-control")).toBe("no-store");

  writeBuiltInNapplet(root, "alpha", { body: "<html>second</html>" });
  const second = await get(origin, "/napplets.dev/alpha/index.html");
  expect(second.body).toBe("<html>second</html>");
});

it("waits through a Napplet rebuild instead of failing registry or artifact requests", async () => {
  const root = mkdtempSync(join(tmpdir(), "artifact-serving-"));
  const fixture = writeBuiltInNapplet(root, "alpha", { body: "<html>first</html>", sourceMtime: 1_000, artifactMtime: 2_000 });
  const { origin } = await start(root);
  writeFileSync(fixture.artifactPath, "<html>partial</html>");
  const repair = setTimeout(() => {
    writeBuiltInNapplet(root, "alpha", { body: "<html>rebuilt</html>", sourceMtime: 1_000, artifactMtime: 3_000 });
  }, 40);
  try {
    const registry = await get(origin, "/napplets.dev.json");
    expect(registry.status).toBe(200);
    expect(JSON.parse(registry.body).napplets[0].dTag).toBe("alpha");
    const artifact = await get(origin, "/napplets.dev/alpha/index.html");
    expect(artifact.status).toBe(200);
    expect(artifact.body).toBe("<html>rebuilt</html>");
  } finally {
    clearTimeout(repair);
  }
});

it("returns a retryable 503 while Napplet artifacts are inconsistent", async () => {
  const root = mkdtempSync(join(tmpdir(), "artifact-serving-"));
  const fixture = writeBuiltInNapplet(root, "alpha", { body: "<html>first</html>", sourceMtime: 1_000, artifactMtime: 2_000 });
  const { origin } = await start(root, { retryWindowMs: 0 });
  writeFileSync(fixture.artifactPath, "<html>partial</html>");

  const registry = await get(origin, "/napplets.dev.json");
  expect(registry.status).toBe(503);
  expect(registry.header("retry-after")).toBe("1");
  expect(JSON.parse(registry.body)).toMatchObject({ error: "napplet-artifacts-rebuilding" });
  const artifact = await get(origin, "/napplets.dev/alpha/index.html");
  expect(artifact.status).toBe(503);
  expect(artifact.body).not.toContain("<html>partial</html>");

  writeBuiltInNapplet(root, "alpha", { body: "<html>repaired</html>", sourceMtime: 1_000, artifactMtime: 3_000 });
  const recovered = await get(origin, "/napplets.dev/alpha/index.html");
  expect(recovered.status).toBe(200);
  expect(recovered.body).toBe("<html>repaired</html>");
});

it("republishes the single artifact hash whenever the artifact changes", async () => {
  const root = mkdtempSync(join(tmpdir(), "artifact-serving-"));
  writeBuiltInNapplet(root, "alpha", { body: "<html>first</html>" });
  const { origin } = await start(root);

  const before = await get(origin, "/napplets.dev.json");
  expect(before.header("cache-control")).toBe("no-store");
  writeBuiltInNapplet(root, "alpha", { body: "<html>second</html>" });
  const after = await get(origin, "/napplets.dev.json");

  const hash = (payload: string) => JSON.parse(payload).napplets[0].artifactHash as string;
  expect(hash(after.body)).not.toBe(hash(before.body));
  expect(JSON.parse(after.body)).toMatchObject({ version: 2 });
  expect(JSON.parse(after.body).napplets[0]).not.toHaveProperty("files");
});

it("rejects legacy sidecar and non-index runtime routes", async () => {
  const root = mkdtempSync(join(tmpdir(), "artifact-serving-"));
  writeBuiltInNapplet(root, "alpha", { body: "<html>single</html>" });
  const { origin } = await start(root);

  expect((await get(origin, "/napplets.dev/alpha/.nip5a-manifest.json")).status).toBe(404);
  expect((await get(origin, "/napplets.dev/alpha/fixture.js")).status).toBe(404);
  expect((await get(origin, "/napplets.dev/alpha/index.html")).status).toBe(200);
});

it("refuses stale registry and artifact bytes until the napplet rebuilds", async () => {
  const root = mkdtempSync(join(tmpdir(), "artifact-serving-"));
  const fixture = writeBuiltInNapplet(root, "alpha", { body: "<html>first</html>", sourceMtime: 1_000, artifactMtime: 2_000 });
  const { origin } = await start(root);

  const fresh = await get(origin, "/napplets.dev.json");
  expect(fresh.header("x-napplet-stale")).toBe("none");

  utimesSync(fixture.sourcePath, 4_000, 4_000);
  utimesSync(fixture.artifactPath, 1_000, 1_000);
  utimesSync(fixture.sidecarPath, 1_000, 1_000);
  const stale = await get(origin, "/napplets.dev.json");
  expect(stale.status).toBe(503);
  expect(stale.header("x-napplet-stale")).toBe("alpha");
  expect(stale.body).toContain("stale-napplet-artifacts");

  const blockedArtifact = await get(origin, "/napplets.dev/alpha/index.html");
  expect(blockedArtifact.status).toBe(503);
  expect(blockedArtifact.body).not.toContain("<html>first</html>");

  writeBuiltInNapplet(root, "alpha", { body: "<html>rebuilt</html>", sourceMtime: 4_000, artifactMtime: 5_000 });

  const recoveredRegistry = await get(origin, "/napplets.dev.json");
  expect(recoveredRegistry.status).toBe(200);
  expect(recoveredRegistry.header("x-napplet-stale")).toBe("none");
  const recoveredArtifact = await get(origin, "/napplets.dev/alpha/index.html");
  expect(recoveredArtifact.status).toBe(200);
  expect(recoveredArtifact.body).toBe("<html>rebuilt</html>");
});

it("watches every napplet dist directory", async () => {
  const root = mkdtempSync(join(tmpdir(), "artifact-serving-"));
  writeBuiltInNapplet(root, "alpha", { body: "<html>first</html>" });
  writeBuiltInNapplet(root, "beta", { body: "<html>first</html>" });
  const { instance } = await start(root);
  // Chokidar scans added directories asynchronously, so poll until it reports them.
  // Keys are real paths, so compare by suffix: macOS resolves the temp root through a symlink.
  for (const dTag of ["alpha", "beta"]) {
    await expect.poll(
      () => Object.keys(instance.watcher.getWatched()).some((path) => path.endsWith(join("napplets", dTag, "dist"))),
      { timeout: 5_000 }
    ).toBe(true);
  }
});

it("tells the browser to reload when a napplet artifact changes", async () => {
  const root = mkdtempSync(join(tmpdir(), "artifact-serving-"));
  const fixture = writeBuiltInNapplet(root, "alpha", { body: "<html>first</html>" });
  const { instance } = await start(root);
  await new Promise((settle) => setTimeout(settle, 500));
  const reloads: unknown[] = [];
  instance.hot.send = ((payload: unknown) => { reloads.push(payload); }) as typeof instance.hot.send;

  // Driven through the watcher's own event channel: this asserts the plugin's reaction,
  // not the host filesystem's event latency, which is unreliable under parallel test load.
  instance.watcher.emit("all", "change", fixture.artifactPath);
  await expect.poll(() => reloads.filter((payload) => (payload as { type?: string }).type === "full-reload").length, { timeout: 5_000 }).toBe(1);
});

it("ignores changes outside napplet dist directories", async () => {
  const root = mkdtempSync(join(tmpdir(), "artifact-serving-"));
  writeBuiltInNapplet(root, "alpha", { body: "<html>first</html>" });
  const { instance } = await start(root);
  // The fixture is written moments before the watcher starts, so let any event for it settle
  // before measuring: this test is about what the plugin filters, not about startup noise.
  await new Promise((settle) => setTimeout(settle, 500));
  const reloads: unknown[] = [];
  instance.hot.send = ((payload: unknown) => { reloads.push(payload); }) as typeof instance.hot.send;

  // Vite reloads for its own root HTML, so only a napplet-internal non-dist path is asserted here.
  instance.watcher.emit("all", "change", join(root, "napplets", "alpha", "src", "main.ts"));
  await new Promise((settle) => setTimeout(settle, 400));
  expect(reloads.filter((payload) => (payload as { type?: string }).type === "full-reload")).toEqual([]);
});

it("coalesces a burst of rebuild events into a single reload", async () => {
  const root = mkdtempSync(join(tmpdir(), "artifact-serving-"));
  const fixture = writeBuiltInNapplet(root, "alpha", { body: "<html>first</html>" });
  const { instance } = await start(root);
  await new Promise((settle) => setTimeout(settle, 500));
  const reloads: unknown[] = [];
  instance.hot.send = ((payload: unknown) => { reloads.push(payload); }) as typeof instance.hot.send;

  for (let index = 0; index < 12; index += 1) instance.watcher.emit("all", "change", fixture.artifactPath);
  await expect.poll(() => reloads.length, { timeout: 5_000 }).toBe(1);
});
