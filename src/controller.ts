import type { ReaderEngine } from "./protocol";
import type { EngineAudioEvent, EngineErrorEvent } from "./protocol";
import { shouldSynthesizeNext } from "./buffer-policy";
import { clampSpeed, resolveReaderOptions, type ReaderOptions } from "./constants";
import { timeStretch } from "./time-stretch";

export type ReaderState = "idle" | "loading" | "preparing" | "playing" | "paused" | "ended" | "error";

export interface ReaderSnapshot {
  state: ReaderState;
  /** Loading step or error message; empty while reading normally. */
  detail: string;
  /** Sentence currently being read (empty while preparing/waiting). */
  sentence: string;
  /** Zero-based sentence index within the current run's plan. */
  index: number;
  total: number;
  /** 0..1, weighted by sentence count. */
  progress: number;
  /** Seconds of synthesized audio scheduled ahead of the current playback position. */
  bufferedSeconds: number;
  options: ReaderOptions;
  filePath: string | null;
  /** True when there is a previous request that retry/replay can start. */
  hasSession: boolean;
}

export interface StartSpeechRequest {
  text: string;
  /** Sentence index in `text` to begin with. Used when resuming after an option change. */
  startIndex?: number;
  filePath?: string | null;
}

interface ScheduledChunk {
  index: number;
  source: AudioBufferSourceNode;
  startAt: number;
  endAt: number;
  /** Audible duration after applying the playback rate. */
  duration: number;
  text: string;
  counted: boolean;
}

interface Run {
  token: number;
  engineJobId: number;
  text: string;
  startIndex: number;
  filePath: string | null;
  sentences: string[];
  rests: number[];
  total: number;
  options: ReaderOptions;
  nextToRequest: number;
  nextToSchedule: number;
  finishedCount: number;
  pendingAudio: Map<number, EngineAudioEvent>;
  chunks: ScheduledChunk[];
  endAt: number;
  complete: boolean;
}

interface PendingRun {
  token: number;
  text: string;
  startIndex: number;
  filePath: string | null;
}

export interface ReaderControllerOptions {
  engine: ReaderEngine;
  initial: ReaderOptions;
  onOptionsChange?: (options: ReaderOptions) => void;
}

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function clampFraction(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function sameOptions(a: ReaderOptions, b: ReaderOptions): boolean {
  return a.language === b.language && a.voice === b.voice && a.speed === b.speed;
}

/**
 * Owns the reading session: plans text into sentences with the engine, requests sentences
 * with a small look-ahead window, schedules them gaplessly on Web Audio and exposes a UI snapshot.
 */
export class ReaderController {
  private readonly engine: ReaderEngine;
  private readonly listeners = new Set<() => void>();
  private readonly onOptionsChange?: (options: ReaderOptions) => void;

  private options: ReaderOptions;
  private defaults: ReaderOptions;
  private state: ReaderState = "idle";
  private detail = "";
  private ctx: AudioContext | null = null;
  private startSeq = 0;
  private run: Run | null = null;
  private pending: PendingRun | null = null;
  private lastRequest: StartSpeechRequest | null = null;

  constructor(config: ReaderControllerOptions) {
    this.engine = config.engine;
    this.options = { ...config.initial };
    this.defaults = { ...config.initial };
    this.onOptionsChange = config.onOptionsChange;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(): void {
    for (const listener of this.listeners) {
      try {
        listener();
      } catch (error) {
        console.error("[neutts-tts] UI listener failed", error);
      }
    }
  }

  private ensureAudioContext(): AudioContext {
    if (!this.ctx || this.ctx.state === "closed") {
      this.ctx = new AudioContext();
    }
    if (this.ctx.state === "suspended") {
      void this.ctx.resume().catch(() => {
        // The next explicit play/pause action runs inside a user gesture and retries.
      });
    }
    return this.ctx;
  }

  private releaseSource(source: AudioBufferSourceNode, stopFirst: boolean): void {
    source.onended = null;
    if (stopFirst) {
      try {
        source.stop();
      } catch {
        // Already stopped or ended.
      }
    }
    try {
      source.disconnect();
    } catch {
      // Already disconnected.
    }
    try {
      // Drop the AudioBuffer reference explicitly so played/abandoned audio can be freed.
      source.buffer = null;
    } catch {
      // Some engines refuse this after the node is done; dropping the node is enough.
    }
  }

  private stopSources(run: Run | null): void {
    if (!run) return;
    for (const chunk of run.chunks) this.releaseSource(chunk.source, true);
    run.chunks = [];
    run.pendingAudio.clear();
  }

  private teardownRun(): void {
    this.stopSources(this.run);
    this.run = null;
    this.pending = null;
  }

  private isCurrent(token: number): boolean {
    return token === this.startSeq;
  }

  /** Starts reading `request.text`, replacing any current session. */
  startSpeech(request: StartSpeechRequest): void {
    const text = request.text;
    if (!text.trim()) {
      this.teardownRun();
      this.engine.cancel();
      this.state = "error";
      this.detail = "没有可朗读的内容";
      this.emit();
      return;
    }

    const token = ++this.startSeq;
    const startIndex = Math.max(0, Math.floor(request.startIndex ?? 0));
    const filePath = request.filePath ?? null;

    this.teardownRun();
    this.engine.cancel();

    this.lastRequest = { text, startIndex, filePath };
    this.pending = { token, text, startIndex, filePath };
    // Must happen synchronously inside the caller's click/keyboard gesture so the
    // browser allows audio output even though the engine takes a moment to load.
    try {
      this.ensureAudioContext();
    } catch (error) {
      this.fail(`无法启动音频输出：${toMessage(error)}`);
      return;
    }
    this.state = "loading";
    this.detail = "准备朗读引擎…";
    this.emit();

    void this.loadAndPlay(token, text, startIndex, filePath);
  }

  private async loadAndPlay(token: number, text: string, startIndex: number, filePath: string | null): Promise<void> {
    try {
      await this.engine.init((label) => {
        if (!this.isCurrent(token)) return;
        this.detail = label;
        this.emit();
      });
      if (!this.isCurrent(token)) return;

      this.state = "preparing";
      this.detail = "正在分析文本…";
      this.emit();

      const language = this.options.language;
      const plan = await this.engine.plan(text, language);
      if (!this.isCurrent(token)) return;
      if (!plan.sentences.length) throw new Error("没有可朗读的内容");

      const start = Math.min(Math.max(0, startIndex), plan.sentences.length - 1);
      this.lastRequest = { text, startIndex: start, filePath };
      const run: Run = {
        token,
        engineJobId: plan.jobId,
        text,
        startIndex: start,
        filePath,
        sentences: plan.sentences,
        rests: plan.rests,
        total: plan.sentences.length,
        options: { ...this.options },
        nextToRequest: start,
        nextToSchedule: start,
        finishedCount: 0,
        pendingAudio: new Map(),
        chunks: [],
        endAt: 0,
        complete: false,
      };
      this.pending = null;
      this.run = run;
      this.detail = "正在合成语音…";
      this.emit();
      this.requestMore(run);
    } catch (error) {
      if (!this.isCurrent(token)) return;
      this.fail(toMessage(error));
    }
  }

  /** Seconds of scheduled but not yet heard audio. */
  private bufferedAheadSeconds(run: Run): number {
    const ctx = this.ctx;
    if (!ctx || run.endAt <= 0) return 0;
    const now = ctx.currentTime - (ctx.outputLatency || 0);
    return Math.max(0, run.endAt - now);
  }

  /**
   * Pull-based streaming: keep at most one sentence in flight and only ask for the next
   * one while the buffered-ahead window (20–40 s) needs it.
   */
  private requestMore(run: Run): void {
    if (this.run !== run || run.complete) return;
    const remaining = run.total - run.nextToRequest;
    const inFlight = run.nextToRequest - run.nextToSchedule;
    const nextSentence = run.sentences[run.nextToRequest] ?? "";
    const shouldRequest = shouldSynthesizeNext({
      bufferedSeconds: this.bufferedAheadSeconds(run),
      inFlight,
      remainingSentences: remaining,
      nextSentenceText: nextSentence,
      speed: run.options.speed,
      nextRestSeconds: run.rests[run.nextToRequest] ?? 0,
    });
    if (!shouldRequest) return;
    const index = run.nextToRequest++;
    this.engine.synth({
      jobId: run.engineJobId,
      index,
      voice: run.options.voice,
      language: run.options.language,
    });
  }

  /** Called by the engine for every synthesized sentence (from any job). */
  handleAudio(event: EngineAudioEvent): void {
    const run = this.run;
    if (!run || run.complete || event.jobId !== run.engineJobId) return;
    if (event.index < run.nextToSchedule || run.pendingAudio.has(event.index)) return;
    run.pendingAudio.set(event.index, event);
    try {
      this.schedulePending(run);
    } catch (error) {
      this.fail(`播放音频失败：${toMessage(error)}`);
    }
  }

  private schedulePending(run: Run): void {
    if (this.run !== run) return;
    const ctx = this.ctx ?? this.ensureAudioContext();
    const speed = run.options.speed;
    let stateChanged = false;

    while (run.pendingAudio.has(run.nextToSchedule)) {
      const event = run.pendingAudio.get(run.nextToSchedule)!;
      run.pendingAudio.delete(run.nextToSchedule);
      const index = run.nextToSchedule++;

      if (!event.samples || event.samples.length === 0) {
        // Degenerate/empty audio: count it as done so the queue never stalls.
        run.finishedCount++;
        continue;
      }

      // Stretch the sentence offline (WSOLA) instead of changing playbackRate, so the speed
      // setting changes tempo only and the voice keeps its original pitch.
      const samples = speed === 1 ? event.samples : timeStretch(event.samples, speed, event.sampleRate);
      const buffer = ctx.createBuffer(1, samples.length, event.sampleRate);
      buffer.copyToChannel(samples, 0);
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.playbackRate.value = 1;
      source.connect(ctx.destination);

      const startAt = Math.max(ctx.currentTime + 0.06, run.endAt);
      const duration = buffer.duration;
      const endAt = startAt + duration;
      run.endAt = endAt;

      const chunk: ScheduledChunk = {
        index,
        source,
        startAt,
        endAt,
        duration,
        text: run.sentences[index] ?? "",
        counted: false,
      };
      run.chunks.push(chunk);
      source.onended = () => this.handleChunkEnded(run, chunk);
      source.start(startAt);

      if (this.state === "preparing") {
        this.state = "playing";
        this.detail = "";
        stateChanged = true;
      }
    }

    if (run.finishedCount >= run.total - run.startIndex) {
      this.completeRun(run);
      return;
    }
    this.requestMore(run);
    if (stateChanged) this.emit();
  }

  private handleChunkEnded(run: Run, chunk: ScheduledChunk): void {
    if (this.run !== run || chunk.counted) return;
    chunk.counted = true;
    const position = run.chunks.indexOf(chunk);
    if (position !== -1) run.chunks.splice(position, 1);
    // Played audio is released immediately: disconnect the node, clear its buffer and
    // drop the chunk from run.chunks so the AudioBuffer can be garbage-collected.
    this.releaseSource(chunk.source, false);
    run.finishedCount++;

    if (run.finishedCount >= run.total - run.startIndex) {
      this.completeRun(run);
      return;
    }
    this.requestMore(run);
  }

  private completeRun(run: Run): void {
    if (this.run !== run || run.complete) return;
    run.complete = true;
    run.pendingAudio.clear();
    this.state = "ended";
    this.detail = "";
    this.options = { ...this.defaults };
    this.emit();
  }

  private fail(message: string): void {
    this.teardownRun();
    this.engine.cancel();
    this.state = "error";
    this.detail = message || "未知错误";
    this.emit();
  }

  /** Called by the engine for asynchronous synthesis errors. */
  handleEngineError(event: EngineErrorEvent): void {
    if (this.state === "idle" || this.state === "ended" || this.state === "error") return;
    if (event.jobId !== undefined) {
      const run = this.run;
      if (!run || event.jobId !== run.engineJobId) return; // stale job
    }
    this.fail(event.message);
  }

  pause(): void {
    if (this.state !== "playing" || !this.ctx) return;
    this.state = "paused";
    this.emit();
    void this.ctx.suspend().catch((error: unknown) => {
      if (this.state === "paused") this.fail(toMessage(error));
    });
  }

  resume(): void {
    if (this.state !== "paused" || !this.ctx) return;
    const ctx = this.ctx;
    void ctx
      .resume()
      .then(() => {
        if (this.state === "paused" && this.ctx === ctx) {
          this.state = "playing";
          this.emit();
        }
      })
      .catch((error: unknown) => {
        if (this.state === "paused") this.fail(toMessage(error));
      });
  }

  togglePause(): void {
    if (this.state === "playing") this.pause();
    else if (this.state === "paused") this.resume();
  }

  stop(): void {
    this.startSeq++;
    this.teardownRun();
    this.engine.cancel();
    this.state = "idle";
    this.detail = "";
    this.options = { ...this.defaults };
    this.emit();
  }

  replay(): void {
    if (!this.lastRequest) return;
    this.startSpeech(this.lastRequest);
  }

  retry(): void {
    if (!this.lastRequest) return;
    this.startSpeech(this.lastRequest);
  }

  /**
   * Jumps to a sentence in the current article. The old queue is discarded immediately
   * (scheduled sources stopped, buffers released, synthesis aborted) and synthesis
   * restarts from the target sentence.
   */
  jumpToSentence(index: number): void {
    const run = this.run;
    if (!run) return;
    if (this.state !== "preparing" && this.state !== "playing" && this.state !== "paused") return;
    const target = Math.min(Math.max(0, Math.floor(index)), Math.max(0, run.total - 1));
    this.startSpeech({ text: run.text, startIndex: target, filePath: run.filePath });
  }

  /** Updates language/voice/speed. While a session is active it restarts at the current sentence. */
  updateOptions(patch: Partial<ReaderOptions>): void {
    const next = resolveReaderOptions(this.options, patch);
    if (sameOptions(next, this.options)) return;

    this.options = next;
    this.defaults = { ...next };
    this.onOptionsChange?.({ ...next });

    if (this.isSessionActive()) {
      const request = this.restartRequest();
      if (request) this.startSpeech(request);
      else this.emit();
    } else {
      this.emit();
    }
  }

  /** Syncs defaults from the settings tab without restarting an active session. */
  setDefaults(options: ReaderOptions): void {
    const next = resolveReaderOptions(this.defaults, {
      language: options.language,
      voice: options.voice,
      speed: clampSpeed(options.speed),
    });
    this.defaults = next;
    if (this.isSessionActive()) return; // a running session keeps its own settings
    if (sameOptions(this.options, next)) return;
    this.options = { ...next };
    this.emit();
  }

  private isSessionActive(): boolean {
    return (
      this.state === "loading" ||
      this.state === "preparing" ||
      this.state === "playing" ||
      this.state === "paused"
    );
  }

  private restartRequest(): StartSpeechRequest | null {
    if (this.run) {
      return {
        text: this.run.text,
        startIndex: this.currentSentenceIndex(),
        filePath: this.run.filePath,
      };
    }
    if (this.pending) {
      return {
        text: this.pending.text,
        startIndex: this.pending.startIndex,
        filePath: this.pending.filePath,
      };
    }
    return null;
  }

  /** Index of the sentence currently being heard (or the next one while waiting). */
  currentSentenceIndex(): number {
    const run = this.run;
    if (!run) return this.pending?.startIndex ?? 0;
    if (this.state === "ended") return run.total;
    const active = this.activeChunk(run);
    if (active) return active.chunk.index;
    return Math.min(run.startIndex + run.finishedCount, Math.max(0, run.total - 1));
  }

  private activeChunk(run: Run): { chunk: ScheduledChunk; fraction: number; upcoming: boolean } | null {
    const ctx = this.ctx;
    if (!ctx) return null;
    const latency = ctx.outputLatency || 0;
    const now = ctx.currentTime - latency;
    for (const chunk of run.chunks) {
      if (now < chunk.startAt) return { chunk, fraction: 0, upcoming: true };
      if (now >= chunk.startAt && now < chunk.endAt) {
        const fraction = chunk.duration > 0 ? clampFraction((now - chunk.startAt) / chunk.duration) : 1;
        return { chunk, fraction, upcoming: false };
      }
    }
    return null;
  }

  getSnapshot(): ReaderSnapshot {
    const base = {
      options: { ...this.options },
      filePath: this.run?.filePath ?? this.pending?.filePath ?? this.lastRequest?.filePath ?? null,
      hasSession: this.lastRequest !== null,
      detail: this.detail,
      bufferedSeconds: 0,
    };

    if (this.state === "idle") {
      return { ...base, state: this.state, sentence: "", index: 0, total: 0, progress: 0 };
    }
    if (this.state === "loading" || this.state === "error") {
      return {
        ...base,
        state: this.state,
        sentence: "",
        index: this.pending?.startIndex ?? 0,
        total: 0,
        progress: 0,
      };
    }

    const run = this.run;
    if (!run) {
      return { ...base, state: this.state, sentence: "", index: 0, total: 0, progress: 0 };
    }
    if (this.state === "ended") {
      return { ...base, state: this.state, sentence: "", index: run.total, total: run.total, progress: 1 };
    }

    const bufferedSeconds = this.bufferedAheadSeconds(run);
    const active = this.activeChunk(run);
    if (active) {
      const index = active.chunk.index;
      return {
        ...base,
        state: this.state,
        sentence: active.chunk.text,
        index,
        total: run.total,
        progress: clampFraction((index + (active.upcoming ? 0 : active.fraction)) / run.total),
        bufferedSeconds,
      };
    }

    const nextIndex = Math.min(run.startIndex + run.finishedCount, Math.max(0, run.total - 1));
    return {
      ...base,
      state: this.state,
      sentence: "",
      index: nextIndex,
      total: run.total,
      progress: clampFraction((run.startIndex + run.finishedCount) / run.total),
      bufferedSeconds,
    };
  }

  /** File path of the session in progress (loading, playing, paused, ended/error). */
  getFilePath(): string | null {
    return this.run?.filePath ?? this.pending?.filePath ?? this.lastRequest?.filePath ?? null;
  }

  getState(): ReaderState {
    return this.state;
  }

  dispose(): void {
    this.startSeq++;
    this.teardownRun();
    this.engine.dispose();
    if (this.ctx) {
      const ctx = this.ctx;
      this.ctx = null;
      void ctx.close().catch(() => {
        // Already closed.
      });
    }
    this.listeners.clear();
    this.state = "idle";
    this.detail = "";
  }
}
