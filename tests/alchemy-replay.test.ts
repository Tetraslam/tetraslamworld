import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import {
  BLANK_VESSEL_PRESET_ID,
  ByteWriter,
  decodeBase64Url,
  decodeReplayBinary,
  decodeReplayHash,
  encodeBase64Url,
  encodeReplayBinary,
  encodeReplayHash,
  exportReplayJson,
  importReplayJson,
  REPLAY_LIMITS,
  type ReplayEvent,
  ReplayRecorder,
  type ReplayRecording,
  ReplayRunner,
  type ReplayTarget,
  replayRecordingAtTick,
  validateReplayRecording,
} from "../src/lib/alchemy/replay";
import {
  type AlchemyWasmBridge,
  instantiateAlchemyWasm,
} from "../src/lib/alchemy/wasm-bridge";

const OP_BRUSH = 0x01;
const OP_PARAM = 0x02;
const OP_PRESET = 0x03;
const OP_CLEAR = 0x04;

const I32_MIN = -2147483648;
const I32_MAX = 2147483647;

function makeRecording(
  overrides: Record<string, unknown> = {},
): ReplayRecording {
  return {
    version: 1,
    presetId: 3,
    seed: 12345,
    endTick: 100,
    ambientDk: 2950,
    sun: 50,
    gravityY: 0,
    events: [],
    ...overrides,
  } as unknown as ReplayRecording;
}

function brushEvent(overrides: Record<string, unknown> = {}): ReplayEvent {
  return {
    type: "brush",
    tick: 0,
    x0: 0,
    y0: 0,
    x1: 0,
    y1: 0,
    radius: 5,
    mat: 1,
    mode: 1,
    ...overrides,
  } as unknown as ReplayEvent;
}

function lcg(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state;
  };
}

function expectSyncReject(fn: () => unknown, pattern: RegExp): Error {
  let caught: unknown;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(Error);
  const error = caught as Error;
  expect(error.message).toMatch(/^alch: /);
  expect(error.message).toMatch(pattern);
  return error;
}

async function expectAsyncReject(
  promise: Promise<unknown>,
  pattern: RegExp = /^alch: /,
): Promise<void> {
  let caught: unknown;
  try {
    await promise;
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(Error);
  const error = caught as Error;
  expect(error.message).toMatch(/^alch: /);
  expect(error.message).toMatch(pattern);
}

interface HeaderOverrides {
  presetId?: number;
  endTick?: number;
  commandCount?: number;
}

function writeCraftedHeader(
  writer: ByteWriter,
  overrides: HeaderOverrides = {},
): void {
  const header = new Uint8Array(36);
  header.set([0x41, 0x4c, 0x43, 0x48], 0);
  header[4] = 1;
  header[5] = 0;
  header[6] = overrides.presetId ?? 0;
  header[7] = 0;
  const view = new DataView(header.buffer);
  view.setUint32(8, 0, true);
  view.setUint32(12, 0, true);
  view.setUint32(16, overrides.endTick ?? 0, true);
  view.setUint32(20, 0, true);
  view.setUint16(24, 2950, true);
  view.setUint16(26, 50, true);
  view.setInt32(28, 0, true);
  view.setUint32(32, overrides.commandCount ?? 0, true);
  writer.writeBytes(header);
}

function craftBinary(
  payload: (writer: ByteWriter) => void,
  overrides: HeaderOverrides = {},
): Uint8Array {
  const writer = new ByteWriter();
  writeCraftedHeader(writer, overrides);
  payload(writer);
  return writer.toUint8Array();
}

interface SpyTarget {
  target: ReplayTarget;
  calls: unknown[][];
}

function makeTarget(onStep?: () => void): SpyTarget {
  const calls: unknown[][] = [];
  const record = (name: string, ...args: unknown[]) => {
    calls.push([name, ...args]);
  };
  const target: ReplayTarget = {
    init(seed, presetId) {
      record("init", seed, presetId);
    },
    step() {
      record("step");
      onStep?.();
    },
    brush(...args) {
      record("brush", ...args);
    },
    setAmbientTemp(value) {
      record("setAmbientTemp", value);
    },
    setSunIntensity(value) {
      record("setSunIntensity", value);
    },
    setGravity(value) {
      record("setGravity", value);
    },
    loadPreset(presetId, seed) {
      record("loadPreset", presetId, seed);
    },
    clearVessel() {
      record("clearVessel");
    },
  };
  return { target, calls };
}

function callsNamed(calls: unknown[][], name: string): unknown[][] {
  return calls.filter((call) => call[0] === name);
}

describe("ReplayRecorder", () => {
  test("start validates integer ranges", () => {
    const recorder = new ReplayRecorder();
    expect(() => recorder.start(12, 0, 2950, 50, 0)).toThrow(
      /alch: presetId must be an integer in \[0, 11\]/,
    );
    expect(() => recorder.start(-1, 0, 2950, 50, 0)).toThrow(/presetId/);
    expect(() => recorder.start(1.5, 0, 2950, 50, 0)).toThrow(/presetId/);
    expect(() => recorder.start(0, -1, 2950, 50, 0)).toThrow(
      /alch: seed must be an integer in \[0, 9007199254740991\]/,
    );
    expect(() => recorder.start(0, 1.5, 2950, 50, 0)).toThrow(/seed/);
    expect(() => recorder.start(0, 0, 70000, 50, 0)).toThrow(
      /alch: ambientDk must be an integer in \[0, 65535\]/,
    );
    expect(() => recorder.start(0, 0, 2950, -1, 0)).toThrow(/sun/);
    expect(() => recorder.start(0, 0, 2950, 70000, 0)).toThrow(/sun/);
    expect(() => recorder.start(0, 0, 2950, 50, I32_MAX + 1)).toThrow(
      /alch: gravityY must be an integer in \[-2147483648, 2147483647\]/,
    );
    expect(() => recorder.start(0, 0, 2950, 50, I32_MIN - 1)).toThrow(
      /gravityY/,
    );
    expect(() => recorder.start(0, 0, Number.NaN, 50, 0)).toThrow(/ambientDk/);
    expect(recorder.isStarted()).toBe(false);
    recorder.start(11, Number.MAX_SAFE_INTEGER, 65535, 65535, I32_MIN);
    expect(recorder.isStarted()).toBe(true);
  });

  test("record calls before start are no-ops and snapshot is blank", () => {
    const recorder = new ReplayRecorder();
    recorder.recordBrush(1, 0, 0, 1, 1, 2, 0, 0);
    recorder.recordParam(1, 0, 10);
    recorder.recordPreset(1, 2);
    recorder.recordClear(5);
    // Invalid calls are also swallowed while not started.
    recorder.recordParam(1, 9 as unknown as 0, 10);
    recorder.recordClear(Number.NaN);
    expect(recorder.getEventCount()).toBe(0);
    expect(recorder.getLastTick()).toBe(0);
    expect(recorder.isStarted()).toBe(false);
    expect(recorder.isFull()).toBe(false);
    expect(recorder.snapshot(123)).toEqual({
      version: 1,
      presetId: 0,
      seed: 0,
      endTick: 0,
      ambientDk: 2950,
      sun: 50,
      gravityY: 0,
      events: [],
    });
  });

  test("monotonic ticks clamp, floor, cap, and snapshot finalTick", () => {
    const recorder = new ReplayRecorder();
    recorder.start(0, 0, 2950, 50, 0);
    recorder.recordClear(5);
    recorder.recordClear(3);
    recorder.recordClear(-4);
    recorder.recordClear(6.9);
    recorder.recordBrush(7.2, 0, 0, 0, 0, 1, 0, 0);
    expect(recorder.getLastTick()).toBe(7);
    expect(recorder.snapshot(100).events.map((event) => event.tick)).toEqual([
      5, 5, 5, 6, 7,
    ]);

    const capped = new ReplayRecorder();
    capped.start(0, 0, 2950, 50, 0);
    capped.recordClear(-3);
    capped.recordClear(2.9);
    capped.recordClear(1e9);
    capped.recordClear(0);
    expect(capped.getLastTick()).toBe(REPLAY_LIMITS.MAX_TICKS);
    expect(capped.snapshot(0).events.map((event) => event.tick)).toEqual([
      0,
      2,
      REPLAY_LIMITS.MAX_TICKS,
      REPLAY_LIMITS.MAX_TICKS,
    ]);

    const snapshots = new ReplayRecorder();
    snapshots.start(0, 0, 2950, 50, 0);
    snapshots.recordClear(4);
    expect(snapshots.snapshot(10).endTick).toBe(10);
    expect(snapshots.snapshot(2).endTick).toBe(4);
    expect(snapshots.snapshot(4.4).endTick).toBe(4);
    expect(snapshots.snapshot(4.6).endTick).toBe(5);
    expect(snapshots.snapshot(-5).endTick).toBe(4);
    expect(snapshots.snapshot(REPLAY_LIMITS.MAX_TICKS + 500).endTick).toBe(
      REPLAY_LIMITS.MAX_TICKS,
    );
    expect(() => snapshots.snapshot(Number.NaN)).toThrow(
      /alch: endTick must be finite/,
    );

    const snapshot = snapshots.snapshot(10);
    snapshot.events.push({ type: "clear", tick: 99 });
    snapshot.events[0].tick = 12345;
    const next = snapshots.snapshot(10);
    expect(next.events).toEqual([{ type: "clear", tick: 4 }]);
    expect(next.events[0]).not.toBe(snapshot.events[0]);
  });

  test("header is preserved and brush/param values round and clamp", () => {
    const recorder = new ReplayRecorder();
    recorder.start(4, 777, 1000, 2000, -50);
    recorder.recordParam(1, 0, 70000);
    recorder.recordParam(2, 1, -10);
    recorder.recordParam(3, 2, I32_MIN - 1);
    recorder.recordParam(4, 2, I32_MAX + 1);
    recorder.recordParam(5, 2, -42.4);
    recorder.recordBrush(6, -40000.2, 40000.7, 32767.4, -32768.6, 0.2, 120, 7);
    recorder.recordBrush(7, 1, 2, 3, 4, 100, 0, 0);
    recorder.recordBrush(8, 1, 2, 3, 4, 10.6, 5, 3);
    const snapshot = recorder.snapshot(20);
    expect(snapshot.presetId).toBe(4);
    expect(snapshot.seed).toBe(777);
    expect(snapshot.ambientDk).toBe(1000);
    expect(snapshot.sun).toBe(2000);
    expect(snapshot.gravityY).toBe(-50);
    expect(snapshot.events).toEqual([
      { type: "param", tick: 1, paramId: 0, value: 65535 },
      { type: "param", tick: 2, paramId: 1, value: 0 },
      { type: "param", tick: 3, paramId: 2, value: I32_MIN },
      { type: "param", tick: 4, paramId: 2, value: I32_MAX },
      { type: "param", tick: 5, paramId: 2, value: -42 },
      {
        type: "brush",
        tick: 6,
        x0: -32768,
        y0: 32767,
        x1: 32767,
        y1: -32768,
        radius: 1,
        mat: 120,
        mode: 7,
      },
      {
        type: "brush",
        tick: 7,
        x0: 1,
        y0: 2,
        x1: 3,
        y1: 4,
        radius: 24,
        mat: 0,
        mode: 0,
      },
      {
        type: "brush",
        tick: 8,
        x0: 1,
        y0: 2,
        x1: 3,
        y1: 4,
        radius: 11,
        mat: 5,
        mode: 3,
      },
    ]);
  });

  test("record methods reject invalid arguments and non-finite values", () => {
    const recorder = new ReplayRecorder();
    recorder.start(0, 0, 2950, 50, 0);
    expect(() => recorder.recordBrush(Number.NaN, 0, 0, 0, 0, 1, 0, 0)).toThrow(
      /alch: tick must be finite/,
    );
    expect(() =>
      recorder.recordBrush(1, Number.POSITIVE_INFINITY, 0, 0, 0, 1, 0, 0),
    ).toThrow(/alch: x0 must be finite/);
    expect(() => recorder.recordBrush(1, 0, Number.NaN, 0, 0, 1, 0, 0)).toThrow(
      /alch: y0 must be finite/,
    );
    expect(() =>
      recorder.recordBrush(1, 0, 0, Number.POSITIVE_INFINITY, 0, 1, 0, 0),
    ).toThrow(/alch: x1 must be finite/);
    expect(() => recorder.recordBrush(1, 0, 0, 0, Number.NaN, 1, 0, 0)).toThrow(
      /alch: y1 must be finite/,
    );
    expect(() =>
      recorder.recordBrush(1, 0, 0, 0, 0, Number.POSITIVE_INFINITY, 0, 0),
    ).toThrow(/alch: radius must be finite/);
    expect(() => recorder.recordBrush(1, 0, 0, 0, 0, 1, Number.NaN, 0)).toThrow(
      /alch: mat must be finite/,
    );
    expect(() =>
      recorder.recordBrush(1, 0, 0, 0, 0, 1, 0, Number.POSITIVE_INFINITY),
    ).toThrow(/alch: mode must be finite/);
    expect(() => recorder.recordBrush(1, 0, 0, 0, 0, 1, 121, 0)).toThrow(
      /alch: mat must be an integer in \[0, 120\]/,
    );
    expect(() => recorder.recordBrush(1, 0, 0, 0, 0, 1, 0, 8)).toThrow(
      /alch: mode must be an integer in \[0, 7\]/,
    );
    expect(() => recorder.recordBrush(1, 0, 0, 0, 0, 1, -1, 0)).toThrow(/mat/);
    expect(() => recorder.recordBrush(1, 0, 0, 0, 0, 1, 0, -1)).toThrow(/mode/);

    expect(() => recorder.recordParam(1, 3 as unknown as 0, 0)).toThrow(
      /alch: paramId must be 0, 1, or 2/,
    );
    expect(() => recorder.recordParam(1, -1 as unknown as 0, 0)).toThrow(
      /alch: paramId must be 0, 1, or 2/,
    );
    expect(() =>
      recorder.recordParam(1, Number.NaN as unknown as 0, 0),
    ).toThrow(/alch: paramId must be finite/);
    expect(() => recorder.recordParam(Number.NaN, 0, 0)).toThrow(
      /alch: tick must be finite/,
    );
    expect(() => recorder.recordParam(1, 0, Number.NaN)).toThrow(
      /alch: value must be finite/,
    );
    expect(() => recorder.recordParam(1, 0, Number.POSITIVE_INFINITY)).toThrow(
      /alch: value must be finite/,
    );

    expect(() => recorder.recordPreset(1, 12)).toThrow(
      /alch: presetId must be an integer in \[0, 11\]/,
    );
    expect(() => recorder.recordPreset(1, -1)).toThrow(/presetId/);
    expect(() => recorder.recordPreset(1, 1.5)).toThrow(/presetId/);
    expect(() => recorder.recordPreset(Number.POSITIVE_INFINITY, 0)).toThrow(
      /alch: tick must be finite/,
    );
    expect(() => recorder.recordPreset(1, Number.NaN)).toThrow(
      /alch: presetId must be finite/,
    );

    expect(() => recorder.recordClear(Number.NaN)).toThrow(
      /alch: tick must be finite/,
    );
    expect(() => recorder.recordClear(Number.POSITIVE_INFINITY)).toThrow(
      /alch: tick must be finite/,
    );
    expect(recorder.getEventCount()).toBe(0);
  });

  test("MAX_COMMANDS cap sets isFull and counts dropped commands", () => {
    const recorder = new ReplayRecorder();
    recorder.start(0, 0, 2950, 50, 0);
    for (let i = 0; i < REPLAY_LIMITS.MAX_COMMANDS - 1; i += 1) {
      recorder.recordClear(0);
    }
    expect(recorder.getEventCount()).toBe(REPLAY_LIMITS.MAX_COMMANDS - 1);
    expect(recorder.isFull()).toBe(false);
    expect(recorder.getDropped()).toBe(0);

    recorder.recordClear(0);
    expect(REPLAY_LIMITS.MAX_COMMANDS).toBe(100000);
    expect(recorder.getEventCount()).toBe(REPLAY_LIMITS.MAX_COMMANDS);
    expect(recorder.isFull()).toBe(true);
    expect(recorder.getDropped()).toBe(0);

    for (let i = 0; i < 10; i += 1) {
      recorder.recordClear(0);
    }
    recorder.recordBrush(0, 0, 0, 0, 0, 1, 0, 0);
    recorder.recordParam(0, 0, 100);
    recorder.recordPreset(0, 1);
    expect(recorder.getEventCount()).toBe(REPLAY_LIMITS.MAX_COMMANDS);
    expect(recorder.getDropped()).toBe(13);
    expect(recorder.isFull()).toBe(true);
    expect(recorder.snapshot(0).events).toHaveLength(
      REPLAY_LIMITS.MAX_COMMANDS,
    );
  });

  test("clear resets state and allows a fresh start", () => {
    const recorder = new ReplayRecorder();
    recorder.start(3, 42, 1111, 222, -7);
    recorder.recordClear(5);
    recorder.recordClear(9);
    expect(recorder.getEventCount()).toBe(2);
    expect(recorder.getLastTick()).toBe(9);
    recorder.clear();
    expect(recorder.isStarted()).toBe(false);
    expect(recorder.getEventCount()).toBe(0);
    expect(recorder.getLastTick()).toBe(0);
    expect(recorder.getDropped()).toBe(0);
    expect(recorder.isFull()).toBe(false);
    expect(recorder.snapshot(50)).toEqual({
      version: 1,
      presetId: 0,
      seed: 0,
      endTick: 0,
      ambientDk: 2950,
      sun: 50,
      gravityY: 0,
      events: [],
    });
    recorder.start(1, 2, 3, 4, 5);
    expect(recorder.snapshot(10)).toEqual({
      version: 1,
      presetId: 1,
      seed: 2,
      endTick: 10,
      ambientDk: 3,
      sun: 4,
      gravityY: 5,
      events: [],
    });
  });

  test("BLANK_VESSEL_PRESET_ID is the blank vessel preset", () => {
    expect(BLANK_VESSEL_PRESET_ID).toBe(11);
  });

  test("recordClear keeps cumulative events while syncClear restarts at tick 0", () => {
    const recorder = new ReplayRecorder();
    recorder.start(3, 0xa1c40001, 2950, 45, 100);
    recorder.recordBrush(30, 240, 120, 270, 150, 6, 1, 0);
    recorder.recordClear(30);

    // recordClear keeps the pre-clear timeline intact and monotonic.
    const before = recorder.snapshot(30);
    expect(before.presetId).toBe(3);
    expect(before.events.map((event) => event.tick)).toEqual([30, 30]);
    expect(recorder.getLastTick()).toBe(30);

    recorder.syncClear(0xa1c40001, 2950, 45, 100);
    expect(recorder.isStarted()).toBe(true);
    expect(recorder.getEventCount()).toBe(0);
    expect(recorder.getLastTick()).toBe(0);
    expect(recorder.getDropped()).toBe(0);

    // Post-clear events land at their own ticks, not clamped to the old 30.
    recorder.recordBrush(5, 240, 120, 270, 150, 6, 1, 0);
    expect(recorder.getLastTick()).toBe(5);
    expect(recorder.snapshot(15)).toEqual({
      version: 1,
      presetId: BLANK_VESSEL_PRESET_ID,
      seed: 0xa1c40001,
      endTick: 15,
      ambientDk: 2950,
      sun: 45,
      gravityY: 100,
      events: [
        {
          type: "brush",
          tick: 5,
          x0: 240,
          y0: 120,
          x1: 270,
          y1: 150,
          radius: 6,
          mat: 1,
          mode: 0,
        },
      ],
    });
  });

  test("syncPreset defaults to the live seed and tracked params", () => {
    const recorder = new ReplayRecorder();
    recorder.start(4, 777, 1000, 20, 5);
    recorder.recordParam(3, 0, 3300);
    recorder.recordParam(4, 1, 85);
    recorder.recordParam(5, 2, -40);
    recorder.recordClear(30);
    recorder.recordBrush(30, 1, 2, 3, 4, 5, 1, 0);

    recorder.syncPreset(2);
    expect(recorder.isStarted()).toBe(true);
    expect(recorder.getEventCount()).toBe(0);
    expect(recorder.getLastTick()).toBe(0);
    expect(recorder.snapshot(12)).toEqual({
      version: 1,
      presetId: 2,
      seed: 777,
      endTick: 12,
      ambientDk: 3300,
      sun: 85,
      gravityY: -40,
      events: [],
    });

    recorder.recordParam(4, 0, 2500);
    expect(recorder.getLastTick()).toBe(4);
  });

  test("recordParam tracks the clamped value for later sync calls", () => {
    const recorder = new ReplayRecorder();
    recorder.start(4, 777, 1000, 20, 5);
    recorder.recordParam(1, 0, 70000);
    recorder.recordParam(2, 1, -10);
    recorder.recordParam(3, 2, I32_MAX + 1);
    recorder.recordParam(4, 2, -42.6);

    recorder.syncPreset(6);
    expect(recorder.snapshot(10)).toEqual({
      version: 1,
      presetId: 6,
      seed: 777,
      endTick: 10,
      ambientDk: 65535,
      sun: 0,
      gravityY: -43,
      events: [],
    });

    // syncClear with omitted args also inherits the tracked live params.
    recorder.recordParam(2, 0, 3000);
    recorder.syncClear();
    expect(recorder.snapshot(6)).toEqual({
      version: 1,
      presetId: BLANK_VESSEL_PRESET_ID,
      seed: 777,
      endTick: 6,
      ambientDk: 3000,
      sun: 0,
      gravityY: -43,
      events: [],
    });
  });

  test("syncPreset and syncClear on an unstarted recorder use blank defaults", () => {
    const preset = new ReplayRecorder();
    preset.syncPreset(5);
    expect(preset.isStarted()).toBe(true);
    expect(preset.getLastTick()).toBe(0);
    expect(preset.snapshot(10)).toEqual({
      version: 1,
      presetId: 5,
      seed: 0,
      endTick: 10,
      ambientDk: 2950,
      sun: 50,
      gravityY: 0,
      events: [],
    });

    const cleared = new ReplayRecorder();
    cleared.syncClear();
    expect(cleared.isStarted()).toBe(true);
    expect(cleared.snapshot(0)).toEqual({
      version: 1,
      presetId: BLANK_VESSEL_PRESET_ID,
      seed: 0,
      endTick: 0,
      ambientDk: 2950,
      sun: 50,
      gravityY: 0,
      events: [],
    });

    // Explicit args override the defaults even when not started.
    const explicit = new ReplayRecorder();
    explicit.syncClear(9, 3200, 60, -12);
    expect(explicit.snapshot(3)).toEqual({
      version: 1,
      presetId: BLANK_VESSEL_PRESET_ID,
      seed: 9,
      endTick: 3,
      ambientDk: 3200,
      sun: 60,
      gravityY: -12,
      events: [],
    });

    // clear() resets the tracked live params back to the blank defaults.
    const reset = new ReplayRecorder();
    reset.start(4, 777, 1000, 20, 5);
    reset.recordParam(1, 0, 3300);
    reset.recordParam(2, 1, 85);
    reset.recordParam(3, 2, -40);
    reset.clear();
    expect(reset.isStarted()).toBe(false);
    reset.syncPreset(3);
    expect(reset.snapshot(8)).toEqual({
      version: 1,
      presetId: 3,
      seed: 0,
      endTick: 8,
      ambientDk: 2950,
      sun: 50,
      gravityY: 0,
      events: [],
    });
  });

  test("recordParam at MAX_COMMANDS drops without updating tracked params", () => {
    const recorder = new ReplayRecorder();
    recorder.start(4, 777, 1000, 20, 5);
    recorder.recordParam(1, 0, 3300);
    for (
      let i = recorder.getEventCount();
      i < REPLAY_LIMITS.MAX_COMMANDS;
      i += 1
    ) {
      recorder.recordClear(1);
    }
    expect(recorder.isFull()).toBe(true);
    recorder.recordParam(2, 0, 5000);
    expect(recorder.getDropped()).toBe(1);
    recorder.syncPreset(2);
    expect(recorder.snapshot(0).ambientDk).toBe(3300);
  });

  test("sync methods validate through start() and leave state intact on failure", () => {
    const recorder = new ReplayRecorder();
    recorder.start(4, 777, 1000, 20, 5);
    recorder.recordClear(30);
    expect(() => recorder.syncPreset(12)).toThrow(
      /alch: presetId must be an integer in \[0, 11\]/,
    );
    expect(() => recorder.syncPreset(1, -1)).toThrow(/seed/);
    expect(() => recorder.syncPreset(1, undefined, 70000)).toThrow(/ambientDk/);
    expect(() => recorder.syncPreset(1, undefined, undefined, -1)).toThrow(
      /sun/,
    );
    expect(() =>
      recorder.syncPreset(1, undefined, undefined, undefined, I32_MAX + 1),
    ).toThrow(/gravityY/);
    expect(() => recorder.syncClear(Number.NaN)).toThrow(/seed/);

    // Failed sync calls do not restart or clear the live recording.
    expect(recorder.getEventCount()).toBe(1);
    expect(recorder.getLastTick()).toBe(30);
    expect(recorder.snapshot(30).presetId).toBe(4);
  });
});

describe("encodeReplayBinary / decodeReplayBinary", () => {
  test("round-trips all event types, header fields, and same-tick events", () => {
    const recording: ReplayRecording = {
      version: 1,
      presetId: 7,
      seed: 0xffffffff,
      endTick: 500,
      ambientDk: 1234,
      sun: 5678,
      gravityY: -12345,
      events: [
        {
          type: "brush",
          tick: 0,
          x0: -32768,
          y0: 32767,
          x1: 0,
          y1: -1,
          radius: 24,
          mat: 120,
          mode: 7,
        },
        {
          type: "brush",
          tick: 0,
          x0: 123,
          y0: -456,
          x1: 789,
          y1: -1011,
          radius: 1,
          mat: 0,
          mode: 0,
        },
        { type: "param", tick: 0, paramId: 0, value: -5 },
        { type: "param", tick: 5, paramId: 1, value: 65535 },
        { type: "param", tick: 5, paramId: 2, value: I32_MIN },
        { type: "param", tick: 5, paramId: 2, value: I32_MAX },
        { type: "preset", tick: 10, presetId: 11 },
        { type: "clear", tick: 10 },
        { type: "clear", tick: 500 },
      ],
    };
    const bytes = encodeReplayBinary(recording);
    expect(Array.from(bytes.subarray(0, 4))).toEqual([0x41, 0x4c, 0x43, 0x48]);
    expect(bytes[4]).toBe(1);
    expect(bytes[5]).toBe(0);
    expect(bytes[6]).toBe(7);
    expect(bytes[7]).toBe(0);
    expect(decodeReplayBinary(bytes)).toEqual(recording);
  });

  test("round-trips extreme header and event values exactly", () => {
    const extreme: ReplayRecording = {
      version: 1,
      presetId: 11,
      seed: Number.MAX_SAFE_INTEGER,
      endTick: 1000000,
      ambientDk: 65535,
      sun: 65535,
      gravityY: I32_MIN,
      events: [
        {
          type: "brush",
          tick: 0,
          x0: -32768,
          y0: 32767,
          x1: -32768,
          y1: 32767,
          radius: 24,
          mat: 120,
          mode: 7,
        },
        {
          type: "brush",
          tick: 1000000,
          x0: 32767,
          y0: -32768,
          x1: 0,
          y1: 0,
          radius: 1,
          mat: 0,
          mode: 0,
        },
        { type: "param", tick: 1000000, paramId: 2, value: I32_MAX },
      ],
    };
    const extremes: ReplayRecording[] = [
      extreme,
      {
        ...extreme,
        seed: 0xffffffff,
        gravityY: I32_MAX,
        events: [],
      },
      {
        ...extreme,
        seed: 0,
        endTick: 0,
        ambientDk: 0,
        sun: 0,
        events: [],
      },
    ];
    for (const recording of extremes) {
      expect(decodeReplayBinary(encodeReplayBinary(recording))).toEqual(
        recording,
      );
    }
  });

  test("encode rejects invalid header, events, and event fields", () => {
    const base = makeRecording();
    expectSyncReject(
      () => encodeReplayBinary(makeRecording({ version: 2 })),
      /unsupported replay version: 2/,
    );
    expectSyncReject(
      () => encodeReplayBinary(makeRecording({ events: null })),
      /events must be an array/,
    );
    const tooMany = new Array(REPLAY_LIMITS.MAX_COMMANDS + 1) as ReplayEvent[];
    expectSyncReject(
      () => encodeReplayBinary(makeRecording({ events: tooMany })),
      /too many commands: 100001 > 100000/,
    );
    expectSyncReject(
      () => encodeReplayBinary(makeRecording({ presetId: 12 })),
      /presetId out of range \[0, 11\]: 12/,
    );
    expectSyncReject(
      () => encodeReplayBinary(makeRecording({ seed: -1 })),
      /seed out of range \[0, 9007199254740991\]: -1/,
    );
    expectSyncReject(
      () =>
        encodeReplayBinary(makeRecording({ seed: Number.POSITIVE_INFINITY })),
      /seed out of range \[0, 9007199254740991\]: Infinity/,
    );
    expectSyncReject(
      () => encodeReplayBinary(makeRecording({ endTick: 1000001 })),
      /endTick out of range \[0, 1000000\]: 1000001/,
    );
    expectSyncReject(
      () => encodeReplayBinary(makeRecording({ ambientDk: Number.NaN })),
      /ambientDk out of range \[0, 65535\]: NaN/,
    );
    expectSyncReject(
      () => encodeReplayBinary(makeRecording({ sun: 70000 })),
      /sun out of range \[0, 65535\]: 70000/,
    );
    expectSyncReject(
      () => encodeReplayBinary(makeRecording({ gravityY: I32_MAX + 1 })),
      /gravityY out of range \[-2147483648, 2147483647\]: 2147483648/,
    );

    expectSyncReject(
      () =>
        encodeReplayBinary(
          makeRecording({
            events: [{ type: "bogus", tick: 0 } as unknown as ReplayEvent],
          }),
        ),
      /event 0 has unknown type: bogus/,
    );
    expectSyncReject(
      () =>
        encodeReplayBinary(
          makeRecording({
            events: [{ type: "clear", tick: 1.5 } as ReplayEvent],
          }),
        ),
      /event 0 tick is not a non-negative integer: 1.5/,
    );
    expectSyncReject(
      () =>
        encodeReplayBinary(
          makeRecording({
            events: [{ type: "clear", tick: -1 } as ReplayEvent],
          }),
        ),
      /event 0 tick is not a non-negative integer: -1/,
    );
    expectSyncReject(
      () =>
        encodeReplayBinary(
          makeRecording({
            events: [{ type: "clear", tick: Number.NaN } as ReplayEvent],
          }),
        ),
      /event 0 tick is not a non-negative integer: NaN/,
    );
    expectSyncReject(
      () =>
        encodeReplayBinary(
          makeRecording({
            events: [
              { type: "clear", tick: 5 },
              { type: "clear", tick: 4 },
            ],
          }),
        ),
      /event 1 tick 4 precedes previous tick 5/,
    );
    expectSyncReject(
      () =>
        encodeReplayBinary(
          makeRecording({
            endTick: 10,
            events: [{ type: "clear", tick: 11 }],
          }),
        ),
      /event 0 tick 11 exceeds endTick 10/,
    );
    expectSyncReject(
      () =>
        encodeReplayBinary(
          makeRecording({ events: [brushEvent({ radius: 0 })] }),
        ),
      /event 0 radius out of range \[1, 24\]: 0/,
    );
    expectSyncReject(
      () =>
        encodeReplayBinary(
          makeRecording({ events: [brushEvent({ radius: 25 })] }),
        ),
      /event 0 radius out of range \[1, 24\]: 25/,
    );
    expectSyncReject(
      () =>
        encodeReplayBinary(
          makeRecording({ events: [brushEvent({ mat: 121 })] }),
        ),
      /event 0 mat out of range \[0, 120\]: 121/,
    );
    expectSyncReject(
      () =>
        encodeReplayBinary(
          makeRecording({ events: [brushEvent({ mode: 8 })] }),
        ),
      /event 0 mode out of range \[0, 7\]: 8/,
    );
    expectSyncReject(
      () =>
        encodeReplayBinary(
          makeRecording({
            events: [
              {
                type: "param",
                tick: 0,
                paramId: 3,
                value: 0,
              } as unknown as ReplayEvent,
            ],
          }),
        ),
      /event 0 paramId out of range \[0, 2\]: 3/,
    );
    expectSyncReject(
      () =>
        encodeReplayBinary(
          makeRecording({
            events: [{ type: "preset", tick: 0, presetId: 12 }],
          }),
        ),
      /event 0 presetId out of range \[0, 11\]: 12/,
    );
    expectSyncReject(
      () =>
        encodeReplayBinary(
          makeRecording({
            events: [brushEvent({ x0: Number.POSITIVE_INFINITY })],
          }),
        ),
      /event 0 x0 out of int32 range: Infinity/,
    );
    expectSyncReject(
      () =>
        encodeReplayBinary(
          makeRecording({ events: [brushEvent({ radius: Number.NaN })] }),
        ),
      /event 0 radius out of range \[1, 24\]: NaN/,
    );
    expectSyncReject(
      () =>
        encodeReplayBinary(
          makeRecording({
            events: [{ type: "param", tick: 0, paramId: 0, value: Number.NaN }],
          }),
        ),
      /event 0 param value out of int32 range: NaN/,
    );
    expectSyncReject(
      () =>
        encodeReplayBinary(
          makeRecording({
            events: [
              {
                type: "param",
                tick: 0,
                paramId: 1.5,
                value: 0,
              } as unknown as ReplayEvent,
            ],
          }),
        ),
      /event 0 paramId out of range \[0, 2\]: 1.5/,
    );
    expect(
      decodeReplayBinary(
        encodeReplayBinary(
          makeRecording({
            events: [{ type: "param", tick: 0, paramId: 2, value: -1 }],
          }),
        ),
      ),
    ).toEqual(
      makeRecording({
        events: [{ type: "param", tick: 0, paramId: 2, value: -1 }],
      }),
    );
    expect(base.version).toBe(1);
  });
});

describe("hash and base64url codecs", () => {
  test("encodeBase64Url / decodeBase64Url round-trip byte lengths 0..5", () => {
    const samples = [
      new Uint8Array([]),
      new Uint8Array([0]),
      new Uint8Array([0xff, 0x00]),
      new Uint8Array([0x01, 0x02, 0x03]),
      new Uint8Array([0x10, 0x20, 0x30, 0x40]),
      new Uint8Array([0x01, 0x02, 0x03, 0x04, 0x05]),
    ];
    for (const bytes of samples) {
      expect(decodeBase64Url(encodeBase64Url(bytes))).toEqual(bytes);
    }
    expect(encodeBase64Url(new Uint8Array([]))).toBe("");
    expect(encodeBase64Url(new Uint8Array([0xff]))).toBe("_w");
    expect(encodeBase64Url(new Uint8Array([0xfb, 0xff]))).toBe("-_8");
    expect(encodeBase64Url(new Uint8Array([0x01, 0x02, 0x03]))).toBe("AQID");
  });

  test("decodeBase64Url rejects invalid length, characters, and pad bits", () => {
    expectSyncReject(() => decodeBase64Url("A"), /invalid base64url length/);
    expectSyncReject(
      () => decodeBase64Url("A!"),
      /invalid base64url character at index 1/,
    );
    expectSyncReject(
      () => decodeBase64Url("AA+A"),
      /invalid base64url character at index 2/,
    );
    expectSyncReject(
      () => decodeBase64Url("AB"),
      /non-zero base64url pad bits at index 1/,
    );
    expectSyncReject(
      () => decodeBase64Url("AAB"),
      /non-zero base64url pad bits at index 2/,
    );
    expect(decodeBase64Url("AA")).toEqual(new Uint8Array([0]));
    expect(decodeBase64Url("AAA")).toEqual(new Uint8Array([0, 0]));
  });

  test("round-trips a small recording via raw base64url hash", async () => {
    const tiny = makeRecording({
      presetId: 2,
      seed: 42,
      endTick: 10,
      ambientDk: 2000,
      sun: 100,
      gravityY: -5,
      events: [{ type: "clear", tick: 2 }],
    });
    const raw = encodeReplayBinary(tiny);
    const hash = await encodeReplayHash(tiny);
    expect(hash.startsWith("#alchemy=")).toBe(true);
    const payload = decodeBase64Url(hash.slice("#alchemy=".length));
    const isGzip =
      payload.length >= 2 && payload[0] === 0x1f && payload[1] === 0x8b;
    if (isGzip) {
      // Gzip is only chosen when strictly smaller than the raw replay bytes.
      expect(payload.length).toBeLessThan(raw.length);
    } else {
      expect(payload).toEqual(raw);
    }
    await expect(decodeReplayHash(hash)).resolves.toEqual(tiny);
  });

  test("large repetitive recording uses gzip and stays compact", async () => {
    const events: ReplayEvent[] = [];
    for (let i = 0; i < 3000; i += 1) {
      if (i % 2 === 0) {
        events.push({ type: "clear", tick: i });
      } else {
        events.push({
          type: "brush",
          tick: i,
          x0: i % 300,
          y0: 10,
          x1: 20,
          y1: -10,
          radius: 2,
          mat: 3,
          mode: 0,
        });
      }
    }
    const large = makeRecording({ endTick: 3000, events });
    const raw = encodeReplayBinary(large);
    const rawB64Length = encodeBase64Url(raw).length;
    const hash = await encodeReplayHash(large);
    expect(hash.startsWith("#alchemy=")).toBe(true);
    await expect(decodeReplayHash(hash)).resolves.toEqual(large);
    if (typeof CompressionStream !== "undefined") {
      expect(hash.length).toBeLessThan(rawB64Length);
      expect(hash.length).toBeLessThan(rawB64Length / 2);
    }
  });

  test("decodeReplayHash accepts full URL, marker, bare, fragment, and whitespace", async () => {
    const tiny = makeRecording({
      presetId: 1,
      seed: 7,
      endTick: 20,
      events: [{ type: "clear", tick: 3 }],
    });
    const body = encodeBase64Url(encodeReplayBinary(tiny));
    const forms = [
      `https://example.test/alchemy#alchemy=${body}`,
      `#alchemy=${body}`,
      body,
      `#${body}`,
      `  #alchemy=${body}  `,
      `\n${body}\t`,
    ];
    for (const form of forms) {
      await expect(decodeReplayHash(form)).resolves.toEqual(tiny);
    }
  });

  test("decodeReplayHash rejects malformed hashes and corrupt payloads", async () => {
    await expectAsyncReject(decodeReplayHash(""), /not an alchemy replay hash/);
    await expectAsyncReject(
      decodeReplayHash("   \n\t  "),
      /not an alchemy replay hash/,
    );
    await expectAsyncReject(
      decodeReplayHash("#alchemy=!!!"),
      /not an alchemy replay hash/,
    );
    await expectAsyncReject(
      decodeReplayHash("#alchemy=A"),
      /invalid base64url length/,
    );
    await expectAsyncReject(
      decodeReplayHash("#alchemy=AB"),
      /non-zero base64url pad bits/,
    );
    await expectAsyncReject(
      decodeReplayHash("#alchemy="),
      /not an alchemy replay hash/,
    );
    await expectAsyncReject(
      decodeReplayHash(`#alchemy=${"A".repeat(REPLAY_LIMITS.MAX_URL_CHARS)}`),
      /exceeds url size limit/,
    );

    const tiny = makeRecording({
      events: [{ type: "clear", tick: 1 }],
    });
    const valid = encodeReplayBinary(tiny);
    const badMagic = valid.slice();
    badMagic[0] = 0x00;
    const badVersion = valid.slice();
    badVersion[4] = 2;
    const badFlags = valid.slice();
    badFlags[7] = 1;
    const badGzip = Uint8Array.from([
      0x1f, 0x8b, 0x08, 0x00, 0xde, 0xad, 0xbe, 0xef,
    ]);
    const cases: Array<{ bytes: Uint8Array; pattern: RegExp }> = [
      { bytes: badMagic, pattern: /bad magic/ },
      { bytes: badVersion, pattern: /unsupported replay format version 2/ },
      { bytes: badFlags, pattern: /unsupported replay flags 1/ },
      { bytes: badGzip, pattern: /gzip decompression failed/ },
    ];
    for (const { bytes, pattern } of cases) {
      await expectAsyncReject(
        decodeReplayHash(`#alchemy=${encodeBase64Url(bytes)}`),
        pattern,
      );
    }
  });

  test("encodeReplayHash rejects recordings too large for a url hash", async () => {
    const rand = lcg(0xdecafbad);
    const events: ReplayEvent[] = [];
    for (let i = 0; i < 25000; i += 1) {
      const x0 = (rand() & 0xffff) - 32768;
      const y0 = (rand() & 0xffff) - 32768;
      const x1 = (rand() & 0xffff) - 32768;
      const y1 = (rand() & 0xffff) - 32768;
      events.push({
        type: "brush",
        tick: i,
        x0,
        y0,
        x1,
        y1,
        radius: (rand() % 24) + 1,
        mat: rand() % 121,
        mode: rand() % 8,
      });
    }
    const huge = makeRecording({ endTick: 25000, events });
    expect(encodeBase64Url(encodeReplayBinary(huge)).length).toBeGreaterThan(
      REPLAY_LIMITS.MAX_URL_CHARS,
    );
    await expectAsyncReject(encodeReplayHash(huge), /too large for url hash/);
  });
});

describe("exportReplayJson / importReplayJson", () => {
  const baseObject = {
    version: 1,
    presetId: 1,
    seed: 2,
    endTick: 10,
    ambientDk: 2950,
    sun: 50,
    gravityY: 0,
    events: [] as unknown[],
  };

  test("round-trips a recording with all event types", () => {
    const recording = makeRecording({
      presetId: 6,
      seed: 987654321,
      endTick: 200,
      ambientDk: 3000,
      sun: 77,
      gravityY: -123,
      events: [
        brushEvent({
          tick: 0,
          x0: -32768,
          y0: 32767,
          x1: 10,
          y1: -10,
          radius: 24,
          mat: 120,
          mode: 7,
        }),
        { type: "param", tick: 0, paramId: 0, value: -50 },
        { type: "param", tick: 5, paramId: 1, value: 65535 },
        { type: "param", tick: 5, paramId: 2, value: I32_MAX },
        { type: "preset", tick: 10, presetId: 11 },
        { type: "clear", tick: 200 },
      ],
    });
    const json = exportReplayJson(recording);
    expect(JSON.parse(json)).toEqual(recording);
    expect(importReplayJson(json)).toEqual(recording);
    expect(validateReplayRecording(JSON.parse(json))).toEqual(recording);
  });

  test("import rejects malformed JSON, wrong shapes, and invalid fields", () => {
    expectSyncReject(() => importReplayJson("{"), /invalid replay json/);
    expectSyncReject(
      () => importReplayJson(" ".repeat(REPLAY_LIMITS.MAX_RAW_BYTES + 1)),
      /replay json exceeds size limit/,
    );
    expectSyncReject(
      () => importReplayJson("[]"),
      /replay recording must be an object/,
    );
    expectSyncReject(
      () => importReplayJson('"x"'),
      /replay recording must be an object/,
    );
    expectSyncReject(
      () => importReplayJson("null"),
      /replay recording must be an object/,
    );
    expectSyncReject(
      () => importReplayJson(JSON.stringify({ ...baseObject, extra: 1 })),
      /unknown key "extra"/,
    );
    const missingSeed: Record<string, unknown> = { ...baseObject };
    delete missingSeed.seed;
    expectSyncReject(
      () => importReplayJson(JSON.stringify(missingSeed)),
      /seed must be an integer/,
    );
    const missingEvents: Record<string, unknown> = { ...baseObject };
    delete missingEvents.events;
    expectSyncReject(
      () => importReplayJson(JSON.stringify(missingEvents)),
      /events must be an array/,
    );
    expectSyncReject(
      () => importReplayJson(JSON.stringify({ ...baseObject, version: 2 })),
      /replay version must be 1/,
    );
    expectSyncReject(
      () => importReplayJson(JSON.stringify({ ...baseObject, presetId: 12 })),
      /preset id must be an integer in \[0, 11\]/,
    );
    expectSyncReject(
      () => importReplayJson(JSON.stringify({ ...baseObject, seed: 1.5 })),
      /seed must be an integer/,
    );
    expectSyncReject(
      () => importReplayJson(JSON.stringify({ ...baseObject, events: {} })),
      /events must be an array/,
    );
    expectSyncReject(
      () =>
        importReplayJson(
          JSON.stringify({
            ...baseObject,
            events: [{ type: "clear", tick: 0, extra: true }],
          }),
        ),
      /unknown key "extra"/,
    );
    expectSyncReject(
      () =>
        importReplayJson(
          JSON.stringify({
            ...baseObject,
            events: [{ type: "clear" }],
          }),
        ),
      /event 0 tick must be an integer in \[0, 10\]/,
    );
    expectSyncReject(
      () =>
        importReplayJson(
          JSON.stringify({
            ...baseObject,
            events: [{ type: "splash", tick: 0 }],
          }),
        ),
      /event 0 has unknown type "splash"/,
    );
    expectSyncReject(
      () =>
        importReplayJson(
          JSON.stringify({
            ...baseObject,
            events: [null],
          }),
        ),
      /event 0 must be an object/,
    );
    expectSyncReject(
      () =>
        importReplayJson(
          JSON.stringify({
            ...baseObject,
            events: [{ type: "clear", tick: 1.5 }],
          }),
        ),
      /event 0 tick must be an integer in \[0, 10\]/,
    );
    expectSyncReject(
      () =>
        importReplayJson(
          JSON.stringify({
            ...baseObject,
            events: [
              {
                type: "brush",
                tick: 0,
                x0: 0,
                y0: 0,
                x1: 0,
                y1: 0,
                radius: 2.5,
                mat: 0,
                mode: 0,
              },
            ],
          }),
        ),
      /event 0 radius must be an integer in \[1, 24\]/,
    );
    expectSyncReject(
      () =>
        importReplayJson(
          JSON.stringify({
            ...baseObject,
            events: [{ type: "param", tick: 0, paramId: 0, value: 4.2 }],
          }),
        ),
      /event 0 value must be an integer/,
    );
    expectSyncReject(
      () =>
        importReplayJson(
          JSON.stringify({
            ...baseObject,
            events: [
              { type: "clear", tick: 5 },
              { type: "clear", tick: 4 },
            ],
          }),
        ),
      /event ticks must be non-decreasing/,
    );
    expectSyncReject(
      () =>
        importReplayJson(
          JSON.stringify({
            ...baseObject,
            events: [{ type: "clear", tick: 11 }],
          }),
        ),
      /event 0 tick must be an integer in \[0, 10\]/,
    );
    expectSyncReject(
      () =>
        importReplayJson(
          JSON.stringify({
            ...baseObject,
            events: [{ type: "preset", tick: 0, presetId: 12 }],
          }),
        ),
      /event 0 preset id must be an integer in \[0, 11\]/,
    );
  });

  test("exportReplayJson validates the recording", () => {
    expectSyncReject(
      () => exportReplayJson(makeRecording({ version: 2 })),
      /replay version must be 1/,
    );
    expectSyncReject(
      () => exportReplayJson(makeRecording({ presetId: 12 })),
      /preset id must be an integer in \[0, 11\]/,
    );
  });
});

describe("decodeReplayBinary bounds and corruption rejection", () => {
  const multi = makeRecording({
    presetId: 3,
    seed: 999,
    endTick: 50,
    ambientDk: 2950,
    sun: 50,
    gravityY: -7,
    events: [
      brushEvent({ tick: 0, radius: 5, mat: 7, mode: 2 }),
      { type: "param", tick: 2, paramId: 1, value: -123 },
      { type: "preset", tick: 4, presetId: 10 },
      { type: "clear", tick: 50 },
    ],
  });
  const valid = encodeReplayBinary(multi);

  test("rejects oversized input, truncated headers, and header corruption", () => {
    expectSyncReject(
      () => decodeReplayBinary(new Uint8Array(REPLAY_LIMITS.MAX_RAW_BYTES + 1)),
      /replay binary exceeds 4000000 bytes/,
    );
    for (const length of [0, 4, 35]) {
      expectSyncReject(
        () => decodeReplayBinary(valid.slice(0, length)),
        /truncated replay header/,
      );
    }
    for (let i = 0; i < 4; i += 1) {
      const bad = valid.slice();
      bad[i] ^= 0x01;
      expectSyncReject(() => decodeReplayBinary(bad), /bad magic/);
    }

    const badVersion = valid.slice();
    badVersion[4] = 2;
    expectSyncReject(
      () => decodeReplayBinary(badVersion),
      /unsupported replay format version 2/,
    );

    const badCodec = valid.slice();
    badCodec[5] = 1;
    expectSyncReject(
      () => decodeReplayBinary(badCodec),
      /gzip replay payload must be decompressed/,
    );

    const badFlags = valid.slice();
    badFlags[7] = 0xff;
    expectSyncReject(
      () => decodeReplayBinary(badFlags),
      /unsupported replay flags 255/,
    );

    const badPreset = valid.slice();
    badPreset[6] = 12;
    expectSyncReject(
      () => decodeReplayBinary(badPreset),
      /presetId out of range: 12/,
    );

    const badEndTick = valid.slice();
    new DataView(
      badEndTick.buffer,
      badEndTick.byteOffset,
      badEndTick.byteLength,
    ).setUint32(16, REPLAY_LIMITS.MAX_TICKS + 1, true);
    expectSyncReject(
      () => decodeReplayBinary(badEndTick),
      /endTick out of range: 1000001/,
    );

    const tooMany = valid.slice();
    new DataView(
      tooMany.buffer,
      tooMany.byteOffset,
      tooMany.byteLength,
    ).setUint32(32, REPLAY_LIMITS.MAX_COMMANDS + 1, true);
    expectSyncReject(
      () => decodeReplayBinary(tooMany),
      /too many commands: 100001 > 100000/,
    );
  });

  test("rejects unknown opcode, truncation at every byte, and trailing bytes", () => {
    const unknownOpcode = craftBinary(
      (writer) => {
        writer.writeUvarint(0);
        writer.writeU8(0x7f);
      },
      { commandCount: 1, endTick: 0 },
    );
    expectSyncReject(
      () => decodeReplayBinary(unknownOpcode),
      /unknown command opcode 0x7f at command 0/,
    );

    for (let length = 36; length < valid.length; length += 1) {
      expectSyncReject(
        () => decodeReplayBinary(valid.slice(0, length)),
        /truncated replay/,
      );
    }

    const trailing = new Uint8Array(valid.length + 1);
    trailing.set(valid);
    trailing[valid.length] = 0x00;
    expectSyncReject(() => decodeReplayBinary(trailing), /trailing byte/);
  });

  test("rejects crafted invalid brush, param, preset, and uvarint fields", () => {
    const brushPayload =
      (radius: number, mat: number, mode: number) =>
      (writer: ByteWriter): void => {
        writer.writeUvarint(0);
        writer.writeU8(OP_BRUSH);
        writer.writeSvarint(0);
        writer.writeSvarint(0);
        writer.writeSvarint(0);
        writer.writeSvarint(0);
        writer.writeUvarint(radius);
        writer.writeU8(mat);
        writer.writeU8(mode);
      };

    const radiusZero = craftBinary(brushPayload(0, 0, 0), {
      commandCount: 1,
      endTick: 0,
    });
    expectSyncReject(
      () => decodeReplayBinary(radiusZero),
      /command 0 radius out of range \[1, 64\]: 0/,
    );

    const radius65 = craftBinary(brushPayload(65, 0, 0), {
      commandCount: 1,
      endTick: 0,
    });
    expectSyncReject(
      () => decodeReplayBinary(radius65),
      /command 0 radius out of range \[1, 64\]: 65/,
    );

    const mat121 = craftBinary(brushPayload(5, 121, 0), {
      commandCount: 1,
      endTick: 0,
    });
    expectSyncReject(
      () => decodeReplayBinary(mat121),
      /command 0 mat out of range: 121/,
    );

    const mode8 = craftBinary(brushPayload(5, 0, 8), {
      commandCount: 1,
      endTick: 0,
    });
    expectSyncReject(
      () => decodeReplayBinary(mode8),
      /command 0 mode out of range: 8/,
    );

    const paramId3 = craftBinary(
      (writer) => {
        writer.writeUvarint(0);
        writer.writeU8(OP_PARAM);
        writer.writeU8(3);
        writer.writeSvarint(0);
      },
      { commandCount: 1, endTick: 0 },
    );
    expectSyncReject(
      () => decodeReplayBinary(paramId3),
      /command 0 paramId out of range: 3/,
    );

    const presetId12 = craftBinary(
      (writer) => {
        writer.writeUvarint(0);
        writer.writeU8(OP_PRESET);
        writer.writeU8(12);
      },
      { commandCount: 1, endTick: 0 },
    );
    expectSyncReject(
      () => decodeReplayBinary(presetId12),
      /command 0 presetId out of range: 12/,
    );

    const overflowFiveBytes = craftBinary(
      (writer) => {
        writer.writeBytes(Uint8Array.from([0x80, 0x80, 0x80, 0x80, 0x10]));
      },
      { commandCount: 1, endTick: 10 },
    );
    expectSyncReject(
      () => decodeReplayBinary(overflowFiveBytes),
      /overflows uint32|exceeds 5 bytes/,
    );

    const overflowSixBytes = craftBinary(
      (writer) => {
        writer.writeBytes(
          Uint8Array.from([0x80, 0x80, 0x80, 0x80, 0x80, 0x00]),
        );
      },
      { commandCount: 1, endTick: 10 },
    );
    expectSyncReject(
      () => decodeReplayBinary(overflowSixBytes),
      /overflows uint32|exceeds 5 bytes/,
    );

    const tickSumExceeds = craftBinary(
      (writer) => {
        writer.writeUvarint(2);
        writer.writeU8(OP_CLEAR);
        writer.writeUvarint(2);
        writer.writeU8(OP_CLEAR);
      },
      { commandCount: 2, endTick: 3 },
    );
    expectSyncReject(
      () => decodeReplayBinary(tickSumExceeds),
      /command 1 tick 4 exceeds endTick 3/,
    );

    const deltaOutOfRange = craftBinary(
      (writer) => {
        writer.writeUvarint(REPLAY_LIMITS.MAX_TICKS + 1);
        writer.writeU8(OP_CLEAR);
      },
      { commandCount: 1, endTick: 0 },
    );
    expectSyncReject(
      () => decodeReplayBinary(deltaOutOfRange),
      /command 0 deltaTick out of range: 1000001/,
    );
  });

  test("500-case deterministic fuzz loop never crashes or hangs", () => {
    const rand = lcg(0x12345678);
    const randInt = (min: number, max: number): number =>
      min + (rand() % (max - min + 1));

    for (let caseIndex = 0; caseIndex < 500; caseIndex += 1) {
      const endTick = randInt(0, 500);
      const eventCount = randInt(0, 20);
      const ticks: number[] = [];
      for (let i = 0; i < eventCount; i += 1) {
        ticks.push(randInt(0, endTick));
      }
      ticks.sort((a, b) => a - b);
      const events: ReplayEvent[] = ticks.map((tick) => {
        const kind = randInt(0, 3);
        if (kind === 0) {
          return {
            type: "brush",
            tick,
            x0: randInt(-32768, 32767),
            y0: randInt(-32768, 32767),
            x1: randInt(-32768, 32767),
            y1: randInt(-32768, 32767),
            radius: randInt(1, 24),
            mat: randInt(0, 120),
            mode: randInt(0, 7),
          };
        }
        if (kind === 1) {
          const paramId = randInt(0, 2) as 0 | 1 | 2;
          return {
            type: "param",
            tick,
            paramId,
            value: randInt(-1000000, 1000000),
          };
        }
        if (kind === 2) {
          return { type: "preset", tick, presetId: randInt(0, 11) };
        }
        return { type: "clear", tick };
      });
      const recording = makeRecording({
        presetId: randInt(0, 11),
        seed: randInt(0, 0xffffff),
        endTick,
        ambientDk: randInt(0, 65535),
        sun: randInt(0, 65535),
        gravityY: randInt(-100000, 100000),
        events,
      });
      const bytes = encodeReplayBinary(recording);
      const mutation = randInt(0, 4);
      let mutated: Uint8Array;
      if (mutation === 0) {
        mutated = bytes.slice();
        const flips = randInt(1, 3);
        for (let i = 0; i < flips; i += 1) {
          const index = randInt(0, mutated.length - 1);
          mutated[index] ^= randInt(1, 255);
        }
      } else if (mutation === 1) {
        mutated = bytes.slice(0, randInt(0, bytes.length - 1));
      } else if (mutation === 2) {
        const extra = randInt(1, 5);
        mutated = new Uint8Array(bytes.length + extra);
        mutated.set(bytes);
        for (let i = 0; i < extra; i += 1) {
          mutated[bytes.length + i] = randInt(0, 255);
        }
      } else if (mutation === 3) {
        const start = randInt(0, bytes.length - 1);
        const deleteLength = randInt(1, Math.min(5, bytes.length - start));
        mutated = new Uint8Array(bytes.length - deleteLength);
        mutated.set(bytes.subarray(0, start));
        mutated.set(bytes.subarray(start + deleteLength), start);
      } else {
        mutated = bytes;
      }

      let result: ReplayRecording | null = null;
      let thrown: unknown;
      try {
        result = decodeReplayBinary(mutated);
      } catch (err) {
        thrown = err;
      }
      if (thrown !== undefined) {
        expect(thrown, `case ${caseIndex}`).toBeInstanceOf(Error);
        expect(
          (thrown as Error).message.startsWith("alch: "),
          `case ${caseIndex}`,
        ).toBe(true);
      } else {
        expect(result, `case ${caseIndex}`).not.toBeNull();
        const decoded = result as ReplayRecording;
        expect(decoded.version, `case ${caseIndex}`).toBe(1);
        expect(Array.isArray(decoded.events), `case ${caseIndex}`).toBe(true);
        expect(decoded.seed, `case ${caseIndex}`).toBeGreaterThanOrEqual(0);
        expect(Number.isInteger(decoded.seed), `case ${caseIndex}`).toBe(true);
        expect(decoded.presetId, `case ${caseIndex}`).toBeGreaterThanOrEqual(0);
        expect(decoded.presetId, `case ${caseIndex}`).toBeLessThanOrEqual(11);
        expect(decoded.endTick, `case ${caseIndex}`).toBeGreaterThanOrEqual(0);
        expect(decoded.endTick, `case ${caseIndex}`).toBeLessThanOrEqual(
          REPLAY_LIMITS.MAX_TICKS,
        );
        let previousTick = 0;
        for (const event of decoded.events) {
          expect(event.tick, `case ${caseIndex}`).toBeGreaterThanOrEqual(
            previousTick,
          );
          expect(event.tick, `case ${caseIndex}`).toBeLessThanOrEqual(
            decoded.endTick,
          );
          previousTick = event.tick;
          if (event.type === "brush") {
            expect(event.radius, `case ${caseIndex}`).toBeGreaterThanOrEqual(1);
            expect(event.radius, `case ${caseIndex}`).toBeLessThanOrEqual(64);
            expect(event.mat, `case ${caseIndex}`).toBeGreaterThanOrEqual(0);
            expect(event.mat, `case ${caseIndex}`).toBeLessThanOrEqual(120);
            expect(event.mode, `case ${caseIndex}`).toBeGreaterThanOrEqual(0);
            expect(event.mode, `case ${caseIndex}`).toBeLessThanOrEqual(7);
          } else if (event.type === "param") {
            expect(event.paramId, `case ${caseIndex}`).toBeGreaterThanOrEqual(
              0,
            );
            expect(event.paramId, `case ${caseIndex}`).toBeLessThanOrEqual(2);
          } else if (event.type === "preset") {
            expect(event.presetId, `case ${caseIndex}`).toBeGreaterThanOrEqual(
              0,
            );
            expect(event.presetId, `case ${caseIndex}`).toBeLessThanOrEqual(11);
          }
        }
        if (mutation === 4) {
          expect(decoded, `case ${caseIndex}`).toEqual(recording);
        }
      }
    }
  });
});

describe("ReplayRunner", () => {
  test("reset() initializes target in exact order", () => {
    const { target, calls } = makeTarget();
    const runner = new ReplayRunner(
      makeRecording({
        presetId: 5,
        seed: 123456,
        endTick: 20,
        ambientDk: 3100,
        sun: 75,
        gravityY: -9,
      }),
      target,
    );
    expect(runner.getTick()).toBe(0);
    expect(runner.isStarted()).toBe(false);
    expect(runner.isDone()).toBe(false);
    runner.reset();
    expect(calls).toEqual([
      ["init", 123456, 5],
      ["setAmbientTemp", 3100],
      ["setSunIntensity", 75],
      ["setGravity", -9],
    ]);
    expect(runner.getTick()).toBe(0);
    expect(runner.isStarted()).toBe(true);
    expect(runner.isDone()).toBe(false);
  });

  test("stepOne applies events in exact tick order before stepping", () => {
    const recording = makeRecording({
      presetId: 2,
      seed: 987,
      endTick: 6,
      ambientDk: 3000,
      sun: 40,
      gravityY: 3,
      events: [
        {
          type: "brush",
          tick: 0,
          x0: 10,
          y0: 20,
          x1: 30,
          y1: 40,
          radius: 5,
          mat: 12,
          mode: 3,
        },
        { type: "clear", tick: 0 },
        { type: "param", tick: 2, paramId: 0, value: 100 },
        { type: "param", tick: 2, paramId: 1, value: 200 },
        { type: "param", tick: 2, paramId: 2, value: -300 },
        { type: "preset", tick: 4, presetId: 9 },
        { type: "clear", tick: 4 },
      ],
    });
    const { target, calls } = makeTarget();
    const runner = new ReplayRunner(recording, target);

    expect(runner.stepOne()).toBe(true);
    expect(runner.getTick()).toBe(1);
    expect(calls).toEqual([
      ["init", 987, 2],
      ["setAmbientTemp", 3000],
      ["setSunIntensity", 40],
      ["setGravity", 3],
      ["brush", 10, 20, 30, 40, 5, 12, 3],
      ["clearVessel"],
      ["step"],
    ]);
    expect(runner.getProgress().eventIndex).toBe(2);

    expect(runner.stepOne()).toBe(true);
    expect(runner.getTick()).toBe(2);
    expect(calls[calls.length - 1]).toEqual(["step"]);
    expect(runner.getProgress().eventIndex).toBe(2);

    expect(runner.stepOne()).toBe(true);
    expect(runner.getTick()).toBe(3);
    expect(calls.slice(-4)).toEqual([
      ["setAmbientTemp", 100],
      ["setSunIntensity", 200],
      ["setGravity", -300],
      ["step"],
    ]);

    expect(runner.stepOne()).toBe(true);
    expect(runner.getTick()).toBe(4);
    expect(calls[calls.length - 1]).toEqual(["step"]);

    expect(runner.stepOne()).toBe(true);
    expect(runner.getTick()).toBe(5);
    expect(calls.slice(-3)).toEqual([
      ["loadPreset", 9, 987],
      ["clearVessel"],
      ["step"],
    ]);

    expect(runner.stepOne()).toBe(true);
    expect(runner.getTick()).toBe(6);
    expect(runner.stepOne()).toBe(false);
    expect(runner.isDone()).toBe(true);
    const callsAtDone = calls.length;
    expect(runner.stepOne()).toBe(false);
    expect(runner.stepOne()).toBe(false);
    expect(calls.length).toBe(callsAtDone);
    expect(runner.getProgress()).toEqual({
      tick: 6,
      endTick: 6,
      eventIndex: 7,
      eventCount: 7,
      fraction: 1,
      done: true,
      started: true,
    });
  });

  test("constructor rejects invalid event ticks", () => {
    const { target } = makeTarget();
    expect(
      () =>
        new ReplayRunner(
          makeRecording({
            endTick: 10,
            events: [
              { type: "clear", tick: 3 },
              { type: "clear", tick: 2 },
            ],
          }),
          target,
        ),
    ).toThrow(/^alch: replay events must be non-decreasing$/);
    expect(
      () =>
        new ReplayRunner(
          makeRecording({
            endTick: 5,
            events: [{ type: "clear", tick: 6 }],
          }),
          target,
        ),
    ).toThrow(/^alch: replay events must be non-decreasing$/);
    expect(
      () =>
        new ReplayRunner(
          makeRecording({
            endTick: 5,
            events: [{ type: "clear", tick: Number.NaN }],
          }),
          target,
        ),
    ).toThrow(/^alch: replay events must be non-decreasing$/);
    expect(
      () =>
        new ReplayRunner(
          makeRecording({
            endTick: 5,
            events: [{ type: "clear", tick: Number.POSITIVE_INFINITY }],
          }),
          target,
        ),
    ).toThrow(/^alch: replay events must be non-decreasing$/);
    expect(
      () =>
        new ReplayRunner(
          makeRecording({
            endTick: 5,
            events: [
              { type: "clear", tick: 2 },
              { type: "clear", tick: 2 },
              { type: "clear", tick: 5 },
            ],
          }),
          target,
        ),
    ).not.toThrow();
  });

  test("end behavior and progress reporting", () => {
    const { target, calls } = makeTarget();
    const runner = new ReplayRunner(
      makeRecording({
        presetId: 1,
        seed: 2,
        endTick: 3,
        events: [{ type: "clear", tick: 0 }],
      }),
      target,
    );
    expect(runner.getProgress()).toEqual({
      tick: 0,
      endTick: 3,
      eventIndex: 0,
      eventCount: 1,
      fraction: 0,
      done: false,
      started: false,
    });
    expect(runner.stepOne()).toBe(true);
    expect(runner.stepOne()).toBe(true);
    expect(runner.getProgress().fraction).toBeCloseTo(2 / 3);
    expect(runner.stepOne()).toBe(true);
    expect(runner.getTick()).toBe(3);
    expect(runner.isDone()).toBe(false);
    expect(runner.stepOne()).toBe(false);
    expect(runner.isDone()).toBe(true);
    expect(runner.stepOne()).toBe(false);
    expect(runner.getProgress()).toEqual({
      tick: 3,
      endTick: 3,
      eventIndex: 1,
      eventCount: 1,
      fraction: 1,
      done: true,
      started: true,
    });
    expect(callsNamed(calls, "step")).toHaveLength(3);
    expect(callsNamed(calls, "clearVessel")).toHaveLength(1);

    const zeroTarget = makeTarget();
    const zeroRunner = new ReplayRunner(
      makeRecording({
        endTick: 0,
        events: [{ type: "clear", tick: 0 }],
      }),
      zeroTarget.target,
    );
    expect(zeroRunner.getProgress().fraction).toBe(1);
    expect(zeroRunner.stepOne()).toBe(false);
    expect(zeroRunner.isDone()).toBe(true);
    expect(zeroRunner.getProgress()).toMatchObject({
      tick: 0,
      endTick: 0,
      eventIndex: 1,
      eventCount: 1,
      fraction: 1,
      done: true,
      started: true,
    });
    expect(callsNamed(zeroTarget.calls, "clearVessel")).toHaveLength(1);
    expect(callsNamed(zeroTarget.calls, "step")).toHaveLength(0);
  });

  test("seekTo fast-forwards to exact tick with events <= target applied", async () => {
    const recording = makeRecording({
      seed: 11,
      endTick: 120,
      events: [
        { type: "clear", tick: 0 },
        { type: "clear", tick: 40 },
        { type: "clear", tick: 80 },
        { type: "clear", tick: 120 },
      ],
    });
    const { target, calls } = makeTarget();
    const runner = new ReplayRunner(recording, target);
    await runner.seekTo(80);
    expect(runner.getTick()).toBe(80);
    expect(runner.isDone()).toBe(false);
    expect(runner.isStarted()).toBe(true);
    expect(runner.getProgress()).toMatchObject({
      tick: 80,
      endTick: 120,
      eventIndex: 3,
      eventCount: 4,
      fraction: 80 / 120,
      done: false,
      started: true,
    });
    expect(callsNamed(calls, "step")).toHaveLength(80);
    expect(callsNamed(calls, "clearVessel")).toHaveLength(3);

    await runner.seekTo(120);
    expect(runner.getTick()).toBe(120);
    expect(runner.isDone()).toBe(true);
    expect(runner.getProgress().eventIndex).toBe(4);
    expect(callsNamed(calls, "step")).toHaveLength(120);
    expect(callsNamed(calls, "clearVessel")).toHaveLength(4);

    const fresh = makeTarget();
    const freshRunner = new ReplayRunner(
      makeRecording({
        endTick: 20,
        events: [{ type: "clear", tick: 0 }],
      }),
      fresh.target,
    );
    await freshRunner.seekTo(0);
    expect(freshRunner.getTick()).toBe(0);
    expect(freshRunner.getProgress().eventIndex).toBe(1);
    expect(freshRunner.isStarted()).toBe(true);
    expect(callsNamed(fresh.calls, "clearVessel")).toHaveLength(1);
    expect(callsNamed(fresh.calls, "step")).toHaveLength(0);
  });

  test("seekTo clamps and floors targets", async () => {
    const build = () => {
      const { target, calls } = makeTarget();
      const runner = new ReplayRunner(
        makeRecording({ endTick: 10, events: [] }),
        target,
      );
      return { runner, calls };
    };

    const negative = build();
    await negative.runner.seekTo(-5);
    expect(negative.runner.getTick()).toBe(0);
    expect(callsNamed(negative.calls, "step")).toHaveLength(0);

    const nan = build();
    await nan.runner.seekTo(Number.NaN);
    expect(nan.runner.getTick()).toBe(0);
    expect(callsNamed(nan.calls, "step")).toHaveLength(0);

    const fractional = build();
    await fractional.runner.seekTo(3.9);
    expect(fractional.runner.getTick()).toBe(3);
    expect(callsNamed(fractional.calls, "step")).toHaveLength(3);
    expect(fractional.runner.isDone()).toBe(false);

    const pastEnd = build();
    await pastEnd.runner.seekTo(999);
    expect(pastEnd.runner.getTick()).toBe(10);
    expect(callsNamed(pastEnd.calls, "step")).toHaveLength(10);
    expect(pastEnd.runner.isDone()).toBe(true);
    expect(pastEnd.runner.getProgress().fraction).toBe(1);
  });

  test("seekTo backward seek resets and replays events up to target", async () => {
    const recording = makeRecording({
      seed: 55,
      endTick: 20,
      events: [
        { type: "preset", tick: 0, presetId: 1 },
        { type: "preset", tick: 2, presetId: 2 },
        { type: "preset", tick: 5, presetId: 3 },
      ],
    });
    const { target, calls } = makeTarget();
    const runner = new ReplayRunner(recording, target);
    await runner.seekTo(10);
    expect(runner.getTick()).toBe(10);
    expect(runner.getProgress().eventIndex).toBe(3);
    expect(callsNamed(calls, "init")).toHaveLength(1);
    expect(callsNamed(calls, "loadPreset")).toEqual([
      ["loadPreset", 1, 55],
      ["loadPreset", 2, 55],
      ["loadPreset", 3, 55],
    ]);

    await runner.seekTo(3);
    expect(runner.getTick()).toBe(3);
    expect(runner.getProgress().eventIndex).toBe(2);
    expect(runner.isDone()).toBe(false);
    expect(callsNamed(calls, "init")).toHaveLength(2);
    expect(callsNamed(calls, "loadPreset")).toEqual([
      ["loadPreset", 1, 55],
      ["loadPreset", 2, 55],
      ["loadPreset", 3, 55],
      ["loadPreset", 1, 55],
      ["loadPreset", 2, 55],
    ]);
    expect(callsNamed(calls, "setAmbientTemp")).toHaveLength(2);
  });

  test("seekTo same tick drains newly relevant events without stepping", async () => {
    const recording = makeRecording({
      seed: 8,
      endTick: 5,
      events: [{ type: "preset", tick: 2, presetId: 7 }],
    });
    const { target, calls } = makeTarget();
    const runner = new ReplayRunner(recording, target);
    expect(runner.stepOne()).toBe(true);
    expect(runner.stepOne()).toBe(true);
    expect(runner.getTick()).toBe(2);
    expect(runner.getProgress().eventIndex).toBe(0);
    const stepsBefore = callsNamed(calls, "step").length;
    await runner.seekTo(2);
    expect(runner.getTick()).toBe(2);
    expect(runner.getProgress().eventIndex).toBe(1);
    expect(callsNamed(calls, "step")).toHaveLength(stepsBefore);
    expect(callsNamed(calls, "loadPreset")).toEqual([["loadPreset", 7, 8]]);
    expect(callsNamed(calls, "init")).toHaveLength(1);
  });

  test("seekTo rejects immediately when the signal is pre-aborted", async () => {
    const { target, calls } = makeTarget();
    const runner = new ReplayRunner(
      makeRecording({
        endTick: 50,
        events: [{ type: "clear", tick: 0 }],
      }),
      target,
    );
    const controller = new AbortController();
    controller.abort();
    await expect(runner.seekTo(25, controller.signal)).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(calls).toEqual([]);
    expect(runner.getTick()).toBe(0);
    expect(runner.isStarted()).toBe(false);
  });

  test("seekTo aborts mid-seek and can resume without the aborted signal", async () => {
    const controller = new AbortController();
    let stepCount = 0;
    const target: ReplayTarget = {
      init() {},
      step() {
        stepCount += 1;
        if (stepCount === 100) {
          controller.abort();
        }
      },
      brush() {},
      setAmbientTemp() {},
      setSunIntensity() {},
      setGravity() {},
      loadPreset() {},
      clearVessel() {},
    };
    const runner = new ReplayRunner(
      makeRecording({ endTick: 200000, events: [] }),
      target,
    );
    await expect(
      runner.seekTo(150000, controller.signal),
    ).rejects.toMatchObject({
      name: "AbortError",
      message: "replay seek aborted",
    });
    const abortedTick = runner.getTick();
    expect(abortedTick).toBe(104);
    expect(stepCount).toBe(104);
    expect(runner.isDone()).toBe(false);

    await runner.seekTo(150000);
    expect(runner.getTick()).toBe(150000);
    expect(runner.isDone()).toBe(false);
    expect(stepCount).toBe(150000);

    await runner.seekTo(200000);
    expect(runner.getTick()).toBe(200000);
    expect(runner.isDone()).toBe(true);
    expect(stepCount).toBe(200000);
  });
});

describe("ReplayRunner isolation and replayRecordingAtTick", () => {
  function cloneRecording(recording: ReplayRecording): ReplayRecording {
    return JSON.parse(JSON.stringify(recording)) as ReplayRecording;
  }

  function isolationRecording(): ReplayRecording {
    return makeRecording({
      presetId: 4,
      seed: 777,
      endTick: 6,
      ambientDk: 3100,
      sun: 65,
      gravityY: -9,
      events: [
        {
          type: "brush",
          tick: 0,
          x0: 10,
          y0: 20,
          x1: 30,
          y1: 40,
          radius: 5,
          mat: 12,
          mode: 3,
        },
        { type: "param", tick: 2, paramId: 0, value: 120 },
        { type: "preset", tick: 4, presetId: 2 },
        { type: "clear", tick: 6 },
      ],
    });
  }

  function truncationRecording(): ReplayRecording {
    return makeRecording({
      presetId: 6,
      seed: 777,
      endTick: 100,
      ambientDk: 3100,
      sun: 65,
      gravityY: -9,
      events: [
        { type: "clear", tick: 0 },
        { type: "param", tick: 5, paramId: 0, value: 2000 },
        {
          type: "brush",
          tick: 10,
          x0: 10,
          y0: 20,
          x1: 30,
          y1: 40,
          radius: 5,
          mat: 12,
          mode: 3,
        },
        { type: "preset", tick: 100, presetId: 8 },
      ],
    });
  }

  test("constructor deep-clones the recording against caller mutations", async () => {
    const recording = isolationRecording();
    const original = cloneRecording(recording);
    const { target, calls } = makeTarget();
    const runner = new ReplayRunner(recording, target);

    // Mutate caller-owned header fields, events, and event list after construction.
    recording.presetId = 11;
    recording.seed = 1;
    recording.endTick = 99;
    recording.ambientDk = 0;
    recording.sun = 0;
    recording.gravityY = 5;
    const brush = recording.events[0];
    if (brush?.type === "brush") {
      brush.x0 = 999;
      brush.radius = 24;
      brush.mat = 0;
    }
    const param = recording.events[1];
    if (param?.type === "param") {
      param.value = -5;
    }
    const preset = recording.events[2];
    if (preset?.type === "preset") {
      preset.presetId = 11;
    }
    recording.events.push({ type: "clear", tick: 8 });
    const mutatedByCaller = cloneRecording(recording);

    expect(runner.getRecording()).toEqual(original);

    const headerCalls: unknown[][] = [
      ["init", 777, 4],
      ["setAmbientTemp", 3100],
      ["setSunIntensity", 65],
      ["setGravity", -9],
    ];
    runner.reset();
    expect(calls).toEqual(headerCalls);

    for (let i = 0; i < 6; i += 1) {
      expect(runner.stepOne()).toBe(true);
    }
    expect(runner.getTick()).toBe(6);
    expect(runner.isDone()).toBe(false);
    expect(runner.stepOne()).toBe(false);
    expect(runner.isDone()).toBe(true);
    expect(calls).toEqual([
      ...headerCalls,
      ["brush", 10, 20, 30, 40, 5, 12, 3],
      ["step"],
      ["step"],
      ["setAmbientTemp", 120],
      ["step"],
      ["step"],
      ["loadPreset", 2, 777],
      ["step"],
      ["step"],
      ["clearVessel"],
    ]);

    const beforeSeek = calls.length;
    await runner.seekTo(2);
    expect(runner.getTick()).toBe(2);
    expect(runner.isDone()).toBe(false);
    expect(calls.slice(beforeSeek)).toEqual([
      ...headerCalls,
      ["brush", 10, 20, 30, 40, 5, 12, 3],
      ["step"],
      ["step"],
      ["setAmbientTemp", 120],
    ]);

    expect(runner.getRecording()).toEqual(original);
    expect(recording).toEqual(mutatedByCaller);
  });

  test("getRecording returns a fresh deep copy every call", () => {
    const recording = isolationRecording();
    const { target } = makeTarget();
    const runner = new ReplayRunner(recording, target);
    const original = cloneRecording(recording);

    const first = runner.getRecording();
    const expected = cloneRecording(first);
    expect(first).toEqual(original);
    expect(first).not.toBe(original);
    expect(first).not.toBe(recording);
    expect(first.events).not.toBe(recording.events);
    expect(first.events[0]).not.toBe(recording.events[0]);

    first.presetId = 0;
    first.seed = 0;
    first.endTick = 0;
    first.ambientDk = 1;
    first.sun = 2;
    first.gravityY = 3;
    const firstBrush = first.events[0];
    if (firstBrush?.type === "brush") {
      firstBrush.x0 = -123;
      firstBrush.mat = 0;
    }
    first.events.push({ type: "clear", tick: 0 });

    const second = runner.getRecording();
    expect(second).toEqual(expected);
    expect(second).not.toBe(first);
    expect(second.events).not.toBe(first.events);
    expect(second.events[0]).not.toBe(first.events[0]);
    expect(second.events[0]).not.toBe(expected.events[0]);

    // Mutating the returned copy does not affect runner playback either.
    const { target: freshTarget, calls } = makeTarget();
    const freshRunner = new ReplayRunner(second, freshTarget);
    const returned = freshRunner.getRecording();
    returned.presetId = 1;
    returned.events.pop();
    expect(freshRunner.getRecording()).toEqual(expected);
    freshRunner.reset();
    expect(calls).toEqual([
      ["init", 777, 4],
      ["setAmbientTemp", 3100],
      ["setSunIntensity", 65],
      ["setGravity", -9],
    ]);
  });

  test("replayRecordingAtTick truncates, clamps, and preserves the header", () => {
    const recording = truncationRecording();
    const original = cloneRecording(recording);
    const header = {
      version: 1,
      presetId: 6,
      seed: 777,
      ambientDk: 3100,
      sun: 65,
      gravityY: -9,
    };
    const clearEvent = { type: "clear" as const, tick: 0 };
    const paramEvent = {
      type: "param" as const,
      tick: 5,
      paramId: 0 as const,
      value: 2000,
    };
    const brushEvent = {
      type: "brush" as const,
      tick: 10,
      x0: 10,
      y0: 20,
      x1: 30,
      y1: 40,
      radius: 5,
      mat: 12,
      mode: 3,
    };
    const presetEvent = {
      type: "preset" as const,
      tick: 100,
      presetId: 8,
    };

    const atZero = replayRecordingAtTick(recording, 0);
    expect(atZero).toEqual({
      ...header,
      endTick: 0,
      events: [clearEvent],
    });
    expect(atZero.presetId).toBe(6);
    expect(atZero.seed).toBe(777);
    expect(atZero.ambientDk).toBe(3100);
    expect(atZero.sun).toBe(65);
    expect(atZero.gravityY).toBe(-9);

    const atTen = replayRecordingAtTick(recording, 10);
    expect(atTen).toEqual({
      ...header,
      endTick: 10,
      events: [clearEvent, paramEvent, brushEvent],
    });
    expect(atTen.events.map((event) => event.tick)).toEqual([0, 5, 10]);

    const atFractional = replayRecordingAtTick(recording, 10.9);
    expect(atFractional).toEqual(atTen);

    const atPastEnd = replayRecordingAtTick(recording, 150);
    expect(atPastEnd).toEqual({
      ...header,
      endTick: 100,
      events: [clearEvent, paramEvent, brushEvent, presetEvent],
    });
    expect(atPastEnd.events.map((event) => event.tick)).toEqual([
      0, 5, 10, 100,
    ]);

    const atNegative = replayRecordingAtTick(recording, -5);
    expect(atNegative).toEqual({
      ...header,
      endTick: 0,
      events: [clearEvent],
    });

    const longRecording = makeRecording({
      endTick: REPLAY_LIMITS.MAX_TICKS,
      events: [{ type: "clear", tick: 5 }],
    });
    const atOverflow = replayRecordingAtTick(
      longRecording,
      REPLAY_LIMITS.MAX_TICKS + 123,
    );
    expect(atOverflow.endTick).toBe(REPLAY_LIMITS.MAX_TICKS);
    expect(atOverflow.events).toEqual([{ type: "clear", tick: 5 }]);

    for (const badTick of [
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
    ]) {
      const error = expectSyncReject(
        () => replayRecordingAtTick(recording, badTick),
        /^alch: tick must be finite$/,
      );
      expect(error).toBeInstanceOf(TypeError);
    }

    expect(recording).toEqual(original);
    expect(validateReplayRecording(atTen)).toEqual(atTen);
  });

  test("replayRecordingAtTick returns fresh objects and rejects invalid input", () => {
    const recording = truncationRecording();
    const original = cloneRecording(recording);
    const truncated = replayRecordingAtTick(recording, 10);
    const expected = cloneRecording(truncated);

    expect(truncated).not.toBe(recording);
    expect(truncated.events).not.toBe(recording.events);
    expect(truncated.events[0]).not.toBe(recording.events[0]);
    expect(
      recording.events.some((event) => truncated.events.includes(event)),
    ).toBe(false);

    truncated.presetId = 11;
    truncated.events[1].tick = 55;
    truncated.events.push({ type: "clear", tick: 10 });
    expect(recording).toEqual(original);
    expect(replayRecordingAtTick(recording, 10)).toEqual(expected);

    expectSyncReject(() => replayRecordingAtTick(truncated, 10), /^alch: /);

    const decreasing = makeRecording({
      endTick: 10,
      events: [
        { type: "clear", tick: 5 },
        { type: "clear", tick: 3 },
      ],
    });
    expect(() => validateReplayRecording(decreasing)).toThrow(/^alch: /);
    expectSyncReject(
      () => replayRecordingAtTick(decreasing, 5),
      /replay event ticks must be non-decreasing/,
    );

    const tooLate = makeRecording({
      endTick: 10,
      events: [{ type: "clear", tick: 11 }],
    });
    expect(() => validateReplayRecording(tooLate)).toThrow(/^alch: /);
    expectSyncReject(() => replayRecordingAtTick(tooLate, 5), /^alch: /);
  });

  test("getRecordingAt delegates to replayRecordingAtTick without aliasing", () => {
    const recording = truncationRecording();
    const original = cloneRecording(recording);
    const { target } = makeTarget();
    const runner = new ReplayRunner(recording, target);

    const atTen = runner.getRecordingAt(10);
    expect(atTen).toEqual(replayRecordingAtTick(recording, 10));
    const expectedAtTen = cloneRecording(atTen);
    expect(atTen.events[0]).not.toBe(recording.events[0]);

    atTen.endTick = 0;
    atTen.presetId = 11;
    atTen.events.pop();
    atTen.events[0].tick = 77;
    expect(runner.getRecordingAt(10)).toEqual(expectedAtTen);
    expect(runner.getRecording()).toEqual(original);
    expect(runner.getRecordingAt(150)).toEqual(
      replayRecordingAtTick(recording, 150),
    );
    expect(runner.getRecordingAt(-5)).toEqual(
      replayRecordingAtTick(recording, -5),
    );

    expectSyncReject(
      () => runner.getRecordingAt(Number.NaN),
      /^alch: tick must be finite$/,
    );
    expect(recording).toEqual(original);
  });

  test("independent runners and repeated resets are deterministic", async () => {
    const recording = makeRecording({
      presetId: 5,
      seed: 42,
      endTick: 12,
      ambientDk: 3000,
      sun: 40,
      gravityY: 6,
      events: [
        { type: "clear", tick: 0 },
        {
          type: "brush",
          tick: 3,
          x0: 1,
          y0: 2,
          x1: 3,
          y1: 4,
          radius: 2,
          mat: 5,
          mode: 1,
        },
        { type: "param", tick: 3, paramId: 1, value: 300 },
        { type: "preset", tick: 7, presetId: 9 },
        { type: "param", tick: 10, paramId: 2, value: -25 },
        { type: "clear", tick: 12 },
      ],
    });
    const original = cloneRecording(recording);
    const first = makeTarget();
    const second = makeTarget();
    const firstRunner = new ReplayRunner(recording, first.target);
    const secondRunner = new ReplayRunner(
      firstRunner.getRecording(),
      second.target,
    );

    for (let i = 0; i < 5; i += 1) {
      expect(firstRunner.stepOne()).toBe(true);
      expect(secondRunner.stepOne()).toBe(true);
      expect(firstRunner.getProgress()).toEqual(secondRunner.getProgress());
    }
    expect(first.calls).toEqual(second.calls);
    expect(firstRunner.getTick()).toBe(5);

    await firstRunner.seekTo(9);
    await secondRunner.seekTo(9);
    expect(first.calls).toEqual(second.calls);
    expect(firstRunner.getProgress()).toEqual(secondRunner.getProgress());
    expect(firstRunner.getProgress()).toMatchObject({
      tick: 9,
      endTick: 12,
      eventIndex: 4,
      eventCount: 6,
      done: false,
      started: true,
    });
    const fullRunCalls = first.calls.slice();

    firstRunner.reset();
    secondRunner.reset();
    expect(firstRunner.getProgress()).toEqual(secondRunner.getProgress());
    for (let i = 0; i < 5; i += 1) {
      expect(firstRunner.stepOne()).toBe(true);
      expect(secondRunner.stepOne()).toBe(true);
      expect(firstRunner.getProgress()).toEqual(secondRunner.getProgress());
    }
    await firstRunner.seekTo(9);
    await secondRunner.seekTo(9);
    expect(first.calls).toEqual([...fullRunCalls, ...fullRunCalls]);
    expect(second.calls).toEqual(first.calls);
    expect(firstRunner.getProgress()).toEqual(secondRunner.getProgress());

    expect(recording).toEqual(original);
    expect(firstRunner.getRecording()).toEqual(original);
    expect(secondRunner.getRecording()).toEqual(original);
  });

  test("truncated recordings round-trip through JSON, binary, and hash codecs", async () => {
    const recording = makeRecording({
      presetId: 6,
      seed: 777,
      endTick: 20,
      ambientDk: 3100,
      sun: 65,
      gravityY: -9,
      events: [
        { type: "clear", tick: 0 },
        {
          type: "brush",
          tick: 4,
          x0: 1,
          y0: 2,
          x1: 3,
          y1: 4,
          radius: 6,
          mat: 7,
          mode: 2,
        },
        { type: "param", tick: 8, paramId: 1, value: 250 },
        { type: "preset", tick: 12, presetId: 9 },
        { type: "clear", tick: 16 },
        { type: "param", tick: 20, paramId: 2, value: -25 },
      ],
    });
    const original = cloneRecording(recording);
    const truncated = replayRecordingAtTick(recording, 10);

    expect(truncated).toMatchObject({
      version: 1,
      presetId: 6,
      seed: 777,
      endTick: 10,
      ambientDk: 3100,
      sun: 65,
      gravityY: -9,
    });
    expect(truncated.events.map((event) => event.tick)).toEqual([0, 4, 8]);
    expect(truncated.events.map((event) => event.type)).toEqual([
      "clear",
      "brush",
      "param",
    ]);
    expect(validateReplayRecording(truncated)).toEqual(truncated);

    const jsonRoundTrip = importReplayJson(exportReplayJson(truncated));
    expect(jsonRoundTrip).toEqual(truncated);
    expect(jsonRoundTrip).toMatchObject({
      presetId: 6,
      seed: 777,
      ambientDk: 3100,
      sun: 65,
      gravityY: -9,
    });

    const binaryRoundTrip = decodeReplayBinary(encodeReplayBinary(truncated));
    expect(binaryRoundTrip).toEqual(truncated);
    expect(binaryRoundTrip.events.map((event) => event.tick)).toEqual([
      0, 4, 8,
    ]);

    const hashRoundTrip = await decodeReplayHash(
      await encodeReplayHash(truncated),
    );
    expect(hashRoundTrip).toEqual(truncated);
    expect(hashRoundTrip).toMatchObject({
      presetId: 6,
      seed: 777,
      ambientDk: 3100,
      sun: 65,
      gravityY: -9,
    });

    expect(recording).toEqual(original);
    expect(truncated.events.map((event) => event.tick)).toEqual([0, 4, 8]);
  });

  test("ReplayRecorder snapshots restore deterministically through truncation", async () => {
    const recorder = new ReplayRecorder();
    recorder.start(4, 777, 3100, 65, -9);
    recorder.recordBrush(2, 10, 20, 30, 40, 5, 12, 3);
    recorder.recordParam(5, 0, 120);

    const snapshot = recorder.snapshot(5);
    const expectedSnapshot = {
      version: 1 as const,
      presetId: 4,
      seed: 777,
      endTick: 5,
      ambientDk: 3100,
      sun: 65,
      gravityY: -9,
      events: [
        {
          type: "brush" as const,
          tick: 2,
          x0: 10,
          y0: 20,
          x1: 30,
          y1: 40,
          radius: 5,
          mat: 12,
          mode: 3,
        },
        {
          type: "param" as const,
          tick: 5,
          paramId: 0 as const,
          value: 120,
        },
      ],
    };
    expect(snapshot).toEqual(expectedSnapshot);
    expect(validateReplayRecording(snapshot)).toEqual(expectedSnapshot);

    const truncatedSnapshot = replayRecordingAtTick(snapshot, 5);
    expect(truncatedSnapshot).toEqual(snapshot);
    expect(truncatedSnapshot).not.toBe(snapshot);
    expect(truncatedSnapshot.events).not.toBe(snapshot.events);
    expect(truncatedSnapshot.events[0]).not.toBe(snapshot.events[0]);

    // Mutating a snapshot copy does not leak back into the recorder.
    snapshot.seed = 1;
    snapshot.events[0].type = "clear";
    snapshot.events.push({ type: "clear", tick: 9 });
    const nextSnapshot = recorder.snapshot(5);
    expect(nextSnapshot).toEqual(expectedSnapshot);
    expect(nextSnapshot.events[0]).not.toBe(snapshot.events[0]);

    const replayFrom = async (recording: ReplayRecording) => {
      const { target, calls } = makeTarget();
      const runner = new ReplayRunner(recording, target);
      await runner.seekTo(5);
      return {
        calls,
        progress: runner.getProgress(),
        recording: runner.getRecording(),
      };
    };
    const firstRun = await replayFrom(nextSnapshot);
    const secondRun = await replayFrom(truncatedSnapshot);
    expect(firstRun).toEqual(secondRun);
    expect(firstRun.recording).toEqual(expectedSnapshot);
    expect(firstRun.progress).toMatchObject({
      tick: 5,
      endTick: 5,
      eventIndex: 2,
      eventCount: 2,
      fraction: 1,
      done: true,
      started: true,
    });
    expect(firstRun.calls).toEqual([
      ["init", 777, 4],
      ["setAmbientTemp", 3100],
      ["setSunIntensity", 65],
      ["setGravity", -9],
      ["step"],
      ["step"],
      ["brush", 10, 20, 30, 40, 5, 12, 3],
      ["step"],
      ["step"],
      ["step"],
      ["setAmbientTemp", 120],
    ]);

    // Recorder snapshot endTick follows lastTick; the helper still truncates.
    const laterRecorder = new ReplayRecorder();
    laterRecorder.start(4, 777, 3100, 65, -9);
    laterRecorder.recordClear(9);
    const laterSnapshot = laterRecorder.snapshot(5);
    expect(laterSnapshot.endTick).toBe(9);
    expect(laterSnapshot.events).toEqual([{ type: "clear", tick: 9 }]);
    const laterTruncated = replayRecordingAtTick(laterSnapshot, 5);
    expect(laterTruncated).toEqual({
      ...expectedSnapshot,
      endTick: 5,
      events: [],
    });
  });
});

const REAL_ALCHEMY_WASM_PATH = fileURLToPath(
  new URL("../public/alchemy/alchemy.wasm", import.meta.url),
);

async function loadRealAlchemyWasmBytes(): Promise<Uint8Array | null> {
  try {
    const bytes = await readFile(REAL_ALCHEMY_WASM_PATH);
    return bytes.byteLength > 0 ? new Uint8Array(bytes) : null;
  } catch {
    // Missing built artifact; the regression test skips itself.
    return null;
  }
}

describe("syncClear replay against the real wasm engine", () => {
  test("clear then brush replays bit-exactly through binary, hash, and json codecs", async (ctx) => {
    const wasmBytes = await loadRealAlchemyWasmBytes();
    if (wasmBytes === null) {
      ctx.skip();
      return;
    }

    const SEED = 0xa1c40001;
    const AMBIENT_DK = 2950;
    const SUN = 45;
    const GRAVITY_Y = 100;

    const bridges: AlchemyWasmBridge[] = [];
    try {
      const live = await instantiateAlchemyWasm(wasmBytes);
      bridges.push(live);
      const recorder = new ReplayRecorder();

      live.init(SEED, 0);
      live.setAmbientTemp(AMBIENT_DK);
      live.setSunIntensity(SUN);
      live.setGravity(GRAVITY_Y);
      recorder.start(0, SEED, AMBIENT_DK, SUN, GRAVITY_Y);

      for (let i = 0; i < 30; i += 1) {
        live.step();
      }
      expect(live.getTelemetry().tick).toBe(30);

      // Clear the vessel: the engine resets its tick to 0 and the recorder
      // must restart its timeline at tick 0 as well.
      live.loadPreset(BLANK_VESSEL_PRESET_ID, SEED);
      live.setAmbientTemp(AMBIENT_DK);
      live.setSunIntensity(SUN);
      live.setGravity(GRAVITY_Y);
      recorder.syncClear(SEED, AMBIENT_DK, SUN, GRAVITY_Y);
      expect(live.getTelemetry().tick).toBe(0);

      for (let i = 0; i < 5; i += 1) {
        live.step();
      }
      expect(live.getTelemetry().tick).toBe(5);

      live.brush(240, 120, 270, 150, 6, 1, 0);
      recorder.recordBrush(
        live.getTelemetry().tick,
        240,
        120,
        270,
        150,
        6,
        1,
        0,
      );

      for (let i = 0; i < 10; i += 1) {
        live.step();
      }
      expect(live.getTelemetry().tick).toBe(15);

      const snapshot = recorder.snapshot(live.getTelemetry().tick);
      expect(snapshot.presetId).toBe(BLANK_VESSEL_PRESET_ID);
      expect(snapshot.seed).toBe(SEED);
      expect(snapshot.endTick).toBe(15);
      expect(snapshot.ambientDk).toBe(AMBIENT_DK);
      expect(snapshot.sun).toBe(SUN);
      expect(snapshot.gravityY).toBe(GRAVITY_Y);
      expect(snapshot.events).toEqual([
        {
          type: "brush",
          tick: 5,
          x0: 240,
          y0: 120,
          x1: 270,
          y1: 150,
          radius: 6,
          mat: 1,
          mode: 0,
        },
      ]);

      const binaryDecoded = decodeReplayBinary(encodeReplayBinary(snapshot));
      const hashDecoded = await decodeReplayHash(
        await encodeReplayHash(snapshot),
      );
      const jsonDecoded = importReplayJson(exportReplayJson(snapshot));
      expect(binaryDecoded).toEqual(snapshot);
      expect(hashDecoded).toEqual(snapshot);
      expect(jsonDecoded).toEqual(snapshot);

      const liveChecksum = live.checksum();
      const liveChecksumHex = live.checksumHex();
      expect(liveChecksumHex).toMatch(/^[0-9a-f]{16}$/);
      expect(liveChecksumHex).not.toBe("0000000000000000");

      for (const decoded of [binaryDecoded, hashDecoded, jsonDecoded]) {
        const replay = await instantiateAlchemyWasm(wasmBytes);
        bridges.push(replay);
        const runner = new ReplayRunner(decoded, replay);
        await runner.seekTo(decoded.endTick);
        expect(runner.getTick()).toBe(15);
        expect(replay.checksum()).toEqual(liveChecksum);
        expect(replay.checksumHex()).toBe(liveChecksumHex);
        expect(replay.getTelemetry().tick).toBe(15);
      }
    } finally {
      for (const bridge of bridges) {
        bridge.dispose();
      }
    }
  });
});
