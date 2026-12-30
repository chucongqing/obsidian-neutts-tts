import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ReaderController } from "../src/controller";
import type { LanguageCode, ReaderOptions } from "../src/constants";
import { planSpeech } from "../src/planner";
import type { PlanResult, ReaderEngine, SynthRequest } from "../src/protocol";

class FakeBuffer {
  constructor(
    readonly length: number,
    readonly sampleRate: number,
  ) {}
  get duration(): number {
    return this.length / this.sampleRate;
  }
  copyToChannel(_source: Float32Array, _channel: number): void {}
}

class FakeSource {
  buffer: FakeBuffer | null = null;
  playbackRate = { value: 1 };
  onended: (() => void) | null = null;
  startedAt = -1;
  stopped = false;
  disconnected = false;
  connect(): void {}
  disconnect(): void {
    this.disconnected = true;
  }
  start(at: number): void {
    this.startedAt = at;
  }
  stop(): void {
    this.stopped = true;
  }
}

class FakeAudioContext {
  static last: FakeAudioContext | null = null;
  state = "running";
  currentTime = 0;
  outputLatency = 0;
  destination = {};
  sources: FakeSource[] = [];
  resume = vi.fn(async () => {
    this.state = "running";
  });
  suspend = vi.fn(async () => {
    this.state = "suspended";
  });
  close = vi.fn(async () => {
    this.state = "closed";
  });
  constructor() {
    FakeAudioContext.last = this;
  }
  createBuffer(_channels: number, length: number, sampleRate: number): FakeBuffer {
    return new FakeBuffer(length, sampleRate);
  }
  createBufferSource(): FakeSource {
    const source = new FakeSource();
    this.sources.push(source);
    return source;
  }
}

class FakeEngine implements ReaderEngine {
  jobSeq = 0;
  plans: Array<{ jobId: number; language: LanguageCode; text: string }> = [];
  synthRequests: SynthRequest[] = [];
  init = vi.fn(async (onStatus?: (label: string) => void) => {
    onStatus?.("加载朗读引擎…");
  });
  plan = vi.fn(async (text: string, language: LanguageCode): Promise<PlanResult> => {
    const pieces = planSpeech(text);
    const jobId = ++this.jobSeq;
    this.plans.push({ jobId, language, text });
    return { jobId, sentences: pieces.map((piece) => piece.text), rests: pieces.map((piece) => piece.restAfter) };
  });
  synth = vi.fn((request: SynthRequest) => {
    this.synthRequests.push(request);
  });
  cancel = vi.fn(() => {});
  dispose = vi.fn(() => {});
}

const ZH_OPTIONS: ReaderOptions = { language: "zh", voice: "mei", speed: 1 };
const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const RATE = 24_000;

function emitAudio(controller: ReaderController, jobId: number, index: number, seconds = 1): void {
  controller.handleAudio({
    jobId,
    index,
    samples: new Float32Array(Math.round(seconds * RATE)),
    sampleRate: RATE,
    tookMs: 1,
  });
}

describe("ReaderController", () => {
  let engine: FakeEngine;
  let controller: ReaderController;
  let ctx: FakeAudioContext;

  beforeEach(() => {
    vi.stubGlobal("AudioContext", FakeAudioContext);
    FakeAudioContext.last = null;
    engine = new FakeEngine();
    controller = new ReaderController({ engine, initial: ZH_OPTIONS });
    controller.startSpeech({ text: "第一句。第二句。第三句。", filePath: "note.md" });
    ctx = FakeAudioContext.last!;
  });

  afterEach(() => {
    controller.dispose();
    vi.unstubAllGlobals();
  });

  it("streams sentence by sentence with at most one request in flight", async () => {
    controller.dispose();
    engine.synthRequests = [];
    controller = new ReaderController({ engine, initial: ZH_OPTIONS });
    controller.startSpeech({ text: "第一句。第二句。第三句。", filePath: "note.md" });
    ctx = FakeAudioContext.last!;
    expect(controller.getState()).toBe("loading");
    await flush();
    expect(controller.getState()).toBe("preparing");
    expect(engine.synthRequests).toHaveLength(1);
    expect(engine.synthRequests[0]).toMatchObject({ index: 0, voice: "mei", language: "zh" });
    const jobId = engine.synthRequests[0].jobId;

    emitAudio(controller, jobId, 0);
    expect(controller.getState()).toBe("playing");
    expect(ctx.sources).toHaveLength(1);
    expect(ctx.sources[0].startedAt).toBeCloseTo(0.06, 6);
    // Scheduling sentence 0 makes room for exactly one more request (sentence 1).
    expect(engine.synthRequests.map((r) => r.index)).toEqual([0, 1]);

    emitAudio(controller, jobId, 1);
    expect(engine.synthRequests.map((r) => r.index)).toEqual([0, 1, 2]);
    emitAudio(controller, jobId, 2);
    expect(engine.synthRequests.map((r) => r.index)).toEqual([0, 1, 2]);
    ctx.sources.forEach((source, index) => expect(source.startedAt).toBeCloseTo(0.06 + index, 6));

    // Played chunks are released as soon as they end.
    ctx.currentTime = 1.1;
    ctx.sources[0].onended?.();
    expect(ctx.sources[0].disconnected).toBe(true);
    expect(ctx.sources[0].buffer).toBeNull();
    const snapshot = controller.getSnapshot();
    expect(snapshot.sentence).toBe("第二句。");
    expect(snapshot.index).toBe(1);
    expect(snapshot.total).toBe(3);
    expect(snapshot.bufferedSeconds).toBeCloseTo(1.96, 6);

    ctx.currentTime = 2.1;
    ctx.sources[1].onended?.();
    ctx.currentTime = 3.1;
    ctx.sources[2].onended?.();
    expect(controller.getState()).toBe("ended");
    expect(controller.getSnapshot().progress).toBe(1);
    expect(controller.getSnapshot().hasSession).toBe(true);
  });

  it("applies playback speed through playbackRate and restarts on option changes", async () => {
    const onOptionsChange = vi.fn();
    controller.dispose();
    controller = new ReaderController({ engine, initial: ZH_OPTIONS, onOptionsChange });
    controller.startSpeech({ text: "第一句。第二句。第三句。" });
    ctx = FakeAudioContext.last!;
    await flush();
    const jobId = engine.synthRequests.at(-1)!.jobId;
    emitAudio(controller, jobId, 0);
    ctx.currentTime = 0.5; // inside sentence 0 (0.06 .. 1.06)

    engine.cancel.mockClear();
    controller.updateOptions({ speed: 1.5 });
    expect(onOptionsChange).toHaveBeenCalledWith({ language: "zh", voice: "mei", speed: 1.5 });
    expect(engine.cancel).toHaveBeenCalled();
    expect(controller.getState()).toBe("loading");
    await flush();
    expect(engine.plans.at(-1)?.text).toBe("第一句。第二句。第三句。");
    const restarted = engine.synthRequests.at(-1)!;
    expect(restarted.index).toBe(0);
    expect(restarted.jobId).not.toBe(jobId);
    emitAudio(controller, restarted.jobId, 0);
    const source = ctx.sources.at(-1)!;
    // The buffer is time-stretched offline and scheduled at rate 1 so the pitch is unchanged.
    expect(source.playbackRate.value).toBe(1);
    expect(source.buffer?.length).toBe(Math.round(RATE / 1.5));
    // 1 s of audio at 1.5x occupies 0.667 s (plus the 0.06 s scheduling lead).
    expect(controller.getSnapshot().bufferedSeconds).toBeCloseTo(0.06 + 2 / 3, 6);

    // Switching language also switches to that language's default voice and restarts.
    controller.updateOptions({ language: "en" });
    await flush();
    expect(engine.synthRequests.at(-1)).toMatchObject({ voice: "amelia", language: "en" });
    expect(controller.getSnapshot().options).toEqual({ language: "en", voice: "amelia", speed: 1.5 });
  });

  it("pauses and resumes through the AudioContext", async () => {
    await flush();
    const jobId = engine.synthRequests[0].jobId;
    emitAudio(controller, jobId, 0);
    controller.pause();
    expect(controller.getState()).toBe("paused");
    expect(ctx.suspend).toHaveBeenCalledTimes(1);
    controller.togglePause();
    await flush();
    expect(ctx.resume).toHaveBeenCalledTimes(1);
    expect(controller.getState()).toBe("playing");
    controller.togglePause();
    expect(controller.getState()).toBe("paused");
  });

  it("stops, cancels the engine and ignores late audio", async () => {
    await flush();
    const jobId = engine.synthRequests[0].jobId;
    emitAudio(controller, jobId, 0);
    engine.cancel.mockClear();
    controller.stop();
    expect(controller.getState()).toBe("idle");
    expect(engine.cancel).toHaveBeenCalled();
    expect(ctx.sources[0].stopped).toBe(true);
    expect(ctx.sources[0].buffer).toBeNull();
    const sourcesBefore = ctx.sources.length;
    emitAudio(controller, jobId, 1);
    expect(ctx.sources).toHaveLength(sourcesBefore);
    expect(controller.getState()).toBe("idle");
  });

  it("jumps to a sentence by restarting the plan at that index", async () => {
    await flush();
    const jobId = engine.synthRequests[0].jobId;
    emitAudio(controller, jobId, 0);
    emitAudio(controller, jobId, 1);
    controller.jumpToSentence(2);
    await flush();
    expect(engine.synthRequests.at(-1)?.index).toBe(2);
    expect(controller.getSnapshot().total).toBe(3);
  });

  it("reports engine errors for the current job and ignores stale ones", async () => {
    await flush();
    const jobId = engine.synthRequests[0].jobId;
    controller.handleEngineError({ jobId: jobId + 99, message: "stale failure" });
    expect(controller.getState()).toBe("preparing");
    controller.handleEngineError({ jobId, message: "模型文件缺失" });
    expect(controller.getState()).toBe("error");
    expect(controller.getSnapshot().detail).toBe("模型文件缺失");
    // Retry starts a fresh plan and request.
    engine.synthRequests = [];
    controller.retry();
    await flush();
    expect(controller.getState()).toBe("preparing");
    expect(engine.synthRequests).toHaveLength(1);
    expect(engine.synthRequests[0].jobId).not.toBe(jobId);
  });

  it("surfaces a missing model error from init()", async () => {
    engine.init.mockRejectedValueOnce(new Error("未找到 NeuTTS 模型文件"));
    const failing = new ReaderController({ engine, initial: ZH_OPTIONS });
    failing.startSpeech({ text: "测试。" });
    await flush();
    expect(failing.getState()).toBe("error");
    expect(failing.getSnapshot().detail).toBe("未找到 NeuTTS 模型文件");
    failing.dispose();
  });

  it("keeps defaults changes for the next session instead of interrupting playback", async () => {
    await flush();
    const jobId = engine.synthRequests[0].jobId;
    emitAudio(controller, jobId, 0);
    emitAudio(controller, jobId, 1);
    emitAudio(controller, jobId, 2);
    engine.cancel.mockClear();

    controller.setDefaults({ language: "en", voice: "amelia", speed: 1.2 });
    expect(engine.cancel).not.toHaveBeenCalled();
    expect(controller.getSnapshot().options).toEqual(ZH_OPTIONS);

    ctx.currentTime = 10;
    ctx.sources[0].onended?.();
    ctx.sources[1].onended?.();
    ctx.sources[2].onended?.();
    expect(controller.getState()).toBe("ended");
    expect(controller.getSnapshot().options).toEqual({ language: "en", voice: "amelia", speed: 1.2 });

    controller.replay();
    await flush();
    expect(engine.plans.at(-1)?.language).toBe("en");
    expect(engine.synthRequests.at(-1)).toMatchObject({ voice: "amelia", language: "en" });
  });
});
