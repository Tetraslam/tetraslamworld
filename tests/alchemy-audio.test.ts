import { afterEach, describe, expect, test, vi } from "vitest";
import {
  AlchemyAudioFoley,
  type AlchemyAudioFoleyOptions,
  clearNoiseBufferCache,
  createOneShotPool,
  DEFAULT_PINK_SEED,
  DEFAULT_WHITE_SEED,
  generateNoiseBuffers,
  mulberry32,
  NOISE_BED_CONFIGS,
  NOISE_CROSSFADE_SECONDS,
  NOISE_LOOP_SECONDS,
  NOISE_PEAK_LIMIT,
  NOISE_TARGET_RMS,
  NOISE_WARMUP_SECONDS,
  ONE_SHOT_MAX_VOICES,
  ONE_SHOT_SPECS,
  type OneShotKind,
  type StorageLike,
} from "../src/lib/alchemy/audio-foley";

// ---------------------------------------------------------------------------
// Fake WebAudio surface
// ---------------------------------------------------------------------------

type ParamEvent =
  | { type: "setValueAtTime"; value: number; time: number }
  | { type: "linearRampToValueAtTime"; value: number; time: number }
  | { type: "exponentialRampToValueAtTime"; value: number; time: number }
  | {
      type: "setTargetAtTime";
      target: number;
      startTime: number;
      timeConstant: number;
    }
  | { type: "cancelScheduledValues"; time: number }
  | { type: "cancelAndHoldAtTime"; time: number };

class FakeAudioParam {
  value = 0;
  readonly events: ParamEvent[] = [];

  setValueAtTime(value: number, time: number): this {
    this.value = value;
    this.events.push({ type: "setValueAtTime", value, time });
    return this;
  }

  linearRampToValueAtTime(value: number, time: number): this {
    this.value = value;
    this.events.push({ type: "linearRampToValueAtTime", value, time });
    return this;
  }

  exponentialRampToValueAtTime(value: number, time: number): this {
    this.value = value;
    this.events.push({ type: "exponentialRampToValueAtTime", value, time });
    return this;
  }

  setTargetAtTime(
    target: number,
    startTime: number,
    timeConstant: number,
  ): this {
    this.value = target;
    this.events.push({
      type: "setTargetAtTime",
      target,
      startTime,
      timeConstant,
    });
    return this;
  }

  cancelScheduledValues(time: number): this {
    this.events.push({ type: "cancelScheduledValues", time });
    return this;
  }

  cancelAndHoldAtTime(time: number): this {
    this.events.push({ type: "cancelAndHoldAtTime", time });
    return this;
  }
}

class FakeAudioNode {
  readonly connections: Array<FakeAudioNode | FakeAudioParam> = [];
  connectCount = 0;
  disconnectCount = 0;

  connect(
    destination: FakeAudioNode | FakeAudioParam,
  ): FakeAudioNode | FakeAudioParam {
    this.connectCount += 1;
    this.connections.push(destination);
    return destination;
  }

  disconnect(): void {
    this.disconnectCount += 1;
  }
}

class FakeGainNode extends FakeAudioNode {
  readonly gain = new FakeAudioParam();
}

class FakeOscillatorNode extends FakeAudioNode {
  type = "sine";
  readonly frequency = new FakeAudioParam();
  onended: (() => void) | null = null;
  readonly startTimes: number[] = [];
  readonly stopTimes: number[] = [];

  start(when = 0): void {
    this.startTimes.push(when);
  }

  stop(when = 0): void {
    this.stopTimes.push(when);
  }
}

class FakeBufferSourceNode extends FakeAudioNode {
  buffer: AudioBuffer | null = null;
  loop = false;
  loopStart = 0;
  loopEnd = 0;
  onended: (() => void) | null = null;
  readonly startTimes: number[] = [];
  readonly stopTimes: number[] = [];

  start(when = 0, _offset = 0): void {
    this.startTimes.push(when);
  }

  stop(when = 0): void {
    this.stopTimes.push(when);
  }
}

class FakeBiquadFilterNode extends FakeAudioNode {
  type = "lowpass";
  readonly frequency = new FakeAudioParam();
  readonly Q = new FakeAudioParam();
}

class FakeDynamicsCompressorNode extends FakeAudioNode {
  readonly threshold = new FakeAudioParam();
  readonly knee = new FakeAudioParam();
  readonly ratio = new FakeAudioParam();
  readonly attack = new FakeAudioParam();
  readonly release = new FakeAudioParam();
}

class FakeAudioBuffer {
  readonly duration: number;
  readonly length: number;
  readonly sampleRate: number;
  readonly numberOfChannels: number;
  private readonly channels: Float32Array[];

  constructor(numberOfChannels: number, length: number, sampleRate: number) {
    this.numberOfChannels = numberOfChannels;
    this.length = length;
    this.sampleRate = sampleRate;
    this.duration = sampleRate > 0 ? length / sampleRate : 0;
    this.channels = Array.from(
      { length: numberOfChannels },
      () => new Float32Array(length),
    );
  }

  getChannelData(channel: number): Float32Array {
    return this.channels[channel] ?? this.channels[0];
  }

  copyToChannel(source: Float32Array, channel: number): void {
    const target = this.getChannelData(channel);
    target.set(source.subarray(0, target.length));
  }
}

class FakeAudioContext {
  currentTime = 0;
  sampleRate = 48000;
  state: "suspended" | "running" | "closed" = "suspended";
  readonly destination = new FakeAudioNode();
  readonly gains: FakeGainNode[] = [];
  readonly oscillators: FakeOscillatorNode[] = [];
  readonly bufferSources: FakeBufferSourceNode[] = [];
  readonly filters: FakeBiquadFilterNode[] = [];
  readonly compressors: FakeDynamicsCompressorNode[] = [];
  readonly buffers: FakeAudioBuffer[] = [];

  resume = vi.fn(() => {
    this.state = "running";
    return Promise.resolve();
  });

  suspend = vi.fn(() => {
    this.state = "suspended";
    return Promise.resolve();
  });

  close = vi.fn(() => {
    this.state = "closed";
    return Promise.resolve();
  });

  createGain(): FakeGainNode {
    const node = new FakeGainNode();
    this.gains.push(node);
    return node;
  }

  createOscillator(): FakeOscillatorNode {
    const node = new FakeOscillatorNode();
    this.oscillators.push(node);
    return node;
  }

  createBufferSource(): FakeBufferSourceNode {
    const node = new FakeBufferSourceNode();
    this.bufferSources.push(node);
    return node;
  }

  createBiquadFilter(): FakeBiquadFilterNode {
    const node = new FakeBiquadFilterNode();
    this.filters.push(node);
    return node;
  }

  createDynamicsCompressor(): FakeDynamicsCompressorNode {
    const node = new FakeDynamicsCompressorNode();
    this.compressors.push(node);
    return node;
  }

  createBuffer(
    numberOfChannels: number,
    length: number,
    sampleRate: number,
  ): FakeAudioBuffer {
    const buffer = new FakeAudioBuffer(numberOfChannels, length, sampleRate);
    this.buffers.push(buffer);
    return buffer;
  }

  allParams(): FakeAudioParam[] {
    const params: FakeAudioParam[] = [];
    for (const gain of this.gains) params.push(gain.gain);
    for (const osc of this.oscillators) params.push(osc.frequency);
    for (const filter of this.filters) {
      params.push(filter.frequency, filter.Q);
    }
    for (const compressor of this.compressors) {
      params.push(
        compressor.threshold,
        compressor.knee,
        compressor.ratio,
        compressor.attack,
        compressor.release,
      );
    }
    return params;
  }

  paramEventCount(): number {
    let count = 0;
    for (const param of this.allParams()) count += param.events.length;
    return count;
  }

  clearParamEvents(): void {
    for (const param of this.allParams()) param.events.length = 0;
  }
}

class MemoryStorage implements StorageLike {
  readonly map = new Map<string, string>();

  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
}

function audioContextOf(ctx: FakeAudioContext): BaseAudioContext {
  return ctx as unknown as BaseAudioContext;
}

function audioNodeOf(node: FakeAudioNode): AudioNode {
  return node as unknown as AudioNode;
}

function findEvents<T extends ParamEvent["type"]>(
  param: FakeAudioParam,
  type: T,
): Extract<ParamEvent, { type: T }>[] {
  return param.events.filter(
    (event): event is Extract<ParamEvent, { type: T }> => event.type === type,
  );
}

function telemetryFields(
  overrides: Partial<Record<number, number>> = {},
): number[] {
  const fields = new Array<number>(20).fill(0);
  for (const key of Object.keys(overrides)) {
    const index = Number(key);
    fields[index] = overrides[index] ?? 0;
  }
  return fields;
}

interface FoleyBuses {
  oneShotBus: FakeGainNode;
  headroomBus: FakeGainNode;
  masterGain: FakeGainNode;
  gateGain: FakeGainNode;
  noiseBedGains: FakeGainNode[];
  electricBedGain: FakeGainNode;
  laserBedGain: FakeGainNode;
}

function foleyBuses(ctx: FakeAudioContext): FoleyBuses {
  const [oneShotBus, headroomBus, masterGain, gateGain] = ctx.gains;
  const bedGains = ctx.gains.filter(
    (gain) => gain !== oneShotBus && gain.connections.includes(headroomBus),
  );
  return {
    oneShotBus,
    headroomBus,
    masterGain,
    gateGain,
    noiseBedGains: bedGains.slice(0, 5),
    electricBedGain: bedGains[5],
    laserBedGain: bedGains[6],
  };
}

const foleyInstances: AlchemyAudioFoley[] = [];
let nowMs = 0;

afterEach(() => {
  for (const foley of foleyInstances) foley.dispose();
  foleyInstances.length = 0;
  vi.useRealTimers();
  nowMs = 0;
});

function makeFoley(
  ctx: FakeAudioContext,
  options: Partial<AlchemyAudioFoleyOptions> = {},
) {
  const factory = vi.fn(() => ctx as unknown as BaseAudioContext);
  const foley = new AlchemyAudioFoley({
    contextFactory: factory,
    storage: null,
    autoListeners: false,
    clock: () => nowMs,
    ...options,
  });
  foleyInstances.push(foley);
  return { foley, factory };
}

function makePool() {
  const ctx = new FakeAudioContext();
  const oneShotBus = ctx.createGain();
  const clickTarget = ctx.createGain();
  const buffers = {
    white: { duration: 3 } as unknown as AudioBuffer,
    pink: { duration: 3 } as unknown as AudioBuffer,
  };
  const pool = createOneShotPool(
    audioContextOf(ctx),
    audioNodeOf(oneShotBus),
    audioNodeOf(clickTarget),
    buffers,
    mulberry32(0x51f15eed),
    () => nowMs,
  );
  return { ctx, pool, oneShotBus, clickTarget };
}

// ---------------------------------------------------------------------------
// Noise buffers and PRNG
// ---------------------------------------------------------------------------

function pcmStats(samples: Float32Array) {
  let sumOfSquares = 0;
  let peak = 0;
  let maxStep = 0;
  let allFinite = true;
  let inRange = true;
  for (let i = 0; i < samples.length; i += 1) {
    const value = samples[i];
    if (!Number.isFinite(value)) allFinite = false;
    if (value < -NOISE_PEAK_LIMIT || value > NOISE_PEAK_LIMIT) inRange = false;
    const magnitude = Math.abs(value);
    if (magnitude > peak) peak = magnitude;
    sumOfSquares += value * value;
    if (i > 0) {
      const step = Math.abs(value - samples[i - 1]);
      if (step > maxStep) maxStep = step;
    }
  }
  return {
    rms: Math.sqrt(sumOfSquares / samples.length),
    peak,
    maxStep,
    allFinite,
    inRange,
  };
}

function expectPcmEqual(actual: Float32Array, expected: Float32Array): void {
  expect(actual.length).toBe(expected.length);
  let equal = true;
  for (let i = 0; i < actual.length; i += 1) {
    if (actual[i] !== expected[i]) {
      equal = false;
      break;
    }
  }
  expect(equal).toBe(true);
}

describe("generateNoiseBuffers", () => {
  test("produces 3 second normalized buffers within RMS and peak limits", () => {
    const { white, pink } = generateNoiseBuffers(48000);
    expect(white.length).toBe(144000);
    expect(pink.length).toBe(144000);
    for (const samples of [white, pink]) {
      const stats = pcmStats(samples);
      expect(stats.allFinite).toBe(true);
      expect(stats.inRange).toBe(true);
      expect(stats.peak).toBeLessThanOrEqual(NOISE_PEAK_LIMIT);
      expect(Math.abs(stats.rms - NOISE_TARGET_RMS)).toBeLessThan(0.02);
    }
  });

  test("folds a seamless loop seam", () => {
    const { white, pink } = generateNoiseBuffers(48000);
    const whiteStats = pcmStats(white);
    const pinkStats = pcmStats(pink);
    const whiteSeam = Math.abs(white[0] - white[white.length - 1]);
    const pinkSeam = Math.abs(pink[0] - pink[pink.length - 1]);
    // White noise naturally steps between adjacent samples; its seam is
    // ~0.357 here, below the worst interior adjacent step (~0.954).
    expect(whiteSeam).toBeLessThan(0.6);
    expect(whiteSeam).toBeLessThanOrEqual(whiteStats.maxStep);
    // Pink noise is correlated and its crossfaded seam is very small (~0.012).
    expect(pinkSeam).toBeLessThan(0.08);
    expect(pinkSeam).toBeLessThanOrEqual(pinkStats.maxStep);
  });

  test("caches by sanitized sample rate and seeds", () => {
    clearNoiseBufferCache();
    const first = generateNoiseBuffers(48000);
    const second = generateNoiseBuffers(48000);
    expect(second).toBe(first);
    expect(second.white).toBe(first.white);
    expect(second.pink).toBe(first.pink);
    for (const rate of [0, Number.NaN, -5, 999999]) {
      expect(generateNoiseBuffers(rate)).toBe(first);
    }
    expect(
      generateNoiseBuffers(48000, DEFAULT_WHITE_SEED, DEFAULT_PINK_SEED),
    ).toBe(first);

    clearNoiseBufferCache();
    const fresh = generateNoiseBuffers(48000);
    expect(fresh).not.toBe(first);
    expect(fresh.white).not.toBe(first.white);
    expect(fresh.pink).not.toBe(first.pink);
    expectPcmEqual(fresh.white, first.white);
    expectPcmEqual(fresh.pink, first.pink);

    const seeded = generateNoiseBuffers(48000, 0x11111111, 0x22222222);
    expect(seeded).not.toBe(fresh);
    expect(seeded.white[0]).not.toBe(fresh.white[0]);
    expect(seeded.pink[0]).not.toBe(fresh.pink[0]);
    const otherSeed = generateNoiseBuffers(48000, 0x11111112, 0x22222222);
    expect(otherSeed.white[0]).not.toBe(seeded.white[0]);
  });

  test("exposes constants and a deterministic mulberry32 sequence", () => {
    expect(NOISE_LOOP_SECONDS).toBe(3);
    expect(NOISE_CROSSFADE_SECONDS).toBe(0.1);
    expect(NOISE_WARMUP_SECONDS).toBe(1);
    expect(NOISE_TARGET_RMS).toBe(0.24);
    expect(NOISE_PEAK_LIMIT).toBe(0.98);
    expect(DEFAULT_WHITE_SEED).toBe(0xa1c4e5d3);
    expect(DEFAULT_PINK_SEED).toBe(0x51f15eed);
    const a = mulberry32(0x12345678);
    const b = mulberry32(0x12345678);
    const seqA = Array.from({ length: 64 }, () => a());
    const seqB = Array.from({ length: 64 }, () => b());
    expect(seqA).toEqual(seqB);
    expect(seqA.every((value) => value >= 0 && value < 1)).toBe(true);
    expect(new Set(seqA).size).toBeGreaterThan(1);
    expect(mulberry32(0x12345679)()).not.toBe(seqA[0]);
  });
});

// ---------------------------------------------------------------------------
// One-shot pool
// ---------------------------------------------------------------------------

const ONE_SHOT_KINDS: OneShotKind[] = [
  "electric",
  "laser",
  "explosion",
  "bio",
  "glass",
];

describe("createOneShotPool", () => {
  test("honors per-kind cooldowns and starts voices", () => {
    const { pool } = makePool();
    for (const [index, kind] of ONE_SHOT_KINDS.entries()) {
      const spec = ONE_SHOT_SPECS[kind];
      nowMs = 1000 + index * 1000;
      expect(pool.request(kind, 0.8)).toBe(true);
      expect(pool.getActiveCountFor(kind)).toBe(1);
      expect(pool.request(kind, 0.8)).toBe(false);
      nowMs += spec.cooldownMs - 1;
      expect(pool.request(kind, 0.8)).toBe(false);
      nowMs += 1;
      expect(pool.request(kind, 0.8)).toBe(true);
      expect(pool.getActiveCountFor(kind)).toBe(2);
    }
    expect(pool.getActiveCount()).toBe(10);
  });

  test("respects per-kind maxVoices", () => {
    expect(ONE_SHOT_SPECS.electric.maxVoices).toBe(4);
    expect(ONE_SHOT_SPECS.laser.maxVoices).toBe(3);
    expect(ONE_SHOT_SPECS.explosion.maxVoices).toBe(4);
    expect(ONE_SHOT_SPECS.bio.maxVoices).toBe(3);
    expect(ONE_SHOT_SPECS.glass.maxVoices).toBe(3);
    expect(ONE_SHOT_MAX_VOICES).toBe(16);

    for (const kind of ONE_SHOT_KINDS) {
      const { pool } = makePool();
      const spec = ONE_SHOT_SPECS[kind];
      nowMs = 0;
      let accepted = 0;
      for (let i = 0; i < spec.maxVoices + 2; i += 1) {
        nowMs += spec.cooldownMs;
        if (pool.request(kind, 0.9)) accepted += 1;
      }
      expect(accepted).toBe(spec.maxVoices);
      expect(pool.getActiveCountFor(kind)).toBe(spec.maxVoices);
      expect(pool.getActiveCount()).toBe(spec.maxVoices);
    }
  });

  test("steals the lowest priority voice when 16 voices are active", () => {
    const { ctx, pool } = makePool();
    const sequence: OneShotKind[] = [
      "explosion",
      "explosion",
      "explosion",
      "glass",
      "glass",
      "glass",
      "laser",
      "laser",
      "laser",
      "electric",
      "electric",
      "electric",
      "electric",
      "bio",
      "bio",
      "bio",
    ];
    const bioGains: FakeGainNode[] = [];
    const bioSources: Array<Array<FakeOscillatorNode | FakeBufferSourceNode>> =
      [];
    for (const kind of sequence) {
      nowMs += 500;
      const gainStart = ctx.gains.length;
      const oscStart = ctx.oscillators.length;
      const bufStart = ctx.bufferSources.length;
      expect(pool.request(kind, 0.9)).toBe(true);
      if (kind === "bio") {
        bioGains.push(ctx.gains[gainStart]);
        bioSources.push([
          ...ctx.oscillators.slice(oscStart),
          ...ctx.bufferSources.slice(bufStart),
        ]);
      }
    }
    expect(pool.getActiveCount()).toBe(16);
    expect(pool.getActiveCountFor("explosion")).toBe(3);
    expect(pool.getActiveCountFor("glass")).toBe(3);
    expect(pool.getActiveCountFor("laser")).toBe(3);
    expect(pool.getActiveCountFor("electric")).toBe(4);
    expect(pool.getActiveCountFor("bio")).toBe(3);

    nowMs += 500;
    expect(pool.request("explosion", 0.9)).toBe(true);
    expect(pool.getActiveCount()).toBe(16);
    expect(pool.getActiveCountFor("explosion")).toBe(4);
    expect(pool.getActiveCountFor("bio")).toBe(2);
    expect(pool.getActiveCountFor("electric")).toBe(4);

    const victimGain = bioGains[0];
    const victimRamps = findEvents(
      victimGain.gain,
      "exponentialRampToValueAtTime",
    );
    expect(victimRamps).toHaveLength(1);
    expect(victimRamps[0].value).toBe(0.0001);
    expect(victimRamps[0].time).toBeCloseTo(0.012, 10);
    expect(findEvents(victimGain.gain, "cancelAndHoldAtTime")).toHaveLength(1);
    for (const source of bioSources[0]) {
      expect(
        source.stopTimes.some((time) => Math.abs(time - 0.012) < 1e-9),
      ).toBe(true);
    }
    expect(bioGains[1].gain.events).toHaveLength(0);
    expect(bioGains[2].gain.events).toHaveLength(0);

    // A lower/equal priority request is rejected while the pool is full.
    nowMs += 500;
    const gainsBeforeReject = ctx.gains.length;
    expect(pool.request("bio", 0.9)).toBe(false);
    expect(ctx.gains.length).toBe(gainsBeforeReject);
    expect(pool.getActiveCount()).toBe(16);
    expect(pool.getActiveCountFor("bio")).toBe(2);

    // Same-kind cap rejects even with priority above the victim.
    nowMs += 500;
    expect(pool.request("explosion", 0.9)).toBe(false);
    expect(ctx.gains.length).toBe(gainsBeforeReject);
    expect(pool.getActiveCountFor("explosion")).toBe(4);
    expect(pool.getActiveCount()).toBe(16);
  });

  test("prefers the lowest-priority victim over higher-priority voices", () => {
    const { ctx, pool } = makePool();
    const sequence: OneShotKind[] = [
      "explosion",
      "explosion",
      "explosion",
      "explosion",
      "glass",
      "glass",
      "laser",
      "laser",
      "laser",
      "electric",
      "electric",
      "electric",
      "electric",
      "bio",
      "bio",
      "bio",
    ];
    for (const kind of sequence) {
      nowMs += 500;
      expect(pool.request(kind, 0.9)).toBe(true);
    }
    expect(pool.getActiveCount()).toBe(16);
    expect(pool.getActiveCountFor("glass")).toBe(2);

    nowMs += 500;
    const fadeCountBefore = ctx.gains.filter((gain) =>
      findEvents(gain.gain, "exponentialRampToValueAtTime").some(
        (event) => event.value === 0.0001,
      ),
    ).length;
    expect(pool.request("glass", 0.9)).toBe(true);
    expect(pool.getActiveCount()).toBe(16);
    expect(pool.getActiveCountFor("glass")).toBe(3);
    expect(pool.getActiveCountFor("bio")).toBe(2);
    // Electric (priority 60) outranks bio (priority 42), so it was untouched.
    expect(pool.getActiveCountFor("electric")).toBe(4);
    expect(pool.getActiveCountFor("explosion")).toBe(4);
    // The glass steal faded the victim bio voice out.
    const fadeCountAfter = ctx.gains.filter((gain) =>
      findEvents(gain.gain, "exponentialRampToValueAtTime").some(
        (event) => event.value === 0.0001,
      ),
    ).length;
    expect(fadeCountAfter).toBeGreaterThan(fadeCountBefore);
  });

  test("breaks equal-priority steals by oldest startedAt", () => {
    const { ctx, pool } = makePool();
    const prefill: OneShotKind[] = [
      "electric",
      "electric",
      "electric",
      "electric",
      "laser",
      "laser",
      "laser",
      "explosion",
      "explosion",
      "explosion",
      "glass",
      "glass",
      "glass",
    ];
    for (const kind of prefill) {
      nowMs += 500;
      expect(pool.request(kind, 0.9)).toBe(true);
    }

    // Three bios with distinct startedAt inserted in reverse slot order:
    // bio A (slot 13, t=0.02), bio B (slot 14, t=0.01), bio C (slot 15, t=0).
    const gainAStart = ctx.gains.length;
    nowMs += 500;
    ctx.currentTime = 0.02;
    expect(pool.request("bio", 0.9)).toBe(true);
    const gainA = ctx.gains[gainAStart];

    const gainBStart = ctx.gains.length;
    nowMs += 500;
    ctx.currentTime = 0.01;
    expect(pool.request("bio", 0.9)).toBe(true);
    const gainB = ctx.gains[gainBStart];

    const gainCStart = ctx.gains.length;
    const oscCStart = ctx.oscillators.length;
    nowMs += 500;
    ctx.currentTime = 0;
    expect(pool.request("bio", 0.9)).toBe(true);
    const gainC = ctx.gains[gainCStart];
    const sourcesC = ctx.oscillators.slice(oscCStart);

    expect(pool.getActiveCount()).toBe(16);
    nowMs += 500;
    ctx.currentTime = 0.03;
    expect(pool.request("explosion", 0.9)).toBe(true);
    expect(pool.getActiveCount()).toBe(16);
    expect(pool.getActiveCountFor("explosion")).toBe(4);
    expect(pool.getActiveCountFor("bio")).toBe(2);

    const rampC = findEvents(gainC.gain, "exponentialRampToValueAtTime");
    expect(rampC).toHaveLength(1);
    expect(rampC[0].value).toBe(0.0001);
    expect(rampC[0].time).toBeCloseTo(0.042, 10);
    expect(gainA.gain.events).toHaveLength(0);
    expect(gainB.gain.events).toHaveLength(0);
    expect(sourcesC.length).toBeGreaterThan(0);
    for (const source of sourcesC) {
      expect(
        source.stopTimes.some((time) => Math.abs(time - 0.042) < 1e-9),
      ).toBe(true);
    }
  });

  test("reaps finished voices based on context time", () => {
    const { ctx, pool } = makePool();
    nowMs += 500;
    expect(pool.request("electric", 0.9)).toBe(true);
    nowMs += 500;
    expect(pool.request("explosion", 0.9)).toBe(true);
    expect(pool.getActiveCount()).toBe(2);
    ctx.currentTime = 0.3;
    expect(pool.getActiveCount()).toBe(1);
    expect(pool.getActiveCountFor("electric")).toBe(0);
    expect(pool.getActiveCountFor("explosion")).toBe(1);
    ctx.currentTime = 0.7;
    expect(pool.getActiveCount()).toBe(0);
    pool.reap(0.7);
    expect(pool.getActiveCount()).toBe(0);
  });

  test("playDetentClick clamps pitch and schedules a triangle decay", () => {
    const { ctx, pool, clickTarget } = makePool();
    const cases: Array<[number | undefined, number]> = [
      [undefined, 1980],
      [100, 400],
      [9999, 4000],
      [Number.NaN, 1980],
    ];
    for (const [input, expectedPitch] of cases) {
      const oscIndex = ctx.oscillators.length;
      const gainIndex = ctx.gains.length;
      pool.playDetentClick(input);
      expect(ctx.oscillators.length).toBe(oscIndex + 1);
      const osc = ctx.oscillators[oscIndex];
      expect(osc.type).toBe("triangle");
      const pitchEvents = findEvents(osc.frequency, "setValueAtTime");
      expect(pitchEvents[0].value).toBe(expectedPitch);
      expect(pitchEvents[0].time).toBe(0);
      expect(osc.startTimes).toEqual([0]);
      expect(osc.stopTimes).toEqual([0.016]);

      const gain = ctx.gains[gainIndex];
      const gainSet = findEvents(gain.gain, "setValueAtTime");
      expect(gainSet[0].value).toBe(0.045);
      const decay = findEvents(gain.gain, "exponentialRampToValueAtTime");
      expect(decay).toHaveLength(1);
      expect(decay[0].value).toBe(0.0001);
      expect(decay[0].time).toBeCloseTo(0.012, 10);
      expect(osc.connections).toContain(gain);
      expect(gain.connections).toContain(clickTarget);
    }
  });

  test("detentTick throttles clicks to 18ms", () => {
    const { ctx, pool } = makePool();
    const start = ctx.oscillators.length;
    expect(pool.detentTick(1, 1000)).toBe(true);
    expect(ctx.oscillators.length).toBe(start + 1);
    expect(
      findEvents(ctx.oscillators[start].frequency, "setValueAtTime")[0].value,
    ).toBe(1980);
    expect(pool.detentTick(1, 1017)).toBe(false);
    expect(ctx.oscillators.length).toBe(start + 1);
    expect(pool.detentTick(-1, 1018)).toBe(true);
    expect(ctx.oscillators.length).toBe(start + 2);
    expect(
      findEvents(ctx.oscillators[start + 1].frequency, "setValueAtTime")[0]
        .value,
    ).toBe(1620);
  });

  test("stopAll silences voices and detent clicks", () => {
    const { ctx, pool } = makePool();
    nowMs += 500;
    const gainStart = ctx.gains.length;
    const oscStart = ctx.oscillators.length;
    expect(pool.request("explosion", 0.9)).toBe(true);
    const voiceGain = ctx.gains[gainStart];
    const voiceOsc = ctx.oscillators[oscStart];
    pool.playDetentClick();
    const detentOsc = ctx.oscillators[ctx.oscillators.length - 1];
    expect(pool.getActiveCount()).toBe(1);

    pool.stopAll();
    expect(pool.getActiveCount()).toBe(0);
    expect(
      findEvents(voiceGain.gain, "cancelScheduledValues").length,
    ).toBeGreaterThan(0);
    expect(
      findEvents(voiceGain.gain, "setValueAtTime").some(
        (event) => event.value === 0 && Math.abs(event.time) < 1e-9,
      ),
    ).toBe(true);
    expect(voiceOsc.stopTimes).toContain(0.005);
    expect(detentOsc.stopTimes).toContain(0.005);
    expect(voiceGain.disconnectCount).toBeGreaterThan(0);
  });

  test("fadeAll schedules exponential decays and delayed stops", () => {
    const { ctx, pool } = makePool();
    nowMs += 500;
    const gainStart = ctx.gains.length;
    const oscStart = ctx.oscillators.length;
    const bufStart = ctx.bufferSources.length;
    expect(pool.request("explosion", 0.9)).toBe(true);
    const voiceGain = ctx.gains[gainStart];
    const voiceOsc = ctx.oscillators[oscStart];
    const voiceNoise = ctx.bufferSources[bufStart];
    expect(
      findEvents(voiceGain.gain, "exponentialRampToValueAtTime"),
    ).toHaveLength(0);

    pool.fadeAll();
    const ramps = findEvents(voiceGain.gain, "exponentialRampToValueAtTime");
    expect(ramps).toHaveLength(1);
    expect(ramps[0].value).toBe(0.0001);
    expect(ramps[0].time).toBeCloseTo(0.02, 10);
    expect(voiceOsc.stopTimes).toContain(0.025);
    expect(voiceNoise.stopTimes).toContain(0.025);
    expect(pool.getActiveCount()).toBe(1);
    ctx.currentTime = 0.031;
    expect(pool.getActiveCount()).toBe(0);
  });

  test("dispose stops everything and rejects further work", () => {
    const { ctx, pool } = makePool();
    nowMs += 500;
    expect(pool.request("bio", 0.9)).toBe(true);
    pool.dispose();
    expect(pool.getActiveCount()).toBe(0);
    const oscCount = ctx.oscillators.length;
    nowMs += 5000;
    expect(pool.request("electric", 0.9)).toBe(false);
    expect(pool.detentTick(1, nowMs)).toBe(false);
    pool.playDetentClick();
    expect(ctx.oscillators.length).toBe(oscCount);
    expect(() => {
      pool.stopAll();
      pool.fadeAll();
      pool.reap();
      pool.dispose();
    }).not.toThrow();
  });
});

// ---------------------------------------------------------------------------
// AlchemyAudioFoley controller
// ---------------------------------------------------------------------------

describe("AlchemyAudioFoley", () => {
  test("unlock() while muted constructs 0 AudioContext instances and 0 oscillators", async () => {
    const ctx = new FakeAudioContext();
    const { foley, factory } = makeFoley(ctx);
    expect(foley.getState()).toEqual({
      muted: true,
      volume: 0.75,
      running: false,
      unlocked: false,
    });

    const unlocking = foley.unlock();
    expect(unlocking).toBeInstanceOf(Promise);
    await expect(unlocking).resolves.toBeUndefined();
    expect(factory).not.toHaveBeenCalled();
    expect(ctx.gains).toHaveLength(0);
    expect(ctx.oscillators).toHaveLength(0);
    expect(ctx.bufferSources).toHaveLength(0);
    expect(ctx.buffers).toHaveLength(0);
    expect(ctx.resume).not.toHaveBeenCalled();
    expect(ctx.paramEventCount()).toBe(0);
    expect(foley.getState()).toEqual({
      muted: true,
      volume: 0.75,
      running: false,
      unlocked: false,
    });

    // Repeat unlock and listener attachment stay harmless while muted.
    const withListeners = makeFoley(new FakeAudioContext(), {
      autoListeners: true,
    });
    await expect(foley.unlock()).resolves.toBeUndefined();
    await expect(withListeners.foley.unlock()).resolves.toBeUndefined();
    expect(factory).not.toHaveBeenCalled();
    expect(withListeners.factory).not.toHaveBeenCalled();
    expect(withListeners.foley.getState().muted).toBe(true);
  });

  test("setMuted(false) lazily creates and resumes AudioContext", async () => {
    const ctx = new FakeAudioContext();
    const { foley, factory } = makeFoley(ctx);
    await foley.unlock();
    expect(factory).not.toHaveBeenCalled();

    foley.setMuted(false);
    expect(factory).toHaveBeenCalledTimes(1);
    expect(ctx.resume).toHaveBeenCalledTimes(1);
    expect(ctx.state).toBe("running");
    expect(foley.getState()).toEqual({
      muted: false,
      volume: 0.75,
      running: true,
      unlocked: true,
    });

    const buses = foleyBuses(ctx);
    expect(buses.masterGain.gain.value).toBeCloseTo(0.75 ** 1.5, 10);
    const masterInit = findEvents(buses.masterGain.gain, "setValueAtTime");
    expect(masterInit).toHaveLength(1);
    expect(masterInit[0].value).toBeCloseTo(0.75 ** 1.5, 10);
    expect(masterInit[0].time).toBe(0);
    expect(buses.noiseBedGains).toHaveLength(5);
    expect(buses.electricBedGain).toBeDefined();
    expect(buses.laserBedGain).toBeDefined();
    expect(buses.headroomBus.gain.value).toBe(0.75);
    expect(buses.oneShotBus.gain.value).toBe(0.9);
    const gateOpen = findEvents(buses.gateGain.gain, "linearRampToValueAtTime");
    expect(gateOpen).toHaveLength(1);
    expect(gateOpen[0].value).toBe(1);
    expect(gateOpen[0].time).toBeCloseTo(0.02, 10);
    expect(ctx.buffers).toHaveLength(2);
    expect(ctx.buffers[0].duration).toBe(3);
    expect(ctx.buffers[1].duration).toBe(3);
    expect(ctx.oscillators.length).toBeGreaterThan(0);
    expect(ctx.bufferSources.length).toBeGreaterThan(0);
    for (const osc of ctx.oscillators) {
      expect(osc.startTimes.length).toBeGreaterThan(0);
    }
    for (const source of ctx.bufferSources) {
      expect(source.startTimes.length).toBeGreaterThan(0);
    }

    // A second unmute is a no-op and does not construct another context.
    foley.setMuted(false);
    expect(factory).toHaveBeenCalledTimes(1);
    expect(ctx.resume).toHaveBeenCalledTimes(1);
  });

  test("unlock() while unmuted builds the graph and resumes a suspended context", async () => {
    const storage = new MemoryStorage();
    storage.setItem("alchemy.audio.muted", "false");
    const ctx = new FakeAudioContext();
    const { foley, factory } = makeFoley(ctx, { storage });
    expect(foley.getState().muted).toBe(false);
    expect(foley.getState().unlocked).toBe(false);
    expect(factory).not.toHaveBeenCalled();

    const unlocking = foley.unlock();
    expect(unlocking).toBeInstanceOf(Promise);
    await unlocking;
    expect(factory).toHaveBeenCalledTimes(1);
    expect(ctx.resume).toHaveBeenCalledTimes(1);
    expect(ctx.state).toBe("running");
    expect(foley.getState()).toEqual({
      muted: false,
      volume: 0.75,
      running: true,
      unlocked: true,
    });
    const buses = foleyBuses(ctx);
    expect(buses.masterGain.gain.value).toBeCloseTo(0.75 ** 1.5, 10);
    const gateOpen = findEvents(buses.gateGain.gain, "linearRampToValueAtTime");
    expect(gateOpen).toHaveLength(1);
    expect(gateOpen[0].value).toBe(1);
    expect(gateOpen[0].time).toBeCloseTo(0.02, 10);

    // After unmuting and a suspend, unlock resumes the existing context.
    const secondCtx = new FakeAudioContext();
    const second = makeFoley(secondCtx);
    second.foley.setMuted(false);
    expect(secondCtx.state).toBe("running");
    expect(secondCtx.resume).toHaveBeenCalledTimes(1);
    // Let the tracked resume promise settle before driving another unlock.
    await second.foley.unlock();
    expect(secondCtx.resume).toHaveBeenCalledTimes(1);
    secondCtx.state = "suspended";
    await second.foley.unlock();
    expect(second.factory).toHaveBeenCalledTimes(1);
    expect(secondCtx.resume).toHaveBeenCalledTimes(2);
    expect(secondCtx.state).toBe("running");
    expect(second.foley.getState().running).toBe(true);
  });

  test("persists mute and volume and restores them in a new instance", () => {
    const storage = new MemoryStorage();
    const first = makeFoley(new FakeAudioContext(), { storage });
    first.foley.setMuted(false);
    first.foley.setVolume(0.5);
    expect(storage.getItem("alchemy.audio.muted")).toBe("false");
    expect(storage.getItem("alchemy.audio.volume")).toBe("0.5");

    const second = makeFoley(new FakeAudioContext(), { storage });
    expect(second.foley.getState().muted).toBe(false);
    expect(second.foley.getState().volume).toBe(0.5);
  });

  test("falls back on invalid stored values", () => {
    const invalidVolume = new MemoryStorage();
    invalidVolume.setItem("alchemy.audio.volume", "loud");
    const fromInvalid = makeFoley(new FakeAudioContext(), {
      storage: invalidVolume,
    });
    expect(fromInvalid.foley.getState().volume).toBe(0.75);
    expect(fromInvalid.foley.getState().muted).toBe(true);

    const clampedHigh = new MemoryStorage();
    clampedHigh.setItem("alchemy.audio.volume", "2");
    clampedHigh.setItem("alchemy.audio.muted", "1");
    const high = makeFoley(new FakeAudioContext(), { storage: clampedHigh });
    expect(high.foley.getState().volume).toBe(1);
    expect(high.foley.getState().muted).toBe(true);

    const clampedLow = new MemoryStorage();
    clampedLow.setItem("alchemy.audio.volume", "-4");
    clampedLow.setItem("alchemy.audio.muted", "false");
    const low = makeFoley(new FakeAudioContext(), { storage: clampedLow });
    expect(low.foley.getState().volume).toBe(0);
    expect(low.foley.getState().muted).toBe(false);

    const oddMuted = new MemoryStorage();
    oddMuted.setItem("alchemy.audio.muted", "maybe");
    const odd = makeFoley(new FakeAudioContext(), { storage: oddMuted });
    expect(odd.foley.getState().muted).toBe(false);
  });

  test("clamps setVolume and falls back to default on NaN", () => {
    const storage = new MemoryStorage();
    const { foley } = makeFoley(new FakeAudioContext(), { storage });
    foley.setVolume(2);
    expect(foley.getState().volume).toBe(1);
    expect(storage.getItem("alchemy.audio.volume")).toBe("1");
    foley.setVolume(-1);
    expect(foley.getState().volume).toBe(0);
    expect(storage.getItem("alchemy.audio.volume")).toBe("0");
    foley.setVolume(Number.NaN);
    expect(foley.getState().volume).toBe(0.75);
    expect(storage.getItem("alchemy.audio.volume")).toBe("0.75");
  });

  test("applies master gain only while unmuted and skips tiny deltas", async () => {
    const ctx = new FakeAudioContext();
    const { foley, factory } = makeFoley(ctx);
    await foley.unlock();
    expect(factory).not.toHaveBeenCalled();

    foley.setVolume(0.5);
    expect(factory).not.toHaveBeenCalled();

    foley.setMuted(false);
    expect(factory).toHaveBeenCalledTimes(1);
    const { masterGain } = foleyBuses(ctx);
    expect(masterGain.gain.value).toBeCloseTo(0.5 ** 1.5, 10);
    const initialMaster = findEvents(masterGain.gain, "setValueAtTime");
    expect(initialMaster).toHaveLength(1);
    expect(initialMaster[0].value).toBeCloseTo(0.5 ** 1.5, 10);
    expect(initialMaster[0].time).toBe(0);
    masterGain.gain.events.length = 0;

    ctx.currentTime = 1.25;
    foley.setVolume(0.8);
    let targetEvents = findEvents(masterGain.gain, "setTargetAtTime");
    expect(targetEvents).toHaveLength(1);
    expect(targetEvents[0].target).toBeCloseTo(0.8 ** 1.5, 10);
    expect(targetEvents[0].startTime).toBe(1.25);
    expect(targetEvents[0].timeConstant).toBeCloseTo(0.012, 10);

    masterGain.gain.events.length = 0;
    foley.setVolume(0.8001);
    expect(foley.getState().volume).toBe(0.8001);
    expect(masterGain.gain.events).toHaveLength(0);

    ctx.currentTime = 2;
    masterGain.gain.events.length = 0;
    foley.setMuted(true);
    targetEvents = findEvents(masterGain.gain, "setTargetAtTime");
    expect(targetEvents).toHaveLength(1);
    expect(targetEvents[0].target).toBe(0);
    expect(targetEvents[0].startTime).toBe(2);
    expect(targetEvents[0].timeConstant).toBeCloseTo(0.012, 10);
    expect(ctx.suspend).toHaveBeenCalledTimes(1);
    expect(ctx.state).toBe("suspended");
    expect(foley.getState().running).toBe(false);

    foley.setMuted(true);
    expect(findEvents(masterGain.gain, "setTargetAtTime")).toHaveLength(1);
    expect(ctx.suspend).toHaveBeenCalledTimes(1);

    masterGain.gain.events.length = 0;
    foley.setVolume(0.4);
    expect(foley.getState().volume).toBe(0.4);
    expect(masterGain.gain.events).toHaveLength(0);
  });

  test("setMuted(true) suspends the running AudioContext", () => {
    const ctx = new FakeAudioContext();
    const { foley } = makeFoley(ctx);
    foley.setMuted(false);
    expect(ctx.state).toBe("running");
    const { masterGain, gateGain } = foleyBuses(ctx);

    // Start a voice so we can check muting leaves active voices alone.
    foley.ingestTick(telemetryFields({ 17: 50 }), 0.05);
    foley.renderFrame(1000);
    expect(ctx.oscillators.length).toBeGreaterThan(0);
    const oscStopCounts = ctx.oscillators.map((osc) => osc.stopTimes.length);
    const sourceStopCounts = ctx.bufferSources.map(
      (source) => source.stopTimes.length,
    );

    ctx.currentTime = 1.5;
    masterGain.gain.events.length = 0;
    const gateEventsBefore = gateGain.gain.events.map((event) => ({
      ...event,
    }));
    const oscCount = ctx.oscillators.length;
    const bufCount = ctx.bufferSources.length;
    const gainCount = ctx.gains.length;

    foley.setMuted(true);
    expect(ctx.suspend).toHaveBeenCalledTimes(1);
    expect(ctx.state).toBe("suspended");
    expect(foley.getState()).toMatchObject({
      muted: true,
      running: false,
      unlocked: true,
    });
    const targetEvents = findEvents(masterGain.gain, "setTargetAtTime");
    expect(targetEvents).toHaveLength(1);
    expect(targetEvents[0].target).toBe(0);
    expect(targetEvents[0].startTime).toBe(1.5);
    expect(targetEvents[0].timeConstant).toBeCloseTo(0.012, 10);

    // Gate automation and existing voices are untouched by muting.
    expect(gateGain.gain.events).toEqual(gateEventsBefore);
    expect(ctx.oscillators.length).toBe(oscCount);
    expect(ctx.bufferSources.length).toBe(bufCount);
    expect(ctx.gains.length).toBe(gainCount);
    expect(ctx.oscillators.map((osc) => osc.stopTimes.length)).toEqual(
      oscStopCounts,
    );
    expect(ctx.bufferSources.map((source) => source.stopTimes.length)).toEqual(
      sourceStopCounts,
    );

    // A repeat call is a no-op.
    foley.setMuted(true);
    expect(ctx.suspend).toHaveBeenCalledTimes(1);
    expect(findEvents(masterGain.gain, "setTargetAtTime")).toHaveLength(1);
  });

  test("setMuted(true) catches a rejected suspend", async () => {
    const ctx = new FakeAudioContext();
    const { foley } = makeFoley(ctx);
    foley.setMuted(false);
    expect(ctx.state).toBe("running");

    ctx.suspend.mockImplementationOnce(() =>
      Promise.reject(new Error("suspend denied")),
    );
    expect(() => foley.setMuted(true)).not.toThrow();
    expect(ctx.suspend).toHaveBeenCalledTimes(1);
    expect(ctx.state).toBe("running");
    expect(foley.getState()).toMatchObject({ muted: true, running: false });
    // Let the microtask queue drain; an unhandled rejection would fail here.
    await Promise.resolve();
    await Promise.resolve();
    expect(foley.getState().muted).toBe(true);
  });

  test("writes nothing on a zero-tick frame and clears the accumulator", async () => {
    const ctx = new FakeAudioContext();
    const { foley } = makeFoley(ctx);
    await foley.unlock();
    foley.setMuted(false);
    ctx.clearParamEvents();
    const oscCount = ctx.oscillators.length;
    const bufCount = ctx.bufferSources.length;

    foley.renderFrame(1000);
    expect(ctx.paramEventCount()).toBe(0);
    expect(ctx.oscillators.length).toBe(oscCount);
    expect(ctx.bufferSources.length).toBe(bufCount);

    foley.ingestTick(telemetryFields({ 10: 900 }), 0.05);
    foley.renderFrame(1100);
    expect(ctx.paramEventCount()).toBeGreaterThan(0);
    ctx.clearParamEvents();
    const oscCountAfter = ctx.oscillators.length;
    const bufCountAfter = ctx.bufferSources.length;

    foley.renderFrame(1200);
    expect(ctx.paramEventCount()).toBe(0);
    expect(ctx.oscillators.length).toBe(oscCountAfter);
    expect(ctx.bufferSources.length).toBe(bufCountAfter);
  });

  test("restarts elapsed accumulation on every rendered frame", async () => {
    const ctx = new FakeAudioContext();
    const { foley } = makeFoley(ctx);
    await foley.unlock();
    foley.setMuted(false);
    const sandGain = foleyBuses(ctx).noiseBedGains[0];
    sandGain.gain.events.length = 0;
    const maxGain = NOISE_BED_CONFIGS[0].maxGain;
    const alpha50 = 1 - Math.exp(-50 / 40);
    const n = 10 / 11;

    foley.ingestTick(telemetryFields({ 10: 900 }), 0.05);
    foley.renderFrame(1000);
    const first = findEvents(sandGain.gain, "setTargetAtTime");
    expect(first).toHaveLength(1);
    const emaAfterFirst = n * alpha50;
    expect(first[0].target).toBeCloseTo(emaAfterFirst * maxGain, 6);

    foley.ingestTick(telemetryFields({ 10: 900 }), 0.05);
    foley.renderFrame(1100);
    const both = findEvents(sandGain.gain, "setTargetAtTime");
    expect(both).toHaveLength(2);
    // If the first frame's 50ms elapsed leaked into this frame, alpha would be
    // the 100ms factor and the target would overshoot this value.
    const expectedSecond =
      (emaAfterFirst + (n - emaAfterFirst) * alpha50) * maxGain;
    expect(both[1].target).toBeCloseTo(expectedSecond, 6);
  });

  test("aggregates ticks into noise beds and explosion one-shots", async () => {
    const ctx = new FakeAudioContext();
    const { foley } = makeFoley(ctx);
    await foley.unlock();
    foley.setMuted(false);
    const { noiseBedGains } = foleyBuses(ctx);
    const sandGain = noiseBedGains[0];
    sandGain.gain.events.length = 0;

    const fields = telemetryFields({ 10: 900, 17: 50 });
    foley.ingestTick(fields, 0.05);
    foley.ingestTick(fields, 0.05);
    const oscBefore = ctx.oscillators.length;
    const bufBefore = ctx.bufferSources.length;
    foley.renderFrame(2000);

    const setTargetEvents = findEvents(sandGain.gain, "setTargetAtTime");
    expect(setTargetEvents).toHaveLength(1);
    const config = NOISE_BED_CONFIGS[0];
    const n = 10 / 11;
    const alpha = 1 - Math.exp(-100 / 40);
    expect(setTargetEvents[0].target).toBeCloseTo(
      n * alpha * config.maxGain,
      8,
    );
    expect(setTargetEvents[0].target).toBeGreaterThan(0);
    expect(setTargetEvents[0].target).toBeLessThanOrEqual(config.maxGain);
    expect(setTargetEvents[0].startTime).toBe(0);
    expect(setTargetEvents[0].timeConstant).toBeCloseTo(config.tauS[0], 10);

    expect(ctx.oscillators.length).toBe(oscBefore + 1);
    expect(ctx.bufferSources.length).toBe(bufBefore + 1);
    const explosionOsc = ctx.oscillators[oscBefore];
    expect(explosionOsc.type).toBe("sine");
    const frequencySet = findEvents(explosionOsc.frequency, "setValueAtTime");
    expect(frequencySet[0].value).toBe(140);
    const frequencySweep = findEvents(
      explosionOsc.frequency,
      "exponentialRampToValueAtTime",
    );
    expect(frequencySweep[0].value).toBe(32);
    expect(frequencySweep[0].time).toBeCloseTo(0.24, 10);
  });

  test("supports short telemetry arrays with offset 0", async () => {
    const ctx = new FakeAudioContext();
    const { foley } = makeFoley(ctx);
    await foley.unlock();
    foley.setMuted(false);
    const { noiseBedGains } = foleyBuses(ctx);
    const sandGain = noiseBedGains[0];
    sandGain.gain.events.length = 0;

    foley.ingestTick([900, 0, 0, 0, 0, 0, 0, 0, 0, 0], 0.05);
    foley.renderFrame(1000);
    const setTargetEvents = findEvents(sandGain.gain, "setTargetAtTime");
    expect(setTargetEvents.length).toBeGreaterThan(0);
    expect(setTargetEvents[0].target).toBeGreaterThan(0);
  });

  test("drives electric and laser harmonic beds from telemetry slots 15 and 16", async () => {
    const ctx = new FakeAudioContext();
    const { foley } = makeFoley(ctx);
    await foley.unlock();
    foley.setMuted(false);
    const { electricBedGain, laserBedGain } = foleyBuses(ctx);
    electricBedGain.gain.events.length = 0;
    laserBedGain.gain.events.length = 0;

    foley.ingestTick(telemetryFields({ 15: 900, 16: 1800 }), 0.05);
    const oscBefore = ctx.oscillators.length;
    foley.renderFrame(2000);

    const electricEvents = findEvents(electricBedGain.gain, "setTargetAtTime");
    expect(electricEvents).toHaveLength(1);
    expect(electricEvents[0].target).toBeCloseTo((100 / 101) * 0.16, 6);
    expect(electricEvents[0].timeConstant).toBeCloseTo(0.02, 10);

    const laserEvents = findEvents(laserBedGain.gain, "setTargetAtTime");
    expect(laserEvents).toHaveLength(1);
    expect(laserEvents[0].target).toBeCloseTo((60 / 61) * 0.09, 6);
    expect(laserEvents[0].timeConstant).toBeCloseTo(0.02, 10);

    // Above-threshold electric and laser activity also fires their one-shots.
    expect(ctx.oscillators.length).toBeGreaterThan(oscBefore);
  });

  test("renderFrame() while muted does zero WebAudio work", async () => {
    const ctx = new FakeAudioContext();
    const { foley, factory } = makeFoley(ctx);
    await foley.unlock();
    expect(factory).not.toHaveBeenCalled();

    // Before any context exists, a muted frame does nothing.
    foley.ingestTick(telemetryFields({ 10: 900, 17: 50 }), 0.05);
    foley.renderFrame(1000);
    expect(factory).not.toHaveBeenCalled();
    expect(ctx.gains).toHaveLength(0);
    expect(ctx.oscillators).toHaveLength(0);
    expect(ctx.bufferSources).toHaveLength(0);
    expect(ctx.paramEventCount()).toBe(0);

    // Unmuting after a muted frame does not replay the cleared activity.
    foley.setMuted(false);
    expect(factory).toHaveBeenCalledTimes(1);
    ctx.clearParamEvents();
    const oscAfterUnmute = ctx.oscillators.length;
    const bufAfterUnmute = ctx.bufferSources.length;
    const gainAfterUnmute = ctx.gains.length;
    foley.renderFrame(1100);
    expect(ctx.paramEventCount()).toBe(0);
    expect(ctx.oscillators.length).toBe(oscAfterUnmute);
    expect(ctx.bufferSources.length).toBe(bufAfterUnmute);
    expect(ctx.gains.length).toBe(gainAfterUnmute);

    // Fresh telemetry after unmuting produces normal WebAudio work.
    foley.ingestTick(telemetryFields({ 10: 900, 17: 50 }), 0.05);
    foley.renderFrame(1200);
    expect(ctx.paramEventCount()).toBeGreaterThan(0);
    expect(ctx.oscillators.length).toBeGreaterThan(oscAfterUnmute);
    expect(ctx.bufferSources.length).toBeGreaterThan(bufAfterUnmute);

    // Muting with a running-looking context still yields zero WebAudio work.
    foley.setMuted(true);
    ctx.state = "running";
    ctx.clearParamEvents();
    const oscMuted = ctx.oscillators.length;
    const bufMuted = ctx.bufferSources.length;
    const gainMuted = ctx.gains.length;
    foley.ingestTick(telemetryFields({ 10: 900, 17: 50 }), 0.05);
    foley.renderFrame(1300);
    expect(ctx.paramEventCount()).toBe(0);
    expect(ctx.oscillators.length).toBe(oscMuted);
    expect(ctx.bufferSources.length).toBe(bufMuted);
    expect(ctx.gains.length).toBe(gainMuted);

    // The activity ingested while muted was discarded, not replayed on unmute.
    foley.setMuted(false);
    ctx.clearParamEvents();
    foley.renderFrame(1400);
    expect(ctx.paramEventCount()).toBe(0);
    expect(ctx.oscillators.length).toBe(oscMuted);
    expect(ctx.bufferSources.length).toBe(bufMuted);
  });

  test("gates one-shots on the activity threshold", async () => {
    const ctx = new FakeAudioContext();
    const { foley } = makeFoley(ctx);
    await foley.unlock();
    foley.setMuted(false);

    foley.ingestTick(telemetryFields({ 17: 1 }), 0.1);
    const oscBefore = ctx.oscillators.length;
    foley.renderFrame(3000);
    expect(ctx.oscillators.length).toBe(oscBefore);

    foley.ingestTick(telemetryFields({ 17: 3 }), 0.1);
    foley.renderFrame(3500);
    expect(ctx.oscillators.length).toBe(oscBefore + 1);
    expect(ctx.bufferSources.length).toBeGreaterThan(0);
  });

  test("uses accumulated elapsed time for saturation and aggregation", async () => {
    const maxGain = NOISE_BED_CONFIGS[0].maxGain;
    const alpha100 = 1 - Math.exp(-100 / 40);
    const alpha50 = 1 - Math.exp(-50 / 40);
    const alpha250 = 1 - Math.exp(-250 / 40);

    // Two ticks aggregated before one render: activity 1800, elapsed 0.1.
    const aggCtx = new FakeAudioContext();
    const agg = makeFoley(aggCtx);
    await agg.foley.unlock();
    agg.foley.setMuted(false);
    const aggSand = foleyBuses(aggCtx).noiseBedGains[0];
    aggSand.gain.events.length = 0;
    agg.foley.ingestTick(telemetryFields({ 10: 900 }), 0.05);
    agg.foley.ingestTick(telemetryFields({ 10: 900 }), 0.05);
    agg.foley.renderFrame(1000);
    const aggTargets = findEvents(aggSand.gain, "setTargetAtTime");
    expect(aggTargets).toHaveLength(1);
    const expectedAgg = (10 / 11) * alpha100 * maxGain;
    expect(aggTargets[0].target).toBeCloseTo(expectedAgg, 6);

    // Two separate renders of the same ticks converge to the same target and
    // rise monotonically.
    const sepCtx = new FakeAudioContext();
    const sep = makeFoley(sepCtx);
    await sep.foley.unlock();
    sep.foley.setMuted(false);
    const sepSand = foleyBuses(sepCtx).noiseBedGains[0];
    sepSand.gain.events.length = 0;
    sep.foley.ingestTick(telemetryFields({ 10: 900 }), 0.05);
    sep.foley.renderFrame(1000);
    sep.foley.ingestTick(telemetryFields({ 10: 900 }), 0.05);
    sep.foley.renderFrame(1100);
    const sepTargets = findEvents(sepSand.gain, "setTargetAtTime");
    expect(sepTargets).toHaveLength(2);
    const expectedFirst = (10 / 11) * alpha50 * maxGain;
    expect(sepTargets[0].target).toBeCloseTo(expectedFirst, 6);
    expect(sepTargets[1].target).toBeGreaterThan(sepTargets[0].target);
    expect(sepTargets[1].target).toBeCloseTo(expectedAgg, 6);

    // Same activity with more elapsed time saturates lower.
    const fastCtx = new FakeAudioContext();
    const fast = makeFoley(fastCtx);
    await fast.foley.unlock();
    fast.foley.setMuted(false);
    const fastSand = foleyBuses(fastCtx).noiseBedGains[0];
    fastSand.gain.events.length = 0;
    fast.foley.ingestTick(telemetryFields({ 10: 1800 }), 0.25);
    fast.foley.renderFrame(1000);
    const fastTargets = findEvents(fastSand.gain, "setTargetAtTime");
    expect(fastTargets).toHaveLength(1);
    expect(fastTargets[0].target).toBeCloseTo(0.8 * alpha250 * maxGain, 6);

    const slowCtx = new FakeAudioContext();
    const slow = makeFoley(slowCtx);
    await slow.foley.unlock();
    slow.foley.setMuted(false);
    const slowSand = foleyBuses(slowCtx).noiseBedGains[0];
    slowSand.gain.events.length = 0;
    slow.foley.ingestTick(telemetryFields({ 10: 1800 }), 0.5);
    slow.foley.renderFrame(1000);
    const slowTargets = findEvents(slowSand.gain, "setTargetAtTime");
    expect(slowTargets).toHaveLength(1);
    expect(slowTargets[0].target).toBeCloseTo((2 / 3) * alpha250 * maxGain, 6);
    expect(slowTargets[0].target).toBeLessThan(fastTargets[0].target);
  });

  test("controller detent clicks are silent until audible and respect pause", async () => {
    const ctx = new FakeAudioContext();
    const { foley, factory } = makeFoley(ctx);
    expect(() => {
      foley.playDetentClick(1234);
      foley.detentTick(1);
    }).not.toThrow();
    expect(factory).not.toHaveBeenCalled();
    expect(ctx.oscillators).toHaveLength(0);
    expect(ctx.gains).toHaveLength(0);
    expect(ctx.paramEventCount()).toBe(0);

    await foley.unlock();
    expect(factory).not.toHaveBeenCalled();
    expect(() => {
      foley.playDetentClick(1234);
      foley.detentTick(1);
    }).not.toThrow();
    expect(ctx.oscillators).toHaveLength(0);

    foley.setMuted(false);
    expect(factory).toHaveBeenCalledTimes(1);
    const baseOscCount = ctx.oscillators.length;
    expect(baseOscCount).toBeGreaterThan(0);

    // Muting with a running-looking context keeps detent clicks silent.
    foley.setMuted(true);
    ctx.state = "running";
    ctx.clearParamEvents();
    const mutedOscCount = ctx.oscillators.length;
    const mutedGainCount = ctx.gains.length;
    expect(() => {
      foley.playDetentClick(1234);
      foley.detentTick(1);
    }).not.toThrow();
    expect(ctx.oscillators.length).toBe(mutedOscCount);
    expect(ctx.gains.length).toBe(mutedGainCount);
    expect(ctx.paramEventCount()).toBe(0);

    foley.setMuted(false);
    expect(ctx.state).toBe("running");
    const clickBase = ctx.oscillators.length;
    foley.playDetentClick(1234);
    expect(ctx.oscillators.length).toBe(clickBase + 1);
    expect(
      findEvents(ctx.oscillators[clickBase].frequency, "setValueAtTime")[0]
        .value,
    ).toBe(1234);
    foley.playDetentClick();
    expect(
      findEvents(ctx.oscillators[clickBase + 1].frequency, "setValueAtTime")[0]
        .value,
    ).toBe(1980);

    nowMs = 1000;
    const detentStart = ctx.oscillators.length;
    foley.detentTick(1);
    expect(ctx.oscillators.length).toBe(detentStart + 1);
    expect(
      findEvents(ctx.oscillators[detentStart].frequency, "setValueAtTime")[0]
        .value,
    ).toBe(1980);
    nowMs = 1017;
    foley.detentTick(1);
    expect(ctx.oscillators.length).toBe(detentStart + 1);
    nowMs = 1018;
    foley.detentTick(-1);
    expect(ctx.oscillators.length).toBe(detentStart + 2);
    expect(
      findEvents(
        ctx.oscillators[detentStart + 1].frequency,
        "setValueAtTime",
      )[0].value,
    ).toBe(1620);

    foley.setPaused(true);
    nowMs = 5000;
    const pausedOscCount = ctx.oscillators.length;
    foley.playDetentClick(2000);
    foley.detentTick(1);
    expect(ctx.oscillators.length).toBe(pausedOscCount);
  });

  test("setPaused ramps the gate, stops voices, and resumes the gate", async () => {
    const ctx = new FakeAudioContext();
    const { foley } = makeFoley(ctx);
    await foley.unlock();
    foley.setMuted(false);
    foley.ingestTick(telemetryFields({ 10: 900, 17: 50 }), 0.05);
    const gainStart = ctx.gains.length;
    const oscStart = ctx.oscillators.length;
    foley.renderFrame(1000);
    const voiceGain = ctx.gains[gainStart];
    const voiceOsc = ctx.oscillators[oscStart];
    const { gateGain, noiseBedGains } = foleyBuses(ctx);
    const sandGain = noiseBedGains[0];
    ctx.clearParamEvents();
    ctx.currentTime = 2;

    foley.setPaused(true);
    const gateDown = findEvents(gateGain.gain, "linearRampToValueAtTime");
    expect(gateDown).toHaveLength(1);
    expect(gateDown[0].value).toBe(0);
    expect(gateDown[0].time).toBeCloseTo(2.08, 10);
    expect(findEvents(gateGain.gain, "cancelAndHoldAtTime")).toHaveLength(1);

    expect(
      findEvents(voiceGain.gain, "cancelScheduledValues").length,
    ).toBeGreaterThan(0);
    expect(
      findEvents(voiceGain.gain, "setValueAtTime").some(
        (event) => event.value === 0 && Math.abs(event.time - 2) < 1e-9,
      ),
    ).toBe(true);
    expect(
      voiceOsc.stopTimes.some((time) => Math.abs(time - 2.005) < 1e-9),
    ).toBe(true);
    const sandResets = findEvents(sandGain.gain, "setTargetAtTime");
    expect(sandResets.length).toBeGreaterThan(0);
    expect(sandResets[sandResets.length - 1].target).toBe(0);
    expect(sandResets[sandResets.length - 1].startTime).toBeCloseTo(2, 10);

    gateGain.gain.events.length = 0;
    ctx.currentTime = 3;
    foley.setPaused(false);
    const gateUp = findEvents(gateGain.gain, "linearRampToValueAtTime");
    expect(gateUp).toHaveLength(1);
    expect(gateUp[0].value).toBe(1);
    expect(gateUp[0].time).toBeCloseTo(3.02, 10);

    // A repeat call is a no-op.
    gateGain.gain.events.length = 0;
    foley.setPaused(false);
    expect(gateGain.gain.events).toHaveLength(0);
  });

  test("renderFrame skips work and clears accumulation while paused, hidden, or not running", async () => {
    const ctx = new FakeAudioContext();
    const { foley } = makeFoley(ctx);
    await foley.unlock();
    foley.setMuted(false);

    foley.setPaused(true);
    foley.ingestTick(telemetryFields({ 10: 900, 17: 50 }), 0.05);
    ctx.clearParamEvents();
    const oscPaused = ctx.oscillators.length;
    const bufPaused = ctx.bufferSources.length;
    foley.renderFrame(1000);
    expect(ctx.paramEventCount()).toBe(0);
    expect(ctx.oscillators.length).toBe(oscPaused);
    expect(ctx.bufferSources.length).toBe(bufPaused);

    // Unpausing does not resurrect activity ingested while paused.
    foley.setPaused(false);
    ctx.clearParamEvents();
    foley.renderFrame(1100);
    expect(ctx.paramEventCount()).toBe(0);
    expect(ctx.oscillators.length).toBe(oscPaused);

    foley.setHidden(true);
    foley.ingestTick(telemetryFields({ 10: 900, 17: 50 }), 0.05);
    ctx.clearParamEvents();
    const oscHidden = ctx.oscillators.length;
    foley.renderFrame(1200);
    expect(ctx.paramEventCount()).toBe(0);
    expect(ctx.oscillators.length).toBe(oscHidden);

    foley.setHidden(false);
    ctx.clearParamEvents();
    foley.renderFrame(1300);
    expect(ctx.paramEventCount()).toBe(0);
    expect(ctx.oscillators.length).toBe(oscHidden);

    ctx.state = "suspended";
    foley.ingestTick(telemetryFields({ 10: 900, 17: 50 }), 0.05);
    ctx.clearParamEvents();
    const oscSuspended = ctx.oscillators.length;
    foley.renderFrame(1400);
    expect(ctx.paramEventCount()).toBe(0);
    expect(ctx.oscillators.length).toBe(oscSuspended);

    ctx.state = "running";
    ctx.clearParamEvents();
    foley.renderFrame(1500);
    expect(ctx.paramEventCount()).toBe(0);
    expect(ctx.oscillators.length).toBe(oscSuspended);
  });

  test("setHidden suspends the context after 400ms", async () => {
    vi.useFakeTimers();
    const ctx = new FakeAudioContext();
    const { foley } = makeFoley(ctx);
    await foley.unlock();
    foley.setMuted(false);
    const { gateGain } = foleyBuses(ctx);
    ctx.clearParamEvents();

    foley.setHidden(true);
    const gateDown = findEvents(gateGain.gain, "linearRampToValueAtTime");
    expect(gateDown).toHaveLength(1);
    expect(gateDown[0].value).toBe(0);
    expect(gateDown[0].time).toBeCloseTo(0.08, 10);
    expect(ctx.suspend).not.toHaveBeenCalled();

    vi.advanceTimersByTime(399);
    expect(ctx.suspend).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(ctx.suspend).toHaveBeenCalledTimes(1);
    expect(ctx.state).toBe("suspended");
  });

  test("becoming visible cancels a pending hidden suspend", async () => {
    vi.useFakeTimers();
    const ctx = new FakeAudioContext();
    const { foley } = makeFoley(ctx);
    await foley.unlock();
    foley.setMuted(false);
    const { gateGain } = foleyBuses(ctx);
    ctx.clearParamEvents();

    foley.setHidden(true);
    vi.advanceTimersByTime(200);
    expect(ctx.suspend).not.toHaveBeenCalled();
    foley.setHidden(false);
    const gateUp = findEvents(gateGain.gain, "linearRampToValueAtTime").filter(
      (event) => event.value === 1,
    );
    expect(gateUp).toHaveLength(1);
    expect(gateUp[0].time).toBeCloseTo(0.02, 10);
    vi.advanceTimersByTime(1000);
    expect(ctx.suspend).not.toHaveBeenCalled();
    expect(ctx.resume).toHaveBeenCalledTimes(1);
  });

  test("resumes the context when becoming visible after suspend", async () => {
    vi.useFakeTimers();
    const ctx = new FakeAudioContext();
    const { foley } = makeFoley(ctx);
    await foley.unlock();
    foley.setMuted(false);

    foley.setHidden(true);
    vi.advanceTimersByTime(400);
    expect(ctx.suspend).toHaveBeenCalledTimes(1);
    expect(ctx.state).toBe("suspended");

    foley.setHidden(false);
    expect(ctx.resume).toHaveBeenCalledTimes(2);
    expect(ctx.state).toBe("running");
  });

  test("honors a custom hiddenSuspendMs", async () => {
    vi.useFakeTimers();
    const ctx = new FakeAudioContext();
    const { foley } = makeFoley(ctx, { hiddenSuspendMs: 1000 });
    await foley.unlock();
    foley.setMuted(false);

    foley.setHidden(true);
    vi.advanceTimersByTime(999);
    expect(ctx.suspend).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(ctx.suspend).toHaveBeenCalledTimes(1);
    expect(ctx.state).toBe("suspended");
  });

  test("hides before unlock and schedules suspend after the graph is built", async () => {
    vi.useFakeTimers();
    const ctx = new FakeAudioContext();
    const { foley, factory } = makeFoley(ctx);
    expect(() => foley.setHidden(true)).not.toThrow();
    expect(factory).not.toHaveBeenCalled();
    await foley.unlock();
    expect(factory).not.toHaveBeenCalled();
    expect(ctx.state).toBe("suspended");

    foley.setMuted(false);
    expect(factory).toHaveBeenCalledTimes(1);
    expect(ctx.state).toBe("running");
    expect(foley.getState().unlocked).toBe(true);
    const { gateGain } = foleyBuses(ctx);
    expect(findEvents(gateGain.gain, "linearRampToValueAtTime")).toHaveLength(
      0,
    );

    vi.advanceTimersByTime(399);
    expect(ctx.suspend).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(ctx.suspend).toHaveBeenCalledTimes(1);
    expect(ctx.state).toBe("suspended");
  });

  test("flushForSceneSwitch resets beds, fades voices, and clears accumulation", async () => {
    const ctx = new FakeAudioContext();
    const { foley } = makeFoley(ctx);
    await foley.unlock();
    foley.setMuted(false);
    ctx.currentTime = 1;
    foley.ingestTick(telemetryFields({ 10: 900, 17: 50 }), 0.05);
    const gainStart = ctx.gains.length;
    const oscStart = ctx.oscillators.length;
    const bufStart = ctx.bufferSources.length;
    foley.renderFrame(1000);
    const voiceGain = ctx.gains[gainStart];
    const voiceOsc = ctx.oscillators[oscStart];
    const voiceNoise = ctx.bufferSources[bufStart];
    const { noiseBedGains } = foleyBuses(ctx);
    const sandGain = noiseBedGains[0];
    ctx.clearParamEvents();

    foley.flushForSceneSwitch();
    const voiceRamps = findEvents(
      voiceGain.gain,
      "exponentialRampToValueAtTime",
    );
    expect(
      voiceRamps.some(
        (event) => event.value === 0.0001 && Math.abs(event.time - 1.02) < 1e-9,
      ),
    ).toBe(true);
    expect(
      voiceOsc.stopTimes.some((time) => Math.abs(time - 1.025) < 1e-9),
    ).toBe(true);
    expect(
      voiceNoise.stopTimes.some((time) => Math.abs(time - 1.025) < 1e-9),
    ).toBe(true);
    const sandResets = findEvents(sandGain.gain, "setTargetAtTime");
    expect(sandResets.length).toBeGreaterThan(0);
    expect(sandResets[sandResets.length - 1].target).toBe(0);
    expect(sandResets[sandResets.length - 1].startTime).toBeCloseTo(1, 10);
    expect(sandResets[sandResets.length - 1].timeConstant).toBeCloseTo(
      NOISE_BED_CONFIGS[0].tauS[1],
      10,
    );

    ctx.clearParamEvents();
    const oscCount = ctx.oscillators.length;
    const bufCount = ctx.bufferSources.length;
    foley.renderFrame(2000);
    expect(ctx.paramEventCount()).toBe(0);
    expect(ctx.oscillators.length).toBe(oscCount);
    expect(ctx.bufferSources.length).toBe(bufCount);
  });

  test("dispose is idempotent and closes the context once", async () => {
    const ctx = new FakeAudioContext();
    const { foley, factory } = makeFoley(ctx);
    await foley.unlock();
    expect(factory).not.toHaveBeenCalled();
    foley.setMuted(false);
    expect(factory).toHaveBeenCalledTimes(1);
    const buses = foleyBuses(ctx);

    foley.dispose();
    expect(ctx.close).toHaveBeenCalledTimes(1);
    expect(ctx.state).toBe("closed");
    expect(buses.noiseBedGains[0].disconnectCount).toBeGreaterThan(0);
    expect(() => foley.dispose()).not.toThrow();
    expect(ctx.close).toHaveBeenCalledTimes(1);
    expect(factory).toHaveBeenCalledTimes(1);
    expect(foley.getState()).toMatchObject({
      muted: true,
      running: false,
      unlocked: false,
    });
  });

  test("dispose before unlock is safe", async () => {
    const ctx = new FakeAudioContext();
    const { foley, factory } = makeFoley(ctx);
    await foley.unlock();
    expect(factory).not.toHaveBeenCalled();
    expect(() => foley.dispose()).not.toThrow();
    expect(factory).not.toHaveBeenCalled();
    expect(ctx.close).not.toHaveBeenCalled();
    expect(foley.getState()).toMatchObject({
      muted: true,
      running: false,
      unlocked: false,
    });
  });

  test("methods are safe no-ops after dispose", async () => {
    const ctx = new FakeAudioContext();
    const { foley, factory } = makeFoley(ctx, { storage: new MemoryStorage() });
    await foley.unlock();
    expect(factory).not.toHaveBeenCalled();
    foley.setMuted(false);
    expect(factory).toHaveBeenCalledTimes(1);
    foley.dispose();
    const oscCount = ctx.oscillators.length;
    const bufCount = ctx.bufferSources.length;
    const gainCount = ctx.gains.length;

    await expect(foley.unlock()).resolves.toBeUndefined();
    expect(factory).toHaveBeenCalledTimes(1);
    expect(() => {
      foley.setMuted(false);
      foley.setVolume(0.25);
      foley.ingestTick(telemetryFields({ 10: 500, 17: 100 }), 0.05);
      foley.renderFrame(1000);
      foley.setHidden(true);
      foley.setPaused(true);
      foley.flushForSceneSwitch();
      foley.playDetentClick(1000);
      foley.detentTick(1);
    }).not.toThrow();
    expect(ctx.oscillators.length).toBe(oscCount);
    expect(ctx.bufferSources.length).toBe(bufCount);
    expect(ctx.gains.length).toBe(gainCount);
    expect(foley.getState()).toMatchObject({
      muted: true,
      running: false,
      unlocked: false,
    });
  });

  test("dispose clears a pending hidden suspend timer", async () => {
    vi.useFakeTimers();
    const ctx = new FakeAudioContext();
    const { foley } = makeFoley(ctx);
    await foley.unlock();
    foley.setMuted(false);
    foley.setHidden(true);
    foley.dispose();
    vi.advanceTimersByTime(1000);
    expect(ctx.suspend).not.toHaveBeenCalled();
  });
});
