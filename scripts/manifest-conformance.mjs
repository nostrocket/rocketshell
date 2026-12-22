#!/usr/bin/env node
/*
  Manifest-enabled NAP conformance gate.

  For every packaged napplet this verifies that:
  - package.json#napplet, generated sidecar tags, and the artifact x hash agree;
  - declared domains match domains actually imported/accessed in source;
  - a freshly signed kind-35129 manifest event verifies through the official
    conformance CLI with all manifest checks passing;
  - no check fails or skips except documented conformance-harness limitations.

  The signing key is ephemeral and never persisted or printed.
*/
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { finalizeEvent, generateSecretKey } from "nostr-tools";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const cliName = process.platform === "win32" ? "napplet-conformance.cmd" : "napplet-conformance";
const cliPath = path.join(repoRoot, "node_modules", ".bin", cliName);

const MANIFEST_CHECKS = [
  "manifest/event-kind",
  "manifest/index-html",
  "manifest/requires",
  "manifest/requires-known",
  "manifest/media-usable"
];
const ALLOWED_SKIPS = new Set(["lifecycle/clean-teardown"]);
const DOMAINS = [
  "identity",
  "outbox",
  "resource",
  "storage",
  "intent",
  "upload",
  "inc",
  "link",
  "config",
  "relay",
  "count",
  "lists",
  "common",
  "ble",
  "serial",
  "fs",
  "dm",
  "media",
  "notify",
  "keys",
  "webrtc",
  "cvm",
  "shell",
  "theme"
];
const DOMAIN_ALIASES = new Map([
  ["themeGet", "theme"],
  ["themeOnChanged", "theme"],
  ["ifc", "inc"]
]);
const DOMAINS_LONGEST_FIRST = [...DOMAINS].sort((left, right) => right.length - left.length);

function domainForSdkExport(name) {
  if (DOMAIN_ALIASES.has(name)) return DOMAIN_ALIASES.get(name);
  if (DOMAINS.includes(name)) return name;
  for (const domain of DOMAINS_LONGEST_FIRST) {
    if (name.startsWith(domain) && /^[A-Z]/.test(name.slice(domain.length))) return domain;
  }
  return undefined;
}

function isPackagedNapplet(dir) {
  const packagePath = path.join(dir, "package.json");
  if (!existsSync(packagePath)) return false;
  try {
    const pkg = JSON.parse(readFileSync(packagePath, "utf8"));
    return Boolean(pkg.napplet && typeof pkg.napplet.dTag === "string");
  } catch {
    return false;
  }
}

function discoverNapplets() {
  const nappletsDir = path.join(repoRoot, "napplets");
  return readdirSync(nappletsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => path.join(nappletsDir, entry.name))
    .filter(isPackagedNapplet)
    .sort();
}

function sourceFiles(dir) {
  if (!existsSync(dir)) return [];
  const files = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const entryPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...sourceFiles(entryPath));
    } else if (
      entry.isFile()
      && /\.(?:[cm]?ts|tsx)$/.test(entry.name)
      && !/\.(?:test|spec)\.(?:[cm]?ts|tsx)$/.test(entry.name)
      && !entry.name.endsWith(".d.ts")
    ) {
      files.push(entryPath);
    }
  }
  return files;
}

function collectUsedDomains(nappletRoot) {
  const used = new Set();
  for (const file of sourceFiles(path.join(nappletRoot, "src"))) {
    const text = readFileSync(file, "utf8");
    const kind = file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
    const sourceFile = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
    const namespaces = new Set();
    const visit = (node) => {
      if (
        ts.isImportDeclaration(node)
        && ts.isStringLiteral(node.moduleSpecifier)
        && node.moduleSpecifier.text === "@napplet/sdk"
      ) {
        const clause = node.importClause;
        if (clause && !clause.isTypeOnly && clause.namedBindings) {
          if (ts.isNamedImports(clause.namedBindings)) {
            for (const element of clause.namedBindings.elements) {
              if (element.isTypeOnly) continue;
              const exported = element.propertyName ? element.propertyName.text : element.name.text;
              const domain = domainForSdkExport(exported);
              if (domain) used.add(domain);
            }
          } else if (ts.isNamespaceImport(clause.namedBindings)) {
            namespaces.add(clause.namedBindings.name.text);
          }
        }
      }
      if (ts.isPropertyAccessExpression(node)) {
        const expressionText = node.expression.getText(sourceFile).replace(/\s+/g, "");
        const property = node.name.text;
        const isNappletGlobal = /(?:^|\.)napplet$/.test(expressionText);
        const isNamespace = namespaces.has(expressionText);
        if ((isNappletGlobal || isNamespace) && DOMAINS.includes(property)) used.add(property);
      }
      ts.forEachChild(node, visit);
    };
    visit(sourceFile);
  }
  return used;
}

function singleTag(tags, name) {
  return tags.filter((tag) => Array.isArray(tag) && tag[0] === name);
}

function sameStringSet(actual, expected) {
  const left = [...new Set(actual)].sort();
  const right = [...new Set(expected)].sort();
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function validateSidecar(nappletRoot, packageJson, sidecar) {
  const errors = [];
  const meta = packageJson.napplet;
  const distDir = path.join(nappletRoot, "dist");
  const artifactPath = path.join(distDir, "index.html");
  const sidecarPath = path.join(distDir, ".nip5a-manifest.json");

  if (!existsSync(artifactPath)) {
    errors.push("missing built artifact dist/index.html (run pnpm build first)");
    return errors;
  }
  if (!existsSync(sidecarPath)) {
    errors.push("missing generated sidecar dist/.nip5a-manifest.json");
    return errors;
  }
  if (sidecar.kind !== 35129) errors.push(`sidecar kind must be 35129, found ${String(sidecar.kind)}`);

  const tags = Array.isArray(sidecar.tags) ? sidecar.tags : [];
  const dTags = singleTag(tags, "d");
  if (dTags.length !== 1 || dTags[0][1] !== meta.dTag) {
    errors.push(`d tag must be exactly one "${meta.dTag}", found ${JSON.stringify(dTags)}`);
  }

  const artifactHash = createHash("sha256").update(readFileSync(artifactPath)).digest("hex");
  const xTags = singleTag(tags, "x");
  if (xTags.length !== 1 || !/^[0-9a-f]{64}$/.test(String(xTags[0][1]))) {
    errors.push(`x tag must be exactly one lowercase 64-hex digest, found ${JSON.stringify(xTags)}`);
  } else if (xTags[0][1] !== artifactHash) {
    errors.push(`x tag ${xTags[0][1]} does not match sha256(dist/index.html) ${artifactHash}`);
  }

  if (typeof sidecar.content !== "string" || sidecar.content.trim() === "") {
    errors.push("manifest content must be non-empty plain text");
  } else if (typeof meta.description === "string" && sidecar.content !== meta.description) {
    errors.push("manifest content does not match package.json#napplet.description");
  }

  if (typeof meta.title === "string") {
    const titleTags = singleTag(tags, "title");
    if (titleTags.length !== 1 || titleTags[0][1] !== meta.title) {
      errors.push(`title tag must be "${meta.title}", found ${JSON.stringify(titleTags)}`);
    }
  }

  const required = Array.isArray(meta.requires) ? meta.requires : [];
  const optional = Array.isArray(meta.optional) ? meta.optional : [];
  const overlap = required.filter((domain) => optional.includes(domain));
  if (overlap.length) errors.push(`domains declared both required and optional: ${overlap.join(", ")}`);

  for (const tagName of ["R", "O"]) {
    const domainTags = singleTag(tags, tagName);
    if (domainTags.some((tag) => tag.length !== 2 || typeof tag[1] !== "string" || tag[1] === "")) {
      errors.push(`${tagName} tags must be [\"${tagName}\", \"<domain>\"] pairs`);
    }
    if (new Set(domainTags.map((tag) => tag[1])).size !== domainTags.length) {
      errors.push(`duplicate ${tagName} domain tags`);
    }
  }
  const requiredTags = singleTag(tags, "R").map((tag) => tag[1]);
  const optionalTags = singleTag(tags, "O").map((tag) => tag[1]);
  if (!sameStringSet(requiredTags, required)) {
    errors.push(`R tags ${JSON.stringify(requiredTags)} do not match package requires ${JSON.stringify(required)}`);
  }
  if (!sameStringSet(optionalTags, optional)) {
    errors.push(`O tags ${JSON.stringify(optionalTags)} do not match package optional ${JSON.stringify(optional)}`);
  }

  const archetypes = Array.isArray(meta.archetypes) ? meta.archetypes : [];
  const expectedZ = [...new Set(archetypes.map((item) => item.slug))];
  const actualZ = singleTag(tags, "z").map((tag) => tag[1]);
  if (!sameStringSet(actualZ, expectedZ)) {
    errors.push(`z tags ${JSON.stringify(actualZ)} do not match package archetypes ${JSON.stringify(expectedZ)}`);
  }
  const expectedI = [...new Set(archetypes.map((item) =>
    JSON.stringify(["i", item.convention, ...(Array.isArray(item.params) ? item.params : [])])
  ))].sort();
  const actualI = [...new Set(singleTag(tags, "i").map((tag) => JSON.stringify(tag)))].sort();
  if (expectedI.length !== actualI.length || expectedI.some((value, index) => value !== actualI[index])) {
    errors.push(`i tags ${actualI.join(", ")} do not match package archetypes`);
  }

  const used = collectUsedDomains(nappletRoot);
  const declared = new Set([...required, ...optional]);
  const undeclared = [...used].filter((domain) => !declared.has(domain)).sort();
  const unused = [...declared].filter((domain) => !used.has(domain)).sort();
  if (undeclared.length) {
    errors.push(`source uses undeclared domains: ${undeclared.join(", ")}`);
  }
  if (unused.length) {
    errors.push(`manifest declares unused domains: ${unused.join(", ")}`);
  }

  return errors;
}

function runConformance(nappletRoot, secretKey, tempRoot) {
  const distDir = path.join(nappletRoot, "dist");
  const packageJson = JSON.parse(readFileSync(path.join(nappletRoot, "package.json"), "utf8"));
  const dTag = packageJson.napplet.dTag;
  const sidecarPath = path.join(distDir, ".nip5a-manifest.json");
  const errors = [];

  if (!existsSync(sidecarPath)) {
    return { dTag, passed: false, errors: ["missing generated sidecar dist/.nip5a-manifest.json"] };
  }
  const sidecar = JSON.parse(readFileSync(sidecarPath, "utf8"));
  errors.push(...validateSidecar(nappletRoot, packageJson, sidecar));
  if (errors.length) return { dTag, passed: false, errors };

  const signed = finalizeEvent({
    kind: sidecar.kind,
    created_at: sidecar.created_at ?? Math.floor(Date.now() / 1000),
    tags: sidecar.tags,
    content: sidecar.content
  }, secretKey);

  const manifestPath = path.join(tempRoot, `${dTag}.manifest.json`);
  const reportPath = path.join(tempRoot, `${dTag}.report.json`);
  writeFileSync(manifestPath, JSON.stringify(signed));

  const run = spawnSync(cliPath, [
    distDir,
    "--manifest", manifestPath,
    "--reporter", "json",
    "--out", reportPath
  ], { cwd: repoRoot, encoding: "utf8" });

  if (run.error) errors.push(`conformance CLI failed to start: ${run.error.message}`);
  if (run.status !== 0) {
    errors.push(`conformance CLI exited ${run.status}`);
    if (run.stdout) errors.push(run.stdout.trim());
    if (run.stderr) errors.push(run.stderr.trim());
  }

  let report;
  try {
    report = JSON.parse(readFileSync(reportPath, "utf8"));
  } catch (error) {
    errors.push(`conformance report could not be read: ${error instanceof Error ? error.message : String(error)}`);
    return { dTag, passed: false, errors };
  }

  if (report.ok !== true) errors.push("conformance report is not ok");
  if (report.summary?.failed !== 0) errors.push(`conformance reported ${String(report.summary?.failed)} failed checks`);
  if (report.summary?.errors !== 0) errors.push(`conformance reported ${String(report.summary?.errors)} errors`);

  const checks = Array.isArray(report.checks) ? report.checks : [];
  if (checks.length === 0) errors.push("conformance report contains no checks");
  for (const check of checks) {
    if (check.status === "fail") {
      errors.push(`${check.id}: ${check.detail ?? check.title ?? "failed"}`);
    } else if (check.status === "skip" && !ALLOWED_SKIPS.has(check.id)) {
      errors.push(`unexpected skip ${check.id}: ${check.detail ?? check.title ?? "skipped"}`);
    }
  }
  for (const id of MANIFEST_CHECKS) {
    const check = checks.find((item) => item.id === id);
    if (!check) errors.push(`missing manifest check ${id}`);
    else if (check.status !== "pass") errors.push(`manifest check ${id} was ${check.status}: ${check.detail ?? ""}`.trim());
  }

  return {
    dTag,
    passed: errors.length === 0,
    errors,
    summary: report.summary
  };
}

function main() {
  const targetArgument = process.argv[2];
  let napplets;
  if (targetArgument) {
    const target = path.resolve(process.cwd(), targetArgument);
    if (!isPackagedNapplet(target)) {
      console.error(`Not a packaged napplet directory: ${target}`);
      process.exitCode = 1;
      return;
    }
    napplets = [target];
  } else {
    napplets = discoverNapplets();
  }
  if (napplets.length === 0) {
    console.error("No packaged napplets found");
    process.exitCode = 1;
    return;
  }
  if (!existsSync(cliPath)) {
    console.error(`Missing conformance CLI: ${cliPath}`);
    process.exitCode = 1;
    return;
  }

  const secretKey = generateSecretKey();
  const tempRoot = mkdtempSync(path.join(tmpdir(), "napplet-manifest-conformance-"));
  let failed = 0;
  try {
    for (const nappletRoot of napplets) {
      const result = runConformance(nappletRoot, secretKey, tempRoot);
      if (result.passed) {
        const summary = result.summary;
        console.log(`${result.dTag}: CONFORMANT (${summary?.passed ?? 0} passed, ${summary?.failed ?? 0} failed, ${summary?.skipped ?? 0} skipped)`);
      } else {
        failed += 1;
        console.error(`${result.dTag}: NON-CONFORMANT`);
        for (const error of result.errors) console.error(`  - ${error}`);
      }
    }
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
  if (failed > 0) process.exitCode = 1;
}

main();
