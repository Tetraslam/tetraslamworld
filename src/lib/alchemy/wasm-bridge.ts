import { formatChecksumHex, type InspectReading } from "./format";

export const SIM_W = 512;
export const SIM_H = 320;
export const SIM_N = SIM_W * SIM_H;

export const ARENA_ALIGN = 16;

/**
 * Arena byte and element counts for the six WASM buffers.
 * `cellsI32`, `fieldsI32`, `scratchI32`, `rgba` and `inspectOut` are i32/u32
 * arrays; `cellsU8` is a flat byte plane.
 */
export const ARENA_SIZES = {
  cellsU8: { elements: 1310720, elemBytes: 1, bytes: 1310720 },
  cellsI32: { elements: 491520, elemBytes: 4, bytes: 1966080 },
  fieldsI32: { elements: 73216, elemBytes: 4, bytes: 292864 },
  scratchI32: { elements: 327680, elemBytes: 4, bytes: 1310720 },
  rgba: { elements: 163840, elemBytes: 4, bytes: 655360 },
  inspectOut: { elements: 16, elemBytes: 4, bytes: 64 },
  totalBytes: 5535808,
} as const;

export const ARENA_TOTAL_BYTES = 5535808;

/** Slots in the `fields_i32` header (indices 0..31). */
export const HEADER_SLOTS = {
  TICK: 0,
  SEED_LO: 1,
  SEED_HI: 2,
  RNG_LO: 3,
  RNG_HI: 4,
  ACTIVE_CHUNKS: 5,
  ACTIVE_CELLS: 6,
  AMBIENT_TEMP: 7,
  GRAVITY_Y: 8,
  SUN_INTENSITY: 9,
  SND_SAND: 10,
  SND_WATER: 11,
  SND_FIRE: 12,
  SND_STEAM: 13,
  SND_ACID: 14,
  SND_ELECTRIC: 15,
  SND_LASER: 16,
  SND_EXPLOSION: 17,
  SND_BIO: 18,
  SND_GLASS: 19,
  TOTAL_MASS_LO: 20,
  TOTAL_MASS_HI: 21,
  TOTAL_ENERGY_LO: 22,
  TOTAL_ENERGY_HI: 23,
  CHECKSUM_LO: 24,
  CHECKSUM_HI: 25,
  PRESET_ID: 26,
  REACTIONS_TICK: 27,
  RAYS_TRACED: 28,
  ARCS_FIRED: 29,
  STEP_US: 30,
  VERSION: 31,
} as const;

export interface TelemetrySnapshot {
  tick: number;
  activeChunks: number;
  activeCells: number;
  ambientTempDk: number;
  gravityY: number;
  sunIntensity: number;
  audioChannels: Int32Array;
  checksumLo: number;
  checksumHi: number;
  checksumHex: string;
  presetId: number;
  reactionsTick: number;
  raysTraced: number;
  arcsFired: number;
  stepUs: number;
  version: number;
  wasmByteLength: number;
  wasmGzipEstimate: number;
  wasmBrotliEstimate: number;
  wasmTransferBytes: number;
}

/**
 * Raw WebAssembly exports emitted by the Blood wasm target. Every slice is
 * passed as a pointer followed by its element count.
 */
export interface AlchemyWasmExports {
  memory: WebAssembly.Memory;
  blood_alloc: (bytes: number, align: number) => number;
  blood_free: (ptr: number, bytes: number) => void;
  __wasm_call_ctors?: () => void;
  alchemy_init: (
    cellsU8Ptr: number,
    cellsU8Len: number,
    cellsI32Ptr: number,
    cellsI32Len: number,
    fieldsI32Ptr: number,
    fieldsI32Len: number,
    scratchI32Ptr: number,
    scratchI32Len: number,
    seed: bigint,
    presetId: number,
  ) => number;
  alchemy_step: (
    cellsU8Ptr: number,
    cellsU8Len: number,
    cellsI32Ptr: number,
    cellsI32Len: number,
    fieldsI32Ptr: number,
    fieldsI32Len: number,
    scratchI32Ptr: number,
    scratchI32Len: number,
  ) => number;
  alchemy_render: (
    cellsU8Ptr: number,
    cellsU8Len: number,
    cellsI32Ptr: number,
    cellsI32Len: number,
    fieldsI32Ptr: number,
    fieldsI32Len: number,
    scratchI32Ptr: number,
    scratchI32Len: number,
    rgbaPtr: number,
    rgbaLen: number,
    lens: number,
    darkMode: number,
  ) => number;
  alchemy_brush: (
    cellsU8Ptr: number,
    cellsU8Len: number,
    cellsI32Ptr: number,
    cellsI32Len: number,
    fieldsI32Ptr: number,
    fieldsI32Len: number,
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    radius: number,
    mat: number,
    mode: number,
  ) => number;
  alchemy_inspect: (
    cellsU8Ptr: number,
    cellsU8Len: number,
    cellsI32Ptr: number,
    cellsI32Len: number,
    fieldsI32Ptr: number,
    fieldsI32Len: number,
    x: number,
    y: number,
    outPtr: number,
    outLen: number,
  ) => number;
  alchemy_checksum: (
    cellsU8Ptr: number,
    cellsU8Len: number,
    cellsI32Ptr: number,
    cellsI32Len: number,
    fieldsI32Ptr: number,
    fieldsI32Len: number,
  ) => bigint | number;
  alchemy_preset: (
    cellsU8Ptr: number,
    cellsU8Len: number,
    cellsI32Ptr: number,
    cellsI32Len: number,
    fieldsI32Ptr: number,
    fieldsI32Len: number,
    scratchI32Ptr: number,
    scratchI32Len: number,
    presetId: number,
    seed: bigint,
  ) => number;
}

interface ArenaViews {
  cellsU8: Uint8Array;
  cellsI32: Int32Array;
  fieldsI32: Int32Array;
  scratchI32: Int32Array;
  rgbaU32: Uint32Array;
  rgbaBytes: Uint8Array;
  inspectOut: Int32Array;
}

const REQUIRED_WASM_EXPORTS = [
  "blood_alloc",
  "blood_free",
  "alchemy_init",
  "alchemy_step",
  "alchemy_render",
  "alchemy_brush",
  "alchemy_inspect",
  "alchemy_checksum",
  "alchemy_preset",
] as const;

const AUDIO_CHANNEL_COUNT = 10;
const MIN_TEMP_DK = 50;
const MAX_TEMP_DK = 80000;
// Measured on the built artifact: 424658 raw bytes compress to 102826 (gzip)
// and 75082 (brotli). Ratios are kept exact so estimates scale off the real
// artifact rather than a rounded guess.
const MEASURED_GZIP_RATIO = 102826 / 424658;
const MEASURED_BROTLI_RATIO = 75082 / 424658;
const U64_MASK_LO = BigInt(0xffffffff);
const U64_SHIFT_HI = BigInt(32);

function toU32(value: number): number {
  return Number.isFinite(value) ? Math.trunc(value) >>> 0 : 0;
}

function toI32(value: number): number {
  return Number.isFinite(value) ? Math.trunc(value) | 0 : 0;
}

function toSeedBigInt(seed: number | bigint): bigint {
  // ES2017 target: BigInt literals ("0n") are forbidden; call BigInt() instead.
  // Preserve the full u64 seed: `seed >>> 0` would truncate to 32 bits and
  // collapse seeds that differ only above 2**32.
  if (typeof seed === "bigint") {
    return BigInt.asUintN(64, seed);
  }
  if (!Number.isFinite(seed)) {
    return BigInt(0);
  }
  return BigInt.asUintN(64, BigInt(Math.trunc(seed)));
}

function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) {
    return min;
  }
  const truncated = Math.trunc(value);
  if (truncated < min) {
    return min;
  }
  if (truncated > max) {
    return max;
  }
  return truncated;
}

function estimateGzip(sizeBytes: number): number {
  return sizeBytes > 0 ? Math.round(sizeBytes * MEASURED_GZIP_RATIO) : 0;
}

function estimateBrotli(sizeBytes: number): number {
  return sizeBytes > 0 ? Math.round(sizeBytes * MEASURED_BROTLI_RATIO) : 0;
}

/**
 * Reads the browser's measured encoded transfer size for the WASM resource.
 * Returns 0 when the Resource Timing API is unavailable, no entry matches, or
 * the encoded size is not strictly smaller than the decoded byte length (which
 * happens when the response was uncompressed or CORS hid the real size).
 */
function readEncodedTransferBytes(
  url: string,
  responseUrl: string,
  rawByteLength: number,
): number {
  if (
    typeof performance === "undefined" ||
    typeof performance.getEntriesByType !== "function"
  ) {
    return 0;
  }
  const entries = performance.getEntriesByType("resource");
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const entry = entries[i] as PerformanceResourceTiming;
    const name = entry.name;
    const matches =
      (responseUrl.length > 0 && name === responseUrl) ||
      name === url ||
      (url.startsWith("/") && name.endsWith(url));
    if (!matches) {
      continue;
    }
    const encoded = entry.encodedBodySize;
    if (
      typeof encoded === "number" &&
      Number.isFinite(encoded) &&
      encoded > 0 &&
      (rawByteLength === 0 || encoded < rawByteLength)
    ) {
      return Math.floor(encoded);
    }
    return 0;
  }
  return 0;
}

/**
 * Bridge over the Blood-compiled Alchemy WebAssembly module.
 *
 * All six arena buffers are allocated before any TypedArray view is created,
 * because `blood_alloc` may grow memory and detach existing views. Every call
 * and getter re-checks `memory.buffer` identity and rebuilds all seven views if
 * the buffer was replaced.
 */
export class AlchemyWasmBridge {
  private readonly wasm: AlchemyWasmExports;
  private readonly memory: WebAssembly.Memory;

  readonly wasmByteLength: number;
  readonly wasmGzipEstimate: number;
  readonly wasmBrotliEstimate: number;
  readonly wasmTransferBytes: number;

  private cellsU8Ptr = 0;
  private cellsI32Ptr = 0;
  private fieldsI32Ptr = 0;
  private scratchI32Ptr = 0;
  private rgbaPtr = 0;
  private inspectOutPtr = 0;

  private views: ArenaViews | null = null;
  private lastBuffer: ArrayBuffer | null = null;
  private lastByteLength = 0;
  private disposed = false;

  constructor(
    instance: WebAssembly.Instance,
    wasmByteLength = 0,
    wasmGzipEstimate?: number,
    wasmBrotliEstimate?: number,
    wasmTransferBytes = 0,
  ) {
    const rawExports = instance.exports;
    const missing: string[] = [];

    if (!(rawExports.memory instanceof WebAssembly.Memory)) {
      missing.push("memory");
    }
    for (const name of REQUIRED_WASM_EXPORTS) {
      if (typeof rawExports[name] !== "function") {
        missing.push(name);
      }
    }
    if (missing.length > 0) {
      throw new Error(
        `alchemy wasm module is missing required exports: ${missing.join(", ")}`,
      );
    }

    this.wasm = rawExports as unknown as AlchemyWasmExports;
    this.memory = this.wasm.memory;
    this.wasmByteLength =
      Number.isFinite(wasmByteLength) && wasmByteLength > 0
        ? Math.floor(wasmByteLength)
        : 0;
    this.wasmGzipEstimate =
      typeof wasmGzipEstimate === "number" && Number.isFinite(wasmGzipEstimate)
        ? Math.max(0, Math.round(wasmGzipEstimate))
        : estimateGzip(this.wasmByteLength);
    this.wasmBrotliEstimate =
      typeof wasmBrotliEstimate === "number" &&
      Number.isFinite(wasmBrotliEstimate)
        ? Math.max(0, Math.round(wasmBrotliEstimate))
        : estimateBrotli(this.wasmByteLength);
    this.wasmTransferBytes =
      Number.isFinite(wasmTransferBytes) && wasmTransferBytes > 0
        ? Math.floor(wasmTransferBytes)
        : 0;

    try {
      const ctors = this.wasm.__wasm_call_ctors;
      if (typeof ctors === "function") {
        ctors();
      }
      this.allocateArena();
    } catch (error) {
      this.dispose();
      throw error;
    }
  }

  private allocateArena(): void {
    const allocated: Array<{ ptr: number; bytes: number }> = [];
    const alloc = (name: string, bytes: number): number => {
      const ptr = this.wasm.blood_alloc(bytes, ARENA_ALIGN) >>> 0;
      if (ptr === 0) {
        throw new Error(
          `alchemy wasm allocation failed for ${name} (${bytes} bytes)`,
        );
      }
      if ((ptr & (ARENA_ALIGN - 1)) !== 0) {
        throw new Error(
          `alchemy wasm returned misaligned pointer 0x${ptr.toString(16)} for ${name}`,
        );
      }
      allocated.push({ ptr, bytes });
      return ptr;
    };

    try {
      const cellsU8Ptr = alloc("cellsU8", ARENA_SIZES.cellsU8.bytes);
      const cellsI32Ptr = alloc("cellsI32", ARENA_SIZES.cellsI32.bytes);
      const fieldsI32Ptr = alloc("fieldsI32", ARENA_SIZES.fieldsI32.bytes);
      const scratchI32Ptr = alloc("scratchI32", ARENA_SIZES.scratchI32.bytes);
      const rgbaPtr = alloc("rgba", ARENA_SIZES.rgba.bytes);
      const inspectOutPtr = alloc("inspectOut", ARENA_SIZES.inspectOut.bytes);

      this.cellsU8Ptr = cellsU8Ptr;
      this.cellsI32Ptr = cellsI32Ptr;
      this.fieldsI32Ptr = fieldsI32Ptr;
      this.scratchI32Ptr = scratchI32Ptr;
      this.rgbaPtr = rgbaPtr;
      this.inspectOutPtr = inspectOutPtr;
    } catch (error) {
      for (const entry of allocated) {
        this.wasm.blood_free(entry.ptr, entry.bytes);
      }
      throw error;
    }

    this.rebuildViews(this.memory.buffer);
  }

  private checkArenaBounds(memoryBytes: number): void {
    const allocations: Array<[string, number, number]> = [
      ["cellsU8", this.cellsU8Ptr, ARENA_SIZES.cellsU8.bytes],
      ["cellsI32", this.cellsI32Ptr, ARENA_SIZES.cellsI32.bytes],
      ["fieldsI32", this.fieldsI32Ptr, ARENA_SIZES.fieldsI32.bytes],
      ["scratchI32", this.scratchI32Ptr, ARENA_SIZES.scratchI32.bytes],
      ["rgba", this.rgbaPtr, ARENA_SIZES.rgba.bytes],
      ["inspectOut", this.inspectOutPtr, ARENA_SIZES.inspectOut.bytes],
    ];
    for (const [name, ptr, bytes] of allocations) {
      if (ptr === 0 || ptr > memoryBytes - bytes) {
        throw new Error(
          `alchemy arena buffer ${name} [${ptr}, ${ptr + bytes}) exceeds wasm memory (${memoryBytes} bytes)`,
        );
      }
    }
  }

  private rebuildViews(buffer: ArrayBuffer): ArenaViews {
    this.checkArenaBounds(buffer.byteLength);
    const views: ArenaViews = {
      cellsU8: new Uint8Array(
        buffer,
        this.cellsU8Ptr,
        ARENA_SIZES.cellsU8.elements,
      ),
      cellsI32: new Int32Array(
        buffer,
        this.cellsI32Ptr,
        ARENA_SIZES.cellsI32.elements,
      ),
      fieldsI32: new Int32Array(
        buffer,
        this.fieldsI32Ptr,
        ARENA_SIZES.fieldsI32.elements,
      ),
      scratchI32: new Int32Array(
        buffer,
        this.scratchI32Ptr,
        ARENA_SIZES.scratchI32.elements,
      ),
      rgbaU32: new Uint32Array(buffer, this.rgbaPtr, ARENA_SIZES.rgba.elements),
      rgbaBytes: new Uint8Array(buffer, this.rgbaPtr, ARENA_SIZES.rgba.bytes),
      inspectOut: new Int32Array(
        buffer,
        this.inspectOutPtr,
        ARENA_SIZES.inspectOut.elements,
      ),
    };
    this.views = views;
    this.lastBuffer = buffer;
    this.lastByteLength = buffer.byteLength;
    return views;
  }

  private assertNotDisposed(): void {
    if (this.disposed) {
      throw new Error("AlchemyWasmBridge has been disposed");
    }
  }

  /** Rebuilds all seven TypedArray views if the WASM memory buffer changed. */
  ensureViews(): void {
    this.liveViews();
  }

  private liveViews(): ArenaViews {
    this.assertNotDisposed();
    const buffer = this.memory.buffer;
    if (
      this.views !== null &&
      this.lastBuffer === buffer &&
      this.lastByteLength === buffer.byteLength
    ) {
      return this.views;
    }
    return this.rebuildViews(buffer);
  }

  init(seed: number | bigint, presetId: number): number {
    this.liveViews();
    return this.wasm.alchemy_init(
      this.cellsU8Ptr,
      ARENA_SIZES.cellsU8.elements,
      this.cellsI32Ptr,
      ARENA_SIZES.cellsI32.elements,
      this.fieldsI32Ptr,
      ARENA_SIZES.fieldsI32.elements,
      this.scratchI32Ptr,
      ARENA_SIZES.scratchI32.elements,
      toSeedBigInt(seed),
      toU32(presetId),
    );
  }

  step(): number {
    this.liveViews();
    return this.wasm.alchemy_step(
      this.cellsU8Ptr,
      ARENA_SIZES.cellsU8.elements,
      this.cellsI32Ptr,
      ARENA_SIZES.cellsI32.elements,
      this.fieldsI32Ptr,
      ARENA_SIZES.fieldsI32.elements,
      this.scratchI32Ptr,
      ARENA_SIZES.scratchI32.elements,
    );
  }

  render(lens: number, darkMode: boolean | number = false): number {
    this.liveViews();
    return this.wasm.alchemy_render(
      this.cellsU8Ptr,
      ARENA_SIZES.cellsU8.elements,
      this.cellsI32Ptr,
      ARENA_SIZES.cellsI32.elements,
      this.fieldsI32Ptr,
      ARENA_SIZES.fieldsI32.elements,
      this.scratchI32Ptr,
      ARENA_SIZES.scratchI32.elements,
      this.rgbaPtr,
      ARENA_SIZES.rgba.elements,
      toU32(lens),
      darkMode ? 1 : 0,
    );
  }

  brush(
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    radius: number,
    mat: number,
    mode: number,
  ): number {
    this.liveViews();
    return this.wasm.alchemy_brush(
      this.cellsU8Ptr,
      ARENA_SIZES.cellsU8.elements,
      this.cellsI32Ptr,
      ARENA_SIZES.cellsI32.elements,
      this.fieldsI32Ptr,
      ARENA_SIZES.fieldsI32.elements,
      clampInt(x0, 0, SIM_W - 1),
      clampInt(y0, 0, SIM_H - 1),
      clampInt(x1, 0, SIM_W - 1),
      clampInt(y1, 0, SIM_H - 1),
      clampInt(radius, 0, Math.max(SIM_W, SIM_H)),
      toU32(mat),
      toU32(mode),
    );
  }

  inspect(x: number, y: number): InspectReading {
    this.liveViews();
    const cx = clampInt(x, 0, SIM_W - 1);
    const cy = clampInt(y, 0, SIM_H - 1);
    const status = this.wasm.alchemy_inspect(
      this.cellsU8Ptr,
      ARENA_SIZES.cellsU8.elements,
      this.cellsI32Ptr,
      ARENA_SIZES.cellsI32.elements,
      this.fieldsI32Ptr,
      ARENA_SIZES.fieldsI32.elements,
      cx,
      cy,
      this.inspectOutPtr,
      ARENA_SIZES.inspectOut.elements,
    );
    // The call could grow memory; re-fetch the view before reading output.
    const out = this.liveViews().inspectOut;
    return {
      x: cx,
      y: cy,
      // Blood `alchemy_inspect` returns 1 on success and 0 for invalid
      // coordinates or buffers; the output buffer is untouched on failure.
      valid: status !== 0,
      mat: out[0],
      variant: out[1],
      life: out[2],
      flags: out[3],
      mass: out[4],
      vx: out[5],
      vy: out[6],
      charge: out[7],
      tempDk: out[8],
      enthalpy: out[9],
      store: out[10],
      pressure: out[11],
      lightR: out[12],
      lightG: out[13],
      lightB: out[14],
      o2: out[15],
    };
  }

  checksum(): { lo: number; hi: number } {
    this.liveViews();
    const raw = this.wasm.alchemy_checksum(
      this.cellsU8Ptr,
      ARENA_SIZES.cellsU8.elements,
      this.cellsI32Ptr,
      ARENA_SIZES.cellsI32.elements,
      this.fieldsI32Ptr,
      ARENA_SIZES.fieldsI32.elements,
    );
    const value =
      typeof raw === "bigint"
        ? BigInt.asUintN(64, raw)
        : BigInt.asUintN(64, BigInt(Math.trunc(raw)));
    const lo = Number(value & U64_MASK_LO) >>> 0;
    const hi = Number(value >> U64_SHIFT_HI) >>> 0;
    return { lo, hi };
  }

  /** Canonical 16-character lowercase hex of the current state checksum. */
  checksumHex(): string {
    const { lo, hi } = this.checksum();
    return formatChecksumHex(lo, hi);
  }

  loadPreset(presetId: number, seed: number | bigint): number {
    this.liveViews();
    return this.wasm.alchemy_preset(
      this.cellsU8Ptr,
      ARENA_SIZES.cellsU8.elements,
      this.cellsI32Ptr,
      ARENA_SIZES.cellsI32.elements,
      this.fieldsI32Ptr,
      ARENA_SIZES.fieldsI32.elements,
      this.scratchI32Ptr,
      ARENA_SIZES.scratchI32.elements,
      toU32(presetId),
      toSeedBigInt(seed),
    );
  }

  getTelemetry(): TelemetrySnapshot {
    const fields = this.liveViews().fieldsI32;
    const audioChannels = new Int32Array(AUDIO_CHANNEL_COUNT);
    for (let i = 0; i < AUDIO_CHANNEL_COUNT; i += 1) {
      audioChannels[i] = fields[HEADER_SLOTS.SND_SAND + i];
    }
    const checksumLo = fields[HEADER_SLOTS.CHECKSUM_LO] >>> 0;
    const checksumHi = fields[HEADER_SLOTS.CHECKSUM_HI] >>> 0;
    return {
      tick: fields[HEADER_SLOTS.TICK] >>> 0,
      activeChunks: fields[HEADER_SLOTS.ACTIVE_CHUNKS] >>> 0,
      activeCells: fields[HEADER_SLOTS.ACTIVE_CELLS] >>> 0,
      ambientTempDk: fields[HEADER_SLOTS.AMBIENT_TEMP],
      gravityY: fields[HEADER_SLOTS.GRAVITY_Y],
      sunIntensity: fields[HEADER_SLOTS.SUN_INTENSITY],
      audioChannels,
      checksumLo,
      checksumHi,
      checksumHex: formatChecksumHex(checksumLo, checksumHi),
      presetId: fields[HEADER_SLOTS.PRESET_ID] >>> 0,
      reactionsTick: fields[HEADER_SLOTS.REACTIONS_TICK] >>> 0,
      raysTraced: fields[HEADER_SLOTS.RAYS_TRACED] >>> 0,
      arcsFired: fields[HEADER_SLOTS.ARCS_FIRED] >>> 0,
      stepUs: fields[HEADER_SLOTS.STEP_US] >>> 0,
      version: fields[HEADER_SLOTS.VERSION] >>> 0,
      wasmByteLength: this.wasmByteLength,
      wasmGzipEstimate: this.wasmGzipEstimate,
      wasmBrotliEstimate: this.wasmBrotliEstimate,
      wasmTransferBytes: this.wasmTransferBytes,
    };
  }

  /**
   * Live zero-copy RGBA bytes (655360 bytes, ABGR u32 little-endian). Valid
   * until the next WASM call that grows memory or dispose(); re-fetch right
   * before upload rather than caching the reference.
   */
  getRgbaBytes(): Uint8Array {
    return this.liveViews().rgbaBytes;
  }

  /** Live zero-copy `fields_i32` view (73216 elements). Do not cache across calls. */
  getFieldsI32(): Int32Array {
    return this.liveViews().fieldsI32;
  }

  /** Writes the ambient temperature in deci-Kelvin (2950 = 295.0 K). */
  setAmbientTemp(dK: number): void {
    const fields = this.liveViews().fieldsI32;
    fields[HEADER_SLOTS.AMBIENT_TEMP] = clampInt(dK, MIN_TEMP_DK, MAX_TEMP_DK);
  }

  /** Writes the sun intensity percentage (0..100). */
  setSunIntensity(pct: number): void {
    const fields = this.liveViews().fieldsI32;
    fields[HEADER_SLOTS.SUN_INTENSITY] = clampInt(pct, 0, 100);
  }

  /**
   * Writes gravity into `fields_i32[8]` verbatim (truncated to i32). The engine
   * defines the fixed-point scale; this bridge does not rescale the value.
   */
  setGravity(g: number): void {
    const fields = this.liveViews().fieldsI32;
    fields[HEADER_SLOTS.GRAVITY_Y] = toI32(g);
  }

  /**
   * Clears cells, scratch and output buffers and resets per-tick counters while
   * preserving configuration slots (seed, RNG, ambient, gravity, sun, preset,
   * version).
   */
  clearVessel(): void {
    const views = this.liveViews();
    views.cellsU8.fill(0);
    views.cellsI32.fill(0);
    views.scratchI32.fill(0);
    views.rgbaBytes.fill(0);
    views.inspectOut.fill(0);
    const fields = views.fieldsI32;
    fields[HEADER_SLOTS.TICK] = 0;
    fields[HEADER_SLOTS.ACTIVE_CHUNKS] = 0;
    fields[HEADER_SLOTS.ACTIVE_CELLS] = 0;
    for (let i = 0; i < AUDIO_CHANNEL_COUNT; i += 1) {
      fields[HEADER_SLOTS.SND_SAND + i] = 0;
    }
    fields[HEADER_SLOTS.TOTAL_MASS_LO] = 0;
    fields[HEADER_SLOTS.TOTAL_MASS_HI] = 0;
    fields[HEADER_SLOTS.TOTAL_ENERGY_LO] = 0;
    fields[HEADER_SLOTS.TOTAL_ENERGY_HI] = 0;
    fields[HEADER_SLOTS.CHECKSUM_LO] = 0;
    fields[HEADER_SLOTS.CHECKSUM_HI] = 0;
    fields[HEADER_SLOTS.REACTIONS_TICK] = 0;
    fields[HEADER_SLOTS.RAYS_TRACED] = 0;
    fields[HEADER_SLOTS.ARCS_FIRED] = 0;
    fields[HEADER_SLOTS.STEP_US] = 0;
  }

  /** Frees all six arena allocations. Idempotent and never throws. */
  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    const free = this.wasm.blood_free;
    const entries: Array<[number, number]> = [
      [this.inspectOutPtr, ARENA_SIZES.inspectOut.bytes],
      [this.rgbaPtr, ARENA_SIZES.rgba.bytes],
      [this.scratchI32Ptr, ARENA_SIZES.scratchI32.bytes],
      [this.fieldsI32Ptr, ARENA_SIZES.fieldsI32.bytes],
      [this.cellsI32Ptr, ARENA_SIZES.cellsI32.bytes],
      [this.cellsU8Ptr, ARENA_SIZES.cellsU8.bytes],
    ];
    this.cellsU8Ptr = 0;
    this.cellsI32Ptr = 0;
    this.fieldsI32Ptr = 0;
    this.scratchI32Ptr = 0;
    this.rgbaPtr = 0;
    this.inspectOutPtr = 0;
    if (typeof free === "function") {
      for (const [ptr, bytes] of entries) {
        if (ptr === 0) {
          continue;
        }
        try {
          free(ptr, bytes);
        } catch {
          // dispose must never throw, even after a corrupt heap or partial init
        }
      }
    }
    this.views = null;
    this.lastBuffer = null;
    this.lastByteLength = 0;
  }
}

/**
 * Loads and instantiates `/alchemy/alchemy.wasm`. Tries
 * `WebAssembly.instantiateStreaming` on a response clone first, then falls back
 * to `arrayBuffer()` + `WebAssembly.instantiate` on any streaming failure.
 * Raw byte length comes from the decoded ArrayBuffer used to instantiate.
 */
export async function loadAlchemyWasm(
  url = "/alchemy/alchemy.wasm",
): Promise<AlchemyWasmBridge> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(
      `failed to fetch alchemy wasm: ${response.status} ${response.statusText}`,
    );
  }

  let instance: WebAssembly.Instance | null = null;
  let bytes: ArrayBuffer | null = null;

  if (
    typeof WebAssembly.instantiateStreaming === "function" &&
    typeof response.clone === "function"
  ) {
    try {
      const result = await WebAssembly.instantiateStreaming(
        response.clone(),
        {},
      );
      instance = result.instance;
    } catch {
      instance = null;
    }
  }

  if (instance === null) {
    bytes = await response.arrayBuffer();
    const result = await WebAssembly.instantiate(bytes, {});
    instance = result.instance;
  } else {
    try {
      bytes = await response.arrayBuffer();
    } catch {
      bytes = null;
    }
  }

  const wasmByteLength = bytes
    ? bytes.byteLength
    : parseContentLength(response);
  const gzipEstimate = estimateGzip(wasmByteLength);
  const brotliEstimate = estimateBrotli(wasmByteLength);
  const contentEncoding = response.headers?.get("content-encoding") ?? "";
  const contentLength = parseContentLength(response);
  const compressedTransfer =
    contentEncoding.length > 0 &&
    contentLength > 0 &&
    contentLength <= wasmByteLength
      ? contentLength
      : 0;
  const measuredTransfer =
    readEncodedTransferBytes(url, response.url ?? "", wasmByteLength) ||
    compressedTransfer;

  return new AlchemyWasmBridge(
    instance,
    wasmByteLength,
    gzipEstimate,
    brotliEstimate,
    measuredTransfer,
  );
}

function parseContentLength(response: Response): number {
  const raw = response.headers?.get("content-length");
  if (!raw) {
    return 0;
  }
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

/** Instantiates a bridge from raw WASM bytes (Node/Vitest tests or prefetched buffers). */
export async function instantiateAlchemyWasm(
  bytes: ArrayBuffer | Uint8Array,
): Promise<AlchemyWasmBridge> {
  const source = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (source.byteLength === 0) {
    throw new Error("alchemy wasm bytes are empty");
  }
  const result = await WebAssembly.instantiate(source as BufferSource, {});
  return new AlchemyWasmBridge(
    result.instance,
    source.byteLength,
    estimateGzip(source.byteLength),
    estimateBrotli(source.byteLength),
    0,
  );
}
