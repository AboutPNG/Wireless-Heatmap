import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { engineClient } from "../engine/engineClient";
import { ResolvedLibrary } from "../engine/library";
import { api } from "../lib/api";
import { colorizeGrid } from "../render/colormap";
import { useEditor } from "../store/editor";
import { Select, Toggle } from "./ui";

export function View3D() {
  const p = useEditor((s) => s.project)!;
  const band = useEditor((s) => s.band);
  const host = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<THREE.Scene | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const controlsRef = useRef<OrbitControls | null>(null);
  const contentRef = useRef<{ group: THREE.Group; floorGroups: { elevation: number; group: THREE.Group; wallGroup: THREE.Group }[]; disposables: { dispose(): void }[] } | null>(null);
  const framedRef = useRef(false);
  const [metric, setMetric] = useState<string>("rssi");
  const [explode, setExplode] = useState(3.0);
  const [walls, setWalls] = useState(true);
  const [status, setStatus] = useState("");

  const webglOk = useRef<boolean | null>(null);
  if (webglOk.current === null) {
    const c = document.createElement("canvas");
    const probe = c.getContext("webgl2") || c.getContext("webgl");
    webglOk.current = !!probe;
    probe?.getExtension("WEBGL_lose_context")?.loseContext();
  }

  // Create WebGLRenderer, scene, camera, and controls once on mount.
  useEffect(() => {
    if (!webglOk.current || !host.current) return;
    const el = host.current;
    const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    renderer.setPixelRatio(window.devicePixelRatio);
    renderer.setSize(el.clientWidth, el.clientHeight);
    renderer.setClearColor(0xf1f5f9);
    el.appendChild(renderer.domElement);
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(45, el.clientWidth / Math.max(1, el.clientHeight), 0.1, 5000);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    scene.add(new THREE.AmbientLight(0xffffff, 0.75));
    const sun = new THREE.DirectionalLight(0xffffff, 0.6);
    sun.position.set(50, 120, 80);
    scene.add(sun);
    sceneRef.current = scene;
    cameraRef.current = camera;
    controlsRef.current = controls;
    let raf = 0;
    const loop = () => { controls.update(); renderer.render(scene, camera); raf = requestAnimationFrame(loop); };
    loop();
    const ro = new ResizeObserver(() => {
      renderer.setSize(el.clientWidth, el.clientHeight);
      camera.aspect = el.clientWidth / Math.max(1, el.clientHeight);
      camera.updateProjectionMatrix();
    });
    ro.observe(el);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      if (contentRef.current) {
        scene.remove(contentRef.current.group);
        contentRef.current.disposables.forEach((d) => d.dispose());
        contentRef.current = null;
      }
      controls.dispose();
      renderer.dispose();
      renderer.domElement.remove();
      sceneRef.current = null;
      cameraRef.current = null;
      controlsRef.current = null;
    };
  }, []);

  // Build / refresh floor geometry and heatmap textures (ignores autosave version bumps & slider changes).
  useEffect(() => {
    const scene = sceneRef.current;
    if (!webglOk.current || !scene) return;
    let disposed = false;
    const root = new THREE.Group();
    const floorGroups: { elevation: number; group: THREE.Group; wallGroup: THREE.Group }[] = [];
    const disposables: { dispose(): void }[] = [];

    const lib = new ResolvedLibrary(p);
    const floors = [...p.floors].sort((a, b) => a.elevation_m - b.elevation_m);
    if (!framedRef.current && cameraRef.current && controlsRef.current && floors.length) {
      const maxW = Math.max(...floors.map((f) => f.width_m)), maxD = Math.max(...floors.map((f) => f.depth_m));
      const top = floors[floors.length - 1].elevation_m * explode;
      const radius = Math.max(10, Math.hypot(maxW, maxD, top) / 2);
      const center = new THREE.Vector3(maxW / 2, top / 2, maxD / 2);
      const dir = new THREE.Vector3(0.55, 0.75, 0.95).normalize();
      cameraRef.current.position.copy(center.clone().add(dir.multiplyScalar(radius / Math.tan((cameraRef.current.fov * Math.PI) / 360) * 1.15)));
      controlsRef.current.target.copy(center);
      framedRef.current = true;
    }

    (async () => {
      try {
        for (const [i, f] of floors.entries()) {
          if (disposed) return;
          setStatus(`Rendering ${f.name} (${i + 1}/${floors.length})…`);
          const res = await engineClient().computeFloor(p, f.id, { fidelity: "fast", res: Math.max(0.5, p.settings.grid_resolution_m), bands: [band] });
          if (disposed) return;
          const sim = res.sims[band];
          if (!sim) continue;
          const fw = Math.max(f.width_m, 1e-6);
          const texW = 1024, texH = Math.max(16, Math.round((1024 * f.depth_m) / fw));
          const canvas = document.createElement("canvas");
          canvas.width = texW; canvas.height = texH;
          const ctx = canvas.getContext("2d")!;
          ctx.fillStyle = "#ffffff";
          ctx.fillRect(0, 0, texW, texH);
          const ppm = texW / fw;
          if (f.image?.asset_id) {
            try {
              const img = await loadImg(api.assetUrl(f.image.asset_id));
              if (disposed) return;
              ctx.drawImage(img, 0, 0, f.image.width_px * f.scale_m_per_px * ppm, f.image.height_px * f.scale_m_per_px * ppm);
            } catch { /* plan optional */ }
          }
          const heat = colorizeGrid((sim.metrics as any)[metric], sim.grid.nx, sim.grid.ny, metric, 0.7);
          const hc = document.createElement("canvas");
          hc.width = sim.grid.nx; hc.height = sim.grid.ny;
          hc.getContext("2d")!.putImageData(heat, 0, 0);
          ctx.imageSmoothingEnabled = true;
          ctx.drawImage(hc, 0, 0, sim.grid.nx * sim.grid.res * ppm, sim.grid.ny * sim.grid.res * ppm);
          for (const op of f.openings) {
            ctx.save();
            ctx.globalCompositeOperation = "destination-out";
            ctx.beginPath();
            op.polygon.forEach(([x, yy], k) => (k ? ctx.lineTo(x * ppm, yy * ppm) : ctx.moveTo(x * ppm, yy * ppm)));
            ctx.closePath();
            ctx.fill();
            ctx.restore();
          }
          const tex = new THREE.CanvasTexture(canvas);
          tex.colorSpace = THREE.SRGBColorSpace;
          const geo = new THREE.PlaneGeometry(f.width_m, f.depth_m);
          const mat = new THREE.MeshBasicMaterial({ map: tex, side: THREE.DoubleSide, transparent: true, opacity: 0.95 });
          const plane = new THREE.Mesh(geo, mat);
          plane.rotation.x = -Math.PI / 2;
          plane.position.set(f.width_m / 2, 0, f.depth_m / 2);
          const group = new THREE.Group();
          group.position.set(f.offset_x_m, f.elevation_m * explode, f.offset_y_m);
          group.add(plane);
          disposables.push(geo, mat, tex);

          const wallGroup = new THREE.Group();
          wallGroup.visible = walls;
          for (const w of f.walls) {
            const m = lib.material(w.material_id);
            const h = (w.top_m ?? f.floor_height_m) - (w.bottom_m ?? 0);
            for (let k = 0; k < w.points.length - 1; k++) {
              const [x1, z1] = w.points[k], [x2, z2] = w.points[k + 1];
              const len = Math.hypot(x2 - x1, z2 - z1);
              if (len < 0.05) continue;
              const g = new THREE.BoxGeometry(len, h, 0.15);
              const mm = new THREE.MeshLambertMaterial({ color: m.color.slice(0, 7), transparent: true, opacity: 0.55 });
              const box = new THREE.Mesh(g, mm);
              box.position.set((x1 + x2) / 2, (w.bottom_m ?? 0) + h / 2, (z1 + z2) / 2);
              box.rotation.y = -Math.atan2(z2 - z1, x2 - x1);
              wallGroup.add(box);
              disposables.push(g, mm);
            }
          }
          group.add(wallGroup);

          for (const a of f.aps) {
            const g = new THREE.CylinderGeometry(0.7, 0.7, 0.25, 24);
            const mm = new THREE.MeshLambertMaterial({ color: 0xff6a00, emissive: 0x7a2e00 });
            const c = new THREE.Mesh(g, mm);
            c.position.set(a.x, a.mount_height_m, a.y);
            group.add(c);
            const lg = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(a.x, a.mount_height_m, a.y), new THREE.Vector3(a.x, 0.02, a.y)]);
            const lm = new THREE.LineDashedMaterial({ color: 0xff6a00, dashSize: 0.2, gapSize: 0.15 });
            const line = new THREE.Line(lg, lm);
            line.computeLineDistances();
            group.add(line);
            disposables.push(g, mm, lg, lm);
          }
          root.add(group);
          floorGroups.push({ elevation: f.elevation_m, group, wallGroup });
        }
        if (disposed) { disposables.forEach((d) => d.dispose()); return; }
        if (contentRef.current) {
          scene.remove(contentRef.current.group);
          contentRef.current.disposables.forEach((d) => d.dispose());
        }
        scene.add(root);
        contentRef.current = { group: root, floorGroups, disposables };
        setStatus("");
      } catch (e) {
        if (!disposed) setStatus(`3D render error: ${String(e)}`);
        disposables.forEach((d) => d.dispose());
      }
    })();

    return () => {
      disposed = true;
    };
  }, [p.floors, p.settings, p.materials, p.regulatory_domain, p.ap_overrides, band, metric]);

  // Fast updates for floor spacing and wall visibility without rebuilding WebGL or resetting camera.
  useEffect(() => {
    const c = contentRef.current;
    if (!c) return;
    for (const fg of c.floorGroups) fg.group.position.y = fg.elevation * explode;
  }, [explode]);

  useEffect(() => {
    const c = contentRef.current;
    if (!c) return;
    for (const fg of c.floorGroups) fg.wallGroup.visible = walls;
  }, [walls]);

  return (
    <div className="view3d">
      <div className="view3d-bar">
        <Select value={metric} onChange={setMetric} options={[{ value: "rssi", label: "RSSI (all APs)" }, { value: "floor_bleed", label: "Floor bleed-through (other floors only)" },
          { value: "snr", label: "SNR" }, { value: "cci", label: "Co-channel interference" }, { value: "data_rate", label: "Data rate" }]} />
        <label>Floor spacing ×{explode.toFixed(1)} <input type="range" min={1} max={4} step={0.5} value={explode} onChange={(e) => setExplode(+e.target.value)} /></label>
        <Toggle checked={walls} onChange={setWalls} label="Walls" />
        <span className="muted small">{band} GHz · drag to orbit, scroll to zoom, right-drag to pan</span>
        {status && <span className="muted small">{status}</span>}
      </div>
      {webglOk.current ? <div ref={host} className="view3d-canvas" /> : (
        <div className="view3d-canvas" style={{ display: "grid", placeItems: "center" }}>
          <p className="muted">The 3D view needs WebGL, which this browser has disabled or does not support. Enable hardware acceleration (or use a browser with WebGL) to see stacked floors.</p>
        </div>
      )}
    </div>
  );
}

function loadImg(src: string) {
  return new Promise<HTMLImageElement>((res, rej) => {
    const i = new Image();
    try {
      const u = new URL(src, location.href);
      if (u.origin !== location.origin) i.crossOrigin = "anonymous";
    } catch { /* ignore */ }
    i.onload = () => res(i);
    i.onerror = rej;
    i.src = src;
  });
}
