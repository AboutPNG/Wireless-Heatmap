// Object snapping for drawing and editing walls and areas.
//
// Priority (first match wins): vertex → intersection → midpoint → edge (incl. a 45°-ray
// meeting an edge) → alignment with nearby vertices (x and/or y) → 45° angle from the
// previous point → free (rounded to 1 cm). Snapped points keep exact coordinates so
// shared corners stay identical, which is what lets connected walls move together.
import type { Floor, Pt } from "../types/project";

export type SnapKind = "vertex" | "intersection" | "midpoint" | "edge" | "align" | "ortho" | "free";

export interface Vert { p: Pt; owner: string; index: number }
export interface Seg { a: Pt; b: Pt; owner: string; ia: number; ib: number }
export interface SnapScene { verts: Vert[]; segs: Seg[] }
export interface SnapResult { p: Pt; kind: SnapKind; guides: [Pt, Pt][]; angleDeg?: number }

export interface SnapOptions {
  /** capture radius in metres (usually ~10 screen px / scale) */
  tol: number;
  /** previous point of the shape being drawn (enables 45° snapping and ray-to-edge) */
  prev?: Pt | null;
  ortho?: boolean;
  enabled?: boolean;
  /** vertices that must not be snapped to (e.g. the ones being dragged) */
  exclude?: (owner: string, index: number) => boolean;
  /** how far away (m) a vertex may be to provide an alignment guide */
  alignRadius?: number;
}

export const ownerKey = (kind: string, id: string) => `${kind}:${id}`;

export function addShape(scene: SnapScene, pts: Pt[], closed: boolean, owner: string) {
  pts.forEach((p, i) => scene.verts.push({ p, owner, index: i }));
  const n = pts.length;
  const segCount = closed ? n : n - 1;
  for (let i = 0; i < segCount; i++) {
    const j = (i + 1) % n;
    if (n > 1) scene.segs.push({ a: pts[i], b: pts[j], owner, ia: i, ib: j });
  }
}

export function buildSnapScene(floor: Floor): SnapScene {
  const scene: SnapScene = { verts: [], segs: [] };
  for (const w of floor.walls) addShape(scene, w.points, false, ownerKey("wall", w.id));
  for (const o of floor.obstacles) addShape(scene, o.polygon, true, ownerKey("obstacle", o.id));
  for (const o of floor.openings) addShape(scene, o.polygon, true, ownerKey("opening", o.id));
  for (const z of floor.zones) addShape(scene, z.polygon, true, ownerKey("zone", z.id));
  for (const r of floor.rooms) addShape(scene, r.polygon, true, ownerKey("room", r.id));
  for (const p of floor.paths) addShape(scene, p.points, false, ownerKey("path", p.id));
  return scene;
}

const d2 = (a: Pt, b: Pt) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const r2 = (p: Pt): Pt => [Math.round(p[0] * 100) / 100, Math.round(p[1] * 100) / 100];

export function projectOnSeg(p: Pt, a: Pt, b: Pt): { q: Pt; t: number } {
  const ex = b[0] - a[0], ey = b[1] - a[1];
  const l2 = ex * ex + ey * ey;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * ex + (p[1] - a[1]) * ey) / l2)) : 0;
  return { q: [a[0] + t * ex, a[1] + t * ey], t };
}

/** Intersection of segments ab and cd (null if parallel / not crossing). */
export function segIntersect(a: Pt, b: Pt, c: Pt, d: Pt): Pt | null {
  const rx = b[0] - a[0], ry = b[1] - a[1], sx = d[0] - c[0], sy = d[1] - c[1];
  const den = rx * sy - ry * sx;
  if (Math.abs(den) < 1e-12) return null;
  const t = ((c[0] - a[0]) * sy - (c[1] - a[1]) * sx) / den;
  const u = ((c[0] - a[0]) * ry - (c[1] - a[1]) * rx) / den;
  if (t < -1e-9 || t > 1 + 1e-9 || u < -1e-9 || u > 1 + 1e-9) return null;
  return [a[0] + t * rx, a[1] + t * ry];
}

/** Snap the direction prev→p to a multiple of 45° when within `tolDeg`. */
export function orthoDirection(prev: Pt, p: Pt, tolDeg = 7): { dir: Pt; angle: number } | null {
  const dx = p[0] - prev[0], dy = p[1] - prev[1];
  if (Math.hypot(dx, dy) < 1e-9) return null;
  const ang = Math.atan2(dy, dx);
  const snapped = Math.round(ang / (Math.PI / 4)) * (Math.PI / 4);
  if (Math.abs(ang - snapped) > (tolDeg * Math.PI) / 180) return null;
  return { dir: [Math.cos(snapped), Math.sin(snapped)], angle: snapped };
}

export function snapPoint(p: Pt, scene: SnapScene, o: SnapOptions): SnapResult {
  const r = snapRaw(p, scene, o);
  // strip floating-point noise (e.g. 13.900000000000002) without moving exact snaps
  r.p = [Math.round(r.p[0] * 1e6) / 1e6, Math.round(r.p[1] * 1e6) / 1e6];
  return r;
}

function snapRaw(p: Pt, scene: SnapScene, o: SnapOptions): SnapResult {
  const prev = o.prev ?? null;
  const angleOf = (q: Pt) => (prev ? (Math.atan2(q[1] - prev[1], q[0] - prev[0]) * 180) / Math.PI : undefined);
  if (o.enabled === false) {
    const q = r2(p);
    return { p: q, kind: "free", guides: [], angleDeg: angleOf(q) };
  }
  const tol = o.tol;
  const exV = (v: Vert) => !!o.exclude?.(v.owner, v.index);
  const exS = (s: Seg) => !!(o.exclude?.(s.owner, s.ia) || o.exclude?.(s.owner, s.ib));

  // 1. vertices
  let bestV: Vert | null = null, bd = tol;
  for (const v of scene.verts) {
    if (exV(v)) continue;
    const d = d2(v.p, p);
    if (d < bd) { bd = d; bestV = v; }
  }
  if (bestV) return { p: [bestV.p[0], bestV.p[1]], kind: "vertex", guides: [], angleDeg: angleOf(bestV.p) };

  // segments near the cursor
  const near: { s: Seg; q: Pt; d: number }[] = [];
  for (const s of scene.segs) {
    if (exS(s)) continue;
    const { q } = projectOnSeg(p, s.a, s.b);
    const d = d2(q, p);
    if (d < tol) near.push({ s, q, d });
  }
  near.sort((a, b) => a.d - b.d);

  // 2. intersections between nearby edges
  let bestI: Pt | null = null, bi = tol;
  const lim = Math.min(near.length, 12);
  for (let i = 0; i < lim; i++) for (let j = i + 1; j < lim; j++) {
    const x = segIntersect(near[i].s.a, near[i].s.b, near[j].s.a, near[j].s.b);
    if (x) { const d = d2(x, p); if (d < bi) { bi = d; bestI = x; } }
  }
  if (bestI) return { p: bestI, kind: "intersection", guides: [], angleDeg: angleOf(bestI) };

  // 3. midpoints (smaller radius so edges stay easy to hit)
  for (const n of near) {
    const m: Pt = [(n.s.a[0] + n.s.b[0]) / 2, (n.s.a[1] + n.s.b[1]) / 2];
    if (d2(m, p) < tol * 0.7) return { p: m, kind: "midpoint", guides: [], angleDeg: angleOf(m) };
  }

  const ortho = prev && o.ortho !== false ? orthoDirection(prev, p) : null;

  // 4. edges (if drawing at a 45° multiple, land where that ray meets the edge)
  if (near.length) {
    const { s, q } = near[0];
    if (ortho && prev) {
      const far: Pt = [prev[0] + ortho.dir[0] * 1e4, prev[1] + ortho.dir[1] * 1e4];
      const x = segIntersect(prev, far, s.a, s.b);
      if (x && d2(x, p) < tol * 1.5) return { p: x, kind: "edge", guides: [[prev, x]], angleDeg: angleOf(x) };
    }
    return { p: q, kind: "edge", guides: [], angleDeg: angleOf(q) };
  }

  // base point: free cursor, or projected onto the 45° ray
  let q: Pt = p;
  if (ortho && prev) {
    const t = (p[0] - prev[0]) * ortho.dir[0] + (p[1] - prev[1]) * ortho.dir[1];
    q = [prev[0] + ortho.dir[0] * t, prev[1] + ortho.dir[1] * t];
  }

  // 5. alignment with nearby vertices
  const radius = o.alignRadius ?? tol * 40;
  const axisLocked = ortho ? (Math.abs(ortho.dir[1]) < 1e-9 ? "y" : Math.abs(ortho.dir[0]) < 1e-9 ? "x" : "both") : null;
  let ax: Vert | null = null, ay: Vert | null = null, bx = tol, by = tol;
  for (const v of scene.verts) {
    if (exV(v) || d2(v.p, q) > radius) continue;
    if (prev && d2(v.p, prev) < 1e-9) continue; // aligning with the previous point is what 45° snapping already does
    const dx = Math.abs(v.p[0] - q[0]), dy = Math.abs(v.p[1] - q[1]);
    if (dx < bx && axisLocked !== "x" && axisLocked !== "both") { bx = dx; ax = v; }
    if (dy < by && axisLocked !== "y" && axisLocked !== "both") { by = dy; ay = v; }
  }
  if (ax || ay) {
    const r: Pt = [ax ? ax.p[0] : q[0], ay ? ay.p[1] : q[1]];
    const guides: [Pt, Pt][] = [];
    if (ax) guides.push([ax.p, r]);
    if (ay) guides.push([ay.p, r]);
    if (ortho && prev) guides.push([prev, r]);
    return { p: r, kind: "align", guides, angleDeg: angleOf(r) };
  }

  // 6. 45° from the previous point
  if (ortho && prev) {
    const r = r2(q);
    return { p: r, kind: "ortho", guides: [[prev, r]], angleDeg: (ortho.angle * 180) / Math.PI };
  }
  const r = r2(p);
  return { p: r, kind: "free", guides: [], angleDeg: angleOf(r) };
}

/** All (owner, index) vertices sitting on point p (within eps) – used to drag shared corners together. */
export function coincidentVertices(scene: SnapScene, p: Pt, eps = 0.005): { owner: string; index: number }[] {
  return scene.verts.filter((v) => d2(v.p, p) <= eps).map((v) => ({ owner: v.owner, index: v.index }));
}

/** Nearest edge of a shape to p: index of the segment start and the projected point. */
export function nearestEdge(pts: Pt[], closed: boolean, p: Pt): { edge: number; q: Pt; d: number } | null {
  let best: { edge: number; q: Pt; d: number } | null = null;
  const n = pts.length;
  const segs = closed ? n : n - 1;
  for (let i = 0; i < segs; i++) {
    const { q } = projectOnSeg(p, pts[i], pts[(i + 1) % n]);
    const d = d2(q, p);
    if (!best || d < best.d) best = { edge: i, q, d };
  }
  return best;
}
