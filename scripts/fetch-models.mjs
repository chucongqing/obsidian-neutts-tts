// Downloads the NeuTTS Mini 1 model weights required by the plugin.
//
// The weights are gated on Hugging Face and licensed under the NeuTTS Open License v1.1:
// you must accept the license on https://huggingface.co/neuphonic/neutts-mini-1 and pass
// --accept-license here. A Hugging Face read token is required (HF_TOKEN env or --token).
//
// Usage:
//   npm run fetch-models -- --accept-license
//   npm run fetch-models -- --accept-license --proxy http://<proxy-ip>:<port>
//   npm run fetch-models -- --accept-license --dir "D:\vault\.obsidian\plugins\neutts-tts-reader\models"
//   npm run fetch-models -- --verify-only [--dir ...]
//   npm run fetch-models -- --accept-license --japanese     # optional Japanese dictionary
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const MANIFEST_PATH = join(ROOT, "node_modules", "neuttsjs", "lib", "models.json");
const LICENSE_PATH = join(ROOT, "node_modules", "neuttsjs", "licenses", "NeuTTS-Open-License-1.1.txt");
const LICENSE_URL = "https://huggingface.co/neuphonic/neutts-mini-1";

const args = process.argv.slice(2);
const hasFlag = (name) => args.includes(name);
function argValue(name) {
  const index = args.indexOf(name);
  return index !== -1 ? args[index + 1] : undefined;
}

const proxy =
  argValue("--proxy") ||
  process.env.HTTPS_PROXY ||
  process.env.https_proxy ||
  process.env.HTTP_PROXY ||
  process.env.http_proxy ||
  "";
const token = argValue("--token") || process.env.HF_TOKEN || process.env.HUGGING_FACE_HUB_TOKEN || "";
const dir = resolve(argValue("--dir") || join(ROOT, "models"));
const verifyOnly = hasFlag("--verify-only");
const force = hasFlag("--force");
const includeJapanese = hasFlag("--japanese");

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function sha256File(path) {
  return sha256(readFileSync(path));
}

function loadManifest() {
  if (!existsSync(MANIFEST_PATH)) {
    throw new Error('node_modules/neuttsjs is missing. Run "npm install" first.');
  }
  return JSON.parse(readFileSync(MANIFEST_PATH, "utf8"));
}

function entriesFor(manifest) {
  const entries = [...manifest.groups.backbone, ...manifest.groups.decoder];
  if (includeJapanese) entries.push(...manifest.groups.japanese);
  return entries;
}

function checkFile(target, entry) {
  if (!existsSync(target)) return { ok: false, missing: true };
  const stat = statSync(target);
  if (!stat.isFile()) return { ok: false, missing: true };
  if (stat.size !== entry.size) return { ok: false, reason: `size ${stat.size} != ${entry.size}` };
  if (entry.sha256) {
    const actual = sha256File(target);
    if (actual !== entry.sha256) return { ok: false, reason: `sha256 ${actual} != ${entry.sha256}` };
  }
  return { ok: true };
}

function printLicenseNotice() {
  console.log("");
  console.log("NeuTTS Mini 1 model weights are subject to the NeuTTS Open License v1.1.");
  console.log("- Model page (accept the license there first): " + LICENSE_URL);
  console.log("- License text: " + LICENSE_PATH);
  console.log("- Commercial use of the runtime and generated outputs is limited to entities whose");
  console.log("  annual revenue does not exceed USD 1,000,000; audio watermarking is not implemented.");
  console.log("");
}

async function downloadFile(url, target, entry) {
  mkdirSync(dirname(target), { recursive: true });
  const part = `${target}.part`;
  try {
    if (proxy) {
      const result = spawnSync(
        "curl",
        [
          "-fL",
          "--retry",
          "3",
          "--proxy",
          proxy,
          "-H",
          `Authorization: Bearer ${token}`,
          "-o",
          part,
          url,
        ],
        { stdio: "inherit" },
      );
      if (result.error) throw new Error(`curl failed to start: ${result.error.message}`);
      if (result.status !== 0) {
        throw new Error(
          `download failed (curl exit ${result.status}). Check that HF_TOKEN is valid and the model license was accepted on ${LICENSE_URL}.`,
        );
      }
    } else {
      console.log(`[fetch-models] downloading ${entry.path} (${(entry.size / 1024 / 1024).toFixed(1)} MiB)`);
      const response = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, redirect: "follow" });
      if (response.status === 401 || response.status === 403) {
        throw new Error(
          `Hugging Face denied access (HTTP ${response.status}). Accept the license on ${LICENSE_URL} and check HF_TOKEN.`,
        );
      }
      if (!response.ok) throw new Error(`HTTP ${response.status} while downloading ${entry.path}`);
      writeFileSync(part, Buffer.from(await response.arrayBuffer()));
    }

    const stat = statSync(part);
    if (stat.size !== entry.size) {
      throw new Error(`${entry.path}: size mismatch (got ${stat.size}, expected ${entry.size})`);
    }
    if (entry.sha256) {
      const actual = sha256File(part);
      if (actual !== entry.sha256) {
        throw new Error(`${entry.path}: sha256 mismatch (got ${actual}, expected ${entry.sha256})`);
      }
    }
    rmSync(target, { force: true });
    renameSync(part, target);
  } catch (error) {
    rmSync(part, { force: true });
    throw error;
  }
}

async function main() {
  const manifest = loadManifest();
  const entries = entriesFor(manifest);

  if (verifyOnly) {
    let failed = 0;
    for (const entry of entries) {
      const target = join(dir, ...entry.path.split("/"));
      const check = checkFile(target, entry);
      console.log(`${check.ok ? "ok  " : "FAIL"} ${entry.path}${check.ok ? "" : check.missing ? " (missing)" : ` (${check.reason})`}`);
      if (!check.ok) failed++;
    }
    console.log(`[fetch-models] verified ${entries.length - failed}/${entries.length} files in ${dir}`);
    if (failed) process.exitCode = 1;
    return;
  }

  if (!hasFlag("--accept-license")) {
    printLicenseNotice();
    console.error("[fetch-models] Refusing to download without --accept-license.");
    console.error("Re-run with: npm run fetch-models -- --accept-license");
    process.exitCode = 1;
    return;
  }
  if (!token) {
    console.error("[fetch-models] Missing Hugging Face token.");
    console.error("Set HF_TOKEN (or pass --token <token>). The repository neuphonic/neutts-mini-1 is gated:");
    console.error("accept the license at " + LICENSE_URL + " and create a read token at https://huggingface.co/settings/tokens.");
    process.exitCode = 1;
    return;
  }

  printLicenseNotice();
  console.log(`[fetch-models] target folder: ${dir}`);
  if (proxy) console.log(`[fetch-models] using proxy: ${proxy}`);

  mkdirSync(dir, { recursive: true });
  const results = [];
  for (const entry of entries) {
    const target = join(dir, ...entry.path.split("/"));
    const url = `https://huggingface.co/${manifest.repo}/resolve/${manifest.revision}/${entry.path.split("/").map(encodeURIComponent).join("/")}`;
    const existing = force ? { ok: false } : checkFile(target, entry);
    if (existing.ok) {
      console.log(`ok   ${entry.path} (already present)`);
      results.push({ path: entry.path, size: entry.size, sha256: entry.sha256 || null, skipped: true });
      continue;
    }
    await downloadFile(url, target, entry);
    console.log(`ok   ${entry.path} (${(entry.size / 1024 / 1024).toFixed(1)} MiB)`);
    results.push({ path: entry.path, size: entry.size, sha256: entry.sha256 || null, skipped: false });
  }

  const manifestOut = {
    repo: manifest.repo,
    revision: manifest.revision,
    license: manifest.license,
    files: results.map(({ path, size, sha256: hash }) => ({ path, size, sha256: hash })),
  };
  writeFileSync(join(dir, "neuttsjs-models.json"), JSON.stringify(manifestOut, null, 2) + "\n");

  console.log("");
  console.log(`[fetch-models] done. ${entries.length} files are ready in ${dir}`);
  console.log("Next: run `npm run install:my-notes -- <vault>` (copies models into the plugin folder)");
  console.log("or keep this folder and set it as the model directory in the plugin settings.");
}

main().catch((error) => {
  console.error(`[fetch-models] ${error instanceof Error ? error.message : error}`);
  process.exitCode = 1;
});
