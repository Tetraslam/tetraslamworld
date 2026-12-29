import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BLOOM_BLUR_SHADER,
  BLOOM_EXTRACT_SHADER,
  BLOOM_H,
  BLOOM_W,
  createAlchemyPresenter,
  FRAGMENT_SHADER,
  FRAME_BYTES,
  parseHexRgb01,
  SIM_H,
  SIM_W,
  VERTEX_SHADER,
} from "@/lib/alchemy/webgl-presenter";

const GL = {
  VERTEX_SHADER: 0x8b31,
  FRAGMENT_SHADER: 0x8b30,
  COMPILE_STATUS: 0x8b81,
  LINK_STATUS: 0x8b82,
  TEXTURE_2D: 0x0de1,
  TEXTURE0: 0x84c0,
  TEXTURE1: 0x84c1,
  RGBA8: 0x8058,
  RGBA: 0x1908,
  UNSIGNED_BYTE: 0x1401,
  NEAREST: 0x2600,
  LINEAR: 0x2601,
  CLAMP_TO_EDGE: 0x812f,
  TEXTURE_MIN_FILTER: 0x2801,
  TEXTURE_MAG_FILTER: 0x2800,
  TEXTURE_WRAP_S: 0x2802,
  TEXTURE_WRAP_T: 0x2803,
  TRIANGLES: 0x0004,
  FRAMEBUFFER: 0x8d40,
  COLOR_ATTACHMENT0: 0x8ce0,
  FRAMEBUFFER_COMPLETE: 0x8cd5,
  FRAMEBUFFER_INCOMPLETE_ATTACHMENT: 0x8cd6,
  BLEND: 0x0be2,
  CULL_FACE: 0x0b44,
  DEPTH_TEST: 0x0b71,
  DITHER: 0x0bd0,
  SCISSOR_TEST: 0x0c11,
  STENCIL_TEST: 0x0b90,
  UNPACK_ALIGNMENT: 0x0cf5,
  UNPACK_FLIP_Y_WEBGL: 0x9240,
  UNPACK_PREMULTIPLY_ALPHA_WEBGL: 0x9241,
} as const;

interface NamedUniformLocation {
  readonly name: string;
}

interface FakeGlOptions {
  framebufferStatus?: number;
  noFramebufferSupport?: boolean;
  failCompileSourceSubstring?: string;
  extensions?: Record<string, object | null>;
}

interface FakeGl {
  gl: WebGL2RenderingContext;
  counts: Record<string, number>;
  uniforms: Record<string, number | number[]>;
  uploadedPixels: Uint8Array[];
  deleted: {
    programs: WebGLProgram[];
    shaders: WebGLShader[];
    textures: WebGLTexture[];
    framebuffers: WebGLFramebuffer[];
    vertexArrays: WebGLVertexArrayObject[];
  };
  shaderSources: string[];
  setLost(lost: boolean): void;
  resetCounts(): void;
}

function createFakeGl(options: FakeGlOptions = {}): FakeGl {
  let nextId = 1;
  let contextLost = false;
  const counts: Record<string, number> = {};
  const uniforms: Record<string, number | number[]> = {};
  const uploadedPixels: Uint8Array[] = [];
  const shaderSources: string[] = [];
  const deleted: FakeGl["deleted"] = {
    programs: [],
    shaders: [],
    textures: [],
    framebuffers: [],
    vertexArrays: [],
  };
  const failedShaders = new Set<WebGLShader>();
  const lastSource = new Map<WebGLShader, string>();
  const bump = (name: string): void => {
    counts[name] = (counts[name] ?? 0) + 1;
  };
  const handle = <T>(prefix: string): T =>
    ({ id: nextId++, kind: prefix }) as unknown as T;

  const gl = {
    ...GL,
    getUniformLocation: vi.fn((_program: WebGLProgram, name: string) => {
      return { name } as unknown as WebGLUniformLocation;
    }),
    createShader: vi.fn((_type: number) => {
      bump("createShader");
      return handle<WebGLShader>("shader");
    }),
    shaderSource: vi.fn((shader: WebGLShader, source: string) => {
      bump("shaderSource");
      lastSource.set(shader, source);
      shaderSources.push(source);
      if (
        options.failCompileSourceSubstring !== undefined &&
        source.includes(options.failCompileSourceSubstring)
      ) {
        failedShaders.add(shader);
      }
    }),
    compileShader: vi.fn((_shader: WebGLShader) => {
      bump("compileShader");
    }),
    getShaderParameter: vi.fn((shader: WebGLShader) => {
      bump("getShaderParameter");
      return !failedShaders.has(shader);
    }),
    getShaderInfoLog: vi.fn(() => "mock compile failure"),
    deleteShader: vi.fn((shader: WebGLShader) => {
      bump("deleteShader");
      deleted.shaders.push(shader);
    }),
    createProgram: vi.fn(() => {
      bump("createProgram");
      return handle<WebGLProgram>("program");
    }),
    attachShader: vi.fn(() => {
      bump("attachShader");
    }),
    linkProgram: vi.fn(() => {
      bump("linkProgram");
    }),
    getProgramParameter: vi.fn(() => true),
    getProgramInfoLog: vi.fn(() => ""),
    deleteProgram: vi.fn((program: WebGLProgram) => {
      bump("deleteProgram");
      deleted.programs.push(program);
    }),
    createTexture: vi.fn(() => {
      bump("createTexture");
      return handle<WebGLTexture>("texture");
    }),
    activeTexture: vi.fn(() => {
      bump("activeTexture");
    }),
    bindTexture: vi.fn(() => {
      bump("bindTexture");
    }),
    texStorage2D: vi.fn(() => {
      bump("texStorage2D");
    }),
    texParameteri: vi.fn(() => {
      bump("texParameteri");
    }),
    texSubImage2D: vi.fn((...args: unknown[]) => {
      bump("texSubImage2D");
      const pixels = args[args.length - 1];
      if (pixels instanceof Uint8Array) {
        uploadedPixels.push(pixels);
      }
    }),
    deleteTexture: vi.fn((texture: WebGLTexture) => {
      bump("deleteTexture");
      deleted.textures.push(texture);
    }),
    createVertexArray: vi.fn(() => {
      bump("createVertexArray");
      return handle<WebGLVertexArrayObject>("vao");
    }),
    bindVertexArray: vi.fn(() => {
      bump("bindVertexArray");
    }),
    deleteVertexArray: vi.fn((vao: WebGLVertexArrayObject) => {
      bump("deleteVertexArray");
      deleted.vertexArrays.push(vao);
    }),
    bindFramebuffer: vi.fn(() => {
      bump("bindFramebuffer");
    }),
    createFramebuffer: options.noFramebufferSupport
      ? undefined
      : vi.fn(() => {
          bump("createFramebuffer");
          return handle<WebGLFramebuffer>("framebuffer");
        }),
    framebufferTexture2D: vi.fn(() => {
      bump("framebufferTexture2D");
    }),
    checkFramebufferStatus: vi.fn(() => {
      bump("checkFramebufferStatus");
      return options.framebufferStatus ?? GL.FRAMEBUFFER_COMPLETE;
    }),
    deleteFramebuffer: vi.fn((framebuffer: WebGLFramebuffer) => {
      bump("deleteFramebuffer");
      deleted.framebuffers.push(framebuffer);
    }),
    viewport: vi.fn(() => {
      bump("viewport");
    }),
    pixelStorei: vi.fn(() => {
      bump("pixelStorei");
    }),
    disable: vi.fn(() => {
      bump("disable");
    }),
    colorMask: vi.fn(() => {
      bump("colorMask");
    }),
    useProgram: vi.fn(() => {
      bump("useProgram");
    }),
    uniform1i: vi.fn((loc: NamedUniformLocation | null, v: number) => {
      bump("uniform1i");
      if (loc) {
        uniforms[loc.name] = v;
      }
    }),
    uniform1f: vi.fn((loc: NamedUniformLocation | null, v: number) => {
      bump("uniform1f");
      if (loc) {
        uniforms[loc.name] = v;
      }
    }),
    uniform2f: vi.fn(
      (loc: NamedUniformLocation | null, x: number, y: number) => {
        bump("uniform2f");
        if (loc) {
          uniforms[loc.name] = [x, y];
        }
      },
    ),
    uniform3f: vi.fn(
      (loc: NamedUniformLocation | null, x: number, y: number, z: number) => {
        bump("uniform3f");
        if (loc) {
          uniforms[loc.name] = [x, y, z];
        }
      },
    ),
    drawArrays: vi.fn(() => {
      bump("drawArrays");
    }),
    isContextLost: vi.fn(() => contextLost),
    getExtension: vi.fn((name: string) => options.extensions?.[name] ?? null),
  };

  return {
    gl: gl as unknown as WebGL2RenderingContext,
    counts,
    uniforms,
    uploadedPixels,
    deleted,
    shaderSources,
    setLost(lost: boolean) {
      contextLost = lost;
    },
    resetCounts() {
      for (const key of Object.keys(counts)) {
        counts[key] = 0;
      }
      for (const key of Object.keys(uniforms)) {
        delete uniforms[key];
      }
    },
  };
}

interface Fake2D {
  ctx: CanvasRenderingContext2D;
  drawImage: ReturnType<typeof vi.fn>;
  putImageData: ReturnType<typeof vi.fn>;
  createImageData: ReturnType<typeof vi.fn>;
  arc: ReturnType<typeof vi.fn>;
}

function createFake2D(): Fake2D {
  const drawImage = vi.fn();
  const putImageData = vi.fn();
  const createImageData = vi.fn((w: number, h: number) => ({
    data: new Uint8ClampedArray(w * h * 4),
    width: w,
    height: h,
  }));
  const arc = vi.fn();
  const ctx = {
    imageSmoothingEnabled: false,
    imageSmoothingQuality: "low",
    globalAlpha: 1,
    globalCompositeOperation: "source-over",
    createImageData,
    putImageData,
    drawImage,
    save: vi.fn(),
    restore: vi.fn(),
    beginPath: vi.fn(),
    arc,
    stroke: vi.fn(),
  };
  return {
    ctx: ctx as unknown as CanvasRenderingContext2D,
    drawImage,
    putImageData,
    createImageData,
    arc,
  };
}

interface FakeCanvas {
  canvas: HTMLCanvasElement;
  getContext: ReturnType<typeof vi.fn>;
  addEventListener: ReturnType<typeof vi.fn>;
  removeEventListener: ReturnType<typeof vi.fn>;
  toBlob: ReturnType<typeof vi.fn>;
  fake2d: Fake2D;
  listeners: Map<string, Set<EventListener>>;
  dispatch(type: string, event?: Record<string, unknown>): Event;
}

function createFakeCanvas(options: {
  gl?: WebGL2RenderingContext | null;
  fake2d?: Fake2D;
  ownerDocument?: unknown;
}): FakeCanvas {
  const listeners = new Map<string, Set<EventListener>>();
  const fake2d = options.fake2d ?? createFake2D();
  const getContext = vi.fn((kind: string) => {
    if (kind === "webgl2") {
      return options.gl ?? null;
    }
    if (kind === "2d") {
      return fake2d.ctx;
    }
    return null;
  });
  const addEventListener = vi.fn(
    (type: string, listener: EventListenerOrEventListenerObject) => {
      if (!listeners.has(type)) {
        listeners.set(type, new Set());
      }
      if (typeof listener === "function") {
        listeners.get(type)?.add(listener);
      }
    },
  );
  const removeEventListener = vi.fn(
    (type: string, listener: EventListenerOrEventListenerObject) => {
      if (typeof listener === "function") {
        listeners.get(type)?.delete(listener);
      }
    },
  );
  const toBlob = vi.fn((callback: BlobCallback) => {
    const calls = fake2d.putImageData.mock.calls as Array<[ImageData]>;
    let payload: Uint8Array<ArrayBuffer>;
    if (calls.length > 0) {
      const last = calls[calls.length - 1][0];
      payload = new Uint8Array(last.data.length);
      payload.set(last.data);
    } else {
      payload = new Uint8Array([137, 80, 78, 71]);
    }
    callback(new Blob([payload], { type: "image/png" }));
  });
  const raw = {
    width: 300,
    height: 150,
    ownerDocument: options.ownerDocument,
    getContext,
    addEventListener,
    removeEventListener,
    getAttribute: vi.fn(() => null),
    setAttribute: vi.fn(),
    parentNode: null,
    replaceChild: vi.fn(),
    toBlob,
  };
  const dispatch = (
    type: string,
    event: Record<string, unknown> = {},
  ): Event => {
    const evt = { preventDefault: vi.fn(), ...event } as unknown as Event;
    for (const listener of listeners.get(type) ?? []) {
      listener(evt);
    }
    return evt;
  };
  return {
    canvas: raw as unknown as HTMLCanvasElement,
    getContext,
    addEventListener,
    removeEventListener,
    toBlob,
    fake2d,
    listeners,
    dispatch,
  };
}

const ORIGINAL_DOCUMENT = globalThis.document;

function installFakeDocument(glFactory: () => WebGL2RenderingContext | null): {
  doc: Document;
  created: FakeCanvas[];
} {
  const created: FakeCanvas[] = [];
  const doc = {
    createElement: (tag: string) => {
      if (tag !== "canvas") {
        throw new Error(`unexpected element ${tag}`);
      }
      const fake = createFakeCanvas({ gl: glFactory() });
      created.push(fake);
      return fake.canvas;
    },
  };
  Object.defineProperty(globalThis, "document", {
    value: doc,
    configurable: true,
    writable: true,
  });
  return { doc: doc as unknown as Document, created };
}

function makeFrame(seed = 0): Uint8Array {
  const frame = new Uint8Array(FRAME_BYTES);
  for (let i = 0; i < FRAME_BYTES; i += 4) {
    frame[i] = (seed + i) & 0xff;
    frame[i + 1] = (seed + i * 3) & 0xff;
    frame[i + 2] = (seed + i * 7) & 0xff;
    frame[i + 3] = i % 16 === 0 ? 0 : 200;
  }
  return frame;
}

afterEach(() => {
  if (ORIGINAL_DOCUMENT === undefined) {
    Reflect.deleteProperty(globalThis, "document");
  } else {
    Object.defineProperty(globalThis, "document", {
      value: ORIGINAL_DOCUMENT,
      configurable: true,
      writable: true,
    });
  }
  vi.restoreAllMocks();
});

describe("alchemy webgl presenter shaders and constants", () => {
  it("exports sim and bloom dimensions plus ES 3.00 shader sources", () => {
    expect(SIM_W).toBe(512);
    expect(SIM_H).toBe(320);
    expect(FRAME_BYTES).toBe(655360);
    expect(BLOOM_W).toBe(256);
    expect(BLOOM_H).toBe(160);
    for (const source of [
      VERTEX_SHADER,
      FRAGMENT_SHADER,
      BLOOM_EXTRACT_SHADER,
      BLOOM_BLUR_SHADER,
    ]) {
      expect(source).toContain("#version 300 es");
    }
    expect(FRAGMENT_SHADER).toContain("softKnee");
    expect(FRAGMENT_SHADER).toContain("smoothstep");
    expect(BLOOM_EXTRACT_SHADER).toContain("smoothstep");
    expect(BLOOM_BLUR_SHADER).toContain("0.227027");
    expect(BLOOM_BLUR_SHADER).toContain("0.016216");
  });

  it("parses hex colors with a white fallback", () => {
    expect(parseHexRgb01("#ff8000")).toEqual([1, 128 / 255, 0]);
    expect(parseHexRgb01("0f0")).toEqual([0, 1, 0]);
    expect(parseHexRgb01("not-a-color")).toEqual([1, 1, 1]);
  });
});

describe("webgl2 presenter", () => {
  function setup(options: FakeGlOptions = {}) {
    const glEnv = createFakeGl(options);
    const docEnv = installFakeDocument(() => glEnv.gl);
    const main = createFakeCanvas({
      gl: glEnv.gl,
      ownerDocument: docEnv.doc,
    });
    const presenter = createAlchemyPresenter(main.canvas, {
      ringColor: "#d5a186",
      keyColor: "#0e1315",
    });
    return { glEnv, docEnv, main, presenter };
  }

  it("requires a canvas-like element and clamps option inputs", () => {
    expect(() =>
      createAlchemyPresenter(null as unknown as HTMLCanvasElement),
    ).toThrow("AlchemyPresenter requires a canvas element");
    expect(() =>
      createAlchemyPresenter({} as unknown as HTMLCanvasElement),
    ).toThrow("AlchemyPresenter requires a canvas element");

    const { presenter } = setup();
    expect(presenter.getOptions()).toMatchObject({
      bloomEnabled: true,
      bloomStrength: 0.55,
      bloomRadius: 1,
      effectiveBloomStrength: 0.55,
      ringColor: "#d5a186",
      keyColor: "#0e1315",
    });
    presenter.setOptions({
      bloomStrength: 9,
      ringColor: "not-a-color",
      keyColor: "#abc",
    });
    expect(presenter.getOptions()).toMatchObject({
      bloomStrength: 2,
      effectiveBloomStrength: 2,
      ringColor: "#d5a186",
      keyColor: "#aabbcc",
    });
    presenter.setOptions({ bloomRadius: 0 });
    expect(presenter.getOptions().bloomRadius).toBe(1);
    presenter.setOptions({ bloomRadius: 99 });
    expect(presenter.getOptions().bloomRadius).toBe(4);
  });

  it("redraws cursor and option changes without re-uploading the frame", () => {
    const glEnv = createFakeGl();
    const docEnv = installFakeDocument(() => glEnv.gl);
    const main = createFakeCanvas({ gl: glEnv.gl, ownerDocument: docEnv.doc });
    const presenter = createAlchemyPresenter(main.canvas, {
      bloomEnabled: false,
    });
    glEnv.resetCounts();

    // Cursor is remembered before any frame exists, without drawing.
    presenter.presentCursorOnly({ x: 8, y: 9, radius: 2, visible: true });
    expect(glEnv.counts.drawArrays ?? 0).toBe(0);
    expect(presenter.getCursor()).toEqual({
      x: 8,
      y: 9,
      radius: 2,
      visible: true,
    });

    presenter.present(makeFrame(19));
    expect(glEnv.counts.texSubImage2D).toBe(1);
    expect(glEnv.counts.drawArrays).toBe(1);

    glEnv.resetCounts();
    presenter.presentCursorOnly({ x: 50, y: 60, radius: 4, visible: true });
    expect(glEnv.counts.texSubImage2D ?? 0).toBe(0);
    expect(glEnv.counts.drawArrays).toBe(1);
    expect(presenter.getCursor()).toEqual({
      x: 50,
      y: 60,
      radius: 4,
      visible: true,
    });

    glEnv.resetCounts();
    presenter.setOptions({ ringColor: "#112233" });
    expect(glEnv.counts.texSubImage2D ?? 0).toBe(0);
    expect(glEnv.counts.drawArrays).toBe(1);
    expect(glEnv.uniforms.u_ringColor).toEqual([
      0x11 / 255,
      0x22 / 255,
      0x33 / 255,
    ]);
  });

  it("resizes the backing store with capped DPR and repaints", () => {
    const glEnv = createFakeGl();
    const docEnv = installFakeDocument(() => glEnv.gl);
    const main = createFakeCanvas({ gl: glEnv.gl, ownerDocument: docEnv.doc });
    const presenter = createAlchemyPresenter(main.canvas, {
      bloomEnabled: false,
    });
    presenter.present(makeFrame(20));

    glEnv.resetCounts();
    presenter.resize(300, 200, 3);
    expect(main.canvas.width).toBe(600);
    expect(main.canvas.height).toBe(400);
    expect(glEnv.counts.drawArrays).toBe(1);

    glEnv.resetCounts();
    presenter.resize(0, -5, Number.NaN);
    expect(main.canvas.width).toBe(SIM_W);
    expect(main.canvas.height).toBe(SIM_H);
    expect(glEnv.counts.drawArrays).toBe(1);
  });

  it("initializes WebGL2 and presents without copying 640 KB per frame", () => {
    const glEnv = createFakeGl();
    const docEnv = installFakeDocument(() => glEnv.gl);
    const main = createFakeCanvas({ gl: glEnv.gl, ownerDocument: docEnv.doc });
    const presenter = createAlchemyPresenter(main.canvas);

    expect(presenter.getBackend()).toBe("webgl2");
    expect(presenter.hasFrame()).toBe(false);
    glEnv.resetCounts();
    const setSpy = vi.spyOn(Uint8Array.prototype, "set");
    const frame = makeFrame(1);
    presenter.present(frame, { x: 40, y: 20, radius: 6, visible: true });

    expect(presenter.hasFrame()).toBe(true);
    expect(glEnv.uploadedPixels).toContain(frame);
    expect(glEnv.uploadedPixels[glEnv.uploadedPixels.length - 1]).toBe(frame);
    // Default bloom on: extract + horizontal + vertical + composite.
    expect(glEnv.counts.drawArrays).toBe(4);
    // Three half-res targets plus the default framebuffer for the composite.
    expect(glEnv.counts.bindFramebuffer).toBe(4);
    expect(glEnv.uniforms.u_bloomMode).toBe(1);
    expect(glEnv.uniforms.u_bloomStrength).toBeCloseTo(0.55);
    expect(glEnv.uniforms.u_bloomRadius).toBe(1);

    const largeCopies = setSpy.mock.calls.filter((args, index) => {
      const self = setSpy.mock.contexts[index] as unknown;
      const source = args[0] as unknown;
      return (
        self instanceof Uint8Array &&
        self.byteLength === FRAME_BYTES &&
        source instanceof Uint8Array &&
        source.byteLength === FRAME_BYTES
      );
    });
    expect(largeCopies).toHaveLength(0);

    // Repeated ticks stay zero-copy and one FBO chain per tick.
    const second = makeFrame(2);
    presenter.present(second);
    expect(glEnv.uploadedPixels[glEnv.uploadedPixels.length - 1]).toBe(second);
    expect(glEnv.counts.drawArrays).toBe(8);
    expect(
      setSpy.mock.calls.filter((_args, index) => {
        const self = setSpy.mock.contexts[index] as unknown;
        return self instanceof Uint8Array && self.byteLength === FRAME_BYTES;
      }),
    ).toHaveLength(0);
  });

  it("ignores wrong-length frames and keeps the previous cursor", () => {
    const { glEnv, presenter } = setup();
    presenter.present(new Uint8Array(16));
    expect(presenter.hasFrame()).toBe(false);
    expect(glEnv.counts.drawArrays ?? 0).toBe(0);

    presenter.present(makeFrame(3), {
      x: 12,
      y: 34,
      radius: 5,
      visible: true,
    });
    presenter.present(makeFrame(4));
    expect(presenter.getCursor()).toEqual({
      x: 12,
      y: 34,
      radius: 5,
      visible: true,
    });
  });

  it("skips bloom passes when bloom is disabled or reduced motion is on", () => {
    const { glEnv, presenter } = setup();
    presenter.setOptions({ bloomEnabled: false });
    expect(presenter.getOptions().effectiveBloomStrength).toBe(0);

    glEnv.resetCounts();
    presenter.present(makeFrame(5));
    expect(glEnv.counts.drawArrays).toBe(1);
    expect(glEnv.counts.bindFramebuffer).toBe(1);
    expect(glEnv.uniforms.u_bloomMode).toBe(0);
    expect(glEnv.uniforms.u_bloomStrength).toBe(0);

    // Enabling bloom re-presents the retained texture through 3 blur passes.
    glEnv.resetCounts();
    presenter.setOptions({ bloomEnabled: true });
    expect(presenter.getOptions().effectiveBloomStrength).toBeCloseTo(0.55);
    expect(glEnv.counts.drawArrays).toBe(4);
    expect(glEnv.uniforms.u_bloomMode).toBe(1);

    // Reduced motion gates bloom back to zero even when enabled.
    glEnv.resetCounts();
    presenter.setReducedMotion(true);
    expect(presenter.getOptions().effectiveBloomStrength).toBe(0);
    expect(glEnv.counts.drawArrays).toBe(1);
    expect(glEnv.uniforms.u_bloomMode).toBe(0);
  });

  it("falls back to inline smooth bloom when framebuffers are incomplete", () => {
    const glEnv = createFakeGl({
      framebufferStatus: GL.FRAMEBUFFER_INCOMPLETE_ATTACHMENT,
    });
    const docEnv = installFakeDocument(() => glEnv.gl);
    const main = createFakeCanvas({ gl: glEnv.gl, ownerDocument: docEnv.doc });
    const presenter = createAlchemyPresenter(main.canvas);

    expect(presenter.getBackend()).toBe("webgl2");
    expect(glEnv.counts.createFramebuffer).toBe(1);
    expect(glEnv.deleted.framebuffers).toHaveLength(1);

    glEnv.resetCounts();
    presenter.present(makeFrame(6));
    expect(glEnv.counts.drawArrays).toBe(1);
    expect(glEnv.uniforms.u_bloomMode).toBe(0);
    expect(glEnv.uniforms.u_bloomStrength).toBeCloseTo(0.55);
    expect(presenter.getOptions().effectiveBloomStrength).toBeCloseTo(0.55);
  });

  it("falls back when framebuffers are entirely unavailable", () => {
    const glEnv = createFakeGl({ noFramebufferSupport: true });
    const docEnv = installFakeDocument(() => glEnv.gl);
    const main = createFakeCanvas({ gl: glEnv.gl, ownerDocument: docEnv.doc });
    const presenter = createAlchemyPresenter(main.canvas);
    expect(presenter.getBackend()).toBe("webgl2");
    presenter.present(makeFrame(7));
    expect(glEnv.counts.drawArrays).toBe(1);
    expect(glEnv.uniforms.u_bloomMode).toBe(0);
  });

  it("falls back when bloom shaders fail to compile", () => {
    const glEnv = createFakeGl({ failCompileSourceSubstring: "u_spread" });
    const docEnv = installFakeDocument(() => glEnv.gl);
    const main = createFakeCanvas({ gl: glEnv.gl, ownerDocument: docEnv.doc });
    const presenter = createAlchemyPresenter(main.canvas);
    expect(presenter.getBackend()).toBe("webgl2");
    expect(glEnv.counts.drawArrays ?? 0).toBe(0);
    expect(glEnv.counts.createProgram).toBe(1);
    expect(glEnv.deleted.shaders.length).toBeGreaterThanOrEqual(1);
    presenter.present(makeFrame(8));
    expect(glEnv.counts.drawArrays).toBe(1);
    expect(glEnv.uniforms.u_bloomMode).toBe(0);
  });

  it("replaces the canvas with a Canvas2D backend when the main shader fails", () => {
    const glEnv = createFakeGl({ failCompileSourceSubstring: "u_bloomTex" });
    const docEnv = installFakeDocument(() => glEnv.gl);
    const replaced: Array<{ next: unknown; prev: unknown }> = [];
    const parent = {
      replaceChild: vi.fn((next: unknown, prev: unknown) => {
        replaced.push({ next, prev });
      }),
    };
    const main = createFakeCanvas({ gl: glEnv.gl, ownerDocument: docEnv.doc });
    (main.canvas as unknown as { parentNode: unknown }).parentNode = parent;
    const presenter = createAlchemyPresenter(main.canvas);

    expect(presenter.getBackend()).toBe("canvas2d");
    expect(presenter.getCanvas()).not.toBe(main.canvas);
    expect(parent.replaceChild).toHaveBeenCalledTimes(1);
    expect(replaced[0]?.prev).toBe(main.canvas);
    expect(replaced[0]?.next).toBe(presenter.getCanvas());
    presenter.present(makeFrame(21));
    expect(presenter.hasFrame()).toBe(true);
  });

  it("captures PNGs on demand from explicit bytes and from the live canvas", async () => {
    const { glEnv, docEnv, main, presenter } = setup();
    expect(docEnv.created).toHaveLength(0);

    await expect(presenter.capturePngBlob()).rejects.toThrow(
      "no frame to capture",
    );
    await expect(
      presenter.capturePngBlob(new Uint8Array(FRAME_BYTES - 4)),
    ).rejects.toThrow("capturePngBlob expects 655360 rgba bytes");

    const raw = makeFrame(9);
    const rawBlob = await presenter.capturePngBlob(raw);
    expect(rawBlob).toBeInstanceOf(Blob);
    expect(rawBlob.type).toBe("image/png");
    const bytes = new Uint8Array(await rawBlob.arrayBuffer());
    expect(bytes.length).toBe(FRAME_BYTES);
    expect(Array.from(bytes.slice(0, 3))).toEqual([raw[0], raw[1], raw[2]]);
    let nonOpaque = 0;
    for (let i = 3; i < FRAME_BYTES; i += 4) {
      if (bytes[i] !== 255) {
        nonOpaque += 1;
      }
    }
    expect(nonOpaque).toBe(0);
    expect(docEnv.created).toHaveLength(1);
    const rawTarget = docEnv.created[0];
    expect(rawTarget.fake2d.putImageData).toHaveBeenCalledTimes(1);
    const image = rawTarget.fake2d.putImageData.mock.calls[0][0] as ImageData;
    expect(image.data.length).toBe(FRAME_BYTES);
    // Alpha byte is an emission mask; PNG capture forces it opaque.
    expect(image.data[3]).toBe(255);
    expect(image.data[7]).toBe(255);
    expect(rawTarget.toBlob).toHaveBeenCalledTimes(1);

    presenter.present(raw);
    expect(docEnv.created).toHaveLength(1);
    glEnv.resetCounts();

    const liveBlob = await presenter.capturePngBlob();
    expect(liveBlob).toBeInstanceOf(Blob);
    expect(docEnv.created).toHaveLength(2);
    const liveTarget = docEnv.created[1];
    expect(liveTarget.fake2d.drawImage).toHaveBeenCalledTimes(1);
    expect(liveTarget.fake2d.drawImage.mock.calls[0][0]).toBe(main.canvas);
    // Ring-free draw plus cursor-restoring redraw: 2 full bloom chains.
    expect(glEnv.counts.drawArrays).toBe(8);
  });

  it("rejects capture when document is unavailable", async () => {
    const glEnv = createFakeGl();
    const main = createFakeCanvas({ gl: glEnv.gl });
    const presenter = createAlchemyPresenter(main.canvas);
    presenter.present(makeFrame(10));
    await expect(presenter.capturePngBlob()).rejects.toThrow(
      "document unavailable",
    );
  });

  it("handles context loss and restore by rebuilding resources", () => {
    const glEnv = createFakeGl();
    const docEnv = installFakeDocument(() => glEnv.gl);
    const main = createFakeCanvas({ gl: glEnv.gl, ownerDocument: docEnv.doc });
    const onContextLost = vi.fn();
    const onContextRestored = vi.fn();
    const presenter = createAlchemyPresenter(main.canvas, {
      onContextLost,
      onContextRestored,
    });
    presenter.present(makeFrame(11));

    glEnv.setLost(true);
    const lostEvent = main.dispatch("webglcontextlost");
    expect(lostEvent.preventDefault).toHaveBeenCalled();
    expect(onContextLost).toHaveBeenCalledTimes(1);
    expect(presenter.isContextLost()).toBe(true);

    const uploadsBefore = glEnv.counts.texSubImage2D;
    presenter.present(makeFrame(12));
    expect(glEnv.counts.texSubImage2D).toBe(uploadsBefore);

    glEnv.resetCounts();
    glEnv.setLost(false);
    main.dispatch("webglcontextrestored");
    expect(onContextRestored).toHaveBeenCalledTimes(1);
    expect(presenter.isContextLost()).toBe(false);
    expect(glEnv.counts.createFramebuffer).toBe(2);
    expect(glEnv.counts.createProgram).toBe(3);
    // Restore re-uploads and draws the last frame (4 passes).
    expect(glEnv.counts.drawArrays).toBe(4);
    expect(glEnv.uploadedPixels.length).toBeGreaterThan(0);
  });

  it("disposes every GL resource exactly once and ignores later calls", async () => {
    const { glEnv, main, presenter } = setup();
    presenter.present(makeFrame(13));
    expect(glEnv.counts.createFramebuffer).toBe(2);
    expect(glEnv.counts.createTexture).toBe(3);
    expect(glEnv.counts.createProgram).toBe(3);
    expect(glEnv.counts.createShader).toBe(4);

    presenter.dispose();
    expect(presenter.isDisposed()).toBe(true);
    expect(presenter.hasFrame()).toBe(false);
    expect(glEnv.deleted.framebuffers).toHaveLength(2);
    expect(glEnv.deleted.textures).toHaveLength(3);
    expect(glEnv.deleted.programs).toHaveLength(3);
    expect(glEnv.deleted.shaders).toHaveLength(4);
    expect(glEnv.deleted.vertexArrays).toHaveLength(1);
    expect(main.removeEventListener).toHaveBeenCalledWith(
      "webglcontextlost",
      expect.any(Function),
    );
    expect(main.removeEventListener).toHaveBeenCalledWith(
      "webglcontextrestored",
      expect.any(Function),
    );

    const drawsBefore = glEnv.counts.drawArrays;
    presenter.present(makeFrame(14));
    expect(glEnv.counts.drawArrays).toBe(drawsBefore);

    presenter.dispose();
    expect(glEnv.deleted.framebuffers).toHaveLength(2);
    expect(glEnv.deleted.textures).toHaveLength(3);
    expect(glEnv.deleted.programs).toHaveLength(3);

    await expect(presenter.capturePngBlob(makeFrame(15))).rejects.toThrow(
      "presenter disposed",
    );
  });
});

describe("canvas2d fallback presenter", () => {
  function setup() {
    const docEnv = installFakeDocument(() => null);
    const display2d = createFake2D();
    const main = createFakeCanvas({
      gl: null,
      fake2d: display2d,
      ownerDocument: docEnv.doc,
    });
    const presenter = createAlchemyPresenter(main.canvas);
    return { docEnv, display2d, main, presenter };
  }

  it("presents through the offscreen buffer and snapshots without retained bytes", async () => {
    const { docEnv, display2d, presenter } = setup();
    expect(presenter.getBackend()).toBe("canvas2d");
    await expect(presenter.capturePngBlob()).rejects.toThrow(
      "no frame to capture",
    );

    const frame = makeFrame(16);
    presenter.present(frame, { x: 30, y: 40, radius: 8, visible: true });
    expect(presenter.hasFrame()).toBe(true);
    // The offscreen canvas was created at construction time.
    expect(docEnv.created).toHaveLength(1);
    const offscreen = docEnv.created[0];
    expect(offscreen.fake2d.putImageData).toHaveBeenCalledTimes(1);
    const image = offscreen.fake2d.putImageData.mock.calls[0][0] as ImageData;
    expect(image.data[3]).toBe(255);
    expect(display2d.drawImage).toHaveBeenCalled();
    // Cursor ring drawn over the display canvas.
    expect(display2d.arc.mock.calls.length).toBeGreaterThanOrEqual(2);

    const blob = await presenter.capturePngBlob();
    expect(blob).toBeInstanceOf(Blob);
    expect(docEnv.created).toHaveLength(2);
    const target = docEnv.created[1];
    expect(target.fake2d.drawImage).toHaveBeenCalledTimes(1);
    expect(target.fake2d.drawImage.mock.calls[0][0]).toBe(offscreen.canvas);
  });

  it("capturePngBlob(rgba) composites raw bytes without bloom or ring", async () => {
    const { docEnv, presenter } = setup();
    const raw = makeFrame(17);
    const blob = await presenter.capturePngBlob(raw);
    expect(blob).toBeInstanceOf(Blob);
    expect(docEnv.created).toHaveLength(2);
    const target = docEnv.created[1];
    expect(target.fake2d.putImageData).toHaveBeenCalledTimes(1);
    const image = target.fake2d.putImageData.mock.calls[0][0] as ImageData;
    expect(image.data[3]).toBe(255);
    expect(target.fake2d.drawImage).not.toHaveBeenCalled();
  });

  it("disposes idempotently", async () => {
    const { presenter } = setup();
    presenter.present(makeFrame(18));
    presenter.dispose();
    presenter.dispose();
    expect(presenter.isDisposed()).toBe(true);
    expect(presenter.hasFrame()).toBe(false);
    await expect(presenter.capturePngBlob()).rejects.toThrow(
      "presenter disposed",
    );
  });
});
