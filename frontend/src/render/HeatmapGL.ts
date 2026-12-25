// WebGL2 renderer for the floor plan and heatmap layers.
// The metric grid is uploaded as an R32F texture and colour-mapped in the fragment
// shader (bilinear interpolation, threshold contours), so switching metric/threshold
// styling is instant and never needs a recompute. Falls back to Canvas2D without WebGL2.
import { colorizeGrid, hexToRgba, metricDef } from "./colormap";

export interface ViewTransform { scale: number; ox: number; oy: number } // screen = world*scale + o

const VS = `#version 300 es
in vec2 aPos;
uniform vec2 uViewport; uniform float uScale; uniform vec2 uOffset;
uniform vec4 uRect; // x, y, w, h in metres
out vec2 vUV; out vec2 vWorld;
void main(){
  vec2 world = uRect.xy + aPos * uRect.zw;
  vWorld = world; vUV = aPos;
  vec2 screen = world * uScale + uOffset;
  vec2 clip = screen / uViewport * 2.0 - 1.0;
  gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
}`;

const FS_PLAN = `#version 300 es
precision highp float;
in vec2 vUV; uniform sampler2D uTex; uniform float uOpacity; uniform int uGray;
out vec4 o;
void main(){
  vec4 c = texture(uTex, vUV);
  if (uGray == 1) { float g = dot(c.rgb, vec3(0.299,0.587,0.114)); c.rgb = vec3(g); }
  o = vec4(c.rgb, c.a * uOpacity);
}`;

const FS_HEAT = `#version 300 es
precision highp float;
in vec2 vWorld;
uniform highp sampler2D uVal; uniform highp sampler2D uMask;
uniform vec2 uGrid; uniform float uRes;
uniform int uKind; uniform int uN; uniform float uTh[12]; uniform vec4 uCol[12];
uniform float uOpacity; uniform int uSmooth; uniform int uContours; uniform float uOutside; uniform int uDiscrete;
out vec4 o;
float fv(ivec2 c){ c = clamp(c, ivec2(0), ivec2(uGrid) - 1); return texelFetch(uVal, c, 0).r; }
vec3 hsv(float h){ vec3 k = vec3(1.0, 2.0/3.0, 1.0/3.0); vec3 p = abs(fract(vec3(h) + k) * 6.0 - 3.0);
  return 0.9 * mix(vec3(1.0), clamp(p - 1.0, 0.0, 1.0), 0.65); }
void main(){
  vec2 g = vWorld / uRes;
  if (g.x < 0.0 || g.y < 0.0 || g.x >= uGrid.x || g.y >= uGrid.y) discard;
  float v;
  if (uSmooth == 1 && uKind != 2 && uDiscrete == 0) {
    vec2 h = g - 0.5; ivec2 c0 = ivec2(floor(h)); vec2 f = fract(h);
    float a = fv(c0), b = fv(c0 + ivec2(1,0)), c = fv(c0 + ivec2(0,1)), d = fv(c0 + ivec2(1,1));
    v = mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
  } else { v = fv(ivec2(floor(g))); }
  if (isnan(v)) discard;
  vec4 col = vec4(0.0);
  if (uKind == 0) {
    for (int i = 0; i < 12; i++) { if (i < uN && v >= uTh[i]) col = uCol[i]; }
  } else if (uKind == 1) {
    if (v < uTh[0]) discard;
    col = uCol[uN - 1];
    for (int i = 0; i < 11; i++) {
      if (i < uN - 1 && v >= uTh[i] && v < uTh[i + 1]) { col = mix(uCol[i], uCol[i + 1], (v - uTh[i]) / (uTh[i + 1] - uTh[i])); }
    }
  } else {
    if (v < 0.0) discard;
    float hh = fract(float((uint(int(round(v))) * 2654435761u) % 360u) / 360.0);
    col = vec4(hsv(hh), 1.0);
  }
  if (col.a <= 0.0) discard;
  if (uContours == 1 && uKind == 0 && uDiscrete == 0) {
    float w = fwidth(v);
    for (int i = 0; i < 12; i++) { if (i < uN && abs(v - uTh[i]) < w * 0.75) col.rgb *= 0.35; }
  }
  float m = texelFetch(uMask, clamp(ivec2(floor(g)), ivec2(0), ivec2(uGrid) - 1), 0).r;
  float a = col.a * uOpacity * (m > 0.5 ? 1.0 : uOutside);
  o = vec4(col.rgb, a);
}`;

function compile(gl: WebGL2RenderingContext, vs: string, fs: string) {
  const mk = (type: number, src: string) => {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) || "shader error");
    return s;
  };
  const vsObj = mk(gl.VERTEX_SHADER, vs);
  const fsObj = mk(gl.FRAGMENT_SHADER, fs);
  const p = gl.createProgram()!;
  gl.attachShader(p, vsObj);
  gl.attachShader(p, fsObj);
  gl.bindAttribLocation(p, 0, "aPos");
  gl.linkProgram(p);
  gl.deleteShader(vsObj);
  gl.deleteShader(fsObj);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) || "link error");
  return p;
}

export interface HeatLayer { values: Float32Array; mask: Uint8Array; nx: number; ny: number; res: number; metric: string }
export interface DrawOpts {
  view: ViewTransform; planOpacity: number; heatOpacity: number; smooth: boolean; contours: boolean;
  grayscalePlan: boolean; showHeat: boolean; outsideAlpha: number;
}

const DISCRETE_METRICS = new Set(["requirements", "sticky", "cci", "aci", "coverage_count", "mcs"]);
interface PackedMetric { kind: number; n: number; th: Float32Array; col: Float32Array; discrete: number }

export class HeatmapRenderer {
  readonly canvas: HTMLCanvasElement;
  readonly webgl: boolean;
  private gl: WebGL2RenderingContext | null = null;
  private ctx2d: CanvasRenderingContext2D | null = null;
  private planProg?: WebGLProgram;
  private heatProg?: WebGLProgram;
  private planLoc: Record<string, WebGLUniformLocation | null> = {};
  private heatLoc: Record<string, WebGLUniformLocation | null> = {};
  private vbo: WebGLBuffer | null = null;
  private planTex: WebGLTexture | null = null;
  private valTex: WebGLTexture | null = null;
  private maskTex: WebGLTexture | null = null;
  private prevMask: Uint8Array | null = null;
  private maskBuf: Uint8Array | null = null;
  private metricCache = new Map<string, PackedMetric>();
  private plan: { img: CanvasImageSource; wM: number; hM: number } | null = null;
  private heat: HeatLayer | null = null;
  private fallbackHeat: HTMLCanvasElement | null = null;

  constructor(canvas: HTMLCanvasElement, software = false) {
    this.canvas = canvas;
    const gl = software ? null : canvas.getContext("webgl2", { premultipliedAlpha: true, preserveDrawingBuffer: true, antialias: false });
    if (gl) {
      try {
        this.planProg = compile(gl, VS, FS_PLAN);
        this.heatProg = compile(gl, VS, FS_HEAT);
        for (const n of ["uViewport", "uScale", "uOffset", "uRect", "uTex", "uOpacity", "uGray"]) {
          this.planLoc[n] = gl.getUniformLocation(this.planProg, n);
        }
        for (const n of ["uViewport", "uScale", "uOffset", "uRect", "uVal", "uMask", "uGrid", "uRes",
          "uKind", "uN", "uTh", "uCol", "uOpacity", "uSmooth", "uContours", "uOutside", "uDiscrete"]) {
          this.heatLoc[n] = gl.getUniformLocation(this.heatProg, n);
        }
        const buf = gl.createBuffer();
        this.vbo = buf;
        gl.bindBuffer(gl.ARRAY_BUFFER, buf);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
        gl.enableVertexAttribArray(0);
        gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
        this.gl = gl;
      } catch (e) {
        console.warn("WebGL2 init failed, using Canvas2D", e);
      }
    }
    this.webgl = !!this.gl;
    if (!this.gl) {
      this.ctx2d = canvas.getContext("2d");
      if (!this.ctx2d) throw new Error("Canvas needs a fresh software context.");
    }
  }

  dispose() {
    const gl = this.gl;
    if (gl) {
      if (this.planTex) gl.deleteTexture(this.planTex);
      if (this.valTex) gl.deleteTexture(this.valTex);
      if (this.maskTex) gl.deleteTexture(this.maskTex);
      if (this.vbo) gl.deleteBuffer(this.vbo);
      if (this.planProg) gl.deleteProgram(this.planProg);
      if (this.heatProg) gl.deleteProgram(this.heatProg);
      // React StrictMode can remount this same canvas immediately.
    }
    this.gl = null;
    this.planTex = null;
    this.valTex = null;
    this.maskTex = null;
    this.vbo = null;
    this.prevMask = null;
    this.maskBuf = null;
  }

  setPlan(img: CanvasImageSource | null, widthM: number, heightM: number) {
    this.plan = img ? { img, wM: widthM, hM: heightM } : null;
    const gl = this.gl;
    if (gl && img) {
      if (!this.planTex) this.planTex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, this.planTex);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img as TexImageSource);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    }
  }

  setHeat(layer: HeatLayer | null) {
    this.heat = layer;
    const gl = this.gl;
    if (!layer) return;
    if (gl) {
      if (!this.valTex) this.valTex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, this.valTex);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, layer.nx, layer.ny, 0, gl.RED, gl.FLOAT, layer.values);
      for (const p of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, p, gl.NEAREST);
      if (!this.maskTex) this.maskTex = gl.createTexture();
      if (layer.mask !== this.prevMask) {
        if (!this.maskBuf || this.maskBuf.length !== layer.mask.length) this.maskBuf = new Uint8Array(layer.mask.length);
        for (let i = 0; i < layer.mask.length; i++) this.maskBuf[i] = layer.mask[i] ? 255 : 0;
        gl.bindTexture(gl.TEXTURE_2D, this.maskTex);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, layer.nx, layer.ny, 0, gl.RED, gl.UNSIGNED_BYTE, this.maskBuf);
        for (const p of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, p, gl.NEAREST);
        this.prevMask = layer.mask;
      }
    } else {
      const img = colorizeGrid(layer.values, layer.nx, layer.ny, layer.metric);
      for (let i = 0; i < layer.mask.length; i++) if (!layer.mask[i]) img.data[i * 4 + 3] *= 0.25;
      const c = this.fallbackHeat ?? document.createElement("canvas");
      c.width = layer.nx;
      c.height = layer.ny;
      c.getContext("2d")!.putImageData(img, 0, 0);
      this.fallbackHeat = c;
    }
  }

  draw(o: DrawOpts) {
    const { canvas } = this;
    if (this.gl) return this.drawGL(this.gl, o);
    const ctx = this.ctx2d!;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.setTransform(o.view.scale, 0, 0, o.view.scale, o.view.ox, o.view.oy);
    if (this.plan) {
      ctx.globalAlpha = o.planOpacity;
      ctx.drawImage(this.plan.img, 0, 0, this.plan.wM, this.plan.hM);
    }
    if (o.showHeat && this.heat && this.fallbackHeat) {
      ctx.globalAlpha = o.heatOpacity;
      ctx.imageSmoothingEnabled = o.smooth;
      ctx.drawImage(this.fallbackHeat, 0, 0, this.heat.nx * this.heat.res, this.heat.ny * this.heat.res);
    }
    ctx.globalAlpha = 1;
  }

  private packedMetric(metric: string): PackedMetric {
    let pm = this.metricCache.get(metric);
    if (!pm) {
      const md = metricDef(metric);
      const stops = [...md.stops].sort((a, b) => a[0] - b[0]).slice(0, 12);
      const th = new Float32Array(12), col = new Float32Array(48);
      stops.forEach((s, i) => {
        th[i] = s[0];
        const c = hexToRgba(s[1]);
        col.set([c[0] / 255, c[1] / 255, c[2] / 255, c[3] / 255], i * 4);
      });
      pm = {
        kind: md.kind === "step" ? 0 : md.kind === "continuous" ? 1 : 2,
        n: stops.length, th, col, discrete: DISCRETE_METRICS.has(metric) ? 1 : 0,
      };
      this.metricCache.set(metric, pm);
    }
    return pm;
  }

  private drawGL(gl: WebGL2RenderingContext, o: DrawOpts) {
    const { canvas } = this;
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    if (this.plan && this.planTex && this.planProg) {
      const L = this.planLoc;
      gl.useProgram(this.planProg);
      gl.uniform2f(L.uViewport, canvas.width, canvas.height);
      gl.uniform1f(L.uScale, o.view.scale);
      gl.uniform2f(L.uOffset, o.view.ox, o.view.oy);
      gl.uniform4f(L.uRect, 0, 0, this.plan.wM, this.plan.hM);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.planTex);
      gl.uniform1i(L.uTex, 0);
      gl.uniform1f(L.uOpacity, o.planOpacity);
      gl.uniform1i(L.uGray, o.grayscalePlan ? 1 : 0);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
    const h = this.heat;
    if (o.showHeat && h && this.valTex && this.heatProg) {
      const L = this.heatLoc;
      gl.useProgram(this.heatProg);
      gl.uniform2f(L.uViewport, canvas.width, canvas.height);
      gl.uniform1f(L.uScale, o.view.scale);
      gl.uniform2f(L.uOffset, o.view.ox, o.view.oy);
      gl.uniform4f(L.uRect, 0, 0, h.nx * h.res, h.ny * h.res);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.valTex);
      gl.uniform1i(L.uVal, 1);
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, this.maskTex);
      gl.uniform1i(L.uMask, 2);
      gl.uniform2f(L.uGrid, h.nx, h.ny);
      gl.uniform1f(L.uRes, h.res);
      const pm = this.packedMetric(h.metric);
      gl.uniform1i(L.uKind, pm.kind);
      gl.uniform1i(L.uN, pm.n);
      gl.uniform1fv(L.uTh, pm.th);
      gl.uniform4fv(L.uCol, pm.col);
      gl.uniform1f(L.uOpacity, o.heatOpacity);
      gl.uniform1i(L.uSmooth, o.smooth ? 1 : 0);
      gl.uniform1i(L.uContours, o.contours ? 1 : 0);
      gl.uniform1f(L.uOutside, o.outsideAlpha);
      gl.uniform1i(L.uDiscrete, pm.discrete);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
  }
}
