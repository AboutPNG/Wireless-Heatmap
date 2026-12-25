import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Maximize, Grid2X2, Layers, Focus, Minus, Plus, Check, X } from "lucide-react";
import { ResolvedLibrary } from "../engine/library";
import { loadPlan } from "../lib/api";
import { newAp, nextApName, uid } from "../lib/factory";
import { arcThrough, centroid, dist, distToSeg, pointInPoly, polygonArea, round2 } from "../lib/geometry";
import { addShape, buildSnapScene, coincidentVertices, nearestEdge, ownerKey, snapPoint, type SnapResult, type SnapScene } from "../lib/snap";
import { fmtArea, fmtLen, niceStep, toUnits, UNIT_LABEL } from "../lib/units";
import { colorScale, formatValue, metricDef } from "../render/colormap";
import { HeatmapRenderer, type ViewTransform } from "../render/HeatmapGL";
import { currentFloor, useEditor, type EntityKind } from "../store/editor";
import { forceSimRecompute, useSim } from "../store/sim";
import type { Floor, Project, Pt } from "../types/project";

interface VRef { kind: EntityKind; id: string; index: number }
type Drag =
  | { kind: "pan"; sx: number; sy: number; ox: number; oy: number }
  | { kind: "move"; entity: EntityKind; id: string; start: Pt; orig: any; sx: number; sy: number; started: boolean }
  | { kind: "vertex"; entity: EntityKind; id: string; index: number; sx: number; sy: number; started: boolean; links: VRef[] }
  | { kind: "rect"; start: Pt; cur: Pt }
  | null;

export interface Hit { kind: EntityKind; id: string; vertex?: number; edge?: number; at?: Pt }

const POLY_TOOLS = new Set(["obstacle", "opening", "zone", "room"]);
const LINE_TOOLS = new Set(["wall", "path", "scale", "measure"]);
const SHAPE_KINDS = new Set<EntityKind>(["wall", "path", "room", "zone", "obstacle", "opening"]);
const isClosed = (k: EntityKind) => k === "room" || k === "zone" || k === "obstacle" || k === "opening";
const minPoints = (k: EntityKind) => (isClosed(k) ? 3 : 2);
const SNAP_PX = 10;

export function MapCanvas({ onScaleMeasured }: { onScaleMeasured: (distM: number) => void }) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const glRef = useRef<HTMLCanvasElement>(null);
  const ovRef = useRef<HTMLCanvasElement>(null);
  const renderer = useRef<HeatmapRenderer | null>(null);
  const [size, setSize] = useState({ w: 800, h: 600, dpr: 1, measured: false });
  const [view, setView] = useState<ViewTransform>({ scale: 10, ox: 40, oy: 40 });
  const viewRef = useRef(view);
  viewRef.current = view;
  if (import.meta.env.DEV) (window as any).__arubaplanView = { view, canvas: () => ovRef.current };
  const panels = useRef<[boolean, boolean]>([true, true]);
  const [draft, setDraft] = useState<Pt[]>([]);
  const [cursor, setCursor] = useState<Pt | null>(null);
  const [measure, setMeasure] = useState<[Pt, Pt] | null>(null);
  const drag = useRef<Drag>(null);
  const spaceDown = useRef(false);
  const [planReady, setPlanReady] = useState(0);
  const [snapInfo, setSnapInfo] = useState<SnapResult | null>(null);
  const [hover, setHover] = useState<Hit | null>(null);
  const error = useSim(s => s.error);
  const [software, setSoftware] = useState(false);
  const [isFallback2d, setIsFallback2d] = useState(false);

  const project = useEditor((s) => s.project)!;
  const floor = useEditor(currentFloor)!;
  const st = useEditor();
  const sim = useSim((s) => (s.floorId === floor?.id ? s.result : null));
  const lib = useMemo(() => new ResolvedLibrary(project), [project.materials, project.ap_overrides, project.client_overrides]);
  const bandSim = sim?.sims[st.band] ?? null;
  const snapScene = useMemo(() => (floor ? buildSnapScene(floor) : { verts: [], segs: [] }), [floor]);

  // ------------------------------------------------------------------ setup
  useEffect(() => {
    const canvas = glRef.current!;
    const fallback = (e: Event) => { e.preventDefault(); setSoftware(true); };
    canvas.addEventListener("webglcontextlost", fallback);
    try {
      renderer.current = new HeatmapRenderer(canvas, software);
      setIsFallback2d(!renderer.current.webgl);
    } catch {
      if (!software) setSoftware(true);
      else st.notify("error", "Canvas rendering is unavailable in this browser.");
    }
    const ro = new ResizeObserver(() => {
      const el = wrapRef.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      setSize({ w: Math.max(100, r.width), h: Math.max(100, r.height), dpr: window.devicePixelRatio || 1, measured: true });
    });
    ro.observe(wrapRef.current!);
    return () => {
      canvas.removeEventListener("webglcontextlost", fallback);
      ro.disconnect();
      renderer.current?.dispose();
      renderer.current = null;
    };
  }, [software]);

  const fit = useCallback(() => {
    if (!floor) return;
    const pad = 54;
    const fw = Math.max(1, floor.width_m), fd = Math.max(1, floor.depth_m);
    const raw = Math.min(Math.max(1, size.w - pad * 2) / fw, Math.max(1, size.h - pad * 2) / fd);
    const s = Math.min(400, Math.max(0.001, Number.isFinite(raw) ? raw : 10));
    setView({ scale: s, ox: (size.w - floor.width_m * s) / 2, oy: (size.h - floor.depth_m * s) / 2 });
  }, [floor?.id, floor?.width_m, floor?.depth_m, size.w, size.h]);

  const fitRef = useRef(fit);
  fitRef.current = fit;
  const previousSize = useRef(size);
  useEffect(() => {
    const old = previousSize.current;
    previousSize.current = size;
    if (!old.measured || !size.measured) return;
    setView(v => ({ ...v, ox: v.ox + (size.w - old.w) / 2, oy: v.oy + (size.h - old.h) / 2 }));
  }, [size]);
  useEffect(() => { fit(); }, [floor?.id, size.measured]);
  useEffect(() => {
    const locate = (e: Event) => {
      const [x, y] = (e as CustomEvent<Pt>).detail;
      const scale = Math.max(viewRef.current.scale, 24);
      setView({ scale, ox: size.w / 2 - x * scale, oy: size.h / 2 - y * scale });
    };
    window.addEventListener("planner:locate", locate);
    return () => window.removeEventListener("planner:locate", locate);
  }, [size]);
  const focusMode = () => {
    if (st.showFloors || st.showInspector) {
      panels.current = [st.showFloors, st.showInspector];
      useEditor.setState({ showFloors: false, showInspector: false });
    } else useEditor.setState({ showFloors: panels.current[0], showInspector: panels.current[1] });
  };
  useEffect(() => {
    // run after React has re-rendered with the new floor extent
    const h = () => requestAnimationFrame(() => requestAnimationFrame(() => fitRef.current()));
    window.addEventListener("arubaplan:fit", h);
    return () => window.removeEventListener("arubaplan:fit", h);
  }, []);

  // floor plan image
  useEffect(() => {
    const r = renderer.current;
    if (!r || !floor) return;
    if (!floor.image?.asset_id) {
      r.setPlan(null, 0, 0);
      setPlanReady((n) => n + 1);
      return;
    }
    let cancelled = false;
    r.setPlan(null, 0, 0);
    setPlanReady(n => n + 1);
    loadPlan(floor.image.asset_id).then((img) => {
      if (cancelled) return;
      r.setPlan(img, floor.image!.width_px * floor.scale_m_per_px, floor.image!.height_px * floor.scale_m_per_px);
      setPlanReady((n) => n + 1);
    }).catch(() => { if (!cancelled) st.notify("error", "Could not load floor plan image"); });
    return () => { cancelled = true; };
  }, [floor?.image?.asset_id, floor?.scale_m_per_px, floor?.id, software]);

  // heat layer
  useEffect(() => {
    const r = renderer.current;
    if (!r) return;
    if (!bandSim) { r.setHeat(null); return; }
    r.setHeat({ values: bandSim.metrics[st.metric as keyof typeof bandSim.metrics] ?? bandSim.metrics.rssi, mask: bandSim.mask,
      nx: bandSim.grid.nx, ny: bandSim.grid.ny, res: bandSim.grid.res, metric: colorScale(st.metric, st.view.continuousRssi) });
  }, [bandSim, st.metric, st.view.continuousRssi, software]);

  // ------------------------------------------------------------------ draw
  useEffect(() => {
    const gl = glRef.current!;
    const W = Math.round(size.w * size.dpr), H = Math.round(size.h * size.dpr);
    if (gl.width !== W || gl.height !== H) { gl.width = W; gl.height = H; }
    const dv = { scale: view.scale * size.dpr, ox: view.ox * size.dpr, oy: view.oy * size.dpr };
    renderer.current?.draw({ view: dv, planOpacity: st.view.planOpacity, heatOpacity: st.view.heatOpacity, smooth: st.view.smooth,
      contours: st.view.contours, grayscalePlan: st.view.grayscalePlan, showHeat: st.view.showHeat && !!bandSim,
      outsideAlpha: st.view.outsideAlpha });
  }, [size, view, st.view.planOpacity, st.view.heatOpacity, st.view.smooth, st.view.contours, st.view.grayscalePlan,
    st.view.showHeat, st.view.outsideAlpha, bandSim, st.metric, st.view.continuousRssi, planReady, software]);

  useEffect(() => {
    const ov = ovRef.current!;
    const W = Math.round(size.w * size.dpr), H = Math.round(size.h * size.dpr);
    if (ov.width !== W || ov.height !== H) { ov.width = W; ov.height = H; }
    const ctx = ov.getContext("2d")!;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, W, H);
    ctx.scale(size.dpr, size.dpr);
    drawOverlay(ctx, { project, floor, view, size, st, draft, cursor, measure, lib, snapInfo, hover, dragging: !!drag.current });
  }, [project, floor, view, size, st.view, st.selection, st.inspect, st.roamResult, st.band, st.tool, st.toolOpts, draft, cursor, measure, lib, snapInfo, hover]);

  // ------------------------------------------------------------------ helpers
  const toWorld = (e: { clientX: number; clientY: number }): Pt => {
    const r = ovRef.current!.getBoundingClientRect();
    return [(e.clientX - r.left - view.ox) / view.scale, (e.clientY - r.top - view.oy) / view.scale];
  };

  /** Snap a point to the floor's geometry (and the shape being drawn). Alt bypasses snapping. */
  const snapAt = (p: Pt, prev: Pt | null, mods: { shiftKey: boolean; altKey: boolean },
                  exclude?: (owner: string, index: number) => boolean): SnapResult => {
    let scene: SnapScene = snapScene;
    if (draft.length >= 2) {
      scene = { verts: [...snapScene.verts], segs: [...snapScene.segs] };
      addShape(scene, draft, false, "draft:");
    } else if (draft.length === 1) {
      scene = { verts: [...snapScene.verts, { p: draft[0], owner: "draft:", index: 0 }], segs: snapScene.segs };
    }
    return snapPoint(p, scene, { tol: SNAP_PX / view.scale, prev, ortho: st.toolOpts.orthoSnap !== mods.shiftKey,
      enabled: st.toolOpts.snap && !mods.altKey, exclude });
  };
  const snap = (p: Pt, prev: Pt | null, e: { shiftKey: boolean; altKey: boolean }): Pt => snapAt(p, prev, e).p;

  /** Shared corners: every vertex of another wall/area that sits on the same point. */
  const linksFor = (kind: EntityKind, id: string, index: number): VRef[] => {
    const pts = entityPoints(floor, kind, id);
    if (!pts) return [];
    const self = ownerKey(kind, id);
    // walls stay connected to walls, areas to areas (snapping still works across both)
    const group = (k: string) => (k === "wall" ? "wall" : k === "path" ? "path" : "area");
    return coincidentVertices(snapScene, pts[index])
      .filter((v) => !(v.owner === self && v.index === index))
      .map((v) => { const [k, ...rest] = v.owner.split(":"); return { kind: k as EntityKind, id: rest.join(":"), index: v.index }; })
      .filter((v) => group(v.kind) === group(kind));
  };

  const removeVertex = (kind: EntityKind, id: string, index: number) => {
    const pts = entityPoints(floor, kind, id);
    if (!pts) return;
    if (pts.length <= minPoints(kind)) {
      st.notify("info", `A ${isClosed(kind) ? "area needs at least 3" : "line needs at least 2"} points – delete the object instead.`);
      return;
    }
    st.mutateFloor((f) => {
      const q = entityPoints(f, kind, id);
      if (q) q.splice(index, 1);
      if (kind === "wall") { const w = f.walls.find((x) => x.id === id); if (w) w.arc = null; }
    });
  };

  const hitTest = (p: Pt): Hit | null => {
    const tol = 8 / view.scale;
    const sel = st.selection;
    // vertices, then edges, of the selected polyline/polygon first
    if (sel && SHAPE_KINDS.has(sel.kind)) {
      const pts = entityPoints(floor, sel.kind, sel.id);
      if (pts) {
        let bi = -1, bd = tol;
        for (let i = 0; i < pts.length; i++) { const d = dist(pts[i], p); if (d < bd) { bd = d; bi = i; } }
        if (bi >= 0) return { ...sel, vertex: bi };
        for (const a of [...floor.aps].reverse()) if (st.view.showAps && dist([a.x, a.y], p) < 11 / view.scale) return { kind: "ap", id: a.id };
        const ne = nearestEdge(pts, isClosed(sel.kind), p);
        if (ne && ne.d < tol) return { ...sel, edge: ne.edge, at: round2(ne.q) };
      }
    }
    for (const a of [...floor.aps].reverse()) if (st.view.showAps && dist([a.x, a.y], p) < 11 / view.scale) return { kind: "ap", id: a.id };
    for (const c of floor.clients) if (st.view.showClients && dist([c.x, c.y], p) < 6 / view.scale) return { kind: "client", id: c.id };
    if (st.view.showPaths) for (const path of floor.paths) for (let i = 0; i < path.points.length - 1; i++) if (distToSeg(p, path.points[i], path.points[i + 1]) < tol) return { kind: "path", id: path.id };
    if (st.view.showWalls) for (const w of floor.walls) for (let i = 0; i < w.points.length - 1; i++) if (distToSeg(p, w.points[i], w.points[i + 1]) < tol) return { kind: "wall", id: w.id };
    const polys: { kind: EntityKind; id: string; area: number }[] = [];
    for (const o of floor.obstacles) if (pointInPoly(p, o.polygon)) polys.push({ kind: "obstacle", id: o.id, area: polygonArea(o.polygon) });
    if (st.view.showZones) for (const o of floor.openings) if (pointInPoly(p, o.polygon)) polys.push({ kind: "opening", id: o.id, area: polygonArea(o.polygon) });
    if (st.view.showRooms) for (const r of floor.rooms) if (pointInPoly(p, r.polygon)) polys.push({ kind: "room", id: r.id, area: polygonArea(r.polygon) });
    if (st.view.showZones) for (const z of floor.zones) if (pointInPoly(p, z.polygon)) polys.push({ kind: "zone", id: z.id, area: polygonArea(z.polygon) * 1.01 });
    polys.sort((a, b) => a.area - b.area);
    return polys[0] ?? null;
  };

  const finishDraft = (pts: Pt[]) => {
    const tool = st.tool;
    pts = pts.filter((p, i) => !i || dist(p, pts[i - 1]) > 0.001);
    setDraft([]);
    if (tool === "wall" && pts.length >= 2) {
      const id = uid("w_");
      st.mutateFloor((f) => { f.walls.push({ id, points: pts, material_id: st.toolOpts.materialId, layers: [], bottom_m: 0, top_m: null }); });
      st.select({ kind: "wall", id });
    } else if (tool === "path" && pts.length >= 2) {
      const id = uid("p_");
      st.mutateFloor((f) => { f.paths.push({ id, name: `Walk path ${f.paths.length + 1}`, points: pts, client_type_id: "phone_flagship", speed_mps: 1.2 }); });
      st.select({ kind: "path", id });
    } else if (POLY_TOOLS.has(tool) && pts.length >= 3) addPolygon(pts);
  };

  const addPolygon = (poly: Pt[]) => {
    const tool = st.tool;
    const id = uid("x_");
    st.mutateFloor((f) => {
      if (tool === "room") f.rooms.push({ id, name: `Room ${f.rooms.length + 1}`, polygon: poly, people: 30, devices_per_person: 2,
        client_mix: { laptop_ax211: 0.5, phone_flagship: 0.4, iot_1x1: 0.1 }, app_profile: "web", active_ratio: 0.5, profile: null });
      if (tool === "zone") f.zones.push({ id, name: st.toolOpts.zoneKind === "coverage" ? "Coverage area" : st.toolOpts.zoneKind === "exclusion" ? "Excluded area" : "No-AP area",
        kind: st.toolOpts.zoneKind, polygon: poly, profile: null });
      if (tool === "obstacle") f.obstacles.push({ id, name: lib.material(st.toolOpts.materialId).name, polygon: poly, material_id: st.toolOpts.materialId,
        mode: lib.material(st.toolOpts.materialId).per_meter ? "volume" : st.toolOpts.obstacleMode, bottom_m: 0, top_m: null });
      if (tool === "opening") f.openings.push({ id, name: "Atrium / stairwell", polygon: poly });
    });
    st.select({ kind: tool as EntityKind, id });
  };

  // ------------------------------------------------------------------ events
  const onPointerDown = (e: React.PointerEvent) => {
    try { (e.target as Element).setPointerCapture(e.pointerId); } catch { /* pointer already released */ }
    const p = toWorld(e);
    if (e.button === 1 || st.tool === "pan" || spaceDown.current) {
      drag.current = { kind: "pan", sx: e.clientX, sy: e.clientY, ox: view.ox, oy: view.oy };
      return;
    }
    if (e.button === 2) {
      if (draft.length) finishDraft(draft);
      return;
    }
    const tool = st.tool;
    if (tool === "select") {
      const hit = hitTest(p);
      if (hit && hit.vertex !== undefined) {
        if (e.altKey) { removeVertex(hit.kind, hit.id, hit.vertex); return; }
        // shared corners move together unless Ctrl/⌘ is held at the start of the drag
        const links = e.ctrlKey || e.metaKey ? [] : linksFor(hit.kind, hit.id, hit.vertex);
        drag.current = { kind: "vertex", entity: hit.kind, id: hit.id, index: hit.vertex, sx: e.clientX, sy: e.clientY, started: false, links };
        return;
      }
      if (hit && hit.edge !== undefined && hit.at) {
        // click on the outline of the selected shape: insert a vertex there and drag it straight away
        const at = hit.at, index = hit.edge + 1, kind = hit.kind, id = hit.id;
        st.beginTransient();
        st.mutateFloor((f) => {
          const pts = entityPoints(f, kind, id);
          if (pts) pts.splice(index, 0, at);
          if (kind === "wall") { const w = f.walls.find((x) => x.id === id); if (w) w.arc = null; }
        }, { transient: true });
        drag.current = { kind: "vertex", entity: kind, id, index, sx: e.clientX, sy: e.clientY, started: true, links: [] };
        setHover({ kind, id, vertex: index });
        return;
      }
      if (hit) {
        st.select({ kind: hit.kind, id: hit.id });
        const ent = findEntity(floor, hit.kind, hit.id);
        if (ent && !(hit.kind === "ap" && (ent as any).locked)) {
          drag.current = { kind: "move", entity: hit.kind, id: hit.id, start: p, orig: structuredClone(ent), sx: e.clientX, sy: e.clientY, started: false };
        }
      } else {
        st.select(null);
        drag.current = { kind: "pan", sx: e.clientX, sy: e.clientY, ox: view.ox, oy: view.oy };
      }
      return;
    }
    if (tool === "ap") {
      if (!mountable(floor, p)) {
        st.notify("info", "Place the AP on the floor, outside exclusion and No-AP zones.");
        return;
      }
      if (!st.view.showAps) st.setView({ showAps: true });
      const ap = newAp(lib, st.toolOpts.apModelId, round2(p)[0], round2(p)[1], nextApName(project, floor), project.regulatory_domain);
      st.mutateFloor((f) => { f.aps.push(ap); });
      st.select({ kind: "ap", id: ap.id });
      return;
    }
    if (tool === "client") {
      const id = uid("c_");
      st.mutateFloor((f) => { f.clients.push({ id, type_id: st.toolOpts.clientTypeId, x: round2(p)[0], y: round2(p)[1] }); });
      return;
    }
    if (tool === "inspect" || tool === "survey") {
      useEditor.setState({ inspect: p, showInspector: true });
      return;
    }
    if (POLY_TOOLS.has(tool) && st.toolOpts.shape === "rect") {
      drag.current = { kind: "rect", start: snap(p, null, e), cur: p };
      return;
    }
    if (tool === "arc") {
      const q = snap(p, draft[draft.length - 1] ?? null, e);
      const next = [...draft, q];
      if (next.length === 3) {
        const arc = arcThrough(next[0], next[1], next[2]);
        setDraft([]);
        if (arc) {
          const id = uid("w_");
          st.mutateFloor((f) => { f.walls.push({ id, points: arc.points.map(round2), material_id: st.toolOpts.materialId, layers: [], bottom_m: 0, top_m: null, arc: arc.arc }); });
          st.select({ kind: "wall", id });
        } else {
          st.notify("info", "Those three points are nearly collinear – draw a straight wall instead.");
        }
      } else setDraft(next);
      return;
    }
    if (LINE_TOOLS.has(tool) || POLY_TOOLS.has(tool)) {
      const q = snap(p, draft[draft.length - 1] ?? null, e);
      if ((tool === "scale" || tool === "measure") && draft.length === 1) {
        setDraft([]);
        if (tool === "measure") setMeasure([draft[0], q]);
        else onScaleMeasured(dist(draft[0], q));
        return;
      }
      if (e.detail >= 2 && draft.length >= (POLY_TOOLS.has(tool) ? 3 : 2)) {
        finishDraft(draft);
        return;
      }
      if (POLY_TOOLS.has(tool) && draft.length >= 3 && dist(q, draft[0]) < SNAP_PX / view.scale) {
        finishDraft(draft);
        return;
      }
      setDraft([...draft, q]);
    }
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const p = toWorld(e);
    setCursor(p);
    const d = drag.current;
    const tool = st.tool;
    if (!d) {
      if (tool === "select") {
        const h = hitTest(p);
        setHover((old) => (sameHit(old, h) ? old : h));
        if (snapInfo) setSnapInfo(null);
      } else if (LINE_TOOLS.has(tool) || POLY_TOOLS.has(tool) || tool === "arc") {
        setSnapInfo(snapAt(p, draft[draft.length - 1] ?? null, e));
      } else if (snapInfo) setSnapInfo(null);
      return;
    }
    if (d.kind === "pan") {
      setView((v) => ({ ...v, ox: d.ox + e.clientX - d.sx, oy: d.oy + e.clientY - d.sy }));
      return;
    }
    if (d.kind === "rect") {
      const r = snapAt(p, null, e);
      setSnapInfo(r);
      d.cur = r.p;
      setDraft([d.start, [d.cur[0], d.start[1]], d.cur, [d.start[0], d.cur[1]]]);
      return;
    }
    if (!d.started) {
      if (Math.hypot(e.clientX - d.sx, e.clientY - d.sy) < 3) return;
      d.started = true;
      st.beginTransient();
    }
    if (d.kind === "move") {
      let dx = p[0] - d.start[0], dy = p[1] - d.start[1];
      // walls and areas: snap the moved shape's corners onto other shapes' corners
      const origPts: Pt[] | null = d.orig.points ?? d.orig.polygon ?? null;
      if (origPts && st.toolOpts.snap && !e.altKey) {
        const self = ownerKey(d.entity, d.id), tol = SNAP_PX / view.scale;
        let best: [number, number] | null = null, bd = tol;
        for (const op of origPts) {
          const m: Pt = [op[0] + dx, op[1] + dy];
          for (const v of snapScene.verts) {
            if (v.owner === self) continue;
            const dd = dist(v.p, m);
            if (dd < bd) { bd = dd; best = [v.p[0] - m[0], v.p[1] - m[1]]; }
          }
        }
        if (best) { dx += best[0]; dy += best[1]; }
        setSnapInfo(best ? { p: [origPts[0][0] + dx, origPts[0][1] + dy], kind: "vertex", guides: [] } : null);
      }
      st.mutateFloor((f) => translateEntity(f, d.entity, d.id, d.orig, dx, dy), { transient: true });
    } else if (d.kind === "vertex") {
      const moving = new Set([ownerKey(d.entity, d.id) + "#" + d.index, ...d.links.map((l) => ownerKey(l.kind, l.id) + "#" + l.index)]);
      const r = snapAt(p, null, e, (owner, index) => moving.has(owner + "#" + index));
      setSnapInfo(r);
      const q = r.p;
      st.mutateFloor((f) => {
        for (const v of [{ kind: d.entity, id: d.id, index: d.index }, ...d.links]) {
          const pts = entityPoints(f, v.kind, v.id);
          if (pts && pts[v.index]) pts[v.index] = q;
          if (v.kind === "wall") { const w = f.walls.find((x) => x.id === v.id); if (w) w.arc = null; }
        }
      }, { transient: true });
    }
  };

  const onPointerUp = () => {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    if (d.kind === "rect") {
      const [a, b] = [d.start, d.cur];
      if (Math.abs(a[0] - b[0]) > 0.2 && Math.abs(a[1] - b[1]) > 0.2) addPolygon([a, [b[0], a[1]], b, [a[0], b[1]]]);
      setDraft([]);
    }
    if ((d.kind === "move" || d.kind === "vertex") && d.started) st.endTransient();
    setSnapInfo(null);
  };

  const onDoubleClick = (e: React.MouseEvent) => {
    if (draft.length >= 2) { finishDraft(draft); return; }
    if (st.tool === "select") {
      const h = hitTest(toWorld(e));
      if (h && h.vertex !== undefined) removeVertex(h.kind, h.id, h.vertex);
    }
  };

  const onWheel = (e: React.WheelEvent) => {
    const r = ovRef.current!.getBoundingClientRect();
    const sx = e.clientX - r.left, sy = e.clientY - r.top;
    const k = Math.exp(-e.deltaY * 0.0015);
    setView((v) => {
      const scale = Math.min(400, Math.max(0.001, v.scale * k));
      const f = scale / v.scale;
      return { scale, ox: sx - (sx - v.ox) * f, oy: sy - (sy - v.oy) * f };
    });
  };

  useEffect(() => {
    const cancelActiveDrag = () => {
      const d = drag.current;
      drag.current = null;
      if (d && (d.kind === "move" || d.kind === "vertex") && d.started) useEditor.getState().endTransient();
      setSnapInfo(null);
    };
    const down = (e: KeyboardEvent) => {
      if (document.querySelector('[role="dialog"]')) return;
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.code === "Space" && (tag !== "BUTTON" || (e.target as HTMLElement).matches(".tool"))) { e.preventDefault(); spaceDown.current = true; }
      const ed = useEditor.getState();
      if (e.key === "Escape") { cancelActiveDrag(); setDraft([]); setMeasure(null); ed.set("inspect", null); if (!draft.length) { ed.set("tool", "select"); ed.select(null); } }
      if (!e.ctrlKey && !e.metaKey && !e.altKey) {
        if (e.key.toLowerCase() === "f") fit();
        if (e.key.toLowerCase() === "z" && !e.repeat) focusMode();
        if (e.key.toLowerCase() === "g" && !e.repeat) ed.setView({ showGrid: !ed.view.showGrid });
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "d" && ed.selection) {
        e.preventDefault();
        duplicateSelection();
      }
      if (e.key === "Enter" && draft.length) finishDraft(draft);
      if (e.key === "Backspace" && draft.length) {
        e.preventDefault();
        setDraft(draft.slice(0, -1));
        return;
      }
      if ((e.key === "Delete" || e.key === "Backspace") && ed.selection) {
        e.preventDefault();
        const sel = ed.selection;
        if (sel.kind === "ap" && floor.aps.find(a => a.id === sel.id)?.locked) {
          ed.notify("info", "Unlock the AP to delete it.");
          return;
        }
        ed.mutateFloor((f) => removeEntity(f, sel.kind, sel.id));
        ed.select(null);
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") { e.preventDefault(); e.shiftKey ? ed.redo() : ed.undo(); }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") { e.preventDefault(); ed.redo(); }
      if (ed.selection?.kind === "ap" && e.key.toLowerCase() === "r" && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const id = ed.selection.id;
        ed.mutateFloor((f) => { const a = f.aps.find((x) => x.id === id); if (a && !a.locked) a.azimuth_deg = (a.azimuth_deg + (e.shiftKey ? -15 : 15) + 360) % 360; });
      }
      const nudge = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
      if (nudge && ed.selection) {
        e.preventDefault();
        const sel = ed.selection, step = e.shiftKey ? 1 : 0.1;
        ed.mutateFloor((f) => {
          const ent = findEntity(f, sel.kind, sel.id);
          if (ent && !(sel.kind === "ap" && ent.locked)) translateEntity(f, sel.kind, sel.id, structuredClone(ent), nudge[0] * step, nudge[1] * step);
        });
      }
      const shortcuts: Record<string, any> = { v: "select", h: "pan", w: "wall", a: "ap", i: "inspect", m: "measure", o: "room" };
      const k = e.key.toLowerCase();
      if (!e.ctrlKey && !e.metaKey && !e.altKey && shortcuts[k]) {
        ed.set("tool", shortcuts[k]);
        setDraft([]);
      }
    };
    const up = (e: KeyboardEvent) => { if (e.code === "Space") spaceDown.current = false; };
    const blur = () => { spaceDown.current = false; cancelActiveDrag(); };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", blur);
    return () => { window.removeEventListener("keydown", down); window.removeEventListener("keyup", up); window.removeEventListener("blur", blur); };
  });

  useEffect(() => { setDraft([]); setSnapInfo(null); setHover(null); setMeasure(null); }, [st.tool, floor?.id]);

  // ------------------------------------------------------------------ hover readout
  let readout = "";
  if (cursor && bandSim) {
    const g = bandSim.grid;
    if (cursor[0] >= 0 && cursor[1] >= 0 && cursor[0] < g.nx * g.res && cursor[1] < g.ny * g.res) {
      const i = bandSim.cellIndex(cursor[0], cursor[1]);
      const v = (bandSim.metrics as any)[st.metric][i];
      const srv = bandSim.sources[bandSim.best[i]];
      readout = `${metricDef(st.metric).label}: ${formatValue(st.metric, v)}${srv ? ` · serving ${srv.apName} ch${srv.channel}` : ""}`;
    }
  }
  const cursorText = cursor ? `x ${toUnits(cursor[0], project.units).toFixed(1)} y ${toUnits(cursor[1], project.units).toFixed(1)} ${UNIT_LABEL[project.units]}` : "";
  const toolHint = TOOL_HINTS[st.tool] ?? "";

  return (
    <div ref={wrapRef} className="map-wrap" onContextMenu={(e) => e.preventDefault()} data-plan={planReady}>
      {floor && <div className="plan-paper" style={{ left: view.ox, top: view.oy, width: floor.width_m * view.scale, height: floor.depth_m * view.scale }} />}
      <canvas key={String(software)} ref={glRef} className="map-layer" style={{ width: size.w, height: size.h }} />
      <canvas ref={ovRef} className="map-layer" style={{ width: size.w, height: size.h, cursor: cursorFor(st.tool, hover, !!drag.current) }}
        onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp} onWheel={onWheel}
        onPointerLeave={() => { setCursor(null); setSnapInfo(null); setHover(null); }}
        onDoubleClick={onDoubleClick} />
      {draft.length > 0 && drag.current?.kind !== "rect" && <div className="draft-actions">
        <button className="primary" disabled={draft.length < (POLY_TOOLS.has(st.tool) ? 3 : 2) || st.tool === "arc"} onClick={() => finishDraft(draft)}><Check size={14}/> Finish</button>
        <button onClick={() => setDraft(draft.slice(0, -1))}>Undo point</button>
        <button onClick={() => setDraft([])}><X size={14}/> Cancel</button>
      </div>}
      <div className="map-hud">
        {cursorText && <span>{cursorText}</span>}
        {readout && <span className="hud-value">{readout}</span>}
        {st.tool !== "select" && toolHint && <span className="hud-hint">{toolHint}</span>}
      </div>
      <div className="map-zoom">
        <button title="Zoom in" onClick={() => setView((v) => { const scale = Math.min(400, v.scale * 1.25); const f = scale / v.scale; return { scale, ox: size.w / 2 - (size.w / 2 - v.ox) * f, oy: size.h / 2 - (size.h / 2 - v.oy) * f }; })}><Plus size={16}/></button>
        <button title="Zoom out" onClick={() => setView((v) => { const scale = Math.max(0.001, v.scale / 1.25); const f = scale / v.scale; return { scale, ox: size.w / 2 - (size.w / 2 - v.ox) * f, oy: size.h / 2 - (size.h / 2 - v.oy) * f }; })}><Minus size={16}/></button>
        <button title="Fit floor" onClick={fit}><Maximize size={15}/></button>
        <button title="Focus mode (Z)" aria-pressed={!st.showFloors && !st.showInspector} onClick={focusMode}><Focus size={16}/></button>
        <button title="Toggle heatmap" aria-pressed={st.view.showHeat} onClick={() => st.setView({ showHeat: !st.view.showHeat })}><Layers size={16}/></button>
        <button title="Grid (G)" aria-pressed={st.view.showGrid} onClick={() => st.setView({ showGrid: !st.view.showGrid })}><Grid2X2 size={16}/></button>
      </div>
      {error ? <div className="map-badge failure" role="alert">{error} <button onClick={forceSimRecompute}>Retry heatmap</button></div>
        : st.view.showHeat && bandSim && !bandSim.sources.length ? <div className="map-badge">No active {st.band} GHz radios</div>
        : bandSim && bandSim.grid.res > project.settings.grid_resolution_m ? <div className="map-badge">Adaptive grid · {bandSim.grid.res} m</div> : null}
      {isFallback2d && <span className="software-badge">Canvas 2D</span>}
    </div>
  );
}

const TOOL_HINTS: Record<string, string> = {
  wall: "Click to add points · double-click / Enter / right-click to finish · Backspace removes the last point · Shift toggles 45° · Alt disables snapping",
  arc: "Click start, a point on the curve, then the end",
  scale: "Click both ends of a known dimension",
  measure: "Click two points",
  room: "Drag a rectangle, or click corners in polygon mode (click the first point to close) · snaps to walls and other areas",
  zone: "Drag a rectangle, or click corners in polygon mode · snaps to walls and other areas",
  obstacle: "Drag a rectangle, or click corners in polygon mode · snaps to walls and other areas",
  opening: "Outline an atrium / stairwell (floor slab opening)",
  ap: "Click to place an access point",
  client: "Click to place a virtual client",
  path: "Click to draw a walking path, double-click to finish",
  survey: "Click a survey location and record the measured RSSI in the Survey panel",
  inspect: "Click anywhere for an exact point analysis",
  select: "Click a shape's outline to add a point · drag points (shared corners move together, Ctrl detaches) · double-click or Alt+click a point to remove it · Del deletes · Space+drag pans",
};

function cursorFor(tool: string, hover: Hit | null, dragging: boolean) {
  if (tool === "pan") return dragging ? "grabbing" : "grab";
  if (tool === "select") {
    if (hover?.vertex !== undefined) return dragging ? "grabbing" : "grab";
    if (hover?.edge !== undefined) return "copy";
    if (hover) return "move";
    return "default";
  }
  return "crosshair";
}

function sameHit(a: Hit | null, b: Hit | null) {
  if (!a || !b) return a === b;
  return a.kind === b.kind && a.id === b.id && a.vertex === b.vertex && a.edge === b.edge &&
    (a.at?.[0] ?? 0) === (b.at?.[0] ?? 0) && (a.at?.[1] ?? 0) === (b.at?.[1] ?? 0);
}

// ---------------------------------------------------------------------- entity helpers
function listFor(f: Floor, kind: EntityKind): any[] {
  return { ap: f.aps, wall: f.walls, room: f.rooms, zone: f.zones, obstacle: f.obstacles, opening: f.openings, client: f.clients, path: f.paths }[kind];
}
export function findEntity(f: Floor, kind: EntityKind, id: string) {
  return listFor(f, kind).find((x) => x.id === id);
}
function entityPoints(f: Floor, kind: EntityKind, id: string): Pt[] | null {
  const e = findEntity(f, kind, id);
  if (!e) return null;
  if (kind === "wall" || kind === "path") return e.points;
  if (kind === "room" || kind === "zone" || kind === "obstacle" || kind === "opening") return e.polygon;
  return null;
}
function mountable(f: Floor, p: Pt) {
  return p[0] >= 0 && p[1] >= 0 && p[0] <= f.width_m && p[1] <= f.depth_m &&
    !f.zones.some(z => z.kind !== "coverage" && pointInPoly(p, z.polygon));
}

function translateEntity(f: Floor, kind: EntityKind, id: string, orig: any, dx: number, dy: number) {
  const e = findEntity(f, kind, id);
  if (!e) return;
  const mv = (p: Pt): Pt => [Math.round((p[0] + dx) * 100) / 100, Math.round((p[1] + dy) * 100) / 100];
  if (kind === "ap" || kind === "client") {
    const target = mv([orig.x, orig.y]);
    if (kind === "ap" && !mountable(f, target)) return;
    [e.x, e.y] = target;
  }
  else if (kind === "wall" || kind === "path") {
    e.points = orig.points.map(mv);
    if (kind === "wall" && orig.arc) e.arc = { ...orig.arc, cx: orig.arc.cx + dx, cy: orig.arc.cy + dy };
  } else e.polygon = orig.polygon.map(mv);
}
export function duplicateSelection() {
  const st = useEditor.getState();
  const sel = st.selection, floor = currentFloor(st);
  if (!sel || !floor || !st.project) return;
  const source = findEntity(floor, sel.kind, sel.id);
  if (!source) return;
  const copy = structuredClone(source);
  copy.id = uid(sel.kind + "_");
  let offset: Pt = [1, 1];
  if (sel.kind === "ap") {
    const candidate = [[1, 1], [-1, 1], [1, -1], [-1, -1], [0.5, 0], [-0.5, 0]].find(([x, y]) =>
      mountable(floor, [source.x + x, source.y + y]) &&
      !floor.aps.some(ap => Math.hypot(ap.x - source.x - x, ap.y - source.y - y) < 0.4));
    if (!candidate) { st.notify("info", "No open space nearby to duplicate this AP."); return; }
    offset = [candidate[0], candidate[1]];
    copy.name = nextApName(st.project, floor);
    copy.locked = false;
  } else if (copy.name) copy.name += " copy";
  st.mutateFloor(f => {
    listFor(f, sel.kind).push(copy);
    translateEntity(f, sel.kind, copy.id, source, ...offset);
  });
  useEditor.setState({ selection: { kind: sel.kind, id: copy.id }, tool: "select" });
}

export function removeEntity(f: Floor, kind: EntityKind, id: string) {
  const key = { ap: "aps", wall: "walls", room: "rooms", zone: "zones", obstacle: "obstacles", opening: "openings", client: "clients", path: "paths" }[kind] as keyof Floor;
  (f as any)[key] = (f as any)[key].filter((x: any) => x.id !== id);
}

// ---------------------------------------------------------------------- overlay drawing
interface OverlayCtx {
  project: Project; floor: Floor; view: ViewTransform; size: { w: number; h: number };
  st: ReturnType<typeof useEditor.getState>; draft: Pt[]; cursor: Pt | null; measure: [Pt, Pt] | null; lib: ResolvedLibrary;
  snapInfo: SnapResult | null; hover: Hit | null; dragging: boolean;
}

function drawOverlay(ctx: CanvasRenderingContext2D, o: OverlayCtx) {
  const { floor, view, st, lib, project } = o;
  const S = (p: Pt): [number, number] => [p[0] * view.scale + view.ox, p[1] * view.scale + view.oy];
  const vo = st.view;
  const sel = st.selection;
  const poly = (pts: Pt[], close = true) => {
    ctx.beginPath();
    pts.forEach((p, i) => { const [x, y] = S(p); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
    if (close) ctx.closePath();
  };
  // floor extent
  ctx.strokeStyle = "rgba(100,116,139,0.6)";
  ctx.setLineDash([4, 4]);
  ctx.lineWidth = 1;
  const [ex, ey] = S([0, 0]);
  ctx.strokeRect(ex, ey, floor.width_m * view.scale, floor.depth_m * view.scale);
  ctx.setLineDash([]);

  if (vo.showGrid) {
    const step = niceStep(view.scale, project.units, 60);
    ctx.strokeStyle = "rgba(100,116,139,0.18)";
    ctx.beginPath();
    // A zoomed-in campus may span thousands of grid lines outside the viewport.
    const pitch = step * view.scale;
    const right = Math.min(o.size.w, ex + floor.width_m * view.scale);
    const bottom = Math.min(o.size.h, ey + floor.depth_m * view.scale);
    const left = Math.max(0, ex), top = Math.max(0, ey);
    if (right >= left && bottom >= top && pitch > 0) {
      for (let x = ex + Math.ceil((left - ex) / pitch) * pitch; x <= right; x += pitch) {
        ctx.moveTo(x, top); ctx.lineTo(x, bottom);
      }
      for (let y = ey + Math.ceil((top - ey) / pitch) * pitch; y <= bottom; y += pitch) {
        ctx.moveTo(left, y); ctx.lineTo(right, y);
      }
    }
    ctx.stroke();
  }

  if (vo.showZones) {
    for (const z of floor.zones) {
      poly(z.polygon);
      const col = z.kind === "coverage" ? "#16a34a" : z.kind === "exclusion" ? "#dc2626" : "#ea580c";
      ctx.strokeStyle = col;
      ctx.lineWidth = sel?.id === z.id ? 2.5 : 1.5;
      ctx.setLineDash([8, 5]);
      ctx.stroke();
      ctx.setLineDash([]);
      if (z.kind !== "coverage") { ctx.fillStyle = col + "22"; ctx.fill(); }
    }
    for (const op of floor.openings) {
      poly(op.polygon);
      ctx.strokeStyle = "#7c3aed";
      ctx.setLineDash([3, 3]);
      ctx.lineWidth = sel?.id === op.id ? 2.5 : 1.5;
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = "#7c3aed18";
      ctx.fill();
      label(ctx, S(centroidOf(op.polygon)), op.name, "#7c3aed");
    }
  }
  if (vo.showRooms) {
    for (const r of floor.rooms) {
      poly(r.polygon);
      ctx.fillStyle = sel?.id === r.id ? "rgba(37,99,235,0.12)" : "rgba(37,99,235,0.04)";
      ctx.fill();
      ctx.strokeStyle = sel?.id === r.id ? "#2563eb" : "rgba(37,99,235,0.55)";
      ctx.lineWidth = sel?.id === r.id ? 2.5 : 1.2;
      ctx.stroke();
      if (vo.showLabels) {
        const x0 = Math.min(...r.polygon.map((q) => q[0])), y0 = Math.min(...r.polygon.map((q) => q[1]));
        const [lx, ly] = S([x0, y0]);
        const roomWidth = (Math.max(...r.polygon.map(q => q[0])) - x0) * view.scale;
        if (roomWidth > 85) label(ctx, [lx + 6, ly + 12], roomWidth > 200 ? `${r.name} · ${Math.round(r.people * r.devices_per_person)} clients` : r.name, "#1e3a8a", "left");
      }
    }
  }
  for (const ob of floor.obstacles) {
    const m = lib.material(ob.material_id);
    poly(ob.polygon);
    ctx.fillStyle = m.color.slice(0, 7) + (ob.mode === "volume" ? "40" : "55");
    ctx.fill();
    ctx.strokeStyle = sel?.id === ob.id ? "#111827" : m.color;
    ctx.lineWidth = sel?.id === ob.id ? 3 : 2;
    ctx.stroke();
  }
  if (vo.showWalls) {
    for (const w of floor.walls) {
      const m = lib.material(w.material_id);
      poly(w.points, false);
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      const wpx = Math.max(2, Math.min(9, (0.12 + 0.03 * (m.loss_db["5"] ?? 3) / 3) * view.scale));
      if (sel?.id === w.id) {
        ctx.strokeStyle = "#0ea5e9";
        ctx.lineWidth = wpx + 4;
        ctx.stroke();
        poly(w.points, false);
      }
      const partial = w.top_m !== null && w.top_m !== undefined && w.top_m < floor.floor_height_m - 0.1;
      if (partial) ctx.setLineDash([wpx * 2, wpx]);
      ctx.strokeStyle = "rgba(15,23,42,0.45)"; // thin dark rim keeps light materials visible on the heatmap
      ctx.lineWidth = wpx + 2;
      ctx.stroke();
      ctx.strokeStyle = m.color;
      ctx.lineWidth = wpx;
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }
  if (vo.showPaths) {
    for (const p of floor.paths) {
      if (!p.points.length) continue;
      poly(p.points, false);
      ctx.strokeStyle = sel?.id === p.id ? "#db2777" : "#be185d";
      ctx.lineWidth = 2.5;
      ctx.setLineDash([10, 6]);
      ctx.stroke();
      ctx.setLineDash([]);
      const end = S(p.points[p.points.length - 1]);
      ctx.fillStyle = "#be185d";
      ctx.beginPath();
      ctx.arc(end[0], end[1], 4, 0, Math.PI * 2);
      ctx.fill();
    }
    const rr = st.roamResult;
    if (rr && rr.floorId === floor.id && rr.result?.recommended?.events) {
      for (const ev of rr.result.recommended.events) {
        const [x, y] = S([ev.x, ev.y]);
        ctx.fillStyle = ev.ping_pong ? "#dc2626" : "#f59e0b";
        ctx.beginPath();
        ctx.moveTo(x, y - 8); ctx.lineTo(x + 7, y + 5); ctx.lineTo(x - 7, y + 5); ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = "#111";
        ctx.lineWidth = 1;
        ctx.stroke();
        if (vo.showLabels) label(ctx, [x, y - 16], `${ev.from}→${ev.to} ${ev.handoff_ms}ms`, "#92400e");
      }
    }
  }
  if (vo.showClients && floor.clients.length) {
    const many = floor.clients.length > 600;
    for (const c of floor.clients) {
      const [x, y] = S([c.x, c.y]);
      ctx.fillStyle = lib.client(c.type_id).color;
      if (many) ctx.fillRect(x - 1.5, y - 1.5, 3, 3);
      else { ctx.beginPath(); ctx.arc(x, y, 4, 0, Math.PI * 2); ctx.fill(); ctx.strokeStyle = "#fff"; ctx.lineWidth = 1; ctx.stroke(); }
    }
  }
  // APs on other floors (ghosted)
  if (vo.showOtherFloorAps) {
    const sorted = [...project.floors].sort((a, b) => a.elevation_m - b.elevation_m);
    const idx = sorted.findIndex((f) => f.id === floor.id);
    for (const nb of [sorted[idx - 1], sorted[idx + 1]]) {
      if (!nb) continue;
      for (const a of nb.aps) {
        const [x, y] = S([a.x + nb.offset_x_m - floor.offset_x_m, a.y + nb.offset_y_m - floor.offset_y_m]);
        ctx.strokeStyle = "rgba(120,120,120,0.7)";
        ctx.setLineDash([2, 2]);
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.arc(x, y, 7, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }
  }
  if (vo.showAps) {
    for (const a of floor.aps) {
      const [x, y] = S([a.x, a.y]);
      const model = lib.models.get(a.model_id);
      const radio = a.radios.find((r) => r.band === st.band && r.enabled && r.mode === "access");
      const directional = model && model.mounting === "wall";
      if (directional || a.azimuth_deg) {
        const ang = (a.azimuth_deg * Math.PI) / 180;
        ctx.strokeStyle = "#ff6a00";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x + Math.cos(ang) * 22, y + Math.sin(ang) * 22);
        ctx.stroke();
      }
      ctx.beginPath();
      ctx.arc(x, y, 9, 0, Math.PI * 2);
      ctx.fillStyle = radio ? "#16365a" : "#8796a6";
      ctx.fill();
      ctx.lineWidth = sel?.id === a.id ? 3 : 1.5;
      ctx.strokeStyle = sel?.id === a.id ? "#ff8a28" : "#ffffff";
      ctx.stroke();
      ctx.fillStyle = "#fff";
      ctx.font = "bold 8px system-ui";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(radio ? String(radio.channel) : "–", x, y + 0.5);
      if (a.locked) { ctx.fillStyle = "#1f2937"; ctx.fillRect(x + 6, y - 11, 5, 5); }
      if (vo.showLabels) {
        ctx.textAlign = "left";
        const detailed = sel?.id === a.id || o.hover?.id === a.id || view.scale > 32;
        if (detailed || view.scale > 5) label(ctx, [x, y + 19], detailed
          ? `${a.name} · ${a.model_id}${radio ? ` · ${radio.width} MHz · ${radio.tx_power_dbm} dBm` : ""}`
          : a.name, "#102c4c");
      }
    }
  }
  if (st.tool === "ap" && o.cursor) {
    const [x, y] = S(o.cursor);
    ctx.beginPath();
    ctx.arc(x, y, 10, 0, Math.PI * 2);
    ctx.fillStyle = mountable(floor, o.cursor) ? "#1261bea0" : "#c6373090";
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = "white";
    ctx.stroke();
    label(ctx, [x, y + 22], st.toolOpts.apModelId, "#102c4c");
  }
  // hover highlight (select tool)
  const hv = o.hover;
  if (hv && !o.dragging && hv.id !== sel?.id && SHAPE_KINDS.has(hv.kind)) {
    const pts = entityPoints(floor, hv.kind, hv.id);
    if (pts) {
      poly(pts, isClosed(hv.kind));
      ctx.strokeStyle = "rgba(14,165,233,0.75)";
      ctx.lineWidth = hv.kind === "wall" ? 6 : 3;
      ctx.stroke();
    }
  }

  // drafts
  const d = o.draft;
  const tool = o.st.tool;
  const preview = o.snapInfo?.p ?? o.cursor;
  if (d.length) {
    const rectDrag = POLY_TOOLS.has(tool) && o.st.toolOpts.shape === "rect";
    const pts = rectDrag || !preview ? d : [...d, preview];
    if (POLY_TOOLS.has(tool) && pts.length >= 3) {
      poly(pts, true);
      ctx.fillStyle = "rgba(14,165,233,0.10)";
      ctx.fill();
    }
    poly(pts, rectDrag);
    ctx.strokeStyle = "#0ea5e9";
    ctx.lineWidth = tool === "wall" || tool === "arc" ? 4 : 2;
    ctx.setLineDash(tool === "wall" ? [] : [6, 4]);
    ctx.stroke();
    ctx.setLineDash([]);
    // closing hint: the first point of a polygon lights up when the cursor reaches it
    const closing = POLY_TOOLS.has(tool) && !rectDrag && d.length >= 3 && preview && dist(preview, d[0]) * view.scale < SNAP_PX + 1;
    d.forEach((p, i) => {
      const [x, y] = S(p);
      ctx.beginPath();
      ctx.arc(x, y, i === 0 && closing ? 8 : 4, 0, Math.PI * 2);
      ctx.fillStyle = i === 0 && closing ? "#16a34a" : "#fff";
      ctx.fill();
      ctx.strokeStyle = i === 0 && closing ? "#14532d" : "#0284c7";
      ctx.lineWidth = 2;
      ctx.stroke();
    });
    if (preview && !rectDrag) {
      const last = d[d.length - 1];
      const ang = Math.round(((Math.atan2(-(preview[1] - last[1]), preview[0] - last[0]) * 180) / Math.PI + 360) % 360);
      const [x, y] = S(preview);
      label(ctx, [x + 14, y + 16], `${fmtLen(dist(last, preview), project.units)} · ${ang}°${closing ? " · click to close" : ""}`, "#0369a1", "left");
    }
    if (POLY_TOOLS.has(tool) && pts.length >= 3) {
      const [cx, cy] = S(centroid(pts));
      label(ctx, [cx, cy], fmtArea(polygonArea(pts), project.units), "#0369a1");
    }
    if (rectDrag && d.length === 4) {
      label(ctx, S([(d[0][0] + d[1][0]) / 2, d[0][1]]), fmtLen(dist(d[0], d[1]), project.units), "#0369a1");
      label(ctx, S([d[1][0], (d[1][1] + d[2][1]) / 2]), fmtLen(dist(d[1], d[2]), project.units), "#0369a1");
    }
  }
  if (o.measure) {
    const [a, b] = o.measure;
    poly([a, b], false);
    ctx.strokeStyle = "#111827";
    ctx.lineWidth = 2;
    ctx.stroke();
    const m = S([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]);
    label(ctx, m, fmtLen(dist(a, b), project.units), "#111827");
  }
  // selection: edge lengths, midpoint "+" handles, vertex handles, add-point ghost
  if (sel && SHAPE_KINDS.has(sel.kind)) {
    const pts = entityPoints(floor, sel.kind, sel.id);
    if (pts) {
      const closed = isClosed(sel.kind);
      const n = pts.length;
      for (let i = 0; i < (closed ? n : n - 1); i++) {
        const a = pts[i], b = pts[(i + 1) % n];
        const [ax, ay] = S(a), [bx, by] = S(b);
        const lenPx = Math.hypot(bx - ax, by - ay);
        const mx = (ax + bx) / 2, my = (ay + by) / 2;
        if (lenPx > 70 && vo.showLabels) {
          const nx = -(by - ay) / lenPx, ny = (bx - ax) / lenPx; // offset label off the line
          const off = 12 + Math.abs(nx) * 22; // labels are wide: steep edges need a bigger sideways offset
          label(ctx, [mx + nx * off, my + ny * off], fmtLen(dist(a, b), project.units), "#0369a1");
        }
        if (lenPx > 24) {
          ctx.beginPath();
          ctx.arc(mx, my, 3.5, 0, Math.PI * 2);
          ctx.fillStyle = "rgba(255,255,255,0.9)";
          ctx.fill();
          ctx.strokeStyle = "#7dd3fc";
          ctx.lineWidth = 1.5;
          ctx.stroke();
        }
      }
      const hoverV = hv && hv.id === sel.id ? hv.vertex : undefined;
      pts.forEach((p, i) => {
        const [x, y] = S(p);
        ctx.beginPath();
        ctx.arc(x, y, hoverV === i ? 7 : 5, 0, Math.PI * 2);
        ctx.fillStyle = hoverV === i ? "#0ea5e9" : "#fff";
        ctx.fill();
        ctx.strokeStyle = "#0284c7";
        ctx.lineWidth = 2;
        ctx.stroke();
      });
      if (hv && hv.id === sel.id && hv.edge !== undefined && hv.at && !o.dragging) {
        const [x, y] = S(hv.at);
        ctx.beginPath();
        ctx.arc(x, y, 7, 0, Math.PI * 2);
        ctx.fillStyle = "rgba(14,165,233,0.25)";
        ctx.fill();
        ctx.strokeStyle = "#0284c7";
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(x - 4, y); ctx.lineTo(x + 4, y); ctx.moveTo(x, y - 4); ctx.lineTo(x, y + 4);
        ctx.stroke();
      }
    }
  }

  // snap feedback: guide lines + marker shaped by what was snapped to
  const si = o.snapInfo;
  if (si) {
    ctx.save();
    ctx.setLineDash([5, 4]);
    ctx.lineWidth = 1.2;
    for (const [a, b] of si.guides) {
      const [ax, ay] = S(a), [bx, by] = S(b);
      ctx.strokeStyle = si.kind === "ortho" ? "rgba(2,132,199,0.7)" : "rgba(219,39,119,0.85)";
      ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke();
    }
    ctx.restore();
    if (si.kind !== "free") {
      const [x, y] = S(si.p);
      const col = "#ea580c";
      ctx.strokeStyle = col;
      ctx.fillStyle = "rgba(234,88,12,0.15)";
      ctx.lineWidth = 2;
      ctx.beginPath();
      if (si.kind === "vertex") ctx.rect(x - 6, y - 6, 12, 12);
      else if (si.kind === "midpoint") { ctx.moveTo(x, y - 7); ctx.lineTo(x + 7, y + 5); ctx.lineTo(x - 7, y + 5); ctx.closePath(); }
      else if (si.kind === "intersection") { ctx.moveTo(x - 6, y - 6); ctx.lineTo(x + 6, y + 6); ctx.moveTo(x + 6, y - 6); ctx.lineTo(x - 6, y + 6); }
      else if (si.kind === "edge") { ctx.moveTo(x, y - 7); ctx.lineTo(x + 7, y); ctx.lineTo(x, y + 7); ctx.lineTo(x - 7, y); ctx.closePath(); }
      else { ctx.arc(x, y, 4, 0, Math.PI * 2); }
      ctx.fill();
      ctx.stroke();
      const name = { vertex: "corner", midpoint: "midpoint", intersection: "intersection", edge: "on edge", align: "aligned", ortho: "", free: "" }[si.kind];
      if (name) {
        ctx.font = "10px system-ui";
        ctx.fillStyle = col;
        ctx.textAlign = "left";
        ctx.textBaseline = "bottom";
        ctx.fillText(name, x + 9, y - 6);
      }
    }
  }
  if (st.tool === "survey") {
    for (const r of floor.readings ?? []) if (r.band === st.band) {
      const [x,y] = S([r.x,r.y]);
      ctx.beginPath(); ctx.arc(x,y,5,0,2*Math.PI); ctx.fillStyle="#f97316"; ctx.fill();
      ctx.strokeStyle="#fff"; ctx.lineWidth=2; ctx.stroke();
      label(ctx,[x,y-15],String(+r.rssi.toFixed(1))+" dBm","#84370e");
    }
  }
  if (st.inspect) {
    const [x, y] = S(st.inspect);
    ctx.strokeStyle = "#111827";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(x, y, 7, 0, Math.PI * 2);
    ctx.moveTo(x - 12, y); ctx.lineTo(x + 12, y); ctx.moveTo(x, y - 12); ctx.lineTo(x, y + 12);
    ctx.stroke();
  }
  if (vo.showRulers) drawRulers(ctx, o);
}

function centroidOf(p: Pt[]) {
  return centroid(p);
}

function label(ctx: CanvasRenderingContext2D, at: [number, number], text: string, color: string, align: CanvasTextAlign = "center") {
  ctx.font = "11px system-ui";
  ctx.textAlign = align;
  ctx.textBaseline = "middle";
  const w = ctx.measureText(text).width;
  const x0 = align === "center" ? at[0] - w / 2 : at[0];
  ctx.fillStyle = "rgba(255,255,255,0.85)";
  ctx.fillRect(x0 - 3, at[1] - 8, w + 6, 16);
  ctx.fillStyle = color;
  ctx.fillText(text, at[0], at[1]);
}

function drawRulers(ctx: CanvasRenderingContext2D, o: OverlayCtx) {
  const { view, size, project } = o;
  const step = niceStep(view.scale, project.units, 90);
  ctx.fillStyle = "rgba(248,250,252,0.92)";
  ctx.fillRect(0, 0, size.w, 18);
  ctx.fillRect(0, 0, 18, size.h);
  ctx.strokeStyle = "#94a3b8";
  ctx.fillStyle = "#334155";
  ctx.font = "10px system-ui";
  ctx.lineWidth = 1;
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  const x0 = Math.floor(-view.ox / view.scale / step) * step;
  for (let x = x0; x * view.scale + view.ox < size.w; x += step) {
    const sx = x * view.scale + view.ox;
    ctx.beginPath(); ctx.moveTo(sx, 10); ctx.lineTo(sx, 18); ctx.stroke();
    ctx.fillText(`${+toUnits(x, project.units).toFixed(1)}`, sx + 2, 2);
  }
  const y0 = Math.floor(-view.oy / view.scale / step) * step;
  for (let y = y0; y * view.scale + view.oy < size.h; y += step) {
    const sy = y * view.scale + view.oy;
    ctx.beginPath(); ctx.moveTo(10, sy); ctx.lineTo(18, sy); ctx.stroke();
    ctx.save();
    ctx.translate(2, sy + 2);
    ctx.rotate(Math.PI / 2);
    ctx.fillText(`${+toUnits(y, project.units).toFixed(1)}`, 0, -9);
    ctx.restore();
  }
  ctx.fillStyle = "#64748b";
  ctx.fillRect(0, 0, 18, 18);
  ctx.fillStyle = "#fff";
  ctx.font = "bold 9px system-ui";
  ctx.fillText(UNIT_LABEL[project.units], 3, 4);
  // scale bar
  const bar = step;
  const bx = 30, by = size.h - 40;
  ctx.fillStyle = "rgba(255,255,255,0.9)";
  ctx.fillRect(bx - 6, by - 14, bar * view.scale + 70, 24);
  ctx.strokeStyle = "#111";
  ctx.lineWidth = 3;
  ctx.beginPath(); ctx.moveTo(bx, by); ctx.lineTo(bx + bar * view.scale, by); ctx.stroke();
  ctx.fillStyle = "#111";
  ctx.font = "11px system-ui";
  ctx.textBaseline = "middle";
  ctx.fillText(fmtLen(bar, project.units), bx + bar * view.scale + 6, by);
}
