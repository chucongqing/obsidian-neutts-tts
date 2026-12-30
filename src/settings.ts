import { PluginSettingTab, Setting, type App } from "obsidian";
import { join } from "node:path";
import type NeuttsTtsPlugin from "./main";
import { checkModelDir } from "./engine";
import {
  LANGUAGES,
  SPEED_MAX,
  SPEED_MIN,
  SPEED_STEP,
  formatSpeed,
  isLanguageCode,
  isVoiceId,
  languageLabel,
  resolveReaderOptions,
  voiceLabel,
  voicesForLanguage,
} from "./constants";

export class NeuttsTtsSettingTab extends PluginSettingTab {
  private readonly plugin: NeuttsTtsPlugin;

  constructor(app: App, plugin: NeuttsTtsPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();
    containerEl.addClass("neutts-settings");

    new Setting(containerEl).setName("NeuTTS 朗读").setHeading();

    containerEl.createEl("p", {
      cls: "setting-item-description",
      text:
        "使用本地 neuttsjs（NeuTTS Mini 1）离线朗读当前笔记，文本和音频都不会离开这台设备。" +
        "仅支持 Obsidian 桌面端；需要先准备模型文件（见下方“模型文件”）。",
    });

    new Setting(containerEl)
      .setName("默认朗读语言")
      .setDesc("新建朗读会话时使用的语言。日语需要额外下载日语词典（约 107 MB），否则会提示缺少词典。")
      .addDropdown((dropdown) => {
        for (const language of LANGUAGES) dropdown.addOption(language.id, languageLabel(language.id));
        dropdown.setValue(this.plugin.settings.language);
        dropdown.onChange(async (value) => {
          if (!isLanguageCode(value)) return;
          // Switching language also switches to that language's default voice if needed.
          const next = resolveReaderOptions(
            {
              language: this.plugin.settings.language,
              voice: this.plugin.settings.voice,
              speed: this.plugin.settings.speed,
            },
            { language: value },
          );
          this.plugin.settings.language = next.language;
          this.plugin.settings.voice = next.voice;
          await this.plugin.saveSettings();
          this.plugin.applySettingsDefaults();
          this.display();
        });
      });

    new Setting(containerEl)
      .setName("默认音色")
      .setDesc("22 个内置音色按语言分组；这里只列出当前默认语言可用的音色。")
      .addDropdown((dropdown) => {
        for (const voice of voicesForLanguage(this.plugin.settings.language)) {
          dropdown.addOption(voice.id, voiceLabel(voice.id));
        }
        dropdown.setValue(this.plugin.settings.voice);
        dropdown.onChange(async (value) => {
          if (!isVoiceId(value)) return;
          this.plugin.settings.voice = value;
          await this.plugin.saveSettings();
          this.plugin.applySettingsDefaults();
        });
      });

    new Setting(containerEl)
      .setName("默认语速")
      .setDesc(
        `当前：${formatSpeed(this.plugin.settings.speed)}（0.6 慢速 – 1.6 快速）。通过 WSOLA 时间拉伸实现，变速不变调。`,
      )
      .addSlider((slider) => {
        slider
          .setLimits(SPEED_MIN, SPEED_MAX, SPEED_STEP)
          .setValue(this.plugin.settings.speed)
          .setDynamicTooltip()
          .onChange(async (value) => {
            this.plugin.settings.speed = Math.round(value * 10) / 10;
            await this.plugin.saveSettings();
            this.plugin.applySettingsDefaults();
          });
      });

    new Setting(containerEl)
      .setName("从光标所在段落开始")
      .setDesc("开启后，“朗读当前笔记”会从光标所在段落开始；关闭或处于阅读视图时从头开始。")
      .addToggle((toggle) => {
        toggle.setValue(this.plugin.settings.startFromCursor).onChange(async (value) => {
          this.plugin.settings.startFromCursor = value;
          await this.plugin.saveSettings();
        });
      });

    // ------------------------------------------------------------------ models

    new Setting(containerEl).setName("模型文件").setHeading();

    const modelDir = this.plugin.getModelDir();
    const status = checkModelDir(modelDir);
    const statusEl = containerEl.createEl("div", { cls: "neutts-settings__status" });
    statusEl.createEl("div", { text: `模型目录：${modelDir}` });
    statusEl.createEl("div", {
      cls: status.backbone ? "neutts-settings__ok" : "neutts-settings__missing",
      text: `neutts-backbone-q8_0.gguf：${status.backbone ? "已找到" : "缺失"}`,
    });
    statusEl.createEl("div", {
      cls: status.decoder ? "neutts-settings__ok" : "neutts-settings__missing",
      text: `neutts-decoder-q8_0.gguf：${status.decoder ? "已找到" : "缺失"}`,
    });
    statusEl.createEl("div", {
      cls: status.ready ? "neutts-settings__ok" : "neutts-settings__missing",
      text: status.ready ? "模型文件齐全，可以开始朗读。" : `缺少：${status.missing.join("、")}`,
    });

    containerEl.createEl("p", {
      cls: "setting-item-description",
      text:
        "模型权重不随插件分发，需要从 Hugging Face（neuphonic/neutts-mini-1）下载：" +
        "先登录 Hugging Face 在模型页面同意 NeuTTS Open License v1.1，然后设置环境变量 HF_TOKEN，" +
        "运行 npm run fetch-models -- --accept-license（需要代理时加 --proxy http://<代理IP>:<端口>，或设置 HTTPS_PROXY 环境变量）。" +
        "也可以手动把两个 .gguf 文件复制到上面的模型目录。",
    });

    new Setting(containerEl)
      .setName("模型目录（高级）")
      .setDesc(
        `留空则使用插件目录下的 models 文件夹（${join(this.plugin.pluginDir, "models")}）。` +
          "相对路径按插件目录解析；修改后从下一次朗读会话开始生效。",
      )
      .addText((text) => {
        text
          .setPlaceholder(join(this.plugin.pluginDir, "models"))
          .setValue(this.plugin.settings.modelDir)
          .onChange(async (value) => {
            this.plugin.settings.modelDir = value.trim();
            await this.plugin.saveSettings();
            this.plugin.applySettingsDefaults();
          });
      })
      .addButton((button) => {
        button.setButtonText("重新检查").onClick(() => this.display());
      });

    containerEl.createEl("p", {
      cls: "setting-item-description neutts-settings__note",
      text:
        "朗读时引擎会边合成边播放，前方保持约 20–40 秒的音频缓存；跳转、切换语言/音色/语速或停止时，旧队列会立即丢弃并重新合成。",
    });
    containerEl.createEl("p", {
      cls: "setting-item-description neutts-settings__note",
      text:
        "语音引擎来自 querycatai/neuttsjs（绑定层 MIT）。运行时、内置音色与模型权重适用 NeuTTS Open License v1.1：" +
        "年收入不超过 100 万美元的主体才可商用（含生成内容），且未实现水印；完整条款见插件目录的 vendor/neuttsjs/licenses/。",
    });
  }
}
