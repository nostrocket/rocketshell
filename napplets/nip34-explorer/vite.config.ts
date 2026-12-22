import { nip5aManifest } from "@napplet/vite-plugin";
import { defineConfig } from "vitest/config";

const description = "Browse NIP-34 git repositories, refs, issues, patches, and pull requests.";

export default defineConfig({
  base: "./",
  plugins: [nip5aManifest({
    nappletType: "nip34-explorer",
    title: "NIP-34 Explorer",
    description,
    requires: ["outbox"],
    optional: ["identity", "storage", "resource", "theme", "link", "config", "intent"],
    archetypes: [{ slug: "repo", convention: "napplet:repo/open", params: ["naddr"] }],
    artifactMode: "single-file"
  })],
  build: { modulePreload: false },
  test: { environment: "node" }
});
