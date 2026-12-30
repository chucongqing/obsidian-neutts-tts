import { MarkdownView, Notice, Plugin, type Editor, type FileSystemAdapter, type TFile } from "obsidian";
import { isAbsolute, join, resolve } from "node:path";
import {
  DEFAULT_SETTINGS,
  sanitizeSettings,
  type NeuttsSettings,
  type ReaderOptions,
} from "./constants";
import { ReaderController } from "./controller";
import { NeuttsEngine } from "./engine";
import {
  blocksToSpeech,
  extractSpeechBlocks,
  sliceBlocksFromCursor,
  type SpeechBlock,
} from "./markdown";
import { NeuttsTtsSettingTab } from "./settings";
import { PlayerView } from "./ui";

function cursorOffset(editor: Editor, value: string): number {
  const candidate = editor as Editor & { posToOffset?: (pos: ReturnType<Editor["getCursor"]>) => number };
  if (typeof candidate.posToOffset === "function") {
    return candidate.posToOffset(editor.getCursor("from"));
  }
  const pos = editor.getCursor("from");
  const lines = value.split("\n");
  let offset = 0;
  for (let line = 0; line < pos.line && line < lines.length; line++) offset += lines[line].length + 1;
  return offset + pos.ch;
}

export default class NeuttsTtsPlugin extends Plugin {
  settings: NeuttsSettings = { ...DEFAULT_SETTINGS };
  /** Absolute path of the installed plugin folder (set in onload). */
  pluginDir = "";
  private engine!: NeuttsEngine;
  private controller!: ReaderController;
  private player!: PlayerView;

  async onload(): Promise<void> {
    await this.loadSettings();

    const adapter = this.app.vault.adapter as Partial<FileSystemAdapter>;
    if (typeof adapter.getBasePath !== "function") {
      new Notice("NeuTTS 朗读使用本地原生组件，仅支持 Obsidian 桌面端。");
      return;
    }
    const basePath = adapter.getBasePath();
    this.pluginDir = join(basePath, this.manifest.dir ?? `${this.app.vault.configDir}/plugins/${this.manifest.id}`);

    let controller: ReaderController | null = null;
    const engine = new NeuttsEngine({
      pluginDir: this.pluginDir,
      modelDir: this.getModelDir(),
      onAudio: (event) => controller?.handleAudio(event),
      onError: (event) => controller?.handleEngineError(event),
    });
    this.engine = engine;

    controller = new ReaderController({
      engine,
      initial: {
        language: this.settings.language,
        voice: this.settings.voice,
        speed: this.settings.speed,
      },
      onOptionsChange: (options: ReaderOptions) => {
        this.settings.language = options.language;
        this.settings.voice = options.voice;
        this.settings.speed = options.speed;
        void this.saveSettings();
      },
    });
    this.controller = controller;
    this.player = new PlayerView(controller);

    this.addSettingTab(new NeuttsTtsSettingTab(this.app, this));

    this.addRibbonIcon("volume-2", "朗读当前笔记（从光标处开始）", () => {
      void this.readCurrentNote(true);
    });

    this.addCommand({
      id: "read-current-note",
      name: "朗读当前笔记",
      callback: () => {
        void this.readCurrentNote(true);
      },
    });
    this.addCommand({
      id: "read-current-note-from-start",
      name: "从头朗读当前笔记",
      callback: () => {
        void this.readCurrentNote(false);
      },
    });
    this.addCommand({
      id: "toggle-pause",
      name: "暂停 / 继续朗读",
      callback: () => {
        const state = this.controller.getState();
        if (state === "playing" || state === "paused") this.controller.togglePause();
        else new Notice("当前没有正在朗读的内容。");
      },
    });
    this.addCommand({
      id: "stop-reading",
      name: "停止朗读",
      callback: () => {
        this.controller.stop();
      },
    });
    this.addCommand({
      id: "check-engine",
      name: "检查朗读引擎与模型状态",
      callback: () => {
        this.checkEngine();
      },
    });

    // Switching to another note stops the current session; opening a sidebar/settings
    // leaf does not count as a note switch and keeps playback alive.
    this.registerEvent(
      this.app.workspace.on("active-leaf-change", () => {
        const state = this.controller.getState();
        if (state === "idle") return;
        const activeFile = this.app.workspace.getActiveFile();
        const sessionFile = this.controller.getFilePath();
        if (activeFile && sessionFile && activeFile.path !== sessionFile) this.controller.stop();
      }),
    );

    this.registerEvent(
      this.app.vault.on("delete", (file) => {
        if (this.controller.getState() === "idle") return;
        if (this.controller.getFilePath() === file.path) this.controller.stop();
      }),
    );
    this.registerEvent(
      this.app.vault.on("rename", (_file, oldPath) => {
        if (this.controller.getState() === "idle") return;
        if (this.controller.getFilePath() === oldPath) this.controller.stop();
      }),
    );
  }

  onunload(): void {
    this.player?.destroy();
    this.controller?.dispose();
  }

  async loadSettings(): Promise<void> {
    this.settings = sanitizeSettings(await this.loadData());
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }

  /** Absolute folder that holds the GGUF model files. */
  getModelDir(): string {
    const custom = this.settings.modelDir.trim();
    if (!custom) return join(this.pluginDir, "models");
    return isAbsolute(custom) ? custom : resolve(this.pluginDir, custom);
  }

  /** Called by the settings tab: new sessions and idle controls use the saved defaults. */
  applySettingsDefaults(): void {
    this.engine?.setModelDir(this.getModelDir());
    this.controller?.setDefaults({
      language: this.settings.language,
      voice: this.settings.voice,
      speed: this.settings.speed,
    });
    this.player?.refresh();
  }

  /** Loads the addon (no model needed) and reports versions plus model folder status. */
  private checkEngine(): void {
    try {
      const info = this.engine.probe();
      const model = info.model.ready
        ? "模型文件齐全，可以开始朗读。"
        : `模型目录 ${info.model.dir} 缺少：${info.model.missing.join("、")}`;
      new Notice(
        `neuttsjs ${info.version}（runtime ${info.runtimeVersion}）加载成功，${info.voiceCount} 个内置音色。${model}`,
        10000,
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      new Notice(`朗读引擎不可用：${message}`, 12000);
    }
  }

  private async activeNote(): Promise<{ file: TFile; view: MarkdownView | null } | null> {
    const view = this.app.workspace.getActiveViewOfType(MarkdownView);
    const file = view?.file ?? this.app.workspace.getActiveFile();
    if (!file || file.extension !== "md") {
      new Notice("请先打开一篇 Markdown 笔记。");
      return null;
    }
    return { file, view };
  }

  /**
   * Reads the active note aloud. With `fromCursor`, the editor cursor picks the starting
   * paragraph (unless disabled in settings). Calling this while already reading discards
   * the old queue and starts a fresh session, so it doubles as "jump to cursor".
   */
  private async readCurrentNote(fromCursor: boolean): Promise<void> {
    const active = await this.activeNote();
    if (!active) return;
    const { file, view } = active;

    const editor = view?.getMode() === "source" ? view.editor : null;
    let markdown: string;
    let blocks: SpeechBlock[];
    try {
      markdown = editor ? editor.getValue() : await this.app.vault.cachedRead(file);
      blocks = extractSpeechBlocks(markdown);
    } catch (error) {
      console.error("[neutts-tts] failed to read note", error);
      new Notice("读取当前笔记失败，请查看开发者控制台。");
      return;
    }

    if (!blocks.length) {
      new Notice("这篇笔记里没有可朗读的内容。");
      return;
    }

    let selected: SpeechBlock[] = blocks;
    if (fromCursor && this.settings.startFromCursor && editor) {
      const offset = cursorOffset(editor, markdown);
      selected = sliceBlocksFromCursor(blocks, offset);
      if (!selected.length) {
        new Notice("光标后没有更多可朗读的内容。");
        return;
      }
    }

    this.controller.startSpeech({
      text: blocksToSpeech(selected),
      startIndex: 0,
      filePath: file.path,
    });
  }
}
