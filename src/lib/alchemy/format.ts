/**
 * Pure display formatters and inspect-buffer decoding for the alchemy lab.
 *
 * Every function here is deterministic, locale-independent and free of
 * runtime imports so it can be unit-tested in isolation and shared by the
 * WebGL UI, the replay inspector and the WASM bridge.
 *
 * Units
 * - Temperature is integer deci-Kelvin (dK): 2950 = 295.0 K. Engine bounds
 *   are MIN_TEMP = 50 dK and MAX_TEMP = 80000 dK; formatters print whatever
 *   value they are handed rather than clamping to those bounds.
 * - Pressure raw is an i16-range delta in pascals around standard
 *   atmosphere: kPa = 101.3 + raw / 1000 (raw = 0 -> "101.3 kPa").
 * - Charge is a signed byte in 0.1 V quanta: raw 128 (biased) = 0 V, so the
 *   signed range [-128, 127] covers -12.80 V .. +12.70 V.
 * - Light channels are 12-bit 0..4095, scaled to 8-bit 0..255.
 * - Mass is an integer unit count printed in a 6-digit space-padded field.
 * - Checksums are two i32 words (lo, hi) printed high word first, i.e.
 *   hex of (hi << 32) | lo, 16 lowercase digits. BigInt is avoided because
 *   the project targets ES2017.
 */

export interface InspectReading {
  x: number;
  y: number;
  valid: boolean;
  mat: number;
  variant: number;
  life: number;
  flags: number;
  mass: number;
  vx: number;
  vy: number;
  charge: number;
  tempDk: number;
  enthalpy: number;
  store: number;
  pressure: number;
  lightR: number;
  lightG: number;
  lightB: number;
  o2: number;
}

type SignMode = "auto" | "always";

const INSPECT_SLOTS = 16;
const GRID_W = 512;
const GRID_H = 320;

/** 0 C in centi-Kelvin (273.15 K * 100). */
const ZERO_CELSIUS_CENTI_KELVIN = 27315;

/** Standard atmosphere in pascals; 1 raw pressure unit is 1 Pa. */
const STANDARD_PRESSURE_PA = 101300;

/** 0.1 V per charge quantum expressed in hundredths of a volt. */
const VOLTAGE_HUNDREDTHS_PER_QUANTUM = 10;

const LIGHT_CHANNEL_MAX = 4095;
const LIGHT_CHANNEL_BITS = 255;

const MASS_MAX = 999999;
const MASS_DIGITS = 6;

const BYTE_UNITS: readonly string[] = ["B", "kB", "MB", "GB", "TB", "PB"];
const BYTE_SCALE = 1024;

/** Round a finite number to the nearest integer; non-finite becomes 0. */
function toInt(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  const rounded = Math.round(value);
  return rounded === 0 ? 0 : rounded;
}

/**
 * Integer division rounding halves away from zero. The result is never -0
 * and is always an integer (numerator and denominator are integers).
 */
function roundHalfAway(numerator: number, denominator: number): number {
  const sign = numerator < 0 ? -1 : 1;
  const magnitude = Math.abs(numerator);
  const quotient = Math.floor((magnitude + denominator / 2) / denominator);
  if (quotient === 0) {
    return 0;
  }
  return sign * quotient;
}

function signPrefix(value: number, mode: SignMode): string {
  if (value < 0) {
    return "-";
  }
  if (mode === "always") {
    return "+";
  }
  return "";
}

/**
 * Format an integer count of 10^-decimals units as fixed-point text.
 * "auto" prints a minus for negatives and no plus otherwise; "always" adds
 * an explicit "+" for zero and positive values. Never prints "-0.0".
 */
function formatFixedUnits(
  units: number,
  decimals: number,
  mode: SignMode,
): string {
  const prefix = signPrefix(units, mode);
  const magnitude = Math.abs(units);
  const scale = 10 ** decimals;
  const whole = Math.floor(magnitude / scale);
  const fraction = magnitude - whole * scale;
  const fractionText = String(fraction).padStart(decimals, "0");
  return `${prefix}${whole}.${fractionText}`;
}

function u32ToHex(word: number): string {
  return (word >>> 0).toString(16).padStart(8, "0");
}

function lightChannelToByte(channel: number): string {
  const safe = Number.isNaN(channel)
    ? 0
    : Math.min(LIGHT_CHANNEL_MAX, Math.max(0, channel));
  const scaled = Math.round((safe * LIGHT_CHANNEL_BITS) / LIGHT_CHANNEL_MAX);
  return String(scaled).padStart(3, "0");
}

function readSlot(buf: Int32Array, index: number): number {
  // Undefined, null, NaN and infinities all coerce to 0 under `| 0`.
  return buf[index] | 0;
}

function isGridPoint(x: number, y: number): boolean {
  return (
    Number.isInteger(x) &&
    Number.isInteger(y) &&
    x >= 0 &&
    x < GRID_W &&
    y >= 0 &&
    y < GRID_H
  );
}

function emptyReading(x: number, y: number): InspectReading {
  return {
    x,
    y,
    valid: false,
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
  };
}

/** 2950 dK -> "295.0 K". Negative and below-absolute-zero inputs keep their sign. */
export function formatTempKelvin(tempDk: number): string {
  const deciKelvin = toInt(tempDk);
  return `${formatFixedUnits(deciKelvin, 1, "auto")} K`;
}

/** 2950 dK -> "+21.9 °C"; explicit sign, half-away-from-zero rounding. */
export function formatTempCelsius(tempDk: number): string {
  const centiCelsius = toInt(tempDk * 10) - ZERO_CELSIUS_CENTI_KELVIN;
  const tenthsCelsius = roundHalfAway(centiCelsius, 10);
  return `${formatFixedUnits(tenthsCelsius, 1, "always")} °C`;
}

/** 2950 dK -> "295.0 K / +21.9 °C" for the 20-character probe cell. */
export function formatTempPair(tempDk: number): string {
  return `${formatTempKelvin(tempDk)} / ${formatTempCelsius(tempDk)}`;
}

/** 0 -> "101.3 kPa"; each raw unit is +1 Pa around standard atmosphere. */
export function formatPressureKpa(pressureRaw: number): string {
  const pascals = STANDARD_PRESSURE_PA + toInt(pressureRaw);
  const tenthsKpa = roundHalfAway(pascals, 100);
  return `${formatFixedUnits(tenthsKpa, 1, "auto")} kPa`;
}

/** 0 -> "+0.00 V"; 127 -> "+12.70 V"; -128 -> "-12.80 V". */
export function formatVoltage(chargeSigned: number): string {
  const quanta = toInt(chargeSigned);
  const hundredths = quanta * VOLTAGE_HUNDREDTHS_PER_QUANTUM;
  return `${formatFixedUnits(hundredths, 2, "always")} V`;
}

/** 12-bit channels scaled to 3-digit 8-bit decimal: "000,000,000". */
export function formatLightRgb(r: number, g: number, b: number): string {
  return `${lightChannelToByte(r)},${lightChannelToByte(g)},${lightChannelToByte(b)}`;
}

/** 24 -> "    24 u"; clamped to 0..999999 and space-padded to 6 digits. */
export function formatMass(mass: number): string {
  const safe = Number.isNaN(mass) ? 0 : Math.min(MASS_MAX, Math.max(0, mass));
  const rounded = Math.round(safe);
  const clamped = Math.min(MASS_MAX, Math.max(0, rounded));
  return `${String(clamped).padStart(MASS_DIGITS, " ")} u`;
}

/**
 * 16 lowercase hex digits, high word first, i.e. the u64 value (hi << 32) | lo.
 * Signed i32 inputs are reinterpreted as unsigned via `>>> 0`. BigInt is not
 * used because the project targets ES2017.
 */
export function formatChecksumHex(lo: number, hi: number): string {
  return `${u32ToHex(hi)}${u32ToHex(lo)}`;
}

/**
 * Human-readable byte size using 1024-based steps labelled B/kB/MB/GB/TB/PB.
 * Bytes print as integers; larger units use up to two decimals with trailing
 * zeros trimmed to at least one decimal: 0 -> "0 B", 1024 -> "1.0 kB",
 * 1500000 -> "1.43 MB". Non-finite and negative inputs become "0 B".
 */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return "0 B";
  }
  if (bytes < BYTE_SCALE) {
    const rounded = Math.round(bytes);
    if (rounded < BYTE_SCALE) {
      return `${rounded} B`;
    }
  }
  let value = bytes;
  let unit = 0;
  while (value >= BYTE_SCALE && unit < BYTE_UNITS.length - 1) {
    value /= BYTE_SCALE;
    unit += 1;
  }
  let text = value.toFixed(2);
  if (text.includes(".")) {
    text = text.replace(/0+$/, "");
    if (text.endsWith(".")) {
      text += "0";
    }
  }
  return `${text} ${BYTE_UNITS[unit]}`;
}

/**
 * Decode the 16-slot inspect buffer produced by `alchemy_inspect`.
 *
 * Slots: [mat, variant, life, flags, mass, vx_signed, vy_signed,
 * charge_signed, temp_dK, enthalpy, store, pressure, light_r, light_g,
 * light_b, o2]. Slots 5, 6 and 7 are already signed i32 values from the WASM
 * bridge, so they are copied directly and never re-biased.
 *
 * A reading is valid only when the buffer has at least 16 slots and (x, y) is
 * an integer grid point inside 512x320. Invalid requests never throw; they
 * return a fully populated all-zero reading carrying the requested x and y
 * with `valid: false`.
 */
export function decodeInspectBuffer(
  buf: Int32Array,
  x: number,
  y: number,
): InspectReading {
  const hasBuffer =
    buf != null &&
    typeof buf.length === "number" &&
    buf.length >= INSPECT_SLOTS;
  if (!hasBuffer || !isGridPoint(x, y)) {
    return emptyReading(x, y);
  }
  return {
    x,
    y,
    valid: true,
    mat: readSlot(buf, 0),
    variant: readSlot(buf, 1),
    life: readSlot(buf, 2),
    flags: readSlot(buf, 3),
    mass: readSlot(buf, 4),
    vx: readSlot(buf, 5),
    vy: readSlot(buf, 6),
    charge: readSlot(buf, 7),
    tempDk: readSlot(buf, 8),
    enthalpy: readSlot(buf, 9),
    store: readSlot(buf, 10),
    pressure: readSlot(buf, 11),
    lightR: readSlot(buf, 12),
    lightG: readSlot(buf, 13),
    lightB: readSlot(buf, 14),
    o2: readSlot(buf, 15),
  };
}
