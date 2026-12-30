// Ensures the neuttsjs npm package and its native addon for this platform are present
// under node_modules/neuttsjs. The build copies the trimmed package to build/vendor/neuttsjs.
//
// Usage:
//   npm install                       # installs JS files (its install script may fetch the addon)
//   npm run fetch-assets              # verify / re-download the addon from GitHub Releases
//   npm run fetch-assets -- --proxy http://<proxy-ip>:<port>
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const NEUTTSJS_VERSION = "1.0.0";
const PKG_DIR = join(ROOT, "node_modules", "neuttsjs");

// SHA-256 of addon/neuttsjs.node inside neuttsjs-<platform>-<arch>-release.tar.gz (v1.0.0).
const ADDON_SHA256 = {
  "win32-x64": "f67f27b92e7991abed77ef65e28632dceb7dba713e5069a88a36c6fb1e9943da",
  "win32-arm64": "46e71fec6967914c7b7e413209e5e05042f423643fcc721300897681407ed733",
  "win32-ia32": "460b2c116ba47f0c3b5030b9f046d42f8610f5e6d944e25b0630b6b0102bd1cc",
  "darwin-x64": "d657e9c69b7b5db65c9185f29f148068340f00dc8f736f2784a72cf7c5102174",
  "darwin-arm64": "387fc6b429f574d126aa78db4acaeef0885074c61a3979beb30b494ed4498e67",
  "linux-x64": "d153a65f44fc5fee6eafe16efb2176146e0f49114056e73226ff99a5f5dedc78",
  "linux-arm64": "dcde180184f92a73201ed8adee1d91b8c8ee31f9d02b14788f61ab7d5c438fcb",
  "linux-arm": "bcc88d1228bd2c4131ba12554fd8be81d322b2a466611c66c7ecbf8c3e3b40ea",
};

const REQUIRED_PACKAGE_FILES = [
  "index.js",
  "package.json",
  "lib/native.js",
  "lib/models.json",
  "data/neutts-data/zh_g2p.bin",
  "voices/voices.json",
  "licenses/NeuTTS-Open-License-1.1.txt",
];

function argValue(name) {
  const index = process.argv.indexOf(name);
  return index !== -1 ? process.argv[index + 1] : undefined;
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function proxyUrl() {
  return (
    argValue("--proxy") ||
    process.env.HTTPS_PROXY ||
    process.env.https_proxy ||
    process.env.HTTP_PROXY ||
    process.env.http_proxy ||
    ""
  );
}

async function download(url, target, proxy) {
  if (proxy) {
    console.log(`[fetch-assets] downloading via proxy ${proxy}: ${url}`);
    const result = spawnSync("curl", ["-fL", "--retry", "2", "--proxy", proxy, "-o", target, url], {
      stdio: "inherit",
    });
    if (result.error) throw new Error(`curl failed to start: ${result.error.message}`);
    if (result.status !== 0) throw new Error(`curl exited with code ${result.status}`);
    return;
  }
  console.log(`[fetch-assets] downloading ${url}`);
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  writeFileSync(target, Buffer.from(await response.arrayBuffer()));
}

/** Minimal tar reader: returns the bytes of the first entry whose name matches `wanted`. */
function extractFromTarGz(gzBytes, wanted) {
  const tar = gunzipSync(gzBytes);
  let offset = 0;
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;
    const name = header.subarray(0, 100).toString("utf8").replace(/\0.*$/, "");
    const prefix = header.subarray(345, 500).toString("utf8").replace(/\0.*$/, "");
    const fullName = prefix ? `${prefix}/${name}` : name;
    const sizeText = header.subarray(124, 136).toString("utf8").replace(/\0.*$/, "").trim();
    const size = Number.parseInt(sizeText, 8) || 0;
    const dataStart = offset + 512;
    if (fullName === wanted || fullName.endsWith(`/${wanted}`)) {
      return tar.subarray(dataStart, dataStart + size);
    }
    offset = dataStart + Math.ceil(size / 512) * 512;
  }
  throw new Error(`${wanted} not found inside the release archive`);
}

async function main() {
  if (!existsSync(PKG_DIR)) {
    throw new Error('node_modules/neuttsjs is missing. Run "npm install" first.');
  }
  const version = JSON.parse(readFileSync(join(PKG_DIR, "package.json"), "utf8")).version;
  if (version !== NEUTTSJS_VERSION) {
    throw new Error(`Expected neuttsjs ${NEUTTSJS_VERSION}, found ${version}. Run "npm install" to sync dependencies.`);
  }

  for (const file of REQUIRED_PACKAGE_FILES) {
    if (!existsSync(join(PKG_DIR, file))) {
      throw new Error(`node_modules/neuttsjs/${file} is missing. Reinstall the package (npm install).`);
    }
  }

  const platformKey = `${process.platform}-${process.arch}`;
  const expected = ADDON_SHA256[platformKey];
  if (!expected) {
    throw new Error(
      `Unsupported platform ${platformKey}. Supported desktop targets: ${Object.keys(ADDON_SHA256).join(", ")}.`,
    );
  }

  const addonPath = join(PKG_DIR, "addon", "neuttsjs.node");
  if (existsSync(addonPath)) {
    const actual = sha256(readFileSync(addonPath));
    if (actual === expected) {
      console.log(`ok addon/neuttsjs.node (${platformKey}, sha256 ${actual.slice(0, 12)}…)`);
      return;
    }
    console.warn(`[fetch-assets] existing addon hash mismatch (${actual}); downloading a fresh copy.`);
  }

  const url = `https://github.com/querycatai/neuttsjs/releases/download/${NEUTTSJS_VERSION}/neuttsjs-${platformKey}-release.tar.gz`;
  const tempDir = mkdtempSync(join(tmpdir(), "neuttsjs-addon-"));
  try {
    const archive = join(tempDir, "release.tar.gz");
    await download(url, archive, proxyUrl());
    const addon = extractFromTarGz(readFileSync(archive), "addon/neuttsjs.node");
    const actual = sha256(addon);
    if (actual !== expected) {
      throw new Error(`addon SHA-256 mismatch: expected ${expected}, got ${actual}`);
    }
    writeFileSync(addonPath, addon);
    console.log(`installed addon/neuttsjs.node (${platformKey}, ${(addon.length / 1024 / 1024).toFixed(1)} MiB)`);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(`[fetch-assets] ${error instanceof Error ? error.message : error}`);
  process.exitCode = 1;
});
