import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { builtInNappletBuildId, builtInNapplets, discoverBuiltInNapplets, nappletRegistryJson, packagedRegistryDrift, staleNapplets } from "../vite.napplets.js";
import { isRetiredShellCache, shellCacheName } from "./service-worker-cache";
import { writeBuiltInNapplet } from "../test-support/napplet-fixture.js";

const repositoryRoot = resolve(__dirname, "../../..");
const shellDist = resolve(__dirname, "../dist");
const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

const napplet = (root: string, name: string, options: { source: number; artifact: number; body?: string }) =>
  writeBuiltInNapplet(root, name, {
    body: options.body ?? "<html></html>",
    sourceMtime: options.source,
    artifactMtime: options.artifact
  });

const workspace = () => mkdtempSync(join(tmpdir(), "artifact-staleness-"));

describe("source-newer-than-artifact detection", () => {
  it("names every napplet whose src outdates its dist, whatever the napplet is", () => {
    const root = workspace();
    napplet(root, "alpha", { source: 1_000, artifact: 2_000 });
    napplet(root, "beta", { source: 2_000, artifact: 1_000 });
    napplet(root, "gamma", { source: 5_000, artifact: 4_999 });
    expect(staleNapplets(root).sort()).toEqual(["beta", "gamma"]);
  });

  it("treats a rebuilt artifact as fresh again", () => {
    const root = workspace();
    const { artifactPath } = napplet(root, "alpha", { source: 2_000, artifact: 1_000 });
    expect(staleNapplets(root)).toEqual(["alpha"]);
    napplet(root, "alpha", { source: 2_000, artifact: 3_000 });
    expect(staleNapplets(root)).toEqual([]);
    expect(existsSync(artifactPath)).toBe(true);
  });
});

describe("packaged-snapshot drift detection", () => {
  // Packaging goes through the same emitter the shell build uses, so drift is the only variable.
  const packageInto = (root: string, outDir: string, base = "/") => {
    mkdirSync(outDir, { recursive: true });
    writeFileSync(join(outDir, "napplets.json"), nappletRegistryJson(discoverBuiltInNapplets(root), base, false));
  };

  it("passes when the snapshot describes the current artifacts", () => {
    const root = workspace();
    napplet(root, "alpha", { source: 1_000, artifact: 2_000 });
    const outDir = join(root, "out");
    packageInto(root, outDir);
    expect(packagedRegistryDrift(root, outDir, "/")).toBeUndefined();
  });

  it("detects a changed artifact behind an unchanged snapshot", () => {
    const root = workspace();
    napplet(root, "alpha", { source: 1_000, artifact: 2_000 });
    const outDir = join(root, "out");
    packageInto(root, outDir);
    napplet(root, "alpha", { body: "<html>rebuilt</html>", source: 1_000, artifact: 2_000 });
    expect(packagedRegistryDrift(root, outDir, "/")).toMatch(/different Napplet artifacts/);
  });

  it("detects a napplet added or removed after packaging", () => {
    const root = workspace();
    napplet(root, "alpha", { source: 1_000, artifact: 2_000 });
    const outDir = join(root, "out");
    packageInto(root, outDir);
    napplet(root, "beta", { source: 1_000, artifact: 2_000 });
    expect(packagedRegistryDrift(root, outDir, "/")).toMatch(/different Napplet artifacts/);
  });

  it("reports a missing snapshot rather than silently passing", () => {
    const root = workspace();
    napplet(root, "alpha", { source: 1_000, artifact: 2_000 });
    expect(packagedRegistryDrift(root, join(root, "never-built"), "/")).toMatch(/is missing/);
  });

  it("notices a base-path change, which would break every artifact URL", () => {
    const root = workspace();
    napplet(root, "alpha", { source: 1_000, artifact: 2_000 });
    const outDir = join(root, "out");
    packageInto(root, outDir, "/");
    expect(packagedRegistryDrift(root, outDir, "/rocketshell/")).toMatch(/different Napplet artifacts/);
  });
});

describe("preview refuses to serve a stale snapshot", () => {
  const configure = (root: string, outDir: string, base: string) => {
    const plugin = builtInNapplets(root) as unknown as {
      configResolved: (config: unknown) => void;
      configurePreviewServer: () => void;
    };
    plugin.configResolved({ base, root: dirname(outDir), build: { outDir } });
    return plugin;
  };

  it("throws when the packaged snapshot no longer matches the artifacts", () => {
    const root = workspace();
    napplet(root, "alpha", { source: 1_000, artifact: 2_000 });
    const outDir = join(root, "app", "dist");
    mkdirSync(outDir, { recursive: true });
    const plugin = configure(root, outDir, "/");
    expect(() => plugin.configurePreviewServer()).toThrow(/stale shell build/);
    writeFileSync(join(outDir, "napplets.json"), nappletRegistryJson(discoverBuiltInNapplets(root), "/", false));
    expect(() => plugin.configurePreviewServer()).not.toThrow();
    napplet(root, "alpha", { body: "<html>rebuilt</html>", source: 1_000, artifact: 2_000 });
    expect(() => plugin.configurePreviewServer()).toThrow(/stale shell build/);
  });
});

describe("service worker cache identity", () => {
  it("changes whenever built-in Napplet bytes change", () => {
    const root = workspace();
    napplet(root, "alpha", { source: 1_000, artifact: 2_000, body: "first" });
    const before = builtInNappletBuildId(root);
    napplet(root, "alpha", { source: 1_000, artifact: 2_000, body: "second" });
    expect(builtInNappletBuildId(root)).not.toBe(before);
  });

  it("is deterministic for identical built-in Napplet bytes", () => {
    const left = workspace();
    const right = workspace();
    napplet(left, "alpha", { source: 1_000, artifact: 2_000, body: "same" });
    napplet(right, "alpha", { source: 5_000, artifact: 6_000, body: "same" });
    expect(builtInNappletBuildId(left)).toBe(builtInNappletBuildId(right));
  });

  it("gives each build its own cache so a rebuild can never be served from an old one", () => {
    expect(shellCacheName("a1")).not.toBe(shellCacheName("b2"));
  });

  it("retires every cache that is not the current build", () => {
    const current = shellCacheName("current");
    expect(isRetiredShellCache(shellCacheName("previous"), current)).toBe(true);
    expect(isRetiredShellCache(current, current)).toBe(false);
    expect(isRetiredShellCache("unrelated-cache", current)).toBe(false);
  });
});

describe("this repository's packaged shell", () => {
  it.runIf(existsSync(join(shellDist, "napplets.json")))(
    "serves byte-identical single artifacts to every napplets/*/dist it packaged",
    () => {
      const snapshot = JSON.parse(readFileSync(join(shellDist, "napplets.json"), "utf8")) as {
        version: number;
        napplets: { dTag: string; artifactHash: string }[];
      };
      expect(snapshot.version).toBe(2);
      expect(snapshot.napplets.length).toBeGreaterThan(0);
      for (const item of snapshot.napplets) {
        const packaged = join(shellDist, "napplets", item.dTag, "index.html");
        const source = join(repositoryRoot, "napplets", item.dTag, "dist", "index.html");
        expect(sha256(readFileSync(packaged)), `${item.dTag} packaged index.html`).toBe(item.artifactHash);
        expect(sha256(readFileSync(source)), `${item.dTag} source index.html`).toBe(item.artifactHash);
        expect(existsSync(join(shellDist, "napplets", item.dTag, ".nip5a-manifest.json"))).toBe(false);
      }
    }
  );
});
