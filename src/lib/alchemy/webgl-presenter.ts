// Presentation layer for the /alchemy 512x320 simulation vessel.
//
// The WASM renderer writes a 512x320 RGBA8 frame where the alpha byte is a
// selective-bloom emission mask (0 = never blooms), not opacity. WebGL2 uploads
// that buffer zero-copy into an immutable texStorage2D texture and draws one
// fullscreen triangle through the GLSL ES 3.00 shader pair from
// spec/lenses/palettes (always emitting alpha 1.0). Smooth selective bloom runs
// through a half-res separable Gaussian FBO pipeline strictly gated by the
// emission mask, with a single-pass smooth Gaussian fallback when FBOs or the
// bloom programs are unavailable. When WebGL2 is unavailable or shader setup
// fails, a Canvas2D fallback draws the same frame with every alpha byte forced
// to 255 and a crisp 2D cursor ring.
//
// SSR safe: no window/document access at module scope.

export const SIM_W = 512;
export const SIM_H = 320;
export const FRAME_BYTES = SIM_W * SIM_H * 4;
export const BLOOM_W = SIM_W / 2;
export const BLOOM_H = SIM_H / 2;

const MAX_DPR = 2;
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

// Composite pass: crisp texelFetch base pixel + smooth selective bloom. When
// u_bloomMode > 0.5 the bloom comes from the half-res blurred FBO texture; when
// it is 0 the same shader evaluates a single-pass 5x5 Gaussian fallback so a
// constrained GPU still gets a smooth halo (never a discrete ghost ring).
// Emissive gating smoothstep(EMISSIVE_LOW, EMISSIVE_HIGH, tex.a) makes every
// alpha-0 mineral solid contribute exactly zero bloom.
export const FRAGMENT_SHADER = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

uniform sampler2D u_tex;          // 512x320 RGBA8; tex.a = emission mask (0=never blooms)
uniform sampler2D u_bloomTex;     // 256x160 blurred emission (u_bloomMode = 1)
uniform vec2  u_simSize;          // (512.0, 320.0)
uniform vec2  u_resolution;       // drawing buffer px
uniform vec2  u_cursor;           // sim pixel coords, top-left origin
uniform float u_cursorRadius;     // sim pixels
uniform float u_cursorVisible;    // 0 or 1
uniform vec3  u_ringColor;        // theme accent (e.g. #d5a186)
uniform vec3  u_keyColor;         // #0e1315
uniform float u_bloomRadius;      // sim px (1.0)
uniform float u_bloomStrength;    // 0.55 normal, 0.0 when prefers-reduced-motion or disabled
uniform float u_bloomMode;        // 1 = FBO bloom texture, 0 = inline smooth Gaussian

out vec4 fragColor;

const float BLOOM_KNEE = 0.55;
const float EMISSIVE_LOW = 0.08;
const float EMISSIVE_HIGH = 0.9;
// 2D Gaussian tap weight falloff for the 5x5 inline fallback (sigma ~1.25 taps).
const float FALLBACK_FALLOFF = 0.32;

vec4 fetchSim(ivec2 p) {
  ivec2 sz = ivec2(u_simSize);
  return texelFetch(u_tex, clamp(p, ivec2(0), sz - ivec2(1)), 0);
}

vec3 softKnee(vec3 bloom) {
  return bloom / (1.0 + BLOOM_KNEE * max(bloom, vec3(0.0)));
}

void main() {
  vec2 simPerFrag = u_simSize / u_resolution;
  vec2 simPos = vec2(gl_FragCoord.x * simPerFrag.x, (u_resolution.y - gl_FragCoord.y) * simPerFrag.y);
  ivec2 sp = clamp(ivec2(floor(simPos)), ivec2(0), ivec2(u_simSize) - ivec2(1));
  vec4 base = fetchSim(sp);
  vec3 rgb = base.rgb;

  if (u_bloomStrength > 0.001) {
    vec3 bloom;
    if (u_bloomMode > 0.5) {
      bloom = texture(u_bloomTex, simPos / u_simSize).rgb;
    } else {
      int stepPx = max(int(floor(u_bloomRadius + 0.5)), 1);
      vec3 acc = vec3(0.0);
      float wsum = 0.0;
      for (int j = -2; j <= 2; j++) {
        for (int i = -2; i <= 2; i++) {
          vec4 t = fetchSim(sp + ivec2(i * stepPx, j * stepPx));
          float gate = smoothstep(EMISSIVE_LOW, EMISSIVE_HIGH, t.a);
          float w = exp(-float(i * i + j * j) * FALLBACK_FALLOFF);
          acc += t.rgb * gate * w;
          wsum += w;
        }
      }
      bloom = acc / max(wsum, 0.0001);
    }
    bloom = softKnee(bloom) * u_bloomStrength;
    rgb += bloom;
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

// Bloom pass 1: 2x2 box downsample of the full-res sim frame, weighted by the
// smooth emission gate. Writes into the 256x160 half-res target.
export const BLOOM_EXTRACT_SHADER = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

uniform sampler2D u_tex;
uniform vec2 u_simSize;

out vec4 fragColor;

const float EMISSIVE_LOW = 0.08;
const float EMISSIVE_HIGH = 0.9;

void main() {
  ivec2 full = ivec2(floor(gl_FragCoord.xy)) * 2;
  ivec2 maxp = ivec2(u_simSize) - ivec2(1);
  vec3 acc = vec3(0.0);
  for (int dy = 0; dy < 2; dy++) {
    for (int dx = 0; dx < 2; dx++) {
      vec4 t = texelFetch(u_tex, clamp(full + ivec2(dx, dy), ivec2(0), maxp), 0);
      float gate = smoothstep(EMISSIVE_LOW, EMISSIVE_HIGH, t.a);
      acc += t.rgb * gate;
    }
  }
  fragColor = vec4(acc * 0.25, 1.0);
}
`;

// Bloom passes 2/3: separable 9-tap Gaussian blur at half-res texel spacing.
// Weights sum to 1.0, so the blur preserves energy.
export const BLOOM_BLUR_SHADER = `#version 300 es
precision highp float;
precision highp sampler2D;

uniform sampler2D u_tex;
uniform vec2 u_texelSize;
uniform vec2 u_dir;
uniform float u_spread;

out vec4 fragColor;

const float W0 = 0.227027;
const float W1 = 0.1945946;
const float W2 = 0.1216216;
const float W3 = 0.054054;
const float W4 = 0.016216;

void main() {
  vec2 uv = gl_FragCoord.xy * u_texelSize;
  vec2 off = u_dir * u_texelSize * u_spread;
  vec4 acc = texture(u_tex, uv) * W0;
  acc += (texture(u_tex, uv + off) + texture(u_tex, uv - off)) * W1;
  acc += (texture(u_tex, uv + off * 2.0) + texture(u_tex, uv - off * 2.0)) * W2;
  acc += (texture(u_tex, uv + off * 3.0) + texture(u_tex, uv - off * 3.0)) * W3;
  acc += (texture(u_tex, uv + off * 4.0) + texture(u_tex, uv - off * 4.0)) * W4;
  fragColor = vec4(acc.rgb, 1.0);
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
  // Tracks whether a valid-length frame has been presented. Frames are never
  // retained here: the WebGL2 path uploads zero-copy and captures on demand.
  private frameUploaded = false;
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
    return this.frameUploaded;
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
    if (this.frameUploaded && !this.backend.contextLost) {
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
    this.frameUploaded = true;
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
    if (!this.frameUploaded || this.backend.contextLost) {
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
   * 512x320 PNG snapshot, encoded on demand (no per-frame frame retention).
   *
   * With rgbaBytes: composites those bytes directly (alpha forced to 255, no
   * bloom, no ring) and works even before any present().
   *
   * Without rgbaBytes: captures the displayed frame (bloom + palette, never the
   * cursor ring) by synchronously redrawing and copying the WebGL drawing
   * buffer in the same task, so preserveDrawingBuffer: false never yields blank
   * pixels. The Canvas2D backend snapshots its retained offscreen buffer.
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
    } else if (!this.frameUploaded) {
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
    let captured = false;
    if (!this.backend.contextLost) {
      try {
        captured = this.backend.snapshotInto(target);
      } catch {
        captured = false;
      }
    }
    if (!captured) {
      return Promise.reject(new Error("frame unavailable"));
    }
    return encodePng(targetCanvas);
  }

  /**
   * Idempotent teardown, safe for React Strict Mode double cleanup. Removes
   * context listeners, releases GL resources, drops frame state and clears
   * callbacks. Later calls are ignored (capturePngBlob rejects).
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
    this.frameUploaded = false;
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
  bloomTex: WebGLUniformLocation | null;
  simSize: WebGLUniformLocation | null;
  resolution: WebGLUniformLocation | null;
  cursor: WebGLUniformLocation | null;
  cursorRadius: WebGLUniformLocation | null;
  cursorVisible: WebGLUniformLocation | null;
  ringColor: WebGLUniformLocation | null;
  keyColor: WebGLUniformLocation | null;
  bloomRadius: WebGLUniformLocation | null;
  bloomStrength: WebGLUniformLocation | null;
  bloomMode: WebGLUniformLocation | null;
}

interface BloomExtractUniforms {
  tex: WebGLUniformLocation | null;
  simSize: WebGLUniformLocation | null;
}

interface BloomBlurUniforms {
  tex: WebGLUniformLocation | null;
  texelSize: WebGLUniformLocation | null;
  dir: WebGLUniformLocation | null;
  spread: WebGLUniformLocation | null;
}

interface BloomTarget {
  texture: WebGLTexture;
  framebuffer: WebGLFramebuffer;
}

const RGBA8 = 0x8058;
const RGBA16F = 0x881a;
const BLOOM_SPREAD_BASE = 0.75;
const BLOOM_SPREAD_PER_RADIUS = 0.25;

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

  // Half-res separable bloom resources. Absent on constrained GPUs; the main
  // shader then evaluates its inline smooth Gaussian fallback.
  private bloomExtractShader: WebGLShader | null = null;
  private bloomBlurShader: WebGLShader | null = null;
  private bloomExtractProgram: WebGLProgram | null = null;
  private bloomBlurProgram: WebGLProgram | null = null;
  private bloomExtractUniforms: BloomExtractUniforms | null = null;
  private bloomBlurUniforms: BloomBlurUniforms | null = null;
  private bloomTargetA: BloomTarget | null = null;
  private bloomTargetB: BloomTarget | null = null;
  private bloomPipelineReady = false;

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
    try {
      this.draw();
      target.drawImage(this.canvas, 0, 0, SIM_W, SIM_H);
    } finally {
      this.cursorVisible = visible;
      if (this.isUsable()) {
        this.draw();
      }
    }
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
      bloomTex: gl.getUniformLocation(program, "u_bloomTex"),
      simSize: gl.getUniformLocation(program, "u_simSize"),
      resolution: gl.getUniformLocation(program, "u_resolution"),
      cursor: gl.getUniformLocation(program, "u_cursor"),
      cursorRadius: gl.getUniformLocation(program, "u_cursorRadius"),
      cursorVisible: gl.getUniformLocation(program, "u_cursorVisible"),
      ringColor: gl.getUniformLocation(program, "u_ringColor"),
      keyColor: gl.getUniformLocation(program, "u_keyColor"),
      bloomRadius: gl.getUniformLocation(program, "u_bloomRadius"),
      bloomStrength: gl.getUniformLocation(program, "u_bloomStrength"),
      bloomMode: gl.getUniformLocation(program, "u_bloomMode"),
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

    this.buildBloomResources();
  }

  /**
   * Builds the half-res separable bloom pipeline. Any failure (unsupported
   * render target, incomplete FBO, shader or link error) is swallowed so the
   * main renderer keeps working through the inline smooth Gaussian fallback.
   */
  private buildBloomResources(): void {
    const gl = this.gl;
    if (
      typeof gl.createFramebuffer !== "function" ||
      typeof gl.framebufferTexture2D !== "function" ||
      typeof gl.checkFramebufferStatus !== "function"
    ) {
      return;
    }
    const vertexShader = this.vertexShader;
    if (!vertexShader) {
      return;
    }

    let extractFragment: WebGLShader | null = null;
    let blurFragment: WebGLShader | null = null;
    let extractProgram: WebGLProgram | null = null;
    let blurProgram: WebGLProgram | null = null;
    try {
      extractFragment = compileShader(
        gl,
        gl.FRAGMENT_SHADER,
        BLOOM_EXTRACT_SHADER,
      );
      blurFragment = compileShader(gl, gl.FRAGMENT_SHADER, BLOOM_BLUR_SHADER);
      extractProgram = linkProgram(gl, vertexShader, extractFragment);
      blurProgram = linkProgram(gl, vertexShader, blurFragment);

      let halfFloat = false;
      try {
        halfFloat =
          typeof gl.getExtension === "function" &&
          gl.getExtension("EXT_color_buffer_float") !== null;
      } catch {
        halfFloat = false;
      }
      let targets: [BloomTarget, BloomTarget] | null = halfFloat
        ? this.createBloomTargetPair(RGBA16F)
        : null;
      if (targets === null) {
        targets = this.createBloomTargetPair(RGBA8);
      }
      if (targets === null) {
        throw new Error("bloom framebuffer incomplete");
      }

      this.bloomExtractShader = extractFragment;
      this.bloomBlurShader = blurFragment;
      this.bloomExtractProgram = extractProgram;
      this.bloomBlurProgram = blurProgram;
      this.bloomExtractUniforms = {
        tex: gl.getUniformLocation(extractProgram, "u_tex"),
        simSize: gl.getUniformLocation(extractProgram, "u_simSize"),
      };
      this.bloomBlurUniforms = {
        tex: gl.getUniformLocation(blurProgram, "u_tex"),
        texelSize: gl.getUniformLocation(blurProgram, "u_texelSize"),
        dir: gl.getUniformLocation(blurProgram, "u_dir"),
        spread: gl.getUniformLocation(blurProgram, "u_spread"),
      };
      this.bloomTargetA = targets[0];
      this.bloomTargetB = targets[1];
      this.bloomPipelineReady = true;
    } catch {
      const cleanup = this.gl;
      try {
        if (extractProgram) {
          cleanup.deleteProgram(extractProgram);
        }
        if (blurProgram) {
          cleanup.deleteProgram(blurProgram);
        }
        if (extractFragment) {
          cleanup.deleteShader(extractFragment);
        }
        if (blurFragment) {
          cleanup.deleteShader(blurFragment);
        }
      } catch {
        // Ignore cleanup failures while falling back.
      }
      this.bloomPipelineReady = false;
    }
  }

  private createBloomTargetPair(
    internalFormat: number,
  ): [BloomTarget, BloomTarget] | null {
    const first = this.createBloomTarget(internalFormat);
    if (first === null) {
      return null;
    }
    const second = this.createBloomTarget(internalFormat);
    if (second === null) {
      this.deleteBloomTarget(first);
      return null;
    }
    return [first, second];
  }

  private createBloomTarget(internalFormat: number): BloomTarget | null {
    const gl = this.gl;
    let texture: WebGLTexture | null = null;
    let framebuffer: WebGLFramebuffer | null = null;
    try {
      texture = gl.createTexture();
      if (!texture) {
        return null;
      }
      framebuffer = gl.createFramebuffer();
      if (!framebuffer) {
        gl.deleteTexture(texture);
        return null;
      }
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texStorage2D(gl.TEXTURE_2D, 1, internalFormat, BLOOM_W, BLOOM_H);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
      gl.framebufferTexture2D(
        gl.FRAMEBUFFER,
        gl.COLOR_ATTACHMENT0,
        gl.TEXTURE_2D,
        texture,
        0,
      );
      const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.bindTexture(gl.TEXTURE_2D, null);
      if (status !== gl.FRAMEBUFFER_COMPLETE) {
        gl.deleteFramebuffer(framebuffer);
        gl.deleteTexture(texture);
        return null;
      }
      return { texture, framebuffer };
    } catch {
      try {
        if (framebuffer) {
          gl.deleteFramebuffer(framebuffer);
        }
        if (texture) {
          gl.deleteTexture(texture);
        }
      } catch {
        // Ignore cleanup failures while falling back.
      }
      return null;
    }
  }

  private deleteBloomTarget(target: BloomTarget | null): void {
    if (!target) {
      return;
    }
    try {
      this.gl.deleteFramebuffer(target.framebuffer);
      this.gl.deleteTexture(target.texture);
    } catch {
      // Ignore cleanup failures on a dying context.
    }
  }

  private forgetBloomResources(): void {
    this.bloomExtractShader = null;
    this.bloomBlurShader = null;
    this.bloomExtractProgram = null;
    this.bloomBlurProgram = null;
    this.bloomExtractUniforms = null;
    this.bloomBlurUniforms = null;
    this.bloomTargetA = null;
    this.bloomTargetB = null;
    this.bloomPipelineReady = false;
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
    this.forgetBloomResources();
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
      if (this.bloomExtractProgram) {
        gl.deleteProgram(this.bloomExtractProgram);
      }
      if (this.bloomBlurProgram) {
        gl.deleteProgram(this.bloomBlurProgram);
      }
      if (this.bloomExtractShader) {
        gl.deleteShader(this.bloomExtractShader);
      }
      if (this.bloomBlurShader) {
        gl.deleteShader(this.bloomBlurShader);
      }
    } catch {
      // Ignore cleanup failures on a dying context.
    }
    this.deleteBloomTarget(this.bloomTargetA);
    this.deleteBloomTarget(this.bloomTargetB);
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

  private renderBloomPasses(): void {
    const gl = this.gl;
    const simTexture = this.texture;
    const extractProgram = this.bloomExtractProgram;
    const blurProgram = this.bloomBlurProgram;
    const extractUniforms = this.bloomExtractUniforms;
    const blurUniforms = this.bloomBlurUniforms;
    const targetA = this.bloomTargetA;
    const targetB = this.bloomTargetB;
    const vao = this.vao;
    if (
      !simTexture ||
      !extractProgram ||
      !blurProgram ||
      !extractUniforms ||
      !blurUniforms ||
      !targetA ||
      !targetB ||
      !vao
    ) {
      return;
    }

    const spread =
      BLOOM_SPREAD_BASE + BLOOM_SPREAD_PER_RADIUS * this.bloomRadius;
    const texelX = 1 / BLOOM_W;
    const texelY = 1 / BLOOM_H;

    gl.bindVertexArray(vao);
    // Make sure the bloom target on unit 1 (if left bound by a prior composite)
    // is not sampled while it is attached to the active framebuffer.
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.activeTexture(gl.TEXTURE0);

    // Pass 1: extract emissive contribution + 2x2 downsample into target A.
    gl.bindFramebuffer(gl.FRAMEBUFFER, targetA.framebuffer);
    gl.viewport(0, 0, BLOOM_W, BLOOM_H);
    // biome-ignore lint/correctness/useHookAtTopLevel: gl.useProgram is the WebGL2 call, not a React hook.
    gl.useProgram(extractProgram);
    gl.bindTexture(gl.TEXTURE_2D, simTexture);
    gl.uniform1i(extractUniforms.tex, 0);
    gl.uniform2f(extractUniforms.simSize, SIM_W, SIM_H);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // Pass 2: horizontal 9-tap Gaussian blur from target A into target B.
    gl.bindFramebuffer(gl.FRAMEBUFFER, targetB.framebuffer);
    // biome-ignore lint/correctness/useHookAtTopLevel: gl.useProgram is the WebGL2 call, not a React hook.
    gl.useProgram(blurProgram);
    gl.bindTexture(gl.TEXTURE_2D, targetA.texture);
    gl.uniform1i(blurUniforms.tex, 0);
    gl.uniform2f(blurUniforms.texelSize, texelX, texelY);
    gl.uniform2f(blurUniforms.dir, 1, 0);
    gl.uniform1f(blurUniforms.spread, spread);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // Pass 3: vertical 9-tap Gaussian blur from target B back into target A.
    gl.bindFramebuffer(gl.FRAMEBUFFER, targetA.framebuffer);
    gl.bindTexture(gl.TEXTURE_2D, targetB.texture);
    gl.uniform1i(blurUniforms.tex, 0);
    gl.uniform2f(blurUniforms.dir, 0, 1);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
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

    const bloomActive =
      this.bloomPipelineReady &&
      this.texture !== null &&
      this.bloomStrength > 0.001 &&
      this.bloomExtractProgram !== null &&
      this.bloomBlurProgram !== null &&
      this.bloomExtractUniforms !== null &&
      this.bloomBlurUniforms !== null &&
      this.bloomTargetA !== null &&
      this.bloomTargetB !== null;

    if (bloomActive) {
      this.renderBloomPasses();
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.backingWidth, this.backingHeight);
    // biome-ignore lint/correctness/useHookAtTopLevel: gl.useProgram is the WebGL2 call, not a React hook.
    gl.useProgram(program);
    gl.bindVertexArray(vao);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(
      gl.TEXTURE_2D,
      bloomActive && this.bloomTargetA
        ? this.bloomTargetA.texture
        : this.texture,
    );
    gl.activeTexture(gl.TEXTURE0);

    gl.uniform1i(uniforms.tex, 0);
    gl.uniform1i(uniforms.bloomTex, 1);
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
    gl.uniform1f(uniforms.bloomMode, bloomActive ? 1 : 0);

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
    // calling delete*, then rebuild programs, shaders, VAO, textures and FBOs.
    this.forgetResources();
    try {
      this.buildResources();
    } catch {
      // Rebuild failed: unrecoverable. Surface it as lost.
      this.fatal = true;
      this.lost = true;
      this.releaseResources();
      this.onContextLost?.();
      return;
    }
    this.lost = false;
    try {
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
      // Stale/detached retained view; the next present() re-uploads normally.
      this.frameInTexture = false;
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
