import {
  MOSS_DOWNSTREAM_SAMPLE_RATE,
  decodePcmS16LEToFloat32
} from "./moss-live-protocol.js";

export const DEFAULT_AUDIO_LEAD_TIME_SEC = 0.03;

export interface AudioBufferLike {
  readonly duration: number;
  readonly length: number;
  readonly sampleRate: number;
  getChannelData(channel: number): Float32Array;
}

export interface AudioBufferSourceNodeLike {
  buffer: AudioBufferLike | null;
  readonly playbackRate?: { value: number };
  onended: (() => void) | null;
  connect(destination: unknown): void;
  disconnect(): void;
  start(when?: number): void;
  stop(): void;
}

export interface AudioGainNodeLike {
  readonly gain: { value: number };
  connect(destination: unknown): void;
  disconnect(): void;
}

export interface AudioContextLike {
  readonly currentTime: number;
  readonly state?: string;
  readonly destination: unknown;
  resume?(): Promise<void>;
  close?(): Promise<void>;
  createBuffer(numberOfChannels: number, length: number, sampleRate: number): AudioBufferLike;
  createBufferSource(): AudioBufferSourceNodeLike;
  createGain(): AudioGainNodeLike;
}

interface PendingAudioContextItem {
  chunkId: string;
  runId: string;
  turnId: string;
  discard: boolean;
}

interface ActiveSourceEntry {
  source: AudioBufferSourceNodeLike;
  startAt: number;
  sampleCount: number;
  playbackRate: number;
}

interface PendingPlaybackChunk {
  context: PendingAudioContextItem;
  samples: Float32Array;
  isCurrent: () => boolean;
}

interface TurnPlaybackTracker {
  runId: string;
  turnId: string;
  inFlightChunks: number;
  audioDoneReceived: boolean;
  responseEnded: boolean;
  completedSent: boolean;
  stopped: boolean;
  stoppedSent: boolean;
  playedSamples: number;
  claimedChunkIds: Set<string>;
  activeSources: Set<ActiveSourceEntry>;
}

export interface MossAudioPlayerOptions {
  sampleRate?: number;
  volume?: number;
  speed?: number;
  leadTimeSec?: number;
  enablePlaybackReceipts?: boolean;
  createAudioContext?: () => AudioContextLike | null;
  onSendJson?: (payload: unknown) => void;
  onTurnFinished: (runId: string, turnId: string) => void;
  onStateChange: () => void;
}

function clampVolume(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 1;
}

function clampPlaybackRate(value: number): number {
  return Number.isFinite(value) && value > 0 ? Math.max(0.25, Math.min(4, value)) : 1;
}

function isAudioContextCtor(
  value: unknown
): value is new (opts?: AudioContextOptions) => AudioContext {
  return typeof value === "function";
}

function wrapBrowserAudioContext(ctx: AudioContext): AudioContextLike {
  const nodeMap = new WeakMap<object, AudioNode>();
  const unwrapDestination = (destination: unknown): AudioNode => {
    if (typeof destination === "object" && destination !== null) {
      const mapped = nodeMap.get(destination);
      if (mapped) return mapped;
    }
    if (destination instanceof AudioNode) {
      return destination;
    }
    throw new TypeError("Invalid WebAudio destination node");
  };
  return {
    get currentTime() {
      return ctx.currentTime;
    },
    get state() {
      return ctx.state;
    },
    destination: ctx.destination,
    resume: () => ctx.resume(),
    close: () => ctx.close(),
    createBuffer: (channels, length, sampleRate) => ctx.createBuffer(channels, length, sampleRate),
    createBufferSource(): AudioBufferSourceNodeLike {
      const source = ctx.createBufferSource();
      let onendedHandler: (() => void) | null = null;
      const wrapper: AudioBufferSourceNodeLike = {
        get buffer() {
          return source.buffer;
        },
        set buffer(next) {
          source.buffer = next instanceof AudioBuffer ? next : null;
        },
        playbackRate: source.playbackRate,
        get onended() {
          return onendedHandler;
        },
        set onended(handler) {
          onendedHandler = handler;
          source.onended = handler ? () => handler() : null;
        },
        connect(destination: unknown): void {
          source.connect(unwrapDestination(destination));
        },
        disconnect(): void {
          source.disconnect();
        },
        start(when?: number): void {
          source.start(when);
        },
        stop(): void {
          source.stop();
        }
      };
      nodeMap.set(wrapper, source);
      return wrapper;
    },
    createGain(): AudioGainNodeLike {
      const gainNode = ctx.createGain();
      const wrapper: AudioGainNodeLike = {
        gain: gainNode.gain,
        connect(destination: unknown): void {
          gainNode.connect(unwrapDestination(destination));
        },
        disconnect(): void {
          gainNode.disconnect();
        }
      };
      nodeMap.set(wrapper, gainNode);
      return wrapper;
    }
  };
}

function createBrowserAudioContext(sampleRate: number = MOSS_DOWNSTREAM_SAMPLE_RATE): AudioContextLike | null {
  const rawCtor: unknown =
    typeof AudioContext === "function"
      ? AudioContext
      : Reflect.get(globalThis, "webkitAudioContext");
  if (!isAudioContextCtor(rawCtor)) return null;
  try {
    return wrapBrowserAudioContext(new rawCtor({ sampleRate }));
  } catch {
    try {
      return wrapBrowserAudioContext(new rawCtor());
    } catch {
      return null;
    }
  }
}

interface ActiveAudioGraph {
  ctx: AudioContextLike;
  outputGain: AudioGainNodeLike;
}

export class MossAudioPlayer {
  private audioGraph: ActiveAudioGraph | null = null;
  private volume: number;
  private nextPlayTime = 0;
  private resumeInFlight: Promise<void> | null = null;
  private readonly pendingAudioContexts: PendingAudioContextItem[] = [];
  private readonly pendingAudioFrames: ArrayBufferLike[] = [];
  private readonly pendingChunks: PendingPlaybackChunk[] = [];
  private readonly turnPlaybacks = new Map<string, TurnPlaybackTracker>();
  private readonly options: MossAudioPlayerOptions;
  private readonly sampleRate: number;
  private readonly leadTimeSec: number;
  private readonly enablePlaybackReceipts: boolean;
  private playbackRate: number = 1;

  constructor(options: MossAudioPlayerOptions) {
    this.options = options;
    const rawRate = options.sampleRate;
    this.sampleRate =
      typeof rawRate === "number" && Number.isFinite(rawRate) && rawRate > 0
        ? rawRate
        : MOSS_DOWNSTREAM_SAMPLE_RATE;
    const rawLeadTime = options.leadTimeSec;
    this.leadTimeSec =
      typeof rawLeadTime === "number" && Number.isFinite(rawLeadTime) && rawLeadTime >= 0
        ? rawLeadTime
        : DEFAULT_AUDIO_LEAD_TIME_SEC;
    this.volume = clampVolume(options.volume ?? 1);
    this.playbackRate = clampPlaybackRate(options.speed ?? 1);
    this.enablePlaybackReceipts = options.enablePlaybackReceipts !== false;
  }

  setVolume(volume: number): void {
    this.volume = clampVolume(volume);
    if (this.audioGraph) this.audioGraph.outputGain.gain.value = this.volume;
  }

  setPlaybackRate(speed: number): void {
    this.playbackRate = clampPlaybackRate(speed);
  }

  getPlaybackRate(): number {
    return this.playbackRate;
  }

  private ensureAudioGraph(): ActiveAudioGraph | null {
    if (!this.audioGraph) {
      const ctx = this.options.createAudioContext
        ? this.options.createAudioContext()
        : createBrowserAudioContext(this.sampleRate);
      if (ctx) {
        const outputGain = ctx.createGain();
        outputGain.gain.value = this.volume;
        outputGain.connect(ctx.destination);
        this.audioGraph = { ctx, outputGain };
      }
    }
    if (this.audioGraph && typeof this.audioGraph.ctx.state === "string" && this.audioGraph.ctx.state !== "running") {
      this.ensureAudioContextResumed(this.audioGraph.ctx);
    }
    return this.audioGraph;
  }

  private ensureAudioContextResumed(audioCtx: AudioContextLike): void {
    if (this.resumeInFlight || audioCtx.state === "closed" || typeof audioCtx.resume !== "function") {
      return;
    }
    let resumePromise: Promise<void>;
    try {
      resumePromise = Promise.resolve(audioCtx.resume());
    } catch {
      this.discardPendingChunksOnResumeFailure();
      return;
    }
    const trackedPromise = resumePromise.then(
      () => {
        if (this.resumeInFlight === trackedPromise) {
          this.resumeInFlight = null;
        }
        if (this.audioGraph?.ctx !== audioCtx) {
          return;
        }
        if (typeof audioCtx.state === "string" && audioCtx.state !== "running") {
          this.discardPendingChunksOnResumeFailure();
          return;
        }
        this.flushPendingChunks();
      },
      () => {
        if (this.resumeInFlight === trackedPromise) {
          this.resumeInFlight = null;
        }
        if (this.audioGraph?.ctx !== audioCtx) {
          return;
        }
        this.discardPendingChunksOnResumeFailure();
      }
    );
    this.resumeInFlight = trackedPromise;
  }

  private discardPendingChunksOnResumeFailure(): void {
    if (this.pendingChunks.length === 0) return;
    while (this.pendingChunks.length > 0) {
      const item = this.pendingChunks.shift();
      if (!item) break;
      const tracker = this.turnPlaybacks.get(this.getTurnKey(item.context.runId, item.context.turnId));
      if (!tracker || tracker.stopped || item.context.discard) continue;
      tracker.inFlightChunks = Math.max(0, tracker.inFlightChunks - 1);
      this.sendTurnCompletedIfReady(tracker);
    }
    this.options.onStateChange();
  }

  private flushPendingChunks(): void {
    const graph = this.audioGraph;
    if (!graph || (typeof graph.ctx.state === "string" && graph.ctx.state !== "running")) {
      return;
    }
    while (this.pendingChunks.length > 0) {
      if (this.audioGraph !== graph) return;
      if (typeof graph.ctx.state === "string" && graph.ctx.state !== "running") {
        this.ensureAudioContextResumed(graph.ctx);
        return;
      }
      const item = this.pendingChunks.shift();
      if (!item) break;
      const tracker = this.getOrCreateTurnTracker(item.context.runId, item.context.turnId);
      if (item.context.discard || tracker.stopped) {
        continue;
      }
      if (!item.isCurrent()) {
        tracker.inFlightChunks = Math.max(0, tracker.inFlightChunks - 1);
        this.sendTurnCompletedIfReady(tracker);
        this.options.onStateChange();
        continue;
      }
      this.scheduleDecodedChunk(item.context, item.samples, graph, item.isCurrent);
    }
  }

  private getTurnKey(runId: string, turnId: string): string {
    return `${runId}:${turnId}`;
  }

  private getOrCreateTurnTracker(runId: string, turnId: string): TurnPlaybackTracker {
    const key = this.getTurnKey(runId, turnId);
    let tracker = this.turnPlaybacks.get(key);
    if (!tracker) {
      tracker = {
        runId,
        turnId,
        inFlightChunks: 0,
        audioDoneReceived: false,
        responseEnded: false,
        completedSent: false,
        stopped: false,
        stoppedSent: false,
        playedSamples: 0,
        claimedChunkIds: new Set(),
        activeSources: new Set()
      };
      this.turnPlaybacks.set(key, tracker);
    }
    return tracker;
  }

  isPlaying(): boolean {
    if (
      this.pendingAudioContexts.some((item) => !item.discard) ||
      this.pendingAudioFrames.length > 0 ||
      this.pendingChunks.length > 0
    ) {
      return true;
    }
    for (const tracker of this.turnPlaybacks.values()) {
      if (tracker.stopped || tracker.completedSent) continue;
      if (tracker.activeSources.size > 0 || tracker.inFlightChunks > 0) {
        return true;
      }
    }
    return false;
  }

  canActivateTurn(runId: string, turnId: string): boolean {
    const tracker = this.getOrCreateTurnTracker(runId, turnId);
    return !tracker.stopped && !tracker.audioDoneReceived && !tracker.responseEnded;
  }

  markResponseEnded(runId: string, turnId: string): void {
    this.getOrCreateTurnTracker(runId, turnId).responseEnded = true;
  }

  enqueueAudioChunk(
    chunkId: string,
    runId: string,
    turnId: string,
    pcmBuffer: ArrayBufferLike,
    isCurrent: () => boolean
  ): boolean {
    const tracker = this.getOrCreateTurnTracker(runId, turnId);
    const duplicate = Boolean(chunkId && tracker.claimedChunkIds.has(chunkId));
    const discard = tracker.stopped || tracker.audioDoneReceived || tracker.responseEnded || duplicate;
    if (chunkId && !duplicate) {
      tracker.claimedChunkIds.add(chunkId);
    }
    if (discard) {
      return false;
    }
    tracker.inFlightChunks += 1;
    this.playAudioChunk(
      {
        chunkId,
        runId,
        turnId,
        discard: false
      },
      pcmBuffer,
      isCurrent
    );
    return true;
  }

  enqueueAudioContext(
    chunkId: string,
    runId: string,
    turnId: string,
    isCurrent: () => boolean
  ): boolean {
    const tracker = this.getOrCreateTurnTracker(runId, turnId);
    const duplicate = Boolean(chunkId && tracker.claimedChunkIds.has(chunkId));
    const discard = tracker.stopped || tracker.audioDoneReceived || tracker.responseEnded || duplicate;
    if (chunkId && !duplicate) {
      tracker.claimedChunkIds.add(chunkId);
    }
    if (!discard) {
      tracker.inFlightChunks += 1;
    }
    this.pendingAudioContexts.push({
      chunkId,
      runId,
      turnId,
      discard
    });
    this.drainPendingAudio(isCurrent);
    return !discard;
  }

  enqueueAudioFrame(pcmBuffer: ArrayBufferLike, isCurrent: () => boolean): void {
    this.pendingAudioFrames.push(pcmBuffer);
    this.drainPendingAudio(isCurrent);
  }

  handleAudioDone(runId: string, turnId: string): boolean {
    const tracker = this.getOrCreateTurnTracker(runId, turnId);
    if (tracker.stopped) return false;
    tracker.audioDoneReceived = true;
    this.options.onTurnFinished(runId, turnId);
    this.sendTurnCompletedIfReady(tracker);
    return true;
  }

  handleAudioStop(runId: string, turnId: string): void {
    const tracker = this.getOrCreateTurnTracker(runId, turnId);
    if (tracker.stoppedSent) return;
    this.stopTurn(runId, turnId);
    tracker.stoppedSent = true;
    const playedAudioMs = Math.round((tracker.playedSamples / this.sampleRate) * 1000);
    if (this.enablePlaybackReceipts) {
      this.options.onSendJson?.({
        action: "playback.stopped",
        run_id: runId,
        turn_id: turnId,
        played_audio_ms: playedAudioMs
      });
    }
  }

  stopTurn(runId: string, turnId: string): void {
    const tracker = this.getOrCreateTurnTracker(runId, turnId);
    for (const context of this.pendingAudioContexts) {
      if (context.runId === runId && context.turnId === turnId) context.discard = true;
    }
    for (let i = this.pendingChunks.length - 1; i >= 0; i--) {
      const pending = this.pendingChunks[i];
      if (pending && pending.context.runId === runId && pending.context.turnId === turnId) {
        pending.context.discard = true;
        this.pendingChunks.splice(i, 1);
      }
    }

    const now = this.audioGraph ? this.audioGraph.ctx.currentTime : 0;
    for (const entry of tracker.activeSources) {
      entry.source.onended = null;
      if (now > entry.startAt) {
        const elapsedSec = Math.max(0, now - entry.startAt);
        tracker.playedSamples += Math.min(
          entry.sampleCount,
          Math.round(elapsedSec * this.sampleRate * entry.playbackRate)
        );
      }
      try {
        entry.source.stop();
      } catch {}
      try {
        entry.source.disconnect();
      } catch {}
    }
    tracker.activeSources.clear();
    tracker.inFlightChunks = 0;
    tracker.completedSent = true;
    this.options.onStateChange();
    tracker.stopped = true;

    let maxRemainingEnd = 0;
    let hasOtherActiveSources = false;
    for (const other of this.turnPlaybacks.values()) {
      for (const entry of other.activeSources) {
        hasOtherActiveSources = true;
        maxRemainingEnd = Math.max(
          maxRemainingEnd,
          entry.startAt + entry.sampleCount / (this.sampleRate * entry.playbackRate)
        );
      }
    }
    this.nextPlayTime = hasOtherActiveSources ? Math.max(now, maxRemainingEnd) : 0;
    this.options.onTurnFinished(runId, turnId);
  }

  interruptActiveTurns(): Array<{ runId: string; turnId: string }> {
    for (const context of this.pendingAudioContexts) {
      context.discard = true;
    }
    this.pendingChunks.length = 0;

    const interrupted: Array<{ runId: string; turnId: string }> = [];
    for (const tracker of [...this.turnPlaybacks.values()]) {
      if (!tracker.stopped && !tracker.completedSent) {
        this.stopTurn(tracker.runId, tracker.turnId);
        tracker.stoppedSent = true;
        const playedAudioMs = Math.round((tracker.playedSamples / this.sampleRate) * 1000);
        if (this.enablePlaybackReceipts) {
          this.options.onSendJson?.({
            action: "playback.stopped",
            run_id: tracker.runId,
            turn_id: tracker.turnId,
            played_audio_ms: playedAudioMs
          });
        }
        interrupted.push({ runId: tracker.runId, turnId: tracker.turnId });
      }
    }
    this.nextPlayTime = 0;
    this.options.onStateChange();
    return interrupted;
  }

  stopAll(): void {
    this.pendingAudioContexts.length = 0;
    this.pendingAudioFrames.length = 0;
    this.pendingChunks.length = 0;
    for (const tracker of [...this.turnPlaybacks.values()]) {
      this.stopTurn(tracker.runId, tracker.turnId);
    }
    this.nextPlayTime = 0;
    this.options.onStateChange();
  }

  reset(): void {
    this.stopAll();
    this.turnPlaybacks.clear();
    this.nextPlayTime = 0;
    this.resumeInFlight = null;
    if (this.audioGraph) {
      const { ctx, outputGain } = this.audioGraph;
      this.audioGraph = null;
      outputGain.disconnect();
      void ctx.close?.().catch(() => {});
    }
  }

  private sendTurnCompletedIfReady(tracker: TurnPlaybackTracker): void {
    if (
      tracker.stopped ||
      !tracker.audioDoneReceived ||
      tracker.inFlightChunks !== 0 ||
      tracker.completedSent
    ) {
      return;
    }
    tracker.completedSent = true;
    this.options.onStateChange();
    if (this.enablePlaybackReceipts) {
      this.options.onSendJson?.({
        action: "playback.completed",
        run_id: tracker.runId,
        turn_id: tracker.turnId
      });
    }
  }

  private sendChunkCompleted(context: PendingAudioContextItem, tracker: TurnPlaybackTracker): void {
    if (this.enablePlaybackReceipts && context.chunkId) {
      this.options.onSendJson?.({
        action: "playback.chunk.completed",
        chunk_id: context.chunkId,
        run_id: context.runId,
        turn_id: context.turnId
      });
    }
    this.sendTurnCompletedIfReady(tracker);
  }

  private drainPendingAudio(isCurrent: () => boolean): void {
    while (this.pendingAudioContexts.length > 0 && this.pendingAudioFrames.length > 0) {
      const context = this.pendingAudioContexts.shift();
      const pcmBuffer = this.pendingAudioFrames.shift();
      if (!context || !pcmBuffer) break;
      this.playAudioChunk(context, pcmBuffer, isCurrent);
    }
  }

  private playAudioChunk(
    context: PendingAudioContextItem,
    pcmBuffer: ArrayBufferLike,
    isCurrent: () => boolean
  ): void {
    const tracker = this.getOrCreateTurnTracker(context.runId, context.turnId);
    if (context.discard || tracker.stopped) return;

    const samples = decodePcmS16LEToFloat32(pcmBuffer);
    const graph = samples.length > 0 ? this.ensureAudioGraph() : null;
    if (samples.length === 0 || !graph) {
      tracker.inFlightChunks = Math.max(0, tracker.inFlightChunks - 1);
      this.sendChunkCompleted(context, tracker);
      this.options.onStateChange();
      return;
    }

    if (typeof graph.ctx.state === "string" && graph.ctx.state !== "running") {
      if (graph.ctx.state === "closed" || typeof graph.ctx.resume !== "function") {
        tracker.inFlightChunks = Math.max(0, tracker.inFlightChunks - 1);
        this.sendTurnCompletedIfReady(tracker);
        this.options.onStateChange();
        return;
      }
      this.pendingChunks.push({ context, samples, isCurrent });
      this.options.onStateChange();
      this.ensureAudioContextResumed(graph.ctx);
      return;
    }

    if (this.pendingChunks.length > 0) {
      this.flushPendingChunks();
    }

    this.scheduleDecodedChunk(context, samples, graph, isCurrent);
  }

  private scheduleDecodedChunk(
    context: PendingAudioContextItem,
    samples: Float32Array,
    graph: ActiveAudioGraph,
    isCurrent: () => boolean
  ): void {
    const tracker = this.getOrCreateTurnTracker(context.runId, context.turnId);
    if (context.discard || tracker.stopped) return;

    const { ctx: audioCtx, outputGain } = graph;
    const audioBuffer = audioCtx.createBuffer(1, samples.length, this.sampleRate);
    audioBuffer.getChannelData(0).set(samples);

    const source = audioCtx.createBufferSource();
    source.buffer = audioBuffer;
    const rate = this.playbackRate;
    if (source.playbackRate) {
      source.playbackRate.value = rate;
    }
    source.connect(outputGain);

    const startAt =
      this.nextPlayTime <= audioCtx.currentTime
        ? audioCtx.currentTime + this.leadTimeSec
        : this.nextPlayTime;
    const durationSec = samples.length / (this.sampleRate * rate);
    this.nextPlayTime = startAt + durationSec;

    const entry: ActiveSourceEntry = {
      source,
      startAt,
      sampleCount: samples.length,
      playbackRate: rate
    };
    tracker.activeSources.add(entry);
    this.options.onStateChange();

    source.onended = () => {
      if (!isCurrent()) return;
      if (!tracker.activeSources.has(entry)) return;
      tracker.activeSources.delete(entry);
      tracker.inFlightChunks = Math.max(0, tracker.inFlightChunks - 1);
      tracker.playedSamples += entry.sampleCount;
      try {
        source.disconnect();
      } catch {}
      this.sendChunkCompleted(context, tracker);
      this.options.onStateChange();
    };

    source.start(startAt);
  }
}
