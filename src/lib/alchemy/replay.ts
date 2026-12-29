// Replay recording, ALCH v1 binary/url-hash/json codecs, and playback runner
// for the alchemy lab. Self-contained and platform neutral (browser + node).

export interface ReplayBrushEvent {
  type: "brush";
  tick: number;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  radius: number;
  mat: number;
  mode: number;
}

export interface ReplayParamEvent {
  type: "param";
  tick: number;
  paramId: 0 | 1 | 2;
  value: number;
}

export interface ReplayPresetEvent {
  type: "preset";
  tick: number;
  presetId: number;
}

export interface ReplayClearEvent {
  type: "clear";
  tick: number;
}

export type ReplayEvent =
  | ReplayBrushEvent
  | ReplayParamEvent
  | ReplayPresetEvent
  | ReplayClearEvent;

export interface ReplayRecording {
  version: 1;
  presetId: number;
  seed: number;
  endTick: number;
  ambientDk: number;
  sun: number;
  gravityY: number;
  events: ReplayEvent[];
}

/** Preset id for the blank vessel: the target state after a vessel clear. */
export const BLANK_VESSEL_PRESET_ID = 11;

export const REPLAY_LIMITS = {
  MAX_URL_CHARS: 32768,
  MAX_COMPRESSED_BYTES: 1500000,
  MAX_RAW_BYTES: 4000000,
  MAX_COMMANDS: 100000,
  MAX_TICKS: 1000000,
} as const;

const I32_MIN = -2147483648;
const I32_MAX = 2147483647;
const U32_MAX = 4294967295;
const TWO_POW_32 = 4294967296;
const MAX_U16 = 65535;
// Format upper bound on preset ids; the blank vessel is preset 11.
const MAX_PRESET_ID = 11;
const MAX_PARAM_ID = 2;
const MAX_MAT = 120;
const MAX_MODE = 7;
const MIN_RADIUS = 1;
const MAX_RADIUS = 24;
const DECODE_MAX_RADIUS = 64;
const COORD_MIN = -32768;
const COORD_MAX = 32767;

const ALCH_HEADER_BYTES = 36;
const ALCH_VERSION = 1;
const ALCH_CODEC_RAW = 0;

const OP_BRUSH = 0x01;
const OP_PARAM = 0x02;
const OP_PRESET = 0x03;
const OP_CLEAR = 0x04;

// ---------------------------------------------------------------------------
// Shared validation helpers
// ---------------------------------------------------------------------------

function assertFinite(value: number, name: string): void {
  if (!Number.isFinite(value)) {
    throw new TypeError(`alch: ${name} must be finite`);
  }
}

function assertIntegerInRange(
  value: number,
  min: number,
  max: number,
  name: string,
): void {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`alch: ${name} must be an integer in [${min}, ${max}]`);
  }
}

function roundAndClamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(value)));
}

function requireRange(
  name: string,
  value: number,
  min: number,
  max: number,
): void {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`alch: ${name} out of range [${min}, ${max}]: ${value}`);
  }
}

function copyEvent(event: ReplayEvent): ReplayEvent {
  switch (event.type) {
    case "brush":
      return {
        type: "brush",
        tick: event.tick,
        x0: event.x0,
        y0: event.y0,
        x1: event.x1,
        y1: event.y1,
        radius: event.radius,
        mat: event.mat,
        mode: event.mode,
      };
    case "param":
      return {
        type: "param",
        tick: event.tick,
        paramId: event.paramId,
        value: event.value,
      };
    case "preset":
      return {
        type: "preset",
        tick: event.tick,
        presetId: event.presetId,
      };
    case "clear":
      return { type: "clear", tick: event.tick };
  }
}

function cloneRecording(rec: ReplayRecording): ReplayRecording {
  return {
    version: rec.version,
    presetId: rec.presetId,
    seed: rec.seed,
    endTick: rec.endTick,
    ambientDk: rec.ambientDk,
    sun: rec.sun,
    gravityY: rec.gravityY,
    events: rec.events.map(copyEvent),
  };
}

// ---------------------------------------------------------------------------
// ALCH v1 binary primitives
//
// Layout: 36-byte LE header + commandCount records of
// (uvarint deltaTick, u8 opcode, payload).
// ---------------------------------------------------------------------------

export class ByteWriter {
  private buf: Uint8Array;
  private pos = 0;
  private readonly maxBytes: number;

  constructor(initialCapacity = 256, maxBytes = REPLAY_LIMITS.MAX_RAW_BYTES) {
    const capacity = Math.max(16, Math.floor(initialCapacity));
    this.maxBytes = maxBytes;
    this.buf = new Uint8Array(Math.min(capacity, maxBytes));
  }

  get length(): number {
    return this.pos;
  }

  private ensure(extra: number): void {
    const needed = this.pos + extra;
    if (needed > this.maxBytes) {
      throw new Error(`alch: binary exceeds ${this.maxBytes} bytes`);
    }
    if (needed <= this.buf.length) {
      return;
    }
    let size = this.buf.length;
    while (size < needed) {
      size = Math.min(this.maxBytes, size * 2);
    }
    const next = new Uint8Array(size);
    next.set(this.buf.subarray(0, this.pos));
    this.buf = next;
  }

  writeU8(value: number): void {
    if (!Number.isInteger(value) || value < 0 || value > 0xff) {
      throw new Error(`alch: byte out of range: ${value}`);
    }
    this.ensure(1);
    this.buf[this.pos++] = value;
  }

  writeU16LE(value: number): void {
    requireRange("u16", value, 0, MAX_U16);
    this.ensure(2);
    this.buf[this.pos++] = value & 0xff;
    this.buf[this.pos++] = (value >>> 8) & 0xff;
  }

  writeU32LE(value: number): void {
    requireRange("u32", value, 0, U32_MAX);
    this.ensure(4);
    const u = value >>> 0;
    this.buf[this.pos++] = u & 0xff;
    this.buf[this.pos++] = (u >>> 8) & 0xff;
    this.buf[this.pos++] = (u >>> 16) & 0xff;
    this.buf[this.pos++] = (u >>> 24) & 0xff;
  }

  writeI32LE(value: number): void {
    requireRange("i32", value, I32_MIN, I32_MAX);
    this.ensure(4);
    const u = value >>> 0;
    this.buf[this.pos++] = u & 0xff;
    this.buf[this.pos++] = (u >>> 8) & 0xff;
    this.buf[this.pos++] = (u >>> 16) & 0xff;
    this.buf[this.pos++] = (u >>> 24) & 0xff;
  }

  writeBytes(bytes: Uint8Array): void {
    this.ensure(bytes.length);
    this.buf.set(bytes, this.pos);
    this.pos += bytes.length;
  }

  writeUvarint(value: number, label = "uvarint"): void {
    if (!Number.isInteger(value) || value < 0 || value > U32_MAX) {
      throw new Error(`alch: ${label} out of uint32 range: ${value}`);
    }
    let v = value;
    while (v >= 0x80) {
      this.writeU8((v % 128) | 0x80);
      v = Math.floor(v / 128);
    }
    this.writeU8(v & 0x7f);
  }

  writeSvarint(value: number, label = "svarint"): void {
    if (!Number.isInteger(value) || value < I32_MIN || value > I32_MAX) {
      throw new Error(`alch: ${label} out of int32 range: ${value}`);
    }
    const zigzag = ((value << 1) ^ (value >> 31)) >>> 0;
    this.writeUvarint(zigzag, label);
  }

  toUint8Array(): Uint8Array {
    return this.buf.slice(0, this.pos);
  }
}

export class ByteReader {
  private readonly bytes: Uint8Array;
  private pos = 0;

  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
  }

  get offset(): number {
    return this.pos;
  }

  get remaining(): number {
    return this.bytes.length - this.pos;
  }

  private need(count: number, label: string): void {
    if (count < 0 || this.pos + count > this.bytes.length) {
      throw new Error(
        `alch: truncated replay: need ${count} byte(s) for ${label} at offset ${this.pos}, ${this.bytes.length - this.pos} available`,
      );
    }
  }

  readU8(label = "u8"): number {
    this.need(1, label);
    return this.bytes[this.pos++];
  }

  readU16LE(label = "u16"): number {
    this.need(2, label);
    const b0 = this.bytes[this.pos++];
    const b1 = this.bytes[this.pos++];
    return b0 | (b1 << 8);
  }

  readU32LE(label = "u32"): number {
    this.need(4, label);
    const b0 = this.bytes[this.pos++];
    const b1 = this.bytes[this.pos++];
    const b2 = this.bytes[this.pos++];
    const b3 = this.bytes[this.pos++];
    return (b0 | (b1 << 8) | (b2 << 16) | (b3 << 24)) >>> 0;
  }

  readI32LE(label = "i32"): number {
    this.need(4, label);
    const b0 = this.bytes[this.pos++];
    const b1 = this.bytes[this.pos++];
    const b2 = this.bytes[this.pos++];
    const b3 = this.bytes[this.pos++];
    return b0 | (b1 << 8) | (b2 << 16) | (b3 << 24);
  }

  readUvarint(label = "uvarint"): number {
    let result = 0;
    let scale = 1;
    for (let i = 0; i < 5; i++) {
      this.need(1, label);
      const byte = this.bytes[this.pos++];
      // Fifth byte holds bits 28..31 only; anything above 0x0f overflows uint32.
      if (i === 4 && byte > 0x0f) {
        throw new Error(
          `alch: ${label} overflows uint32 at offset ${this.pos - 1}`,
        );
      }
      result += (byte & 0x7f) * scale;
      if ((byte & 0x80) === 0) {
        return result;
      }
      scale *= 128;
    }
    throw new Error(`alch: ${label} exceeds 5 bytes at offset ${this.pos}`);
  }

  readSvarint(label = "svarint"): number {
    const u = this.readUvarint(label);
    return (u >>> 1) ^ -(u & 1);
  }
}

// ---------------------------------------------------------------------------
// Base64url (pure JS, no Buffer/btoa dependence)
// ---------------------------------------------------------------------------

const B64U_ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const B64U_LOOKUP = (() => {
  const table = new Int16Array(128);
  table.fill(-1);
  for (let i = 0; i < B64U_ALPHABET.length; i++) {
    table[B64U_ALPHABET.charCodeAt(i)] = i;
  }
  return table;
})();

function b64uValue(code: number, index: number): number {
  const value = code < 128 ? B64U_LOOKUP[code] : -1;
  if (value < 0) {
    throw new Error(`alch: invalid base64url character at index ${index}`);
  }
  return value;
}

export function encodeBase64Url(bytes: Uint8Array): string {
  const len = bytes.length;
  let out = "";
  let i = 0;
  for (; i + 2 < len; i += 3) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    out +=
      B64U_ALPHABET[(n >>> 18) & 63] +
      B64U_ALPHABET[(n >>> 12) & 63] +
      B64U_ALPHABET[(n >>> 6) & 63] +
      B64U_ALPHABET[n & 63];
  }
  const rem = len - i;
  if (rem === 1) {
    const n = bytes[i] << 16;
    out += B64U_ALPHABET[(n >>> 18) & 63] + B64U_ALPHABET[(n >>> 12) & 63];
  } else if (rem === 2) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8);
    out +=
      B64U_ALPHABET[(n >>> 18) & 63] +
      B64U_ALPHABET[(n >>> 12) & 63] +
      B64U_ALPHABET[(n >>> 6) & 63];
  }
  return out;
}

export function decodeBase64Url(text: string): Uint8Array {
  const len = text.length;
  const rem = len % 4;
  if (rem === 1) {
    throw new Error("alch: invalid base64url length");
  }
  // Size bound from length alone, before any allocation.
  const outLen = Math.floor(len / 4) * 3 + (rem === 2 ? 1 : rem === 3 ? 2 : 0);
  if (outLen > REPLAY_LIMITS.MAX_COMPRESSED_BYTES) {
    throw new Error(
      `alch: base64url payload exceeds ${REPLAY_LIMITS.MAX_COMPRESSED_BYTES} bytes`,
    );
  }
  const out = new Uint8Array(outLen);
  let o = 0;
  let i = 0;
  const bodyEnd = len - rem;
  for (; i < bodyEnd; i += 4) {
    const v0 = b64uValue(text.charCodeAt(i), i);
    const v1 = b64uValue(text.charCodeAt(i + 1), i + 1);
    const v2 = b64uValue(text.charCodeAt(i + 2), i + 2);
    const v3 = b64uValue(text.charCodeAt(i + 3), i + 3);
    const n = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
    out[o++] = (n >>> 16) & 0xff;
    out[o++] = (n >>> 8) & 0xff;
    out[o++] = n & 0xff;
  }
  if (rem === 2) {
    const v0 = b64uValue(text.charCodeAt(i), i);
    const v1 = b64uValue(text.charCodeAt(i + 1), i + 1);
    if ((v1 & 0x0f) !== 0) {
      throw new Error(`alch: non-zero base64url pad bits at index ${i + 1}`);
    }
    out[o++] = ((v0 << 2) | (v1 >> 4)) & 0xff;
  } else if (rem === 3) {
    const v0 = b64uValue(text.charCodeAt(i), i);
    const v1 = b64uValue(text.charCodeAt(i + 1), i + 1);
    const v2 = b64uValue(text.charCodeAt(i + 2), i + 2);
    if ((v2 & 0x03) !== 0) {
      throw new Error(`alch: non-zero base64url pad bits at index ${i + 2}`);
    }
    out[o++] = ((v0 << 2) | (v1 >> 4)) & 0xff;
    out[o++] = (((v1 & 0x0f) << 4) | (v2 >> 2)) & 0xff;
  }
  return out;
}

// ---------------------------------------------------------------------------
// ALCH v1 binary encode / decode
// ---------------------------------------------------------------------------

export function encodeReplayBinary(rec: ReplayRecording): Uint8Array {
  if ((rec.version as number) !== ALCH_VERSION) {
    throw new Error(`alch: unsupported replay version: ${String(rec.version)}`);
  }
  requireRange("presetId", rec.presetId, 0, MAX_PRESET_ID);
  requireRange("seed", rec.seed, 0, Number.MAX_SAFE_INTEGER);
  requireRange("endTick", rec.endTick, 0, REPLAY_LIMITS.MAX_TICKS);
  requireRange("ambientDk", rec.ambientDk, 0, MAX_U16);
  requireRange("sun", rec.sun, 0, MAX_U16);
  requireRange("gravityY", rec.gravityY, I32_MIN, I32_MAX);
  if (!Array.isArray(rec.events)) {
    throw new Error("alch: events must be an array");
  }
  if (rec.events.length > REPLAY_LIMITS.MAX_COMMANDS) {
    throw new Error(
      `alch: too many commands: ${rec.events.length} > ${REPLAY_LIMITS.MAX_COMMANDS}`,
    );
  }

  const header = new Uint8Array(ALCH_HEADER_BYTES);
  header[0] = 0x41; // A
  header[1] = 0x4c; // L
  header[2] = 0x43; // C
  header[3] = 0x48; // H
  header[4] = ALCH_VERSION;
  header[5] = ALCH_CODEC_RAW;
  header[6] = rec.presetId;
  header[7] = 0; // flags
  const headerView = new DataView(header.buffer);
  headerView.setUint32(8, rec.seed % TWO_POW_32, true);
  headerView.setUint32(12, Math.floor(rec.seed / TWO_POW_32), true);
  headerView.setUint32(16, rec.endTick % TWO_POW_32, true);
  headerView.setUint32(20, Math.floor(rec.endTick / TWO_POW_32), true);
  headerView.setUint16(24, rec.ambientDk, true);
  headerView.setUint16(26, rec.sun, true);
  headerView.setInt32(28, rec.gravityY, true);
  headerView.setUint32(32, rec.events.length, true);

  const writer = new ByteWriter(ALCH_HEADER_BYTES + 64);
  writer.writeBytes(header);

  let prevTick = 0;
  for (let i = 0; i < rec.events.length; i++) {
    const ev = rec.events[i];
    const tick = ev.tick;
    if (!Number.isInteger(tick) || tick < 0) {
      throw new Error(
        `alch: event ${i} tick is not a non-negative integer: ${tick}`,
      );
    }
    if (tick < prevTick) {
      throw new Error(
        `alch: event ${i} tick ${tick} precedes previous tick ${prevTick}`,
      );
    }
    if (tick > rec.endTick) {
      throw new Error(
        `alch: event ${i} tick ${tick} exceeds endTick ${rec.endTick}`,
      );
    }
    writer.writeUvarint(tick - prevTick, `event ${i} deltaTick`);
    prevTick = tick;

    switch (ev.type) {
      case "brush":
        requireRange(`event ${i} radius`, ev.radius, MIN_RADIUS, MAX_RADIUS);
        requireRange(`event ${i} mat`, ev.mat, 0, MAX_MAT);
        requireRange(`event ${i} mode`, ev.mode, 0, MAX_MODE);
        writer.writeU8(OP_BRUSH);
        writer.writeSvarint(ev.x0, `event ${i} x0`);
        writer.writeSvarint(ev.y0, `event ${i} y0`);
        writer.writeSvarint(ev.x1, `event ${i} x1`);
        writer.writeSvarint(ev.y1, `event ${i} y1`);
        writer.writeUvarint(ev.radius, `event ${i} radius`);
        writer.writeU8(ev.mat);
        writer.writeU8(ev.mode);
        break;
      case "param":
        requireRange(`event ${i} paramId`, ev.paramId, 0, MAX_PARAM_ID);
        writer.writeU8(OP_PARAM);
        writer.writeU8(ev.paramId);
        writer.writeSvarint(ev.value, `event ${i} param value`);
        break;
      case "preset":
        requireRange(`event ${i} presetId`, ev.presetId, 0, MAX_PRESET_ID);
        writer.writeU8(OP_PRESET);
        writer.writeU8(ev.presetId);
        break;
      case "clear":
        writer.writeU8(OP_CLEAR);
        break;
      default: {
        const unknownType = (ev as { type?: unknown }).type;
        throw new Error(
          `alch: event ${i} has unknown type: ${String(unknownType)}`,
        );
      }
    }
  }

  const out = writer.toUint8Array();
  if (out.length > REPLAY_LIMITS.MAX_RAW_BYTES) {
    throw new Error(
      `alch: replay binary exceeds ${REPLAY_LIMITS.MAX_RAW_BYTES} bytes`,
    );
  }
  return out;
}

export function decodeReplayBinary(bytes: Uint8Array): ReplayRecording {
  if (bytes.length > REPLAY_LIMITS.MAX_RAW_BYTES) {
    throw new Error(
      `alch: replay binary exceeds ${REPLAY_LIMITS.MAX_RAW_BYTES} bytes`,
    );
  }
  if (bytes.length < ALCH_HEADER_BYTES) {
    throw new Error(
      `alch: truncated replay header: ${bytes.length} of ${ALCH_HEADER_BYTES} bytes`,
    );
  }
  if (
    bytes[0] !== 0x41 ||
    bytes[1] !== 0x4c ||
    bytes[2] !== 0x43 ||
    bytes[3] !== 0x48
  ) {
    throw new Error("alch: bad magic, expected ALCH");
  }
  if (bytes[4] !== ALCH_VERSION) {
    throw new Error(`alch: unsupported replay format version ${bytes[4]}`);
  }
  if (bytes[5] !== ALCH_CODEC_RAW) {
    throw new Error(
      "alch: gzip replay payload must be decompressed before decoding",
    );
  }
  const flags = bytes[7];
  if (flags !== 0) {
    throw new Error(`alch: unsupported replay flags ${flags}`);
  }
  const presetId = bytes[6];
  if (presetId > MAX_PRESET_ID) {
    throw new Error(`alch: presetId out of range: ${presetId}`);
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // u64 seed: exact up to 2^53 - 1; above that the low bits round.
  const seed = view.getUint32(8, true) + view.getUint32(12, true) * TWO_POW_32;
  const endTick =
    view.getUint32(16, true) + view.getUint32(20, true) * TWO_POW_32;
  if (endTick > REPLAY_LIMITS.MAX_TICKS) {
    throw new Error(`alch: endTick out of range: ${endTick}`);
  }
  const ambientDk = view.getUint16(24, true);
  const sun = view.getUint16(26, true);
  const gravityY = view.getInt32(28, true);
  const commandCount = view.getUint32(32, true);
  if (commandCount > REPLAY_LIMITS.MAX_COMMANDS) {
    throw new Error(
      `alch: too many commands: ${commandCount} > ${REPLAY_LIMITS.MAX_COMMANDS}`,
    );
  }

  const reader = new ByteReader(bytes.subarray(ALCH_HEADER_BYTES));
  const events: ReplayEvent[] = [];
  let tick = 0;
  for (let i = 0; i < commandCount; i++) {
    const delta = reader.readUvarint(`command ${i} deltaTick`);
    if (delta > REPLAY_LIMITS.MAX_TICKS) {
      throw new Error(`alch: command ${i} deltaTick out of range: ${delta}`);
    }
    tick += delta;
    if (tick > endTick) {
      throw new Error(
        `alch: command ${i} tick ${tick} exceeds endTick ${endTick}`,
      );
    }
    const opcode = reader.readU8(`command ${i} opcode`);
    switch (opcode) {
      case OP_BRUSH: {
        const x0 = reader.readSvarint(`command ${i} x0`);
        const y0 = reader.readSvarint(`command ${i} y0`);
        const x1 = reader.readSvarint(`command ${i} x1`);
        const y1 = reader.readSvarint(`command ${i} y1`);
        const radius = reader.readUvarint(`command ${i} radius`);
        if (radius < MIN_RADIUS || radius > DECODE_MAX_RADIUS) {
          throw new Error(
            `alch: command ${i} radius out of range [${MIN_RADIUS}, ${DECODE_MAX_RADIUS}]: ${radius}`,
          );
        }
        const mat = reader.readU8(`command ${i} mat`);
        if (mat > MAX_MAT) {
          throw new Error(`alch: command ${i} mat out of range: ${mat}`);
        }
        const mode = reader.readU8(`command ${i} mode`);
        if (mode > MAX_MODE) {
          throw new Error(`alch: command ${i} mode out of range: ${mode}`);
        }
        events.push({ type: "brush", tick, x0, y0, x1, y1, radius, mat, mode });
        break;
      }
      case OP_PARAM: {
        const paramId = reader.readU8(`command ${i} paramId`);
        if (paramId > MAX_PARAM_ID) {
          throw new Error(
            `alch: command ${i} paramId out of range: ${paramId}`,
          );
        }
        const value = reader.readSvarint(`command ${i} param value`);
        events.push({
          type: "param",
          tick,
          paramId: paramId as 0 | 1 | 2,
          value,
        });
        break;
      }
      case OP_PRESET: {
        const nextPreset = reader.readU8(`command ${i} presetId`);
        if (nextPreset > MAX_PRESET_ID) {
          throw new Error(
            `alch: command ${i} presetId out of range: ${nextPreset}`,
          );
        }
        events.push({ type: "preset", tick, presetId: nextPreset });
        break;
      }
      case OP_CLEAR:
        events.push({ type: "clear", tick });
        break;
      default:
        throw new Error(
          `alch: unknown command opcode 0x${opcode.toString(16).padStart(2, "0")} at command ${i}`,
        );
    }
  }
  if (reader.remaining !== 0) {
    throw new Error(
      `alch: ${reader.remaining} trailing byte(s) after ${commandCount} command(s)`,
    );
  }

  return {
    version: 1,
    presetId,
    seed,
    endTick,
    ambientDk,
    sun,
    gravityY,
    events,
  };
}

// ---------------------------------------------------------------------------
// ReplayRecorder
// ---------------------------------------------------------------------------

export class ReplayRecorder {
  private started = false;
  private presetId = 0;
  private seed = 0;
  private ambientDk = 2950;
  private sun = 50;
  private gravityY = 0;
  // Live parameter state, tracked across recordParam calls so syncPreset /
  // syncClear can snapshot the current values into a fresh recording header.
  private currentAmbientDk = 2950;
  private currentSun = 50;
  private currentGravityY = 0;
  private events: ReplayEvent[] = [];
  private lastTick = 0;
  private dropped = 0;

  start(
    presetId: number,
    seed: number,
    ambientDk: number,
    sun: number,
    gravityY: number,
  ): void {
    assertIntegerInRange(presetId, 0, MAX_PRESET_ID, "presetId");
    assertIntegerInRange(seed, 0, Number.MAX_SAFE_INTEGER, "seed");
    assertIntegerInRange(ambientDk, 0, MAX_U16, "ambientDk");
    assertIntegerInRange(sun, 0, MAX_U16, "sun");
    assertIntegerInRange(gravityY, I32_MIN, I32_MAX, "gravityY");

    this.started = true;
    this.presetId = presetId;
    this.seed = seed;
    this.ambientDk = ambientDk;
    this.sun = sun;
    this.gravityY = gravityY;
    this.currentAmbientDk = ambientDk;
    this.currentSun = sun;
    this.currentGravityY = gravityY;
    this.events = [];
    this.lastTick = 0;
    this.dropped = 0;
  }

  recordBrush(
    tick: number,
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    radius: number,
    mat: number,
    mode: number,
  ): void {
    if (!this.started) return;

    assertFinite(tick, "tick");
    assertFinite(x0, "x0");
    assertFinite(y0, "y0");
    assertFinite(x1, "x1");
    assertFinite(y1, "y1");
    assertFinite(radius, "radius");
    assertFinite(mat, "mat");
    assertFinite(mode, "mode");
    assertIntegerInRange(mat, 0, MAX_MAT, "mat");
    assertIntegerInRange(mode, 0, MAX_MODE, "mode");

    this.append({
      type: "brush",
      tick: this.nextTick(tick),
      x0: roundAndClamp(x0, COORD_MIN, COORD_MAX),
      y0: roundAndClamp(y0, COORD_MIN, COORD_MAX),
      x1: roundAndClamp(x1, COORD_MIN, COORD_MAX),
      y1: roundAndClamp(y1, COORD_MIN, COORD_MAX),
      radius: roundAndClamp(radius, MIN_RADIUS, MAX_RADIUS),
      mat,
      mode,
    });
  }

  recordParam(tick: number, paramId: 0 | 1 | 2, value: number): void {
    if (!this.started) return;

    assertFinite(tick, "tick");
    assertFinite(paramId, "paramId");
    assertFinite(value, "value");
    if (paramId !== 0 && paramId !== 1 && paramId !== 2) {
      throw new Error("alch: paramId must be 0, 1, or 2");
    }

    // Header keeps start() values; param events capture later changes.
    // paramId 0: ambient 0..65535, paramId 1: sun 0..65535, paramId 2: i32.
    const min = paramId === 2 ? I32_MIN : 0;
    const max = paramId === 2 ? I32_MAX : MAX_U16;
    const clamped = roundAndClamp(value, min, max);
    const accepted = this.events.length < REPLAY_LIMITS.MAX_COMMANDS;
    this.append({
      type: "param",
      tick: this.nextTick(tick),
      paramId,
      value: clamped,
    });
    if (accepted) {
      if (paramId === 0) {
        this.currentAmbientDk = clamped;
      } else if (paramId === 1) {
        this.currentSun = clamped;
      } else {
        this.currentGravityY = clamped;
      }
    }
  }

  recordPreset(tick: number, presetId: number): void {
    if (!this.started) return;

    assertFinite(tick, "tick");
    assertFinite(presetId, "presetId");
    assertIntegerInRange(presetId, 0, MAX_PRESET_ID, "presetId");

    this.append({
      type: "preset",
      tick: this.nextTick(tick),
      presetId,
    });
  }

  recordClear(tick: number): void {
    if (!this.started) return;

    assertFinite(tick, "tick");
    this.append({ type: "clear", tick: this.nextTick(tick) });
  }

  /**
   * Restarts recording at tick 0 with the given header, defaulting omitted
   * fields to the current live state (or the blank-vessel defaults when not
   * started). Used after engine-side preset loads and vessel clears, which
   * reset the simulation tick and invalidate earlier events.
   */
  syncPreset(
    presetId: number,
    seed?: number,
    ambientDk?: number,
    sun?: number,
    gravityY?: number,
  ): void {
    const nextSeed = seed === undefined ? (this.started ? this.seed : 0) : seed;
    const nextAmbientDk =
      ambientDk === undefined
        ? this.started
          ? this.currentAmbientDk
          : 2950
        : ambientDk;
    const nextSun =
      sun === undefined ? (this.started ? this.currentSun : 50) : sun;
    const nextGravityY =
      gravityY === undefined
        ? this.started
          ? this.currentGravityY
          : 0
        : gravityY;
    this.start(presetId, nextSeed, nextAmbientDk, nextSun, nextGravityY);
  }

  /** Restarts recording at tick 0 on the blank vessel preset. */
  syncClear(
    seed?: number,
    ambientDk?: number,
    sun?: number,
    gravityY?: number,
  ): void {
    this.syncPreset(BLANK_VESSEL_PRESET_ID, seed, ambientDk, sun, gravityY);
  }

  snapshot(endTick: number): ReplayRecording {
    if (!this.started) {
      return {
        version: 1,
        presetId: 0,
        seed: 0,
        endTick: 0,
        ambientDk: 2950,
        sun: 50,
        gravityY: 0,
        events: [],
      };
    }

    assertFinite(endTick, "endTick");
    const rounded = Math.round(endTick);
    const finalTick = Math.min(
      REPLAY_LIMITS.MAX_TICKS,
      Math.max(this.lastTick, rounded),
    );
    return {
      version: 1,
      presetId: this.presetId,
      seed: this.seed,
      endTick: finalTick,
      ambientDk: this.ambientDk,
      sun: this.sun,
      gravityY: this.gravityY,
      events: this.events.map(copyEvent),
    };
  }

  clear(): void {
    this.started = false;
    this.presetId = 0;
    this.seed = 0;
    this.ambientDk = 2950;
    this.sun = 50;
    this.gravityY = 0;
    this.currentAmbientDk = 2950;
    this.currentSun = 50;
    this.currentGravityY = 0;
    this.events = [];
    this.lastTick = 0;
    this.dropped = 0;
  }

  getDropped(): number {
    return this.dropped;
  }

  getEventCount(): number {
    return this.events.length;
  }

  getLastTick(): number {
    return this.lastTick;
  }

  isStarted(): boolean {
    return this.started;
  }

  isFull(): boolean {
    return this.events.length >= REPLAY_LIMITS.MAX_COMMANDS;
  }

  private nextTick(tick: number): number {
    // Non-monotonic ticks clamp forward to lastTick; cap to format range.
    const floored = Math.floor(tick);
    const bounded = Math.min(REPLAY_LIMITS.MAX_TICKS, Math.max(0, floored));
    return Math.max(this.lastTick, bounded);
  }

  private append(event: ReplayEvent): void {
    if (this.events.length >= REPLAY_LIMITS.MAX_COMMANDS) {
      this.dropped += 1;
      return;
    }
    this.events.push(event);
    this.lastTick = event.tick;
  }
}

// ---------------------------------------------------------------------------
// ReplayRunner
// ---------------------------------------------------------------------------

/**
 * Minimal simulation surface used by replay playback. TypeScript allows
 * methods that return values, as AlchemyWasmBridge does, to satisfy these
 * void-returning method signatures. `loadPreset` matches the bridge's
 * (presetId, seed) signature and the recording seed is passed on preset events.
 */
export interface ReplayTarget {
  init(seed: number, presetId: number): void;
  step(): void;
  brush(
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    radius: number,
    mat: number,
    mode: number,
  ): void;
  setAmbientTemp(ambientDk: number): void;
  setSunIntensity(sun: number): void;
  setGravity(gravityY: number): void;
  loadPreset(presetId: number, seed: number): void;
  clearVessel(): void;
}

export interface ReplayProgress {
  tick: number;
  endTick: number;
  eventIndex: number;
  eventCount: number;
  fraction: number;
  done: boolean;
  started: boolean;
}

const SEEK_BATCH_STEPS = 32;
const SEEK_SLICE_MS = 8;

function now(): number {
  return typeof performance !== "undefined" &&
    typeof performance.now === "function"
    ? performance.now()
    : Date.now();
}

function yieldToEventLoop(): Promise<void> {
  return new Promise<void>((resolve) => {
    setTimeout(() => resolve(), 0);
  });
}

function throwReplayAbort(): never {
  const err =
    typeof DOMException === "function"
      ? new DOMException("replay seek aborted", "AbortError")
      : Object.assign(new Error("replay seek aborted"), { name: "AbortError" });
  throw err;
}

/**
 * Replays a recording against a ReplayTarget. Tick t is the state after t
 * steps; events at tick t apply before the step that advances t to t+1.
 */
export class ReplayRunner {
  private readonly recording: ReplayRecording;
  private readonly events: readonly ReplayEvent[];
  private readonly target: ReplayTarget;
  private currentTick = 0;
  private eventIndex = 0;
  private done = false;
  private started = false;

  constructor(recording: ReplayRecording, target: ReplayTarget) {
    const events = recording.events;
    let previousTick = 0;
    for (const event of events) {
      if (
        !Number.isFinite(event.tick) ||
        event.tick < previousTick ||
        event.tick > recording.endTick
      ) {
        throw new Error("alch: replay events must be non-decreasing");
      }
      previousTick = event.tick;
    }
    this.recording = cloneRecording(recording);
    this.events = this.recording.events.slice();
    this.target = target;
  }

  reset(): void {
    this.target.init(this.recording.seed, this.recording.presetId);
    this.target.setAmbientTemp(this.recording.ambientDk);
    this.target.setSunIntensity(this.recording.sun);
    this.target.setGravity(this.recording.gravityY);
    this.currentTick = 0;
    this.eventIndex = 0;
    this.done = false;
    this.started = true;
  }

  stepOne(): boolean {
    if (!this.started) {
      this.reset();
    }
    if (this.done) {
      return false;
    }
    this.drainEvents();
    if (this.currentTick >= this.recording.endTick) {
      this.done = true;
      return false;
    }
    this.target.step();
    this.currentTick += 1;
    return true;
  }

  /**
   * Fast-forwards to targetTick, clamping and flooring to [0, endTick].
   * Rewinds via reset() when target < currentTick. Steps in batches of
   * SEEK_BATCH_STEPS, yielding when a batch takes at least SEEK_SLICE_MS.
   * Throws AbortError when signal aborts. After the loop, drainEvents()
   * applies pending events at currentTick, including endTick and the
   * target === currentTick case.
   */
  async seekTo(targetTick: number, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) {
      throwReplayAbort();
    }
    const endTick = this.recording.endTick;
    const floored = Number.isFinite(targetTick) ? Math.floor(targetTick) : 0;
    const target = Math.max(0, Math.min(endTick, floored));

    if (!this.started || target < this.currentTick) {
      this.reset();
    }

    let reachedEnd = false;
    while (this.currentTick < target && !reachedEnd) {
      if (signal?.aborted) {
        throwReplayAbort();
      }
      const batchStart = now();
      for (
        let i = 0;
        i < SEEK_BATCH_STEPS && this.currentTick < target;
        i += 1
      ) {
        if (i % 8 === 0 && signal?.aborted) {
          throwReplayAbort();
        }
        if (!this.stepOne()) {
          reachedEnd = true;
          break;
        }
      }
      if (signal?.aborted) {
        throwReplayAbort();
      }
      if (reachedEnd) {
        break;
      }
      if (now() - batchStart >= SEEK_SLICE_MS) {
        await yieldToEventLoop();
      }
    }

    if (signal?.aborted) {
      throwReplayAbort();
    }
    this.drainEvents();
    if (this.currentTick >= endTick) {
      this.done = true;
    }
  }

  getProgress(): ReplayProgress {
    const endTick = this.recording.endTick;
    return {
      tick: this.currentTick,
      endTick,
      eventIndex: this.eventIndex,
      eventCount: this.events.length,
      fraction: endTick > 0 ? Math.min(1, this.currentTick / endTick) : 1,
      done: this.done,
      started: this.started,
    };
  }

  getTick(): number {
    return this.currentTick;
  }

  getEndTick(): number {
    return this.recording.endTick;
  }

  getRecording(): ReplayRecording {
    return cloneRecording(this.recording);
  }

  getRecordingAt(tick: number): ReplayRecording {
    return replayRecordingAtTick(this.recording, tick);
  }

  isDone(): boolean {
    return this.done;
  }

  isStarted(): boolean {
    return this.started;
  }

  private drainEvents(): void {
    while (this.eventIndex < this.events.length) {
      const event = this.events[this.eventIndex];
      if (!event || event.tick > this.currentTick) {
        break;
      }
      this.eventIndex += 1;
      this.applyEvent(event);
    }
  }

  private applyEvent(event: ReplayEvent): void {
    switch (event.type) {
      case "brush":
        this.target.brush(
          event.x0,
          event.y0,
          event.x1,
          event.y1,
          event.radius,
          event.mat,
          event.mode,
        );
        break;
      case "param":
        if (event.paramId === 0) {
          this.target.setAmbientTemp(event.value);
        } else if (event.paramId === 1) {
          this.target.setSunIntensity(event.value);
        } else {
          this.target.setGravity(event.value);
        }
        break;
      case "preset":
        this.target.loadPreset(event.presetId, this.recording.seed);
        break;
      case "clear":
        this.target.clearVessel();
        break;
    }
  }
}

// ---------------------------------------------------------------------------
// Replay URL hash + .alch JSON codec
//
// Wire format: `#alchemy=<base64url(payload)>`.
// `encodeReplayBinary` always writes codec byte 0, so a raw replay binary can
// never begin with gzip magic `0x1f 0x8b`. `encodeReplayHash` stores the gzip
// stream only when it is strictly smaller than the raw bytes, and adds NO codec
// byte to the header. `decodeReplayHash` auto-detects gzip from the first two
// decoded bytes.
// ---------------------------------------------------------------------------

const ALCH_GZIP_MAGIC_0 = 0x1f;
const ALCH_GZIP_MAGIC_1 = 0x8b;
const ALCH_HASH_MARKER = "alchemy=";
const ALCH_BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/;

const ALCH_RECORDING_KEYS = [
  "version",
  "presetId",
  "seed",
  "endTick",
  "ambientDk",
  "sun",
  "gravityY",
  "events",
] as const;

const ALCH_BRUSH_KEYS = [
  "type",
  "tick",
  "x0",
  "y0",
  "x1",
  "y1",
  "radius",
  "mat",
  "mode",
] as const;

const ALCH_PARAM_KEYS = ["type", "tick", "paramId", "value"] as const;
const ALCH_PRESET_KEYS = ["type", "tick", "presetId"] as const;
const ALCH_CLEAR_KEYS = ["type", "tick"] as const;

// Copy into a freshly owned ArrayBuffer so the value is a valid BlobPart under
// both old and new (generic Uint8Array<ArrayBufferLike>) lib.dom typings.
function alchCopyToArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer as ArrayBuffer;
}

function alchIsPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function alchAssertKnownKeys(
  record: Record<string, unknown>,
  allowed: readonly string[],
  label: string,
): void {
  for (const key of Object.keys(record)) {
    if (!allowed.includes(key)) {
      throw new Error(`alch: replay ${label} has unknown key "${key}"`);
    }
  }
}

function alchRequireInt(
  value: unknown,
  label: string,
  min: number,
  max: number,
): number {
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < min ||
    value > max
  ) {
    throw new Error(
      `alch: replay ${label} must be an integer in [${min}, ${max}]`,
    );
  }
  return value === 0 ? 0 : value;
}

// ---------------------------------------------------------------------------
// Hash encode
// ---------------------------------------------------------------------------

export async function encodeReplayHash(rec: ReplayRecording): Promise<string> {
  const raw = encodeReplayBinary(rec);
  if (raw.length > REPLAY_LIMITS.MAX_RAW_BYTES) {
    throw new Error("alch: replay binary exceeds size limit");
  }

  let payload: Uint8Array = raw;
  if (typeof CompressionStream !== "undefined") {
    try {
      const stream = new Blob([alchCopyToArrayBuffer(raw)])
        .stream()
        .pipeThrough(new CompressionStream("gzip"));
      const buffer = await new Response(stream).arrayBuffer();
      const gzipped = new Uint8Array(buffer);
      if (gzipped.length < raw.length) {
        payload = gzipped;
      }
    } catch {
      payload = raw;
    }
  }

  const hash = `#alchemy=${encodeBase64Url(payload)}`;
  if (hash.length > REPLAY_LIMITS.MAX_URL_CHARS) {
    throw new Error("alch: replay too large for url hash; use .alch export");
  }
  return hash;
}

// ---------------------------------------------------------------------------
// Hash decode
// ---------------------------------------------------------------------------

function alchExtractHashPayload(input: string): string | null {
  const trimmed = input.trim();
  if (trimmed.length === 0) {
    return null;
  }
  let candidate: string;
  const hashIndex = trimmed.indexOf("#");
  if (hashIndex >= 0) {
    const fragment = trimmed.slice(hashIndex + 1);
    if (fragment.startsWith(ALCH_HASH_MARKER)) {
      candidate = fragment.slice(ALCH_HASH_MARKER.length);
    } else {
      // Accept `#<b64>` without the explicit marker too.
      candidate = fragment;
    }
  } else if (trimmed.startsWith(ALCH_HASH_MARKER)) {
    candidate = trimmed.slice(ALCH_HASH_MARKER.length);
  } else {
    candidate = trimmed;
  }
  if (candidate.length === 0) {
    return null;
  }
  if (!ALCH_BASE64URL_PATTERN.test(candidate)) {
    return null;
  }
  return candidate;
}

async function gunzipWithCap(
  bytes: Uint8Array,
  cap: number,
): Promise<Uint8Array> {
  if (typeof DecompressionStream === "undefined") {
    throw new Error("alch: gzip decompression unavailable");
  }

  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    const source = new Blob([alchCopyToArrayBuffer(bytes)]).stream();
    const stream = source.pipeThrough(new DecompressionStream("gzip"));
    const reader: ReadableStreamDefaultReader<Uint8Array> = stream.getReader();

    let next = await reader.read();
    while (next.done !== true) {
      const chunk = next.value;
      if (chunk !== undefined) {
        total += chunk.byteLength;
        if (total > cap) {
          await reader.cancel().catch(() => undefined);
          throw new Error("alch: decompressed replay exceeds limit");
        }
        chunks.push(chunk);
      }
      next = await reader.read();
    }
  } catch (err) {
    if (err instanceof Error && err.message.startsWith("alch: ")) {
      throw err;
    }
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(`alch: gzip decompression failed: ${detail}`);
  }

  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

export async function decodeReplayHash(hash: string): Promise<ReplayRecording> {
  const payload = alchExtractHashPayload(hash);
  if (payload === null) {
    throw new Error("alch: not an alchemy replay hash");
  }
  if (hash.length > REPLAY_LIMITS.MAX_URL_CHARS) {
    throw new Error("alch: replay hash exceeds url size limit");
  }

  let decoded: Uint8Array;
  try {
    decoded = decodeBase64Url(payload);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    if (detail.startsWith("alch: ")) {
      throw err;
    }
    throw new Error(`alch: invalid replay hash: ${detail}`);
  }

  if (decoded.length === 0) {
    throw new Error("alch: empty replay payload");
  }
  if (decoded.length > REPLAY_LIMITS.MAX_COMPRESSED_BYTES) {
    throw new Error("alch: compressed replay exceeds size limit");
  }

  let raw: Uint8Array;
  if (
    decoded.length >= 2 &&
    decoded[0] === ALCH_GZIP_MAGIC_0 &&
    decoded[1] === ALCH_GZIP_MAGIC_1
  ) {
    raw = await gunzipWithCap(decoded, REPLAY_LIMITS.MAX_RAW_BYTES);
  } else {
    raw = decoded;
  }

  if (raw.length > REPLAY_LIMITS.MAX_RAW_BYTES) {
    throw new Error("alch: raw replay exceeds size limit");
  }
  return decodeReplayBinary(raw);
}

// ---------------------------------------------------------------------------
// Strict validation
// ---------------------------------------------------------------------------

function alchValidateReplayEvent(
  value: unknown,
  endTick: number,
  index: number,
): ReplayEvent {
  if (!alchIsPlainObject(value)) {
    throw new Error(`alch: replay event ${index} must be an object`);
  }
  const type = value.type;
  if (typeof type !== "string") {
    throw new Error(`alch: replay event ${index} type must be a string`);
  }

  switch (type) {
    case "brush": {
      alchAssertKnownKeys(value, ALCH_BRUSH_KEYS, `event ${index}`);
      const tick = alchRequireInt(
        value.tick,
        `event ${index} tick`,
        0,
        endTick,
      );
      const x0 = alchRequireInt(
        value.x0,
        `event ${index} x0`,
        COORD_MIN,
        COORD_MAX,
      );
      const y0 = alchRequireInt(
        value.y0,
        `event ${index} y0`,
        COORD_MIN,
        COORD_MAX,
      );
      const x1 = alchRequireInt(
        value.x1,
        `event ${index} x1`,
        COORD_MIN,
        COORD_MAX,
      );
      const y1 = alchRequireInt(
        value.y1,
        `event ${index} y1`,
        COORD_MIN,
        COORD_MAX,
      );
      const radius = alchRequireInt(
        value.radius,
        `event ${index} radius`,
        MIN_RADIUS,
        MAX_RADIUS,
      );
      const mat = alchRequireInt(value.mat, `event ${index} mat`, 0, MAX_MAT);
      const mode = alchRequireInt(
        value.mode,
        `event ${index} mode`,
        0,
        MAX_MODE,
      );
      return { type: "brush", tick, x0, y0, x1, y1, radius, mat, mode };
    }
    case "param": {
      alchAssertKnownKeys(value, ALCH_PARAM_KEYS, `event ${index}`);
      const tick = alchRequireInt(
        value.tick,
        `event ${index} tick`,
        0,
        endTick,
      );
      const paramIdRaw = alchRequireInt(
        value.paramId,
        `event ${index} param id`,
        0,
        2,
      );
      const paramId: 0 | 1 | 2 =
        paramIdRaw === 0 ? 0 : paramIdRaw === 1 ? 1 : 2;
      const paramValue = alchRequireInt(
        value.value,
        `event ${index} value`,
        I32_MIN,
        I32_MAX,
      );
      return { type: "param", tick, paramId, value: paramValue };
    }
    case "preset": {
      alchAssertKnownKeys(value, ALCH_PRESET_KEYS, `event ${index}`);
      const tick = alchRequireInt(
        value.tick,
        `event ${index} tick`,
        0,
        endTick,
      );
      const presetId = alchRequireInt(
        value.presetId,
        `event ${index} preset id`,
        0,
        MAX_PRESET_ID,
      );
      return { type: "preset", tick, presetId };
    }
    case "clear": {
      alchAssertKnownKeys(value, ALCH_CLEAR_KEYS, `event ${index}`);
      const tick = alchRequireInt(
        value.tick,
        `event ${index} tick`,
        0,
        endTick,
      );
      return { type: "clear", tick };
    }
    default:
      throw new Error(`alch: replay event ${index} has unknown type "${type}"`);
  }
}

export function validateReplayRecording(value: unknown): ReplayRecording {
  if (!alchIsPlainObject(value)) {
    throw new Error("alch: replay recording must be an object");
  }
  alchAssertKnownKeys(value, ALCH_RECORDING_KEYS, "recording");

  if (value.version !== 1) {
    throw new Error("alch: replay version must be 1");
  }
  const presetId = alchRequireInt(
    value.presetId,
    "preset id",
    0,
    MAX_PRESET_ID,
  );
  const seed = alchRequireInt(value.seed, "seed", 0, Number.MAX_SAFE_INTEGER);
  const endTick = alchRequireInt(
    value.endTick,
    "end tick",
    0,
    REPLAY_LIMITS.MAX_TICKS,
  );
  const ambientDk = alchRequireInt(value.ambientDk, "ambient dk", 0, MAX_U16);
  const sun = alchRequireInt(value.sun, "sun", 0, MAX_U16);
  const gravityY = alchRequireInt(
    value.gravityY,
    "gravity y",
    I32_MIN,
    I32_MAX,
  );

  const rawEvents: unknown = value.events;
  if (!Array.isArray(rawEvents)) {
    throw new Error("alch: replay events must be an array");
  }
  const eventsInput: readonly unknown[] = rawEvents;
  if (eventsInput.length > REPLAY_LIMITS.MAX_COMMANDS) {
    throw new Error(
      `alch: replay exceeds ${REPLAY_LIMITS.MAX_COMMANDS} events`,
    );
  }

  const events: ReplayEvent[] = [];
  let previousTick = 0;
  for (let index = 0; index < eventsInput.length; index += 1) {
    const event = alchValidateReplayEvent(eventsInput[index], endTick, index);
    if (event.tick < previousTick) {
      throw new Error("alch: replay event ticks must be non-decreasing");
    }
    previousTick = event.tick;
    events.push(event);
  }

  return {
    version: 1,
    presetId,
    seed,
    endTick,
    ambientDk,
    sun,
    gravityY,
    events,
  };
}

export function replayRecordingAtTick(
  recording: ReplayRecording,
  tick: number,
): ReplayRecording {
  const normalized = validateReplayRecording(recording);
  assertFinite(tick, "tick");
  const clampedTick = Math.min(
    REPLAY_LIMITS.MAX_TICKS,
    Math.max(0, Math.floor(tick)),
  );
  const endTick = Math.min(normalized.endTick, clampedTick);
  const events: ReplayEvent[] = [];
  for (const event of normalized.events) {
    if (event.tick > endTick) {
      break;
    }
    events.push(copyEvent(event));
  }
  return {
    version: normalized.version,
    presetId: normalized.presetId,
    seed: normalized.seed,
    endTick,
    ambientDk: normalized.ambientDk,
    sun: normalized.sun,
    gravityY: normalized.gravityY,
    events,
  };
}

// ---------------------------------------------------------------------------
// .alch JSON export / import
// ---------------------------------------------------------------------------

export function exportReplayJson(rec: ReplayRecording): string {
  const normalized = validateReplayRecording(rec);
  const json = JSON.stringify(normalized) ?? "";
  if (json.length > REPLAY_LIMITS.MAX_RAW_BYTES) {
    throw new Error("alch: replay json exceeds size limit");
  }
  return json;
}

export function importReplayJson(json: string): ReplayRecording {
  if (json.length > REPLAY_LIMITS.MAX_RAW_BYTES) {
    throw new Error("alch: replay json exceeds size limit");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw new Error("alch: invalid replay json");
  }
  return validateReplayRecording(parsed);
}
