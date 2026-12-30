// Standalone smoke test for the neuttsjs addon + model files, without Obsidian.
//
// Usage:
//   npm run smoke                                   # uses ./models, zh/mei, writes smoke.wav
//   npm run smoke -- --models "D:\path\to\models" --text "测试文本" --voice wei --out out.wav
//   npm run smoke -- --vendor "D:\vault\.obsidian\plugins\neutts-tts-reader\vendor\neuttsjs"
import { createRequire } from "node:module";
import { existsSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
function argValue(name) {
  const index = args.indexOf(name);
  return index !== -1 ? args[index + 1] : undefined;
}

async function main() {
  const vendorDir = resolve(argValue("--vendor") || join(ROOT, "node_modules", "neuttsjs"));
  const modelDir = resolve(argValue("--models") || join(ROOT, "models"));
  const text = argValue("--text") || "你好，这是 NeuTTS 本地朗读测试。";
  const language = argValue("--lang") || "zh";
  const voice = argValue("--voice") || "mei";
  const out = resolve(argValue("--out") || join(ROOT, "smoke.wav"));

  if (!existsSync(vendorDir)) throw new Error(`neuttsjs vendor folder not found: ${vendorDir}`);
  if (!existsSync(modelDir)) {
    throw new Error(
      `Model folder not found: ${modelDir}. Run "npm run fetch-models -- --accept-license" first, or pass --models <dir>.`,
    );
  }

  const require = createRequire(import.meta.url);
  const neutts = require(vendorDir);
  console.log(`neuttsjs ${neutts.version} (runtime ${neutts.runtimeVersion}), model dir: ${modelDir}`);

  const tts = await neutts.NeuTTSMini.open({
    modelDir,
    defaultLanguage: "en",
    compute: "cpu",
    offline: true,
  });

  try {
    const started = performance.now();
    const result = await tts.synthesize(text, { voice, language, includeWords: false });
    const tookMs = performance.now() - started;
    const wav = neutts.encodeWav(result.audio);
    writeFileSync(out, wav);
    console.log(
      JSON.stringify(
        {
          out,
          language,
          voice,
          audioSeconds: Number(result.duration.toFixed(2)),
          tookMs: Math.round(tookMs),
          realtimeFactor: Number((result.duration / (tookMs / 1000)).toFixed(2)),
          cutShort: result.cutShort,
          warnings: result.warnings,
        },
        null,
        2,
      ),
    );
  } finally {
    await tts.close();
  }
}

main().catch((error) => {
  console.error(`[smoke] ${error instanceof Error ? error.message : error}`);
  process.exitCode = 1;
});
