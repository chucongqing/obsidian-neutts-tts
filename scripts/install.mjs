// Installs the built plugin into an Obsidian vault and enables it in community-plugins.json.
//
// Existing models/ and data.json in the target plugin folder are preserved. Files are
// updated in place instead of deleting the folder first, because Obsidian keeps the native
// addon DLL loaded (locked on Windows) while the plugin is enabled; an identical locked
// file is simply kept.
//
// Usage: node scripts/install.mjs [vaultPath]   (default: ../my-notes relative to this repo)
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PLUGIN_ID = "neutts-tts-reader";
const vault = resolve(process.argv[2] ?? join(ROOT, "..", "my-notes"));
const obsidianDir = join(vault, ".obsidian");
const buildDir = join(ROOT, "build");
const pluginsDir = join(obsidianDir, "plugins");
const targetDir = join(pluginsDir, PLUGIN_ID);

if (!existsSync(vault) || !existsSync(obsidianDir)) {
  throw new Error(`Not an Obsidian vault: ${vault}`);
}
if (!existsSync(join(buildDir, "main.js")) || !existsSync(join(buildDir, "vendor", "neuttsjs", "addon", "neuttsjs.node"))) {
  throw new Error('build/ is missing or incomplete; run "npm run build" first.');
}

// 1. Copy the self-contained plugin folder over the existing installation.
mkdirSync(targetDir, { recursive: true });

let copied = 0;
let unchanged = 0;
const locked = [];

function copyFileIfChanged(source, target) {
  if (existsSync(target)) {
    const sourceStat = statSync(source);
    const targetStat = statSync(target);
    if (sourceStat.size === targetStat.size && readFileSync(source).equals(readFileSync(target))) return "same";
  }
  try {
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(source, target);
    return "copied";
  } catch (error) {
    const code = error && typeof error === "object" ? error.code : undefined;
    if (existsSync(target) && (code === "EBUSY" || code === "EPERM" || code === "EACCES")) return "locked";
    throw error;
  }
}

function copyTree(source, target) {
  const stat = statSync(source);
  if (stat.isDirectory()) {
    mkdirSync(target, { recursive: true });
    for (const entry of readdirSync(source)) copyTree(join(source, entry), join(target, entry));
    return;
  }
  const result = copyFileIfChanged(source, target);
  if (result === "copied") copied++;
  else if (result === "same") unchanged++;
  else locked.push(target);
}

copyTree(buildDir, targetDir);
const lockedNote = locked.length ? `; ${locked.length} file(s) in use, restart Obsidian and re-run: ${locked.map((p) => basename(p)).join(", ")}` : "";
console.log(`Installed plugin files -> ${targetDir} (${copied} updated, ${unchanged} unchanged${lockedNote})`);

// 2. Copy downloaded models from <repo>/models if the target does not have them yet.
const repoModels = join(ROOT, "models");
const targetModels = join(targetDir, "models");
if (existsSync(repoModels)) {
  mkdirSync(targetModels, { recursive: true });
  let synced = 0;
  for (const entry of readdirSync(repoModels, { withFileTypes: true })) {
    const source = join(repoModels, entry.name);
    const target = join(targetModels, entry.name);
    if (entry.isFile() && entry.name.endsWith(".gguf")) {
      if (!existsSync(target)) {
        cpSync(source, target);
        synced++;
      }
    } else if (entry.isDirectory() && entry.name === "japanese") {
      cpSync(source, target, { recursive: true, force: false, errorOnExist: false });
      synced++;
    }
  }
  console.log(`Synced models from ${repoModels} -> ${targetModels} (${synced} new item(s), existing files kept)`);
}

// 3. Enable the plugin without touching any other entry in community-plugins.json.
const communityPath = join(obsidianDir, "community-plugins.json");
let enabled = [];
if (existsSync(communityPath)) {
  const raw = readFileSync(communityPath, "utf8");
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) enabled = parsed.filter((item) => typeof item === "string");
  } catch {
    throw new Error(`Could not parse ${communityPath}; leaving it unchanged.`);
  }
}
if (!enabled.includes(PLUGIN_ID)) {
  enabled.push(PLUGIN_ID);
  writeFileSync(communityPath, JSON.stringify(enabled, null, 2) + "\n", "utf8");
  console.log(`Enabled "${PLUGIN_ID}" in community-plugins.json`);
} else {
  console.log(`"${PLUGIN_ID}" is already enabled in community-plugins.json`);
}

// 4. Report what is ready.
const fileSize = (path) => (existsSync(path) ? statSync(path).size : 0);
const modelFiles = ["neutts-backbone-q8_0.gguf", "neutts-decoder-q8_0.gguf"];
const missingModels = modelFiles.filter((name) => !existsSync(join(targetModels, name)));
const modelBytes = modelFiles.reduce((sum, name) => sum + fileSize(join(targetModels, name)), 0);
if (missingModels.length) {
  console.log(`Models: MISSING ${missingModels.join(", ")} in ${targetModels}`);
  console.log("Download them with: npm run fetch-models -- --accept-license   (then re-run this install script)");
} else {
  console.log(`Models: ready (${(modelBytes / 1024 / 1024).toFixed(1)} MiB in ${targetModels})`);
}
console.log("If Obsidian is already open, reload Obsidian (Ctrl+R) or restart it so the plugin picks up the updated files.");
