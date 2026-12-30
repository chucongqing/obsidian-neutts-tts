import { setIcon } from "obsidian";
import type { ReaderController, ReaderSnapshot, ReaderState } from "./controller";
import {
  LANGUAGES,
  SPEED_OPTIONS,
  formatSpeed,
  isLanguageCode,
  isVoiceId,
  languageLabel,
  voiceLabel,
  voicesForLanguage,
  type LanguageCode,
} from "./constants";

const STATUS_TEXT: Record<ReaderState, string> = {
  idle: "",
  loading: "正在加载",
  preparing: "正在准备",
  playing: "正在朗读",
  paused: "已暂停",
  ended: "朗读完成",
  error: "朗读出错",
};

function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function setText(node: HTMLElement, text: string): void {
  if (node.textContent !== text) node.textContent = text;
}

/**
 * Floating mini player rendered outside Obsidian's workspace so it stays put across
 * leaves. It is a pure view over ReaderController snapshots.
 */
export class PlayerView {
  private readonly controller: ReaderController;
  private readonly root: HTMLDivElement;
  private readonly statusEl: HTMLSpanElement;
  private readonly contentEl: HTMLDivElement;
  private readonly loadingEl: HTMLDivElement;
  private readonly loadingTextEl: HTMLSpanElement;
  private readonly sentenceEl: HTMLDivElement;
  private readonly progressEl: HTMLDivElement;
  private readonly seekEl: HTMLInputElement;
  private readonly counterEl: HTMLSpanElement;
  private readonly percentEl: HTMLSpanElement;
  private readonly primaryBtn: HTMLButtonElement;
  private readonly primaryIconEl: HTMLSpanElement;
  private readonly primaryLabelEl: HTMLSpanElement;
  private readonly stopBtn: HTMLButtonElement;
  private readonly languageSelect: HTMLSelectElement;
  private readonly voiceSelect: HTMLSelectElement;
  private readonly speedSelect: HTMLSelectElement;

  private readonly unsubscribe: () => void;
  private readonly timer: number;
  private seeking = false;
  private lastPrimaryIcon = "";
  private lastState: ReaderState = "idle";
  private voiceOptionsLanguage: LanguageCode | null = null;

  constructor(controller: ReaderController) {
    this.controller = controller;

    this.root = element("div", "neutts-player");
    this.root.hidden = true;
    this.root.setAttribute("role", "region");
    this.root.setAttribute("aria-label", "NeuTTS 朗读播放器");

    // Header
    const header = element("div", "neutts-player__header");
    const titleWrap = element("div", "neutts-player__title");
    const logo = element("span", "neutts-player__logo");
    setIcon(logo, "volume-2");
    const title = element("span", "neutts-player__name", "NeuTTS 朗读");
    this.statusEl = element("span", "neutts-player__status");
    titleWrap.append(logo, title, this.statusEl);
    const closeBtn = element("button", "neutts-player__close clickable-icon");
    closeBtn.type = "button";
    closeBtn.setAttribute("aria-label", "关闭朗读播放器");
    closeBtn.title = "关闭";
    setIcon(closeBtn, "x");
    closeBtn.addEventListener("click", () => this.controller.stop());
    header.append(titleWrap, closeBtn);

    // Content: current sentence or loading/error detail
    this.contentEl = element("div", "neutts-player__content");
    this.loadingEl = element("div", "neutts-player__loading");
    const spinner = element("span", "neutts-player__spinner");
    spinner.setAttribute("aria-hidden", "true");
    this.loadingTextEl = element("span", "neutts-player__detail");
    this.loadingEl.append(spinner, this.loadingTextEl);
    this.sentenceEl = element("div", "neutts-player__sentence");
    this.contentEl.append(this.loadingEl, this.sentenceEl);

    // Progress / seek
    this.progressEl = element("div", "neutts-player__progress");
    this.seekEl = element("input", "neutts-player__seek");
    this.seekEl.type = "range";
    this.seekEl.min = "0";
    this.seekEl.max = "1000";
    this.seekEl.step = "1";
    this.seekEl.value = "0";
    this.seekEl.setAttribute("aria-label", "朗读进度，拖动可跳转到指定句子");
    this.seekEl.title = "点击或拖动可跳转到指定句子（旧队列会被丢弃并重新合成）";
    const meta = element("div", "neutts-player__meta");
    this.counterEl = element("span", "neutts-player__counter");
    this.percentEl = element("span", "neutts-player__percent");
    meta.append(this.counterEl, this.percentEl);
    this.progressEl.append(this.seekEl, meta);

    // Transport
    const controls = element("div", "neutts-player__controls");
    this.primaryBtn = element("button", "neutts-btn neutts-btn--primary");
    this.primaryBtn.type = "button";
    this.primaryIconEl = element("span", "neutts-btn__icon");
    this.primaryLabelEl = element("span", "neutts-btn__label");
    this.primaryBtn.append(this.primaryIconEl, this.primaryLabelEl);
    this.primaryBtn.addEventListener("click", () => this.handlePrimary());

    this.stopBtn = element("button", "neutts-btn neutts-btn--stop");
    this.stopBtn.type = "button";
    const stopIcon = element("span", "neutts-btn__icon");
    setIcon(stopIcon, "square");
    this.stopBtn.append(stopIcon, element("span", "neutts-btn__label", "停止"));
    this.stopBtn.addEventListener("click", () => this.controller.stop());
    controls.append(this.primaryBtn, this.stopBtn);

    // Options: language, voice (filtered by language), speed
    const options = element("div", "neutts-player__options");
    this.languageSelect = this.makeSelect("neutts-player__language", "朗读语言");
    for (const language of LANGUAGES) this.languageSelect.append(new Option(languageLabel(language.id), language.id));
    this.voiceSelect = this.makeSelect("neutts-player__voice", "音色");
    this.speedSelect = this.makeSelect("neutts-player__speed", "语速");
    this.speedSelect.title = "变速不变调（WSOLA 时间拉伸）";
    for (const speed of SPEED_OPTIONS) this.speedSelect.append(new Option(formatSpeed(speed), speed.toFixed(1)));
    options.append(
      this.makeField("语言", this.languageSelect),
      this.makeField("音色", this.voiceSelect),
      this.makeField("语速", this.speedSelect),
    );

    const footer = element("div", "neutts-player__footer");
    footer.append(controls, options);
    this.root.append(header, this.contentEl, this.progressEl, footer);
    document.body.appendChild(this.root);

    this.languageSelect.addEventListener("change", () => {
      const language = this.languageSelect.value;
      if (isLanguageCode(language)) this.controller.updateOptions({ language });
    });
    this.voiceSelect.addEventListener("change", () => {
      const voice = this.voiceSelect.value;
      if (isVoiceId(voice)) this.controller.updateOptions({ voice });
    });
    this.speedSelect.addEventListener("change", () => {
      const speed = Number(this.speedSelect.value);
      if (Number.isFinite(speed)) this.controller.updateOptions({ speed });
    });

    this.seekEl.addEventListener("pointerdown", () => {
      this.seeking = true;
    });
    this.seekEl.addEventListener("input", () => {
      this.seeking = true;
      this.renderSeekPreview();
    });
    this.seekEl.addEventListener("change", () => {
      const snapshot = this.controller.getSnapshot();
      this.seeking = false;
      if (snapshot.total > 0 && (snapshot.state === "playing" || snapshot.state === "paused")) {
        const fraction = Number(this.seekEl.value) / 1000;
        const target = Math.round(fraction * (snapshot.total - 1));
        this.controller.jumpToSentence(target);
      }
      this.render(this.controller.getSnapshot());
    });
    this.seekEl.addEventListener("blur", () => {
      if (this.seeking) {
        this.seeking = false;
        this.render(this.controller.getSnapshot());
      }
    });

    this.unsubscribe = this.controller.subscribe(() => this.render(this.controller.getSnapshot()));
    this.timer = window.setInterval(() => {
      if (!this.root.hidden) this.render(this.controller.getSnapshot());
    }, 100);
  }

  private makeSelect(className: string, label: string): HTMLSelectElement {
    const select = element("select", `neutts-select ${className}`);
    select.setAttribute("aria-label", label);
    return select;
  }

  private makeField(label: string, select: HTMLSelectElement): HTMLLabelElement {
    const field = element("label", "neutts-field");
    field.append(element("span", "neutts-field__label", label), select);
    return field;
  }

  private handlePrimary(): void {
    const state = this.controller.getState();
    if (state === "playing" || state === "paused") this.controller.togglePause();
    else if (state === "ended") this.controller.replay();
    else if (state === "error") this.controller.retry();
  }

  private renderSeekPreview(): void {
    const snapshot = this.controller.getSnapshot();
    if (snapshot.total <= 0) return;
    const fraction = Number(this.seekEl.value) / 1000;
    const index = Math.min(snapshot.total - 1, Math.max(0, Math.round(fraction * (snapshot.total - 1))));
    setText(this.counterEl, `跳到第 ${index + 1} / ${snapshot.total} 句`);
    setText(this.percentEl, "松开后从此句重新合成");
    this.seekEl.style.setProperty("--neutts-progress", `${Math.round(fraction * 100)}%`);
  }

  private render(snapshot: ReaderSnapshot): void {
    const { state } = snapshot;
    this.root.hidden = state === "idle";
    if (state === "idle") {
      this.lastState = state;
      return;
    }

    this.root.dataset.state = state;
    setText(this.statusEl, STATUS_TEXT[state]);

    // Content area
    const isLoading = state === "loading" || state === "preparing";
    this.loadingEl.hidden = !isLoading;
    this.sentenceEl.hidden = isLoading;
    if (isLoading) {
      setText(this.loadingTextEl, snapshot.detail || (state === "loading" ? "正在准备朗读引擎…" : "正在准备语音…"));
    } else if (state === "error") {
      this.sentenceEl.classList.add("is-error");
      this.sentenceEl.classList.remove("is-placeholder");
      setText(this.sentenceEl, snapshot.detail || "朗读失败");
    } else if (state === "ended") {
      this.sentenceEl.classList.remove("is-error");
      this.sentenceEl.classList.remove("is-placeholder");
      setText(this.sentenceEl, snapshot.total > 0 ? `已朗读完，共 ${snapshot.total} 句。` : "朗读完成。");
    } else {
      this.sentenceEl.classList.remove("is-error");
      const waiting = !snapshot.sentence;
      this.sentenceEl.classList.toggle("is-placeholder", waiting);
      setText(this.sentenceEl, snapshot.sentence || "正在合成下一句…");
      this.sentenceEl.title = snapshot.sentence;
    }

    // Progress block
    const showProgress = snapshot.total > 0 && state !== "loading" && state !== "error";
    this.progressEl.hidden = !showProgress;
    if (showProgress) {
      const pct = Math.round(snapshot.progress * 100);
      const seekable = (state === "playing" || state === "paused") && snapshot.total > 1;
      this.seekEl.disabled = !seekable;
      if (!this.seeking) {
        const value = state === "ended" ? 1000 : Math.round(snapshot.progress * 1000);
        if (Number(this.seekEl.value) !== value) this.seekEl.value = String(value);
        this.seekEl.style.setProperty("--neutts-progress", `${Math.round(snapshot.progress * 100)}%`);
        this.counterEl.textContent =
          state === "ended"
            ? `共 ${snapshot.total} 句`
            : `第 ${Math.min(snapshot.total, snapshot.index + 1)} / ${snapshot.total} 句`;
        this.percentEl.textContent =
          state === "ended"
            ? "100%"
            : `缓存 ${Math.max(0, Math.round(snapshot.bufferedSeconds))} 秒 · ${pct}%`;
      }
      this.seekEl.setAttribute(
        "aria-valuetext",
        `第 ${Math.min(snapshot.total, snapshot.index + 1)} 句，共 ${snapshot.total} 句，${pct}%`,
      );
    }

    // Transport buttons
    const primary = this.primaryButtonFor(state);
    this.primaryBtn.disabled = primary.disabled;
    if (this.lastPrimaryIcon !== primary.icon) {
      this.lastPrimaryIcon = primary.icon;
      setIcon(this.primaryIconEl, primary.icon);
    }
    setText(this.primaryLabelEl, primary.label);
    this.stopBtn.disabled = state === "ended" || state === "error";

    // Options reflect the controller (updated on user change, settings tab, or restart).
    this.syncSelect(this.languageSelect, snapshot.options.language);
    this.syncVoiceOptions(snapshot.options.language, snapshot.options.voice);
    this.syncSelect(this.speedSelect, snapshot.options.speed.toFixed(1));

    this.lastState = state;
  }

  private primaryButtonFor(state: ReaderState): { icon: string; label: string; disabled: boolean } {
    switch (state) {
      case "playing":
        return { icon: "pause", label: "暂停", disabled: false };
      case "paused":
        return { icon: "play", label: "继续", disabled: false };
      case "ended":
        return { icon: "rotate-ccw", label: "再读一遍", disabled: false };
      case "error":
        return { icon: "rotate-ccw", label: "重试", disabled: false };
      case "loading":
      case "preparing":
      default:
        return { icon: "loader-circle", label: "准备中", disabled: true };
    }
  }

  /** Rebuilds the voice dropdown only when the language changes. */
  private syncVoiceOptions(language: LanguageCode, selected: string): void {
    if (this.voiceOptionsLanguage !== language) {
      this.voiceOptionsLanguage = language;
      this.voiceSelect.empty();
      for (const voice of voicesForLanguage(language)) {
        this.voiceSelect.append(new Option(voiceLabel(voice.id), voice.id));
      }
    }
    this.syncSelect(this.voiceSelect, selected);
  }

  private syncSelect(select: HTMLSelectElement, value: string): void {
    if (select.value !== value) select.value = value;
  }

  /** Re-renders even when the controller did not emit (used after settings changes). */
  refresh(): void {
    this.render(this.controller.getSnapshot());
  }

  /** The state most recently rendered; mainly useful for diagnostics. */
  getRenderedState(): ReaderState {
    return this.lastState;
  }

  destroy(): void {
    window.clearInterval(this.timer);
    this.unsubscribe();
    this.root.remove();
  }
}
