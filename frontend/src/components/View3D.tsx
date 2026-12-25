import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { Box, Maximize, Scan } from "lucide-react";
import { engineClient } from "../engine/engineClient";
import { ResolvedLibrary } from "../engine/library";
import type { MetricId } from "../engine/simulation";
import { pointInPolygon } from "../engine/propagation";
import { loadPlan } from "../lib/api";
import { colorScale, formatValue, metricDef } from "../render/colormap";
import { buildLevel, disposeModel, paintLevel, type Level } from "../render/building";
import { BANDS } from "../types/project";
import { useEditor } from "../store/editor";
import { Select, Toggle } from "./ui";

const metrics: MetricId[] = ["rssi", "floor_bleed", "secondary", "snr", "sinr", "cci", "data_rate", "coverage_count"];
type CameraView = "iso" | "top" | "fit";
interface Display { spacing: number; walls: boolean; aps: boolean; opacity: number; metric: MetricId }
interface Controller { update: (d: Display) => void; frame: (view: CameraView) => void }

export function View3D() {
  const p = useEditor(s => s.project)!;
  const band = useEditor(s => s.band);
  const host = useRef<HTMLDivElement>(null);
  const controller = useRef<Controller | null>(null);
  const [focus, setFocus] = useState("");
  const [display, setDisplay] = useState<Display>({ metric: "rssi", spacing: 6, walls: true, aps: true, opacity: 0.86 });
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const [probe, setProbe] = useState("");
  const [software, setSoftware] = useState(false);
  const md = metricDef(colorScale(display.metric, true));
  const selected = p.floors.some(f => f.id === focus) ? focus : "";
  const change = (patch: Partial<Display>) => setDisplay(d => ({ ...d, ...patch }));

  useEffect(() => {
    const el = host.current!;
    if (software) return;
    const job = new AbortController();
    const { signal } = job;
    let renderer: THREE.WebGLRenderer;
    setError(""); setProbe(""); setStatus("");
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
    } catch {
      setSoftware(true);
      return;
    }
    const canvas = renderer.domElement;
    renderer.setPixelRatio(Math.min(2, devicePixelRatio));
    el.appendChild(canvas);
    const lost = (e: Event) => { e.preventDefault(); setSoftware(true); };
    canvas.addEventListener("webglcontextlost", lost);
    const scene = new THREE.Scene();
    const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.01, 10000);
    const controls = new OrbitControls(camera, canvas);
    controls.maxPolarAngle = Math.PI / 2 - 0.045;
    controls.minZoom = 0.3;
    controls.maxZoom = 30;
    controls.zoomToCursor = true;
    const sun = new THREE.DirectionalLight(0xffffff, 2.1);
    sun.position.set(50, 90, 40);
    scene.add(new THREE.HemisphereLight(0xe9f7ff, 0x6a82a4, 1.65), sun);
    const lib = new ResolvedLibrary(p);
    const levels = p.floors.filter(f => !selected || selected === f.id)
      .sort((a, b) => a.elevation_m - b.elevation_m).map(f => buildLevel(f, lib, band));
    const labels = levels.map(l => {
      scene.add(l.group);
      const label = document.createElement("button");
      label.className = "level-tag";
      label.textContent = l.f.name;
      label.title = selected ? "Show all floors" : "Isolate floor";
      label.onclick = () => setFocus(selected ? "" : l.f.id);
      el.appendChild(label);
      return label;
    });
    let d = display;
    const grid = new THREE.GridHelper(200, 40, 0x52759b, 0x344f6b);
    grid.material.transparent = true; grid.material.opacity = 0.45;
    scene.add(grid);

    const draw = () => {
      renderer.render(scene, camera);
      levels.forEach((l, i) => {
        const pos = l.group.localToWorld(new THREE.Vector3(0, 0, l.f.depth_m)).project(camera);
        labels[i].style.left = (pos.x + 1) * 50 + "%";
        labels[i].style.top = (1 - pos.y) * 50 + "%";
      });
    };
    function frame(view: CameraView) {
      if (!levels.length || !el.clientWidth || !el.clientHeight) return;
      const bounds = new THREE.Box3();
      for (const { group } of levels) bounds.expandByObject(group);
      const center = bounds.getCenter(new THREE.Vector3());
      const length = Math.max(2, bounds.getSize(new THREE.Vector3()).length());
      const dir = view === "fit" ? camera.position.clone().sub(controls.target) :
        view === "top" ? new THREE.Vector3(0, 1, 0.0001) : new THREE.Vector3(0.44, 0.68, 1);
      controls.target.copy(center);
      camera.position.copy(center).addScaledVector(dir.normalize(), length * 2);
      camera.far = length * 6;
      camera.zoom = 1;
      camera.lookAt(center);
      camera.updateMatrixWorld();
      // Fit the projected bounds, including offset floors, basements and tall APs.
      const corners = new THREE.Box3();
      for (const x of [bounds.min.x, bounds.max.x]) for (const y of [bounds.min.y, bounds.max.y])
        for (const z of [bounds.min.z, bounds.max.z]) corners.expandByPoint(new THREE.Vector3(x, y, z).applyMatrix4(camera.matrixWorldInverse));
      const size = corners.getSize(new THREE.Vector3());
      const aspect = el.clientWidth / el.clientHeight;
      const half = Math.max(size.x / aspect, size.y) * 0.59;
      camera.left = -half * aspect; camera.right = -camera.left;
      camera.bottom = -half; camera.top = half;
      camera.updateProjectionMatrix();
      grid.position.set(center.x, bounds.min.y - 1, center.z);
      grid.scale.setScalar(length / 60);
      controls.update();
      draw();
    }
    function update(next: Display) {
      if (next === d) return;
      const reposition = next.spacing !== d.spacing;
      for (const l of levels) {
        l.group.position.set(l.f.offset_x_m, l.f.elevation_m * next.spacing, l.f.offset_y_m);
        l.walls.visible = next.walls;
        l.markers.visible = next.aps;
        if (next.opacity !== d.opacity || next.metric !== d.metric || next.aps !== d.aps)
          paintLevel(l, next.metric, next.opacity, next.aps);
      }
      d = next;
      if (reposition) frame("fit");
      else draw();
    }
    const ray = new THREE.Raycaster();
    const decks = levels.map(l => l.deck);
    function inspect(e: PointerEvent) {
      if (e.buttons) { setProbe(""); return; }
      const rect = canvas.getBoundingClientRect();
      ray.setFromCamera(new THREE.Vector2((e.clientX - rect.left) / rect.width * 2 - 1, 1 - (e.clientY - rect.top) / rect.height * 2), camera);
      for (const hit of ray.intersectObjects(decks, false)) {
        const level = levels.find(l => l.deck === hit.object)!;
        const { x, z } = level.group.worldToLocal(hit.point.clone());
        if (level.f.openings.some(o => pointInPolygon(x, z, o.polygon))) continue;
        const sm = level.sim;
        if (!sm || !sm.sources.length) { setProbe(level.f.name + (sm ? " · No active radios" : " · Loading…")); return; }
        const { nx, ny, res } = sm.grid;
        const i = Math.max(0, Math.min(ny - 1, Math.floor(z / res))) * nx + Math.max(0, Math.min(nx - 1, Math.floor(x / res)));
        const ap = sm.sources[sm.best[i]];
        if (!ap || sm.metrics.rssi[i] <= -199) { setProbe(level.f.name + " · No signal in range"); return; }
        setProbe(`${level.f.name} · ${formatValue(d.metric, sm.metrics[d.metric][i])} · Serving ${ap.apName} · ch ${ap.channel}`);
        return;
      }
      setProbe("");
    }
    const leave = () => setProbe("");
    canvas.addEventListener("pointermove", inspect);
    canvas.addEventListener("pointerleave", leave);
    controls.addEventListener("change", draw);
    controller.current = { update, frame };
    renderer.setSize(el.clientWidth, el.clientHeight);
    levels.forEach(l => paintLevel(l, d.metric, d.opacity, d.aps));
    update({ ...d });
    frame("iso");
    const ro = new ResizeObserver(() => {
      renderer.setSize(el.clientWidth, el.clientHeight);
      frame("fit");
    });
    ro.observe(el);

    const repaint = (l: Level) => { paintLevel(l, d.metric, d.opacity, d.aps); draw(); };
    for (const l of levels) if (l.f.image?.asset_id) {
      loadPlan(l.f.image.asset_id).then(img => {
        if (!signal.aborted) { l.plan = img; repaint(l); }
      }).catch(() => { if (!signal.aborted) setError(`Could not load the plan for ${l.f.name}.`); });
    }
    (async () => {
      try {
        for (const [i, l] of levels.entries()) {
          if (signal.aborted) return;
          setStatus(`Simulating ${l.f.name} · ${i + 1}/${levels.length}`);
          const result = await engineClient().computeFloor(p, l.f.id, { fidelity: "full", bands: [band], signal });
          if (signal.aborted) return;
          const sim = result.sims[band]!;
          const { grid, metrics, mask, sources, best } = sim;
          l.sim = { grid, metrics, mask, sources, best };
          repaint(l);
        }
        setStatus("");
      } catch (e) {
        if (!signal.aborted) { setError(String(e)); setStatus(""); }
      }
    })();
    return () => {
      job.abort();
      controller.current = null;
      ro.disconnect();
      controls.dispose();
      canvas.removeEventListener("webglcontextlost", lost);
      canvas.removeEventListener("pointermove", inspect);
      canvas.removeEventListener("pointerleave", leave);
      labels.forEach(l => l.remove());
      disposeModel(scene);
      renderer.dispose();
      // Each scene owns a dedicated canvas. Release its GPU context on retirement.
      renderer.forceContextLoss();
      canvas.remove();
    };
  }, [p.floors, p.settings, p.materials, p.regulatory_domain, p.ap_overrides, p.wlan, p.design_profile,
    p.requirements_override, band, selected, retry, software]);

  useEffect(() => { controller.current?.update(display); setProbe(""); }, [display]);

  return <div className="view3d">
    <div className="view3d-bar">
      <div className="seg">{BANDS.map(b => <button key={b} className={band === b ? "active" : ""} onClick={() => useEditor.getState().set("band", b)}>{b} GHz</button>)}</div>
      <Select value={display.metric} onChange={metric => change({ metric })} options={metrics.map(value => ({ value, label: metricDef(value).label }))}/>
      <Select value={selected} onChange={setFocus} options={[{ value: "", label: "All floors" }, ...p.floors.map(f => ({ value: f.id, label: f.name }))]}/>
      <label>Spacing ×{display.spacing} <input aria-label="Floor spacing" type="range" min="1" max="12" disabled={!!selected} value={display.spacing} onChange={e => change({ spacing: +e.target.value })}/></label>
      <label>Heat <input aria-label="Heat opacity" type="range" min="0" max="1" step="0.05" value={display.opacity} onChange={e => change({ opacity: +e.target.value })}/></label>
      <Toggle checked={display.walls} onChange={walls => change({ walls })} label="Walls"/>
      <Toggle checked={display.aps} onChange={aps => change({ aps })} label="APs"/>
      {!software && <div className="seg">
        <button onClick={() => controller.current?.frame("iso")}><Box size={14}/> Isometric</button>
        <button onClick={() => controller.current?.frame("top")}><Scan size={14}/> Top</button>
        <button onClick={() => controller.current?.frame("fit")}><Maximize size={14}/> Fit</button>
      </div>}
    </div>
    <div className="view3d-canvas" ref={host}>
      {software && <div className="no-gl"><p>WebGL is unavailable. Enable hardware acceleration to orbit the building.</p>
        <button onClick={() => setSoftware(false)}>Retry 3D</button>
        <button onClick={() => useEditor.getState().set("panel", "design")}>Open 2D map</button></div>}
      <div className="scene-info">{status || probe || "Drag to orbit · Right-drag to pan · Scroll to zoom · Hover to sample"}</div>
      {error && <div role="alert" className="map-badge failure">{error} <button onClick={() => setRetry(r => r + 1)}>Retry</button></div>}
      <div className="scene-key">
        <strong>{band} GHz · {md.label} {md.unit && `(${md.unit})`}</strong>
        {[...md.stops].reverse().map(([v, c, label]) => <span className="legend-item" key={v}><i style={{ background: c }}/>{label}</span>)}
      </div>
    </div>
  </div>;
}
