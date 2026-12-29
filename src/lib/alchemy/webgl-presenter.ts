// Presentation layer for the /alchemy 512x320 simulation vessel.
//
// The WASM renderer writes a 512x320 RGBA8 frame where the alpha byte is a
// selective-bloom emission mask (0 = never blooms), not opacity. WebGL2 uploads
// that buffer zero-copy into an immutable texStorage2D texture and draws one
// fullscreen triangle through the GLSL ES 3.00 shader pair from
// spec/lenses/palettes (always emitting alpha 1.0). When WebGL2 is unavailable
// or shader setup fails, a Canvas2D fallback draws the same frame with every
// alpha byte forced to 255 and a crisp 2D cursor ring.
//
// SSR safe: no window/document access at module scope.

export const SIM_W = 512;
export const SIM_H = 320;
export const FRAME_BYTES = SIM_W * SIM_H * 4;

const MAX_DPR = 2;
const SPILL_ATTENUATION = 0.35;
const BLOOM_STRENGTH_MIN = 0;
const BLOOM_STRENGTH_MAX = 2;
const BLOOM_STRENGTH_DEFAULT = 0.55;
const BLOOM_RADIUS_MIN = 1;
const BLOOM_RADIUS_MAX = 4;
const BLOOM_RADIUS_DEFAULT = 1;
const RING_COLOR_DEFAULT = "#d5a186";
const KEY_COLOR_DEFAULT = "#0e1315";
const FRAME_BYTES_ERROR = "capturePngBlob expects 655360 rgba bytes";
const TAU = Math.PI * 2;

const CONTEXT_ATTRIBUTES: WebGLContextAttributes = {
  preserveDrawingBuffer: false,
  alpha: false,
  antialias: false,
  depth: false,
  stencil: false,
  powerPreference: "high-performance",
};

export const VERTEX_SHADER = `#version 300 es
precision highp float;
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}
`;

export const FRAGMENT_SHADER = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

uniform sampler2D u_tex;          // 512x320 RGBA8; tex.a = emission mask (0=never blooms)
uniform vec2  u_simSize;          // (512.0, 320.0)
uniform vec2  u_resolution;       // drawing buffer px
uniform vec2  u_cursor;           // sim pixel coords, top-left origin
uniform float u_cursorRadius;     // sim pixels
uniform float u_cursorVisible;    // 0 or 1
uniform vec3  u_ringColor;        // theme accent (e.g. #d5a186)
uniform vec3  u_keyColor;         // #0e1315
uniform float u_bloomRadius;      // sim px (1.0)
uniform float u_bloomStrength;    // 0.55 normal, 0.0 when prefers-reduced-motion or disabled
uniform float u_spillAtten;       // 0.35

out vec4 fragColor;

const float W_CENTER = 0.25;
const float W_AXIAL  = 0.125;
const float W_DIAG   = 0.0625;

vec4 fetchSim(ivec2 p) {
  ivec2 sz = ivec2(u_simSize);
  return texelFetch(u_tex, clamp(p, ivec2(0), sz - ivec2(1)), 0);
}

void main() {
  vec2 simPerFrag = u_simSize / u_resolution;
  vec2 simPos = vec2(gl_FragCoord.x * simPerFrag.x, (u_resolution.y - gl_FragCoord.y) * simPerFrag.y);
  ivec2 sp = clamp(ivec2(floor(simPos)), ivec2(0), ivec2(u_simSize) - ivec2(1));
  vec4 base = fetchSim(sp);
  vec3 rgb = base.rgb;

  if (u_bloomStrength > 0.001) {
    int R = max(int(floor(u_bloomRadius + 0.5)), 1);
    vec3 bloom = W_CENTER * (base.rgb * base.a);
    vec4 tL = fetchSim(sp + ivec2(-R, 0)), tR = fetchSim(sp + ivec2(R, 0));
    vec4 tU = fetchSim(sp + ivec2(0, -R)), tD = fetchSim(sp + ivec2(0, R));
    bloom += W_AXIAL * (tL.rgb*tL.a + tR.rgb*tR.a + tU.rgb*tU.a + tD.rgb*tD.a);
    vec4 tLU = fetchSim(sp + ivec2(-R,-R)), tRU = fetchSim(sp + ivec2(R,-R));
    vec4 tLD = fetchSim(sp + ivec2(-R, R)), tRD = fetchSim(sp + ivec2(R, R));
    bloom += W_DIAG * (tLU.rgb*tLU.a + tRU.rgb*tRU.a + tLD.rgb*tLD.a + tRD.rgb*tRD.a);
    float targetAtten = mix(u_spillAtten, 1.0, base.a);
    rgb += bloom * u_bloomStrength * targetAtten;
  }

  float vis = step(0.5, u_cursorVisible);
  float aa = 0.5 * max(simPerFrag.x, simPerFrag.y);
  float dist = length(simPos - u_cursor);
  float ring = 1.0 - smoothstep(0.5 - aa, 0.5 + aa, abs(dist - u_cursorRadius));
  float key  = 1.0 - smoothstep(1.0 - aa, 1.0 + aa, abs(dist - u_cursorRadius));
  rgb = mix(rgb, u_keyColor,  key  * vis * 0.55);
  rgb = mix(rgb, u_ringColor, ring * vis);

  fragColor = vec4(clamp(rgb, 0.0, 1.0), 1.0);
}
`;

export interface PresenterCursor {
  /** Simulation pixel column, top-left origin (0..512). */
  x: number;
  /** Simulation pixel row, top-left origin (0..320). */
  y: number;
  /** Brush ring radius in simulation pixels. */
  radius: number;
  visible: boolean;
}

export interface PresenterOptions {
  bloomEnabled?: boolean;
  bloomStrength?: number;
  bloomRadius?: number;
  ringColor?: string;
  keyColor?: string;
  reducedMotion?: boolean;
  onContextLost?: () => void;
  onContextRestored?: () => void;
}

export interface ResolvedPresenterOptions {
  bloomEnabled: boolean;
  bloomStrength: number;
  bloomRadius: number;
  /** Uniform value actually sent as u_bloomStrength (0 when disabled or reduced motion). */
  effectiveBloomStrength: number;
  ringColor: string;
  ringRgb: [number, number, number];
  keyColor: string;
  keyRgb: [number, number, number];
  reducedMotion: boolean;
  onContextLost?: () => void;
  onContextRestored?: () => void;
}

type Rgb01 = readonly [number, number, number];
type BackendKind = "webgl2" | "canvas2d";

const HIDDEN_CURSOR: PresenterCursor = {
  x: 0,
  y: 0,
  radius: 0,
  visible: false,
};

interface PresenterStyleState {
  ringColor: string;
  ringRgb: Rgb01;
  keyColor: string;
  keyRgb: Rgb01;
  /** Already-gated bloom strength (0 when disabled or reduced motion). */
  bloomStrength: number;
  bloomRadius: number;
  reducedMotion: boolean;
}

interface BackendCallbacks {
  onContextLost?: () => void;
  onContextRestored?: () => void;
}

interface PresenterBackend {
  readonly kind: BackendKind;
  readonly contextLost: boolean;
  setStyle(style: PresenterStyleState): void;
  resize(cssWidth: number, cssHeight: number, dpr: number): void;
  presentFrame(rgbaBytes: Uint8Array, cursor: PresenterCursor): void;
  presentCursor(cursor: PresenterCursor): void;
  snapshotInto(target: CanvasRenderingContext2D): boolean;
  dispose(): void;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return clamp(value, 0, 1);
}

function clampNumber(
  value: number,
  min: number,
  max: number,
  fallback: number,
): number {
  if (!Number.isFinite(value)) {
    return fallback;
  }
  return clamp(value, min, max);
}

function parseHexBytes(hex: string): [number, number, number] | null {
  if (typeof hex !== "string") {
    return null;
  }
  let body = hex.trim().toLowerCase();
  if (body.startsWith("#")) {
    body = body.slice(1);
  }
  if (body.length === 3 && /^[0-9a-f]{3}$/.test(body)) {
    return [
      Number.parseInt(`${body[0]}${body[0]}`, 16),
      Number.parseInt(`${body[1]}${body[1]}`, 16),
      Number.parseInt(`${body[2]}${body[2]}`, 16),
    ];
  }
  if (body.length === 6 && /^[0-9a-f]{6}$/.test(body)) {
    return [
      Number.parseInt(body.slice(0, 2), 16),
      Number.parseInt(body.slice(2, 4), 16),
      Number.parseInt(body.slice(4, 6), 16),
    ];
  }
  return null;
}

/**
 * Parse "#rgb" or "#rrggbb" (leading "#" optional) into 0..1 RGB floats.
 * Invalid input returns [1, 1, 1].
 */
export function parseHexRgb01(hex: string): [number, number, number] {
  const bytes = parseHexBytes(hex);
  if (bytes === null) {
    return [1, 1, 1];
  }
  return [bytes[0] / 255, bytes[1] / 255, bytes[2] / 255];
}

function normalizeHex(hex: string, fallback: string): string {
  const bytes = parseHexBytes(hex);
  if (bytes === null) {
    return fallback;
  }
  const part = (byte: number): string => byte.toString(16).padStart(2, "0");
  return `#${part(bytes[0])}${part(bytes[1])}${part(bytes[2])}`;
}

function rgb01ToCss(rgb: Rgb01, alpha: number): string {
  return `rgba(${Math.round(clamp01(rgb[0]) * 255)}, ${Math.round(
    clamp01(rgb[1]) * 255,
  )}, ${Math.round(clamp01(rgb[2]) * 255)}, ${alpha})`;
}

function copyRgb(rgb: Rgb01): [number, number, number] {
  return [rgb[0], rgb[1], rgb[2]];
}

function normalizeCursor(cursor: PresenterCursor): PresenterCursor {
  const x = Number.isFinite(cursor.x) ? cursor.x : 0;
  const y = Number.isFinite(cursor.y) ? cursor.y : 0;
  const radius =
    Number.isFinite(cursor.radius) && cursor.radius > 0 ? cursor.radius : 0;
  return { x, y, radius, visible: cursor.visible === true };
}

function resolveOptions(
  previous: ResolvedPresenterOptions | null,
  patch: PresenterOptions,
): ResolvedPresenterOptions {
  const bloomEnabled =
    patch.bloomEnabled !== undefined
      ? Boolean(patch.bloomEnabled)
      : (previous?.bloomEnabled ?? true);
  const bloomStrength =
    patch.bloomStrength !== undefined
      ? clampNumber(
          patch.bloomStrength,
          BLOOM_STRENGTH_MIN,
          BLOOM_STRENGTH_MAX,
          BLOOM_STRENGTH_DEFAULT,
        )
      : (previous?.bloomStrength ?? BLOOM_STRENGTH_DEFAULT);
  const bloomRadius =
    patch.bloomRadius !== undefined
      ? clampNumber(
          patch.bloomRadius,
          BLOOM_RADIUS_MIN,
          BLOOM_RADIUS_MAX,
          BLOOM_RADIUS_DEFAULT,
        )
      : (previous?.bloomRadius ?? BLOOM_RADIUS_DEFAULT);
  const ringColor =
    patch.ringColor !== undefined
      ? normalizeHex(patch.ringColor, RING_COLOR_DEFAULT)
      : (previous?.ringColor ?? RING_COLOR_DEFAULT);
  const keyColor =
    patch.keyColor !== undefined
      ? normalizeHex(patch.keyColor, KEY_COLOR_DEFAULT)
      : (previous?.keyColor ?? KEY_COLOR_DEFAULT);
  const reducedMotion =
    patch.reducedMotion !== undefined
      ? Boolean(patch.reducedMotion)
      : (previous?.reducedMotion ?? false);
  const onContextLost =
    patch.onContextLost !== undefined
      ? patch.onContextLost
      : previous?.onContextLost;
  const onContextRestored =
    patch.onContextRestored !== undefined
      ? patch.onContextRestored
      : previous?.onContextRestored;
  const effectiveBloomStrength =
    bloomEnabled && !reducedMotion ? bloomStrength : 0;
  const resolved: ResolvedPresenterOptions = {
    bloomEnabled,
    bloomStrength,
    bloomRadius,
    effectiveBloomStrength,
    ringColor,
    ringRgb: parseHexRgb01(ringColor),
    keyColor,
    keyRgb: parseHexRgb01(keyColor),
    reducedMotion,
  };
  if (onContextLost !== undefined) {
    resolved.onContextLost = onContextLost;
  }
  if (onContextRestored !== undefined) {
    resolved.onContextRestored = onContextRestored;
  }
  return resolved;
}

function toStyleState(options: ResolvedPresenterOptions): PresenterStyleState {
  return {
    ringColor: options.ringColor,
    ringRgb: copyRgb(options.ringRgb),
    keyColor: options.keyColor,
    keyRgb: copyRgb(options.keyRgb),
    bloomStrength: options.effectiveBloomStrength,
    bloomRadius: options.bloomRadius,
    reducedMotion: options.reducedMotion,
  };
}

function toError(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value));
}

export class AlchemyPresenter {
  private canvas: HTMLCanvasElement;
  private readonly backend: PresenterBackend;
  private readonly backendKind: BackendKind;
  private options: ResolvedPresenterOptions;
  private cursor: PresenterCursor = { ...HIDDEN_CURSOR };
  private lastFrame: Uint8Array | null = null;
  private disposed = false;

  constructor(canvas: HTMLCanvasElement, options: PresenterOptions = {}) {
    if (!canvas || typeof canvas.getContext !== "function") {
      throw new Error("AlchemyPresenter requires a canvas element");
    }
    this.options = resolveOptions(null, options);
    const created = createBackend(canvas, toStyleState(this.options), {
      onContextLost: () => {
        if (!this.disposed) {
          this.options.onContextLost?.();
        }
      },
      onContextRestored: () => {
        if (!this.disposed) {
          this.options.onContextRestored?.();
        }
      },
    });
    this.canvas = created.canvas;
    this.backend = created.backend;
    this.backendKind = created.backend.kind;
  }

  getBackend(): "webgl2" | "canvas2d" {
    return this.backendKind;
  }

  getCanvas(): HTMLCanvasElement {
    return this.canvas;
  }

  isContextLost(): boolean {
    return this.disposed || this.backend.contextLost;
  }

  isDisposed(): boolean {
    return this.disposed;
  }

  hasFrame(): boolean {
    return this.lastFrame !== null;
  }

  getCursor(): PresenterCursor {
    return { ...this.cursor };
  }

  getOptions(): ResolvedPresenterOptions {
    const options = this.options;
    const copy: ResolvedPresenterOptions = {
      bloomEnabled: options.bloomEnabled,
      bloomStrength: options.bloomStrength,
      bloomRadius: options.bloomRadius,
      effectiveBloomStrength: options.effectiveBloomStrength,
      ringColor: options.ringColor,
      ringRgb: copyRgb(options.ringRgb),
      keyColor: options.keyColor,
      keyRgb: copyRgb(options.keyRgb),
      reducedMotion: options.reducedMotion,
    };
    if (options.onContextLost !== undefined) {
      copy.onContextLost = options.onContextLost;
    }
    if (options.onContextRestored !== undefined) {
      copy.onContextRestored = options.onContextRestored;
    }
    return copy;
  }

  /**
   * Merge option patches. Undefined entries are ignored; invalid colors and
   * non-finite numbers reset that field to its default; numbers are clamped.
   * Re-renders the current frame immediately.
   */
  setOptions(options: Partial<PresenterOptions>): void {
    if (this.disposed) {
      return;
    }
    this.options = resolveOptions(this.options, options);
    this.backend.setStyle(toStyleState(this.options));
    if (this.lastFrame !== null && !this.backend.contextLost) {
      this.backend.presentCursor(this.cursor);
    }
  }

  setReducedMotion(reducedMotion: boolean): void {
    this.setOptions({ reducedMotion });
  }

  /**
   * Upload 512x320 RGBA8 bytes (655360 bytes) and draw with the cursor ring.
   * Wrong-length input is ignored. When cursor is omitted the previous cursor
   * is reused (initially hidden).
   */
  present(rgbaBytes: Uint8Array, cursor?: PresenterCursor): void {
    if (this.disposed) {
      return;
    }
    if (!rgbaBytes || rgbaBytes.byteLength !== FRAME_BYTES) {
      return;
    }
    if (cursor !== undefined) {
      this.cursor = normalizeCursor(cursor);
    }
    if (this.lastFrame === null) {
      this.lastFrame = new Uint8Array(FRAME_BYTES);
    }
    this.lastFrame.set(rgbaBytes);
    if (this.backend.contextLost) {
      return;
    }
    this.backend.presentFrame(rgbaBytes, this.cursor);
  }

  /**
   * Redraw the cursor ring over the existing frame without re-uploading the
   * texture. The cursor is remembered even when there is no frame yet.
   */
  presentCursorOnly(cursor: PresenterCursor): void {
    if (this.disposed) {
      return;
    }
    this.cursor = normalizeCursor(cursor);
    if (this.lastFrame === null || this.backend.contextLost) {
      return;
    }
    this.backend.presentCursor(this.cursor);
  }

  /**
   * Set the backing store size from CSS pixels. DPR is capped at 2. The
   * current frame is re-presented after the resize.
   */
  resize(cssWidth: number, cssHeight: number, dpr: number): void {
    if (this.disposed) {
      return;
    }
    const width = Number.isFinite(cssWidth) && cssWidth > 0 ? cssWidth : SIM_W;
    const height =
      Number.isFinite(cssHeight) && cssHeight > 0 ? cssHeight : SIM_H;
    const scale = Number.isFinite(dpr) ? clamp(dpr, 1, MAX_DPR) : 1;
    this.backend.resize(width, height, scale);
  }

  /**
   * 512x320 PNG snapshot.
   *
   * Without rgbaBytes: captures the displayed frame (bloom + palette, never the
   * cursor ring) by synchronously copying the WebGL drawing buffer right after
   * a fresh draw in the same task, so preserveDrawingBuffer: false never yields
   * blank pixels. Falls back to the opaque raw sim frame if the context is lost.
   *
   * With rgbaBytes: composites those bytes directly (alpha forced to 255, no
   * bloom, no ring) and works even before any present().
   */
  capturePngBlob(rgbaBytes?: Uint8Array): Promise<Blob> {
    if (this.disposed) {
      return Promise.reject(new Error("presenter disposed"));
    }
    if (typeof document === "undefined") {
      return Promise.reject(new Error("document unavailable"));
    }
    if (rgbaBytes !== undefined) {
      if (!rgbaBytes || rgbaBytes.byteLength !== FRAME_BYTES) {
        return Promise.reject(new Error(FRAME_BYTES_ERROR));
      }
    } else if (this.lastFrame === null) {
      return Promise.reject(new Error("no frame to capture"));
    }
    const targetCanvas = document.createElement("canvas");
    targetCanvas.width = SIM_W;
    targetCanvas.height = SIM_H;
    const target = targetCanvas.getContext("2d");
    if (target === null) {
      return Promise.reject(new Error("2d context unavailable"));
    }
    target.imageSmoothingEnabled = true;
    target.imageSmoothingQuality = "high";
    if (rgbaBytes !== undefined) {
      composeRawFrame(target, rgbaBytes);
      return encodePng(targetCanvas);
    }
    const frame = this.lastFrame;
    if (frame === null) {
      return Promise.reject(new Error("no frame to capture"));
    }
    let captured = false;
    if (!this.backend.contextLost) {
      try {
        captured = this.backend.snapshotInto(target);
      } catch {
        captured = false;
      }
    }
    if (!captured) {
      composeRawFrame(target, frame);
    }
    return encodePng(targetCanvas);
  }

  /**
   * Idempotent teardown, safe for React Strict Mode double cleanup. Removes
   * context listeners, releases GL resources, drops the retained frame and
   * clears callbacks. Later calls are ignored (capturePngBlob rejects).
   */
  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    try {
      this.backend.dispose();
    } catch {
      // dispose must never throw (Strict Mode cleanup)
    }
    this.lastFrame = null;
    this.cursor = { ...HIDDEN_CURSOR };
    this.options.onContextLost = undefined;
    this.options.onContextRestored = undefined;
  }
}

export function createAlchemyPresenter(
  canvas: HTMLCanvasElement,
  options?: PresenterOptions,
): AlchemyPresenter {
  return new AlchemyPresenter(canvas, options);
}

// ---------------------------------------------------------------------------
// Shared PNG helpers
// ---------------------------------------------------------------------------

function composeRawFrame(
  target: CanvasRenderingContext2D,
  rgbaBytes: Uint8Array,
): void {
  const image = target.createImageData(SIM_W, SIM_H);
  const data = image.data;
  data.set(rgbaBytes);
  // WASM alpha is a bloom emission mask, not opacity.
  for (let i = 3; i < FRAME_BYTES; i += 4) {
    data[i] = 255;
  }
  target.putImageData(image, 0, 0);
}

function encodePng(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise<Blob>((resolve, reject) => {
    try {
      canvas.toBlob((blob) => {
        if (blob) {
          resolve(blob);
        } else {
          reject(new Error("png encode failed"));
        }
      }, "image/png");
    } catch (error) {
      reject(toError(error));
    }
  });
}

function get2dContext(
  canvas: HTMLCanvasElement,
): CanvasRenderingContext2D | null {
  try {
    return canvas.getContext("2d", { alpha: false });
  } catch {
    return null;
  }
}

function createFallbackCanvas(old: HTMLCanvasElement): HTMLCanvasElement {
  const doc = old.ownerDocument;
  if (!doc || typeof doc.createElement !== "function") {
    return old;
  }
  const fresh = doc.createElement("canvas");
  fresh.width = old.width;
  fresh.height = old.height;
  for (const attr of ["class", "style", "id", "role", "aria-label"]) {
    const value = old.getAttribute(attr);
    if (value !== null) {
      fresh.setAttribute(attr, value);
    }
  }
  if (old.parentNode) {
    old.parentNode.replaceChild(fresh, old);
  }
  return fresh;
}

// ---------------------------------------------------------------------------
// Backend selection
// ---------------------------------------------------------------------------

function createBackend(
  canvas: HTMLCanvasElement,
  style: PresenterStyleState,
  callbacks: BackendCallbacks,
): { backend: PresenterBackend; canvas: HTMLCanvasElement } {
  let gl: WebGL2RenderingContext | null = null;
  try {
    gl = canvas.getContext("webgl2", CONTEXT_ATTRIBUTES);
  } catch {
    gl = null;
  }
  if (gl !== null) {
    try {
      const backend = new WebGL2Backend(
        canvas,
        gl,
        style,
        callbacks.onContextLost,
        callbacks.onContextRestored,
      );
      return { backend, canvas };
    } catch {
      // Shader compile/link or resource init failed. The canvas is now bound to
      // WebGL2 for life and cannot return a 2d context, so the Canvas2D
      // fallback gets a fresh canvas node.
      const fallbackCanvas = createFallbackCanvas(canvas);
      const ctx = get2dContext(fallbackCanvas);
      if (ctx !== null) {
        return {
          backend: new Canvas2DBackend(fallbackCanvas, ctx, style),
          canvas: fallbackCanvas,
        };
      }
      return { backend: new NullBackend(), canvas: fallbackCanvas };
    }
  }
  const ctx = get2dContext(canvas);
  if (ctx !== null) {
    return { backend: new Canvas2DBackend(canvas, ctx, style), canvas };
  }
  return { backend: new NullBackend(), canvas };
}

class NullBackend implements PresenterBackend {
  readonly kind: BackendKind = "canvas2d";
  readonly contextLost = false;

  setStyle(_style: PresenterStyleState): void {
    // no-op
  }

  resize(_cssWidth: number, _cssHeight: number, _dpr: number): void {
    // no-op
  }

  presentFrame(_rgbaBytes: Uint8Array, _cursor: PresenterCursor): void {
    // no-op
  }

  presentCursor(_cursor: PresenterCursor): void {
    // no-op
  }

  snapshotInto(_target: CanvasRenderingContext2D): boolean {
    return false;
  }

  dispose(): void {
    // no-op
  }
}

// ---------------------------------------------------------------------------
// WebGL2 backend
// ---------------------------------------------------------------------------

interface UniformLocations {
  tex: WebGLUniformLocation | null;
  simSize: WebGLUniformLocation | null;
  resolution: WebGLUniformLocation | null;
  cursor: WebGLUniformLocation | null;
  cursorRadius: WebGLUniformLocation | null;
  cursorVisible: WebGLUniformLocation | null;
  ringColor: WebGLUniformLocation | null;
  keyColor: WebGLUniformLocation | null;
  bloomRadius: WebGLUniformLocation | null;
  bloomStrength: WebGLUniformLocation | null;
  spillAtten: WebGLUniformLocation | null;
}

function compileShader(
  gl: WebGL2RenderingContext,
  type: number,
  source: string,
): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) {
    throw new Error("WebGL2: createShader returned null");
  }
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader) ?? "(no shader info log)";
    gl.deleteShader(shader);
    const kind = type === gl.VERTEX_SHADER ? "vertex" : "fragment";
    throw new Error(`WebGL2 ${kind} shader compile failed: ${log}`);
  }
  return shader;
}

function linkProgram(
  gl: WebGL2RenderingContext,
  vertexShader: WebGLShader,
  fragmentShader: WebGLShader,
): WebGLProgram {
  const program = gl.createProgram();
  if (!program) {
    throw new Error("WebGL2: createProgram returned null");
  }
  gl.attachShader(program, vertexShader);
  gl.attachShader(program, fragmentShader);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(program) ?? "(no program info log)";
    gl.deleteProgram(program);
    throw new Error(`WebGL2 program link failed: ${log}`);
  }
  return program;
}

class WebGL2Backend implements PresenterBackend {
  readonly kind: BackendKind = "webgl2";

  private readonly canvas: HTMLCanvasElement;
  private readonly gl: WebGL2RenderingContext;
  private readonly onContextLost: (() => void) | undefined;
  private readonly onContextRestored: (() => void) | undefined;

  private vertexShader: WebGLShader | null = null;
  private fragmentShader: WebGLShader | null = null;
  private program: WebGLProgram | null = null;
  private uniforms: UniformLocations | null = null;
  private texture: WebGLTexture | null = null;
  private vao: WebGLVertexArrayObject | null = null;

  private disposed = false;
  private lost = false;
  private fatal = false;
  private frameInTexture = false;
  private lastRgbaBytes: Uint8Array | null = null;

  private backingWidth: number;
  private backingHeight: number;

  private cursorX = 0;
  private cursorY = 0;
  private cursorRadius = 0;
  private cursorVisible = false;

  private ringRgb: Rgb01 = parseHexRgb01(RING_COLOR_DEFAULT);
  private keyRgb: Rgb01 = parseHexRgb01(KEY_COLOR_DEFAULT);
  private bloomStrength = 0;
  private bloomRadius = BLOOM_RADIUS_DEFAULT;

  constructor(
    canvas: HTMLCanvasElement,
    gl: WebGL2RenderingContext,
    style: PresenterStyleState,
    onContextLost?: () => void,
    onContextRestored?: () => void,
  ) {
    this.canvas = canvas;
    this.gl = gl;
    this.onContextLost = onContextLost;
    this.onContextRestored = onContextRestored;
    this.backingWidth = Math.max(1, canvas.width);
    this.backingHeight = Math.max(1, canvas.height);
    this.setStyle(style);
    try {
      this.buildResources();
    } catch (error) {
      this.releaseResources();
      throw error;
    }
    gl.viewport(0, 0, this.backingWidth, this.backingHeight);
    canvas.addEventListener("webglcontextlost", this.handleContextLost, false);
    canvas.addEventListener(
      "webglcontextrestored",
      this.handleContextRestored,
      false,
    );
  }

  get contextLost(): boolean {
    const glLost =
      typeof this.gl.isContextLost === "function"
        ? this.gl.isContextLost()
        : false;
    return this.lost || this.fatal || glLost;
  }

  setStyle(style: PresenterStyleState): void {
    this.ringRgb = copyRgb(style.ringRgb);
    this.keyRgb = copyRgb(style.keyRgb);
    this.bloomStrength = style.bloomStrength;
    this.bloomRadius = style.bloomRadius;
  }

  resize(cssWidth: number, cssHeight: number, dpr: number): void {
    if (this.disposed) {
      return;
    }
    const scale = Number.isFinite(dpr) && dpr > 0 ? Math.min(dpr, MAX_DPR) : 1;
    const width = Math.max(1, Math.round(cssWidth * scale));
    const height = Math.max(1, Math.round(cssHeight * scale));
    const widthChanged = width !== this.canvas.width;
    const heightChanged = height !== this.canvas.height;
    if (widthChanged) {
      this.canvas.width = width;
    }
    if (heightChanged) {
      this.canvas.height = height;
    }
    const viewportChanged =
      width !== this.backingWidth || height !== this.backingHeight;
    this.backingWidth = width;
    this.backingHeight = height;
    if ((widthChanged || heightChanged || viewportChanged) && this.isUsable()) {
      this.gl.viewport(0, 0, width, height);
      if (this.frameInTexture) {
        // Assigning canvas.width/height cleared the drawing buffer; repaint now
        // so a paused canvas does not flash blank until the next frame.
        this.draw();
      }
    }
  }

  presentFrame(rgbaBytes: Uint8Array, cursor: PresenterCursor): void {
    if (this.disposed || rgbaBytes.byteLength < FRAME_BYTES) {
      return;
    }
    // Keep the latest view so a context restore can re-upload it.
    this.lastRgbaBytes = rgbaBytes;
    this.applyCursor(cursor);
    if (!this.isUsable()) {
      return;
    }
    this.uploadTexture(rgbaBytes);
    this.frameInTexture = true;
    this.draw();
  }

  presentCursor(cursor: PresenterCursor): void {
    if (this.disposed) {
      return;
    }
    this.applyCursor(cursor);
    if (!this.frameInTexture || !this.isUsable()) {
      return;
    }
    this.draw();
  }

  snapshotInto(target: CanvasRenderingContext2D): boolean {
    if (!this.isUsable() || !this.frameInTexture) {
      return false;
    }
    const visible = this.cursorVisible;
    this.cursorVisible = false;
    this.draw();
    target.drawImage(this.canvas, 0, 0, SIM_W, SIM_H);
    this.cursorVisible = visible;
    this.draw();
    return true;
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.canvas.removeEventListener("webglcontextlost", this.handleContextLost);
    this.canvas.removeEventListener(
      "webglcontextrestored",
      this.handleContextRestored,
    );
    // Do not call WEBGL_lose_context.loseContext(): React Strict Mode remounts
    // reuse the same canvas, and a force-lost context would break the new mount.
    this.releaseResources();
    this.lastRgbaBytes = null;
  }

  private applyCursor(cursor: PresenterCursor): void {
    this.cursorX = cursor.x;
    this.cursorY = cursor.y;
    this.cursorRadius = cursor.radius;
    this.cursorVisible = cursor.visible;
  }

  private isUsable(): boolean {
    return !this.disposed && !this.contextLost;
  }

  private buildResources(): void {
    const gl = this.gl;

    const vertexShader = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER);
    this.vertexShader = vertexShader;

    let fragmentShader: WebGLShader;
    try {
      fragmentShader = compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER);
    } catch (error) {
      gl.deleteShader(vertexShader);
      this.vertexShader = null;
      throw error;
    }
    this.fragmentShader = fragmentShader;

    let program: WebGLProgram;
    try {
      program = linkProgram(gl, vertexShader, fragmentShader);
    } catch (error) {
      gl.deleteShader(vertexShader);
      gl.deleteShader(fragmentShader);
      this.vertexShader = null;
      this.fragmentShader = null;
      throw error;
    }
    this.program = program;
    this.uniforms = {
      tex: gl.getUniformLocation(program, "u_tex"),
      simSize: gl.getUniformLocation(program, "u_simSize"),
      resolution: gl.getUniformLocation(program, "u_resolution"),
      cursor: gl.getUniformLocation(program, "u_cursor"),
      cursorRadius: gl.getUniformLocation(program, "u_cursorRadius"),
      cursorVisible: gl.getUniformLocation(program, "u_cursorVisible"),
      ringColor: gl.getUniformLocation(program, "u_ringColor"),
      keyColor: gl.getUniformLocation(program, "u_keyColor"),
      bloomRadius: gl.getUniformLocation(program, "u_bloomRadius"),
      bloomStrength: gl.getUniformLocation(program, "u_bloomStrength"),
      spillAtten: gl.getUniformLocation(program, "u_spillAtten"),
    };

    const texture = gl.createTexture();
    if (!texture) {
      throw new Error("WebGL2: createTexture returned null");
    }
    this.texture = texture;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, SIM_W, SIM_H);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    const vao = gl.createVertexArray();
    if (!vao) {
      throw new Error("WebGL2: createVertexArray returned null");
    }
    this.vao = vao;
    gl.bindVertexArray(vao);

    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);

    gl.disable(gl.BLEND);
    gl.disable(gl.CULL_FACE);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.DITHER);
    gl.disable(gl.SCISSOR_TEST);
    gl.disable(gl.STENCIL_TEST);
    gl.colorMask(true, true, true, true);
  }

  /** Drops handles without delete calls (used after context loss). */
  private forgetResources(): void {
    this.vertexShader = null;
    this.fragmentShader = null;
    this.program = null;
    this.uniforms = null;
    this.texture = null;
    this.vao = null;
    this.frameInTexture = false;
  }

  private releaseResources(): void {
    const gl = this.gl;
    try {
      if (this.program) {
        gl.deleteProgram(this.program);
      }
      if (this.vertexShader) {
        gl.deleteShader(this.vertexShader);
      }
      if (this.fragmentShader) {
        gl.deleteShader(this.fragmentShader);
      }
      if (this.texture) {
        gl.deleteTexture(this.texture);
      }
      if (this.vao) {
        gl.deleteVertexArray(this.vao);
      }
    } catch {
      // Ignore cleanup failures on a dying context.
    }
    this.forgetResources();
  }

  private uploadTexture(rgbaBytes: Uint8Array): void {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.texSubImage2D(
      gl.TEXTURE_2D,
      0,
      0,
      0,
      SIM_W,
      SIM_H,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      rgbaBytes,
    );
  }

  private draw(): void {
    if (!this.isUsable()) {
      return;
    }
    const gl = this.gl;
    const program = this.program;
    const uniforms = this.uniforms;
    const vao = this.vao;
    if (!program || !uniforms || !vao) {
      return;
    }

    gl.viewport(0, 0, this.backingWidth, this.backingHeight);
    // biome-ignore lint/correctness/useHookAtTopLevel: gl.useProgram is the WebGL2 call, not a React hook.
    gl.useProgram(program);
    gl.bindVertexArray(vao);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);

    gl.uniform1i(uniforms.tex, 0);
    gl.uniform2f(uniforms.simSize, SIM_W, SIM_H);
    gl.uniform2f(uniforms.resolution, this.backingWidth, this.backingHeight);
    gl.uniform2f(uniforms.cursor, this.cursorX, this.cursorY);
    gl.uniform1f(uniforms.cursorRadius, this.cursorRadius);
    gl.uniform1f(uniforms.cursorVisible, this.cursorVisible ? 1 : 0);
    gl.uniform3f(
      uniforms.ringColor,
      this.ringRgb[0],
      this.ringRgb[1],
      this.ringRgb[2],
    );
    gl.uniform3f(
      uniforms.keyColor,
      this.keyRgb[0],
      this.keyRgb[1],
      this.keyRgb[2],
    );
    gl.uniform1f(uniforms.bloomRadius, this.bloomRadius);
    gl.uniform1f(uniforms.bloomStrength, this.bloomStrength);
    gl.uniform1f(uniforms.spillAtten, SPILL_ATTENUATION);

    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  private readonly handleContextLost = (event: Event): void => {
    // Without preventDefault the browser never fires webglcontextrestored.
    event.preventDefault();
    if (this.disposed) {
      return;
    }
    this.lost = true;
    this.frameInTexture = false;
    this.onContextLost?.();
  };

  private readonly handleContextRestored = (): void => {
    if (this.disposed) {
      return;
    }
    // Every GL object died with the old context: drop stale handles without
    // calling delete*, then rebuild program, shaders, VAO and texStorage2D.
    this.forgetResources();
    try {
      this.buildResources();
      this.lost = false;
      const last = this.lastRgbaBytes;
      if (last !== null && last.byteLength >= FRAME_BYTES) {
        this.uploadTexture(last);
        this.frameInTexture = true;
      }
      this.gl.viewport(0, 0, this.backingWidth, this.backingHeight);
      if (this.frameInTexture) {
        this.draw();
      }
    } catch {
      // Rebuild failed: unrecoverable. Surface it as lost.
      this.fatal = true;
      this.lost = true;
      this.releaseResources();
      this.onContextLost?.();
      return;
    }
    this.onContextRestored?.();
  };
}

// ---------------------------------------------------------------------------
// Canvas2D fallback backend
// ---------------------------------------------------------------------------

class Canvas2DBackend implements PresenterBackend {
  readonly kind: BackendKind = "canvas2d";
  readonly contextLost = false;

  private readonly display: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly offscreen: HTMLCanvasElement;
  private readonly offCtx: CanvasRenderingContext2D;
  private readonly imageData: ImageData;

  private ringRgb: Rgb01 = parseHexRgb01(RING_COLOR_DEFAULT);
  private keyRgb: Rgb01 = parseHexRgb01(KEY_COLOR_DEFAULT);
  private reducedMotion = false;
  private lastCursor: PresenterCursor = { ...HIDDEN_CURSOR };
  private hasFrame = false;
  private disposed = false;

  constructor(
    canvas: HTMLCanvasElement,
    ctx: CanvasRenderingContext2D,
    style: PresenterStyleState,
  ) {
    const doc =
      canvas.ownerDocument ??
      (typeof document !== "undefined" ? document : null);
    if (!doc) {
      throw new Error("Canvas2D fallback unavailable: no document");
    }
    const offscreen = doc.createElement("canvas");
    offscreen.width = SIM_W;
    offscreen.height = SIM_H;
    const offCtx = offscreen.getContext("2d");
    if (!offCtx) {
      throw new Error(
        "Canvas2D fallback unavailable: offscreen 2D context could not be created",
      );
    }
    this.display = canvas;
    this.ctx = ctx;
    this.offscreen = offscreen;
    this.offCtx = offCtx;
    this.imageData = offCtx.createImageData(SIM_W, SIM_H);
    this.setStyle(style);
    ctx.imageSmoothingEnabled = false;
  }

  setStyle(style: PresenterStyleState): void {
    this.ringRgb = copyRgb(style.ringRgb);
    this.keyRgb = copyRgb(style.keyRgb);
    this.reducedMotion = style.reducedMotion;
  }

  resize(cssWidth: number, cssHeight: number, dpr: number): void {
    if (this.disposed) {
      return;
    }
    const scale = Number.isFinite(dpr) && dpr > 0 ? Math.min(dpr, MAX_DPR) : 1;
    const width = Math.max(1, Math.round(cssWidth * scale));
    const height = Math.max(1, Math.round(cssHeight * scale));
    if (this.display.width === width && this.display.height === height) {
      return;
    }
    this.display.width = width;
    this.display.height = height;
    // Assigning canvas.width/height resets the 2D context state, including
    // imageSmoothingEnabled; redraw() re-asserts it before every blit.
    if (this.hasFrame) {
      this.redraw();
    }
  }

  presentFrame(rgbaBytes: Uint8Array, cursor: PresenterCursor): void {
    if (this.disposed || rgbaBytes.byteLength !== FRAME_BYTES) {
      return;
    }
    this.blit(rgbaBytes);
    this.hasFrame = true;
    this.lastCursor = { ...cursor };
    this.redraw();
  }

  presentCursor(cursor: PresenterCursor): void {
    if (this.disposed || !this.hasFrame) {
      return;
    }
    this.lastCursor = { ...cursor };
    this.redraw();
  }

  snapshotInto(target: CanvasRenderingContext2D): boolean {
    if (!this.hasFrame || this.disposed) {
      return false;
    }
    // The offscreen buffer holds the ring-free 512x320 frame.
    target.drawImage(this.offscreen, 0, 0, SIM_W, SIM_H);
    return true;
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.offscreen.width = 1;
    this.offscreen.height = 1;
    this.hasFrame = false;
    this.lastCursor = { ...HIDDEN_CURSOR };
  }

  private blit(rgbaBytes: Uint8Array): void {
    const data = this.imageData.data;
    // Bulk copy, then force every alpha byte (offset 3) to 255: WASM alpha is
    // the bloom emission mask, not opacity.
    data.set(rgbaBytes);
    for (let i = 3; i < FRAME_BYTES; i += 4) {
      data[i] = 255;
    }
    this.offCtx.putImageData(this.imageData, 0, 0);
  }

  private redraw(): void {
    if (this.disposed || !this.hasFrame) {
      return;
    }
    const ctx = this.ctx;
    const display = this.display;
    ctx.imageSmoothingEnabled = false;
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "source-over";
    ctx.drawImage(
      this.offscreen,
      0,
      0,
      SIM_W,
      SIM_H,
      0,
      0,
      display.width,
      display.height,
    );
    this.drawRing(ctx, display, this.lastCursor);
  }

  private drawRing(
    ctx: CanvasRenderingContext2D,
    display: HTMLCanvasElement,
    cursor: PresenterCursor,
  ): void {
    if (!cursor.visible) {
      return;
    }
    if (!Number.isFinite(cursor.x) || !Number.isFinite(cursor.y)) {
      return;
    }
    const width = display.width;
    const height = display.height;
    if (width <= 0 || height <= 0) {
      return;
    }
    const scaleX = width / SIM_W;
    const scaleY = height / SIM_H;
    const cx = cursor.x * scaleX;
    const cy = cursor.y * scaleY;
    const radius = Math.max(0.5, cursor.radius) * scaleX;
    const keyWidth = Math.max(2, 2 * scaleX);
    const ringWidth = Math.max(1, scaleX);

    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, TAU);
    ctx.lineWidth = keyWidth;
    ctx.strokeStyle = rgb01ToCss(this.keyRgb, 0.55);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, TAU);
    ctx.lineWidth = ringWidth;
    ctx.strokeStyle = rgb01ToCss(this.ringRgb, 1);
    ctx.stroke();
    ctx.restore();
  }
}
