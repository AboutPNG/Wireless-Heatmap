import * as THREE from "three";
import type { FloorSim, MetricId } from "../engine/simulation";
import type { ResolvedLibrary } from "../engine/library";
import type { Band, Floor } from "../types/project";
import { colorizeGrid, colorScale } from "./colormap";

// The heat texture is separate from the architecture. Metric and opacity
// changes repaint pixels without recreating meshes or recomputing RF paths.
export function buildLevel(f: Floor, lib: ResolvedLibrary, band: Band) {
  const group = new THREE.Group(), walls = new THREE.Group(), markers = new THREE.Group();
  group.add(walls, markers);
  const canvas = document.createElement("canvas");
  const ppm = 1280 / Math.max(f.width_m, f.depth_m);
  canvas.width = Math.max(1, Math.round(f.width_m * ppm));
  canvas.height = Math.max(1, Math.round(f.depth_m * ppm));
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  const deck = new THREE.Mesh(new THREE.PlaneGeometry(f.width_m, f.depth_m),
    new THREE.MeshBasicMaterial({ map: texture, side: THREE.DoubleSide, alphaTest: 0.5 }));
  deck.rotation.x = -Math.PI / 2;
  deck.position.set(f.width_m / 2, 0, f.depth_m / 2);
  group.add(deck);
  const rim = new THREE.LineSegments(new THREE.EdgesGeometry(deck.geometry), new THREE.LineBasicMaterial({ color: 0x8fb9dc }));
  deck.add(rim);

  // One instanced draw for all straight and tessellated curved wall segments.
  const pieces = f.walls.flatMap(w => w.points.slice(1).map(([x, z], i) => {
    const [x0, z0] = w.points[i];
    const h = (w.top_m ?? f.floor_height_m) - w.bottom_m;
    const transform = new THREE.Object3D();
    transform.position.set((x0 + x) / 2, w.bottom_m + h / 2, (z0 + z) / 2);
    transform.rotation.y = -Math.atan2(z - z0, x - x0);
    transform.scale.set(Math.hypot(x - x0, z - z0), Math.max(0, h), 0.23);
    transform.updateMatrix();
    return { matrix: transform.matrix, color: new THREE.Color(lib.material(w.material_id).color.slice(0, 7)).lerp(new THREE.Color(0xdeecff), 0.64) };
  }));
  if (pieces.length) {
    const mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial({ roughness: 0.85 }), pieces.length);
    pieces.forEach((p, i) => { mesh.setMatrixAt(i, p.matrix); mesh.setColorAt(i, p.color); });
    walls.add(mesh);
  }
  for (const o of f.obstacles) {
    if (o.polygon.length < 3) continue;
    const shape = new THREE.Shape(o.polygon.map(([x, y]) => new THREE.Vector2(x, -y)));
    const geo = new THREE.ExtrudeGeometry(shape, { depth: Math.max(0.01, (o.top_m ?? f.floor_height_m) - o.bottom_m), bevelEnabled: false });
    const block = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({
      color: lib.material(o.material_id).color.slice(0, 7), transparent: true, opacity: o.mode === "volume" ? 0.35 : 0.95,
    }));
    block.rotation.x = -Math.PI / 2;
    block.position.y = o.bottom_m;
    walls.add(block);
  }

  if (f.aps.length) {
    const dots = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.66, 0.76, 0.37, 24),
      new THREE.MeshBasicMaterial(), f.aps.length);
    const lights = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.36, 0.36, 0.06, 24),
      new THREE.MeshBasicMaterial({ color: 0xffffff }), f.aps.length);
    const lines: THREE.Vector3[] = [];
    f.aps.forEach((ap, i) => {
      const m = new THREE.Matrix4().makeTranslation(ap.x, ap.mount_height_m, ap.y);
      dots.setMatrixAt(i, m);
      const radio = ap.radios.find(r => r.band === band && r.enabled && r.mode === "access");
      dots.setColorAt(i, new THREE.Color(radio ? 0x13336c : 0x8795a8));
      lights.setMatrixAt(i, m.setPosition(ap.x, ap.mount_height_m + 0.2, ap.y));
      lines.push(new THREE.Vector3(ap.x, 0.02, ap.y), new THREE.Vector3(ap.x, ap.mount_height_m, ap.y));
    });
    markers.add(dots, lights, new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(lines),
      new THREE.LineBasicMaterial({ color: 0x153766 })));
  }

  return { f, group, deck, walls, markers, texture, canvas, ppm,
    plan: null as HTMLImageElement | null, sim: null as Pick<FloorSim, "grid" | "metrics" | "mask" | "sources" | "best"> | null };
}
export type Level = ReturnType<typeof buildLevel>;

export function paintLevel(level: Level, metric: MetricId, opacity: number, showAps: boolean) {
  const { canvas, f, ppm, sim, texture, plan } = level;
  const ctx = canvas.getContext("2d")!;
  ctx.save();
  ctx.setTransform(ppm, 0, 0, ppm, 0, 0);
  ctx.fillStyle = "#eaf1f8";
  ctx.fillRect(0, 0, canvas.width / ppm, canvas.height / ppm);
  if (plan && f.image) ctx.drawImage(plan, 0, 0, f.image.width_px * f.scale_m_per_px, f.image.height_px * f.scale_m_per_px);
  if (sim && sim.sources.length && opacity) {
    const { nx, ny, res } = sim.grid;
    const img = colorizeGrid(sim.metrics[metric], nx, ny, colorScale(metric, true), opacity);
    for (let i = 0; i < sim.mask.length; i++) if (!sim.mask[i]) img.data[4 * i + 3] *= 0.18;
    const heat = document.createElement("canvas");
    heat.width = nx; heat.height = ny;
    heat.getContext("2d")!.putImageData(img, 0, 0);
    ctx.imageSmoothingEnabled = metric !== "cci";
    ctx.drawImage(heat, 0, 0, nx * res, ny * res);
    ctx.imageSmoothingEnabled = true;
  }
  ctx.lineWidth = 0.1;
  ctx.strokeStyle = "#19385560";
  for (const room of f.rooms) {
    ctx.beginPath();
    room.polygon.forEach(([x, y]) => ctx.lineTo(x, y));
    ctx.closePath();
    ctx.stroke();
  }
  if (showAps) for (const ap of f.aps) {
    ctx.beginPath();
    ctx.arc(ap.x, ap.y, 0.9, 0, Math.PI * 2);
    ctx.fillStyle = "#14385f44";
    ctx.fill();
    ctx.strokeStyle = "#ffffff";
    ctx.stroke();
  }
  ctx.globalCompositeOperation = "destination-out";
  ctx.fillStyle = "#000";
  for (const op of f.openings) {
    ctx.beginPath();
    op.polygon.forEach(([x, y]) => ctx.lineTo(x, y));
    ctx.closePath(); ctx.fill();
  }
  ctx.restore();
  texture.needsUpdate = true;
}

export function disposeModel(scene: THREE.Scene) {
  scene.traverse(obj => {
    if (obj instanceof THREE.Mesh || obj instanceof THREE.Line) {
      obj.geometry.dispose();
      if (obj instanceof THREE.InstancedMesh) obj.dispose();
      for (const m of [obj.material].flat()) { m.map?.dispose(); m.dispose(); }
    }
  });
  scene.clear();
}
