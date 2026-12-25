// Hybrid indoor propagation engine — TypeScript mirror of backend/app/rf/propagation.py.
// Keep the two in lock-step; src/engine/parity.test.ts checks them against a Python-generated fixture.
import type { Band, Floor, Project, PropagationSettings } from "../types/project";
import * as chn from "./channels";
import { ResolvedLibrary } from "./library";

const COST231_B = 0.46;
const MIN_DIST_M = 1.0;
const MAX_ATT_DB = 40.0;
const BANDS: Band[] = ["2.4", "5", "6"];
const DEG = 180 / Math.PI;

export interface WallSet {
  n: number;
  ax: Float64Array; ay: Float64Array; bx: Float64Array; by: Float64Array;
  ex: Float64Array; ey: Float64Array; elen: Float64Array;
  zlo: Float64Array; zhi: Float64Array;
  loss: Record<string, Float64Array>;
  refl: Float64Array;
  floor: Int32Array;
}

export interface VolumeZone {
  floor: number;
  poly: number[][];
  edges: number[][];
  zlo: number;
  zhi: number;
  lossPerM: Record<string, number>;
}

export interface FloorInfo {
  index: number; id: string; elevation: number; height: number; ox: number; oy: number;
  slabLoss: Record<string, number>;
  openings: number[][][];
}

export interface RadioSource {
  eht?: boolean; hemisphere?: number[][];
  key: string; apId: string; apName: string; modelId: string; slot: number; band: Band;
  channel: number; width: number; centerMhz: number; floorIndex: number; floorId: string;
  x: number; y: number; z: number; lx: number; ly: number;
  txDbm: number; eirpDbm: number; gainPeak: number;
  patternH: Float64Array; patternV: Float64Array; azimuth: number; downtilt: number; ss: number;
}

export interface Grid { floorId: string; res: number; nx: number; ny: number; px: Float64Array; py: Float64Array }

export function makeGrid(floor: Floor, res: number): Grid {
  const nx = Math.max(1, Math.ceil(floor.width_m / res));
  const ny = Math.max(1, Math.ceil(floor.depth_m / res));
  const px = new Float64Array(nx * ny);
  const py = new Float64Array(nx * ny);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    px[j * nx + i] = (i + 0.5) * res;
    py[j * nx + i] = (j + 0.5) * res;
  }
  return { floorId: floor.id, res, nx, ny, px, py };
}

export function pointInPolygon(x: number, y: number, poly: number[][]): boolean {
  let inside = false;
  const n = poly.length;
  if (n < 3) return false;
  let [xj, yj] = poly[n - 1];
  for (let k = 0; k < n; k++) {
    const [xi, yi] = poly[k];
    if ((yi > y) !== (yj > y)) {
      const xint = ((xj - xi) * (y - yi)) / (yj - yi) + xi;
      if (x < xint) inside = !inside;
    }
    xj = xi; yj = yi;
  }
  return inside;
}

function pointSegDist(px: number, py: number, ax: number, ay: number, bx: number, by: number) {
  const ex = bx - ax, ey = by - ay;
  const l2 = ex * ex + ey * ey;
  let t = ((px - ax) * ex + (py - ay) * ey) / (l2 > 0 ? l2 : 1);
  t = Math.min(1, Math.max(0, t));
  return Math.hypot(px - (ax + t * ex), py - (ay + t * ey));
}

function interpArr(arr: Float64Array, x: number, wrap: boolean) {
  const n = arr.length;
  if (wrap) {
    const i0 = Math.floor(x);
    const f = x - i0;
    const a = arr[((i0 % n) + n) % n];
    const b = arr[(((i0 + 1) % n) + n) % n];
    return a + (b - a) * f;
  }
  if (x <= 0) return arr[0];
  if (x >= n - 1) return arr[n - 1];
  const i0 = Math.floor(x);
  return arr[i0] + (arr[i0 + 1] - arr[i0]) * (x - i0);
}

const lin = (dbm: number) => 10 ** (dbm / 10);
const db = (x: number) => 10 * Math.log10(Math.max(x, 1e-30));

export class Scene {
  project: Project;
  lib: ResolvedLibrary;
  settings: PropagationSettings;
  floorsSorted: Floor[];
  floorIndex = new Map<string, number>();
  floorInfos: FloorInfo[] = [];
  walls: WallSet;
  volumes: VolumeZone[] = [];
  corners = new Map<number, Float64Array>();
  n1: number; n2: number; bp: number; ituEnv: string;
  private wallCache = new Map<string, WallSet>();

  constructor(project: Project, lib?: ResolvedLibrary) {
    this.project = project;
    this.lib = lib ?? new ResolvedLibrary(project);
    this.settings = project.settings;
    this.floorsSorted = [...project.floors].sort((a, b) => a.elevation_m - b.elevation_m || a.level - b.level);
    this.floorsSorted.forEach((f, i) => this.floorIndex.set(f.id, i));
    const ax: number[] = [], ay: number[] = [], bx: number[] = [], by: number[] = [];
    const zlo: number[] = [], zhi: number[] = [], refl: number[] = [], fl: number[] = [];
    const loss: Record<string, number[]> = { "2.4": [], "5": [], "6": [] };
    this.floorsSorted.forEach((f, i) => {
      const ox = f.offset_x_m, oy = f.offset_y_m;
      const slab: Record<string, number> = {};
      for (const b of BANDS) slab[b] = this.lib.materialLoss(f.slab_material_id, b);
      this.floorInfos.push({
        index: i, id: f.id, elevation: f.elevation_m, height: f.floor_height_m, ox, oy, slabLoss: slab,
        openings: f.openings.filter((o) => o.polygon.length >= 3).map((o) => o.polygon.map(([x, y]) => [x + ox, y + oy])),
      });
      const cornerPts: number[][] = [];
      const add = (x1: number, y1: number, x2: number, y2: number, mats: string[], bottom: number, top: number | null) => {
        if (Math.abs(x1 - x2) < 1e-9 && Math.abs(y1 - y2) < 1e-9) return;
        ax.push(x1 + ox); ay.push(y1 + oy); bx.push(x2 + ox); by.push(y2 + oy);
        const z0 = f.elevation_m + bottom;
        const z1 = f.elevation_m + (top ?? f.floor_height_m);
        zlo.push(Math.min(z0, z1));
        zhi.push(Math.max(z0, z1));
        for (const b of BANDS) loss[b].push(mats.reduce((s, m) => s + this.lib.materialLoss(m, b), 0));
        refl.push(Math.min(...mats.map((m) => this.lib.material(m).reflection_loss_db)));
        fl.push(i);
        cornerPts.push([x1 + ox, y1 + oy], [x2 + ox, y2 + oy]);
      };
      for (const w of f.walls) {
        const mats = [w.material_id, ...(w.layers ?? [])];
        for (let k = 0; k < w.points.length - 1; k++) {
          add(w.points[k][0], w.points[k][1], w.points[k + 1][0], w.points[k + 1][1], mats, w.bottom_m ?? 0, w.top_m ?? null);
        }
      }
      for (const o of f.obstacles) {
        if (o.polygon.length < 3) continue;
        const mat = this.lib.material(o.material_id);
        const n = o.polygon.length;
        if (o.mode === "volume" || mat.per_meter) {
          const poly = o.polygon.map(([x, y]) => [x + ox, y + oy]);
          const edges = poly.map((p, k) => [p[0], p[1], poly[(k + 1) % n][0], poly[(k + 1) % n][1]]);
          const lpm: Record<string, number> = {};
          for (const b of BANDS) lpm[b] = this.lib.materialLoss(o.material_id, b);
          const oz0 = f.elevation_m + (o.bottom_m ?? 0);
          const oz1 = f.elevation_m + (o.top_m ?? f.floor_height_m);
          this.volumes.push({ floor: i, poly, edges, zlo: Math.min(oz0, oz1), zhi: Math.max(oz0, oz1), lossPerM: lpm });
        } else {
          for (let k = 0; k < n; k++) {
            const a = o.polygon[k], b = o.polygon[(k + 1) % n];
            add(a[0], a[1], b[0], b[1], [o.material_id], o.bottom_m ?? 0, o.top_m ?? null);
          }
        }
      }
      // unique corners rounded to cm, sorted lexicographically (matches np.unique(axis=0))
      const seen = new Map<string, number[]>();
      for (const [x, y] of cornerPts) {
        const rx = Math.round(x * 100) / 100, ry = Math.round(y * 100) / 100;
        seen.set(`${rx},${ry}`, [rx, ry]);
      }
      const uniq = [...seen.values()].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
      const arr = new Float64Array(uniq.length * 2);
      uniq.forEach((p, k) => { arr[2 * k] = p[0]; arr[2 * k + 1] = p[1]; });
      this.corners.set(i, arr);
    });
    const F = (a: number[]) => Float64Array.from(a);
    const ex = new Float64Array(ax.length), ey = new Float64Array(ax.length), elen = new Float64Array(ax.length);
    for (let k = 0; k < ax.length; k++) { ex[k] = bx[k] - ax[k]; ey[k] = by[k] - ay[k]; elen[k] = Math.hypot(ex[k], ey[k]); }
    this.walls = {
      n: ax.length, ax: F(ax), ay: F(ay), bx: F(bx), by: F(by), ex, ey, elen, zlo: F(zlo), zhi: F(zhi),
      loss: { "2.4": F(loss["2.4"]), "5": F(loss["5"]), "6": F(loss["6"]) }, refl: F(refl), floor: Int32Array.from(fl),
    };
    const env = this.lib.env(this.settings.environment);
    this.n1 = this.settings.n1 ?? env.n1;
    this.n2 = this.settings.n2 ?? env.n2;
    this.bp = this.settings.breakpoint_m ?? env.breakpoint_m;
    this.ituEnv = env.itu ?? "office";
  }

  floorById(id: string) {
    return this.floorsSorted[this.floorIndex.get(id)!];
  }

  wallsOn(indices: number[]): WallSet {
    const key = [...new Set(indices)].sort((a, b) => a - b).join(",");
    let ws = this.wallCache.get(key);
    if (!ws) {
      const set = new Set(indices);
      const idx: number[] = [];
      for (let k = 0; k < this.walls.n; k++) if (set.has(this.walls.floor[k])) idx.push(k);
      const pick = (a: Float64Array) => Float64Array.from(idx, (k) => a[k]);
      const w = this.walls;
      ws = {
        n: idx.length, ax: pick(w.ax), ay: pick(w.ay), bx: pick(w.bx), by: pick(w.by),
        ex: pick(w.ex), ey: pick(w.ey), elen: pick(w.elen), zlo: pick(w.zlo), zhi: pick(w.zhi),
        loss: { "2.4": pick(w.loss["2.4"]), "5": pick(w.loss["5"]), "6": pick(w.loss["6"]) },
        refl: pick(w.refl), floor: Int32Array.from(idx, (k) => w.floor[k]),
      };
      this.wallCache.set(key, ws);
    }
    return ws;
  }

  rxZ(fi: number, height?: number | null) {
    return this.floorInfos[fi].elevation + (height ?? this.settings.rx_height_m);
  }

  radioSources(band?: Band | null, floorIds?: string[] | null, includeDisabled = false): RadioSource[] {
    const out: RadioSource[] = [];
    const dom = this.project.regulatory_domain;
    for (const f of this.floorsSorted) {
      if (floorIds && !floorIds.includes(f.id)) continue;
      const fi = this.floorIndex.get(f.id)!;
      const info = this.floorInfos[fi];
      for (const ap of f.aps) {
        if (!this.lib.hasModel(ap.model_id)) continue;
        const model = this.lib.model(ap.model_id);
        for (const r of ap.radios) {
          if (band && r.band !== band) continue;
          if (!includeDisabled && (!r.enabled || r.mode !== "access")) continue;
          const gain = this.lib.gainDbi(ap.model_id, r.band);
          const cap = chn.maxEirpDbm(dom, r.band, r.channel, r.width);
          const tx = Math.min(r.tx_power_dbm, model.max_tx_dbm[r.band] ?? 20, cap - gain);
          const [h, v] = this.lib.pattern(ap.model_id, r.band);
          const key = [ap.model_id, ap.x, ap.y, ap.mount_height_m, ap.azimuth_deg, ap.downtilt_deg, r.band, r.channel,
            r.width, tx, gain, f.id, info.ox, info.oy, info.elevation, patternSig(h, v)].join("|");
          out.push({
            eht: model.standard === "be", hemisphere: model.patterns?.[r.band]?.hemisphere,
            key, apId: ap.id, apName: ap.name, modelId: ap.model_id, slot: r.slot, band: r.band, channel: r.channel,
            width: r.width, centerMhz: chn.radioCenterMhz(r.band, r.channel, r.width), floorIndex: fi, floorId: f.id,
            x: ap.x + info.ox, y: ap.y + info.oy, z: info.elevation + ap.mount_height_m, lx: ap.x, ly: ap.y,
            txDbm: tx, eirpDbm: tx + gain, gainPeak: gain, patternH: h, patternV: v, azimuth: ap.azimuth_deg,
            downtilt: ap.downtilt_deg, ss: this.lib.radioSS(ap.model_id, r.slot, r.band),
          });
        }
      }
    }
    return out;
  }
}

const sigCache = new WeakMap<Float64Array, WeakMap<Float64Array, string>>();
function patternSig(h: Float64Array, v: Float64Array) {
  let vm = sigCache.get(h);
  if (!vm) { vm = new WeakMap(); sigCache.set(h, vm); }
  let s = vm.get(v);
  if (!s) {
    let acc = 0;
    for (let i = 0; i < h.length; i++) acc = (acc * 31 + Math.round(h[i] * 100)) % 1e9;
    for (let i = 0; i < v.length; i++) acc = (acc * 31 + Math.round(v[i] * 100)) % 1e9;
    s = acc.toString(36);
    vm.set(v, s);
  }
  return s;
}

interface Reflector { w: number; ax: number; ay: number; bx: number; by: number; ex: number; ey: number;
  nx: number; ny: number; sd: number; ix: number; iy: number; zlo: number; zhi: number; refl: number }
interface Corner { cx: number; cy: number; d1: number; loss: number }

export class PropagationEngine {
  scene: Scene;
  s: PropagationSettings;
  constructor(scene: Scene) {
    this.scene = scene;
    this.s = scene.settings;
  }

  distanceLoss(d3: number, f: number, band: string): number {
    const d = Math.max(d3, MIN_DIST_M);
    const model = this.s.model;
    if (model === "itu") {
      const itu = this.scene.lib.raw.itu_p1238;
      return 20 * Math.log10(f) + itu.N[band][this.scene.ituEnv] * Math.log10(d) - 28;
    }
    const fspl1 = 20 * Math.log10(f) - 27.55;
    if (model === "cost231") return fspl1 + 20 * Math.log10(d);
    const { n1, n2 } = this.scene;
    const bp = Math.max(this.scene.bp, MIN_DIST_M);
    return fspl1 + (d <= bp ? 10 * n1 * Math.log10(d) : 10 * n1 * Math.log10(bp) + 10 * n2 * Math.log10(d / bp));
  }

  wallLoss(sx: number, sy: number, sz: number, px: number, py: number, pz: number, w: WallSet, band: string,
           tMin = 1e-6, exclude = -1): number {
    if (w.n === 0 || this.s.model === "itu") return 0;
    const L = w.loss[band];
    const dx = px - sx, dy = py - sy;
    const angle = this.s.angle_dependent_wall_loss;
    const dlen = angle ? Math.hypot(dx, dy) : 0;
    let total = 0;
    for (let k = 0; k < w.n; k++) {
      if (k === exclude) continue;
      const lk = L[k];
      if (lk === 0) continue;
      const ex = w.ex[k], ey = w.ey[k];
      const denom = dx * ey - dy * ex;
      if (Math.abs(denom) <= 1e-12) continue;
      const fx = w.ax[k] - sx, fy = w.ay[k] - sy;
      const t = (fx * ey - fy * ex) / denom;
      if (!(t > tMin && t < 1 - 1e-6)) continue;
      const u = (fx * dy - fy * dx) / denom;
      if (u < 0 || u >= 1) continue;
      const z = sz + t * (pz - sz);
      if (z < w.zlo[k] - 1e-6 || z > w.zhi[k] + 1e-6) continue;
      if (angle) {
        const cosi = Math.abs(denom) / Math.max(dlen * w.elen[k], 1e-12);
        const af = Math.min(1 / Math.max(cosi, 0.2), 3);
        total += lk * (0.5 + 0.5 * af);
      } else total += lk;
    }
    return total;
  }

  volumeLoss(sx: number, sy: number, sz: number, px: number, py: number, pz: number, d3: number, floors: number[], band: string): number {
    if (this.s.model === "itu") return 0;
    let out = 0;
    const dx = px - sx, dy = py - sy, dz = pz - sz;
    for (const vz of this.scene.volumes) {
      if (!floors.includes(vz.floor)) continue;
      let tLo = 0, tHi = 1;
      if (Math.abs(dz) < 1e-9) {
        if (sz < vz.zlo - 1e-6 || sz > vz.zhi + 1e-6) continue;
      } else {
        const ta = (vz.zlo - sz) / dz, tb = (vz.zhi - sz) / dz;
        tLo = Math.max(0, Math.min(ta, tb));
        tHi = Math.min(1, Math.max(ta, tb));
        if (tLo >= tHi) continue;
      }
      const ts: number[] = [];
      for (const [x1, y1, x2, y2] of vz.edges) {
        const ex = x2 - x1, ey = y2 - y1;
        const denom = dx * ey - dy * ex;
        if (Math.abs(denom) <= 1e-12) continue;
        const fx = x1 - sx, fy = y1 - sy;
        const t = (fx * ey - fy * ex) / denom;
        const u = (fx * dy - fy * dx) / denom;
        if (t > 0 && t < 1 && u >= 0 && u < 1) ts.push(t);
      }
      const startIn = pointInPolygon(sx, sy, vz.poly);
      ts.sort((a, b) => a - b);
      const bounds = [0, ...ts, 1];
      let frac = 0;
      for (let k = 0; k < bounds.length - 1; k++) {
        const inside = (k % 2 === 0) === startIn;
        if (inside) {
          const a = Math.max(bounds[k], tLo);
          const b = Math.min(bounds[k + 1], tHi);
          if (b > a) frac += b - a;
        }
      }
      out += vz.lossPerM[band] * frac * d3;
    }
    return out;
  }

  floorLoss(src: RadioSource, rxFloor: number, px: number, py: number, pz: number, band: string): number {
    if (rxFloor === src.floorIndex) return 0;
    const lo = Math.min(src.floorIndex, rxFloor), hi = Math.max(src.floorIndex, rxFloor);
    let total = 0, count = 0;
    for (let k = lo + 1; k <= hi; k++) {
      const info = this.scene.floorInfos[k];
      const denom = pz - src.z;
      const t = Math.abs(denom) > 1e-9 ? Math.min(1, Math.max(0, (info.elevation - src.z) / denom)) : 0.5;
      const ix = src.x + t * (px - src.x), iy = src.y + t * (py - src.y);
      let blocked = true;
      for (const op of info.openings) if (pointInPolygon(ix, iy, op)) { blocked = false; break; }
      if (blocked) { total += info.slabLoss[band]; count += 1; }
    }
    if (count === 0) return 0;
    const model = this.s.model;
    if (model === "itu") {
      const itu = this.scene.lib.raw.itu_p1238;
      return itu.lf1[band] + itu.lf_add * (count - 1);
    }
    if (model === "log_distance") return total;
    return (total / count) * count ** ((count + 2) / (count + 1) - COST231_B);
  }

  antennaGain(src: RadioSource, dx: number, dy: number, dz: number, d2: number): number {
    let az = (Math.atan2(dy, dx) * DEG - src.azimuth) % 360;
    if (az < 0) az += 360;
    const el = Math.min(90, Math.max(-90, Math.atan2(dz, d2) * DEG + src.downtilt));
    const grid = src.hemisphere;
    if (grid) {
      const u = az / 5, t = Math.min(18, (90 + el) / 5);
      const i = Math.floor(u), j = Math.floor(t), x = u-i, y = t-j;
      const a = grid[j], b = grid[Math.min(18, j+1)], l = i%72, r = (i+1)%72;
      const front = (a[l]*(1-x)+a[r]*x)*(1-y) + (b[l]*(1-x)+b[r]*x)*y;
      const blend = Math.min(1, Math.max(0, el/15));
      const back = interpArr(src.patternV, el+90, false);
      return src.gainPeak - (front*(1-blend) + back*blend);
    }
    const h = src.patternH.length ? interpArr(src.patternH, az * (src.patternH.length / 360), true) : 0;
    const v = src.patternV.length ? interpArr(src.patternV, (el + 90) * ((src.patternV.length - 1) / 180), false) : 0;
    return src.gainPeak - Math.min(h + v, MAX_ATT_DB);
  }

  /** Prepare per-source data (reflectors, visible corners) for a receiver floor/height. */
  private prepare(src: RadioSource, rxFloor: number, pz: number, fidelity: "fast" | "full") {
    const walls = this.scene.wallsOn([src.floorIndex, rxFloor]);
    const hybrid = this.s.model === "hybrid" && fidelity === "full" && rxFloor === src.floorIndex;
    const reflectors: Reflector[] = [];
    const corners: Corner[] = [];
    if (hybrid && this.s.reflections) {
      const cand: { w: number; score: number }[] = [];
      for (let k = 0; k < walls.n; k++) {
        if (walls.floor[k] !== src.floorIndex || walls.refl[k] > this.s.reflector_max_loss_db) continue;
        const d = pointSegDist(src.x, src.y, walls.ax[k], walls.ay[k], walls.bx[k], walls.by[k]);
        cand.push({ w: k, score: walls.refl[k] + 20 * Math.log10(d + 1) });
      }
      cand.sort((a, b) => a.score - b.score || a.w - b.w);
      for (const { w } of cand.slice(0, this.s.max_reflectors)) {
        const ax = walls.ax[w], ay = walls.ay[w], bx = walls.bx[w], by = walls.by[w];
        const ex = bx - ax, ey = by - ay;
        const elen = Math.hypot(ex, ey);
        if (elen < 0.3) continue;
        const nx = ey / elen, ny = -ex / elen;
        const sd = (src.x - ax) * nx + (src.y - ay) * ny;
        if (Math.abs(sd) < 0.05) continue;
        reflectors.push({ w, ax, ay, bx, by, ex, ey, nx, ny, sd, ix: src.x - 2 * sd * nx, iy: src.y - 2 * sd * ny,
          zlo: walls.zlo[w], zhi: walls.zhi[w], refl: walls.refl[w] });
      }
    }
    if (hybrid && this.s.diffraction) {
      const cs = this.scene.corners.get(src.floorIndex) ?? new Float64Array(0);
      const vis: Corner[] = [];
      for (let c = 0; c < cs.length / 2; c++) {
        const cx = cs[2 * c], cy = cs[2 * c + 1];
        const cd = Math.hypot(cx - src.x, cy - src.y);
        if (!(cd > 0.3 && cd <= this.s.max_range_m)) continue;
        const l = this.wallLoss(src.x, src.y, src.z, cx, cy, pz, walls, src.band);
        if (l <= 3) vis.push({ cx, cy, d1: cd, loss: l });
      }
      // stable sort by distance (corners already in lexicographic order)
      vis.sort((a, b) => a.d1 - b.d1);
      corners.push(...vis.slice(0, this.s.max_corners));
    }
    return { walls, hybrid, reflectors, corners };
  }

  private pointPower(src: RadioSource, px: number, py: number, pz: number, rxFloor: number,
                     prep: ReturnType<PropagationEngine["prepare"]>): number {
    const dx = px - src.x, dy = py - src.y, dz = pz - src.z;
    const d2 = Math.hypot(dx, dy);
    if (d2 > this.s.max_range_m) return -200;
    const d3 = Math.sqrt(d2 * d2 + dz * dz);
    const band = src.band, f = src.centerMhz;
    const walls = prep.walls;
    const gain = this.antennaGain(src, dx, dy, dz, d2);
    const pl = this.distanceLoss(d3, f, band);
    const wl = this.wallLoss(src.x, src.y, src.z, px, py, pz, walls, band);
    const vl = this.scene.volumes.length ? this.volumeLoss(src.x, src.y, src.z, px, py, pz, d3, [src.floorIndex, rxFloor], band) : 0;
    const fl = this.floorLoss(src, rxFloor, px, py, pz, band);
    const pDirect = src.txDbm + gain - pl - wl - vl - fl;
    const fit = this.s.calibration?.[band];
    const correction = fit ? Math.max(-15, Math.min(15, fit.offset_db + fit.slope_db * Math.log10(Math.max(1,d3)/10))) : 0;
    if (!prep.hybrid) return pDirect + correction;

    let pDom = pDirect;
    if (this.s.diffraction && wl >= 6.0) {
      for (const c of prep.corners) {
        const vx1 = c.cx - src.x, vy1 = c.cy - src.y;
        const vx2 = px - c.cx, vy2 = py - c.cy;
        const d2c = Math.hypot(vx2, vy2);
        const cosang = (vx1 * vx2 + vy1 * vy2) / Math.max(c.d1 * d2c, 1e-9);
        const alpha = Math.acos(Math.min(1, Math.max(-1, cosang))) * DEG;
        const ldiff = Math.min(6 + 0.18 * alpha, 25);
        const l2 = c.d1 + d2c;
        const l3 = Math.sqrt(l2 * l2 + dz * dz);
        const g = this.antennaGain(src, vx1, vy1, dz, c.d1);
        const leg2 = this.wallLoss(c.cx, c.cy, pz, px, py, pz, walls, band, 0.05 / Math.max(d2c, 0.05));
        const p = src.txDbm + g - this.distanceLoss(l3, f, band) - c.loss - leg2 - ldiff;
        if (p > pDom) pDom = p;
      }
    }
    let total = lin(pDom);
    if (this.s.reflections) {
      for (const r of prep.reflectors) {
        const pd = (px - r.ax) * r.nx + (py - r.ay) * r.ny;
        if (Math.sign(pd) !== Math.sign(r.sd)) continue;
        const rdx = px - r.ix, rdy = py - r.iy;
        const denom = rdx * r.ey - rdy * r.ex;
        if (Math.abs(denom) <= 1e-12) continue;
        const fx = r.ax - r.ix, fy = r.ay - r.iy;
        const t = (fx * r.ey - fy * r.ex) / denom;
        const u = (fx * rdy - fy * rdx) / denom;
        if (!(t > 0 && t < 1 && u >= 0 && u <= 1)) continue;
        const zr = src.z + t * dz;
        if (zr < r.zlo || zr > r.zhi) continue;
        const rx = r.ix + t * rdx, ry = r.iy + t * rdy;
        const l2 = Math.hypot(rdx, rdy);
        const l3 = Math.sqrt(l2 * l2 + dz * dz);
        const g = this.antennaGain(src, rx - src.x, ry - src.y, dz, l2);
        const leg1 = this.wallLoss(src.x, src.y, src.z, rx, ry, zr, walls, band, 1e-6, r.w);
        const leg2 = this.wallLoss(rx, ry, zr, px, py, pz, walls, band, 0.02 / Math.max(Math.hypot(px - rx, py - ry), 0.02), r.w);
        total += lin(src.txDbm + g - this.distanceLoss(l3, f, band) - r.refl - leg1 - leg2);
      }
    }
    return db(total) + correction;
  }

  /** RSSI (dBm, 0 dBi reference receiver) at world-coordinate points on floor rxFloor. */
  rssiPoints(src: RadioSource, px: ArrayLike<number>, py: ArrayLike<number>, rxFloor: number,
             rxHeight: number | null = null, fidelity: "fast" | "full" = "full", out?: Float32Array,
             ox = 0, oy = 0): Float32Array {
    const pz = this.scene.rxZ(rxFloor, rxHeight);
    const prep = this.prepare(src, rxFloor, pz, fidelity);
    const res = out ?? new Float32Array(px.length);
    for (let i = 0; i < px.length; i++) res[i] = this.pointPower(src, px[i] + ox, py[i] + oy, pz, rxFloor, prep);
    return res;
  }

  pointRssi(src: RadioSource, floorId: string, x: number, y: number, rxHeight: number | null = null,
            fidelity: "fast" | "full" = "full"): number {
    const fi = this.scene.floorIndex.get(floorId)!;
    const info = this.scene.floorInfos[fi];
    return this.rssiPoints(src, [x + info.ox], [y + info.oy], fi, rxHeight, fidelity)[0];
  }

  gridRssi(src: RadioSource, grid: Grid, fidelity: "fast" | "full" = "full"): Float32Array {
    const fi = this.scene.floorIndex.get(grid.floorId)!;
    const info = this.scene.floorInfos[fi];
    return this.rssiPoints(src, grid.px, grid.py, fi, null, fidelity, undefined, info.ox, info.oy);
  }

  relevantSources(floorId: string, band?: Band | null): RadioSource[] {
    const fi = this.scene.floorIndex.get(floorId)!;
    const span = this.s.floor_bleed_floors;
    return this.scene.radioSources(band ?? null).filter((r) => Math.abs(r.floorIndex - fi) <= span);
  }
}

/** Hash of everything (besides the radio itself) that changes a radio's grid. */
export function sceneSignature(project: Project, floorIds?: string[]): string {
  const s = project.settings;
  const rfSettings = [s.calibration, s.model, s.environment, s.n1, s.n2, s.breakpoint_m, s.reflections, s.diffraction,
    s.max_reflectors, s.max_corners, s.reflector_max_loss_db, s.angle_dependent_wall_loss, s.rx_height_m, s.max_range_m];
  const floors = project.floors
    .filter((f) => !floorIds || floorIds.includes(f.id))
    .map((f) => [f.id, f.elevation_m, f.level, f.floor_height_m, f.slab_material_id, f.offset_x_m, f.offset_y_m,
      f.width_m, f.depth_m, f.walls, f.obstacles, f.openings]);
  return hashString(JSON.stringify([floors, rfSettings, project.materials, project.regulatory_domain,
    project.ap_overrides, project.floors.map((f) => [f.id, f.elevation_m, f.level])]));
}

export function hashString(s: string): string {
  let h1 = 0xdeadbeef ^ s.length, h2 = 0x41c6ce57 ^ s.length;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}
