"use client";

import {
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useRef,
} from "react";
import styles from "../alchemy.module.css";

export interface DialScale {
  min: number;
  max: number;
  step?: number;
  stops?: readonly number[];
  logScale?: boolean;
}

export interface RotaryDialProps {
  id: string;
  label: string;
  value: number;
  min?: number;
  max?: number;
  step?: number;
  stops?: readonly number[];
  defaultValue: number;
  unit?: string;
  logScale?: boolean;
  formatValue?: (value: number) => string;
  onChange: (value: number) => void;
  onDetent?: (dir: 1 | -1) => void;
  compact?: boolean;
  disabled?: boolean;
}

type DialDirection = 1 | -1;
type DialEmitter = (next: number, direction?: DialDirection) => void;

interface Point {
  x: number;
  y: number;
}

interface TickMark {
  key: string;
  major: boolean;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

interface DialRuntime {
  scale: DialScale;
  disabled: boolean;
  emit: DialEmitter;
}

interface DragState {
  pointerId: number | undefined;
  startY: number;
  startFraction: number;
  fine: boolean;
}

const SWEEP_START = -135;
const SWEEP_END = 135;
const SWEEP_DEG = SWEEP_END - SWEEP_START;
const DIAL_CENTER = 50;
const TRACK_RADIUS = 36;
const TICK_INNER_MAJOR = 42;
const TICK_INNER_MINOR = 44.5;
const TICK_OUTER = 47.5;
const DEFAULT_TICK_COUNT = 25;
const MAX_STOP_TICKS = 25;
const WHEEL_THRESHOLD = 16;
const FINE_MULTIPLIER = 0.25;
const ACTIVE_ARC_MIN_FRACTION = 0.001;
const FLOAT_NOISE_DIGITS = 10;

function clampNumber(value: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, value));
}

function roundFloatNoise(value: number): number {
  return Number(value.toFixed(FLOAT_NOISE_DIGITS));
}

function isUsableStep(step: number | undefined): step is number {
  return typeof step === "number" && Number.isFinite(step) && step > 0;
}

function pointerMatches(
  drag: DragState,
  pointerId: number | undefined,
): boolean {
  if (pointerId === undefined || drag.pointerId === undefined) return true;
  return drag.pointerId === pointerId;
}

function nearestStopIndex(value: number, stops: readonly number[]): number {
  let bestIndex = 0;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (let index = 0; index < stops.length; index += 1) {
    const distance = Math.abs(stops[index] - value);
    if (distance < bestDistance) {
      bestDistance = distance;
      bestIndex = index;
    }
  }
  return bestIndex;
}

function usesLogScale(scale: DialScale, lo: number, hi: number): boolean {
  return scale.logScale === true && lo > 0 && hi > lo;
}

export function clampDialValue(value: number, scale: DialScale): number {
  const stops = scale.stops;
  if (stops && stops.length > 0) {
    if (!Number.isFinite(value)) return stops[0];
    return stops[nearestStopIndex(value, stops)];
  }
  const lo = Math.min(scale.min, scale.max);
  const hi = Math.max(scale.min, scale.max);
  if (!Number.isFinite(value)) return lo;
  // Log scales step multiplicatively, so their values must not be snapped to
  // the additive linear step grid; snapping would corrupt step round-trips.
  if (isUsableStep(scale.step) && !usesLogScale(scale, lo, hi)) {
    const snapped = lo + Math.round((value - lo) / scale.step) * scale.step;
    return clampNumber(roundFloatNoise(snapped), lo, hi);
  }
  return clampNumber(value, lo, hi);
}

export function stepDialValue(
  value: number,
  direction: DialDirection,
  scale: DialScale,
  multiplier = 1,
): number {
  const base = clampDialValue(value, scale);
  const safeMultiplier =
    typeof multiplier === "number" &&
    Number.isFinite(multiplier) &&
    multiplier > 0
      ? multiplier
      : 1;
  const stops = scale.stops;
  if (stops && stops.length > 0) {
    const index = nearestStopIndex(base, stops);
    const distance = Math.max(1, Math.round(safeMultiplier));
    const nextIndex = clampNumber(
      index + direction * distance,
      0,
      stops.length - 1,
    );
    return stops[nextIndex];
  }
  const lo = Math.min(scale.min, scale.max);
  const hi = Math.max(scale.min, scale.max);
  const step = isUsableStep(scale.step) ? scale.step : 1;
  if (usesLogScale(scale, lo, hi)) {
    // log detents stay multiplicative: the base is clamped to the range but
    // never snapped to the linear step grid (see clampDialValue), so repeated
    // steps round-trip cleanly.
    const currentFraction = Math.log(base / lo) / Math.log(hi / lo);
    const nextFraction =
      currentFraction + (direction * step * safeMultiplier) / (hi - lo);
    const boundedFraction = clampNumber(nextFraction, 0, 1);
    const stepped = lo * (hi / lo) ** boundedFraction;
    return clampNumber(roundFloatNoise(stepped), lo, hi);
  }
  const delta = direction * step * safeMultiplier;
  return clampDialValue(base + delta, scale);
}

function valueToFraction(value: number, scale: DialScale): number {
  const stops = scale.stops;
  if (stops && stops.length > 0) {
    if (stops.length === 1) return 0;
    const index = nearestStopIndex(clampDialValue(value, scale), stops);
    return index / (stops.length - 1);
  }
  const lo = Math.min(scale.min, scale.max);
  const hi = Math.max(scale.min, scale.max);
  if (hi <= lo) return 0;
  const safeValue = Number.isFinite(value) ? value : lo;
  const clamped = clampNumber(safeValue, lo, hi);
  if (scale.logScale && lo > 0) {
    return Math.log(clamped / lo) / Math.log(hi / lo);
  }
  return (clamped - lo) / (hi - lo);
}

function fractionToValue(fraction: number, scale: DialScale): number {
  const bounded = Number.isFinite(fraction) ? clampNumber(fraction, 0, 1) : 0;
  const stops = scale.stops;
  if (stops && stops.length > 0) {
    if (stops.length === 1) return stops[0];
    const index = clampNumber(
      Math.round(bounded * (stops.length - 1)),
      0,
      stops.length - 1,
    );
    return stops[index];
  }
  const lo = Math.min(scale.min, scale.max);
  const hi = Math.max(scale.min, scale.max);
  if (hi <= lo) return clampDialValue(lo, scale);
  if (scale.logScale && lo > 0) {
    return clampDialValue(lo * (hi / lo) ** bounded, scale);
  }
  return clampDialValue(lo + bounded * (hi - lo), scale);
}

function trimFixed(value: number, digits: number): string {
  const fixed = value.toFixed(digits);
  if (!fixed.includes(".")) return fixed;
  const trimmed = fixed.replace(/0+$/, "").replace(/\.$/, "");
  return trimmed === "-0" ? "0" : trimmed;
}

function defaultDialFormat(value: number, unit?: string): string {
  const safeValue = Number.isFinite(value) ? value : 0;
  const base = Number.isInteger(safeValue)
    ? String(safeValue)
    : trimFixed(safeValue, 2);
  if (!unit) return base;
  if (unit === "%" || unit === "x") return `${base}${unit}`;
  return `${base} ${unit}`;
}

function polarPoint(angleDeg: number, radius: number): Point {
  const radians = (angleDeg * Math.PI) / 180;
  return {
    x: DIAL_CENTER + radius * Math.sin(radians),
    y: DIAL_CENTER - radius * Math.cos(radians),
  };
}

function roundCoord(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function formatCoord(value: number): string {
  return value.toFixed(3);
}

function arcPath(startDeg: number, endDeg: number, radius: number): string {
  const start = polarPoint(startDeg, radius);
  const end = polarPoint(endDeg, radius);
  const largeArc = Math.abs(endDeg - startDeg) > 180 ? 1 : 0;
  const sweep = endDeg >= startDeg ? 1 : 0;
  return `M ${formatCoord(start.x)} ${formatCoord(start.y)} A ${radius} ${radius} 0 ${largeArc} ${sweep} ${formatCoord(end.x)} ${formatCoord(end.y)}`;
}

export function RotaryDial({
  id,
  label,
  value,
  min = 0,
  max = 100,
  step = 1,
  stops,
  defaultValue,
  unit,
  logScale = false,
  formatValue,
  onChange,
  onDetent,
  compact = false,
  disabled = false,
}: RotaryDialProps) {
  const scale: DialScale = { min, max, step, stops, logScale };
  const stopList = stops && stops.length > 0 ? stops : undefined;
  const lo = stopList ? stopList[0] : Math.min(min, max);
  const hi = stopList ? stopList[stopList.length - 1] : Math.max(min, max);
  const safeStep = isUsableStep(step) ? step : 1;

  const knobRef = useRef<HTMLDivElement | null>(null);
  const valueRef = useRef(value);
  const dragRef = useRef<DragState | null>(null);
  const wheelAccumRef = useRef(0);

  const emit = useCallback<DialEmitter>(
    (next, direction) => {
      if (disabled) return;
      const previous = valueRef.current;
      if (next === previous) return;
      valueRef.current = next;
      onChange(next);
      onDetent?.(direction ?? (next > previous ? 1 : -1));
    },
    [disabled, onChange, onDetent],
  );

  const latestRef = useRef<DialRuntime>({ scale, disabled, emit });

  useEffect(() => {
    valueRef.current = value;
  }, [value]);

  useEffect(() => {
    latestRef.current = { scale, disabled, emit };
  });

  useEffect(() => {
    const el = knobRef.current;
    if (!el) return;
    const handleWheel = (event: WheelEvent) => {
      const runtime = latestRef.current;
      if (runtime.disabled) return;
      // ctrl+wheel is browser pinch zoom; leave it to the browser.
      if (event.ctrlKey) return;
      event.preventDefault();
      // Normalize line and page deltas to pixel equivalents so trackpads,
      // mice and keyboards all cross the same detent threshold.
      let delta = event.deltaY;
      if (event.deltaMode === 1) {
        delta *= 16;
      } else if (event.deltaMode === 2) {
        delta *= 120;
      }
      if (!Number.isFinite(delta) || delta === 0) return;
      wheelAccumRef.current += delta;
      if (Math.abs(wheelAccumRef.current) < WHEEL_THRESHOLD) return;
      const direction: DialDirection = wheelAccumRef.current < 0 ? 1 : -1;
      wheelAccumRef.current = 0;
      const runtimeStops = runtime.scale.stops;
      const hasStopList = runtimeStops !== undefined && runtimeStops.length > 0;
      const multiplier = event.shiftKey && !hasStopList ? FINE_MULTIPLIER : 1;
      const next = stepDialValue(
        valueRef.current,
        direction,
        runtime.scale,
        multiplier,
      );
      runtime.emit(next, direction);
    };
    el.addEventListener("wheel", handleWheel, { passive: false });
    return () => {
      el.removeEventListener("wheel", handleWheel);
    };
  }, []);

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (disabled) return;
    if (event.pointerType === "mouse" && event.button !== 0) return;
    const el = event.currentTarget;
    const current = clampDialValue(valueRef.current, scale);
    dragRef.current = {
      pointerId: event.pointerId,
      startY: event.clientY,
      startFraction: valueToFraction(current, scale),
      fine: event.shiftKey,
    };
    if (typeof el.setPointerCapture === "function") {
      try {
        el.setPointerCapture(event.pointerId);
      } catch {
        // jsdom and older engines may not implement pointer capture
      }
    }
  };

  const finishPointer = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || !pointerMatches(drag, event.pointerId)) return;
    dragRef.current = null;
    const el = event.currentTarget;
    if (typeof el.releasePointerCapture === "function") {
      try {
        el.releasePointerCapture(event.pointerId);
      } catch {
        // capture may already be released
      }
    }
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || !pointerMatches(drag, event.pointerId)) return;
    if (disabled) return;
    event.preventDefault();
    const span = compact ? 120 : 160;
    const fine = event.shiftKey || drag.fine;
    const rawFraction =
      drag.startFraction +
      ((drag.startY - event.clientY) / span) * (fine ? FINE_MULTIPLIER : 1);
    const next = fractionToValue(rawFraction, scale);
    emit(next);
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (disabled) return;
    const base = clampDialValue(valueRef.current, scale);
    const totalSteps = stopList
      ? Math.max(1, stopList.length - 1)
      : Math.max(1, Math.round((hi - lo) / safeStep));
    // page jumps move three detents or ten percent of the range
    const pageJump = stopList
      ? 3
      : totalSteps > 30
        ? Math.max(1, Math.round(totalSteps * 0.1))
        : 3;
    const fineMultiplier = !stopList && event.shiftKey ? FINE_MULTIPLIER : 1;
    switch (event.key) {
      case "ArrowUp":
      case "ArrowRight": {
        event.preventDefault();
        emit(stepDialValue(base, 1, scale, fineMultiplier), 1);
        break;
      }
      case "ArrowDown":
      case "ArrowLeft": {
        event.preventDefault();
        emit(stepDialValue(base, -1, scale, fineMultiplier), -1);
        break;
      }
      case "PageUp": {
        event.preventDefault();
        emit(stepDialValue(base, 1, scale, pageJump), 1);
        break;
      }
      case "PageDown": {
        event.preventDefault();
        emit(stepDialValue(base, -1, scale, pageJump), -1);
        break;
      }
      case "Home": {
        event.preventDefault();
        const target = clampDialValue(lo, scale);
        emit(target, target < base ? -1 : 1);
        break;
      }
      case "End": {
        event.preventDefault();
        const target = clampDialValue(hi, scale);
        emit(target, target < base ? -1 : 1);
        break;
      }
      default:
        break;
    }
  };

  const handleDoubleClick = () => {
    if (disabled) return;
    emit(clampDialValue(defaultValue, scale));
  };

  const shownValue = clampDialValue(value, scale);
  const fraction = clampNumber(valueToFraction(shownValue, scale), 0, 1);
  const displayText = formatValue
    ? formatValue(shownValue)
    : defaultDialFormat(shownValue, unit);
  const rawNeedleAngle = SWEEP_START + SWEEP_DEG * fraction;
  const needleAngle = Math.round(rawNeedleAngle * 100) / 100;
  const trackPath = arcPath(SWEEP_START, SWEEP_END, TRACK_RADIUS);
  const activePath = arcPath(
    SWEEP_START,
    SWEEP_START + SWEEP_DEG * fraction,
    TRACK_RADIUS,
  );
  const showActiveArc = fraction > ACTIVE_ARC_MIN_FRACTION;
  const activeArcClass = [styles.dialActiveArc, styles.dialArc]
    .filter(Boolean)
    .join(" ");

  const homeValue = clampDialValue(defaultValue, scale);
  const homeFraction = clampNumber(valueToFraction(homeValue, scale), 0, 1);
  const homePoint = polarPoint(
    SWEEP_START + SWEEP_DEG * homeFraction,
    TRACK_RADIUS,
  );

  const tickCount =
    stopList && stopList.length <= MAX_STOP_TICKS
      ? stopList.length
      : DEFAULT_TICK_COUNT;
  const tickIntervals = Math.max(0, tickCount - 1);
  const majorEvery = tickIntervals >= 8 ? Math.round(tickIntervals / 4) : 1;
  const ticks: TickMark[] = [];
  for (let index = 0; index < tickCount; index += 1) {
    const tickFraction = tickIntervals > 0 ? index / tickIntervals : 0;
    const angle = SWEEP_START + SWEEP_DEG * tickFraction;
    const major =
      index === 0 ||
      index === tickIntervals ||
      (majorEvery > 0 && index % majorEvery === 0);
    const innerRadius = major ? TICK_INNER_MAJOR : TICK_INNER_MINOR;
    const from = polarPoint(angle, innerRadius);
    const to = polarPoint(angle, TICK_OUTER);
    ticks.push({
      key: angle.toFixed(3),
      major,
      x1: roundCoord(from.x),
      y1: roundCoord(from.y),
      x2: roundCoord(to.x),
      y2: roundCoord(to.y),
    });
  }

  const cardClass = compact
    ? `${styles.dialCard} ${styles.dialCompact}`
    : styles.dialCard;

  return (
    <div
      className={cardClass}
      data-disabled={disabled ? "true" : undefined}
      data-dial={id}
    >
      <div
        ref={knobRef}
        id={id}
        className={styles.dialKnob}
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-label={label}
        aria-valuemin={lo}
        aria-valuemax={hi}
        aria-valuenow={shownValue}
        aria-valuetext={displayText}
        aria-orientation="vertical"
        aria-disabled={disabled ? true : undefined}
        data-dial-id={id}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={finishPointer}
        onPointerCancel={finishPointer}
        onLostPointerCapture={finishPointer}
        onKeyDown={handleKeyDown}
        onDoubleClick={handleDoubleClick}
      >
        <svg
          className={styles.dialSvg}
          viewBox="0 0 100 100"
          aria-hidden="true"
          focusable="false"
        >
          <path
            className={styles.dialTrack}
            d={trackPath}
            fill="none"
            stroke="currentColor"
            strokeWidth={1}
            strokeLinecap="round"
          />
          {showActiveArc ? (
            <path
              className={activeArcClass}
              d={activePath}
              fill="none"
              stroke="currentColor"
              strokeWidth={2}
              strokeLinecap="round"
            />
          ) : null}
          {ticks.map((tick) => (
            <line
              key={tick.key}
              className={tick.major ? styles.dialTickMajor : styles.dialTick}
              x1={tick.x1}
              y1={tick.y1}
              x2={tick.x2}
              y2={tick.y2}
              stroke="currentColor"
              strokeWidth={tick.major ? 1.3 : 0.8}
            />
          ))}
          <circle
            className={styles.dialHomePip}
            cx={roundCoord(homePoint.x)}
            cy={roundCoord(homePoint.y)}
            r={1.8}
            fill="currentColor"
          />
          <circle
            className={styles.dialCap}
            cx="50"
            cy="50"
            r="31"
            fill="currentColor"
          />
          <g transform={`rotate(${needleAngle} 50 50)`}>
            <line
              className={styles.dialNeedle}
              x1="50"
              y1="50"
              x2="50"
              y2="23"
              stroke="currentColor"
              strokeWidth={1.6}
              strokeLinecap="round"
            />
          </g>
        </svg>
      </div>
      <div className={styles.dialMeta}>
        <span className={styles.dialLabel}>{label}</span>
        <span className={styles.dialValue}>{displayText}</span>
      </div>
    </div>
  );
}

export default RotaryDial;
