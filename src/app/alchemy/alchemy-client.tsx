"use client";

import type {
  ComponentType,
  KeyboardEvent as ReactKeyboardEvent,
  SVGProps,
} from "react";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { AlchemyAudioFoley } from "@/lib/alchemy/audio-foley";
import { formatChecksumHex, type InspectReading } from "@/lib/alchemy/format";
import { DEFAULT_HOTBAR_IDS, getMaterial } from "@/lib/alchemy/materials";
import {
  BLANK_VESSEL_PRESET_ID,
  decodeReplayHash,
  encodeReplayHash,
  exportReplayJson,
  importReplayJson,
  REPLAY_LIMITS,
  ReplayRecorder,
  type ReplayRecording,
  ReplayRunner,
  validateReplayRecording,
} from "@/lib/alchemy/replay";
import {
  getScene,
  LENSES,
  type LensId,
  SCENES,
  type SceneSpec,
  TOOLS,
  type ToolId,
  type ToolSpec,
} from "@/lib/alchemy/scenes";
import {
  type AlchemyWasmBridge,
  HEADER_SLOTS,
  loadAlchemyWasm,
  SIM_H,
  SIM_W,
} from "@/lib/alchemy/wasm-bridge";
import {
  type AlchemyPresenter,
  createAlchemyPresenter,
  type PresenterCursor,
} from "@/lib/alchemy/webgl-presenter";
import styles from "./alchemy.module.css";
import {
  ArcIcon,
  BloomIcon,
  CameraIcon,
  ClearIcon,
  CoolIcon,
  EraseIcon,
  FillIcon,
  HeatIcon,
  NextIcon,
  PauseIcon,
  PipetteIcon,
  PlayIcon,
  PourIcon,
  PrevIcon,
  ResetIcon,
  ShareIcon,
  SprayIcon,
  StepIcon,
  VolumeOffIcon,
  VolumeOnIcon,
  VortexIcon,
} from "./components/icons";
import { LensLegendStrip } from "./components/lens-legend";
import { MicroscopeProbe } from "./components/microscope-probe";
import { RotaryDial } from "./components/rotary-dial";
import { SpecimenTray } from "./components/specimen-tray";

const WASM_URL = "/alchemy/alchemy.wasm";
const STEP_SECONDS = 1 / 60;
const MAX_FRAME_DT_MS = 100;
const MAX_CATCHUP_STEPS = 4;
const LIVE_COMMIT_INTERVAL_MS = 66;
const INSPECT_INTERVAL_MS = 33;
const CHECKSUM_INTERVAL_MS = 500;
const FPS_WINDOW_MS = 500;
const KB_STEP = 4;
const KB_FAST_STEP = 16;
const MIN_BRUSH = 1;
const MAX_BRUSH = 24;
const DEFAULT_BRUSH = 6;
const MAX_MAT_ID = 120;
const HOTBAR_SLOTS = 9;
const HOTBAR_KEY = "alchemy.hotbar.v1";
const DEFAULT_VOLUME_PCT = 75;
const WHEEL_THRESHOLD = 16;
const SPEED_STOPS = [0.25, 0.5, 1, 2, 4] as const;
const AMBIENT_STOPS = [
  70, 90, 110, 140, 175, 215, 255, 295, 340, 400, 480, 580, 700, 840, 1000,
  1200,
] as const;

const TOOL_ICONS: Record<ToolId, ComponentType<SVGProps<SVGSVGElement>>> = {
  pour: PourIcon,
  fill: FillIcon,
  spray: SprayIcon,
  erase: EraseIcon,
  heat: HeatIcon,
  cool: CoolIcon,
  arc: ArcIcon,
  vortex: VortexIcon,
  pipette: PipetteIcon,
};

interface ShortcutRow {
  keys: string;
  label: string;
}

const SHORTCUT_ROWS: readonly ShortcutRow[] = [
  { keys: "space", label: "play or pause" },
  { keys: ".", label: "step one tick" },
  { keys: "R", label: "reset scene" },
  { keys: "shift+R", label: "clear vessel" },
  { keys: "B", label: "pour tool" },
  { keys: "shift+B", label: "toggle pour and fill" },
  { keys: "S", label: "spray tool" },
  { keys: "E", label: "erase tool" },
  { keys: "H", label: "heat tool" },
  { keys: "C", label: "cool tool" },
  { keys: "A", label: "arc tool" },
  { keys: "V", label: "vortex tool" },
  { keys: "I", label: "pipette tool" },
  { keys: "1..9", label: "choose hotbar slot" },
  { keys: "shift+1..9", label: "pin active specimen to slot" },
  { keys: "/", label: "focus specimen search" },
  { keys: "[ ]", label: "brush radius down or up" },
  { keys: "shift+[ ]", label: "previous or next scene" },
  { keys: "- =", label: "speed down or up" },
  { keys: "L", label: "next lens" },
  { keys: "shift+L", label: "previous lens" },
  { keys: "F1..F6", label: "pick lens directly" },
  { keys: "alt+1..6", label: "pick lens directly" },
  { keys: "M", label: "mute or unmute audio" },
  { keys: "shift+P", label: "save png" },
  { keys: "shift+C", label: "copy share link" },
  { keys: "shift+X", label: "exit replay" },
  { keys: "Arrows + Enter", label: "move reticle and paint on focused vessel" },
  { keys: "?", label: "open or close this drawer" },
];

const SHORTCUT_SPLIT = Math.ceil(SHORTCUT_ROWS.length / 2);

interface LiveSnapshot {
  reading: InspectReading | null;
  fps: number;
  tick: number;
  activeChunks: number;
  activeCells: number;
  checksumHex: string;
  reactionsTick: number;
  raysTraced: number;
  arcsFired: number;
  replayTick: number;
}

const INITIAL_LIVE: LiveSnapshot = {
  reading: null,
  fps: 0,
  tick: 0,
  activeChunks: 0,
  activeCells: 0,
  checksumHex: "0000000000000000",
  reactionsTick: 0,
  raysTraced: 0,
  arcsFired: 0,
  replayTick: 0,
};

interface LiveStore {
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => LiveSnapshot;
  set: (next: LiveSnapshot) => void;
}

function liveSnapshotsEqual(a: LiveSnapshot, b: LiveSnapshot): boolean {
  return (
    a.reading === b.reading &&
    a.fps === b.fps &&
    a.tick === b.tick &&
    a.activeChunks === b.activeChunks &&
    a.activeCells === b.activeCells &&
    a.checksumHex === b.checksumHex &&
    a.reactionsTick === b.reactionsTick &&
    a.raysTraced === b.raysTraced &&
    a.arcsFired === b.arcsFired &&
    a.replayTick === b.replayTick
  );
}

function createLiveStore(): LiveStore {
  let snapshot: LiveSnapshot = INITIAL_LIVE;
  const listeners = new Set<() => void>();
  return {
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => snapshot,
    set: (next) => {
      if (liveSnapshotsEqual(snapshot, next)) {
        return;
      }
      snapshot = next;
      for (const listener of listeners) {
        listener();
      }
    },
  };
}

function getInitialLive(): LiveSnapshot {
  return INITIAL_LIVE;
}

function useLiveSnapshot(store: LiveStore): LiveSnapshot {
  return useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    getInitialLive,
  );
}

interface ReplaySession {
  endTick: number;
  eventCount: number;
  seed: number;
  presetId: number;
}

interface EngineInfo {
  wasmBytes: number;
  wasmGzip: number;
  wasmBrotli: number;
  wasmTransfer: number;
}

interface StudioRuntime {
  bridge: AlchemyWasmBridge;
  presenter: AlchemyPresenter;
  audio: AlchemyAudioFoley;
  recorder: ReplayRecorder;
  runner: ReplayRunner | null;
  currentRecording: ReplayRecording | null;
  seekAbort: AbortController | null;
  seeking: boolean;
  seekTick: number | null;
  replayDoneNotified: boolean;
  dirty: boolean;
  cursorDirty: boolean;
  requestClockReset: boolean;
  offscreen: boolean;
  hidden: boolean;
  contextLost: boolean;
  darkMode: boolean;
  ringColor: string;
  reducedMotion: boolean;
  fps: number;
  hoverX: number | null;
  hoverY: number | null;
  hoverActive: boolean;
  lastHoverCell: number;
  lastInspectAt: number;
  cursor: { x: number; y: number; visible: boolean };
  activePointerId: number | null;
  lastX: number;
  lastY: number;
  tick: () => number;
  inspectAt: (x: number, y: number) => InspectReading | null;
  commitLive: () => void;
  selectMaterial: (id: number) => void;
  resetWorld: (
    scene: SceneSpec,
    seed: number,
    ambientDk: number,
    sunPct: number,
    gravityY: number,
  ) => void;
  clearWorld: (
    seed: number,
    ambientDk: number,
    sunPct: number,
    gravityY: number,
  ) => void;
  startReplay: (recording: ReplayRecording) => void;
  exitReplay: () => void;
  seekReplay: (targetTick: number) => void;
}

interface LatestState {
  sceneId: number;
  seed: number;
  lens: LensId;
  tool: ToolId;
  activeMatId: number;
  brushRadius: number;
  speed: number;
  ambientK: number;
  sunPct: number;
  playing: boolean;
  bloomOn: boolean;
  audioMuted: boolean;
  volumePct: number;
  hotbarIds: number[];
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

function describeError(error: unknown): string {
  if (error instanceof Error && error.message.length > 0) {
    return error.message;
  }
  return String(error);
}

function nearestAmbientStop(kelvin: number): number {
  if (!Number.isFinite(kelvin)) {
    return 295;
  }
  let best: number = AMBIENT_STOPS[0];
  let bestDistance = Math.abs(best - kelvin);
  for (const stop of AMBIENT_STOPS) {
    const distance = Math.abs(stop - kelvin);
    if (distance < bestDistance) {
      best = stop;
      bestDistance = distance;
    }
  }
  return best;
}

function nearestSpeedIndex(speed: number): number {
  let bestIndex = 2;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (let index = 0; index < SPEED_STOPS.length; index += 1) {
    const distance = Math.abs(SPEED_STOPS[index] - speed);
    if (distance < bestDistance) {
      bestDistance = distance;
      bestIndex = index;
    }
  }
  return bestIndex;
}

function formatSeed(seed: number): string {
  const safe = Number.isFinite(seed) ? Math.max(0, Math.trunc(seed)) : 0;
  return `0x${safe.toString(16)}`;
}

function padCount(value: number, width: number): string {
  const safe = Number.isFinite(value) ? Math.max(0, Math.round(value)) : 0;
  return String(safe).padStart(width, "0");
}

function randomSeed32(): number {
  try {
    if (
      typeof crypto !== "undefined" &&
      typeof crypto.getRandomValues === "function"
    ) {
      const words = new Uint32Array(1);
      crypto.getRandomValues(words);
      const value = words[0];
      if (typeof value === "number" && value > 0) {
        return value;
      }
    }
  } catch {
    // fall through to Math.random
  }
  const fallback = Math.floor(Math.random() * 0xffffffff) + 1;
  return fallback >>> 0;
}

function sanitizeHotbar(value: unknown): number[] | null {
  if (!Array.isArray(value)) {
    return null;
  }
  const next = [...DEFAULT_HOTBAR_IDS];
  let seen = false;
  for (let index = 0; index < HOTBAR_SLOTS; index += 1) {
    const raw: unknown = value[index];
    if (
      typeof raw === "number" &&
      Number.isInteger(raw) &&
      raw >= 0 &&
      raw <= MAX_MAT_ID
    ) {
      next[index] = raw;
      seen = true;
    }
  }
  return seen ? next : null;
}

function readHotbar(): number[] {
  try {
    const storage = window.localStorage;
    const raw = storage.getItem(HOTBAR_KEY);
    if (!raw) {
      return [...DEFAULT_HOTBAR_IDS];
    }
    const parsed: unknown = JSON.parse(raw);
    return sanitizeHotbar(parsed) ?? [...DEFAULT_HOTBAR_IDS];
  } catch {
    return [...DEFAULT_HOTBAR_IDS];
  }
}

function writeHotbar(ids: readonly number[]): void {
  try {
    window.localStorage.setItem(HOTBAR_KEY, JSON.stringify(ids));
  } catch {
    // storage can be unavailable in private mode or when full
  }
}

function findTool(toolId: ToolId): ToolSpec {
  for (const tool of TOOLS) {
    if (tool.id === toolId) {
      return tool;
    }
  }
  return TOOLS[0];
}

function simCoords(
  canvas: HTMLCanvasElement,
  clientX: number,
  clientY: number,
): { x: number; y: number } {
  const rect = canvas.getBoundingClientRect();
  const width = rect.width > 0 ? rect.width : SIM_W;
  const height = rect.height > 0 ? rect.height : SIM_H;
  const x = Math.floor(((clientX - rect.left) / width) * SIM_W);
  const y = Math.floor(((clientY - rect.top) / height) * SIM_H);
  return {
    x: clampInt(x, 0, SIM_W - 1),
    y: clampInt(y, 0, SIM_H - 1),
  };
}

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  if (target.isContentEditable) {
    return true;
  }
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

const NATIVE_ACTIVATION_SELECTOR =
  'button, a[href], summary, [role="button"], [role="tab"], [role="option"], [role="checkbox"], [role="radio"], [role="switch"], [role="menuitem"]';

const SHIFTED_DIGITS = "!@#$%^&*(";

function isNativeInteractive(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) {
    return false;
  }
  return Boolean(target.closest(NATIVE_ACTIVATION_SELECTOR));
}

function digitSlot(event: KeyboardEvent): number | null {
  const codeMatch = /^(?:Digit|Numpad)([1-9])$/.exec(event.code);
  if (codeMatch) {
    return Number(codeMatch[1]) - 1;
  }
  if (event.key.length === 1) {
    if (event.key >= "1" && event.key <= "9") {
      return Number(event.key) - 1;
    }
    const shiftedIndex = SHIFTED_DIGITS.indexOf(event.key);
    if (event.shiftKey && shiftedIndex >= 0) {
      return shiftedIndex;
    }
  }
  return null;
}

function isBracketLeft(event: KeyboardEvent): boolean {
  return event.code === "BracketLeft" || event.key === "[" || event.key === "{";
}

function isBracketRight(event: KeyboardEvent): boolean {
  return (
    event.code === "BracketRight" || event.key === "]" || event.key === "}"
  );
}

function readDarkMode(): boolean {
  return document.documentElement.classList.contains("dark");
}

function readRingColor(): string {
  try {
    const value = getComputedStyle(document.documentElement)
      .getPropertyValue("--rose-deep")
      .trim();
    return value;
  } catch {
    return "";
  }
}

function downloadBlob(blob: Blob, filename: string): void {
  if (typeof URL.createObjectURL !== "function") {
    throw new Error("browser downloads are unavailable");
  }
  const url = URL.createObjectURL(blob);
  try {
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    link.rel = "noopener";
    link.style.display = "none";
    document.body.appendChild(link);
    link.click();
    link.remove();
  } finally {
    setTimeout(() => {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // object url already revoked
      }
    }, 1000);
  }
}

function VesselProbe({ store }: { store: LiveStore }) {
  const live = useLiveSnapshot(store);
  return (
    <MicroscopeProbe
      reading={live.reading}
      fps={live.fps}
      tick={live.tick}
      activeChunks={live.activeChunks}
      activeCells={live.activeCells}
      checksumHex={live.checksumHex}
    />
  );
}

function ReplayBar({
  store,
  session,
  onSeek,
  onExit,
}: {
  store: LiveStore;
  session: ReplaySession;
  onSeek: (tick: number) => void;
  onExit: () => void;
}) {
  const live = useLiveSnapshot(store);
  const maxTick = Math.max(0, session.endTick);
  const currentTick = clampInt(live.replayTick, 0, maxTick);
  return (
    <div className={styles.replayBar}>
      <span>replay</span>
      <input
        type="range"
        className={styles.replayProgress}
        min={0}
        max={maxTick}
        step={1}
        value={currentTick}
        aria-label="replay position"
        onChange={(event) => onSeek(Number(event.target.value))}
      />
      <output>{`tick ${currentTick} / ${maxTick}`}</output>
      <button type="button" className={styles.drawerBtn} onClick={onExit}>
        exit replay
      </button>
    </div>
  );
}

function ShortcutTable({
  rows,
  caption,
}: {
  rows: readonly ShortcutRow[];
  caption?: string;
}) {
  return (
    <table className={styles.shortcutTable}>
      {caption ? <caption>{caption}</caption> : null}
      <thead>
        <tr>
          <th scope="col">key</th>
          <th scope="col">action</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.keys}>
            <th scope="row">
              <kbd>{row.keys}</kbd>
            </th>
            <td>{row.label}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function formatRawWasmSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return "0 B raw";
  }
  if (bytes < 1000) {
    return `${Math.round(bytes)} B raw`;
  }
  return `${(bytes / 1000).toFixed(1)} kB raw`;
}

function formatKibSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return "0.0 kB";
  }
  return `${(bytes / 1024).toFixed(1)} kB`;
}

function EngineTelemetryCard({
  engine,
  store,
}: {
  engine: EngineInfo;
  store: LiveStore;
}) {
  const live = useLiveSnapshot(store);
  return (
    <div className={styles.drawerCard}>
      <h2>engine telemetry</h2>
      <ul className={styles.telemetryList}>
        <li>
          <span className={styles.telemetryKey}>compiler</span>
          <span className={styles.telemetryVal}>Blood 0.0.19, zero unsafe</span>
        </li>
        <li>
          <span className={styles.telemetryKey}>wasm</span>
          <span className={styles.telemetryVal}>
            {engine.wasmTransfer > 0 && engine.wasmTransfer < engine.wasmBytes
              ? `${formatRawWasmSize(engine.wasmBytes)} (${formatKibSize(engine.wasmTransfer)} transfer)`
              : `${formatRawWasmSize(engine.wasmBytes)} (~${formatKibSize(engine.wasmGzip)} gzip / ${formatKibSize(engine.wasmBrotli)} br)`}
          </span>
        </li>
        <li>
          <span className={styles.telemetryKey}>simd</span>
          <span className={styles.telemetryVal}>std.simd, 128-bit lanes</span>
        </li>
        <li>
          <span className={styles.telemetryKey}>properties</span>
          <span className={styles.telemetryVal}>std.Tape property suite</span>
        </li>
        <li>
          <span className={styles.telemetryKey}>invariants</span>
          <span className={styles.telemetryVal}>pkg/verify</span>
        </li>
        <li>
          <span className={styles.telemetryKey}>checksum</span>
          <span className={styles.telemetryVal}>
            <code>{live.checksumHex}</code>
          </span>
        </li>
        <li>
          <span className={styles.telemetryKey}>reactions/tick</span>
          <span className={styles.telemetryVal}>
            {String(live.reactionsTick)}
          </span>
        </li>
        <li>
          <span className={styles.telemetryKey}>rays traced</span>
          <span className={styles.telemetryVal}>{String(live.raysTraced)}</span>
        </li>
        <li>
          <span className={styles.telemetryKey}>arcs fired</span>
          <span className={styles.telemetryVal}>{String(live.arcsFired)}</span>
        </li>
      </ul>
    </div>
  );
}

export function AlchemyStudio() {
  const [sceneId, setSceneId] = useState(0);
  const [seed, setSeed] = useState(() => getScene(0).seed);
  const [lens, setLens] = useState<LensId>(() => getScene(0).defaultLens);
  const [tool, setTool] = useState<ToolId>("pour");
  const [activeMatId, setActiveMatId] = useState(
    () => getScene(0).recommendedMat,
  );
  const [brushRadius, setBrushRadius] = useState(DEFAULT_BRUSH);
  const [speed, setSpeed] = useState(1);
  const [ambientK, setAmbientK] = useState(() =>
    nearestAmbientStop(getScene(0).ambientTemp / 10),
  );
  const [sunPct, setSunPct] = useState(() => getScene(0).sunIntensity);
  const [playing, setPlaying] = useState(true);
  const [audioMuted, setAudioMuted] = useState(true);
  const [volumePct, setVolumePct] = useState(DEFAULT_VOLUME_PCT);
  const [volumeOpen, setVolumeOpen] = useState(false);
  const [bloomOn, setBloomOn] = useState(true);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [bootNonce, setBootNonce] = useState(0);
  const [engine, setEngine] = useState<EngineInfo>({
    wasmBytes: 0,
    wasmGzip: 0,
    wasmBrotli: 0,
    wasmTransfer: 0,
  });
  const [replaySession, setReplaySession] = useState<ReplaySession | null>(
    null,
  );
  const [hotbarIds, setHotbarIds] = useState<number[]>(() => [
    ...DEFAULT_HOTBAR_IDS,
  ]);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [statusMessage, setStatusMessage] = useState("");
  const [errorMessage, setErrorMessage] = useState("");
  const [liveStore] = useState<LiveStore>(createLiveStore);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const frameRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const runtimeRef = useRef<StudioRuntime | null>(null);
  const lensButtonRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const toolButtonRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const volumeWrapRef = useRef<HTMLDivElement | null>(null);
  const kbCursorRef = useRef({
    x: Math.floor(SIM_W / 2),
    y: Math.floor(SIM_H / 2),
    visible: false,
  });
  const [kbCursor, setKbCursor] = useState(kbCursorRef.current);

  const latestRef = useRef<LatestState>({
    sceneId,
    seed,
    lens,
    tool,
    activeMatId,
    brushRadius,
    speed,
    ambientK,
    sunPct,
    playing,
    bloomOn,
    audioMuted,
    volumePct,
    hotbarIds,
  });
  latestRef.current = {
    sceneId,
    seed,
    lens,
    tool,
    activeMatId,
    brushRadius,
    speed,
    ambientK,
    sunPct,
    playing,
    bloomOn,
    audioMuted,
    volumePct,
    hotbarIds,
  };

  const scene = getScene(sceneId);
  const replaying = replaySession !== null;

  const detent = useCallback((dir: 1 | -1) => {
    runtimeRef.current?.audio.detentTick(dir);
  }, []);

  const selectMaterial = useCallback((id: number) => {
    const mat = getMaterial(id);
    latestRef.current.activeMatId = mat.id;
    setActiveMatId(mat.id);
    setStatusMessage(`specimen: ${mat.name}`);
  }, []);

  const selectMaterialFromPipette = useCallback((id: number) => {
    const mat = getMaterial(id);
    if (mat.id <= 0) {
      setStatusMessage("sampled air");
      return;
    }
    latestRef.current.activeMatId = mat.id;
    setActiveMatId(mat.id);
    setStatusMessage(`sampled ${mat.name}`);
  }, []);

  const pinHotbar = useCallback((slotIndex: number, matId: number) => {
    if (slotIndex < 0 || slotIndex >= HOTBAR_SLOTS) {
      return;
    }
    const mat = getMaterial(matId);
    const next = [...latestRef.current.hotbarIds];
    while (next.length < HOTBAR_SLOTS) {
      next.push(DEFAULT_HOTBAR_IDS[next.length] ?? 1);
    }
    next[slotIndex] = mat.id;
    latestRef.current.hotbarIds = next;
    setHotbarIds(next);
    writeHotbar(next);
    setStatusMessage(`pinned ${mat.name} to slot ${slotIndex + 1}`);
  }, []);

  const selectHotbarSlot = useCallback(
    (slotIndex: number) => {
      const raw = latestRef.current.hotbarIds[slotIndex];
      if (typeof raw !== "number" || !Number.isFinite(raw)) {
        return;
      }
      selectMaterial(raw);
    },
    [selectMaterial],
  );

  const chooseLens = useCallback((next: LensId) => {
    const spec = LENSES[next];
    if (!spec) {
      return;
    }
    latestRef.current.lens = spec.id;
    setLens(spec.id);
    const runtime = runtimeRef.current;
    if (runtime) {
      runtime.dirty = true;
    }
    setStatusMessage(`lens: ${spec.name}`);
  }, []);

  const chooseLensRelative = useCallback(
    (delta: number) => {
      const count = LENSES.length;
      const current = latestRef.current.lens;
      const next = (((current + delta) % count) + count) % count;
      chooseLens(next as LensId);
    },
    [chooseLens],
  );

  const chooseTool = useCallback((next: ToolId) => {
    const spec = findTool(next);
    latestRef.current.tool = spec.id;
    setTool(spec.id);
    setStatusMessage(`tool: ${spec.label}`);
  }, []);

  const selectScene = useCallback((id: number) => {
    const nextScene = getScene(id);
    const ambientKValue = nearestAmbientStop(nextScene.ambientTemp / 10);
    latestRef.current.sceneId = nextScene.id;
    latestRef.current.seed = nextScene.seed;
    latestRef.current.lens = nextScene.defaultLens;
    latestRef.current.activeMatId = nextScene.recommendedMat;
    latestRef.current.ambientK = ambientKValue;
    latestRef.current.sunPct = nextScene.sunIntensity;
    setSceneId(nextScene.id);
    setSeed(nextScene.seed);
    setLens(nextScene.defaultLens);
    setActiveMatId(nextScene.recommendedMat);
    setAmbientK(ambientKValue);
    setSunPct(nextScene.sunIntensity);
    setReplaySession(null);
    const runtime = runtimeRef.current;
    if (runtime) {
      runtime.resetWorld(
        nextScene,
        nextScene.seed,
        nextScene.ambientTemp,
        nextScene.sunIntensity,
        nextScene.gravityY,
      );
    }
    setErrorMessage("");
    setStatusMessage(`scene ${nextScene.id + 1}: ${nextScene.title}`);
  }, []);

  const cycleScene = useCallback(
    (delta: number) => {
      const count = SCENES.length;
      const next =
        (((latestRef.current.sceneId + delta) % count) + count) % count;
      selectScene(next);
    },
    [selectScene],
  );

  const togglePlay = useCallback(() => {
    const next = !latestRef.current.playing;
    const runtime = runtimeRef.current;
    if (next && runtime?.runner?.isDone()) {
      runtime.replayDoneNotified = false;
      runtime.seekReplay(0);
    }
    latestRef.current.playing = next;
    setPlaying(next);
    runtimeRef.current?.commitLive();
    setStatusMessage(next ? "running" : "paused");
  }, []);

  const stepOnce = useCallback(() => {
    const runtime = runtimeRef.current;
    if (!runtime) {
      setStatusMessage("the vessel is still warming");
      return;
    }
    let advanced = false;
    try {
      if (runtime.runner) {
        if (!runtime.runner.isDone()) {
          advanced = runtime.runner.stepOne();
          if (advanced) {
            runtime.audio.ingestTick(
              runtime.bridge.getFieldsI32(),
              STEP_SECONDS,
            );
          }
          if (runtime.runner.isDone()) {
            runtime.replayDoneNotified = true;
            latestRef.current.playing = false;
            setPlaying(false);
            setStatusMessage("replay finished");
          }
        }
      } else {
        runtime.bridge.step();
        runtime.audio.ingestTick(runtime.bridge.getFieldsI32(), STEP_SECONDS);
        advanced = true;
      }
    } catch (error) {
      setErrorMessage(`could not step the vessel: ${describeError(error)}`);
      return;
    }
    if (advanced) {
      runtime.dirty = true;
      runtime.requestClockReset = true;
      runtime.commitLive();
      setStatusMessage(`stepped to tick ${runtime.tick()}`);
    }
  }, []);

  const resetScene = useCallback(() => {
    const current = getScene(latestRef.current.sceneId);
    const currentSeed = latestRef.current.seed;
    const ambientKValue = nearestAmbientStop(current.ambientTemp / 10);
    latestRef.current.ambientK = ambientKValue;
    latestRef.current.sunPct = current.sunIntensity;
    setAmbientK(ambientKValue);
    setSunPct(current.sunIntensity);
    setReplaySession(null);
    const runtime = runtimeRef.current;
    if (runtime) {
      runtime.resetWorld(
        current,
        currentSeed,
        current.ambientTemp,
        current.sunIntensity,
        current.gravityY,
      );
    }
    setErrorMessage("");
    setStatusMessage(`reset ${current.title}`);
  }, []);

  const clearVessel = useCallback(() => {
    const runtime = runtimeRef.current;
    if (runtime?.runner) {
      setStatusMessage("exit replay first");
      return;
    }
    if (runtime) {
      try {
        const current = getScene(latestRef.current.sceneId);
        const currentSeed = latestRef.current.seed;
        const currentAmbientDk = Math.round(latestRef.current.ambientK * 10);
        const currentSunPct = clampInt(latestRef.current.sunPct, 0, 100);
        runtime.clearWorld(
          currentSeed,
          currentAmbientDk,
          currentSunPct,
          current.gravityY,
        );
      } catch (error) {
        setErrorMessage(`could not clear the vessel: ${describeError(error)}`);
        return;
      }
    }
    setStatusMessage("vessel cleared");
  }, []);

  const adjustBrush = useCallback((delta: number) => {
    const current = latestRef.current.brushRadius;
    const next = clampInt(current + delta, MIN_BRUSH, MAX_BRUSH);
    if (next === current) {
      return;
    }
    latestRef.current.brushRadius = next;
    setBrushRadius(next);
    const runtime = runtimeRef.current;
    if (runtime) {
      runtime.audio.detentTick(delta > 0 ? 1 : -1);
      runtime.cursorDirty = true;
    }
  }, []);

  const onBrushChange = useCallback((value: number) => {
    const next = clampInt(value, MIN_BRUSH, MAX_BRUSH);
    latestRef.current.brushRadius = next;
    setBrushRadius(next);
    const runtime = runtimeRef.current;
    if (runtime) {
      runtime.cursorDirty = true;
    }
  }, []);

  const adjustSpeed = useCallback((delta: number) => {
    const current = latestRef.current.speed;
    const index = nearestSpeedIndex(current);
    const nextIndex = clampInt(index + delta, 0, SPEED_STOPS.length - 1);
    const next = SPEED_STOPS[nextIndex];
    if (next === current) {
      return;
    }
    latestRef.current.speed = next;
    setSpeed(next);
    const runtime = runtimeRef.current;
    if (runtime) {
      runtime.audio.detentTick(delta > 0 ? 1 : -1);
      runtime.requestClockReset = true;
    }
    setStatusMessage(`speed ${next}x`);
  }, []);

  const onSpeedChange = useCallback((value: number) => {
    const index = nearestSpeedIndex(value);
    const next = SPEED_STOPS[index];
    latestRef.current.speed = next;
    setSpeed(next);
    const runtime = runtimeRef.current;
    if (runtime) {
      runtime.requestClockReset = true;
    }
  }, []);

  const onAmbientChange = useCallback((value: number) => {
    const runtime = runtimeRef.current;
    if (runtime?.runner) {
      return;
    }
    const next = clampInt(value, 70, 1200);
    latestRef.current.ambientK = next;
    setAmbientK(next);
    if (runtime) {
      runtime.bridge.setAmbientTemp(next * 10);
      runtime.recorder.recordParam(runtime.tick(), 0, next * 10);
      setStatusMessage(`ambient ${next} K`);
    }
  }, []);

  const onSunChange = useCallback((value: number) => {
    const runtime = runtimeRef.current;
    if (runtime?.runner) {
      return;
    }
    const next = clampInt(value, 0, 100);
    latestRef.current.sunPct = next;
    setSunPct(next);
    if (runtime) {
      runtime.bridge.setSunIntensity(next);
      runtime.recorder.recordParam(runtime.tick(), 1, next);
      setStatusMessage(`sun ${next}%`);
    }
  }, []);

  const toggleMute = useCallback(() => {
    const runtime = runtimeRef.current;
    const current = runtime
      ? runtime.audio.getState().muted
      : latestRef.current.audioMuted;
    const next = !current;
    latestRef.current.audioMuted = next;
    setAudioMuted(next);
    if (runtime) {
      runtime.audio.unlock();
      runtime.audio.setMuted(next);
    }
    setStatusMessage(next ? "audio muted" : "audio on");
  }, []);

  const onVolumeChange = useCallback((value: number) => {
    const next = clampInt(value, 0, 100);
    latestRef.current.volumePct = next;
    setVolumePct(next);
    const runtime = runtimeRef.current;
    if (!runtime) {
      return;
    }
    runtime.audio.unlock();
    runtime.audio.setVolume(next / 100);
    if (runtime.audio.getState().muted) {
      latestRef.current.audioMuted = false;
      setAudioMuted(false);
      runtime.audio.setMuted(false);
    }
  }, []);

  const toggleBloom = useCallback(() => {
    const next = !latestRef.current.bloomOn;
    latestRef.current.bloomOn = next;
    setBloomOn(next);
    const runtime = runtimeRef.current;
    if (runtime) {
      runtime.presenter.setOptions({ bloomEnabled: next });
      runtime.dirty = true;
    }
    setStatusMessage(next ? "bloom on" : "bloom off");
  }, []);

  const toggleDrawer = useCallback(() => {
    setDrawerOpen((open) => !open);
  }, []);

  const exitReplay = useCallback(() => {
    const runtime = runtimeRef.current;
    setReplaySession(null);
    if (runtime?.runner) {
      runtime.exitReplay();
    } else {
      setStatusMessage("live mode");
    }
  }, []);

  const seekReplay = useCallback((tick: number) => {
    runtimeRef.current?.seekReplay(tick);
  }, []);

  const startReplayFromRecorder = useCallback(() => {
    const runtime = runtimeRef.current;
    setErrorMessage("");
    if (!runtime) {
      setErrorMessage("the vessel is still starting");
      return;
    }
    if (runtime.runner) {
      setStatusMessage("already replaying");
      return;
    }
    try {
      const snapshot = validateReplayRecording(
        runtime.recorder.snapshot(runtime.tick()),
      );
      if (snapshot.endTick <= 0 && snapshot.events.length === 0) {
        setStatusMessage("nothing recorded yet");
        return;
      }
      runtime.startReplay(snapshot);
    } catch (error) {
      setErrorMessage(`could not build replay: ${describeError(error)}`);
    }
  }, []);

  const copyShareUrl = useCallback(async () => {
    const runtime = runtimeRef.current;
    setErrorMessage("");
    if (!runtime) {
      setErrorMessage("the vessel is still starting");
      return;
    }
    try {
      const recording =
        runtime.runner && runtime.currentRecording
          ? runtime.currentRecording
          : validateReplayRecording(runtime.recorder.snapshot(runtime.tick()));
      const hash = await encodeReplayHash(recording);
      const url = `${window.location.origin}${window.location.pathname}${hash}`;
      let copied = false;
      try {
        if (
          typeof navigator !== "undefined" &&
          navigator.clipboard &&
          typeof navigator.clipboard.writeText === "function"
        ) {
          await navigator.clipboard.writeText(url);
          copied = true;
        }
      } catch {
        copied = false;
      }
      try {
        window.history.replaceState(null, "", hash);
      } catch {
        // history can be locked in sandboxed frames
      }
      if (copied) {
        setStatusMessage("share link copied");
      } else {
        setStatusMessage(
          "replay link is in the address bar; copy it from there",
        );
      }
    } catch (error) {
      setErrorMessage(`could not build share link: ${describeError(error)}`);
    }
  }, []);

  const exportPng = useCallback(async () => {
    const runtime = runtimeRef.current;
    setErrorMessage("");
    if (!runtime) {
      setErrorMessage("the vessel is still starting");
      return;
    }
    try {
      const blob = await runtime.presenter.capturePngBlob(
        runtime.bridge.getRgbaBytes(),
      );
      const currentScene = getScene(latestRef.current.sceneId);
      const filename = `alchemy-${currentScene.slug}-${runtime.tick()}.png`;
      downloadBlob(blob, filename);
      setStatusMessage(`saved ${filename}`);
    } catch (error) {
      setErrorMessage(`png export failed: ${describeError(error)}`);
    }
  }, []);

  const exportAlch = useCallback(() => {
    const runtime = runtimeRef.current;
    setErrorMessage("");
    if (!runtime) {
      setErrorMessage("the vessel is still starting");
      return;
    }
    try {
      const recording =
        runtime.runner && runtime.currentRecording
          ? runtime.currentRecording
          : validateReplayRecording(runtime.recorder.snapshot(runtime.tick()));
      const json = exportReplayJson(recording);
      const recordingScene = getScene(recording.presetId);
      const filename = `alchemy-${recordingScene.slug}-${recording.endTick}.alch`;
      downloadBlob(new Blob([json], { type: "application/json" }), filename);
      setStatusMessage(`exported ${filename}`);
    } catch (error) {
      setErrorMessage(`could not export replay: ${describeError(error)}`);
    }
  }, []);

  const importAlchFile = useCallback(async (file: File) => {
    const runtime = runtimeRef.current;
    setErrorMessage("");
    if (!runtime) {
      setErrorMessage("the vessel is still starting");
      return;
    }
    try {
      if (file.size > REPLAY_LIMITS.MAX_RAW_BYTES) {
        throw new Error("file is larger than the replay limit");
      }
      const text = await file.text();
      const recording = importReplayJson(text);
      runtime.startReplay(recording);
      if (runtime.runner) {
        setStatusMessage(`loaded replay from ${file.name}`);
      }
    } catch (error) {
      setErrorMessage(`could not import replay: ${describeError(error)}`);
    }
  }, []);

  const randomizeSeed = useCallback(() => {
    const runtime = runtimeRef.current;
    const current = getScene(latestRef.current.sceneId);
    const nextSeed = randomSeed32();
    latestRef.current.seed = nextSeed;
    setSeed(nextSeed);
    setReplaySession(null);
    if (runtime) {
      runtime.resetWorld(
        current,
        nextSeed,
        Math.round(latestRef.current.ambientK * 10),
        latestRef.current.sunPct,
        current.gravityY,
      );
    }
    setErrorMessage("");
    setStatusMessage(`seed ${formatSeed(nextSeed)}`);
  }, []);

  const retryLoad = useCallback(() => {
    setLoadError(null);
    setErrorMessage("");
    setBootNonce((nonce) => nonce + 1);
  }, []);

  // Hotbar hydration from localStorage after mount (SSR safe).
  useEffect(() => {
    const stored = readHotbar();
    latestRef.current.hotbarIds = stored;
    setHotbarIds(stored);
  }, []);

  // Site-level single-key navigation must yield while the lab is mounted.
  useEffect(() => {
    const root = document.documentElement;
    const had = root.hasAttribute("data-disable-single-key-nav");
    const previous = root.getAttribute("data-disable-single-key-nav");
    root.setAttribute("data-disable-single-key-nav", "");
    return () => {
      if (had && previous !== null) {
        root.setAttribute("data-disable-single-key-nav", previous);
      } else {
        root.removeAttribute("data-disable-single-key-nav");
      }
    };
  }, []);

  // Volume popover closes on Escape or outside pointerdown.
  useEffect(() => {
    if (!volumeOpen) {
      return;
    }
    const onPointerDown = (event: PointerEvent) => {
      const wrap = volumeWrapRef.current;
      if (!wrap || !(event.target instanceof Node)) {
        return;
      }
      if (!wrap.contains(event.target)) {
        setVolumeOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setVolumeOpen(false);
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [volumeOpen]);

  // Global keyboard shortcuts.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) {
        return;
      }
      if (event.metaKey || event.ctrlKey) {
        return;
      }
      // Text entry wins over F1..F6, Alt+1..6 and every single-key shortcut.
      if (isTypingTarget(event.target)) {
        return;
      }
      const key = event.key;
      const code = event.code;
      const lower = key.length === 1 ? key.toLowerCase() : key;
      const shift = event.shiftKey;
      const alt = event.altKey;

      // F1..F6 pick lenses and must beat browser help/find/reload keys.
      const fnMatch = /^F([1-6])$/.exec(key);
      if (fnMatch && !alt && !shift) {
        event.preventDefault();
        if (!event.repeat) {
          chooseLens((Number(fnMatch[1]) - 1) as LensId);
        }
        return;
      }
      if (alt) {
        if (!shift) {
          const altCode = /^(?:Digit|Numpad)([1-6])$/.exec(code);
          const altKey =
            key.length === 1 && key >= "1" && key <= "6" ? key : null;
          const value = altCode ? altCode[1] : altKey;
          if (value) {
            event.preventDefault();
            if (!event.repeat) {
              chooseLens((Number(value) - 1) as LensId);
            }
          }
        }
        return;
      }
      if (
        (key === " " || code === "Space" || key === "Enter") &&
        isNativeInteractive(event.target)
      ) {
        return;
      }

      const question =
        key === "?" || (shift && (code === "Slash" || key === "/"));
      if (question) {
        event.preventDefault();
        if (!event.repeat) {
          toggleDrawer();
        }
        return;
      }

      const bracketLeft = isBracketLeft(event);
      const bracketRight = isBracketRight(event);
      if (!bracketLeft && !bracketRight && event.repeat) {
        return;
      }

      if (bracketLeft) {
        event.preventDefault();
        if (shift) {
          if (!event.repeat) {
            cycleScene(-1);
          }
        } else {
          adjustBrush(-1);
        }
        return;
      }
      if (bracketRight) {
        event.preventDefault();
        if (shift) {
          if (!event.repeat) {
            cycleScene(1);
          }
        } else {
          adjustBrush(1);
        }
        return;
      }

      const slot = digitSlot(event);
      if (slot !== null) {
        event.preventDefault();
        if (shift) {
          pinHotbar(slot, latestRef.current.activeMatId);
        } else {
          selectHotbarSlot(slot);
        }
        return;
      }

      if (key === " " || code === "Space") {
        event.preventDefault();
        togglePlay();
        return;
      }
      if (key === "." || code === "Period") {
        event.preventDefault();
        stepOnce();
        return;
      }
      if (key === "-" || key === "_" || code === "Minus") {
        event.preventDefault();
        adjustSpeed(-1);
        return;
      }
      if (key === "=" || key === "+" || code === "Equal") {
        event.preventDefault();
        adjustSpeed(1);
        return;
      }
      if (key === "/" || code === "Slash") {
        if (!shift) {
          event.preventDefault();
          searchInputRef.current?.focus();
        }
        return;
      }

      if (shift) {
        switch (lower) {
          case "r": {
            event.preventDefault();
            clearVessel();
            return;
          }
          case "b": {
            event.preventDefault();
            chooseTool(latestRef.current.tool === "pour" ? "fill" : "pour");
            return;
          }
          case "c": {
            event.preventDefault();
            void copyShareUrl();
            return;
          }
          case "p": {
            event.preventDefault();
            void exportPng();
            return;
          }
          case "x": {
            if (runtimeRef.current?.runner) {
              event.preventDefault();
              exitReplay();
            }
            return;
          }
          case "l": {
            event.preventDefault();
            chooseLensRelative(-1);
            return;
          }
          default:
            return;
        }
      }

      switch (lower) {
        case "r": {
          event.preventDefault();
          resetScene();
          return;
        }
        case "b": {
          event.preventDefault();
          chooseTool("pour");
          return;
        }
        case "s": {
          event.preventDefault();
          chooseTool("spray");
          return;
        }
        case "e": {
          event.preventDefault();
          chooseTool("erase");
          return;
        }
        case "h": {
          event.preventDefault();
          chooseTool("heat");
          return;
        }
        case "c": {
          event.preventDefault();
          chooseTool("cool");
          return;
        }
        case "a": {
          event.preventDefault();
          chooseTool("arc");
          return;
        }
        case "v": {
          event.preventDefault();
          chooseTool("vortex");
          return;
        }
        case "i": {
          event.preventDefault();
          chooseTool("pipette");
          return;
        }
        case "l": {
          event.preventDefault();
          chooseLensRelative(1);
          return;
        }
        case "m": {
          event.preventDefault();
          toggleMute();
          return;
        }
        default:
          return;
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [
    adjustBrush,
    adjustSpeed,
    chooseLens,
    chooseLensRelative,
    chooseTool,
    clearVessel,
    copyShareUrl,
    cycleScene,
    exitReplay,
    exportPng,
    pinHotbar,
    resetScene,
    selectHotbarSlot,
    stepOnce,
    toggleDrawer,
    toggleMute,
    togglePlay,
  ]);

  // Engine lifecycle: WASM load, presenter, audio, observers and the rAF loop.
  // biome-ignore lint/correctness/useExhaustiveDependencies: bootNonce is the retry nonce that restarts this effect
  useEffect(() => {
    let cancelled = false;
    let bridge: AlchemyWasmBridge | null = null;
    let presenter: AlchemyPresenter | null = null;
    let audio: AlchemyAudioFoley | null = null;
    let originalCanvas: HTMLCanvasElement | null = null;
    let runtime: StudioRuntime | null = null;
    let rafId = 0;
    let detachInteractions: (() => void) | null = null;
    let themeObserver: MutationObserver | null = null;
    let resizeObserver: ResizeObserver | null = null;
    let intersectionObserver: IntersectionObserver | null = null;
    const runtimeAudioDetach: Array<() => void> = [];

    setLoading(true);
    setLoadError(null);

    const failBoot = (error: unknown) => {
      if (cancelled) {
        return;
      }
      const detail = describeError(error);
      const message = `the vessel did not start: ${detail}`;
      setLoading(false);
      setLoadError(message);
      setErrorMessage(message);
    };

    const boot = async () => {
      let loadedBridge: AlchemyWasmBridge;
      try {
        loadedBridge = await loadAlchemyWasm(WASM_URL);
      } catch (error) {
        failBoot(error);
        return;
      }
      if (cancelled) {
        loadedBridge.dispose();
        return;
      }
      bridge = loadedBridge;

      const hostCanvas = canvasRef.current;
      originalCanvas = hostCanvas;
      if (!hostCanvas) {
        loadedBridge.dispose();
        bridge = null;
        failBoot(new Error("canvas is missing"));
        return;
      }

      const prefersReduced =
        typeof window.matchMedia === "function"
          ? window.matchMedia("(prefers-reduced-motion: reduce)")
          : null;

      let createdPresenter: AlchemyPresenter;
      try {
        createdPresenter = createAlchemyPresenter(hostCanvas, {
          bloomEnabled: latestRef.current.bloomOn,
          reducedMotion: prefersReduced?.matches ?? false,
          ringColor: readRingColor() || undefined,
          onContextLost: () => {
            if (runtime) {
              runtime.contextLost = true;
              runtime.dirty = true;
              runtime.requestClockReset = true;
            }
          },
          onContextRestored: () => {
            if (runtime) {
              runtime.contextLost = false;
              runtime.dirty = true;
              runtime.requestClockReset = true;
            }
          },
        });
      } catch (error) {
        loadedBridge.dispose();
        bridge = null;
        failBoot(error);
        return;
      }
      if (cancelled) {
        createdPresenter.dispose();
        loadedBridge.dispose();
        bridge = null;
        return;
      }
      presenter = createdPresenter;
      const canvas = createdPresenter.getCanvas();
      canvas.tabIndex = 0;

      const abandonBoot = () => {
        const active = createdPresenter.getCanvas();
        if (active !== hostCanvas && active.parentNode) {
          active.parentNode.replaceChild(hostCanvas, active);
        }
        createdPresenter.dispose();
        loadedBridge.dispose();
        bridge = null;
        presenter = null;
      };

      let createdAudio: AlchemyAudioFoley;
      try {
        createdAudio = new AlchemyAudioFoley();
      } catch (error) {
        abandonBoot();
        failBoot(error);
        return;
      }
      audio = createdAudio;

      const audioState = createdAudio.getState();
      if (!cancelled) {
        latestRef.current.audioMuted = audioState.muted;
        latestRef.current.volumePct = Math.round(audioState.volume * 100);
        setAudioMuted(audioState.muted);
        setVolumePct(Math.round(audioState.volume * 100));
        setEngine({
          wasmBytes: loadedBridge.wasmByteLength,
          wasmGzip: loadedBridge.wasmGzipEstimate,
          wasmBrotli: loadedBridge.wasmBrotliEstimate,
          wasmTransfer: loadedBridge.wasmTransferBytes,
        });
      }

      const recorder = new ReplayRecorder();
      const initialScene = getScene(latestRef.current.sceneId);
      const initialSeed = latestRef.current.seed;
      const initialAmbientDk = Math.round(latestRef.current.ambientK * 10);
      const initialSun = latestRef.current.sunPct;

      try {
        loadedBridge.init(initialSeed, initialScene.id);
        loadedBridge.setAmbientTemp(initialAmbientDk);
        loadedBridge.setSunIntensity(initialSun);
        loadedBridge.setGravity(initialScene.gravityY);
        recorder.start(
          initialScene.id,
          initialSeed,
          initialAmbientDk,
          initialSun,
          initialScene.gravityY,
        );
      } catch (error) {
        createdAudio.dispose();
        audio = null;
        abandonBoot();
        failBoot(error);
        return;
      }

      const tickNow = (): number =>
        loadedBridge.getFieldsI32()[HEADER_SLOTS.TICK] >>> 0;

      // bridge.checksum() hashes the whole grid, so refresh it every 500 ms
      // during playback and immediately on discrete events, caching the
      // formatted digest between calls.
      let lastChecksumAtMs = -Infinity;
      let cachedChecksumHex = "0000000000000000";
      const refreshChecksum = (force: boolean): string => {
        const nowMs = performance.now();
        if (
          !force &&
          lastChecksumAtMs !== -Infinity &&
          nowMs - lastChecksumAtMs < CHECKSUM_INTERVAL_MS
        ) {
          return cachedChecksumHex;
        }
        try {
          const { lo, hi } = loadedBridge.checksum();
          cachedChecksumHex = formatChecksumHex(lo, hi);
        } catch {
          // keep the last known digest if the hash call fails
        }
        lastChecksumAtMs = nowMs;
        return cachedChecksumHex;
      };

      const buildCursor = (): PresenterCursor => ({
        x: currentRuntime.cursor.x,
        y: currentRuntime.cursor.y,
        radius: latestRef.current.brushRadius,
        visible: currentRuntime.cursor.visible,
      });

      let seekChain: Promise<void> | null = null;

      const currentRuntime: StudioRuntime = {
        bridge: loadedBridge,
        presenter: createdPresenter,
        audio: createdAudio,
        recorder,
        runner: null,
        currentRecording: null,
        seekAbort: null,
        seeking: false,
        seekTick: null,
        replayDoneNotified: false,
        dirty: true,
        cursorDirty: false,
        requestClockReset: true,
        offscreen: false,
        hidden: document.hidden,
        contextLost: false,
        darkMode: readDarkMode(),
        ringColor: readRingColor(),
        reducedMotion: prefersReduced?.matches ?? false,
        fps: 0,
        hoverX: null,
        hoverY: null,
        hoverActive: false,
        lastHoverCell: -1,
        lastInspectAt: -Infinity,
        cursor: { x: 0, y: 0, visible: false },
        activePointerId: null,
        lastX: 0,
        lastY: 0,
        tick: tickNow,
        commitLive: () => {
          publishSample(performance.now(), true);
        },
        inspectAt: (x, y) => {
          try {
            const reading = loadedBridge.inspect(x, y);
            currentRuntime.lastHoverCell = y * SIM_W + x;
            currentRuntime.lastInspectAt = performance.now();
            liveStore.set({
              ...liveStore.getSnapshot(),
              reading,
            });
            return reading;
          } catch {
            return null;
          }
        },
        selectMaterial: (id) => {
          selectMaterialFromPipette(id);
        },
        resetWorld: (nextScene, nextSeed, ambientDk, sun, gravityY) => {
          currentRuntime.seekAbort?.abort();
          currentRuntime.seekAbort = null;
          currentRuntime.seeking = false;
          currentRuntime.seekTick = null;
          currentRuntime.runner = null;
          currentRuntime.currentRecording = null;
          currentRuntime.replayDoneNotified = false;
          currentRuntime.activePointerId = null;
          currentRuntime.hoverActive = false;
          currentRuntime.lastHoverCell = -1;
          createdAudio.flushForSceneSwitch();
          loadedBridge.loadPreset(nextScene.id, nextSeed);
          loadedBridge.setAmbientTemp(ambientDk);
          loadedBridge.setSunIntensity(sun);
          loadedBridge.setGravity(gravityY);
          recorder.syncPreset(nextScene.id, nextSeed, ambientDk, sun, gravityY);
          currentRuntime.dirty = true;
          currentRuntime.requestClockReset = true;
          liveStore.set({
            ...liveStore.getSnapshot(),
            replayTick: 0,
            reading: null,
          });
          publishSample(performance.now(), true);
        },
        clearWorld: (nextSeed, ambientDk, sun, gravityY) => {
          currentRuntime.activePointerId = null;
          currentRuntime.hoverActive = false;
          currentRuntime.lastHoverCell = -1;
          createdAudio.flushForSceneSwitch();
          loadedBridge.loadPreset(BLANK_VESSEL_PRESET_ID, nextSeed);
          loadedBridge.setAmbientTemp(ambientDk);
          loadedBridge.setSunIntensity(sun);
          loadedBridge.setGravity(gravityY);
          recorder.syncClear(nextSeed, ambientDk, sun, gravityY);
          currentRuntime.dirty = true;
          currentRuntime.requestClockReset = true;
          liveStore.set({
            ...liveStore.getSnapshot(),
            replayTick: 0,
            reading: null,
          });
          publishSample(performance.now(), true);
        },
        startReplay: (recording) => {
          currentRuntime.seekAbort?.abort();
          currentRuntime.seekAbort = null;
          currentRuntime.seeking = false;
          currentRuntime.seekTick = null;
          let nextRunner: ReplayRunner;
          try {
            nextRunner = new ReplayRunner(recording, loadedBridge);
          } catch (error) {
            setErrorMessage(`replay could not start: ${describeError(error)}`);
            return;
          }
          try {
            nextRunner.reset();
          } catch (error) {
            setErrorMessage(`replay could not reset: ${describeError(error)}`);
            return;
          }
          createdAudio.flushForSceneSwitch();
          recorder.clear();
          const replayScene = getScene(recording.presetId);
          const ambientKValue = nearestAmbientStop(recording.ambientDk / 10);
          const sunValue = clampInt(recording.sun, 0, 100);
          latestRef.current.sceneId = replayScene.id;
          latestRef.current.seed = recording.seed;
          latestRef.current.lens = replayScene.defaultLens;
          latestRef.current.ambientK = ambientKValue;
          latestRef.current.sunPct = sunValue;
          setSceneId(replayScene.id);
          setSeed(recording.seed);
          setLens(replayScene.defaultLens);
          setAmbientK(ambientKValue);
          setSunPct(sunValue);
          currentRuntime.runner = nextRunner;
          currentRuntime.currentRecording = recording;
          currentRuntime.replayDoneNotified = false;
          currentRuntime.hoverActive = false;
          currentRuntime.lastHoverCell = -1;
          currentRuntime.dirty = true;
          currentRuntime.requestClockReset = true;
          liveStore.set({
            ...liveStore.getSnapshot(),
            replayTick: 0,
          });
          publishSample(performance.now(), true);
          setReplaySession({
            endTick: recording.endTick,
            eventCount: recording.events.length,
            seed: recording.seed,
            presetId: recording.presetId,
          });
          latestRef.current.playing = true;
          setPlaying(true);
          setErrorMessage("");
          setStatusMessage(
            `replaying ${recording.events.length} events over ${recording.endTick} ticks`,
          );
        },
        exitReplay: () => {
          currentRuntime.seekAbort?.abort();
          currentRuntime.seekAbort = null;
          currentRuntime.seeking = false;
          currentRuntime.seekTick = null;
          currentRuntime.runner = null;
          currentRuntime.currentRecording = null;
          currentRuntime.replayDoneNotified = false;
          currentRuntime.activePointerId = null;
          currentRuntime.hoverActive = false;
          currentRuntime.lastHoverCell = -1;
          createdAudio.flushForSceneSwitch();
          const liveScene = getScene(latestRef.current.sceneId);
          const liveSeed = latestRef.current.seed;
          const liveAmbientDk = Math.round(latestRef.current.ambientK * 10);
          const liveSunPct = clampInt(latestRef.current.sunPct, 0, 100);
          const liveLens = latestRef.current.lens;
          try {
            // Re-initialize the live bridge deterministically to the active
            // scene and seed, then anchor a fresh recorder to that exact state.
            loadedBridge.loadPreset(liveScene.id, liveSeed);
            loadedBridge.setAmbientTemp(liveAmbientDk);
            loadedBridge.setSunIntensity(liveSunPct);
            loadedBridge.setGravity(liveScene.gravityY);
            recorder.syncPreset(
              liveScene.id,
              liveSeed,
              liveAmbientDk,
              liveSunPct,
              liveScene.gravityY,
            );
            loadedBridge.render(liveLens, currentRuntime.darkMode ? 1 : 0);
            createdPresenter.present(
              loadedBridge.getRgbaBytes(),
              buildCursor(),
            );
            currentRuntime.dirty = false;
          } catch (error) {
            recorder.clear();
            currentRuntime.dirty = true;
            setErrorMessage(
              `could not restore live vessel: ${describeError(error)}`,
            );
          }
          currentRuntime.requestClockReset = true;
          currentRuntime.cursorDirty = true;
          liveStore.set({
            ...liveStore.getSnapshot(),
            replayTick: 0,
            reading: null,
          });
          publishSample(performance.now(), true);
          setReplaySession(null);
          latestRef.current.playing = true;
          setPlaying(true);
          setStatusMessage("live mode");
        },
        seekReplay: (targetTick) => {
          const runner = currentRuntime.runner;
          if (!runner) {
            return;
          }
          const end = runner.getEndTick();
          const clamped = Math.max(
            0,
            Math.min(
              end,
              Number.isFinite(targetTick) ? Math.floor(targetTick) : 0,
            ),
          );
          currentRuntime.seekTick = clamped;
          currentRuntime.seeking = true;
          currentRuntime.requestClockReset = true;
          liveStore.set({
            ...liveStore.getSnapshot(),
            replayTick: clamped,
          });
          publishSample(performance.now(), true);
          currentRuntime.seekAbort?.abort();
          beginSeekLoop();
        },
      };

      function beginSeekLoop(): void {
        if (seekChain !== null) {
          return;
        }
        const run = async (): Promise<void> => {
          while (
            currentRuntime.seeking &&
            currentRuntime.seekTick !== null &&
            currentRuntime.runner !== null
          ) {
            const runner = currentRuntime.runner;
            const targetTick = currentRuntime.seekTick;
            currentRuntime.seekTick = null;
            const controller = new AbortController();
            currentRuntime.seekAbort = controller;
            try {
              await runner.seekTo(targetTick, controller.signal);
            } catch (error) {
              if (currentRuntime.seekAbort === controller) {
                currentRuntime.seekAbort = null;
                if (!(error instanceof Error && error.name === "AbortError")) {
                  currentRuntime.seeking = false;
                  currentRuntime.seekTick = null;
                  setErrorMessage(
                    `could not seek replay: ${describeError(error)}`,
                  );
                }
              }
              continue;
            }
            if (currentRuntime.seekAbort !== controller) {
              continue;
            }
            currentRuntime.seekAbort = null;
            if (currentRuntime.seekTick !== null) {
              continue;
            }
            currentRuntime.seeking = false;
            currentRuntime.dirty = true;
            currentRuntime.requestClockReset = true;
            const progress = runner.getProgress();
            liveStore.set({
              ...liveStore.getSnapshot(),
              replayTick: progress.tick,
            });
            publishSample(performance.now(), true);
            if (progress.done) {
              currentRuntime.replayDoneNotified = true;
              latestRef.current.playing = false;
              setPlaying(false);
            }
          }
          currentRuntime.seeking = false;
          seekChain = null;
        };
        seekChain = run();
      }

      runtime = currentRuntime;
      runtimeRef.current = currentRuntime;
      currentRuntime.audio.setPaused(!latestRef.current.playing);
      if (!cancelled) {
        setLoading(false);
        setLoadError(null);
      }

      // Theme observation: dark mode byte and terracotta cursor ring.
      const applyTheme = () => {
        currentRuntime.darkMode = readDarkMode();
        const color = readRingColor();
        if (color.length > 0 && color !== currentRuntime.ringColor) {
          currentRuntime.ringColor = color;
          createdPresenter.setOptions({ ringColor: color });
        }
        currentRuntime.dirty = true;
      };
      if (typeof MutationObserver === "function") {
        themeObserver = new MutationObserver(applyTheme);
        themeObserver.observe(document.documentElement, {
          attributes: true,
          attributeFilter: ["class", "style", "data-theme"],
        });
      }
      applyTheme();

      const applyMotion = () => {
        currentRuntime.reducedMotion = prefersReduced?.matches ?? false;
        createdPresenter.setReducedMotion(currentRuntime.reducedMotion);
        currentRuntime.dirty = true;
      };
      if (prefersReduced) {
        if (typeof prefersReduced.addEventListener === "function") {
          prefersReduced.addEventListener("change", applyMotion);
          runtimeAudioDetach.push(() => {
            prefersReduced.removeEventListener("change", applyMotion);
          });
        } else if (typeof prefersReduced.addListener === "function") {
          prefersReduced.addListener(applyMotion);
          runtimeAudioDetach.push(() => {
            prefersReduced.removeListener?.(applyMotion);
          });
        }
      }

      // Canvas pointer, context menu, and wheel interactions.
      const applyBrush = (x0: number, y0: number, x1: number, y1: number) => {
        if (currentRuntime.runner) {
          return;
        }
        const toolSpec = findTool(latestRef.current.tool);
        const mode = toolSpec.engineMode;
        if (mode === null) {
          return;
        }
        const radius = clampInt(
          latestRef.current.brushRadius,
          MIN_BRUSH,
          MAX_BRUSH,
        );
        const mat = getMaterial(latestRef.current.activeMatId).id;
        const tick = tickNow();
        try {
          loadedBridge.brush(x0, y0, x1, y1, radius, mat, mode);
          recorder.recordBrush(tick, x0, y0, x1, y1, radius, mat, mode);
        } catch (error) {
          setErrorMessage(`brush failed: ${describeError(error)}`);
          return;
        }
        currentRuntime.dirty = true;
      };

      const updateCursor = (x: number, y: number, visible: boolean) => {
        currentRuntime.cursor.x = x;
        currentRuntime.cursor.y = y;
        currentRuntime.cursor.visible = visible;
        currentRuntime.cursorDirty = true;
      };

      try {
        loadedBridge.render(
          latestRef.current.lens,
          currentRuntime.darkMode ? 1 : 0,
        );
        createdPresenter.present(loadedBridge.getRgbaBytes(), buildCursor());
        currentRuntime.dirty = false;
      } catch {
        // a slow first paint is retried by the loop
      }

      const handlePointerDown = (event: PointerEvent) => {
        if (event.pointerType === "mouse") {
          if (event.button !== 0 && event.button !== 2) {
            return;
          }
        } else if (!event.isPrimary) {
          return;
        }
        if (event.button === 2) {
          event.preventDefault();
        }
        const point = simCoords(canvas, event.clientX, event.clientY);
        currentRuntime.hoverX = point.x;
        currentRuntime.hoverY = point.y;
        currentRuntime.hoverActive = true;
        updateCursor(point.x, point.y, true);

        const activeTool = findTool(latestRef.current.tool);
        const isPipette =
          event.button === 2 ||
          activeTool.id === "pipette" ||
          activeTool.engineMode === null;
        if (isPipette) {
          if (event.button === 2) {
            event.preventDefault();
          }
          const reading = currentRuntime.inspectAt(point.x, point.y);
          const readingMat = reading?.valid ? reading.mat : 0;
          if (readingMat > 0) {
            currentRuntime.selectMaterial(readingMat);
          } else {
            setStatusMessage("sampled air");
          }
          return;
        }
        if (
          currentRuntime.runner ||
          event.button !== 0 ||
          currentRuntime.activePointerId !== null
        ) {
          return;
        }
        currentRuntime.activePointerId = event.pointerId;
        currentRuntime.lastX = point.x;
        currentRuntime.lastY = point.y;
        try {
          canvas.setPointerCapture(event.pointerId);
        } catch {
          // capture is best effort
        }
        applyBrush(point.x, point.y, point.x, point.y);
      };

      const handlePointerMove = (event: PointerEvent) => {
        if (
          event.pointerType === "touch" &&
          currentRuntime.activePointerId === null
        ) {
          return;
        }
        let samples: PointerEvent[] = [event];
        try {
          if (typeof event.getCoalescedEvents === "function") {
            const coalesced = event.getCoalescedEvents();
            if (coalesced.length > 0) {
              samples = coalesced;
            }
          }
        } catch {
          samples = [event];
        }
        let lastPoint: { x: number; y: number } | null = null;
        for (const sample of samples) {
          const point = simCoords(canvas, sample.clientX, sample.clientY);
          lastPoint = point;
          currentRuntime.hoverX = point.x;
          currentRuntime.hoverY = point.y;
          currentRuntime.hoverActive = true;
          if (
            currentRuntime.activePointerId !== null &&
            event.pointerId === currentRuntime.activePointerId
          ) {
            if (
              point.x !== currentRuntime.lastX ||
              point.y !== currentRuntime.lastY
            ) {
              applyBrush(
                currentRuntime.lastX,
                currentRuntime.lastY,
                point.x,
                point.y,
              );
              currentRuntime.lastX = point.x;
              currentRuntime.lastY = point.y;
            }
          }
        }
        if (lastPoint) {
          updateCursor(lastPoint.x, lastPoint.y, true);
          const cell = lastPoint.y * SIM_W + lastPoint.x;
          if (
            cell !== currentRuntime.lastHoverCell &&
            performance.now() - currentRuntime.lastInspectAt >=
              INSPECT_INTERVAL_MS
          ) {
            currentRuntime.inspectAt(lastPoint.x, lastPoint.y);
          }
        }
      };

      const finishPointer = (event: PointerEvent) => {
        if (
          currentRuntime.activePointerId !== null &&
          event.pointerId === currentRuntime.activePointerId
        ) {
          currentRuntime.activePointerId = null;
          try {
            if (canvas.hasPointerCapture(event.pointerId)) {
              canvas.releasePointerCapture(event.pointerId);
            }
          } catch {
            // capture may already be released
          }
        }
        if (event.type === "pointercancel") {
          updateCursor(currentRuntime.cursor.x, currentRuntime.cursor.y, false);
        }
      };

      const handlePointerLeave = () => {
        if (currentRuntime.activePointerId !== null) {
          return;
        }
        currentRuntime.hoverActive = false;
        updateCursor(currentRuntime.cursor.x, currentRuntime.cursor.y, false);
      };

      const handleContextMenu = (event: MouseEvent) => {
        event.preventDefault();
      };

      let wheelAccum = 0;
      const handleWheel = (event: WheelEvent) => {
        if (event.ctrlKey) {
          return;
        }
        event.preventDefault();
        if (!Number.isFinite(event.deltaY) || event.deltaY === 0) {
          return;
        }
        const scale =
          event.deltaMode === 1 ? 32 : event.deltaMode === 2 ? SIM_H : 1;
        wheelAccum += event.deltaY * scale;
        if (Math.abs(wheelAccum) < WHEEL_THRESHOLD) {
          return;
        }
        const direction = wheelAccum < 0 ? 1 : -1;
        wheelAccum = 0;
        const current = latestRef.current.brushRadius;
        const next = clampInt(current + direction, MIN_BRUSH, MAX_BRUSH);
        if (next === current) {
          return;
        }
        latestRef.current.brushRadius = next;
        setBrushRadius(next);
        createdAudio.detentTick(direction > 0 ? 1 : -1);
        currentRuntime.cursorDirty = true;
      };

      // Keyboard-accessible painting: a reticle moves on the canvas and
      // Enter/Space applies the active tool at the reticle.
      const updateKbCursor = (next: {
        x: number;
        y: number;
        visible: boolean;
      }) => {
        kbCursorRef.current = next;
        setKbCursor(next);
      };

      const hideKbCursor = () => {
        if (kbCursorRef.current.visible) {
          updateKbCursor({ ...kbCursorRef.current, visible: false });
        }
      };

      const handleCanvasFocus = () => {
        const current = kbCursorRef.current;
        updateKbCursor({ ...current, visible: true });
        currentRuntime.hoverActive = false;
        currentRuntime.inspectAt(current.x, current.y);
      };

      const handleCanvasKeyDown = (event: KeyboardEvent) => {
        if (event.metaKey || event.ctrlKey || event.altKey) {
          return;
        }
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          hideKbCursor();
          return;
        }
        const isSpace = event.key === " " || event.code === "Space";
        const isEnter =
          event.key === "Enter" ||
          event.code === "Enter" ||
          event.code === "NumpadEnter";
        if (isEnter || isSpace) {
          event.preventDefault();
          event.stopPropagation();
          if (event.repeat) {
            return;
          }
          const cursor = kbCursorRef.current;
          const x = cursor.x;
          const y = cursor.y;
          if (!cursor.visible) {
            updateKbCursor({ x, y, visible: true });
          }
          currentRuntime.hoverActive = false;
          const activeTool = findTool(latestRef.current.tool);
          if (activeTool.id === "pipette" || activeTool.engineMode === null) {
            const reading = currentRuntime.inspectAt(x, y);
            const readingMat = reading?.valid ? reading.mat : 0;
            if (readingMat > 0) {
              currentRuntime.selectMaterial(readingMat);
            } else {
              setStatusMessage("sampled air");
            }
          } else {
            applyBrush(x, y, x, y);
          }
          try {
            loadedBridge.render(
              latestRef.current.lens,
              currentRuntime.darkMode ? 1 : 0,
            );
            createdPresenter.present(
              loadedBridge.getRgbaBytes(),
              buildCursor(),
            );
            currentRuntime.dirty = false;
          } catch (error) {
            setErrorMessage(`render failed: ${describeError(error)}`);
          }
          publishSample(performance.now(), true);
          return;
        }
        let dx = 0;
        let dy = 0;
        const step = event.shiftKey ? KB_FAST_STEP : KB_STEP;
        if (event.key === "ArrowLeft") {
          dx = -step;
        } else if (event.key === "ArrowRight") {
          dx = step;
        } else if (event.key === "ArrowUp") {
          dy = -step;
        } else if (event.key === "ArrowDown") {
          dy = step;
        } else {
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        const current = kbCursorRef.current;
        const next = {
          x: clampInt(current.x + dx, 0, SIM_W - 1),
          y: clampInt(current.y + dy, 0, SIM_H - 1),
          visible: true,
        };
        updateKbCursor(next);
        currentRuntime.hoverActive = false;
        currentRuntime.inspectAt(next.x, next.y);
      };

      canvas.addEventListener("pointerdown", handlePointerDown);
      canvas.addEventListener("pointermove", handlePointerMove);
      canvas.addEventListener("pointerup", finishPointer);
      canvas.addEventListener("pointercancel", finishPointer);
      canvas.addEventListener("lostpointercapture", finishPointer);
      canvas.addEventListener("pointerleave", handlePointerLeave);
      canvas.addEventListener("contextmenu", handleContextMenu);
      canvas.addEventListener("keydown", handleCanvasKeyDown);
      canvas.addEventListener("focus", handleCanvasFocus);
      canvas.addEventListener("blur", hideKbCursor);
      const handleWindowBlur = () => {
        currentRuntime.activePointerId = null;
        currentRuntime.hoverActive = false;
        hideKbCursor();
        updateCursor(currentRuntime.cursor.x, currentRuntime.cursor.y, false);
      };
      canvas.addEventListener("wheel", handleWheel, { passive: false });
      window.addEventListener("blur", handleWindowBlur);

      detachInteractions = () => {
        canvas.removeEventListener("pointerdown", handlePointerDown);
        canvas.removeEventListener("pointermove", handlePointerMove);
        canvas.removeEventListener("pointerup", finishPointer);
        canvas.removeEventListener("pointercancel", finishPointer);
        canvas.removeEventListener("lostpointercapture", finishPointer);
        canvas.removeEventListener("pointerleave", handlePointerLeave);
        canvas.removeEventListener("contextmenu", handleContextMenu);
        canvas.removeEventListener("keydown", handleCanvasKeyDown);
        canvas.removeEventListener("focus", handleCanvasFocus);
        canvas.removeEventListener("blur", hideKbCursor);
        canvas.removeEventListener("wheel", handleWheel);
        window.removeEventListener("blur", handleWindowBlur);
      };

      // Resize handling.
      const frameElement = frameRef.current ?? canvas.parentElement;
      const handleResize = () => {
        if (!frameElement) {
          return;
        }
        const rect = frameElement.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) {
          return;
        }
        createdPresenter.resize(
          rect.width,
          rect.height,
          window.devicePixelRatio || 1,
        );
        currentRuntime.dirty = true;
      };
      if (frameElement) {
        if (typeof ResizeObserver === "function") {
          resizeObserver = new ResizeObserver(handleResize);
          resizeObserver.observe(frameElement);
        } else {
          window.addEventListener("resize", handleResize);
          runtimeAudioDetach.push(() => {
            window.removeEventListener("resize", handleResize);
          });
        }
      }
      handleResize();

      // Offscreen pause.
      if (frameElement && typeof IntersectionObserver === "function") {
        intersectionObserver = new IntersectionObserver(
          (entries) => {
            for (const entry of entries) {
              currentRuntime.offscreen = !entry.isIntersecting;
              if (currentRuntime.offscreen) {
                currentRuntime.hoverActive = false;
                currentRuntime.requestClockReset = true;
              }
            }
          },
          { threshold: 0.01 },
        );
        intersectionObserver.observe(frameElement);
      }

      // Visibility handling.
      currentRuntime.hidden = document.hidden;
      const handleVisibility = () => {
        currentRuntime.hidden = document.hidden;
        currentRuntime.hoverActive = false;
        currentRuntime.requestClockReset = true;
      };
      document.addEventListener("visibilitychange", handleVisibility);
      runtimeAudioDetach.push(() => {
        document.removeEventListener("visibilitychange", handleVisibility);
      });

      // Hash hydration for shared replays.
      const hydrateHash = async (hash: string) => {
        if (!hash.startsWith("#alchemy=")) {
          return;
        }
        try {
          const recording = await decodeReplayHash(hash);
          if (cancelled) {
            return;
          }
          currentRuntime.startReplay(recording);
        } catch (error) {
          if (cancelled) {
            return;
          }
          setErrorMessage(
            `replay link could not be read: ${describeError(error)}`,
          );
          if (window.location.hash === hash) {
            try {
              window.history.replaceState(
                null,
                "",
                window.location.pathname + window.location.search,
              );
            } catch {
              // leave the address alone if the browser refuses
            }
          }
        }
      };
      const handleHashChange = () => {
        void hydrateHash(window.location.hash);
      };
      window.addEventListener("hashchange", handleHashChange);
      runtimeAudioDetach.push(() => {
        window.removeEventListener("hashchange", handleHashChange);
      });
      void hydrateHash(window.location.hash);

      // Fixed-step simulation loop.
      let lastNow: number | null = null;
      let accumulator = 0;
      let wasHalted = false;
      let fpsFrames = 0;
      let fpsStart = 0;
      let lastSample = -Infinity;

      function publishSample(now: number, forceChecksum = false): void {
        let telemetry: ReturnType<AlchemyWasmBridge["getTelemetry"]>;
        try {
          telemetry = loadedBridge.getTelemetry();
        } catch {
          return;
        }
        const checksumHex = forceChecksum
          ? refreshChecksum(true)
          : latestRef.current.playing
            ? refreshChecksum(false)
            : cachedChecksumHex;
        const snapshot = liveStore.getSnapshot();
        let reading = snapshot.reading;
        if (
          currentRuntime.hoverActive &&
          currentRuntime.hoverX !== null &&
          currentRuntime.hoverY !== null
        ) {
          const cell = currentRuntime.hoverY * SIM_W + currentRuntime.hoverX;
          if (
            cell !== currentRuntime.lastHoverCell ||
            now - currentRuntime.lastInspectAt >= INSPECT_INTERVAL_MS
          ) {
            try {
              reading = loadedBridge.inspect(
                currentRuntime.hoverX,
                currentRuntime.hoverY,
              );
              currentRuntime.lastHoverCell = cell;
              currentRuntime.lastInspectAt = now;
            } catch {
              reading = snapshot.reading;
            }
          }
        }
        let replayTick = currentRuntime.runner
          ? currentRuntime.runner.getTick()
          : 0;
        if (currentRuntime.seeking && currentRuntime.seekTick !== null) {
          replayTick = currentRuntime.seekTick;
        }
        liveStore.set({
          reading,
          fps: currentRuntime.fps,
          tick: telemetry.tick,
          activeChunks: telemetry.activeChunks,
          activeCells: telemetry.activeCells,
          checksumHex,
          reactionsTick: telemetry.reactionsTick,
          raysTraced: telemetry.raysTraced,
          arcsFired: telemetry.arcsFired,
          replayTick,
        });
      }

      const frame = (now: number) => {
        if (cancelled) {
          return;
        }
        rafId = requestAnimationFrame(frame);
        const latest = latestRef.current;
        const halted =
          Boolean(currentRuntime.hidden) ||
          currentRuntime.offscreen ||
          currentRuntime.contextLost;

        createdAudio.setHidden(halted);
        createdAudio.setPaused(!latest.playing);

        if (halted !== wasHalted) {
          wasHalted = halted;
          lastNow = now;
          accumulator = 0;
        }
        if (currentRuntime.requestClockReset) {
          currentRuntime.requestClockReset = false;
          lastNow = now;
          accumulator = 0;
        }
        if (lastNow === null) {
          lastNow = now;
        }
        const dtMs = Math.min(MAX_FRAME_DT_MS, Math.max(0, now - lastNow));
        lastNow = now;

        let steps = 0;
        if (!halted) {
          if (currentRuntime.runner) {
            const runner = currentRuntime.runner;
            if (latest.playing && !currentRuntime.seeking && !runner.isDone()) {
              accumulator += (dtMs / 1000) * latest.speed;
              while (accumulator >= STEP_SECONDS && steps < MAX_CATCHUP_STEPS) {
                let advanced = false;
                try {
                  advanced = runner.stepOne();
                } catch (error) {
                  setErrorMessage(
                    `replay step failed: ${describeError(error)}`,
                  );
                  currentRuntime.runner = null;
                  setReplaySession(null);
                  break;
                }
                if (!advanced) {
                  accumulator = 0;
                  break;
                }
                steps += 1;
                accumulator -= STEP_SECONDS;
                createdAudio.ingestTick(
                  loadedBridge.getFieldsI32(),
                  STEP_SECONDS,
                );
                if (runner.isDone()) {
                  accumulator = 0;
                  break;
                }
              }
              if (accumulator >= STEP_SECONDS) {
                accumulator = 0;
              }
            } else if (!latest.playing || currentRuntime.seeking) {
              accumulator = 0;
            }
            if (
              runner.isDone() &&
              !currentRuntime.replayDoneNotified &&
              !currentRuntime.seeking
            ) {
              currentRuntime.replayDoneNotified = true;
              latestRef.current.playing = false;
              setPlaying(false);
              setStatusMessage("replay finished");
              currentRuntime.dirty = true;
            }
          } else if (latest.playing) {
            accumulator += (dtMs / 1000) * latest.speed;
            while (accumulator >= STEP_SECONDS && steps < MAX_CATCHUP_STEPS) {
              try {
                loadedBridge.step();
                createdAudio.ingestTick(
                  loadedBridge.getFieldsI32(),
                  STEP_SECONDS,
                );
              } catch (error) {
                setErrorMessage(
                  `simulation step failed: ${describeError(error)}`,
                );
                latestRef.current.playing = false;
                setPlaying(false);
                break;
              }
              accumulator -= STEP_SECONDS;
              steps += 1;
            }
            if (accumulator >= STEP_SECONDS) {
              accumulator = 0;
            }
          } else {
            accumulator = 0;
          }

          if (steps > 0 || currentRuntime.dirty) {
            try {
              loadedBridge.render(latest.lens, currentRuntime.darkMode ? 1 : 0);
              createdPresenter.present(
                loadedBridge.getRgbaBytes(),
                buildCursor(),
              );
            } catch (error) {
              setErrorMessage(`render failed: ${describeError(error)}`);
            }
            currentRuntime.dirty = false;
            currentRuntime.cursorDirty = false;
          } else if (currentRuntime.cursorDirty) {
            createdPresenter.presentCursorOnly(buildCursor());
            currentRuntime.cursorDirty = false;
          }

          fpsFrames += 1;
          if (now - fpsStart >= FPS_WINDOW_MS) {
            currentRuntime.fps = Math.round(
              (fpsFrames * 1000) / Math.max(1, now - fpsStart),
            );
            fpsFrames = 0;
            fpsStart = now;
          }

          // HUD telemetry commits are throttled to ~15 Hz so the rAF loop can
          // run at the display refresh rate; discrete events commit via
          // commitLive().
          if (now - lastSample >= LIVE_COMMIT_INTERVAL_MS) {
            lastSample = now;
            publishSample(now);
          }
        } else {
          accumulator = 0;
          fpsFrames = 0;
          fpsStart = now;
          lastSample = -Infinity;
        }

        createdAudio.renderFrame(now);
      };

      publishSample(performance.now(), true);
      rafId = requestAnimationFrame(frame);
    };

    void boot();

    return () => {
      cancelled = true;
      if (rafId !== 0) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      if (detachInteractions) {
        detachInteractions();
        detachInteractions = null;
      }
      for (const detach of runtimeAudioDetach) {
        try {
          detach();
        } catch {
          // listener already removed
        }
      }
      runtimeAudioDetach.length = 0;
      themeObserver?.disconnect();
      themeObserver = null;
      resizeObserver?.disconnect();
      resizeObserver = null;
      intersectionObserver?.disconnect();
      intersectionObserver = null;
      if (runtime) {
        runtime.seekAbort?.abort();
        runtime.seekAbort = null;
        runtime.seekTick = null;
        runtime.seeking = false;
        runtime.runner = null;
        if (runtimeRef.current === runtime) {
          runtimeRef.current = null;
        }
        runtime = null;
      }
      if (
        presenter &&
        originalCanvas &&
        presenter.getCanvas() !== originalCanvas
      ) {
        const activeCanvas = presenter.getCanvas();
        if (activeCanvas.parentNode) {
          activeCanvas.parentNode.replaceChild(originalCanvas, activeCanvas);
        }
      }
      audio?.dispose();
      audio = null;
      presenter?.dispose();
      presenter = null;
      bridge?.dispose();
      bridge = null;
    };
  }, [bootNonce, selectMaterialFromPipette, liveStore]);

  const handleLensKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLButtonElement>, index: number) => {
      const count = LENSES.length;
      let nextIndex = index;
      if (event.key === "ArrowRight" || event.key === "ArrowDown") {
        nextIndex = (index + 1) % count;
      } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
        nextIndex = (index - 1 + count) % count;
      } else if (event.key === "Home") {
        nextIndex = 0;
      } else if (event.key === "End") {
        nextIndex = count - 1;
      } else {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      const spec = LENSES[nextIndex];
      chooseLens(spec.id);
      lensButtonRefs.current[nextIndex]?.focus();
    },
    [chooseLens],
  );

  const handleToolKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLButtonElement>, index: number) => {
      const count = TOOLS.length;
      let nextIndex = index;
      if (event.key === "ArrowRight" || event.key === "ArrowDown") {
        nextIndex = (index + 1) % count;
      } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
        nextIndex = (index - 1 + count) % count;
      } else if (event.key === "Home") {
        nextIndex = 0;
      } else if (event.key === "End") {
        nextIndex = count - 1;
      } else {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      const spec = TOOLS[nextIndex];
      chooseTool(spec.id);
      toolButtonRefs.current[nextIndex]?.focus();
    },
    [chooseTool],
  );

  return (
    <div className={styles.studio} data-disable-single-key-nav="">
      <a href="#alchemy-vessel" className={styles.skipVessel}>
        skip to vessel
      </a>

      <div className={styles.topStrip}>
        <div className={styles.sceneControl}>
          <button
            type="button"
            className={styles.iconBtn}
            aria-label="previous scene"
            title="previous scene (shift+[)"
            onClick={() => cycleScene(-1)}
          >
            <PrevIcon />
          </button>
          <select
            className={styles.sceneSelect}
            aria-label="scene"
            value={sceneId}
            onChange={(event) => selectScene(Number(event.target.value))}
          >
            {SCENES.map((item) => (
              <option key={item.id} value={item.id}>
                {`${padCount(item.id + 1, 2)} ${item.title}`}
              </option>
            ))}
          </select>
          <button
            type="button"
            className={styles.iconBtn}
            aria-label="next scene"
            title="next scene (shift+])"
            onClick={() => cycleScene(1)}
          >
            <NextIcon />
          </button>
        </div>

        {/* biome-ignore lint/a11y/useSemanticElements: transport is a compact group of buttons, not a fieldset */}
        <div
          className={styles.transportGroup}
          role="group"
          aria-label="transport"
        >
          <button
            type="button"
            className={`${styles.iconBtn} ${styles.toggleBtn}`}
            aria-label={playing ? "pause" : "play"}
            aria-pressed={playing}
            title={playing ? "pause (space)" : "play (space)"}
            onClick={togglePlay}
          >
            {playing ? <PauseIcon /> : <PlayIcon />}
          </button>
          <button
            type="button"
            className={styles.iconBtn}
            aria-label="step one tick"
            title="step one tick (.)"
            onClick={stepOnce}
          >
            <StepIcon />
          </button>
          <button
            type="button"
            className={styles.iconBtn}
            aria-label="reset scene"
            title="reset scene (R)"
            onClick={resetScene}
          >
            <ResetIcon />
          </button>
          <button
            type="button"
            className={styles.iconBtn}
            aria-label="clear vessel"
            title="clear vessel (shift+R)"
            onClick={clearVessel}
          >
            <ClearIcon />
          </button>
        </div>

        <div className={styles.lensGroup} role="radiogroup" aria-label="lens">
          {LENSES.map((item, index) => {
            const checked = item.id === lens;
            return (
              // biome-ignore lint/a11y/useSemanticElements: roving radio buttons are styled instrument keys, not native radio inputs
              <button
                key={item.id}
                type="button"
                role="radio"
                aria-checked={checked}
                aria-label={`${item.name} lens (${item.shortcut})`}
                title={`${item.description} (${item.shortcut})`}
                tabIndex={checked ? 0 : -1}
                className={styles.lensBtn}
                data-active={checked ? "true" : undefined}
                ref={(element) => {
                  lensButtonRefs.current[index] = element;
                }}
                onClick={() => chooseLens(item.id)}
                onKeyDown={(event) => handleLensKeyDown(event, index)}
              >
                {item.short}
              </button>
            );
          })}
        </div>

        <div className={styles.topRight}>
          <div className={styles.audioGroup}>
            <button
              type="button"
              className={`${styles.iconBtn} ${styles.toggleBtn}`}
              aria-label={audioMuted ? "unmute audio" : "mute audio"}
              aria-pressed={!audioMuted}
              title="audio (M)"
              onClick={toggleMute}
            >
              {audioMuted ? <VolumeOffIcon /> : <VolumeOnIcon />}
            </button>
            <div className={styles.audioPopoverWrap} ref={volumeWrapRef}>
              <button
                type="button"
                className={styles.audioVolTrigger}
                aria-label="volume control"
                aria-expanded={volumeOpen}
                aria-controls="alchemy-volume-popover"
                title={
                  audioMuted
                    ? `volume ${volumePct}% (muted)`
                    : `volume ${volumePct}%`
                }
                onClick={() => setVolumeOpen((open) => !open)}
              >
                {`vol ${volumePct}%`}
              </button>
              {volumeOpen ? (
                <div
                  id="alchemy-volume-popover"
                  className={styles.audioPopover}
                  role="dialog"
                  aria-label="volume"
                >
                  <RotaryDial
                    id="alchemy-volume"
                    label="volume"
                    value={volumePct}
                    min={0}
                    max={100}
                    step={5}
                    defaultValue={DEFAULT_VOLUME_PCT}
                    unit="%"
                    compact
                    onChange={onVolumeChange}
                    onDetent={detent}
                  />
                </div>
              ) : null}
            </div>
          </div>
          <button
            type="button"
            className={`${styles.iconBtn} ${styles.toggleBtn}`}
            aria-label="bloom"
            aria-pressed={bloomOn}
            title="bloom"
            onClick={toggleBloom}
          >
            <BloomIcon />
          </button>
          <button
            type="button"
            className={`${styles.iconBtn} ${styles.toggleBtn}`}
            aria-label="copy share link"
            title="copy share link (shift+C)"
            onClick={() => {
              void copyShareUrl();
            }}
          >
            <ShareIcon />
          </button>
          <button
            type="button"
            className={`${styles.iconBtn} ${styles.toggleBtn}`}
            aria-label="export png"
            title="export png (shift+P)"
            onClick={() => {
              void exportPng();
            }}
          >
            <CameraIcon />
          </button>
        </div>
      </div>

      <div className={styles.stageGrid}>
        <div className={styles.vesselColumn}>
          <div
            ref={frameRef}
            className={styles.vesselFrame}
            id="alchemy-vessel"
            tabIndex={-1}
          >
            <canvas
              ref={canvasRef}
              className={styles.vesselCanvas}
              width={SIM_W}
              height={SIM_H}
              tabIndex={0}
              aria-label={`vessel: ${scene.title}`}
            />
            {kbCursor.visible ? (
              <div
                className={styles.kbReticle}
                aria-hidden="true"
                style={{
                  left: `${(kbCursor.x / SIM_W) * 100}%`,
                  top: `${(kbCursor.y / SIM_H) * 100}%`,
                }}
              />
            ) : null}
            {loading || loadError ? null : (
              <span
                className={styles.vesselBadge}
                data-state={replaying ? "replay" : playing ? "live" : "paused"}
              >
                {replaying ? "replay" : playing ? "live" : "paused"}
              </span>
            )}
            {loading ? (
              <div className={styles.vesselOverlay}>
                <span>warming the vessel</span>
              </div>
            ) : null}
            {loadError ? (
              <div className={styles.vesselError}>
                <h2>the vessel did not light</h2>
                <p>{loadError}</p>
                <button type="button" onClick={retryLoad}>
                  retry
                </button>
              </div>
            ) : null}
          </div>
          <VesselProbe store={liveStore} />
          <LensLegendStrip lens={lens} />
          <p className={styles.sceneHint}>
            {`${scene.subtitle}. ${scene.hint}.`}
          </p>
        </div>

        <div className={styles.bench}>
          <section
            className={styles.benchSection}
            aria-labelledby="alchemy-tools-heading"
          >
            <h2 className={styles.benchHeading} id="alchemy-tools-heading">
              tools <span>9 modes</span>
            </h2>
            <div
              className={styles.toolRail}
              role="radiogroup"
              aria-label="tools"
            >
              {TOOLS.map((item, index) => {
                const Icon = TOOL_ICONS[item.id];
                const selected = item.id === tool;
                return (
                  // biome-ignore lint/a11y/useSemanticElements: roving radio buttons are styled instrument keys, not native radio inputs
                  <button
                    key={item.id}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    aria-label={`${item.label} (${item.key})`}
                    title={item.hint}
                    tabIndex={selected ? 0 : -1}
                    className={styles.toolBtn}
                    data-active={selected ? "true" : undefined}
                    ref={(element) => {
                      toolButtonRefs.current[index] = element;
                    }}
                    onClick={() => chooseTool(item.id)}
                    onKeyDown={(event) => handleToolKeyDown(event, index)}
                  >
                    <Icon />
                    <span className={styles.toolKey}>{item.key}</span>
                    <span className={styles.toolLabel}>{item.label}</span>
                  </button>
                );
              })}
            </div>
          </section>

          <section
            className={styles.benchSection}
            aria-labelledby="alchemy-instruments-heading"
          >
            <h2
              className={styles.benchHeading}
              id="alchemy-instruments-heading"
            >
              instruments <span>drag, wheel, or arrows</span>
            </h2>
            <div className={styles.dialBank}>
              <RotaryDial
                id="alchemy-brush"
                label="brush"
                value={brushRadius}
                min={MIN_BRUSH}
                max={MAX_BRUSH}
                step={1}
                defaultValue={DEFAULT_BRUSH}
                unit="px"
                onChange={onBrushChange}
                onDetent={detent}
              />
              <RotaryDial
                id="alchemy-speed"
                label="speed"
                value={speed}
                stops={SPEED_STOPS}
                defaultValue={1}
                unit="x"
                onChange={onSpeedChange}
                onDetent={detent}
              />
              <RotaryDial
                id="alchemy-ambient"
                label="ambient"
                value={ambientK}
                min={70}
                max={1200}
                stops={AMBIENT_STOPS}
                defaultValue={295}
                unit="K"
                disabled={replaying}
                onChange={onAmbientChange}
                onDetent={detent}
              />
              <RotaryDial
                id="alchemy-sun"
                label="sun"
                value={sunPct}
                min={0}
                max={100}
                step={5}
                defaultValue={scene.sunIntensity}
                unit="%"
                disabled={replaying}
                onChange={onSunChange}
                onDetent={detent}
              />
            </div>
          </section>
        </div>
      </div>

      {replaySession ? (
        <ReplayBar
          store={liveStore}
          session={replaySession}
          onSeek={seekReplay}
          onExit={exitReplay}
        />
      ) : null}

      <SpecimenTray
        activeMatId={activeMatId}
        onSelectMat={selectMaterial}
        hotbarIds={hotbarIds}
        onPinHotbar={pinHotbar}
        searchInputRef={searchInputRef}
        onDetent={detent}
      />

      <details
        className={styles.drawer}
        open={drawerOpen}
        onToggle={(event) => setDrawerOpen(event.currentTarget.open)}
      >
        {/* biome-ignore lint/a11y/noStaticElementInteractions: summary is the native disclosure control for the drawer */}
        <summary
          className={styles.drawerSummary}
          onClick={(event) => {
            event.preventDefault();
            toggleDrawer();
          }}
        >
          replay, specs and shortcuts
        </summary>
        <div className={styles.drawerGrid}>
          <div className={styles.drawerCol}>
            <div className={styles.drawerCard}>
              <h2>deterministic replay</h2>
              <p>
                {`seed `}
                <code>{formatSeed(seed)}</code>
                {` · scene `}
                <code>{scene.slug}</code>
              </p>
              <div className={styles.drawerActions}>
                <button
                  type="button"
                  className={styles.drawerBtn}
                  onClick={randomizeSeed}
                >
                  new seed
                </button>
                <button
                  type="button"
                  className={styles.drawerBtn}
                  onClick={() => {
                    void copyShareUrl();
                  }}
                >
                  copy #alchemy link
                </button>
                <button
                  type="button"
                  className={styles.drawerBtn}
                  onClick={exportAlch}
                >
                  export .alch
                </button>
                <button
                  type="button"
                  className={styles.drawerBtn}
                  onClick={() => fileInputRef.current?.click()}
                >
                  import .alch
                </button>
                <button
                  type="button"
                  className={styles.drawerBtn}
                  onClick={startReplayFromRecorder}
                >
                  replay current recording
                </button>
              </div>
              <input
                ref={fileInputRef}
                type="file"
                accept=".alch,.json"
                className={styles.statusAnnounce}
                aria-label="import replay file"
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  event.target.value = "";
                  if (file) {
                    void importAlchFile(file);
                  }
                }}
              />
            </div>
            <EngineTelemetryCard engine={engine} store={liveStore} />
          </div>

          <div className={styles.drawerCol}>
            <div className={styles.drawerCard}>
              <h2>keyboard shortcuts</h2>
              <div className={styles.shortcutGrid}>
                <ShortcutTable
                  rows={SHORTCUT_ROWS.slice(0, SHORTCUT_SPLIT)}
                  caption="single-key shortcuts pause while typing in the specimen search"
                />
                <ShortcutTable rows={SHORTCUT_ROWS.slice(SHORTCUT_SPLIT)} />
              </div>
            </div>
          </div>
        </div>
      </details>

      {/* biome-ignore lint/a11y/useSemanticElements: the polite live region is a visually hidden status paragraph */}
      <p
        id="alchemy-status"
        className={styles.statusAnnounce}
        role="status"
        aria-live="polite"
        aria-atomic="true"
      >
        {statusMessage}
      </p>
      <p
        id="alchemy-error"
        className={styles.statusAnnounce}
        role="alert"
        aria-live="assertive"
        aria-atomic="true"
      >
        {errorMessage}
      </p>
    </div>
  );
}

export default AlchemyStudio;
