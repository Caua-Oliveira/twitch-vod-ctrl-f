/**
 * Cross-platform project validator:
 * - Validates manifest.json and package.json syntax and required MV3 fields.
 * - Verifies every referenced manifest asset exists on disk.
 * - Syntax-checks all .js and .mjs files using `node --check`.
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function readJson(relPath) {
  const fullPath = path.join(rootDir, relPath);
  const raw = fs.readFileSync(fullPath, "utf8");
  return JSON.parse(raw);
}

function assertFileExists(relPath) {
  const fullPath = path.join(rootDir, relPath);
  if (!fs.existsSync(fullPath)) {
    throw new Error(`Missing file referenced by manifest.json: ${relPath}`);
  }
}

function collectScriptFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "dist" || entry.name === "node_modules" || entry.name === ".git") {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectScriptFiles(full, out);
    } else if (entry.name.endsWith(".js") || entry.name.endsWith(".mjs")) {
      out.push(full);
    }
  }
  return out;
}

// 1. Validate package.json and manifest.json
const pkg = readJson("package.json");
const manifest = readJson("manifest.json");

if (manifest.manifest_version !== 3) {
  throw new Error(`Expected manifest_version 3, got ${manifest.manifest_version}`);
}
if (manifest.version !== pkg.version) {
  throw new Error(
    `Version mismatch: manifest.json (${manifest.version}) !== package.json (${pkg.version})`
  );
}

// 2. Verify all files referenced in manifest.json exist
const referencedFiles = [
  manifest.action?.default_popup,
  manifest.background?.service_worker,
  ...(manifest.background?.scripts || []),
  ...Object.values(manifest.icons || {}),
  ...Object.values(manifest.action?.default_icon || {}),
  ...(manifest.content_scripts || []).flatMap((cs) => [...(cs.js || []), ...(cs.css || [])])
].filter(Boolean);

for (const relPath of new Set(referencedFiles)) {
  assertFileExists(relPath);
}

// 3. Syntax-check every JS / MJS source file
const scriptFiles = collectScriptFiles(rootDir).sort();
for (const filePath of scriptFiles) {
  execFileSync(process.execPath, ["--check", filePath], { stdio: "inherit" });
}

console.log(
  `OK: manifest.json (v${manifest.version}), ${referencedFiles.length} asset refs, and ${scriptFiles.length} JS/MJS files verified.`
);
