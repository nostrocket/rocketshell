import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { discoverBuiltInNapplets, isRuntimeArtifact, nappletRegistryJson } from "./vite.napplets.js";
import { writeBuiltInNapplet } from "./test-support/napplet-fixture.js";

describe("built-in Napplet artifacts", () => {
  it("allows only the single index artifact as runtime content", () => {
    expect(isRuntimeArtifact(".nip5a-manifest.json")).toBe(false);
    expect(isRuntimeArtifact("index.html")).toBe(true);
    expect(isRuntimeArtifact("assets/app.js")).toBe(false);
  });

  it("derives registry metadata from the generated sidecar validated against the artifact hash", () => {
    const root = mkdtempSync(join(tmpdir(), "vite-napplets-"));
    onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    const fixture = writeBuiltInNapplet(root, "alpha", {
      body: "<html>alpha</html>",
      title: "Alpha",
      description: "Alpha napplet",
      requires: ["identity"],
      optional: ["notify"],
      archetypes: [{ slug: "viewer", convention: "napplet:viewer/open", params: ["filters"] }]
    });
    const [napplet] = discoverBuiltInNapplets(root);
    expect(napplet).toMatchObject({
      name: "alpha",
      dTag: "alpha",
      title: "Alpha",
      description: "Alpha napplet",
      artifactHash: fixture.artifactHash,
      requires: ["identity"],
      optional: ["notify"],
      archetypes: [{ slug: "viewer", convention: "napplet:viewer/open", params: ["filters"] }]
    });
    expect(napplet?.template.tags).toContainEqual(["x", fixture.artifactHash]);
    const registry = JSON.parse(nappletRegistryJson(discoverBuiltInNapplets(root), "/shell/", false));
    expect(registry).toMatchObject({ version: 2 });
    expect(registry.napplets[0].url).toBe("/shell/napplets/alpha/index.html");
    expect(registry.napplets[0]).not.toHaveProperty("files");
  });

  it("rejects missing sidecars, hash drift, and extra dist files", () => {
    const root = mkdtempSync(join(tmpdir(), "vite-napplets-"));
    onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    const fixture = writeBuiltInNapplet(root, "alpha", { body: "<html>alpha</html>" });

    writeFileSync(fixture.sidecarPath, "{ invalid");
    expect(() => discoverBuiltInNapplets(root)).toThrow("unreadable generated");
    writeBuiltInNapplet(root, "alpha", { body: "<html>alpha</html>" });

    writeFileSync(fixture.artifactPath, "<html>tampered</html>");
    expect(() => discoverBuiltInNapplets(root)).toThrow("does not match dist/index.html");
    writeBuiltInNapplet(root, "alpha", { body: "<html>alpha</html>" });

    writeFileSync(join(fixture.app, "dist", "fixture.js"), "export {};");
    expect(() => discoverBuiltInNapplets(root)).toThrow("one self-contained index.html");
  });

  it("rejects package metadata that disagrees with the generated sidecar", () => {
    const root = mkdtempSync(join(tmpdir(), "vite-napplets-"));
    onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    const fixture = writeBuiltInNapplet(root, "alpha", { body: "<html>alpha</html>", requires: ["identity"] });
    const packageJson = JSON.parse(readFileSync(fixture.packagePath, "utf8"));
    packageJson.napplet.requires = ["outbox"];
    writeFileSync(fixture.packagePath, JSON.stringify(packageJson));
    expect(() => discoverBuiltInNapplets(root)).toThrow("requires does not match generated sidecar");
  });
});
