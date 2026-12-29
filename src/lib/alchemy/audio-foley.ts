/**
 * Procedural WebAudio foley for the falling-sand alchemy sim.
 *
 * Topology: 5 continuous noise beds (fields 10..14) + 2 harmonic beds
 * (15 electric, 16 laser) + <=16 one-shot voices (oneShotBus 0.90) + detent
 * ticks -> headroomBus (0.75) -> DynamicsCompressorNode (-16 dB, knee 12,
 * ratio 3, atk 4 ms, rel 160 ms) -> masterGain (user volume/mute, tau 12 ms)
 * -> gateGain (lifecycle fade, atk 20 ms, rel 80 ms) -> destination.
 *
 * Zero external assets. The cosmetic PRNG is seeded separately from the
 * simulation PRNG and never touches simulation state. The WebAudio graph is
 * built lazily on first unmute or unlock while unmuted; a muted controller
 * never creates a context or touches a node.
 */

// ---------------------------------------------------------------------------
// Section A: cosmetic PRNG and seamless noise loop buffers
// ---------------------------------------------------------------------------

export const NOISE_LOOP_SECONDS = 3;
export const NOISE_CROSSFADE_SECONDS = 0.1;
export const NOISE_WARMUP_SECONDS = 1.0;
export const NOISE_TARGET_RMS = 0.24;
export const NOISE_PEAK_LIMIT = 0.98;
export const DEFAULT_WHITE_SEED = 0xa1c4e5d3;
export const DEFAULT_PINK_SEED = 0x51f15eed;

const FALLBACK_SAMPLE_RATE = 48000;
const MIN_SAMPLE_RATE = 8000;
const MAX_SAMPLE_RATE = 192000;
const LIMITER_KNEE_RATIO = 0.8;

interface NoisePcmPair {
  white: Float32Array;
  pink: Float32Array;
}

const noiseBufferCache = new Map<string, NoisePcmPair>();

export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;

  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function sanitizeSampleRate(sampleRate: number): number {
  if (!Number.isFinite(sampleRate)) {
    return FALLBACK_SAMPLE_RATE;
  }
  const rounded = Math.round(sampleRate);
  if (rounded < MIN_SAMPLE_RATE || rounded > MAX_SAMPLE_RATE) {
    return FALLBACK_SAMPLE_RATE;
  }
  return rounded;
}

function applyPinkFilter(samples: Float32Array): void {
  let b0 = 0;
  let b1 = 0;
  let b2 = 0;
  let b3 = 0;
  let b4 = 0;
  let b5 = 0;
  let b6 = 0;

  for (let i = 0; i < samples.length; i += 1) {
    const white = samples[i];
    b0 = 0.99886 * b0 + white * 0.0555179;
    b1 = 0.99332 * b1 + white * 0.0750759;
    b2 = 0.969 * b2 + white * 0.153852;
    b3 = 0.8665 * b3 + white * 0.3104856;
    b4 = 0.55 * b4 + white * 0.5329522;
    b5 = -0.7616 * b5 - white * 0.016898;
    const pink = b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362;
    b6 = white * 0.115926;
    samples[i] = pink;
  }
}

function foldSeamlessLoop(
  raw: Float32Array,
  warmupSamples: number,
  loopSamples: number,
  crossfadeSamples: number,
): Float32Array {
  const output = new Float32Array(loopSamples);
  const fadeSamples = Math.min(crossfadeSamples, loopSamples);
  const halfPi = Math.PI / 2;

  for (let i = 0; i < fadeSamples; i += 1) {
    const theta = (i / fadeSamples) * halfPi;
    const head = raw[warmupSamples + i];
    const tail = raw[warmupSamples + loopSamples + i];
    output[i] = head * Math.sin(theta) + tail * Math.cos(theta);
  }

  for (let i = fadeSamples; i < loopSamples; i += 1) {
    output[i] = raw[warmupSamples + i];
  }

  return output;
}

function normalizeAndLimit(samples: Float32Array): void {
  const count = samples.length;
  let sumOfSquares = 0;

  for (let i = 0; i < count; i += 1) {
    const value = samples[i];
    if (Number.isFinite(value)) {
      sumOfSquares += value * value;
    }
  }

  const rms = Math.sqrt(sumOfSquares / count);
  if (rms > 0) {
    const gain = NOISE_TARGET_RMS / rms;
    for (let i = 0; i < count; i += 1) {
      samples[i] *= gain;
    }
  }

  const limit = NOISE_PEAK_LIMIT;
  let peak = 0;

  for (let i = 0; i < count; i += 1) {
    const magnitude = Math.abs(samples[i]);
    if (Number.isFinite(magnitude) && magnitude > peak) {
      peak = magnitude;
    }
  }

  if (peak > limit) {
    const knee = limit * LIMITER_KNEE_RATIO;
    const headroom = limit - knee;

    for (let i = 0; i < count; i += 1) {
      const value = samples[i];
      if (!Number.isFinite(value)) {
        samples[i] = 0;
        continue;
      }
      const magnitude = Math.abs(value);
      if (magnitude > knee) {
        const compressed =
          knee + headroom * Math.tanh((magnitude - knee) / headroom);
        samples[i] = value < 0 ? -compressed : compressed;
      }
    }
  }

  for (let i = 0; i < count; i += 1) {
    const value = samples[i];
    if (!Number.isFinite(value)) {
      samples[i] = 0;
    } else if (value > limit) {
      samples[i] = limit;
    } else if (value < -limit) {
      samples[i] = -limit;
    }
  }
}

export function generateNoiseBuffers(
  sampleRate: number,
  seedWhite: number = DEFAULT_WHITE_SEED,
  seedPink: number = DEFAULT_PINK_SEED,
): { white: Float32Array; pink: Float32Array } {
  const safeSampleRate = sanitizeSampleRate(sampleRate);
  const whiteSeed = seedWhite >>> 0;
  const pinkSeed = seedPink >>> 0;
  const cacheKey = `${safeSampleRate}:${whiteSeed}:${pinkSeed}`;
  const cached = noiseBufferCache.get(cacheKey);

  if (cached) {
    return cached;
  }

  const loopSamples = Math.max(
    1,
    Math.round(NOISE_LOOP_SECONDS * safeSampleRate),
  );
  const crossfadeSamples = Math.min(
    loopSamples,
    Math.max(1, Math.round(NOISE_CROSSFADE_SECONDS * safeSampleRate)),
  );
  const warmupSamples = Math.max(
    0,
    Math.round(NOISE_WARMUP_SECONDS * safeSampleRate),
  );
  const rawLength = warmupSamples + loopSamples + crossfadeSamples;

  const whiteRaw = new Float32Array(rawLength);
  const pinkRaw = new Float32Array(rawLength);
  const whiteRandom = mulberry32(whiteSeed);
  const pinkRandom = mulberry32(pinkSeed);

  for (let i = 0; i < rawLength; i += 1) {
    whiteRaw[i] = whiteRandom() * 2 - 1;
    pinkRaw[i] = pinkRandom() * 2 - 1;
  }

  applyPinkFilter(pinkRaw);

  const white = foldSeamlessLoop(
    whiteRaw,
    warmupSamples,
    loopSamples,
    crossfadeSamples,
  );
  const pink = foldSeamlessLoop(
    pinkRaw,
    warmupSamples,
    loopSamples,
    crossfadeSamples,
  );

  normalizeAndLimit(white);
  normalizeAndLimit(pink);

  const buffers: NoisePcmPair = { white, pink };
  noiseBufferCache.set(cacheKey, buffers);
  return buffers;
}

export function clearNoiseBufferCache(): void {
  noiseBufferCache.clear();
}

// ---------------------------------------------------------------------------
// Section B: continuous noise beds (fields 10..14)
// ---------------------------------------------------------------------------

export interface AudioBufferPair {
  white: AudioBuffer;
  pink: AudioBuffer;
}

export interface NoiseLfoSpec {
  readonly rateHz: number;
  readonly depthHz: number;
}

export interface NoiseFilterSpec {
  readonly kind: "lowpass" | "highpass" | "bandpass";
  readonly q: number;
  readonly freq: number | readonly [number, number];
  readonly lfo?: NoiseLfoSpec;
}

export interface NoiseTremoloSpec {
  readonly base: number;
  readonly depth: number;
  readonly rateHz: number;
}

export interface NoisePathSpec {
  readonly source: "white" | "pink";
  readonly filters: readonly NoiseFilterSpec[];
  readonly tremolo?: NoiseTremoloSpec;
  readonly trim: number;
}

export interface NoiseBedConfig {
  readonly slot: number;
  readonly key: "sand" | "water" | "fire" | "steam" | "acid";
  readonly rNorm: number;
  readonly kSat: number;
  readonly emaMs: readonly [number, number];
  readonly tauS: readonly [number, number];
  readonly maxGain: number;
  readonly paths: readonly NoisePathSpec[];
}

// Exact configs for slots 10..14. Filter Q is dB for lowpass/highpass and
// linear for bandpass, per Web Audio's parameter semantics.
export const NOISE_BED_CONFIGS: readonly NoiseBedConfig[] = [
  {
    slot: 10,
    key: "sand",
    rNorm: 1800,
    kSat: 1,
    emaMs: [40, 70],
    tauS: [0.018, 0.16],
    maxGain: 0.3981,
    paths: [
      {
        source: "white",
        filters: [
          { kind: "highpass", q: -3, freq: 450 },
          {
            kind: "bandpass",
            q: 0.9,
            freq: [1450, 2200],
            lfo: { rateHz: 0.13, depthHz: 60 },
          },
        ],
        trim: 1,
      },
      {
        source: "pink",
        filters: [{ kind: "lowpass", q: 0, freq: [360, 600] }],
        trim: 0.45,
      },
    ],
  },
  {
    slot: 11,
    key: "water",
    rNorm: 1200,
    kSat: 0.9,
    emaMs: [50, 80],
    tauS: [0.022, 0.18],
    maxGain: 0.4467,
    paths: [
      {
        source: "pink",
        filters: [
          { kind: "highpass", q: -3, freq: 160 },
          {
            kind: "bandpass",
            q: 0.7,
            freq: [520, 1350],
            lfo: { rateHz: 0.17, depthHz: 90 },
          },
        ],
        trim: 1,
      },
      {
        source: "white",
        filters: [{ kind: "bandpass", q: 1.2, freq: [1800, 2700] }],
        trim: 0.26,
      },
    ],
  },
  {
    slot: 12,
    key: "fire",
    rNorm: 2400,
    kSat: 1.1,
    emaMs: [60, 80],
    tauS: [0.025, 0.2],
    maxGain: 0.4732,
    paths: [
      {
        source: "pink",
        filters: [{ kind: "lowpass", q: 1.5, freq: [240, 500] }],
        tremolo: { base: 0.86, depth: 0.1, rateHz: 0.19 },
        trim: 1,
      },
      {
        source: "white",
        filters: [
          { kind: "highpass", q: -2, freq: 1500 },
          { kind: "lowpass", q: -1, freq: [4200, 6400] },
        ],
        tremolo: { base: 0.8, depth: 0.12, rateHz: 5.3 },
        trim: 0.3,
      },
    ],
  },
  {
    slot: 13,
    key: "steam",
    rNorm: 800,
    kSat: 1,
    emaMs: [40, 70],
    tauS: [0.014, 0.14],
    maxGain: 0.335,
    paths: [
      {
        source: "white",
        filters: [
          { kind: "highpass", q: -2, freq: 2000 },
          {
            kind: "bandpass",
            q: 0.65,
            freq: [2600, 5200],
            lfo: { rateHz: 0.21, depthHz: 80 },
          },
        ],
        trim: 1,
      },
      {
        source: "pink",
        filters: [
          {
            kind: "bandpass",
            q: 6,
            freq: [1000, 1600],
            lfo: { rateHz: 0.11, depthHz: 22 },
          },
        ],
        trim: 0.55,
      },
    ],
  },
  {
    slot: 14,
    key: "acid",
    rNorm: 500,
    kSat: 0.9,
    emaMs: [50, 80],
    tauS: [0.016, 0.15],
    maxGain: 0.2985,
    paths: [
      {
        source: "pink",
        filters: [
          {
            kind: "bandpass",
            q: 1.8,
            freq: [700, 1500],
            lfo: { rateHz: 0.33, depthHz: 55 },
          },
        ],
        trim: 1,
      },
      {
        source: "white",
        filters: [{ kind: "highpass", q: -2, freq: 3200 }],
        trim: 0.28,
      },
    ],
  },
];

export interface NoiseBed {
  readonly config: NoiseBedConfig;
  /**
   * Advance EMA and automation for a non-zero-tick frame. `n` is the
   * saturated level already computed by the controller: x / (x + kSat).
   */
  push(n: number, elapsedSimSeconds: number, nowSec: number): void;
  /** Flush EMA to zero and retarget bed gain to 0. */
  reset(nowSec: number): void;
  dispose(): void;
  getDebug(): {
    ema: number;
    gainTarget: number;
    filterTargets: readonly number[];
  };
}

const NOISE_BED_GAIN_DEZIP = 0.002;
const NOISE_BED_FREQ_DEZIP_HZ = 15;
const NOISE_BED_FILTER_TAU_S = 0.04;
const NOISE_BED_MAX_STEP_MS = 250;

function noiseBedClamp01(value: number): number {
  if (!Number.isFinite(value) || value <= 0) {
    return 0;
  }
  if (value >= 1) {
    return 1;
  }
  return value;
}

interface NoiseBedFilterRuntime {
  readonly filter: BiquadFilterNode;
  readonly range: readonly [number, number];
  lastTarget: number;
}

interface NoiseBedGraph {
  readonly bedGain: GainNode;
  readonly filters: NoiseBedFilterRuntime[];
  readonly sources: AudioScheduledSourceNode[];
  readonly nodes: AudioNode[];
}

function createNoiseBedGraph(
  ctx: BaseAudioContext,
  buffers: AudioBufferPair,
  config: NoiseBedConfig,
  output: AudioNode,
): NoiseBedGraph {
  const nodes: AudioNode[] = [];
  const sources: AudioScheduledSourceNode[] = [];
  const filters: NoiseBedFilterRuntime[] = [];

  const bedGain = ctx.createGain();
  bedGain.gain.value = 0;
  bedGain.connect(output);
  nodes.push(bedGain);

  for (const path of config.paths) {
    const source = ctx.createBufferSource();
    const buffer = path.source === "white" ? buffers.white : buffers.pink;
    source.buffer = buffer;
    source.loop = true;
    source.loopStart = 0;
    source.loopEnd = buffer.duration;
    nodes.push(source);
    sources.push(source);

    let tail: AudioNode = source;

    for (const filterSpec of path.filters) {
      const filter = ctx.createBiquadFilter();
      filter.type = filterSpec.kind;
      filter.Q.value = filterSpec.q;

      let range: readonly [number, number] | null = null;
      let initialFreq: number;
      if (typeof filterSpec.freq === "number") {
        initialFreq = filterSpec.freq;
      } else {
        range = filterSpec.freq;
        initialFreq = filterSpec.freq[0];
      }
      filter.frequency.value = initialFreq;

      if (range !== null) {
        filters.push({ filter, range, lastTarget: initialFreq });
      }

      tail.connect(filter);
      tail = filter;
      nodes.push(filter);

      const lfo = filterSpec.lfo;
      if (lfo !== undefined) {
        const lfoOsc = ctx.createOscillator();
        lfoOsc.type = "sine";
        lfoOsc.frequency.value = lfo.rateHz;

        const lfoDepth = ctx.createGain();
        lfoDepth.gain.value = lfo.depthHz;

        lfoOsc.connect(lfoDepth);
        lfoDepth.connect(filter.frequency);
        nodes.push(lfoOsc, lfoDepth);
        sources.push(lfoOsc);
      }
    }

    const tremolo = path.tremolo;
    if (tremolo !== undefined) {
      const tremoloGain = ctx.createGain();
      tremoloGain.gain.value = tremolo.base;
      tail.connect(tremoloGain);
      tail = tremoloGain;
      nodes.push(tremoloGain);

      const tremoloOsc = ctx.createOscillator();
      tremoloOsc.type = "sine";
      tremoloOsc.frequency.value = tremolo.rateHz;

      const tremoloDepth = ctx.createGain();
      tremoloDepth.gain.value = tremolo.depth;

      tremoloOsc.connect(tremoloDepth);
      tremoloDepth.connect(tremoloGain.gain);
      nodes.push(tremoloOsc, tremoloDepth);
      sources.push(tremoloOsc);
    }

    const trim = ctx.createGain();
    trim.gain.value = path.trim;
    tail.connect(trim);
    trim.connect(bedGain);
    nodes.push(trim);
  }

  for (const source of sources) {
    source.start(0);
  }

  return { bedGain, filters, sources, nodes };
}

class NoiseBedVoice implements NoiseBed {
  readonly config: NoiseBedConfig;
  private graph: NoiseBedGraph | null;
  private ema = 0;
  private gainTarget = 0;
  private lastGainTarget = 0;
  private hasPushed = false;
  private disposed = false;

  constructor(
    ctx: BaseAudioContext,
    buffers: AudioBufferPair,
    config: NoiseBedConfig,
    output: AudioNode,
  ) {
    this.config = config;
    this.graph = createNoiseBedGraph(ctx, buffers, config, output);
  }

  push(n: number, elapsedSimSeconds: number, nowSec: number): void {
    if (this.disposed) {
      return;
    }
    const graph = this.graph;
    if (graph === null) {
      return;
    }

    const target = noiseBedClamp01(n);
    const dtMs = Number.isFinite(elapsedSimSeconds)
      ? Math.min(Math.max(elapsedSimSeconds * 1000, 0), NOISE_BED_MAX_STEP_MS)
      : 0;

    const lastEma = this.ema;
    const timeConstantMs =
      target > this.ema ? this.config.emaMs[0] : this.config.emaMs[1];
    const alpha =
      timeConstantMs > 0 && dtMs > 0 ? 1 - Math.exp(-dtMs / timeConstantMs) : 0;
    this.ema = noiseBedClamp01(this.ema + (target - this.ema) * alpha);
    this.gainTarget = this.ema * this.config.maxGain;

    const deltaGain = Math.abs(this.gainTarget - this.lastGainTarget);
    // First push bypasses the deadband for a nonzero gain target.
    const firstGain = !this.hasPushed && deltaGain > 0;
    if (deltaGain >= NOISE_BED_GAIN_DEZIP || firstGain) {
      const rising = this.ema >= lastEma;
      const tau = rising ? this.config.tauS[0] : this.config.tauS[1];
      graph.bedGain.gain.setTargetAtTime(this.gainTarget, nowSec, tau);
      this.lastGainTarget = this.gainTarget;
    }
    this.hasPushed = true;

    for (const entry of graph.filters) {
      const [lo, hi] = entry.range;
      const freq = lo + (hi - lo) * this.ema;
      if (Math.abs(freq - entry.lastTarget) >= NOISE_BED_FREQ_DEZIP_HZ) {
        entry.filter.frequency.setTargetAtTime(
          freq,
          nowSec,
          NOISE_BED_FILTER_TAU_S,
        );
        entry.lastTarget = freq;
      }
    }
  }

  reset(nowSec: number): void {
    if (this.disposed) {
      return;
    }
    const graph = this.graph;
    if (graph === null) {
      return;
    }

    this.ema = 0;
    this.gainTarget = 0;
    this.lastGainTarget = 0;

    graph.bedGain.gain.setTargetAtTime(0, nowSec, this.config.tauS[1]);

    // Retarget mapped filters to the ema=0 endpoint; the 15 Hz deadband still applies.
    for (const entry of graph.filters) {
      const [lo] = entry.range;
      if (Math.abs(lo - entry.lastTarget) >= NOISE_BED_FREQ_DEZIP_HZ) {
        entry.filter.frequency.setTargetAtTime(
          lo,
          nowSec,
          NOISE_BED_FILTER_TAU_S,
        );
        entry.lastTarget = lo;
      }
    }
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    const graph = this.graph;
    this.graph = null;
    if (graph === null) {
      return;
    }

    for (const source of graph.sources) {
      try {
        source.stop();
      } catch {
        // Already stopped or never started.
      }
    }
    for (const node of graph.nodes) {
      try {
        node.disconnect();
      } catch {
        // Already disconnected.
      }
    }

    graph.sources.length = 0;
    graph.nodes.length = 0;
    graph.filters.length = 0;
  }

  getDebug(): {
    ema: number;
    gainTarget: number;
    filterTargets: readonly number[];
  } {
    const graph = this.graph;
    return {
      ema: this.ema,
      gainTarget: this.gainTarget,
      filterTargets:
        graph === null ? [] : graph.filters.map((entry) => entry.lastTarget),
    };
  }
}

export function createNoiseBed(
  ctx: BaseAudioContext,
  buffers: AudioBufferPair,
  config: NoiseBedConfig,
  output: AudioNode,
): NoiseBed {
  return new NoiseBedVoice(ctx, buffers, config, output);
}

// ---------------------------------------------------------------------------
// Section C: harmonic beds (15 electric, 16 laser) and the master bus
// ---------------------------------------------------------------------------

export interface HarmonicBedConfig {
  readonly slot: 15 | 16;
  readonly key: "electric" | "laser";
  readonly rNorm: number;
  readonly maxGain: number;
  readonly tauS: readonly [number, number];
}

const ELECTRIC_BED_CONFIG: HarmonicBedConfig = {
  slot: 15,
  key: "electric",
  rNorm: 180,
  maxGain: 0.16,
  tauS: [0.02, 0.14],
};

const LASER_BED_CONFIG: HarmonicBedConfig = {
  slot: 16,
  key: "laser",
  rNorm: 600,
  maxGain: 0.09,
  tauS: [0.02, 0.12],
};

export const HARMONIC_BED_CONFIGS: readonly HarmonicBedConfig[] = [
  ELECTRIC_BED_CONFIG,
  LASER_BED_CONFIG,
];

const HARMONIC_GAIN_DEZIP_THRESHOLD = 0.002;

export interface HarmonicBed {
  readonly config: HarmonicBedConfig;
  /** Advance gain automation for a non-zero-tick frame. */
  push(n: number, elapsedSimSeconds: number, nowSec: number): void;
  /** Retarget bed gain to 0 (scene switch / pause reset). */
  reset(nowSec: number): void;
  dispose(): void;
  getDebug(): { gainTarget: number };
}

function createHarmonicBedController(
  config: HarmonicBedConfig,
  bedGain: GainNode,
  oscillators: readonly OscillatorNode[],
  nodes: readonly AudioNode[],
): HarmonicBed {
  let disposed = false;
  let lastTarget = 0;

  return {
    config,
    push(n: number, elapsedSimSeconds: number, nowSec: number): void {
      void elapsedSimSeconds;
      if (disposed) {
        return;
      }
      const clamped = Math.min(1, Math.max(0, n));
      const target = clamped * config.maxGain;
      const delta = target - lastTarget;
      if (Math.abs(delta) >= HARMONIC_GAIN_DEZIP_THRESHOLD) {
        const tau = delta > 0 ? config.tauS[0] : config.tauS[1];
        bedGain.gain.setTargetAtTime(target, Math.max(0, nowSec), tau);
        lastTarget = target;
      }
    },
    reset(nowSec: number): void {
      if (disposed) {
        return;
      }
      bedGain.gain.setTargetAtTime(0, Math.max(0, nowSec), config.tauS[1]);
      lastTarget = 0;
    },
    dispose(): void {
      if (disposed) {
        return;
      }
      disposed = true;
      for (const oscillator of oscillators) {
        try {
          oscillator.stop();
        } catch {
          // Already stopped or context closed.
        }
      }
      for (const node of nodes) {
        try {
          node.disconnect();
        } catch {
          // Already disconnected.
        }
      }
    },
    getDebug(): { gainTarget: number } {
      return { gainTarget: lastTarget };
    },
  };
}

export function createElectricBed(
  ctx: BaseAudioContext,
  output: AudioNode,
): HarmonicBed {
  const config = ELECTRIC_BED_CONFIG;
  const mix = ctx.createGain();
  mix.gain.value = 1;

  const filter = ctx.createBiquadFilter();
  filter.type = "lowpass";
  filter.frequency.value = 250;
  filter.Q.value = 0.8;

  const bedGain = ctx.createGain();
  bedGain.gain.setValueAtTime(0, ctx.currentTime);

  const saw = ctx.createOscillator();
  saw.type = "sawtooth";
  saw.frequency.value = 60;
  const sawGain = ctx.createGain();
  sawGain.gain.value = 0.6;

  const sine120 = ctx.createOscillator();
  sine120.type = "sine";
  sine120.frequency.value = 120;
  const sine120Gain = ctx.createGain();
  sine120Gain.gain.value = 0.25;

  const sine180 = ctx.createOscillator();
  sine180.type = "sine";
  sine180.frequency.value = 180;
  const sine180Gain = ctx.createGain();
  sine180Gain.gain.value = 0.1;

  saw.connect(sawGain);
  sawGain.connect(mix);
  sine120.connect(sine120Gain);
  sine120Gain.connect(mix);
  sine180.connect(sine180Gain);
  sine180Gain.connect(mix);

  const lfo = ctx.createOscillator();
  lfo.type = "sine";
  lfo.frequency.value = 0.27;
  const lfoDepth = ctx.createGain();
  lfoDepth.gain.value = 12;
  lfo.connect(lfoDepth);
  lfoDepth.connect(filter.frequency);

  mix.connect(filter);
  filter.connect(bedGain);
  bedGain.connect(output);

  const oscillators: OscillatorNode[] = [saw, sine120, sine180, lfo];
  for (const oscillator of oscillators) {
    oscillator.start(0);
  }

  const nodes: AudioNode[] = [
    saw,
    sawGain,
    sine120,
    sine120Gain,
    sine180,
    sine180Gain,
    lfo,
    lfoDepth,
    mix,
    filter,
    bedGain,
  ];

  return createHarmonicBedController(config, bedGain, oscillators, nodes);
}

export function createLaserBed(
  ctx: BaseAudioContext,
  output: AudioNode,
): HarmonicBed {
  const config = LASER_BED_CONFIG;
  const mix = ctx.createGain();
  mix.gain.value = 1;

  // Highpass Q uses Web Audio dB units; -3 dB is Butterworth.
  const filter = ctx.createBiquadFilter();
  filter.type = "highpass";
  filter.frequency.value = 600;
  filter.Q.value = -3;

  const bedGain = ctx.createGain();
  bedGain.gain.setValueAtTime(0, ctx.currentTime);

  const harmonics: readonly {
    readonly baseHz: number;
    readonly cents: number;
    readonly level: number;
    readonly shimmerHz: number;
  }[] = [
    { baseHz: 880, cents: -3, level: 0.34, shimmerHz: 0.11 },
    { baseHz: 1760, cents: 4, level: 0.26, shimmerHz: 0.17 },
    { baseHz: 2640, cents: -2, level: 0.18, shimmerHz: 0.23 },
    { baseHz: 3520, cents: 5, level: 0.12, shimmerHz: 0.31 },
  ];

  const oscillators: OscillatorNode[] = [];
  const nodes: AudioNode[] = [];

  for (const harmonic of harmonics) {
    const osc = ctx.createOscillator();
    osc.type = "sine";
    osc.frequency.value = harmonic.baseHz * 2 ** (harmonic.cents / 1200);

    const levelGain = ctx.createGain();
    levelGain.gain.value = harmonic.level;

    const shimmerOsc = ctx.createOscillator();
    shimmerOsc.type = "sine";
    shimmerOsc.frequency.value = harmonic.shimmerHz;

    const shimmerDepth = ctx.createGain();
    shimmerDepth.gain.value = harmonic.level * 0.35;

    osc.connect(levelGain);
    levelGain.connect(mix);
    shimmerOsc.connect(shimmerDepth);
    shimmerDepth.connect(levelGain.gain);

    oscillators.push(osc, shimmerOsc);
    nodes.push(osc, levelGain, shimmerOsc, shimmerDepth);
  }

  mix.connect(filter);
  filter.connect(bedGain);
  bedGain.connect(output);
  nodes.push(mix, filter, bedGain);

  for (const oscillator of oscillators) {
    oscillator.start(0);
  }

  return createHarmonicBedController(config, bedGain, oscillators, nodes);
}

export interface MasterBus {
  readonly headroomBus: GainNode;
  readonly compressor: DynamicsCompressorNode;
  readonly masterGain: GainNode;
  readonly gateGain: GainNode;
  readonly oneShotBus: GainNode;
  dispose(): void;
}

/**
 * Build: oneShotBus(0.90) -> headroomBus(0.75) -> compressor -> masterGain
 * -> gateGain -> destination. `initialMasterGain` is set on masterGain at
 * creation (0 while muted, pow(vol, 1.5) when unmuted). gateGain starts at 0;
 * the controller ramps it on unlock/pause.
 */
export function createMasterBus(
  ctx: BaseAudioContext,
  destination: AudioNode,
  initialMasterGain: number,
): MasterBus {
  const oneShotBus = ctx.createGain();
  oneShotBus.gain.value = 0.9;

  const headroomBus = ctx.createGain();
  headroomBus.gain.value = 0.75;

  const compressor = ctx.createDynamicsCompressor();
  compressor.threshold.value = -16;
  compressor.knee.value = 12;
  compressor.ratio.value = 3;
  compressor.attack.value = 0.004;
  compressor.release.value = 0.16;

  const masterGain = ctx.createGain();
  const clampedInitial = Number.isNaN(initialMasterGain)
    ? 0
    : Math.min(1, Math.max(0, initialMasterGain));
  masterGain.gain.setValueAtTime(clampedInitial, ctx.currentTime);

  const gateGain = ctx.createGain();
  gateGain.gain.setValueAtTime(0, ctx.currentTime);

  oneShotBus.connect(headroomBus);
  headroomBus.connect(compressor);
  compressor.connect(masterGain);
  masterGain.connect(gateGain);
  gateGain.connect(destination);

  const nodes: AudioNode[] = [
    gateGain,
    masterGain,
    compressor,
    headroomBus,
    oneShotBus,
  ];
  let disposed = false;

  return {
    headroomBus,
    compressor,
    masterGain,
    gateGain,
    oneShotBus,
    dispose(): void {
      if (disposed) {
        return;
      }
      disposed = true;
      for (const node of nodes) {
        try {
          node.disconnect();
        } catch {
          // Already disconnected.
        }
      }
    },
  };
}

// ---------------------------------------------------------------------------
// Section D: bounded 16-voice one-shot pool and detent clicks
// ---------------------------------------------------------------------------

export type OneShotKind = "electric" | "laser" | "explosion" | "bio" | "glass";

export interface OneShotSpec {
  readonly kind: OneShotKind;
  readonly priority: number;
  readonly cooldownMs: number;
  readonly maxVoices: number;
  /** Layered transients fired per accepted request. */
  readonly spike: number;
}

export interface OneShotPool {
  /** Spawn a one-shot. Returns true when a voice was started (including a winning steal). */
  request(kind: OneShotKind, velocity: number, nowMs?: number): boolean;
  /** Immediate detent click into `clickTarget`. Pitch is clamped to 400..4000 Hz. */
  playDetentClick(pitchHz?: number): void;
  /** Throttled 18ms detent tick: +1 is 1980 Hz, -1 is 1620 Hz. Returns true if a click fired. */
  detentTick(dir: 1 | -1, nowMs?: number): boolean;
  /** Fade every active voice out over `fadeSec` (default 0.02) and stop its sources. */
  fadeAll(fadeSec?: number): void;
  /** Silence and stop every voice and detent click immediately. */
  stopAll(): void;
  /** Release finished voices. Also runs internally from onended and request(). */
  reap(nowSec?: number): void;
  getActiveCount(): number;
  getActiveCountFor(kind: OneShotKind): number;
  dispose(): void;
}

export const ONE_SHOT_MAX_VOICES = 16;

export const ONE_SHOT_SPECS: Readonly<Record<OneShotKind, OneShotSpec>> = {
  electric: {
    kind: "electric",
    priority: 60,
    cooldownMs: 50,
    maxVoices: 4,
    spike: 2,
  },
  laser: {
    kind: "laser",
    priority: 72,
    cooldownMs: 83,
    maxVoices: 3,
    spike: 3,
  },
  explosion: {
    kind: "explosion",
    priority: 100,
    cooldownMs: 167,
    maxVoices: 4,
    spike: 1,
  },
  bio: { kind: "bio", priority: 42, cooldownMs: 125, maxVoices: 3, spike: 1 },
  glass: {
    kind: "glass",
    priority: 82,
    cooldownMs: 125,
    maxVoices: 3,
    spike: 1,
  },
};

const GAIN_FLOOR = 0.0001;
const STEAL_FADE_SEC = 0.012;
const STOP_PAD_SEC = 0.005;

const DETENT_THROTTLE_MS = 18;
const DETENT_DECAY_SEC = 0.012;
const DETENT_STOP_SEC = 0.016;
const DETENT_PEAK = 0.045;
const DETENT_PITCH_UP = 1980;
const DETENT_PITCH_DOWN = 1620;
const DETENT_PITCH_MIN = 400;
const DETENT_PITCH_MAX = 4000;

// Recipe peaks are multiplied by velocity in [0, 1]. A single voice stays below
// roughly 0.9 so the headroom bus plus compressor catch stacked peaks.
const ELECTRIC_NOISE_PEAK = 0.28;
const ELECTRIC_BODY_PEAK = 0.16;
const ELECTRIC_BODY_DECAY_SEC = 0.045;
const ELECTRIC_STAGGER_SEC = 0.022;

const LASER_CHIRP_PEAK = 0.22;
const LASER_OVERTONE_PEAK = 0.08;
const LASER_OVERTONE_DECAY_SEC = 0.045;
const LASER_STAGGER_SEC = 0.028;
const LASER_END_RATIO = 0.18;

const EXPLOSION_SUB_PEAK = 0.55;
const EXPLOSION_SUB_START_HZ = 140;
const EXPLOSION_SUB_END_HZ = 32;
const EXPLOSION_SUB_SWEEP_SEC = 0.24;
const EXPLOSION_SUB_DECAY_SEC = 0.58;
const EXPLOSION_SUB_ATTACK_SEC = 0.005;
const EXPLOSION_SUB_STOP_SEC = 0.6;
const EXPLOSION_NOISE_PEAK = 0.3;
const EXPLOSION_NOISE_LP_START_HZ = 1800;
const EXPLOSION_NOISE_LP_END_HZ = 180;
const EXPLOSION_NOISE_SWEEP_SEC = 0.36;
const EXPLOSION_NOISE_DECAY_SEC = 0.36;
const EXPLOSION_NOISE_STOP_SEC = 0.38;
const EXPLOSION_NOISE_HP_HZ = 40;

const BIO_SINE_PEAK = 0.24;
const BIO_SINE_ATTACK_SEC = 0.01;
const BIO_SINE_DECAY_MIN_SEC = 0.45;
const BIO_SINE_DECAY_MAX_SEC = 0.65;
const BIO_SINE_TAIL_SEC = 0.02;
const BIO_OVERTONE_PEAK = 0.08;
const BIO_OVERTONE_DECAY_SEC = 0.16;
const BIO_OVERTONE_ATTACK_SEC = 0.004;
const BIO_OVERTONE_TAIL_SEC = 0.01;
const BIO_MAJOR_PROBABILITY = 0.65;
const BIO_PITCH_JITTER_CENTS = 12;

const GLASS_MODE_PEAK = 0.2;
const GLASS_MODE_ATTACK_SEC = 0.002;
const GLASS_MODE_TAIL_SEC = 0.02;
const GLASS_CLICK_PEAK = 0.12;
const GLASS_CLICK_DECAY_SEC = 0.012;
const GLASS_CLICK_ATTACK_SEC = 0.001;
const GLASS_CLICK_STOP_SEC = 0.022;
const GLASS_CLICK_HP_HZ = 3500;

// BiquadFilter Q is dB for highpass/lowpass and linear for bandpass.
const FILTER_BUTTERWORTH_Q_DB = -3;

// D major pentatonic (D5 E5 F#5 A5 B5 D6 E6).
const BIO_SCALE_D_MAJOR = [
  587.33, 659.25, 739.99, 880.0, 987.77, 1174.66, 1318.51,
] as const;
// F# minor pentatonic (F#5 A5 B5 C#6 E6).
const BIO_SCALE_FS_MINOR = [739.99, 880.0, 987.77, 1108.73, 1318.51] as const;

// D6, E6, F#6, A6.
const GLASS_FUNDAMENTALS = [1174.66, 1318.51, 1479.98, 1760.0] as const;

interface GlassMode {
  readonly ratio: number;
  readonly t60: number;
  readonly offset: number;
  readonly amp: number;
}

const GLASS_MODES: readonly GlassMode[] = [
  { ratio: 1.0, t60: 0.42, offset: 0, amp: 1.0 },
  { ratio: 2.76, t60: 0.24, offset: 0.004, amp: 0.55 },
  { ratio: 4.12, t60: 0.14, offset: 0.009, amp: 0.32 },
];

interface VoiceGraph {
  readonly gain: GainNode;
  readonly sources: AudioScheduledSourceNode[];
  readonly nodes: AudioNode[];
  readonly stopAt: number;
}

interface VoiceSlot {
  active: boolean;
  kind: OneShotKind;
  priority: number;
  /** Context time when the voice starts; may sit slightly in the future after a steal. */
  startedAt: number;
  /** Context time when the last source is scheduled to stop. */
  stopAt: number;
  gain: GainNode | null;
  sources: AudioScheduledSourceNode[];
  nodes: AudioNode[];
  /** Bumped on every occupant change so a stale onended cannot free a newer voice. */
  generation: number;
}

interface RetiringVoice {
  readonly gain: GainNode | null;
  readonly sources: AudioScheduledSourceNode[];
  readonly nodes: AudioNode[];
  stopAt: number;
}

interface DetentClick {
  readonly osc: OscillatorNode;
  readonly gain: GainNode;
  readonly stopAt: number;
}

function clamp(value: number, lo: number, hi: number): number {
  if (value < lo) return lo;
  if (value > hi) return hi;
  return value;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return clamp(value, 0, 1);
}

function unitRand(rng: () => number): number {
  return clamp01(rng());
}

function randRange(rng: () => number, lo: number, hi: number): number {
  return lo + (hi - lo) * unitRand(rng);
}

function pickFrom<T>(rng: () => number, items: readonly T[]): T {
  const index = Math.min(
    items.length - 1,
    Math.floor(unitRand(rng) * items.length),
  );
  return items[index];
}

function stopSource(source: AudioScheduledSourceNode, whenSec: number): void {
  try {
    source.stop(whenSec);
  } catch {
    // Already stopped, or a minimal test double that rejects a second stop.
  }
}

function disconnectNode(node: AudioNode): void {
  try {
    node.disconnect();
  } catch {
    // Already disconnected; some doubles throw instead of no-oping.
  }
}

function disconnectGraph(graph: {
  readonly nodes: readonly AudioNode[];
}): void {
  for (const node of graph.nodes) {
    disconnectNode(node);
  }
}

function silenceParam(param: AudioParam, nowSec: number): void {
  try {
    param.cancelScheduledValues(nowSec);
    param.setValueAtTime(0, nowSec);
  } catch {
    // Minimal test doubles may omit cancelScheduledValues.
    param.value = 0;
  }
}

/** Fade a gain to near silence without clicks, holding whatever value is live at `nowSec`. */
function fadeOutGain(param: AudioParam, nowSec: number, endSec: number): void {
  const end = Math.max(endSec, nowSec + 0.001);
  if (typeof param.cancelAndHoldAtTime === "function") {
    param.cancelAndHoldAtTime(nowSec);
  } else {
    param.cancelScheduledValues(nowSec);
    param.setValueAtTime(Math.max(param.value, GAIN_FLOOR), nowSec);
  }
  param.exponentialRampToValueAtTime(GAIN_FLOOR, end);
}

/**
 * Schedule a click-free attack into an exponential decay:
 * floor -> peak over `attackSec`, then exponential to the floor at `startSec + decaySec`.
 */
function expDecay(
  param: AudioParam,
  peak: number,
  startSec: number,
  decaySec: number,
  attackSec: number,
): void {
  const target = Math.max(peak, GAIN_FLOOR);
  const span = Math.max(decaySec, 0.001);
  const attack = Math.min(Math.max(attackSec, 0), span * 0.5);
  if (attack > 0) {
    param.setValueAtTime(GAIN_FLOOR, startSec);
    param.linearRampToValueAtTime(target, startSec + attack);
  } else {
    param.setValueAtTime(target, startSec);
  }
  param.exponentialRampToValueAtTime(
    GAIN_FLOOR,
    startSec + Math.max(span, attack + 0.001),
  );
}

interface RecipeArgs {
  readonly ctx: BaseAudioContext;
  readonly bus: AudioNode;
  readonly buffers: AudioBufferPair;
  readonly rng: () => number;
  readonly velocity: number;
  readonly startAt: number;
}

interface BuildState {
  readonly ctx: BaseAudioContext;
  readonly buffers: AudioBufferPair;
  readonly rng: () => number;
  readonly velocity: number;
  readonly startAt: number;
  /** Unity-gain voice fader connected to the one-shot bus. */
  readonly gain: GainNode;
  readonly sources: AudioScheduledSourceNode[];
  readonly nodes: AudioNode[];
  stopAt: number;
}

function createBuild(args: RecipeArgs): BuildState {
  const gain = args.ctx.createGain();
  gain.gain.value = 1;
  gain.connect(args.bus);
  return {
    ctx: args.ctx,
    buffers: args.buffers,
    rng: args.rng,
    velocity: args.velocity,
    startAt: args.startAt,
    gain,
    sources: [],
    nodes: [gain],
    stopAt: args.startAt,
  };
}

function createStageGain(ctx: BaseAudioContext): GainNode {
  const gain = ctx.createGain();
  gain.gain.value = GAIN_FLOOR;
  return gain;
}

function addDecayGain(
  b: BuildState,
  peak: number,
  startSec: number,
  decaySec: number,
  attackSec = 0.002,
): GainNode {
  const gain = createStageGain(b.ctx);
  expDecay(gain.gain, peak, startSec, decaySec, attackSec);
  b.nodes.push(gain);
  return gain;
}

function addFilter(
  b: BuildState,
  type: BiquadFilterType,
  frequency: number,
  q?: number,
): BiquadFilterNode {
  const filter = b.ctx.createBiquadFilter();
  filter.type = type;
  filter.frequency.value = frequency;
  if (q !== undefined) {
    filter.Q.value = q;
  }
  b.nodes.push(filter);
  return filter;
}

function addNoise(
  b: BuildState,
  buffer: AudioBuffer,
  startSec: number,
  stopSec: number,
): AudioBufferSourceNode {
  const source = b.ctx.createBufferSource();
  source.buffer = buffer;
  source.loop = true;
  const duration = buffer.duration;
  // Random read offset keeps repeated hits from sounding identical.
  const offset =
    Number.isFinite(duration) && duration > 0 ? unitRand(b.rng) * duration : 0;
  source.start(startSec, offset);
  source.stop(stopSec);
  b.sources.push(source);
  b.nodes.push(source);
  if (stopSec > b.stopAt) b.stopAt = stopSec;
  return source;
}

function addOsc(
  b: BuildState,
  type: OscillatorType,
  frequency: number,
  startSec: number,
  stopSec: number,
): OscillatorNode {
  const osc = b.ctx.createOscillator();
  osc.type = type;
  osc.frequency.setValueAtTime(Math.max(frequency, 1), startSec);
  osc.start(startSec);
  osc.stop(stopSec);
  b.sources.push(osc);
  b.nodes.push(osc);
  if (stopSec > b.stopAt) b.stopAt = stopSec;
  return osc;
}

function connectChain(chain: readonly AudioNode[]): void {
  for (let i = 0; i < chain.length - 1; i += 1) {
    chain[i].connect(chain[i + 1]);
  }
}

/** Lightning arc snap: two staggered noise cracks over a short filtered saw body. */
function buildElectric(b: BuildState): void {
  const spikes = ONE_SHOT_SPECS.electric.spike;
  for (let s = 0; s < spikes; s += 1) {
    const start = b.startAt + s * ELECTRIC_STAGGER_SEC;
    const duration = randRange(b.rng, 0.065, 0.13);
    const sweepFrom = randRange(b.rng, 2800, 4200);
    const sweepTo = randRange(b.rng, 1200, 1800);

    const hp = addFilter(b, "highpass", 1400, FILTER_BUTTERWORTH_Q_DB);
    const bp = addFilter(b, "bandpass", sweepFrom, 1);
    bp.frequency.setValueAtTime(sweepFrom, start);
    bp.frequency.exponentialRampToValueAtTime(sweepTo, start + duration);
    const noiseGain = addDecayGain(
      b,
      b.velocity * ELECTRIC_NOISE_PEAK,
      start,
      duration,
      0.002,
    );
    const noise = addNoise(b, b.buffers.white, start, start + duration + 0.01);
    connectChain([noise, hp, bp, noiseGain, b.gain]);

    const bodyStart = start;
    const bodyFreq = randRange(b.rng, 110, 180);
    const bodyBp = addFilter(b, "bandpass", randRange(b.rng, 650, 950), 2.2);
    const bodyGain = addDecayGain(
      b,
      b.velocity * ELECTRIC_BODY_PEAK,
      bodyStart,
      ELECTRIC_BODY_DECAY_SEC,
      0.002,
    );
    const body = addOsc(
      b,
      "sawtooth",
      bodyFreq,
      bodyStart,
      bodyStart + ELECTRIC_BODY_DECAY_SEC + 0.01,
    );
    connectChain([body, bodyBp, bodyGain, b.gain]);
  }
}

/** Laser bolt: three staggered triangle chirps through a tracking bandpass, plus 2*f0 overtone. */
function buildLaser(b: BuildState): void {
  const spikes = ONE_SHOT_SPECS.laser.spike;
  for (let s = 0; s < spikes; s += 1) {
    const start = b.startAt + s * LASER_STAGGER_SEC;
    const duration = randRange(b.rng, 0.12, 0.18);
    const f0 = randRange(b.rng, 2200, 3000);
    const f1 = f0 * LASER_END_RATIO;

    const bp = addFilter(b, "bandpass", f0, 7);
    bp.frequency.setValueAtTime(f0, start);
    bp.frequency.exponentialRampToValueAtTime(f1, start + duration);
    const chirpGain = addDecayGain(
      b,
      b.velocity * LASER_CHIRP_PEAK,
      start,
      duration,
      0.002,
    );
    const osc = addOsc(b, "triangle", f0, start, start + duration + 0.01);
    osc.frequency.exponentialRampToValueAtTime(f1, start + duration);
    connectChain([osc, bp, chirpGain, b.gain]);

    const overtoneGain = addDecayGain(
      b,
      b.velocity * LASER_OVERTONE_PEAK,
      start,
      LASER_OVERTONE_DECAY_SEC,
      0.002,
    );
    const overtone = addOsc(
      b,
      "sine",
      f0 * 2,
      start,
      start + LASER_OVERTONE_DECAY_SEC + 0.01,
    );
    connectChain([overtone, overtoneGain, b.gain]);
  }
}

/** Explosion: sub-bass membrane drop plus a lowpass-swept noise punch. */
function buildExplosion(b: BuildState): void {
  const start = b.startAt;

  const subGain = createStageGain(b.ctx);
  expDecay(
    subGain.gain,
    b.velocity * EXPLOSION_SUB_PEAK,
    start,
    EXPLOSION_SUB_DECAY_SEC,
    EXPLOSION_SUB_ATTACK_SEC,
  );
  b.nodes.push(subGain);
  const sub = addOsc(
    b,
    "sine",
    EXPLOSION_SUB_START_HZ,
    start,
    start + EXPLOSION_SUB_STOP_SEC,
  );
  sub.frequency.exponentialRampToValueAtTime(
    EXPLOSION_SUB_END_HZ,
    start + EXPLOSION_SUB_SWEEP_SEC,
  );
  connectChain([sub, subGain, b.gain]);

  const lp = addFilter(b, "lowpass", EXPLOSION_NOISE_LP_START_HZ);
  lp.frequency.setValueAtTime(EXPLOSION_NOISE_LP_START_HZ, start);
  lp.frequency.exponentialRampToValueAtTime(
    EXPLOSION_NOISE_LP_END_HZ,
    start + EXPLOSION_NOISE_SWEEP_SEC,
  );
  const hp = addFilter(
    b,
    "highpass",
    EXPLOSION_NOISE_HP_HZ,
    FILTER_BUTTERWORTH_Q_DB,
  );
  const punchGain = addDecayGain(
    b,
    b.velocity * EXPLOSION_NOISE_PEAK,
    start,
    EXPLOSION_NOISE_DECAY_SEC,
    0.002,
  );
  const noise = addNoise(
    b,
    b.buffers.white,
    start,
    start + EXPLOSION_NOISE_STOP_SEC,
  );
  connectChain([noise, lp, hp, punchGain, b.gain]);
}

/** Firefly sparkle: one detuned pentatonic sine note with a short 2*f triangle overtone. */
function buildBio(b: BuildState): void {
  const start = b.startAt;
  const scale =
    unitRand(b.rng) < BIO_MAJOR_PROBABILITY
      ? BIO_SCALE_D_MAJOR
      : BIO_SCALE_FS_MINOR;
  const base = pickFrom(b.rng, scale);
  const cents =
    unitRand(b.rng) * BIO_PITCH_JITTER_CENTS * 2 - BIO_PITCH_JITTER_CENTS;
  const freq = base * 2 ** (cents / 1200);
  const duration = randRange(
    b.rng,
    BIO_SINE_DECAY_MIN_SEC,
    BIO_SINE_DECAY_MAX_SEC,
  );

  const sineGain = createStageGain(b.ctx);
  expDecay(
    sineGain.gain,
    b.velocity * BIO_SINE_PEAK,
    start,
    duration,
    BIO_SINE_ATTACK_SEC,
  );
  b.nodes.push(sineGain);
  const sine = addOsc(
    b,
    "sine",
    freq,
    start,
    start + duration + BIO_SINE_TAIL_SEC,
  );
  connectChain([sine, sineGain, b.gain]);

  const overtoneGain = addDecayGain(
    b,
    b.velocity * BIO_OVERTONE_PEAK,
    start,
    BIO_OVERTONE_DECAY_SEC,
    BIO_OVERTONE_ATTACK_SEC,
  );
  const overtone = addOsc(
    b,
    "triangle",
    freq * 2,
    start,
    start + BIO_OVERTONE_DECAY_SEC + BIO_OVERTONE_TAIL_SEC,
  );
  connectChain([overtone, overtoneGain, b.gain]);
}

/** Glass/crystal ping: three inharmonic damped sine modes plus a short high noise click. */
function buildGlass(b: BuildState): void {
  const start = b.startAt;
  const fundamental = pickFrom(b.rng, GLASS_FUNDAMENTALS);

  for (const mode of GLASS_MODES) {
    const modeStart = start + mode.offset;
    const modeGain = createStageGain(b.ctx);
    expDecay(
      modeGain.gain,
      b.velocity * GLASS_MODE_PEAK * mode.amp,
      modeStart,
      mode.t60,
      GLASS_MODE_ATTACK_SEC,
    );
    b.nodes.push(modeGain);
    const osc = addOsc(
      b,
      "sine",
      fundamental * mode.ratio,
      modeStart,
      modeStart + mode.t60 + GLASS_MODE_TAIL_SEC,
    );
    connectChain([osc, modeGain, b.gain]);
  }

  const hp = addFilter(
    b,
    "highpass",
    GLASS_CLICK_HP_HZ,
    FILTER_BUTTERWORTH_Q_DB,
  );
  const clickGain = addDecayGain(
    b,
    b.velocity * GLASS_CLICK_PEAK,
    start,
    GLASS_CLICK_DECAY_SEC,
    GLASS_CLICK_ATTACK_SEC,
  );
  const click = addNoise(
    b,
    b.buffers.white,
    start,
    start + GLASS_CLICK_STOP_SEC,
  );
  connectChain([click, hp, clickGain, b.gain]);
}

function buildVoice(kind: OneShotKind, args: RecipeArgs): VoiceGraph {
  const b = createBuild(args);
  switch (kind) {
    case "electric":
      buildElectric(b);
      break;
    case "laser":
      buildLaser(b);
      break;
    case "explosion":
      buildExplosion(b);
      break;
    case "bio":
      buildBio(b);
      break;
    case "glass":
      buildGlass(b);
      break;
  }
  return { gain: b.gain, sources: b.sources, nodes: b.nodes, stopAt: b.stopAt };
}

export function createOneShotPool(
  ctx: BaseAudioContext,
  oneShotBus: AudioNode,
  clickTarget: AudioNode,
  buffers: AudioBufferPair,
  rng: () => number,
  clock?: () => number,
): OneShotPool {
  const nowMsClock = clock ?? (() => ctx.currentTime * 1000);

  const slots: VoiceSlot[] = [];
  for (let i = 0; i < ONE_SHOT_MAX_VOICES; i += 1) {
    slots.push({
      active: false,
      kind: "bio",
      priority: 0,
      startedAt: 0,
      stopAt: 0,
      gain: null,
      sources: [],
      nodes: [],
      generation: 0,
    });
  }

  const retiring: RetiringVoice[] = [];
  const detentClicks = new Set<DetentClick>();
  const lastRequestMs: Record<OneShotKind, number> = {
    electric: -Infinity,
    laser: -Infinity,
    explosion: -Infinity,
    bio: -Infinity,
    glass: -Infinity,
  };
  let lastDetentMs = -Infinity;
  let disposed = false;

  const clearSlotFields = (slot: VoiceSlot): void => {
    slot.active = false;
    slot.gain = null;
    slot.sources = [];
    slot.nodes = [];
  };

  const releaseSlot = (slotIndex: number, generation: number): void => {
    const slot = slots[slotIndex];
    // A stale onended from a stolen or reaped occupant must not free the new voice.
    if (!slot.active || slot.generation !== generation) return;
    clearSlotFields(slot);
  };

  const bindVoiceEnd = (
    slotIndex: number,
    generation: number,
    graph: VoiceGraph,
  ): void => {
    let remaining = graph.sources.length;
    if (remaining <= 0) {
      disconnectGraph(graph);
      releaseSlot(slotIndex, generation);
      return;
    }
    const onEnd = (): void => {
      remaining -= 1;
      if (remaining > 0) return;
      disconnectGraph(graph);
      releaseSlot(slotIndex, generation);
    };
    for (const source of graph.sources) {
      source.onended = onEnd;
    }
  };

  const reap = (nowSec?: number): void => {
    if (disposed) return;
    const now = nowSec ?? ctx.currentTime;
    for (const slot of slots) {
      if (!slot.active || slot.stopAt > now) continue;
      disconnectGraph(slot);
      clearSlotFields(slot);
    }
    for (let i = retiring.length - 1; i >= 0; i -= 1) {
      const voice = retiring[i];
      if (voice.stopAt > now) continue;
      disconnectGraph(voice);
      retiring.splice(i, 1);
    }
  };

  const findFreeSlot = (): number => {
    for (let i = 0; i < slots.length; i += 1) {
      if (!slots[i].active) return i;
    }
    return -1;
  };

  /** Lowest priority wins as victim; ties go to the smallest startedAt (oldest). */
  const findStealVictim = (): number => {
    let victimIndex = -1;
    for (let i = 0; i < slots.length; i += 1) {
      const slot = slots[i];
      if (!slot.active) continue;
      if (victimIndex < 0) {
        victimIndex = i;
        continue;
      }
      const current = slots[victimIndex];
      const lowerPriority = slot.priority < current.priority;
      const olderTie =
        slot.priority === current.priority &&
        slot.startedAt < current.startedAt;
      if (lowerPriority || olderTie) {
        victimIndex = i;
      }
    }
    return victimIndex;
  };

  /** Fade a stolen voice out over 12ms and hand its nodes to the retiring list. */
  const retireVoice = (
    slot: VoiceSlot,
    nowSec: number,
    endAt: number,
  ): void => {
    const voiceGain = slot.gain;
    if (voiceGain !== null) fadeOutGain(voiceGain.gain, nowSec, endAt);
    for (const source of slot.sources) {
      stopSource(source, endAt);
    }
    retiring.push({
      gain: voiceGain,
      sources: slot.sources,
      nodes: slot.nodes,
      stopAt: endAt,
    });
  };

  const request = (
    kind: OneShotKind,
    velocity: number,
    nowMs?: number,
  ): boolean => {
    if (disposed) return false;
    const spec: OneShotSpec | undefined = ONE_SHOT_SPECS[kind];
    // Runtime guard for untyped callers; rejects prototype keys such as "constructor".
    if (spec === undefined || spec.kind !== kind) return false;
    const nowSec = ctx.currentTime;

    // Expire voices whose scheduled end has passed so caps and counts stay honest.
    reap(nowSec);

    const ms = nowMs ?? nowMsClock();
    if (ms - lastRequestMs[kind] < spec.cooldownMs) return false;

    const vel = clamp01(velocity);
    let total = 0;
    let sameKind = 0;
    for (const slot of slots) {
      if (!slot.active) continue;
      total += 1;
      if (slot.kind === kind) sameKind += 1;
    }
    // Same kind never steals its own kind: equal priority fails the strict rule.
    if (sameKind >= spec.maxVoices) return false;

    let slotIndex = -1;
    let startAt = nowSec;

    if (total < ONE_SHOT_MAX_VOICES) {
      slotIndex = findFreeSlot();
      if (slotIndex < 0) return false;
    } else {
      const victimIndex = findStealVictim();
      if (victimIndex < 0) return false;
      const victim = slots[victimIndex];
      if (spec.priority <= victim.priority) return false;
      startAt = nowSec + STEAL_FADE_SEC;
      retireVoice(victim, nowSec, startAt);
      slotIndex = victimIndex;
    }

    const slot = slots[slotIndex];
    // Invalidate any pending onended from the previous occupant, then build.
    slot.active = false;
    slot.gain = null;
    slot.sources = [];
    slot.nodes = [];
    slot.generation += 1;
    const generation = slot.generation;

    let graph: VoiceGraph;
    try {
      graph = buildVoice(kind, {
        ctx,
        bus: oneShotBus,
        buffers,
        rng,
        velocity: vel,
        startAt,
      });
    } catch {
      // Recipe construction failed; leave the slot free and do not consume cooldown.
      return false;
    }

    slot.active = true;
    slot.kind = kind;
    slot.priority = spec.priority;
    slot.startedAt = startAt;
    slot.stopAt = graph.stopAt;
    slot.gain = graph.gain;
    slot.sources = graph.sources;
    slot.nodes = graph.nodes;

    lastRequestMs[kind] = ms;
    bindVoiceEnd(slotIndex, generation, graph);
    return true;
  };

  const silenceVoice = (
    gain: GainNode | null,
    sources: readonly AudioScheduledSourceNode[],
    nowSec: number,
    stopAtSec: number,
  ): void => {
    if (gain !== null) silenceParam(gain.gain, nowSec);
    for (const source of sources) {
      stopSource(source, stopAtSec);
    }
  };

  const fadeAll = (fadeSec = 0.02): void => {
    if (disposed) return;
    const now = ctx.currentTime;
    const fade = Number.isFinite(fadeSec) ? Math.max(fadeSec, 0.001) : 0.02;
    const endAt = now + fade;
    const sourceStopAt = endAt + STOP_PAD_SEC;
    const voiceStopAt = endAt + 0.01;

    for (const slot of slots) {
      if (!slot.active) continue;
      if (slot.gain !== null) fadeOutGain(slot.gain.gain, now, endAt);
      for (const source of slot.sources) {
        stopSource(source, sourceStopAt);
      }
      slot.stopAt = voiceStopAt;
    }
    for (const voice of retiring) {
      if (voice.gain !== null) fadeOutGain(voice.gain.gain, now, endAt);
      for (const source of voice.sources) {
        stopSource(source, sourceStopAt);
      }
      voice.stopAt = voiceStopAt;
    }
  };

  const stopAll = (): void => {
    const now = ctx.currentTime;
    const stopAtSec = now + STOP_PAD_SEC;

    for (const slot of slots) {
      if (!slot.active) continue;
      silenceVoice(slot.gain, slot.sources, now, stopAtSec);
      disconnectGraph(slot);
      clearSlotFields(slot);
      // Bump so late onended callbacks from the stopped sources see a stale generation.
      slot.generation += 1;
    }
    for (const voice of retiring) {
      silenceVoice(voice.gain, voice.sources, now, stopAtSec);
      disconnectGraph(voice);
    }
    retiring.length = 0;

    for (const entry of detentClicks) {
      stopSource(entry.osc, stopAtSec);
      disconnectNode(entry.osc);
      disconnectNode(entry.gain);
    }
    detentClicks.clear();
  };

  const playDetentClick = (pitchHz = DETENT_PITCH_UP): void => {
    if (disposed) return;
    const pitch = Number.isFinite(pitchHz)
      ? clamp(pitchHz, DETENT_PITCH_MIN, DETENT_PITCH_MAX)
      : DETENT_PITCH_UP;
    const now = ctx.currentTime;

    // Prune clicks whose onended never arrived (mocks, suspended contexts).
    for (const old of Array.from(detentClicks)) {
      if (old.stopAt > now) continue;
      detentClicks.delete(old);
      disconnectNode(old.osc);
      disconnectNode(old.gain);
    }

    const osc = ctx.createOscillator();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(pitch, now);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(DETENT_PEAK, now);
    gain.gain.exponentialRampToValueAtTime(GAIN_FLOOR, now + DETENT_DECAY_SEC);

    osc.connect(gain);
    gain.connect(clickTarget);

    const entry: DetentClick = { osc, gain, stopAt: now + DETENT_STOP_SEC };
    detentClicks.add(entry);
    osc.onended = (): void => {
      detentClicks.delete(entry);
      disconnectNode(osc);
      disconnectNode(gain);
    };
    osc.start(now);
    osc.stop(now + DETENT_STOP_SEC);
  };

  const detentTick = (dir: 1 | -1, nowMs?: number): boolean => {
    if (disposed) return false;
    const ms = nowMs ?? nowMsClock();
    if (ms - lastDetentMs < DETENT_THROTTLE_MS) return false;
    lastDetentMs = ms;
    playDetentClick(dir === 1 ? DETENT_PITCH_UP : DETENT_PITCH_DOWN);
    return true;
  };

  const getActiveCount = (): number => {
    reap();
    let count = 0;
    for (const slot of slots) {
      if (slot.active) count += 1;
    }
    return count;
  };

  const getActiveCountFor = (kind: OneShotKind): number => {
    reap();
    let count = 0;
    for (const slot of slots) {
      if (slot.active && slot.kind === kind) count += 1;
    }
    return count;
  };

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    stopAll();
  };

  return {
    request,
    playDetentClick,
    detentTick,
    fadeAll,
    stopAll,
    reap,
    getActiveCount,
    getActiveCountFor,
    dispose,
  };
}

// ---------------------------------------------------------------------------
// Section E: AlchemyAudioFoley controller (accumulator, automation, lifecycle)
// ---------------------------------------------------------------------------

export interface AudioFoleyState {
  muted: boolean;
  volume: number;
  running: boolean;
  unlocked: boolean;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface AlchemyAudioFoleyOptions {
  /** Injectable AudioContext factory for Vitest. Default builds window.AudioContext (or webkitAudioContext). */
  contextFactory?: (sampleRate?: number) => BaseAudioContext;
  /** Injectable storage for persistence tests; null disables persistence. Default: window.localStorage when available. */
  storage?: StorageLike | null;
  /** Cosmetic PRNG seeds for noise loops and one-shot jitter; never touches sim PRNG. */
  seedWhite?: number;
  seedPink?: number;
  prngSeed?: number;
  /** Hidden suspend delay in ms; default 400. */
  hiddenSuspendMs?: number;
  /** Wall clock in ms for renderFrame/detent throttling; default Date.now. */
  clock?: () => number;
  /** Attach window pointerdown/keydown/touchstart unlock and document visibilitychange listeners; default true. */
  autoListeners?: boolean;
  volumeKey?: string;
  mutedKey?: string;
}

// Accumulator slots map to telemetry fields 10..19:
// 0 sand, 1 water, 2 fire, 3 steam, 4 acid, 5 electric, 6 laser, 7 explosion, 8 bio, 9 glass.
const FOLEY_SLOT_COUNT = 10;
const FOLEY_NOISE_SLOT_COUNT = 5;
const FOLEY_ELECTRIC_SLOT = 5;
const FOLEY_LASER_SLOT = 6;
const FOLEY_EXPLOSION_SLOT = 7;
const FOLEY_BIO_SLOT = 8;
const FOLEY_GLASS_SLOT = 9;
const FOLEY_DEFAULT_VOLUME = 0.75;
const FOLEY_DEFAULT_MUTED = true;
const FOLEY_DEFAULT_VOLUME_KEY = "alchemy.audio.volume";
const FOLEY_DEFAULT_MUTED_KEY = "alchemy.audio.muted";
const FOLEY_DEFAULT_HIDDEN_SUSPEND_MS = 400;
const FOLEY_DEFAULT_PRNG_SEED = 0x9e3779b9;
const FOLEY_DEFAULT_SAMPLE_RATE = 48000;
const FOLEY_MASTER_GAIN_EPS = 0.0005;
const FOLEY_MASTER_GAIN_TAU = 0.012;
const FOLEY_GATE_ATTACK_SEC = 0.02;
const FOLEY_GATE_RELEASE_SEC = 0.08;
const FOLEY_VOICE_FADE_SEC = 0.02;
const FOLEY_ONE_SHOT_TRIGGER_X = 0.5;
const FOLEY_DETENT_DEFAULT_HZ = 1980;
const FOLEY_HARMONIC_KSAT = 1;
const FOLEY_ELECTRIC_FALLBACK_R_NORM = 180;
const FOLEY_LASER_FALLBACK_R_NORM = 600;

// OneShotSpec does not carry rNorm/kSat, so keep the spec's activity shaping here.
const FOLEY_ONE_SHOT_ACTIVITY: Readonly<
  Record<
    "explosion" | "bio" | "glass",
    { readonly rNorm: number; readonly kSat: number }
  >
> = {
  explosion: { rNorm: 40, kSat: 0.8 },
  bio: { rNorm: 20, kSat: 0.9 },
  glass: { rNorm: 24, kSat: 0.85 },
};

type FoleyAudioContextState = AudioContextState | "interrupted";

// BaseAudioContext lacks close(), and Vitest fakes may omit lifecycle methods entirely.
type FoleyAudioContext = Omit<
  BaseAudioContext,
  "state" | "resume" | "suspend"
> & {
  readonly state?: FoleyAudioContextState;
  resume?: () => Promise<void>;
  suspend?: () => Promise<void>;
  close?: () => Promise<void>;
};

type FoleyAudioContextCtor = new (
  options?: AudioContextOptions,
) => BaseAudioContext;

interface FoleyActivityLevels {
  readonly n: number;
  readonly x: number;
}

function foleyDefaultContextFactory(): BaseAudioContext | null {
  if (typeof window === "undefined") return null;
  const candidate = window as unknown as {
    AudioContext?: FoleyAudioContextCtor;
    webkitAudioContext?: FoleyAudioContextCtor;
  };
  const Ctor = candidate.AudioContext ?? candidate.webkitAudioContext;
  if (!Ctor) return null;
  try {
    return new Ctor();
  } catch {
    return null;
  }
}

function foleyResolveDefaultStorage(): StorageLike | null {
  if (typeof window === "undefined") return null;
  try {
    const storage: StorageLike | undefined = window.localStorage;
    return storage ?? null;
  } catch {
    return null;
  }
}

function foleyClamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function foleyGainForVolume(volume: number): number {
  return foleyClamp01(volume) ** 1.5;
}

function foleyNormalizeHiddenDelay(value: number | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    return FOLEY_DEFAULT_HIDDEN_SUSPEND_MS;
  }
  return value;
}

function foleyNow(ctx: FoleyAudioContext): number {
  const now = ctx.currentTime;
  return Number.isFinite(now) ? now : 0;
}

function foleyDisposeSafely(
  resource: { dispose(): void } | null | undefined,
): void {
  if (!resource) return;
  try {
    resource.dispose();
  } catch {
    // Keep disposing the rest of the graph.
  }
}

function foleyResumeContext(ctx: FoleyAudioContext): Promise<void> {
  if (typeof ctx.resume !== "function") return Promise.resolve();
  try {
    return Promise.resolve(ctx.resume()).catch(() => {});
  } catch {
    return Promise.resolve();
  }
}

function foleySuspendContext(ctx: FoleyAudioContext): void {
  if (typeof ctx.suspend !== "function") return;
  try {
    void Promise.resolve(ctx.suspend()).catch(() => {});
  } catch {
    // A context that is already closed can reject suspend.
  }
}

function foleyCloseContext(ctx: FoleyAudioContext): void {
  if (typeof ctx.close !== "function" || ctx.state === "closed") return;
  try {
    void Promise.resolve(ctx.close()).catch(() => {});
  } catch {
    // Close is best effort.
  }
}

function foleyCopyPcm(
  ctx: BaseAudioContext,
  samples: Float32Array,
  sampleRate: number,
): AudioBuffer {
  const buffer = ctx.createBuffer(1, samples.length, sampleRate);
  if (typeof buffer.getChannelData === "function") {
    const channel = buffer.getChannelData(0);
    if (channel && typeof channel.set === "function") {
      channel.set(samples);
      return buffer;
    }
  }
  if (typeof buffer.copyToChannel === "function") {
    const copy = new Float32Array(samples.length);
    copy.set(samples);
    buffer.copyToChannel(copy, 0);
  }
  return buffer;
}

function foleyOpenGateFromZero(
  ctx: FoleyAudioContext,
  master: MasterBus,
  open: boolean,
): void {
  const gate = master.gateGain.gain;
  const now = foleyNow(ctx);
  try {
    gate.cancelScheduledValues(now);
    gate.setValueAtTime(0, now);
    if (open) {
      gate.linearRampToValueAtTime(1, now + FOLEY_GATE_ATTACK_SEC);
    }
  } catch {
    // A minimal fake AudioParam may not support automation.
  }
}

function foleyRampGate(
  gate: AudioParam,
  target: 0 | 1,
  seconds: number,
  now: number,
  heldTarget: 0 | 1,
): void {
  const duration = Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
  try {
    if (typeof gate.cancelAndHoldAtTime === "function") {
      gate.cancelAndHoldAtTime(now);
    } else {
      gate.cancelScheduledValues(now);
      gate.setValueAtTime(heldTarget, now);
    }
    if (duration > 0) {
      gate.linearRampToValueAtTime(target, now + duration);
    } else {
      gate.setValueAtTime(target, now);
    }
  } catch {
    // Ignore automation failures from minimal AudioParam fakes.
  }
}

function foleyActivityLevels(
  activity: number,
  elapsedSeconds: number,
  rNorm: number,
  kSat: number,
): FoleyActivityLevels {
  if (
    !Number.isFinite(activity) ||
    activity <= 0 ||
    !Number.isFinite(elapsedSeconds) ||
    elapsedSeconds <= 0 ||
    !Number.isFinite(rNorm) ||
    rNorm <= 0 ||
    !Number.isFinite(kSat) ||
    kSat <= 0
  ) {
    return { n: 0, x: 0 };
  }
  const x = activity / elapsedSeconds / rNorm;
  if (Number.isNaN(x) || x <= 0) {
    return { n: 0, x: 0 };
  }
  if (x === Number.POSITIVE_INFINITY) {
    return { n: 1 - Number.EPSILON, x };
  }
  const normal = x / (x + kSat);
  if (!Number.isFinite(normal)) {
    return { n: 1 - Number.EPSILON, x };
  }
  return { n: Math.min(Math.max(normal, 0), 1 - Number.EPSILON), x };
}

export class AlchemyAudioFoley {
  private readonly contextFactory: (
    sampleRate?: number,
  ) => BaseAudioContext | null;
  private readonly storage: StorageLike | null;
  private readonly seedWhite: number | undefined;
  private readonly seedPink: number | undefined;
  private readonly prngSeed: number;
  private readonly hiddenSuspendMs: number;
  private readonly clock: () => number;
  private readonly autoListeners: boolean;
  private readonly volumeKey: string;
  private readonly mutedKey: string;

  private readonly activity = new Float64Array(FOLEY_SLOT_COUNT);
  private readonly peak = new Float64Array(FOLEY_SLOT_COUNT);
  private elapsedSimSeconds = 0;
  private tickCount = 0;

  private muted = FOLEY_DEFAULT_MUTED;
  private volume = FOLEY_DEFAULT_VOLUME;
  private paused = false;
  private hidden = false;
  private unlocked = false;
  private disposed = false;

  private ctx: FoleyAudioContext | null = null;
  private master: MasterBus | null = null;
  private noiseBeds: NoiseBed[] = [];
  private electricBed: HarmonicBed | null = null;
  private laserBed: HarmonicBed | null = null;
  private oneShotPool: OneShotPool | null = null;
  private masterTargetGain = 0;
  private gateTarget: 0 | 1 = 0;

  private hiddenTimer: ReturnType<typeof setTimeout> | null = null;
  private unlockInFlight: Promise<void> | null = null;
  private listenersAttached = false;

  private readonly handleVisibilityChange = (): void => {
    if (this.disposed || typeof document === "undefined") return;
    this.setHidden(Boolean(document.hidden));
  };

  private readonly handleUserGesture = (): void => {
    if (this.disposed) return;
    const ctx = this.ctx;
    if (ctx && ctx.state !== "closed") {
      if (ctx.state === "suspended" || ctx.state === "interrupted") {
        void this.unlock();
      }
      return;
    }
    void this.unlock();
  };

  constructor(options: AlchemyAudioFoleyOptions = {}) {
    this.contextFactory = options.contextFactory ?? foleyDefaultContextFactory;
    this.storage =
      options.storage === undefined
        ? foleyResolveDefaultStorage()
        : options.storage;
    this.seedWhite = options.seedWhite;
    this.seedPink = options.seedPink;
    this.prngSeed =
      typeof options.prngSeed === "number" && Number.isFinite(options.prngSeed)
        ? options.prngSeed
        : FOLEY_DEFAULT_PRNG_SEED;
    this.hiddenSuspendMs = foleyNormalizeHiddenDelay(options.hiddenSuspendMs);
    this.clock = options.clock ?? (() => Date.now());
    this.autoListeners = options.autoListeners !== false;
    this.volumeKey = options.volumeKey ?? FOLEY_DEFAULT_VOLUME_KEY;
    this.mutedKey = options.mutedKey ?? FOLEY_DEFAULT_MUTED_KEY;
    this.volume = this.readInitialVolume();
    this.muted = this.readInitialMuted();
    this.attachListeners();
    if (
      this.autoListeners &&
      typeof document !== "undefined" &&
      document.hidden
    ) {
      this.setHidden(true);
    }
  }

  unlock(): Promise<void> {
    if (this.disposed) return Promise.resolve();
    this.attachListeners();
    if (this.muted) return Promise.resolve();
    if (this.unlockInFlight) return this.unlockInFlight;

    const existing = this.ctx;
    if (existing) {
      if (existing.state === "closed") {
        this.unlocked = false;
        return Promise.resolve();
      }
      this.unlocked = true;
      if (existing.state === "suspended" || existing.state === "interrupted") {
        return this.trackResume(existing);
      }
      return Promise.resolve();
    }

    const created = this.createGraph();
    if (!created) return Promise.resolve();
    return this.trackResume(created);
  }

  setMuted(muted: boolean): void {
    if (this.disposed) return;
    const next = Boolean(muted);
    if (next === this.muted) return;
    this.muted = next;
    this.writeStorage(this.mutedKey, next ? "true" : "false");

    if (next) {
      if (this.master) {
        this.applyMasterGain(0);
      }
      const ctx = this.ctx;
      if (ctx && ctx.state !== "closed") {
        foleySuspendContext(ctx);
      }
      return;
    }

    let ctx = this.ctx;
    if (!ctx) {
      ctx = this.createGraph();
    } else if (ctx.state === "closed") {
      this.unlocked = false;
    }
    if (ctx && ctx.state !== "closed") {
      this.unlocked = true;
    }
    if (this.master) {
      this.applyMasterGain(foleyGainForVolume(this.volume));
    }
    if (ctx && (ctx.state === "suspended" || ctx.state === "interrupted")) {
      void this.trackResume(ctx);
    }
  }

  setVolume(volume: number): void {
    if (this.disposed) return;
    const next = Number.isFinite(volume)
      ? foleyClamp01(volume)
      : FOLEY_DEFAULT_VOLUME;
    if (next === this.volume) return;
    this.volume = next;
    this.writeStorage(this.volumeKey, String(next));
    if (!this.muted && this.master) {
      this.applyMasterGain(foleyGainForVolume(next));
    }
  }

  ingestTick(fieldsI32: ArrayLike<number>, simDt: number): void {
    if (this.disposed || !fieldsI32) return;
    const length = fieldsI32.length;
    const offset = length >= 20 ? 10 : 0;
    const available = Math.min(FOLEY_SLOT_COUNT, Math.max(0, length - offset));
    for (let i = 0; i < available; i += 1) {
      const value = fieldsI32[offset + i];
      if (Number.isFinite(value) && value > 0) {
        this.activity[i] += value;
      }
    }
    if (Number.isFinite(simDt)) {
      this.elapsedSimSeconds += Math.max(0, simDt);
    }
    this.tickCount += 1;
  }

  renderFrame(nowMs: number): void {
    if (this.disposed) return;
    if (this.muted) {
      this.clearAccumulator();
      return;
    }

    const ctx = this.ctx;
    const pool = this.oneShotPool;
    if (
      !ctx ||
      !pool ||
      !this.unlocked ||
      ctx.state !== "running" ||
      this.paused ||
      this.hidden
    ) {
      this.clearAccumulator();
      return;
    }
    if (this.tickCount === 0) return;

    const elapsed = Math.max(
      Number.isFinite(this.elapsedSimSeconds) ? this.elapsedSimSeconds : 0,
      1e-6,
    );
    const nowSec = foleyNow(ctx);
    const triggerNowMs = Number.isFinite(nowMs) ? nowMs : this.clock();

    for (let i = 0; i < FOLEY_NOISE_SLOT_COUNT; i += 1) {
      const config: NoiseBedConfig | undefined = NOISE_BED_CONFIGS[i];
      const levels = foleyActivityLevels(
        this.recordPeak(i),
        elapsed,
        config?.rNorm ?? 0,
        config?.kSat ?? 0,
      );
      const bed = this.noiseBeds[i];
      if (bed) {
        bed.push(levels.n, elapsed, nowSec);
      }
    }

    const electricConfig = HARMONIC_BED_CONFIGS.find(
      (config) => config.key === "electric",
    );
    const electric = foleyActivityLevels(
      this.recordPeak(FOLEY_ELECTRIC_SLOT),
      elapsed,
      electricConfig?.rNorm ?? FOLEY_ELECTRIC_FALLBACK_R_NORM,
      FOLEY_HARMONIC_KSAT,
    );
    this.electricBed?.push(electric.n, elapsed, nowSec);
    this.requestOneShot(pool, "electric", electric, triggerNowMs);

    const laserConfig = HARMONIC_BED_CONFIGS.find(
      (config) => config.key === "laser",
    );
    const laser = foleyActivityLevels(
      this.recordPeak(FOLEY_LASER_SLOT),
      elapsed,
      laserConfig?.rNorm ?? FOLEY_LASER_FALLBACK_R_NORM,
      FOLEY_HARMONIC_KSAT,
    );
    this.laserBed?.push(laser.n, elapsed, nowSec);
    this.requestOneShot(pool, "laser", laser, triggerNowMs);

    const explosion = foleyActivityLevels(
      this.recordPeak(FOLEY_EXPLOSION_SLOT),
      elapsed,
      FOLEY_ONE_SHOT_ACTIVITY.explosion.rNorm,
      FOLEY_ONE_SHOT_ACTIVITY.explosion.kSat,
    );
    this.requestOneShot(pool, "explosion", explosion, triggerNowMs);

    const bio = foleyActivityLevels(
      this.recordPeak(FOLEY_BIO_SLOT),
      elapsed,
      FOLEY_ONE_SHOT_ACTIVITY.bio.rNorm,
      FOLEY_ONE_SHOT_ACTIVITY.bio.kSat,
    );
    this.requestOneShot(pool, "bio", bio, triggerNowMs);

    const glass = foleyActivityLevels(
      this.recordPeak(FOLEY_GLASS_SLOT),
      elapsed,
      FOLEY_ONE_SHOT_ACTIVITY.glass.rNorm,
      FOLEY_ONE_SHOT_ACTIVITY.glass.kSat,
    );
    this.requestOneShot(pool, "glass", glass, triggerNowMs);

    pool.reap(nowSec);
    this.clearAccumulator();
  }

  playDetentClick(pitch?: number): void {
    if (!this.isAudible() || !this.oneShotPool) return;
    const hz = pitch === undefined ? FOLEY_DETENT_DEFAULT_HZ : pitch;
    this.oneShotPool.playDetentClick(hz);
  }

  detentTick(dir: 1 | -1): void {
    if (!this.isAudible() || !this.oneShotPool) return;
    const direction = dir === -1 ? -1 : 1;
    this.oneShotPool.detentTick(direction, this.clock());
  }

  setPaused(paused: boolean): void {
    if (this.disposed) return;
    const next = Boolean(paused);
    if (next === this.paused) return;
    this.paused = next;
    const ctx = this.ctx;
    if (next) {
      if (ctx && ctx.state !== "closed") {
        this.rampGate(0, FOLEY_GATE_RELEASE_SEC);
      }
      this.flushState();
      this.oneShotPool?.stopAll();
      return;
    }
    this.clearAccumulator();
    if (ctx && ctx.state !== "closed" && !this.hidden && this.unlocked) {
      this.rampGate(1, FOLEY_GATE_ATTACK_SEC);
    }
  }

  setHidden(hidden: boolean): void {
    if (this.disposed) return;
    const next = Boolean(hidden);
    if (next === this.hidden) return;
    this.hidden = next;
    if (next) {
      this.clearHiddenTimer();
      const ctx = this.ctx;
      if (ctx && ctx.state !== "closed") {
        this.rampGate(0, FOLEY_GATE_RELEASE_SEC);
      }
      this.flushState();
      this.oneShotPool?.stopAll();
      if (ctx && ctx.state !== "closed") {
        this.scheduleHiddenSuspend();
      }
      return;
    }
    this.clearHiddenTimer();
    const ctx = this.ctx;
    if (ctx && ctx.state !== "closed") {
      if (
        !this.muted &&
        (ctx.state === "suspended" || ctx.state === "interrupted")
      ) {
        void foleyResumeContext(ctx);
      }
      if (!this.paused) {
        this.rampGate(1, FOLEY_GATE_ATTACK_SEC);
      }
    }
    this.clearAccumulator();
  }

  flushForSceneSwitch(): void {
    if (this.disposed) return;
    this.flushState();
    const ctx = this.ctx;
    const pool = this.oneShotPool;
    if (ctx && pool) {
      pool.fadeAll(FOLEY_VOICE_FADE_SEC);
    }
  }

  getState(): AudioFoleyState {
    const volume = this.volume;
    if (this.disposed) {
      return { muted: true, volume, running: false, unlocked: false };
    }
    const ctx = this.ctx;
    const running =
      this.unlocked && ctx !== null && ctx.state === "running" && !this.muted;
    return { muted: this.muted, volume, running, unlocked: this.unlocked };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clearHiddenTimer();
    this.detachListeners();

    const pool = this.oneShotPool;
    this.oneShotPool = null;
    foleyDisposeSafely(pool);

    for (const bed of this.noiseBeds) {
      foleyDisposeSafely(bed);
    }
    this.noiseBeds = [];

    const electric = this.electricBed;
    this.electricBed = null;
    foleyDisposeSafely(electric);

    const laser = this.laserBed;
    this.laserBed = null;
    foleyDisposeSafely(laser);

    const master = this.master;
    this.master = null;
    foleyDisposeSafely(master);

    const ctx = this.ctx;
    this.ctx = null;
    if (ctx) {
      foleyCloseContext(ctx);
    }

    this.unlocked = false;
    this.unlockInFlight = null;
    this.masterTargetGain = 0;
    this.gateTarget = 0;
    this.activity.fill(0);
    this.peak.fill(0);
    this.elapsedSimSeconds = 0;
    this.tickCount = 0;
  }

  private trackResume(ctx: FoleyAudioContext): Promise<void> {
    const tracked = foleyResumeContext(ctx);
    this.unlockInFlight = tracked;
    void tracked.then(() => {
      if (this.unlockInFlight === tracked) {
        this.unlockInFlight = null;
      }
      const current = this.ctx;
      if (this.muted && current && current.state === "running") {
        foleySuspendContext(current);
      }
    });
    return tracked;
  }

  private createGraph(): FoleyAudioContext | null {
    let raw: BaseAudioContext | null = null;
    try {
      raw = this.contextFactory();
    } catch {
      return null;
    }
    if (!raw) return null;
    const base = raw;
    const ctx = base as FoleyAudioContext;
    if (ctx.state === "closed") return null;

    const sampleRate =
      Number.isFinite(ctx.sampleRate) && ctx.sampleRate > 0
        ? ctx.sampleRate
        : FOLEY_DEFAULT_SAMPLE_RATE;

    let master: MasterBus | null = null;
    const noiseBeds: NoiseBed[] = [];
    let electricBed: HarmonicBed | null = null;
    let laserBed: HarmonicBed | null = null;
    let oneShotPool: OneShotPool | null = null;

    try {
      const noise = generateNoiseBuffers(
        sampleRate,
        this.seedWhite,
        this.seedPink,
      );
      const buffers: AudioBufferPair = {
        white: foleyCopyPcm(base, noise.white, sampleRate),
        pink: foleyCopyPcm(base, noise.pink, sampleRate),
      };
      const initialGain = this.muted ? 0 : foleyGainForVolume(this.volume);
      const bus = createMasterBus(base, base.destination, initialGain);
      master = bus;
      for (const config of NOISE_BED_CONFIGS) {
        noiseBeds.push(createNoiseBed(base, buffers, config, bus.headroomBus));
      }
      electricBed = createElectricBed(base, bus.headroomBus);
      laserBed = createLaserBed(base, bus.headroomBus);
      const rng = mulberry32(this.prngSeed);
      oneShotPool = createOneShotPool(
        base,
        bus.oneShotBus,
        bus.masterGain,
        buffers,
        rng,
        this.clock,
      );

      this.ctx = ctx;
      this.master = bus;
      this.masterTargetGain = initialGain;
      this.noiseBeds = noiseBeds;
      this.electricBed = electricBed;
      this.laserBed = laserBed;
      this.oneShotPool = oneShotPool;

      const open = !this.paused && !this.hidden;
      foleyOpenGateFromZero(ctx, bus, open);
      this.gateTarget = open ? 1 : 0;
      this.unlocked = true;
      if (this.hidden) {
        this.scheduleHiddenSuspend();
      }
      return ctx;
    } catch {
      foleyDisposeSafely(oneShotPool);
      for (const bed of noiseBeds) {
        foleyDisposeSafely(bed);
      }
      foleyDisposeSafely(electricBed);
      foleyDisposeSafely(laserBed);
      foleyDisposeSafely(master);
      foleyCloseContext(ctx);
      this.ctx = null;
      this.master = null;
      this.masterTargetGain = 0;
      this.noiseBeds = [];
      this.electricBed = null;
      this.laserBed = null;
      this.oneShotPool = null;
      this.gateTarget = 0;
      this.unlocked = false;
      return null;
    }
  }

  private applyMasterGain(target: number): void {
    const master = this.master;
    const ctx = this.ctx;
    if (!master || !ctx || ctx.state === "closed") return;
    const next = Number.isFinite(target) ? target : 0;
    if (Math.abs(next - this.masterTargetGain) < FOLEY_MASTER_GAIN_EPS) return;
    try {
      master.masterGain.gain.setTargetAtTime(
        next,
        foleyNow(ctx),
        FOLEY_MASTER_GAIN_TAU,
      );
      this.masterTargetGain = next;
    } catch {
      // Leave the tracked target unchanged so a later update retries.
    }
  }

  private rampGate(target: 0 | 1, seconds: number): void {
    const ctx = this.ctx;
    const gate = this.master?.gateGain.gain;
    if (!ctx || !gate || ctx.state === "closed") return;
    const heldTarget = this.gateTarget;
    this.gateTarget = target;
    foleyRampGate(gate, target, seconds, foleyNow(ctx), heldTarget);
  }

  private isAudible(): boolean {
    const ctx = this.ctx;
    return (
      !this.disposed &&
      this.unlocked &&
      ctx !== null &&
      ctx.state === "running" &&
      !this.muted &&
      !this.paused &&
      !this.hidden
    );
  }

  private recordPeak(slot: number): number {
    const value = this.activity[slot];
    if (value > this.peak[slot]) {
      this.peak[slot] = value;
    }
    return value;
  }

  private requestOneShot(
    pool: OneShotPool,
    kind: OneShotKind,
    levels: FoleyActivityLevels,
    nowMs: number,
  ): void {
    // The pool owns cooldown and voice caps, so consecutive above-threshold frames stay bounded.
    if (this.muted || levels.x < FOLEY_ONE_SHOT_TRIGGER_X) return;
    const velocity = Math.min(1, Math.max(0.25, levels.n * 2));
    pool.request(kind, velocity, nowMs);
  }

  private clearAccumulator(): void {
    this.activity.fill(0);
    this.elapsedSimSeconds = 0;
    this.tickCount = 0;
  }

  private flushState(): void {
    this.clearAccumulator();
    this.peak.fill(0);
    const ctx = this.ctx;
    if (!ctx || ctx.state === "closed") return;
    const nowSec = foleyNow(ctx);
    for (const bed of this.noiseBeds) {
      bed.reset(nowSec);
    }
    this.electricBed?.reset(nowSec);
    this.laserBed?.reset(nowSec);
  }

  private clearHiddenTimer(): void {
    if (this.hiddenTimer === null) return;
    clearTimeout(this.hiddenTimer);
    this.hiddenTimer = null;
  }

  private scheduleHiddenSuspend(): void {
    this.clearHiddenTimer();
    this.hiddenTimer = setTimeout(() => {
      this.hiddenTimer = null;
      if (!this.hidden || this.disposed) return;
      const ctx = this.ctx;
      if (ctx && ctx.state === "running") {
        foleySuspendContext(ctx);
      }
    }, this.hiddenSuspendMs);
  }

  private attachListeners(): void {
    if (!this.autoListeners || this.listenersAttached) return;
    if (typeof window === "undefined" || typeof document === "undefined")
      return;
    window.addEventListener("pointerdown", this.handleUserGesture);
    window.addEventListener("keydown", this.handleUserGesture);
    window.addEventListener("touchstart", this.handleUserGesture);
    document.addEventListener("visibilitychange", this.handleVisibilityChange);
    this.listenersAttached = true;
  }

  private detachListeners(): void {
    if (!this.listenersAttached) return;
    this.listenersAttached = false;
    if (typeof window !== "undefined") {
      window.removeEventListener("pointerdown", this.handleUserGesture);
      window.removeEventListener("keydown", this.handleUserGesture);
      window.removeEventListener("touchstart", this.handleUserGesture);
    }
    if (typeof document !== "undefined") {
      document.removeEventListener(
        "visibilitychange",
        this.handleVisibilityChange,
      );
    }
  }

  private readStorage(key: string): string | null {
    if (!this.storage) return null;
    try {
      const value = this.storage.getItem(key);
      return typeof value === "string" ? value : null;
    } catch {
      return null;
    }
  }

  private writeStorage(key: string, value: string): void {
    if (!this.storage) return;
    try {
      this.storage.setItem(key, value);
    } catch {
      // Ignore quota, private mode, and security errors.
    }
  }

  private readInitialVolume(): number {
    const raw = this.readStorage(this.volumeKey);
    if (raw === null) return FOLEY_DEFAULT_VOLUME;
    const parsed = Number.parseFloat(raw);
    if (!Number.isFinite(parsed)) return FOLEY_DEFAULT_VOLUME;
    return foleyClamp01(parsed);
  }

  private readInitialMuted(): boolean {
    const raw = this.readStorage(this.mutedKey);
    if (raw === null) return FOLEY_DEFAULT_MUTED;
    const value = raw.trim().toLowerCase();
    return value === "true" || value === "1";
  }
}
