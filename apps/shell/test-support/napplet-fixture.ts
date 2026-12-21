import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { utimesSync } from "node:fs";

export interface FixtureArchetype {
  readonly slug: string;
  readonly convention: string;
  readonly params?: readonly string[];
}

export interface BuiltInNappletFixtureOptions {
  readonly body?: string;
  readonly title?: string;
  readonly description?: string;
  readonly requires?: readonly string[];
  readonly optional?: readonly string[];
  readonly archetypes?: readonly FixtureArchetype[];
  readonly sourceMtime?: number;
  readonly artifactMtime?: number;
}

const sha256 = (bytes: string | Buffer): string => createHash("sha256").update(bytes).digest("hex");

export function writeBuiltInNapplet(root: string, dTag: string, options: BuiltInNappletFixtureOptions = {}) {
  const app = join(root, "napplets", dTag);
  mkdirSync(join(app, "src"), { recursive: true });
  mkdirSync(join(app, "dist"), { recursive: true });
  const body = options.body ?? `<html>${dTag}</html>`;
  const description = options.description ?? `${dTag} built-in napplet`;
  const requires = [...(options.requires ?? [])];
  const optional = [...(options.optional ?? [])];
  const archetypes = (options.archetypes ?? []).map((item) => ({ ...item, params: [...(item.params ?? [])] }));
  const artifactHash = sha256(body);
  const tags: string[][] = [
    ["d", dTag],
    ...(options.title !== undefined ? [["title", options.title]] : []),
    ["x", artifactHash],
    ...requires.map((domain) => ["R", domain]),
    ...optional.map((domain) => ["O", domain]),
    ...archetypes.flatMap((item) => [["z", item.slug], ["i", item.convention, ...item.params]])
  ];
  const metadata = {
    dTag,
    ...(options.title !== undefined ? { title: options.title } : {}),
    description,
    requires,
    ...(optional.length > 0 ? { optional } : {}),
    ...(archetypes.length > 0 ? { archetypes } : {})
  };
  const packagePath = join(app, "package.json");
  const sourcePath = join(app, "src", "main.ts");
  const artifactPath = join(app, "dist", "index.html");
  const sidecarPath = join(app, "dist", ".nip5a-manifest.json");
  writeFileSync(packagePath, JSON.stringify({ name: dTag, napplet: metadata }));
  writeFileSync(sourcePath, "export {};");
  writeFileSync(artifactPath, body);
  writeFileSync(sidecarPath, JSON.stringify({
    kind: 35129,
    created_at: 1,
    tags,
    content: description,
    artifactHash
  }, null, 2));
  if (options.sourceMtime !== undefined) utimesSync(sourcePath, options.sourceMtime, options.sourceMtime);
  if (options.artifactMtime !== undefined) {
    utimesSync(artifactPath, options.artifactMtime, options.artifactMtime);
    utimesSync(sidecarPath, options.artifactMtime, options.artifactMtime);
    utimesSync(packagePath, options.artifactMtime, options.artifactMtime);
  }
  return { app, sourcePath, artifactPath, sidecarPath, packagePath, artifactHash, body };
}
