import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { currentDevBuildId, devServiceWorker } from "../vite.config.js";
import { writeBuiltInNapplet } from "../test-support/napplet-fixture.js";

const makeRepository = () => {
  const root = mkdtempSync(join(tmpdir(), "worker-build-id-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  for (const directory of ["apps/shell/src", "packages/napplet-gateway/src"]) mkdirSync(join(root, directory), { recursive: true });
  writeFileSync(join(root, "apps/shell/src/main.ts"), "export {};");
  writeFileSync(join(root, "packages/napplet-gateway/src/index.ts"), "export {};");
  writeFileSync(join(root, "pnpm-lock.yaml"), "lockfileVersion: 6");
  writeBuiltInNapplet(root, "alpha", { body: "<main>build A</main>", sourceMtime: 1_000, artifactMtime: 2_000 });
  return root;
};

const configureWorkerMiddleware = (currentBuildId: () => string, retryWindowMs?: number) => {
  let middleware: ((request: any, response: any, next: (error?: Error) => void) => Promise<void>) | undefined;
  const plugin = retryWindowMs === undefined
    ? devServiceWorker(currentBuildId)
    : devServiceWorker(currentBuildId, retryWindowMs);
  const server = {
    config: { base: "/" },
    middlewares: { use: vi.fn((handler) => { middleware = handler; }) },
    transformRequest: vi.fn(async () => ({ code: "const id = __SHELL_BUILD_ID__;" }))
  };
  (plugin.configureServer as Function)(server);
  const request = async (url: string) => {
    let body = "";
    const headers: Record<string, string> = {};
    const response = {
      statusCode: 200,
      writableEnded: false,
      setHeader: vi.fn((name: string, value: string) => { headers[name.toLowerCase()] = value; }),
      end: (value: string) => { body += value; response.writableEnded = true; }
    };
    const next = vi.fn();
    await middleware!({ url }, response, next);
    return { status: response.statusCode, body, headers, next };
  };
  return { request };
};

describe("development service-worker identity", () => {
  it("reads current build identity for every request without restarting Vite", async () => {
    const root = makeRepository();
    const { request } = configureWorkerMiddleware(() => currentDevBuildId(root));

    const identityA = JSON.parse((await request("/shell-build-id.json")).body).buildId as string;
    expect((await request(`/service-worker.js?build=${identityA}`)).body).toContain(JSON.stringify(identityA));

    writeBuiltInNapplet(root, "alpha", { body: "<main>build B</main>", sourceMtime: 1_000, artifactMtime: 3_000 });
    const identityB = JSON.parse((await request("/shell-build-id.json")).body).buildId as string;
    expect(identityB).not.toBe(identityA);
    expect((await request(`/service-worker.js?build=${identityB}`)).body).toContain(JSON.stringify(identityB));
  });

  it("waits for artifact consistency while a Napplet rebuild finishes", async () => {
    const root = makeRepository();
    let attempts = 0;
    const { request } = configureWorkerMiddleware(() => {
      attempts += 1;
      if (attempts === 1) throw new Error("Built-in Napplet alpha generated x hash does not match dist/index.html; rebuild the Napplet");
      return currentDevBuildId(root);
    });

    const identity = await request("/shell-build-id.json");
    expect(identity.status).toBe(200);
    expect(JSON.parse(identity.body).buildId).toBe(currentDevBuildId(root));
    expect(attempts).toBe(2);
  });

  it("returns a retryable 503 instead of rejecting the development server", async () => {
    const { request } = configureWorkerMiddleware(() => {
      throw new Error("Built-in Napplet alpha generated x hash does not match dist/index.html; rebuild the Napplet");
    }, 0);

    const identity = await request("/shell-build-id.json");
    expect(identity.status).toBe(503);
    expect(identity.headers["retry-after"]).toBe("1");
    expect(JSON.parse(identity.body)).toMatchObject({ error: "napplet-artifacts-rebuilding" });
    expect(identity.next).not.toHaveBeenCalled();

    const worker = await request("/service-worker.js");
    expect(worker.status).toBe(503);
    expect(worker.headers["retry-after"]).toBe("1");
    expect(worker.headers["cache-control"]).toBe("no-store");
    expect(worker.next).not.toHaveBeenCalled();
  });
});
