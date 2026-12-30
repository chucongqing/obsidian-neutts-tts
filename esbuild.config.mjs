import esbuild from "esbuild";
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = dirname(fileURLToPath(import.meta.url));
const BUILD = join(ROOT, "build");
const production = process.argv.includes("production");

rmSync(BUILD, { recursive: true, force: true });
mkdirSync(BUILD, { recursive: true });

const common = {
  bundle: true,
  logLevel: "info",
  minify: production,
  sourcemap: false,
  treeShaking: true,
  target: "es2022",
  define: { "process.env.NODE_ENV": JSON.stringify(production ? "production" : "development") },
};

// Plugin entry point: Obsidian loads build/main.js as CommonJS in Electron's renderer.
// Node builtins and Electron/Obsidian APIs stay external; neuttsjs is never bundled because
// it is a native addon that must live on disk (see vendor copy below).
await esbuild.build({
  ...common,
  entryPoints: [join(ROOT, "src", "main.ts")],
  outfile: join(BUILD, "main.js"),
  platform: "browser",
  format: "cjs",
  external: [
    "obsidian",
    "electron",
    "@codemirror/*",
    "@lezer/*",
    "@electron/*",
    "node:*",
  ],
});

// Static plugin files and notices.
for (const file of ["manifest.json", "styles.css", "LICENSE", "THIRD_PARTY_NOTICES.md"]) {
  cpSync(join(ROOT, file), join(BUILD, file));
}

// Vendor the trimmed neuttsjs package (JavaScript wrapper, runtime data, voices, licenses
// and the native addon) into build/vendor/neuttsjs. The addon is loaded at runtime with
// createRequire, so its __dirname-relative data/voice paths keep working.
const pkgDir = join(ROOT, "node_modules", "neuttsjs");
const vendorDir = join(BUILD, "vendor", "neuttsjs");
if (!existsSync(pkgDir)) {
  throw new Error('Missing node_modules/neuttsjs. Run "npm install" first.');
}
if (!existsSync(join(pkgDir, "addon", "neuttsjs.node"))) {
  throw new Error('Missing node_modules/neuttsjs/addon/neuttsjs.node. Run "npm install" or "npm run fetch-assets" first.');
}
const vendorEntries = [
  "index.js",
  "package.json",
  "LICENSE",
  "THIRD_PARTY_NOTICES.md",
  "lib",
  "data",
  "voices",
  "licenses",
];
for (const entry of vendorEntries) {
  const source = join(pkgDir, entry);
  if (!existsSync(source)) throw new Error(`Missing neuttsjs package entry: ${entry}`);
  cpSync(source, join(vendorDir, entry), { recursive: true });
}
mkdirSync(join(vendorDir, "addon"), { recursive: true });
cpSync(join(pkgDir, "addon", "neuttsjs.node"), join(vendorDir, "addon", "neuttsjs.node"));

function directoryBytes(dir) {
  let total = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) total += directoryBytes(path);
    else if (entry.isFile()) total += statSync(path).size;
  }
  return total;
}

const vendorMb = (directoryBytes(vendorDir) / 1024 / 1024).toFixed(1);
console.log(`Built plugin into ${BUILD} (vendor/neuttsjs: ${vendorMb} MiB)`);
console.log("Models are not bundled; put them in <pluginDir>/models or configure a model folder in settings.");
