import { statSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { ensurePauseAfter } from "./audio-utils";
import type { LanguageCode } from "./constants";
import type { NeuttsModelHandle, NeuttsModule } from "./neutts-types";
import { planSpeech, type SpeechPiece } from "./planner";
import type {
  EngineAudioEvent,
  EngineErrorEvent,
  PlanResult,
  ReaderEngine,
  SynthRequest,
} from "./protocol";

export const BACKBONE_FILE = "neutts-backbone-q8_0.gguf";
export const DECODER_FILE = "neutts-decoder-q8_0.gguf";
/** Only needed for voice cloning, which this plugin does not use. */
export const ENCODER_FILE = "neutts-voice-encoder-q8_0.gguf";

const SAMPLE_RATE = 24_000;
const MISSING_MODEL_MESSAGE =
  "未找到 NeuTTS 模型文件。请把 neutts-backbone-q8_0.gguf 和 neutts-decoder-q8_0.gguf 放进插件的 models 目录（可在设置页查看路径），或运行 npm run fetch-models 下载。";
const MISSING_JAPANESE_MESSAGE =
  "日语朗读需要额外的日语词典（japanese/sys.dic）。请运行 npm run fetch-models -- --japanese 下载，或改用其他语言。";

export interface ModelStatus {
  dir: string;
  backbone: boolean;
  decoder: boolean;
  encoder: boolean;
  missing: string[];
  ready: boolean;
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

export function checkModelDir(dir: string): ModelStatus {
  const backbone = isFile(join(dir, BACKBONE_FILE));
  const decoder = isFile(join(dir, DECODER_FILE));
  const encoder = isFile(join(dir, ENCODER_FILE));
  const missing: string[] = [];
  if (!backbone) missing.push(BACKBONE_FILE);
  if (!decoder) missing.push(DECODER_FILE);
  return { dir, backbone, decoder, encoder, missing, ready: missing.length === 0 };
}

/** Maps neuttsjs error codes to user-facing Chinese messages. */
export function describeNeuttsError(error: unknown): string {
  const candidate = (error ?? {}) as { code?: unknown; message?: unknown };
  const code = typeof candidate.code === "string" ? candidate.code : "";
  const raw = typeof candidate.message === "string" ? candidate.message : String(error);

  switch (code) {
    case "ERR_NEUTTS_NOT_FOUND":
      if (/japanese/i.test(raw)) return MISSING_JAPANESE_MESSAGE;
      if (/model directory|missing backbone|missing decoder/i.test(raw)) return MISSING_MODEL_MESSAGE;
      return raw;
    case "ERR_NEUTTS_AUTH_REQUIRED":
      return "Hugging Face 拒绝访问模型：请先在模型页面同意 NeuTTS 许可，并配置有读取权限的 HF_TOKEN。";
    case "ERR_NEUTTS_INVALID_MODEL":
      return "模型文件无效或已损坏，请重新下载并校验模型文件。";
    case "ERR_NEUTTS_INTEGRITY":
      return "模型文件校验失败（大小或 SHA-256 不匹配），请重新下载。";
    case "ERR_NEUTTS_ADDON_LOAD":
      return "无法加载 neuttsjs 原生组件：请确认已运行 npm install 和 npm run fetch-assets，且当前系统是受支持的桌面平台。";
    case "ERR_NEUTTS_OUT_OF_MEMORY":
      return "内存不足，无法合成语音。";
    case "ERR_NEUTTS_TEXT_TOO_LONG":
      return "句子过长，超出了引擎单次合成的上限。";
    case "ERR_NEUTTS_UNSUPPORTED_LANGUAGE":
      return "当前朗读语言不受支持。";
    case "ERR_NEUTTS_BUSY":
      return "朗读引擎正忙，请稍后重试。";
    case "ERR_NEUTTS_CLOSED":
      return "朗读引擎已关闭，请重新开始朗读。";
    case "ERR_NEUTTS_ABORTED":
      return "朗读已取消。";
    case "ERR_NEUTTS_NOT_SUPPORTED":
      return "当前平台或模式不支持该功能。";
    case "ERR_NEUTTS_HTTP_ERROR":
      return `下载模型失败：${raw}`;
    default:
      return raw;
  }
}

export interface NeuttsEngineOptions {
  /** Absolute path of the installed plugin folder (contains vendor/neuttsjs). */
  pluginDir: string;
  /** Absolute path of the folder with the GGUF model files. */
  modelDir: string;
  onAudio?: (event: EngineAudioEvent) => void;
  onError?: (event: EngineErrorEvent) => void;
}

interface ActiveJob {
  jobId: number;
  index: number;
  controller: AbortController;
}

/**
 * Main-thread facade over the neuttsjs native addon.
 *
 * neuttsjs is a Node-API addon, so it is not bundled: the trimmed package lives in
 * <pluginDir>/vendor/neuttsjs and is loaded at runtime with createRequire. Synthesis runs
 * on the addon's native worker thread, so the Obsidian UI stays responsive without a
 * Web Worker. Every sentence is one synthesize() call; jobs are cancelled through
 * AbortSignal and stale results are dropped by jobId.
 */
export class NeuttsEngine implements ReaderEngine {
  private readonly options: NeuttsEngineOptions;
  private modelDir: string;
  private module: NeuttsModule | null = null;
  private tts: NeuttsModelHandle | null = null;
  private openedModelDir: string | null = null;
  private initPromise: Promise<void> | null = null;
  private jobSeq = 0;
  private plans = new Map<number, SpeechPiece[]>();
  private active: ActiveJob | null = null;
  private disposed = false;

  constructor(options: NeuttsEngineOptions) {
    this.options = options;
    this.modelDir = options.modelDir;
  }

  /** Called when the model directory setting changes. Takes effect on the next session. */
  setModelDir(dir: string): void {
    if (dir === this.modelDir) return;
    this.modelDir = dir;
    // Never interrupt an in-flight open or synthesis; init() reconciles on the next session.
    if (!this.active && !this.initPromise) this.releaseModel();
  }

  private releaseModel(): void {
    const tts = this.tts;
    this.tts = null;
    this.openedModelDir = null;
    this.initPromise = null;
    if (tts) {
      void tts.close().catch((error: unknown) => {
        console.warn("[neutts-tts] failed to close model", error);
      });
    }
  }

  private loadModule(): NeuttsModule {
    if (this.module) return this.module;
    const vendorDir = join(this.options.pluginDir, "vendor", "neuttsjs");
    try {
      const pluginRequire = createRequire(join(this.options.pluginDir, "main.js"));
      const loaded = pluginRequire(vendorDir) as NeuttsModule;
      if (!loaded || typeof loaded.NeuTTSMini?.open !== "function") {
        throw new Error("neuttsjs package did not export NeuTTSMini.open");
      }
      this.module = loaded;
      return loaded;
    } catch (error) {
      console.error("[neutts-tts] failed to load neuttsjs from", vendorDir, error);
      throw new Error(describeNeuttsError({ code: "ERR_NEUTTS_ADDON_LOAD", message: String(error) }));
    }
  }

  init(onStatus?: (label: string) => void): Promise<void> {
    if (this.disposed) return Promise.reject(new Error("朗读引擎已关闭"));
    if (this.tts && this.openedModelDir === this.modelDir) return Promise.resolve();
    if (this.tts && this.active) return Promise.resolve();
    if (this.tts) this.releaseModel();
    if (this.initPromise) return this.initPromise;

    const modelDir = this.modelDir;
    this.initPromise = this.openModel(modelDir, onStatus).catch((error: unknown) => {
      this.initPromise = null;
      throw error instanceof Error ? error : new Error(String(error));
    });
    return this.initPromise;
  }

  /**
   * Loads the native addon and reports its version plus the model folder status, without
   * opening the model. Used by the "检查朗读引擎与模型状态" command so the addon can be
   * verified in Obsidian before the model weights are downloaded.
   */
  probe(): { version: string; runtimeVersion: string; voiceCount: number; model: ModelStatus } {
    if (this.disposed) throw new Error("朗读引擎已关闭");
    const neutts = this.loadModule();
    return {
      version: neutts.version ?? "unknown",
      runtimeVersion: neutts.runtimeVersion ?? "unknown",
      voiceCount: neutts.SPEAKERS?.length ?? 0,
      model: checkModelDir(this.modelDir),
    };
  }

  private async openModel(modelDir: string, onStatus?: (label: string) => void): Promise<void> {
    // Load the addon first: if it cannot be loaded in this Obsidian build, that is the
    // error the user needs to see, even when the model files are also missing.
    onStatus?.("加载朗读引擎…");
    const neutts = this.loadModule();

    const status = checkModelDir(modelDir);
    if (!status.ready) {
      console.warn("[neutts-tts] missing model files in", modelDir, status.missing);
      throw new Error(MISSING_MODEL_MESSAGE);
    }

    onStatus?.("正在加载语音模型…");
    const tts = await neutts.NeuTTSMini.open({
      modelDir,
      // The plugin always passes the note language explicitly; "en" is always available
      // and avoids failing to open when only the optional Japanese dictionary is missing.
      defaultLanguage: "en",
      threads: 0,
      compute: "cpu",
      offline: true,
      queue: { max: 4 },
    });

    if (this.disposed) {
      await tts.close().catch(() => undefined);
      throw new Error("朗读引擎已关闭");
    }
    this.tts = tts;
    this.openedModelDir = modelDir;
  }

  async plan(text: string, _language: LanguageCode): Promise<PlanResult> {
    const pieces = planSpeech(text);
    const jobId = ++this.jobSeq;
    this.plans.clear();
    if (pieces.length) this.plans.set(jobId, pieces);
    return {
      jobId,
      sentences: pieces.map((piece) => piece.text),
      rests: pieces.map((piece) => piece.restAfter),
    };
  }

  synth(request: SynthRequest): void {
    const { jobId, index } = request;
    const piece = this.plans.get(jobId)?.[index];
    if (!piece) {
      // Stale request from a cancelled run, or an invalid index.
      if (this.plans.has(jobId)) {
        this.options.onError?.({ jobId, index, message: `句子索引超出范围：${index}` });
      }
      return;
    }
    const tts = this.tts;
    if (!tts) {
      this.options.onError?.({ jobId, index, message: "朗读引擎尚未启动" });
      return;
    }

    // The controller keeps at most one request in flight; abort any leftover one.
    this.active?.controller.abort();
    const controller = new AbortController();
    const active: ActiveJob = { jobId, index, controller };
    this.active = active;
    const started = performance.now();

    void (async () => {
      try {
        const result = await tts.synthesize(piece.text, {
          voice: request.voice,
          language: request.language,
          includeWords: false,
          signal: controller.signal,
        });
        if (this.active === active) this.active = null;
        if (controller.signal.aborted || this.disposed || this.tts !== tts) return;

        if (result.cutShort) {
          console.warn("[neutts-tts] synthesis hit the 30 s cap and was cut short:", piece.text.slice(0, 40));
        }
        const withPause = ensurePauseAfter(result.audio, piece.restAfter, SAMPLE_RATE);
        // Hand the controller its own Float32Array so nothing can alias native memory.
        const samples = new Float32Array(withPause.length) as Float32Array<ArrayBuffer>;
        samples.set(withPause);
        this.options.onAudio?.({
          jobId,
          index,
          samples,
          sampleRate: SAMPLE_RATE,
          tookMs: performance.now() - started,
        });
      } catch (error) {
        if (this.active === active) this.active = null;
        if (controller.signal.aborted || this.disposed) return; // cancelled / stale job
        console.error("[neutts-tts] synthesis failed", error);
        this.options.onError?.({ jobId, index, message: describeNeuttsError(error) });
      }
    })();
  }

  cancel(): void {
    const active = this.active;
    this.active = null;
    if (active) active.controller.abort();
    this.plans.clear();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.cancel();
    this.initPromise = null;
    this.releaseModel();
  }
}
