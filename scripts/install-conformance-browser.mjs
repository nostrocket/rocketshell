#!/usr/bin/env node
/*
  Install the Chromium build required by @napplet/conformance-cli's own
  Playwright dependency. The browser test suite uses a separately pinned
  @playwright/test version, so both installations are required.
*/
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const requireFromRepo = createRequire(path.join(repoRoot, "package.json"));
const conformanceCliPackage = requireFromRepo.resolve("@napplet/conformance-cli/package.json");
const requireFromCli = createRequire(conformanceCliPackage);
const playwrightPackage = requireFromCli.resolve("playwright/package.json");
const playwrightCli = path.join(path.dirname(playwrightPackage), "cli.js");

if (!existsSync(playwrightCli)) {
  console.error(`Missing conformance Playwright CLI: ${playwrightCli}`);
  process.exit(1);
}

const args = [playwrightCli, "install"];
if (process.platform === "linux") args.push("--with-deps");
args.push("chromium");
execFileSync(process.execPath, args, { stdio: "inherit" });
