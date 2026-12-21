#!/usr/bin/env node
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, watch } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const nappletsRoot = join(repositoryRoot, "napplets");

const discoverNapplets = () => readdirSync(nappletsRoot, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .flatMap((entry) => {
    const dir = join(nappletsRoot, entry.name);
    const packagePath = join(dir, "package.json");
    if (!existsSync(packagePath)) return [];
    const packageJson = JSON.parse(readFileSync(packagePath, "utf8"));
    const name = packageJson.name;
    const dTag = packageJson.napplet?.dTag;
    if (typeof name !== "string" || !name.startsWith("@platform/") || !name.endsWith("-napplet")) return [];
    if (typeof dTag !== "string" || dTag.length === 0) return [];
    return [{ name, dTag, dir }];
  })
  .sort((left, right) => left.dTag.localeCompare(right.dTag));

const viteBinary = (cwd) => {
  const binary = join(cwd, "node_modules", ".bin", process.platform === "win32" ? "vite.cmd" : "vite");
  if (!existsSync(binary)) throw new Error(`Vite is not installed in ${cwd}. Run pnpm install first.`);
  return binary;
};

const walkFiles = (directory) => {
  if (!existsSync(directory)) return [];
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    return entry.isDirectory() ? walkFiles(path) : [path];
  });
};

const artifactDigest = (nappletDir) => {
  const dist = join(nappletDir, "dist");
  const files = walkFiles(dist)
    .map((path) => relative(dist, path).split(sep).join("/"))
    .filter((path) => path !== ".nip5a-manifest.json")
    .sort();
  const hash = createHash("sha256");
  for (const file of files) {
    hash.update(file).update("\0").update(readFileSync(join(dist, file)));
  }
  return hash.digest("hex");
};

const prefixOutput = (label, output, target) => {
  for (const line of output.split(/\r?\n/)) {
    if (line.trim().length > 0) target.write(`[${label}] ${line}\n`);
  }
};

const buildNapplet = (napplet) => new Promise((resolveBuild) => {
  const child = spawn(viteBinary(napplet.dir), ["build", "--logLevel", "error"], {
    cwd: napplet.dir,
    stdio: ["ignore", "pipe", "pipe"]
  });
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { output += chunk; });
  child.on("error", (error) => resolveBuild({ napplet, code: 1, output: `${output}${error.message}\n` }));
  child.on("close", (code) => resolveBuild({ napplet, code: code ?? 1, output }));
});

const napplets = discoverNapplets();
if (napplets.length === 0) {
  process.stderr.write("No @platform/*-napplet packages found under napplets/.\n");
  process.exit(1);
}

let binaries;
try {
  binaries = new Map(napplets.map((napplet) => [napplet.dTag, viteBinary(napplet.dir)]));
} catch (error) {
  process.stderr.write(`${error.message}\n`);
  process.exit(1);
}

const initialBuilds = await Promise.all(napplets.map(buildNapplet));

const failedBuilds = initialBuilds.filter(({ code }) => code !== 0);
if (failedBuilds.length > 0) {
  for (const { napplet, output } of failedBuilds) {
    if (output.length > 0) prefixOutput(napplet.dTag, output, process.stderr);
  }
  process.stderr.write(`Build failed for: ${failedBuilds.map(({ napplet }) => napplet.dTag).join(", ")}\n`);
  process.exit(1);
}

const children = [];
const artifactWatchers = [];
let stopping = false;

const stop = (code) => {
  if (stopping) return;
  stopping = true;
  for (const watcher of artifactWatchers) watcher.close();
  for (const child of children) {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
  }
  process.exitCode = code;
  const forceExit = setTimeout(() => process.exit(code), 2000);
  forceExit.unref();
};

process.on("SIGINT", () => stop(130));
process.on("SIGTERM", () => stop(143));

const forwardStream = (stream, label) => {
  let remainder = "";
  stream.setEncoding("utf8");
  stream.on("data", (chunk) => {
    remainder += chunk;
    let newline = remainder.indexOf("\n");
    while (newline !== -1) {
      const line = remainder.slice(0, newline).replace(/\r$/, "");
      remainder = remainder.slice(newline + 1);
      if (line.trim().length > 0) process.stderr.write(`[${label}] ${line}\n`);
      newline = remainder.indexOf("\n");
    }
  });
  stream.on("end", () => {
    if (remainder.trim().length > 0) process.stderr.write(`[${label}] ${remainder}\n`);
  });
};

const startNappletWatcher = (napplet) => {
  const child = spawn(binaries.get(napplet.dTag), ["build", "--watch", "--logLevel", "error"], {
    cwd: napplet.dir,
    stdio: ["ignore", "pipe", "pipe"]
  });
  children.push(child);
  forwardStream(child.stdout, napplet.dTag);
  forwardStream(child.stderr, napplet.dTag);
  child.on("error", (error) => {
    if (!stopping) process.stderr.write(`[${napplet.dTag}] ${error.message}\n`);
  });
  child.on("close", (code, signal) => {
    if (stopping) return;
    process.stderr.write(`[${napplet.dTag}] watcher exited (${signal ?? code})\n`);
    stop(code === 0 ? 1 : code ?? 1);
  });
};

const startArtifactWatcher = (napplet) => {
  const dist = join(napplet.dir, "dist");
  let digest = artifactDigest(napplet.dir);
  let timer;

  const watcher = watch(dist, { recursive: true }, () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (stopping || !existsSync(join(dist, "index.html"))) return;
      let nextDigest;
      try {
        nextDigest = artifactDigest(napplet.dir);
      } catch {
        return;
      }
      if (nextDigest === digest) return;
      digest = nextDigest;
      process.stdout.write(`Updated ${napplet.dTag}\n`);
    }, 180);
  });
  watcher.on("error", (error) => {
    if (!stopping) process.stderr.write(`[${napplet.dTag}] artifact watch failed: ${error.message}\n`);
  });
  artifactWatchers.push(watcher);
};

for (const napplet of napplets) {
  startArtifactWatcher(napplet);
  startNappletWatcher(napplet);
}

const shellDir = join(repositoryRoot, "apps", "shell");
const shell = spawn(viteBinary(shellDir), ["--logLevel", "error"], {
  cwd: shellDir,
  stdio: "inherit"
});
children.push(shell);
shell.on("error", (error) => {
  if (!stopping) process.stderr.write(`[shell] ${error.message}\n`);
  stop(1);
});
shell.on("close", (code, signal) => {
  if (stopping) return;
  if (signal) process.stderr.write(`[shell] exited (${signal})\n`);
  stop(code ?? 1);
});
