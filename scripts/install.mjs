// Installs the built plugin into an Obsidian vault and enables it in community-plugins.json.
// Existing models/ and data.json in the target plugin folder are preserved.
//
// Usage: node scripts/install.mjs [vaultPath]   (default: ../my-notes relative to this repo)
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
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

// 1. Copy the self-contained plugin folder, keeping the user's models and settings.
mkdirSync(targetDir, { recursive: true });
for (const entry of readdirSync(targetDir)) {
  if (entry === "models" || entry === "data.json") continue;
  rmSync(join(targetDir, entry), { recursive: true, force: true });
}
cpSync(buildDir, targetDir, { recursive: true });
console.log(`Installed plugin files -> ${targetDir}`);

// 2. Copy downloaded models from <repo>/models if the target does not have them yet.
const repoModels = join(ROOT, "models");
const targetModels = join(targetDir, "models");
if (existsSync(repoModels)) {
  mkdirSync(targetModels, { recursive: true });
  cpSync(repoModels, targetModels, { recursive: true, force: false, errorOnExist: false });
  console.log(`Synced models from ${repoModels} -> ${targetModels} (existing files kept)`);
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
console.log("If Obsidian is already open and the plugin does not appear, reload Obsidian or enable it in Settings -> Community plugins.");
