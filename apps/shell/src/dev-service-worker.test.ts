import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { currentDevBuildId, devServiceWorker } from "../vite.config.js";
import { writeBuiltInNapplet } from "../test-support/napplet-fixture.js";

describe("development service-worker identity", () => {
  it("reads current build identity for every request without restarting Vite", async () => {
    const root = mkdtempSync(join(tmpdir(), "worker-build-id-"));
    onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    for (const directory of ["apps/shell/src", "packages/napplet-gateway/src"]) mkdirSync(join(root, directory), { recursive: true });
    const { writeFileSync } = await import("node:fs");
    writeFileSync(join(root, "apps/shell/src/main.ts"), "export {};");
    writeFileSync(join(root, "packages/napplet-gateway/src/index.ts"), "export {};");
    writeFileSync(join(root, "pnpm-lock.yaml"), "lockfileVersion: 6");
    writeBuiltInNapplet(root, "alpha", { body: "<main>build A</main>", sourceMtime: 1_000, artifactMtime: 2_000 });
    let middleware: ((request: any, response: any, next: (error?: Error) => void) => Promise<void>) | undefined;
    const plugin = devServiceWorker(() => currentDevBuildId(root));
    const server = {
      config: { base: "/" },
      middlewares: { use: vi.fn((handler) => { middleware = handler; }) },
      transformRequest: vi.fn(async () => ({ code: "const id = __SHELL_BUILD_ID__;" }))
    };
    (plugin.configureServer as Function)(server);

    const request = async (url: string): Promise<string> => {
      let body = "";
      await middleware!({ url }, {
        set statusCode(_value: number) {},
        setHeader: vi.fn(),
        end: (value: string) => { body = value; }
      }, vi.fn());
      return body;
    };

    const identityA = JSON.parse(await request("/shell-build-id.json")).buildId as string;
    expect(await request(`/service-worker.js?build=${identityA}`)).toContain(JSON.stringify(identityA));

    writeBuiltInNapplet(root, "alpha", { body: "<main>build B</main>", sourceMtime: 1_000, artifactMtime: 3_000 });
    const identityB = JSON.parse(await request("/shell-build-id.json")).buildId as string;
    expect(identityB).not.toBe(identityA);
    expect(await request(`/service-worker.js?build=${identityB}`)).toContain(JSON.stringify(identityB));
  });
});
