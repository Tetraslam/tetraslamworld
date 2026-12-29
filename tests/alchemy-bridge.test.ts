import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AlchemyWasmBridge,
  ARENA_ALIGN,
  ARENA_SIZES,
  ARENA_TOTAL_BYTES,
  HEADER_SLOTS,
  instantiateAlchemyWasm,
  loadAlchemyWasm,
  SIM_H,
  SIM_N,
  SIM_W,
} from "@/lib/alchemy/wasm-bridge";

const PAGE_BYTES = 65536;
const INITIAL_PAGES = 90;
const INITIAL_MEMORY_BYTES = INITIAL_PAGES * PAGE_BYTES;

type AlchemyFnName =
  | "alchemy_init"
  | "alchemy_step"
  | "alchemy_render"
  | "alchemy_brush"
  | "alchemy_inspect"
  | "alchemy_checksum"
  | "alchemy_preset";

type CallArgs = Array<number | bigint>;

interface AllocRecord {
  bytes: number;
  align: number;
  ptr: number;
}

interface FreeRecord {
  ptr: number;
  bytes: number;
}

type ExportHandler = (args: CallArgs, fake: FakeWasm) => number | bigint;

interface FakeWasmOptions {
  withCtors?: boolean;
  omitExports?: string[];
  allocOverride?: (
    index: number,
    candidate: number,
    bytes: number,
    fake: FakeWasm,
  ) => number;
  allocGrowAt?: number;
  freeThrows?: boolean;
  handlers?: Partial<Record<AlchemyFnName, ExportHandler>>;
}

interface FakeWasm {
  memory: WebAssembly.Memory;
  instance: WebAssembly.Instance;
  exports: Record<string, unknown>;
  allocs: AllocRecord[];
  frees: FreeRecord[];
  freeAttempts: FreeRecord[];
  events: string[];
  calls: Record<AlchemyFnName, CallArgs[]>;
  grow: (pages?: number) => number;
}

function createFakeWasm(options: FakeWasmOptions = {}): FakeWasm {
  const memory = new WebAssembly.Memory({ initial: INITIAL_PAGES });
  const allocs: AllocRecord[] = [];
  const frees: FreeRecord[] = [];
  const freeAttempts: FreeRecord[] = [];
  const events: string[] = [];
  const calls: Record<AlchemyFnName, CallArgs[]> = {
    alchemy_init: [],
    alchemy_step: [],
    alchemy_render: [],
    alchemy_brush: [],
    alchemy_inspect: [],
    alchemy_checksum: [],
    alchemy_preset: [],
  };
  let nextPtr = 16;

  const fake: FakeWasm = {
    memory,
    instance: { exports: {} } as unknown as WebAssembly.Instance,
    exports: {},
    allocs,
    frees,
    freeAttempts,
    events,
    calls,
    grow: (pages = 1) => memory.grow(pages),
  };

  const bloodAlloc = (bytes: number, align: number): number => {
    const index = allocs.length;
    const effectiveAlign = align > 0 ? align : 1;
    const candidate = Math.ceil(nextPtr / effectiveAlign) * effectiveAlign;
    if (options.allocGrowAt === index) {
      memory.grow(1);
      events.push(`grow-before-alloc:${index}`);
    }
    const ptr = options.allocOverride
      ? options.allocOverride(index, candidate, bytes, fake)
      : candidate;
    allocs.push({ bytes, align, ptr });
    events.push(`alloc:${bytes}:${align}`);
    if (ptr > 0) {
      nextPtr = ptr + bytes;
    }
    return ptr;
  };

  const bloodFree = (ptr: number, bytes: number): void => {
    freeAttempts.push({ ptr, bytes });
    events.push(`free:${ptr}:${bytes}`);
    if (options.freeThrows) {
      throw new Error("blood_free exploded");
    }
    frees.push({ ptr, bytes });
  };

  const makeExport = (
    name: AlchemyFnName,
  ): ((...args: CallArgs) => number | bigint) => {
    return (...args: CallArgs): number | bigint => {
      calls[name].push(args);
      events.push(name);
      const handler = options.handlers?.[name];
      if (handler) {
        return handler(args, fake);
      }
      // Real `alchemy_inspect` returns 1 on success and 0 on invalid input.
      return name === "alchemy_inspect" ? 1 : 0;
    };
  };

  const exportsObj: Record<string, unknown> = {
    memory,
    blood_alloc: bloodAlloc,
    blood_free: bloodFree,
    alchemy_init: makeExport("alchemy_init"),
    alchemy_step: makeExport("alchemy_step"),
    alchemy_render: makeExport("alchemy_render"),
    alchemy_brush: makeExport("alchemy_brush"),
    alchemy_inspect: makeExport("alchemy_inspect"),
    alchemy_checksum: makeExport("alchemy_checksum"),
    alchemy_preset: makeExport("alchemy_preset"),
  };
  if (options.withCtors !== false) {
    exportsObj.__wasm_call_ctors = () => {
      events.push("ctors");
    };
  }
  for (const name of options.omitExports ?? []) {
    delete exportsObj[name];
  }

  fake.exports = exportsObj;
  fake.instance = { exports: exportsObj } as unknown as WebAssembly.Instance;
  return fake;
}

function makeBridge(
  options: FakeWasmOptions = {},
  wasmByteLength?: number,
  wasmGzipEstimate?: number,
  wasmBrotliEstimate?: number,
  wasmTransferBytes?: number,
): { fake: FakeWasm; bridge: AlchemyWasmBridge } {
  const fake = createFakeWasm(options);
  const bridge = new AlchemyWasmBridge(
    fake.instance,
    wasmByteLength,
    wasmGzipEstimate,
    wasmBrotliEstimate,
    wasmTransferBytes,
  );
  return { fake, bridge };
}

function arenaPtrs(fake: FakeWasm): {
  cellsU8: number;
  cellsI32: number;
  fieldsI32: number;
  scratchI32: number;
  rgba: number;
  inspectOut: number;
} {
  return {
    cellsU8: fake.allocs[0].ptr,
    cellsI32: fake.allocs[1].ptr,
    fieldsI32: fake.allocs[2].ptr,
    scratchI32: fake.allocs[3].ptr,
    rgba: fake.allocs[4].ptr,
    inspectOut: fake.allocs[5].ptr,
  };
}

function coreArgs(ptrs: ReturnType<typeof arenaPtrs>): number[] {
  return [
    ptrs.cellsU8,
    ARENA_SIZES.cellsU8.elements,
    ptrs.cellsI32,
    ARENA_SIZES.cellsI32.elements,
    ptrs.fieldsI32,
    ARENA_SIZES.fieldsI32.elements,
  ];
}

function sliceArgs(ptrs: ReturnType<typeof arenaPtrs>): number[] {
  return [...coreArgs(ptrs), ptrs.scratchI32, ARENA_SIZES.scratchI32.elements];
}

function renderArgs(ptrs: ReturnType<typeof arenaPtrs>): number[] {
  return [...sliceArgs(ptrs), ptrs.rgba, ARENA_SIZES.rgba.elements];
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("constants", () => {
  it("exposes simulation dimensions", () => {
    expect(SIM_W).toBe(512);
    expect(SIM_H).toBe(320);
    expect(SIM_N).toBe(163840);
    expect(SIM_N).toBe(SIM_W * SIM_H);
  });

  it("exposes arena alignment, sizes and total bytes", () => {
    expect(ARENA_ALIGN).toBe(16);
    expect(ARENA_SIZES).toEqual({
      cellsU8: { elements: 1310720, elemBytes: 1, bytes: 1310720 },
      cellsI32: { elements: 491520, elemBytes: 4, bytes: 1966080 },
      fieldsI32: { elements: 73216, elemBytes: 4, bytes: 292864 },
      scratchI32: { elements: 327680, elemBytes: 4, bytes: 1310720 },
      rgba: { elements: 163840, elemBytes: 4, bytes: 655360 },
      inspectOut: { elements: 16, elemBytes: 4, bytes: 64 },
      totalBytes: 5535808,
    });
    expect(ARENA_TOTAL_BYTES).toBe(5535808);
    const sum =
      ARENA_SIZES.cellsU8.bytes +
      ARENA_SIZES.cellsI32.bytes +
      ARENA_SIZES.fieldsI32.bytes +
      ARENA_SIZES.scratchI32.bytes +
      ARENA_SIZES.rgba.bytes +
      ARENA_SIZES.inspectOut.bytes;
    expect(sum).toBe(ARENA_TOTAL_BYTES);
    expect(sum).toBe(ARENA_SIZES.totalBytes);
  });

  it("exposes exact header slot indices", () => {
    expect(HEADER_SLOTS).toEqual({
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
    });
  });
});

describe("construction and arena allocation", () => {
  it("calls __wasm_call_ctors before allocating and allocates six buffers in order", () => {
    const fake = createFakeWasm();
    const bridge = new AlchemyWasmBridge(fake.instance);

    expect(bridge).toBeInstanceOf(AlchemyWasmBridge);
    expect(fake.events[0]).toBe("ctors");
    expect(fake.events.slice(1)).toEqual([
      `alloc:${ARENA_SIZES.cellsU8.bytes}:${ARENA_ALIGN}`,
      `alloc:${ARENA_SIZES.cellsI32.bytes}:${ARENA_ALIGN}`,
      `alloc:${ARENA_SIZES.fieldsI32.bytes}:${ARENA_ALIGN}`,
      `alloc:${ARENA_SIZES.scratchI32.bytes}:${ARENA_ALIGN}`,
      `alloc:${ARENA_SIZES.rgba.bytes}:${ARENA_ALIGN}`,
      `alloc:${ARENA_SIZES.inspectOut.bytes}:${ARENA_ALIGN}`,
    ]);
    expect(fake.allocs).toEqual([
      { bytes: 1310720, align: 16, ptr: 16 },
      { bytes: 1966080, align: 16, ptr: 1310736 },
      { bytes: 292864, align: 16, ptr: 3276816 },
      { bytes: 1310720, align: 16, ptr: 3569680 },
      { bytes: 655360, align: 16, ptr: 4880400 },
      { bytes: 64, align: 16, ptr: 5535760 },
    ]);
    for (const alloc of fake.allocs) {
      expect(alloc.align).toBe(16);
      expect(alloc.ptr % 16).toBe(0);
    }
    expect(fake.freeAttempts).toHaveLength(0);
  });

  it("constructs when __wasm_call_ctors is absent", () => {
    const fake = createFakeWasm({ withCtors: false });
    const bridge = new AlchemyWasmBridge(fake.instance);

    expect(bridge).toBeInstanceOf(AlchemyWasmBridge);
    expect(fake.events[0]).toBe(
      `alloc:${ARENA_SIZES.cellsU8.bytes}:${ARENA_ALIGN}`,
    );
    expect(fake.allocs).toHaveLength(6);
  });

  it("lists every missing required export", () => {
    const required = [
      "memory",
      "blood_alloc",
      "blood_free",
      "alchemy_init",
      "alchemy_step",
      "alchemy_render",
      "alchemy_brush",
      "alchemy_inspect",
      "alchemy_checksum",
      "alchemy_preset",
    ];
    for (const name of required) {
      const fake = createFakeWasm({ omitExports: [name] });
      expect(
        () => new AlchemyWasmBridge(fake.instance),
        `omitting ${name}`,
      ).toThrow(`alchemy wasm module is missing required exports: ${name}`);
      expect(fake.allocs, `omitting ${name}`).toHaveLength(0);
    }

    const noTwo = createFakeWasm({
      omitExports: ["blood_free", "alchemy_step"],
    });
    expect(() => new AlchemyWasmBridge(noTwo.instance)).toThrow(
      "alchemy wasm module is missing required exports: blood_free, alchemy_step",
    );
    expect(noTwo.allocs).toHaveLength(0);
  });

  it("propagates a throwing __wasm_call_ctors without allocating", () => {
    const fake = createFakeWasm();
    fake.exports.__wasm_call_ctors = () => {
      throw new Error("ctors exploded");
    };
    const instance = {
      exports: fake.exports,
    } as unknown as WebAssembly.Instance;
    expect(() => new AlchemyWasmBridge(instance)).toThrow("ctors exploded");
    expect(fake.allocs).toHaveLength(0);
    expect(fake.freeAttempts).toHaveLength(0);
  });

  it("treats a non-WebAssembly.Memory memory export as missing", () => {
    const fake = createFakeWasm();
    const exportsCopy = {
      ...fake.exports,
      memory: { buffer: new ArrayBuffer(0) },
    };
    const instance = {
      exports: exportsCopy,
    } as unknown as WebAssembly.Instance;
    expect(() => new AlchemyWasmBridge(instance)).toThrow(
      "alchemy wasm module is missing required exports: memory",
    );
    expect(fake.allocs).toHaveLength(0);
  });

  it("frees prior allocations when the second allocation fails", () => {
    const fake = createFakeWasm({
      allocOverride: (index, candidate) => (index === 1 ? 0 : candidate),
    });
    expect(() => new AlchemyWasmBridge(fake.instance)).toThrow(
      "alchemy wasm allocation failed for cellsI32 (1966080 bytes)",
    );
    expect(fake.freeAttempts).toEqual([{ ptr: 16, bytes: 1310720 }]);
    expect(fake.frees).toEqual([{ ptr: 16, bytes: 1310720 }]);
    expect(fake.allocs).toHaveLength(2);
    expect(fake.allocs[1].ptr).toBe(0);
    expect(fake.freeAttempts.every((f) => f.ptr !== 0)).toBe(true);
  });

  it("frees allocations in forward order when a later allocation fails", () => {
    const fake = createFakeWasm({
      allocOverride: (index, candidate) => (index === 2 ? 0 : candidate),
    });
    expect(() => new AlchemyWasmBridge(fake.instance)).toThrow(
      "alchemy wasm allocation failed for fieldsI32 (292864 bytes)",
    );
    expect(fake.freeAttempts).toEqual([
      { ptr: 16, bytes: 1310720 },
      { ptr: 1310736, bytes: 1966080 },
    ]);
  });

  it("throws and frees prior allocations when a pointer is misaligned", () => {
    const fake = createFakeWasm({
      allocOverride: (index, candidate) =>
        index === 5 ? candidate + 1 : candidate,
    });
    expect(() => new AlchemyWasmBridge(fake.instance)).toThrow(
      "misaligned pointer",
    );
    expect(fake.freeAttempts).toEqual([
      { ptr: 16, bytes: 1310720 },
      { ptr: 1310736, bytes: 1966080 },
      { ptr: 3276816, bytes: 292864 },
      { ptr: 3569680, bytes: 1310720 },
      { ptr: 4880400, bytes: 655360 },
    ]);
    expect(fake.frees).toEqual(fake.freeAttempts);
  });

  it("throws via checkArenaBounds and frees each allocation exactly once", () => {
    const hugePtr = 5535760 + 60000000;
    const fake = createFakeWasm({
      allocOverride: (index, candidate) =>
        index === 5 ? candidate + 60000000 : candidate,
    });
    expect(() => new AlchemyWasmBridge(fake.instance)).toThrow(
      /inspectOut .*exceeds wasm memory/,
    );
    expect(fake.freeAttempts).toEqual([
      { ptr: hugePtr, bytes: 64 },
      { ptr: 4880400, bytes: 655360 },
      { ptr: 3569680, bytes: 1310720 },
      { ptr: 3276816, bytes: 292864 },
      { ptr: 1310736, bytes: 1966080 },
      { ptr: 16, bytes: 1310720 },
    ]);
    expect(fake.frees).toEqual(fake.freeAttempts);
    const uniquePtrs = new Set(fake.freeAttempts.map((entry) => entry.ptr));
    expect(uniquePtrs.size).toBe(6);
  });

  it("derives wasmByteLength and measured gzip/brotli estimates", () => {
    const GZIP_MEASURED_RATIO = 102826 / 424658;
    const BROTLI_MEASURED_RATIO = 75082 / 424658;
    const expectedGzip = (size: number): number =>
      size > 0 ? Math.round(size * GZIP_MEASURED_RATIO) : 0;
    const expectedBrotli = (size: number): number =>
      size > 0 ? Math.round(size * BROTLI_MEASURED_RATIO) : 0;
    const cases: Array<{
      byteLength?: number;
      gzip?: number;
      brotli?: number;
      transfer?: number;
      expectedBytes: number;
      expectedGzip: number;
      expectedBrotli: number;
      expectedTransfer: number;
    }> = [
      {
        expectedBytes: 0,
        expectedGzip: 0,
        expectedBrotli: 0,
        expectedTransfer: 0,
      },
      {
        byteLength: 1000,
        expectedBytes: 1000,
        expectedGzip: 242,
        expectedBrotli: 177,
        expectedTransfer: 0,
      },
      {
        byteLength: 1000,
        gzip: 100.4,
        expectedBytes: 1000,
        expectedGzip: 100,
        expectedBrotli: 177,
        expectedTransfer: 0,
      },
      {
        byteLength: 1000,
        gzip: -5,
        expectedBytes: 1000,
        expectedGzip: 0,
        expectedBrotli: 177,
        expectedTransfer: 0,
      },
      {
        byteLength: 1000,
        gzip: Number.NaN,
        expectedBytes: 1000,
        expectedGzip: 242,
        expectedBrotli: 177,
        expectedTransfer: 0,
      },
      {
        byteLength: -5,
        expectedBytes: 0,
        expectedGzip: 0,
        expectedBrotli: 0,
        expectedTransfer: 0,
      },
      {
        byteLength: Number.POSITIVE_INFINITY,
        expectedBytes: 0,
        expectedGzip: 0,
        expectedBrotli: 0,
        expectedTransfer: 0,
      },
      {
        byteLength: Number.NaN,
        expectedBytes: 0,
        expectedGzip: 0,
        expectedBrotli: 0,
        expectedTransfer: 0,
      },
      {
        byteLength: 1000.9,
        expectedBytes: 1000,
        expectedGzip: 242,
        expectedBrotli: 177,
        expectedTransfer: 0,
      },
      {
        byteLength: 1000,
        gzip: 0,
        expectedBytes: 1000,
        expectedGzip: 0,
        expectedBrotli: 177,
        expectedTransfer: 0,
      },
      {
        byteLength: 424658,
        expectedBytes: 424658,
        expectedGzip: 102826,
        expectedBrotli: 75082,
        expectedTransfer: 0,
      },
      {
        byteLength: 1000,
        brotli: 88.6,
        transfer: 123.9,
        expectedBytes: 1000,
        expectedGzip: 242,
        expectedBrotli: 89,
        expectedTransfer: 123,
      },
      {
        byteLength: 1000,
        brotli: -3,
        transfer: Number.NaN,
        expectedBytes: 1000,
        expectedGzip: 242,
        expectedBrotli: 0,
        expectedTransfer: 0,
      },
      {
        byteLength: 1000,
        brotli: Number.NaN,
        transfer: Number.POSITIVE_INFINITY,
        expectedBytes: 1000,
        expectedGzip: 242,
        expectedBrotli: 177,
        expectedTransfer: 0,
      },
    ];
    for (const testCase of cases) {
      const { bridge } = makeBridge(
        {},
        testCase.byteLength,
        testCase.gzip,
        testCase.brotli,
        testCase.transfer,
      );
      expect(bridge.wasmByteLength).toBe(testCase.expectedBytes);
      expect(bridge.wasmGzipEstimate).toBe(testCase.expectedGzip);
      expect(bridge.wasmBrotliEstimate).toBe(testCase.expectedBrotli);
      expect(bridge.wasmTransferBytes).toBe(testCase.expectedTransfer);
      const telemetry = bridge.getTelemetry();
      expect(telemetry.wasmByteLength).toBe(testCase.expectedBytes);
      expect(telemetry.wasmGzipEstimate).toBe(testCase.expectedGzip);
      expect(telemetry.wasmBrotliEstimate).toBe(testCase.expectedBrotli);
      expect(telemetry.wasmTransferBytes).toBe(testCase.expectedTransfer);
    }
    expect(expectedGzip(424658)).toBe(102826);
    expect(expectedBrotli(424658)).toBe(75082);
  });

  it("rebuilds views correctly when memory grows during allocation", () => {
    const fake = createFakeWasm({ allocGrowAt: 2 });
    const bridge = new AlchemyWasmBridge(fake.instance);

    expect(fake.memory.buffer.byteLength).toBe(
      INITIAL_MEMORY_BYTES + PAGE_BYTES,
    );
    expect(fake.allocs).toHaveLength(6);
    const fields = bridge.getFieldsI32();
    expect(fields.length).toBe(ARENA_SIZES.fieldsI32.elements);
    expect(fields.buffer).toBe(fake.memory.buffer);
    const rgba = bridge.getRgbaBytes();
    expect(rgba.buffer).toBe(fake.memory.buffer);
    expect(rgba.length).toBe(ARENA_SIZES.rgba.bytes);
  });
});

describe("memory growth and view rebuild", () => {
  it("returns cached live typed array views over the current memory buffer", () => {
    const { fake, bridge } = makeBridge();
    const ptrs = arenaPtrs(fake);

    const fields = bridge.getFieldsI32();
    expect(fields).toBeInstanceOf(Int32Array);
    expect(fields.length).toBe(73216);
    expect(fields.byteOffset).toBe(ptrs.fieldsI32);
    expect(fields.buffer).toBe(fake.memory.buffer);
    expect(bridge.getFieldsI32()).toBe(fields);

    const rgba = bridge.getRgbaBytes();
    expect(rgba).toBeInstanceOf(Uint8Array);
    expect(rgba.length).toBe(655360);
    expect(rgba.byteOffset).toBe(ptrs.rgba);
    expect(rgba.buffer).toBe(fake.memory.buffer);
    expect(bridge.getRgbaBytes()).toBe(rgba);
  });

  it("rebuilds views when alchemy_step grows memory mid-call", () => {
    const { fake, bridge } = makeBridge({
      handlers: {
        alchemy_step: (args, h) => {
          h.grow(1);
          const fieldsPtr = Number(args[4]);
          const view = new DataView(h.memory.buffer);
          view.setInt32(fieldsPtr + HEADER_SLOTS.TICK * 4, 0x1234, true);
          return 0;
        },
      },
    });
    const ptrs = arenaPtrs(fake);
    const oldFields = bridge.getFieldsI32();
    const oldBuffer = fake.memory.buffer;

    expect(bridge.step()).toBe(0);

    expect(fake.memory.buffer).not.toBe(oldBuffer);
    expect(fake.memory.buffer.byteLength).toBe(
      INITIAL_MEMORY_BYTES + PAGE_BYTES,
    );
    expect(oldBuffer.byteLength).toBe(0);
    expect(oldFields.buffer.byteLength).toBe(0);
    expect(oldFields.length).toBe(0);

    const fields = bridge.getFieldsI32();
    expect(Object.is(fields, oldFields)).toBe(false);
    expect(fields.length).toBe(ARENA_SIZES.fieldsI32.elements);
    expect(fields.byteLength).toBe(ARENA_SIZES.fieldsI32.bytes);
    expect(fields.buffer).toBe(fake.memory.buffer);
    expect(fields[HEADER_SLOTS.TICK]).toBe(0x1234);

    const rgba = bridge.getRgbaBytes();
    expect(rgba.buffer).toBe(fake.memory.buffer);
    expect(rgba.length).toBe(ARENA_SIZES.rgba.bytes);

    fields[HEADER_SLOTS.CHECKSUM_LO] = 99;
    const raw = new DataView(fake.memory.buffer).getInt32(
      ptrs.fieldsI32 + HEADER_SLOTS.CHECKSUM_LO * 4,
      true,
    );
    expect(raw).toBe(99);
  });

  it("rebuilds views when alchemy_inspect grows memory mid-call", () => {
    const expectedSlots = [
      51, 2, 3, 4, 5, -6, -7, -8, 2950, 10, 11, 250, 4095, 2048, 0, 42,
    ];
    const { fake, bridge } = makeBridge({
      handlers: {
        alchemy_inspect: (args, h) => {
          const outPtr = Number(args[8]);
          h.grow(1);
          const out = new Int32Array(h.memory.buffer, outPtr, 16);
          out.set(expectedSlots);
          return 1;
        },
      },
    });
    const ptrs = arenaPtrs(fake);
    const oldBuffer = fake.memory.buffer;

    const reading = bridge.inspect(-5, 999);

    expect(fake.memory.buffer).not.toBe(oldBuffer);
    expect(fake.memory.buffer.byteLength).toBe(
      INITIAL_MEMORY_BYTES + PAGE_BYTES,
    );
    expect(oldBuffer.byteLength).toBe(0);
    expect(fake.calls.alchemy_inspect[0]).toEqual([
      ptrs.cellsU8,
      ARENA_SIZES.cellsU8.elements,
      ptrs.cellsI32,
      ARENA_SIZES.cellsI32.elements,
      ptrs.fieldsI32,
      ARENA_SIZES.fieldsI32.elements,
      0,
      319,
      ptrs.inspectOut,
      16,
    ]);
    expect(reading).toEqual({
      x: 0,
      y: 319,
      valid: true,
      mat: 51,
      variant: 2,
      life: 3,
      flags: 4,
      mass: 5,
      vx: -6,
      vy: -7,
      charge: -8,
      tempDk: 2950,
      enthalpy: 10,
      store: 11,
      pressure: 250,
      lightR: 4095,
      lightG: 2048,
      lightB: 0,
      o2: 42,
    });
  });

  it("ensureViews rebuilds after an external memory.grow so writes land in the new buffer", () => {
    const { fake, bridge } = makeBridge();
    const ptrs = arenaPtrs(fake);
    const oldRgba = bridge.getRgbaBytes();
    const oldBuffer = fake.memory.buffer;

    fake.grow(1);

    expect(fake.memory.buffer).not.toBe(oldBuffer);
    expect(oldBuffer.byteLength).toBe(0);
    expect(oldRgba.buffer.byteLength).toBe(0);

    bridge.ensureViews();
    const rgba = bridge.getRgbaBytes();
    expect(Object.is(rgba, oldRgba)).toBe(false);
    expect(rgba.buffer).toBe(fake.memory.buffer);
    expect(rgba.length).toBe(ARENA_SIZES.rgba.bytes);

    rgba[0] = 0xaa;
    rgba[1] = 0xbb;
    const raw = new Uint8Array(fake.memory.buffer, ptrs.rgba, 4);
    expect(Array.from(raw)).toEqual([0xaa, 0xbb, 0x00, 0x00]);
    raw[3] = 0xcc;
    expect(rgba[3]).toBe(0xcc);

    bridge.ensureViews();
    expect(bridge.getRgbaBytes()).toBe(rgba);
  });

  it("getRgbaBytes is a live zero-copy view shared with memory and u32 reads", () => {
    const { fake, bridge } = makeBridge();
    const ptrs = arenaPtrs(fake);
    const rgba = bridge.getRgbaBytes();

    expect(rgba.buffer).toBe(fake.memory.buffer);
    expect(rgba.byteOffset).toBe(ptrs.rgba);
    expect(rgba.byteLength).toBe(ARENA_SIZES.rgba.bytes);

    rgba[0] = 0x11;
    rgba[1] = 0x22;
    rgba[2] = 0x33;
    rgba[3] = 0x44;

    const u32 = new Uint32Array(fake.memory.buffer, ptrs.rgba, 163840);
    expect(u32[0]).toBe(0x44332211);
    const rawBytes = new Uint8Array(fake.memory.buffer, ptrs.rgba, 4);
    expect(Array.from(rawBytes)).toEqual([0x11, 0x22, 0x33, 0x44]);

    u32[1] = 0xa1b2c3d4;
    expect(Array.from(rgba.subarray(4, 8))).toEqual([0xd4, 0xc3, 0xb2, 0xa1]);

    rgba[rgba.length - 1] = 0x7f;
    expect(
      new DataView(fake.memory.buffer).getUint8(
        ptrs.rgba + ARENA_SIZES.rgba.bytes - 1,
      ),
    ).toBe(0x7f);
  });
});

describe("call marshalling and clamping", () => {
  it("init passes arena slices and coerces seed and presetId", () => {
    const { fake, bridge } = makeBridge({
      handlers: { alchemy_init: () => 42 },
    });
    const ptrs = arenaPtrs(fake);

    expect(bridge.init(0x12345678, 3)).toBe(42);
    expect(fake.calls.alchemy_init[0]).toEqual([
      ...sliceArgs(ptrs),
      BigInt(0x12345678),
      3,
    ]);

    const seedCases: Array<[number, bigint]> = [
      [-1, BigInt.asUintN(64, BigInt(-1))],
      [0x12345678, BigInt(0x12345678)],
      [Number.NaN, BigInt(0)],
      [2 ** 32 + 5, BigInt(4294967301)],
      [Number.POSITIVE_INFINITY, BigInt(0)],
      [Number.NEGATIVE_INFINITY, BigInt(0)],
      [7.9, BigInt(7)],
      [0, BigInt(0)],
    ];
    for (const [seed, expectedSeed] of seedCases) {
      bridge.init(seed, -1);
      const args = fake.calls.alchemy_init[fake.calls.alchemy_init.length - 1];
      expect(args).toHaveLength(10);
      expect(args[8]).toBe(expectedSeed);
      expect(args[9]).toBe(4294967295);
    }
  });

  it("init preserves distinct 53-bit numeric and full 64-bit bigint seeds", () => {
    const { fake, bridge } = makeBridge();
    const bigintSeed = BigInt("0x123456789abcdef0");

    bridge.init(1337, 0);
    bridge.init(4294968633, 0);
    bridge.init(bigintSeed, 0);
    bridge.init(BigInt(-1), 0);

    const seeds = fake.calls.alchemy_init.map((args) => args[8]);
    expect(seeds).toEqual([
      BigInt(1337),
      BigInt(4294968633),
      bigintSeed,
      BigInt.asUintN(64, BigInt(-1)),
    ]);
    expect(seeds[0]).not.toBe(seeds[1]);
    expect(seeds[0].toString()).toBe("1337");
    expect(seeds[1].toString()).toBe("4294968633");
    expect(seeds[2].toString(16)).toBe("123456789abcdef0");
    for (const seed of seeds) {
      expect(typeof seed).toBe("bigint");
    }
  });

  it("loadPreset preserves distinct 53-bit numeric and full 64-bit bigint seeds", () => {
    const { fake, bridge } = makeBridge({
      handlers: { alchemy_preset: () => 31 },
    });
    const bigintSeed = BigInt("0x123456789abcdef0");

    expect(bridge.loadPreset(0, 1337)).toBe(31);
    expect(bridge.loadPreset(0, 4294968633)).toBe(31);
    expect(bridge.loadPreset(1, bigintSeed)).toBe(31);
    expect(bridge.loadPreset(2, BigInt(-1))).toBe(31);
    expect(bridge.loadPreset(3, 2 ** 53 - 1)).toBe(31);

    const calls = fake.calls.alchemy_preset;
    expect(calls[0][8]).toBe(0);
    expect(calls[0][9]).toBe(BigInt(1337));
    expect(calls[1][8]).toBe(0);
    expect(calls[1][9]).toBe(BigInt(4294968633));
    expect(calls[0][9]).not.toBe(calls[1][9]);
    expect(calls[2][8]).toBe(1);
    expect(calls[2][9]).toBe(bigintSeed);
    expect(calls[3][8]).toBe(2);
    expect(calls[3][9]).toBe(BigInt.asUintN(64, BigInt(-1)));
    expect(calls[4][8]).toBe(3);
    expect(calls[4][9]).toBe(BigInt(2 ** 53 - 1));
  });

  it("step passes arena slices and returns the wasm result", () => {
    const { fake, bridge } = makeBridge({
      handlers: { alchemy_step: () => 17 },
    });
    const ptrs = arenaPtrs(fake);

    expect(bridge.step()).toBe(17);
    expect(fake.calls.alchemy_step[0]).toEqual(sliceArgs(ptrs));
    expect(fake.calls.alchemy_step[0]).toHaveLength(8);
  });

  it("render passes arena, rgba, lens and darkMode flag", () => {
    const { fake, bridge } = makeBridge({
      handlers: { alchemy_render: () => 23 },
    });
    const ptrs = arenaPtrs(fake);

    expect(bridge.render(5.9, true)).toBe(23);
    expect(fake.calls.alchemy_render[0]).toEqual([...renderArgs(ptrs), 5, 1]);
    expect(fake.calls.alchemy_render[0]).toHaveLength(12);

    bridge.render(-1, false);
    expect(fake.calls.alchemy_render[1].slice(10)).toEqual([4294967295, 0]);

    bridge.render(Number.NaN, 2);
    expect(fake.calls.alchemy_render[2].slice(10)).toEqual([0, 1]);

    bridge.render(3);
    expect(fake.calls.alchemy_render[3].slice(10)).toEqual([3, 0]);

    bridge.render(3, 0);
    expect(fake.calls.alchemy_render[4].slice(10)).toEqual([3, 0]);
  });

  it("loadPreset passes arena slices, presetId and seed", () => {
    const { fake, bridge } = makeBridge({
      handlers: { alchemy_preset: () => 31 },
    });
    const ptrs = arenaPtrs(fake);

    expect(bridge.loadPreset(-1, -1)).toBe(31);
    expect(fake.calls.alchemy_preset[0]).toEqual([
      ...sliceArgs(ptrs),
      4294967295,
      BigInt.asUintN(64, BigInt(-1)),
    ]);
    expect(fake.calls.alchemy_preset[0]).toHaveLength(10);

    bridge.loadPreset(0x12, 0xdeadbeef);
    expect(fake.calls.alchemy_preset[1]).toEqual([
      ...sliceArgs(ptrs),
      0x12,
      BigInt(0xdeadbeef),
    ]);
  });

  it("brush clamps coordinates and radius, truncates and coerces mat/mode", () => {
    const { fake, bridge } = makeBridge({
      handlers: { alchemy_brush: () => 5 },
    });
    const ptrs = arenaPtrs(fake);
    const base = coreArgs(ptrs);

    expect(bridge.brush(-5, 999, 600, -3, 9999, 121, 9)).toBe(5);
    const extreme = fake.calls.alchemy_brush[0];
    expect(extreme).toEqual([...base, 0, 319, 511, 0, 512, 121, 9]);
    expect(extreme).toHaveLength(13);

    bridge.brush(
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      Number.NaN,
      Number.NaN,
      Number.NaN,
      Number.NaN,
    );
    expect(fake.calls.alchemy_brush[1].slice(6)).toEqual([0, 0, 0, 0, 0, 0, 0]);

    bridge.brush(1.9, 2.9, 510.99, 318.5, 3.7, 2.9, 7.9);
    expect(fake.calls.alchemy_brush[2].slice(6)).toEqual([
      1, 2, 510, 318, 3, 2, 7,
    ]);

    bridge.brush(12, 34, 56, 78, 9, 5, 1);
    expect(fake.calls.alchemy_brush[3].slice(6)).toEqual([
      12, 34, 56, 78, 9, 5, 1,
    ]);

    bridge.brush(0, 0, 0, 0, 0, -1, -2);
    expect(fake.calls.alchemy_brush[4].slice(6)).toEqual([
      0, 0, 0, 0, 0, 4294967295, 4294967294,
    ]);
  });

  it("inspect clamps coordinates and decodes all 16 output slots", () => {
    const slots = [
      51, 2, 3, 4, 5, -6, -7, -8, 2950, 10, 11, 250, 4095, 2048, 0, 42,
    ];
    const { fake, bridge } = makeBridge({
      handlers: {
        alchemy_inspect: (args, h) => {
          const outPtr = Number(args[8]);
          const out = new Int32Array(h.memory.buffer, outPtr, 16);
          out.set(slots);
          return 1;
        },
      },
    });
    const ptrs = arenaPtrs(fake);

    const reading = bridge.inspect(-5, 999);
    expect(fake.calls.alchemy_inspect[0]).toEqual([
      ptrs.cellsU8,
      ARENA_SIZES.cellsU8.elements,
      ptrs.cellsI32,
      ARENA_SIZES.cellsI32.elements,
      ptrs.fieldsI32,
      ARENA_SIZES.fieldsI32.elements,
      0,
      319,
      ptrs.inspectOut,
      16,
    ]);
    expect(reading).toEqual({
      x: 0,
      y: 319,
      valid: true,
      mat: 51,
      variant: 2,
      life: 3,
      flags: 4,
      mass: 5,
      vx: -6,
      vy: -7,
      charge: -8,
      tempDk: 2950,
      enthalpy: 10,
      store: 11,
      pressure: 250,
      lightR: 4095,
      lightG: 2048,
      lightB: 0,
      o2: 42,
    });
  });

  it("inspect truncates coordinates and decodes fields even when status is invalid", () => {
    const slots = [9, 8, 7, 6, 5, -4, -3, -2, 2800, 1, 2, 3, 4, 5, 6, 7];
    const { fake, bridge } = makeBridge({
      handlers: {
        alchemy_inspect: (args, h) => {
          const outPtr = Number(args[8]);
          new Int32Array(h.memory.buffer, outPtr, 16).set(slots);
          return 0;
        },
      },
    });

    const reading = bridge.inspect(1.9, 2.2);
    const args = fake.calls.alchemy_inspect[0];
    expect(args[6]).toBe(1);
    expect(args[7]).toBe(2);
    expect(reading.valid).toBe(false);
    expect(reading).toEqual({
      x: 1,
      y: 2,
      valid: false,
      mat: 9,
      variant: 8,
      life: 7,
      flags: 6,
      mass: 5,
      vx: -4,
      vy: -3,
      charge: -2,
      tempDk: 2800,
      enthalpy: 1,
      store: 2,
      pressure: 3,
      lightR: 4,
      lightG: 5,
      lightB: 6,
      o2: 7,
    });
  });

  it("inspect treats any nonzero status as valid and zero as invalid", () => {
    for (const status of [1, 7, -1]) {
      const { bridge } = makeBridge({
        handlers: { alchemy_inspect: () => status },
      });
      expect(bridge.inspect(10, 20).valid, `status ${status}`).toBe(true);
    }
    const { bridge } = makeBridge({
      handlers: { alchemy_inspect: () => 0 },
    });
    expect(bridge.inspect(10, 20).valid).toBe(false);
  });

  it("inspect defaults to a zeroed valid reading when the buffer is untouched", () => {
    const { bridge } = makeBridge();

    const reading = bridge.inspect(10, 20);
    expect(reading).toEqual({
      x: 10,
      y: 20,
      valid: true,
      mat: 0,
      variant: 0,
      life: 0,
      flags: 0,
      mass: 0,
      vx: 0,
      vy: 0,
      charge: 0,
      tempDk: 0,
      enthalpy: 0,
      store: 0,
      pressure: 0,
      lightR: 0,
      lightG: 0,
      lightB: 0,
      o2: 0,
    });
  });

  it("checksum passes arena slices and splits bigint/number results into u64 words", () => {
    const { fake, bridge } = makeBridge({
      handlers: {
        alchemy_checksum: () => BigInt("0x0123456789abcdef"),
      },
    });
    const ptrs = arenaPtrs(fake);

    expect(bridge.checksum()).toEqual({
      lo: 0x89abcdef,
      hi: 0x01234567,
    });
    expect(fake.calls.alchemy_checksum[0]).toEqual(coreArgs(ptrs));
    expect(fake.calls.alchemy_checksum[0]).toHaveLength(6);
    expect(bridge.checksumHex()).toBe("0123456789abcdef");

    const negative = makeBridge({
      handlers: { alchemy_checksum: () => -1 },
    });
    expect(negative.bridge.checksum()).toEqual({
      lo: 0xffffffff,
      hi: 0xffffffff,
    });
    expect(negative.bridge.checksumHex()).toBe("ffffffffffffffff");

    const wrapped = makeBridge({
      handlers: {
        alchemy_checksum: () => BigInt(2) ** BigInt(64) + BigInt(5),
      },
    });
    expect(wrapped.bridge.checksum()).toEqual({ lo: 5, hi: 0 });
    expect(wrapped.bridge.checksumHex()).toBe("0000000000000005");

    const numeric = makeBridge({
      handlers: { alchemy_checksum: () => 0x12345678 },
    });
    expect(numeric.bridge.checksum()).toEqual({
      lo: 0x12345678,
      hi: 0,
    });
    expect(numeric.bridge.checksumHex()).toBe("0000000012345678");
  });
});

describe("setters and header", () => {
  it("setAmbientTemp clamps to [50, 80000] and truncates", () => {
    const { bridge } = makeBridge();
    const fields = bridge.getFieldsI32();
    const cases: Array<[number, number]> = [
      [10, 50],
      [99999, 80000],
      [2950.9, 2950],
      [Number.NaN, 50],
      [Number.POSITIVE_INFINITY, 50],
      [Number.NEGATIVE_INFINITY, 50],
      [50, 50],
      [80000.9, 80000],
    ];
    for (const [input, expected] of cases) {
      bridge.setAmbientTemp(input);
      expect(fields[HEADER_SLOTS.AMBIENT_TEMP]).toBe(expected);
      expect(bridge.getFieldsI32()[HEADER_SLOTS.AMBIENT_TEMP]).toBe(expected);
    }
  });

  it("setSunIntensity clamps to [0, 100] and truncates", () => {
    const { bridge } = makeBridge();
    const fields = bridge.getFieldsI32();
    const cases: Array<[number, number]> = [
      [-5, 0],
      [150, 100],
      [42.9, 42],
      [Number.NaN, 0],
      [Number.POSITIVE_INFINITY, 0],
      [0, 0],
      [100, 100],
      [100.9, 100],
    ];
    for (const [input, expected] of cases) {
      bridge.setSunIntensity(input);
      expect(fields[HEADER_SLOTS.SUN_INTENSITY]).toBe(expected);
      expect(bridge.getFieldsI32()[HEADER_SLOTS.SUN_INTENSITY]).toBe(expected);
    }
  });

  it("setGravity writes verbatim i32 truncation", () => {
    const { bridge } = makeBridge();
    const fields = bridge.getFieldsI32();
    const cases: Array<[number, number]> = [
      [-250, -250],
      [3.9, 3],
      [-3.9, -3],
      [2 ** 32, 0],
      [Number.NaN, 0],
      [Number.POSITIVE_INFINITY, 0],
      [2147483648, -2147483648],
      [123456, 123456],
    ];
    for (const [input, expected] of cases) {
      bridge.setGravity(input);
      expect(fields[HEADER_SLOTS.GRAVITY_Y]).toBe(expected);
      expect(bridge.getFieldsI32()[HEADER_SLOTS.GRAVITY_Y]).toBe(expected);
    }
  });

  it("getTelemetry reads every header slot and formats the checksum", () => {
    const { bridge } = makeBridge({}, 1000);
    const fields = bridge.getFieldsI32();
    fields[HEADER_SLOTS.TICK] = 12345;
    fields[HEADER_SLOTS.ACTIVE_CHUNKS] = 7;
    fields[HEADER_SLOTS.ACTIVE_CELLS] = 890;
    fields[HEADER_SLOTS.AMBIENT_TEMP] = 2950;
    fields[HEADER_SLOTS.GRAVITY_Y] = -100;
    fields[HEADER_SLOTS.SUN_INTENSITY] = 45;
    for (let i = 0; i < 10; i += 1) {
      fields[HEADER_SLOTS.SND_SAND + i] = i + 1;
    }
    fields[HEADER_SLOTS.CHECKSUM_LO] = 0x89abcdef;
    fields[HEADER_SLOTS.CHECKSUM_HI] = 0x01234567;
    fields[HEADER_SLOTS.PRESET_ID] = 3;
    fields[HEADER_SLOTS.REACTIONS_TICK] = 11;
    fields[HEADER_SLOTS.RAYS_TRACED] = 12;
    fields[HEADER_SLOTS.ARCS_FIRED] = 13;
    fields[HEADER_SLOTS.STEP_US] = 14;
    fields[HEADER_SLOTS.VERSION] = 31;

    const telemetry = bridge.getTelemetry();
    expect(telemetry.tick).toBe(12345);
    expect(telemetry.activeChunks).toBe(7);
    expect(telemetry.activeCells).toBe(890);
    expect(telemetry.ambientTempDk).toBe(2950);
    expect(telemetry.gravityY).toBe(-100);
    expect(telemetry.sunIntensity).toBe(45);
    expect(telemetry.audioChannels).toBeInstanceOf(Int32Array);
    expect(telemetry.audioChannels).toHaveLength(10);
    expect(Array.from(telemetry.audioChannels)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10,
    ]);
    expect(telemetry.checksumLo).toBe(0x89abcdef);
    expect(telemetry.checksumHi).toBe(0x01234567);
    expect(telemetry.checksumHex).toBe("0123456789abcdef");
    expect(telemetry.presetId).toBe(3);
    expect(telemetry.reactionsTick).toBe(11);
    expect(telemetry.raysTraced).toBe(12);
    expect(telemetry.arcsFired).toBe(13);
    expect(telemetry.stepUs).toBe(14);
    expect(telemetry.version).toBe(31);
    expect(telemetry.wasmByteLength).toBe(1000);
    expect(telemetry.wasmGzipEstimate).toBe(242);
    expect(telemetry.wasmBrotliEstimate).toBe(177);
    expect(telemetry.wasmTransferBytes).toBe(0);
  });

  it("getTelemetry formats negative checksum words as unsigned hex", () => {
    const { bridge } = makeBridge();
    const fields = bridge.getFieldsI32();
    fields[HEADER_SLOTS.CHECKSUM_LO] = -1;
    fields[HEADER_SLOTS.CHECKSUM_HI] = -1;

    const telemetry = bridge.getTelemetry();
    expect(telemetry.checksumLo).toBe(0xffffffff);
    expect(telemetry.checksumHi).toBe(0xffffffff);
    expect(telemetry.checksumHex).toBe("ffffffffffffffff");
  });

  it("clearVessel zeroes buffers and counters while preserving configuration", () => {
    const { fake, bridge } = makeBridge();
    const ptrs = arenaPtrs(fake);
    const buffer = fake.memory.buffer;

    const cellsU8 = new Uint8Array(
      buffer,
      ptrs.cellsU8,
      ARENA_SIZES.cellsU8.elements,
    );
    cellsU8.fill(0xab);
    const cellsI32 = new Int32Array(
      buffer,
      ptrs.cellsI32,
      ARENA_SIZES.cellsI32.elements,
    );
    cellsI32.fill(12345);
    const scratchI32 = new Int32Array(
      buffer,
      ptrs.scratchI32,
      ARENA_SIZES.scratchI32.elements,
    );
    scratchI32.fill(-99);
    const rgbaBytes = new Uint8Array(buffer, ptrs.rgba, ARENA_SIZES.rgba.bytes);
    rgbaBytes.fill(0x55);
    const inspectOut = new Int32Array(
      buffer,
      ptrs.inspectOut,
      ARENA_SIZES.inspectOut.elements,
    );
    inspectOut.fill(7);

    const fields = bridge.getFieldsI32();
    fields[HEADER_SLOTS.TICK] = 456;
    fields[HEADER_SLOTS.SEED_LO] = 101;
    fields[HEADER_SLOTS.SEED_HI] = 102;
    fields[HEADER_SLOTS.RNG_LO] = 103;
    fields[HEADER_SLOTS.RNG_HI] = 104;
    fields[HEADER_SLOTS.ACTIVE_CHUNKS] = 12;
    fields[HEADER_SLOTS.ACTIVE_CELLS] = 345;
    fields[HEADER_SLOTS.AMBIENT_TEMP] = 3000;
    fields[HEADER_SLOTS.GRAVITY_Y] = 77;
    fields[HEADER_SLOTS.SUN_INTENSITY] = 33;
    for (let i = 0; i < 10; i += 1) {
      fields[HEADER_SLOTS.SND_SAND + i] = i + 1;
    }
    fields[HEADER_SLOTS.TOTAL_MASS_LO] = 5;
    fields[HEADER_SLOTS.TOTAL_MASS_HI] = 6;
    fields[HEADER_SLOTS.TOTAL_ENERGY_LO] = 7;
    fields[HEADER_SLOTS.TOTAL_ENERGY_HI] = 8;
    fields[HEADER_SLOTS.CHECKSUM_LO] = 0x89abcdef;
    fields[HEADER_SLOTS.CHECKSUM_HI] = 0x01234567;
    fields[HEADER_SLOTS.PRESET_ID] = 5;
    fields[HEADER_SLOTS.REACTIONS_TICK] = 9;
    fields[HEADER_SLOTS.RAYS_TRACED] = 10;
    fields[HEADER_SLOTS.ARCS_FIRED] = 11;
    fields[HEADER_SLOTS.STEP_US] = 12;
    fields[HEADER_SLOTS.VERSION] = 31;

    bridge.clearVessel();

    const rgbaAfter = bridge.getRgbaBytes();
    expect(rgbaAfter.buffer).toBe(fake.memory.buffer);
    expect(rgbaAfter.every((value) => value === 0)).toBe(true);
    expect(cellsU8[0]).toBe(0);
    expect(cellsU8[Math.floor(cellsU8.length / 2)]).toBe(0);
    expect(cellsU8[cellsU8.length - 1]).toBe(0);
    expect(cellsU8.every((value) => value === 0)).toBe(true);
    expect(cellsI32[0]).toBe(0);
    expect(cellsI32[cellsI32.length - 1]).toBe(0);
    expect(cellsI32.every((value) => value === 0)).toBe(true);
    expect(scratchI32[0]).toBe(0);
    expect(scratchI32[scratchI32.length - 1]).toBe(0);
    expect(scratchI32.every((value) => value === 0)).toBe(true);
    expect(rgbaBytes[0]).toBe(0);
    expect(rgbaBytes[rgbaBytes.length - 1]).toBe(0);
    expect(rgbaBytes.every((value) => value === 0)).toBe(true);
    expect(inspectOut[0]).toBe(0);
    expect(inspectOut[15]).toBe(0);
    expect(inspectOut.every((value) => value === 0)).toBe(true);

    const fieldsAfter = bridge.getFieldsI32();
    expect(fieldsAfter[HEADER_SLOTS.TICK]).toBe(0);
    expect(fieldsAfter[HEADER_SLOTS.ACTIVE_CHUNKS]).toBe(0);
    expect(fieldsAfter[HEADER_SLOTS.ACTIVE_CELLS]).toBe(0);
    for (let i = 0; i < 10; i += 1) {
      expect(fieldsAfter[HEADER_SLOTS.SND_SAND + i]).toBe(0);
    }
    expect(fieldsAfter[HEADER_SLOTS.TOTAL_MASS_LO]).toBe(0);
    expect(fieldsAfter[HEADER_SLOTS.TOTAL_MASS_HI]).toBe(0);
    expect(fieldsAfter[HEADER_SLOTS.TOTAL_ENERGY_LO]).toBe(0);
    expect(fieldsAfter[HEADER_SLOTS.TOTAL_ENERGY_HI]).toBe(0);
    expect(fieldsAfter[HEADER_SLOTS.CHECKSUM_LO]).toBe(0);
    expect(fieldsAfter[HEADER_SLOTS.CHECKSUM_HI]).toBe(0);
    expect(fieldsAfter[HEADER_SLOTS.REACTIONS_TICK]).toBe(0);
    expect(fieldsAfter[HEADER_SLOTS.RAYS_TRACED]).toBe(0);
    expect(fieldsAfter[HEADER_SLOTS.ARCS_FIRED]).toBe(0);
    expect(fieldsAfter[HEADER_SLOTS.STEP_US]).toBe(0);

    expect(fieldsAfter[HEADER_SLOTS.SEED_LO]).toBe(101);
    expect(fieldsAfter[HEADER_SLOTS.SEED_HI]).toBe(102);
    expect(fieldsAfter[HEADER_SLOTS.RNG_LO]).toBe(103);
    expect(fieldsAfter[HEADER_SLOTS.RNG_HI]).toBe(104);
    expect(fieldsAfter[HEADER_SLOTS.AMBIENT_TEMP]).toBe(3000);
    expect(fieldsAfter[HEADER_SLOTS.GRAVITY_Y]).toBe(77);
    expect(fieldsAfter[HEADER_SLOTS.SUN_INTENSITY]).toBe(33);
    expect(fieldsAfter[HEADER_SLOTS.PRESET_ID]).toBe(5);
    expect(fieldsAfter[HEADER_SLOTS.VERSION]).toBe(31);

    const telemetry = bridge.getTelemetry();
    expect(telemetry.tick).toBe(0);
    expect(telemetry.activeChunks).toBe(0);
    expect(telemetry.activeCells).toBe(0);
    expect(telemetry.checksumLo).toBe(0);
    expect(telemetry.checksumHi).toBe(0);
    expect(telemetry.checksumHex).toBe("0000000000000000");
    expect(Array.from(telemetry.audioChannels)).toEqual([
      0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    ]);
    expect(telemetry.presetId).toBe(5);
    expect(telemetry.ambientTempDk).toBe(3000);
    expect(telemetry.gravityY).toBe(77);
    expect(telemetry.sunIntensity).toBe(33);
    expect(telemetry.version).toBe(31);
  });
});

describe("dispose", () => {
  it("frees all six allocations exactly once in reverse order with exact pointers", () => {
    const { fake, bridge } = makeBridge();
    const ptrs = arenaPtrs(fake);

    bridge.dispose();

    const expected = [
      { ptr: ptrs.inspectOut, bytes: 64 },
      { ptr: ptrs.rgba, bytes: 655360 },
      { ptr: ptrs.scratchI32, bytes: 1310720 },
      { ptr: ptrs.fieldsI32, bytes: 292864 },
      { ptr: ptrs.cellsI32, bytes: 1966080 },
      { ptr: ptrs.cellsU8, bytes: 1310720 },
    ];
    expect(fake.freeAttempts).toEqual(expected);
    expect(fake.frees).toEqual(expected);

    bridge.dispose();
    bridge.dispose();
    expect(fake.freeAttempts).toEqual(expected);
    expect(fake.frees).toEqual(expected);
  });

  it("does not throw and attempts all six frees when blood_free throws", () => {
    const { fake, bridge } = makeBridge({ freeThrows: true });
    const ptrs = arenaPtrs(fake);

    expect(() => bridge.dispose()).not.toThrow();

    expect(fake.freeAttempts).toEqual([
      { ptr: ptrs.inspectOut, bytes: 64 },
      { ptr: ptrs.rgba, bytes: 655360 },
      { ptr: ptrs.scratchI32, bytes: 1310720 },
      { ptr: ptrs.fieldsI32, bytes: 292864 },
      { ptr: ptrs.cellsI32, bytes: 1966080 },
      { ptr: ptrs.cellsU8, bytes: 1310720 },
    ]);
    expect(fake.frees).toHaveLength(0);
  });

  it("guards every public method after dispose", () => {
    const { fake, bridge } = makeBridge();
    bridge.dispose();

    const guarded: Array<[string, () => unknown]> = [
      ["init", () => bridge.init(1, 2)],
      ["step", () => bridge.step()],
      ["render", () => bridge.render(0, false)],
      ["brush", () => bridge.brush(0, 0, 1, 1, 1, 1, 1)],
      ["inspect", () => bridge.inspect(0, 0)],
      ["checksum", () => bridge.checksum()],
      ["checksumHex", () => bridge.checksumHex()],
      ["loadPreset", () => bridge.loadPreset(0, 0)],
      ["getTelemetry", () => bridge.getTelemetry()],
      ["getRgbaBytes", () => bridge.getRgbaBytes()],
      ["getFieldsI32", () => bridge.getFieldsI32()],
      ["ensureViews", () => bridge.ensureViews()],
      ["setAmbientTemp", () => bridge.setAmbientTemp(2950)],
      ["setSunIntensity", () => bridge.setSunIntensity(50)],
      ["setGravity", () => bridge.setGravity(10)],
      ["clearVessel", () => bridge.clearVessel()],
    ];
    for (const [name, fn] of guarded) {
      expect(() => fn(), name).toThrow("AlchemyWasmBridge has been disposed");
    }

    expect(fake.calls.alchemy_init).toHaveLength(0);
    expect(fake.calls.alchemy_step).toHaveLength(0);
    expect(fake.calls.alchemy_render).toHaveLength(0);
    expect(fake.calls.alchemy_brush).toHaveLength(0);
    expect(fake.calls.alchemy_inspect).toHaveLength(0);
    expect(fake.calls.alchemy_checksum).toHaveLength(0);
    expect(fake.calls.alchemy_preset).toHaveLength(0);
    expect(fake.freeAttempts).toHaveLength(6);
  });

  it("cleans up exactly once when construction fails on the second allocation", () => {
    const fake = createFakeWasm({
      allocOverride: (index, candidate) => (index === 1 ? 0 : candidate),
    });

    expect(() => new AlchemyWasmBridge(fake.instance)).toThrow(
      "alchemy wasm allocation failed for cellsI32",
    );

    // The constructor's cleanup disposes the partially built bridge; no pointer
    // was stored yet, so only the explicit frees from the allocator catch run,
    // exactly once for the first allocation.
    expect(fake.freeAttempts).toEqual([{ ptr: 16, bytes: 1310720 }]);
    expect(fake.frees).toEqual([{ ptr: 16, bytes: 1310720 }]);
    expect(fake.freeAttempts).toHaveLength(1);
  });
});

describe("module loading", () => {
  it("instantiateAlchemyWasm rejects empty Uint8Array and ArrayBuffer inputs", async () => {
    await expect(
      instantiateAlchemyWasm(new Uint8Array(0)),
    ).rejects.toThrowError("alchemy wasm bytes are empty");
    await expect(
      instantiateAlchemyWasm(new ArrayBuffer(0)),
    ).rejects.toThrowError("alchemy wasm bytes are empty");
  });

  it("loadAlchemyWasm rejects with the HTTP status when fetch fails", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response("nope", {
          status: 404,
          statusText: "Not Found",
        }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(loadAlchemyWasm()).rejects.toThrowError(
      "failed to fetch alchemy wasm: 404 Not Found",
    );
    expect(fetchMock).toHaveBeenCalledWith("/alchemy/alchemy.wasm");
  });

  it("loadAlchemyWasm requests the supplied URL", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response("nope", {
          status: 500,
          statusText: "Server Error",
        }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(loadAlchemyWasm("/custom/alchemy.wasm")).rejects.toThrowError(
      "failed to fetch alchemy wasm: 500 Server Error",
    );
    expect(fetchMock).toHaveBeenCalledWith("/custom/alchemy.wasm");
  });

  describe("measured WASM transfer telemetry", () => {
    interface ResourceEntry {
      name: string;
      encodedBodySize?: number;
    }

    interface StubFetchOptions {
      entries?: ResourceEntry[];
      headers?: Record<string, string>;
      responseUrl?: string;
      withPerformance?: boolean;
      withEntriesApi?: boolean;
      arrayBufferFails?: boolean;
    }

    function stubWasmFetch(
      wasmByteLength: number,
      options: StubFetchOptions = {},
    ): FakeWasm {
      const fake = createFakeWasm();
      const headers = options.headers ?? {};
      const body = new ArrayBuffer(wasmByteLength);
      const response = {
        ok: true,
        status: 200,
        statusText: "OK",
        url: options.responseUrl ?? "",
        headers: {
          get: (name: string) => {
            const value = headers[name.toLowerCase()];
            return value === undefined ? null : value;
          },
        },
        clone: () => response,
        arrayBuffer: async () => {
          if (options.arrayBufferFails) {
            throw new Error("body unavailable");
          }
          return body.slice(0);
        },
      };
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => response as unknown as Response),
      );
      vi.spyOn(WebAssembly, "instantiateStreaming").mockResolvedValue({
        instance: fake.instance,
        module: {} as WebAssembly.Module,
      });
      if (options.withPerformance === false) {
        vi.stubGlobal("performance", undefined);
      } else if (options.withEntriesApi === false) {
        vi.stubGlobal("performance", {});
      } else {
        const entries = options.entries ?? [];
        vi.stubGlobal("performance", {
          getEntriesByType: vi.fn((type: string) =>
            type === "resource" ? entries : [],
          ),
        });
      }
      return fake;
    }

    it("uses PerformanceResourceTiming encodedBodySize when a relative URL matches by suffix", async () => {
      stubWasmFetch(424658, {
        entries: [
          {
            name: "http://localhost:3000/alchemy/alchemy.wasm",
            encodedBodySize: 75082,
          },
        ],
      });

      const bridge = await loadAlchemyWasm();
      try {
        expect(bridge.wasmByteLength).toBe(424658);
        expect(bridge.wasmGzipEstimate).toBe(102826);
        expect(bridge.wasmBrotliEstimate).toBe(75082);
        expect(bridge.wasmTransferBytes).toBe(75082);
        const telemetry = bridge.getTelemetry();
        expect(telemetry.wasmBrotliEstimate).toBe(75082);
        expect(telemetry.wasmTransferBytes).toBe(75082);
      } finally {
        bridge.dispose();
      }
    });

    it("matches by response.url, by exact requested URL, and prefers the newest entry", async () => {
      const fromResponseUrl = "https://cdn.example/alchemy/alchemy.wasm";
      stubWasmFetch(424658, {
        responseUrl: fromResponseUrl,
        entries: [
          {
            name: "http://localhost:3000/alchemy/alchemy.wasm",
            encodedBodySize: 102826,
          },
          { name: fromResponseUrl, encodedBodySize: 75082 },
        ],
      });
      const first = await loadAlchemyWasm();
      try {
        expect(first.wasmTransferBytes).toBe(75082);
      } finally {
        first.dispose();
      }

      const absoluteUrl = "https://static.example/alchemy.wasm";
      stubWasmFetch(424658, {
        entries: [
          { name: absoluteUrl, encodedBodySize: 70000 },
          { name: absoluteUrl, encodedBodySize: 65000.9 },
        ],
      });
      const second = await loadAlchemyWasm(absoluteUrl);
      try {
        expect(second.wasmTransferBytes).toBe(65000);
      } finally {
        second.dispose();
      }
    });

    it("rejects zero or non-compressed encodedBodySize and falls back to content-encoding headers", async () => {
      stubWasmFetch(424658, {
        entries: [
          {
            name: "http://localhost:3000/alchemy/alchemy.wasm",
            encodedBodySize: 0,
          },
        ],
      });
      const zero = await loadAlchemyWasm();
      try {
        expect(zero.wasmTransferBytes).toBe(0);
        expect(zero.wasmGzipEstimate).toBe(102826);
      } finally {
        zero.dispose();
      }

      stubWasmFetch(424658, {
        entries: [
          {
            name: "http://localhost:3000/alchemy/alchemy.wasm",
            encodedBodySize: 0,
          },
        ],
        headers: { "content-encoding": "br", "content-length": "75082" },
      });
      const headerFallback = await loadAlchemyWasm();
      try {
        expect(headerFallback.wasmTransferBytes).toBe(75082);
      } finally {
        headerFallback.dispose();
      }

      // Uncompressed transfer: encodedBodySize equals raw length, so it must
      // not masquerade as a compressed transfer.
      stubWasmFetch(424658, {
        entries: [
          {
            name: "http://localhost:3000/alchemy/alchemy.wasm",
            encodedBodySize: 424658,
          },
        ],
      });
      const uncompressed = await loadAlchemyWasm();
      try {
        expect(uncompressed.wasmTransferBytes).toBe(0);
      } finally {
        uncompressed.dispose();
      }

      // Larger than raw is likewise rejected, but a truthful content-length
      // header still supplies the compressed transfer size.
      stubWasmFetch(424658, {
        entries: [
          {
            name: "http://localhost:3000/alchemy/alchemy.wasm",
            encodedBodySize: 500000,
          },
        ],
        headers: { "content-encoding": "gzip", "content-length": "102826" },
      });
      const overstated = await loadAlchemyWasm();
      try {
        expect(overstated.wasmTransferBytes).toBe(102826);
      } finally {
        overstated.dispose();
      }
    });

    it("returns zero transfer bytes when Resource Timing is missing or unavailable", async () => {
      stubWasmFetch(424658, { withPerformance: false });
      const noPerformance = await loadAlchemyWasm();
      try {
        expect(noPerformance.wasmTransferBytes).toBe(0);
        expect(noPerformance.wasmGzipEstimate).toBe(102826);
        expect(noPerformance.wasmBrotliEstimate).toBe(75082);
      } finally {
        noPerformance.dispose();
      }

      stubWasmFetch(424658, {
        withEntriesApi: false,
        entries: [
          {
            name: "http://localhost:3000/alchemy/alchemy.wasm",
            encodedBodySize: 75082,
          },
        ],
      });
      const noEntriesApi = await loadAlchemyWasm();
      try {
        expect(noEntriesApi.wasmTransferBytes).toBe(0);
      } finally {
        noEntriesApi.dispose();
      }

      stubWasmFetch(424658, {
        entries: [
          { name: "http://localhost:3000/other.wasm", encodedBodySize: 1 },
        ],
      });
      const unrelated = await loadAlchemyWasm();
      try {
        expect(unrelated.wasmTransferBytes).toBe(0);
      } finally {
        unrelated.dispose();
      }
    });

    it("accepts any positive encodedBodySize when the decoded byte length is unknown", async () => {
      stubWasmFetch(424658, {
        arrayBufferFails: true,
        entries: [
          {
            name: "http://localhost:3000/alchemy/alchemy.wasm",
            encodedBodySize: 75082,
          },
        ],
      });
      const bridge = await loadAlchemyWasm();
      try {
        expect(bridge.wasmByteLength).toBe(0);
        expect(bridge.wasmTransferBytes).toBe(75082);
        expect(bridge.wasmGzipEstimate).toBe(0);
        expect(bridge.wasmBrotliEstimate).toBe(0);
      } finally {
        bridge.dispose();
      }
    });
  });
});

const REAL_WASM_CANDIDATES = [
  // Built artifact served at /alchemy/alchemy.wasm.
  fileURLToPath(new URL("../public/alchemy/alchemy.wasm", import.meta.url)),
  // Alternate location named in the task brief.
  fileURLToPath(new URL("../public/wasm/alchemy.wasm", import.meta.url)),
] as const;

const ENGINE_MIN_TEMP_DK = 50;
const ENGINE_MAX_TEMP_DK = 80000;

async function loadRealWasmBytes(): Promise<Uint8Array | null> {
  for (const candidate of REAL_WASM_CANDIDATES) {
    try {
      const bytes = await readFile(candidate);
      if (bytes.byteLength > 0) {
        return new Uint8Array(bytes);
      }
    } catch {
      // Try the next candidate; the test skips when none is present.
    }
  }
  return null;
}

describe("real wasm contract", () => {
  it("loads the Blood alchemy.wasm artifact and honours the inspect/checksum ABI", async (ctx) => {
    const bytes = await loadRealWasmBytes();
    if (bytes === null) {
      ctx.skip();
      return;
    }

    const bridges: AlchemyWasmBridge[] = [];
    try {
      const first = await instantiateAlchemyWasm(bytes);
      bridges.push(first);
      const second = await instantiateAlchemyWasm(bytes);
      bridges.push(second);
      expect(first.loadPreset(0, 1337)).toBe(1);
      expect(first.step()).toBeGreaterThan(0);
      expect(second.loadPreset(0, 1337)).toBe(1);
      expect(second.step()).toBeGreaterThan(0);

      const reading = first.inspect(256, 160);
      expect(reading.x).toBe(256);
      expect(reading.y).toBe(160);
      expect(reading.valid).toBe(true);
      expect(Number.isInteger(reading.mat)).toBe(true);
      expect(reading.mat).toBeGreaterThanOrEqual(0);
      expect(reading.mat).toBeLessThanOrEqual(255);
      expect(Number.isInteger(reading.tempDk)).toBe(true);
      expect(reading.tempDk).toBeGreaterThanOrEqual(ENGINE_MIN_TEMP_DK);
      expect(reading.tempDk).toBeLessThanOrEqual(ENGINE_MAX_TEMP_DK);
      expect(reading.o2).toBeGreaterThanOrEqual(0);
      expect(reading.o2).toBeLessThanOrEqual(255);

      // Out-of-bounds coordinates are clamped in-bounds before the call, so
      // the real ABI sees valid coords and reports success.
      const clamped = first.inspect(-10, 999);
      expect(clamped.x).toBe(0);
      expect(clamped.y).toBe(319);
      expect(clamped.valid).toBe(true);

      const checksumA = first.checksum();
      const checksumB = second.checksum();
      expect(checksumA).toEqual(checksumB);
      expect(checksumA.lo !== 0 || checksumA.hi !== 0).toBe(true);

      const hexA = first.checksumHex();
      const hexB = second.checksumHex();
      expect(hexA).toMatch(/^[0-9a-f]{16}$/);
      expect(hexA).not.toBe("0000000000000000");
      expect(hexA).toBe(hexB);
      const expectedHex = `${checksumA.hi.toString(16).padStart(8, "0")}${checksumA.lo
        .toString(16)
        .padStart(8, "0")}`;
      expect(hexA).toBe(expectedHex);
    } finally {
      for (const bridge of bridges) {
        bridge.dispose();
      }
    }
  });

  it("keeps 64-bit seeds distinct through alchemy_preset and alchemy_init", async (ctx) => {
    const bytes = await loadRealWasmBytes();
    if (bytes === null) {
      ctx.skip();
      return;
    }

    const bridges: AlchemyWasmBridge[] = [];
    try {
      const low = await instantiateAlchemyWasm(bytes);
      bridges.push(low);
      const high = await instantiateAlchemyWasm(bytes);
      bridges.push(high);

      expect(low.loadPreset(0, 1337)).toBe(1);
      expect(high.loadPreset(0, 4294968633)).toBe(1);

      const lowFields = low.getFieldsI32();
      const highFields = high.getFieldsI32();
      expect(lowFields[HEADER_SLOTS.SEED_LO] >>> 0).toBe(1337);
      expect(lowFields[HEADER_SLOTS.SEED_HI] >>> 0).toBe(0);
      expect(highFields[HEADER_SLOTS.SEED_LO] >>> 0).toBe(1337);
      expect(highFields[HEADER_SLOTS.SEED_HI] >>> 0).toBe(1);

      expect(low.step()).toBeGreaterThan(0);
      expect(high.step()).toBeGreaterThan(0);
      expect(low.getFieldsI32()[HEADER_SLOTS.SEED_HI] >>> 0).toBe(0);
      expect(high.getFieldsI32()[HEADER_SLOTS.SEED_HI] >>> 0).toBe(1);
      expect(low.checksum()).not.toEqual(high.checksum());

      // The init path routes through the same u64 seed handling.
      expect(low.init(1337, 0)).toBe(1);
      expect(high.init(4294968633, 0)).toBe(1);
      expect(low.getFieldsI32()[HEADER_SLOTS.SEED_HI] >>> 0).toBe(0);
      expect(high.getFieldsI32()[HEADER_SLOTS.SEED_HI] >>> 0).toBe(1);
      expect(low.step()).toBeGreaterThan(0);
      expect(high.step()).toBeGreaterThan(0);
      expect(low.checksum()).not.toEqual(high.checksum());

      // A full 64-bit bigint seed lands verbatim in the header slots.
      expect(low.loadPreset(0, BigInt("0x123456789abcdef0"))).toBe(1);
      const fullFields = low.getFieldsI32();
      expect(fullFields[HEADER_SLOTS.SEED_LO] >>> 0).toBe(0x9abcdef0);
      expect(fullFields[HEADER_SLOTS.SEED_HI] >>> 0).toBe(0x12345678);
    } finally {
      for (const bridge of bridges) {
        bridge.dispose();
      }
    }
  });
});
