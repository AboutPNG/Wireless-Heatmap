import { useState } from "react";
import { api } from "../../lib/api";
import { newFloor, uid } from "../../lib/factory";
import { useEditor } from "../../store/editor";
import { Field, Modal, Num, Text } from "../ui";

const DEFAULT_TILES = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";

function lonLatToTile(lon: number, lat: number, z: number) {
  const n = 2 ** z;
  const x = ((lon + 180) / 360) * n;
  const r = (lat * Math.PI) / 180;
  const y = ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n;
  return { x, y };
}

export function GisDialog({ onClose }: { onClose: () => void }) {
  const st = useEditor();
  const [lat, setLat] = useState(37.4219);
  const [lon, setLon] = useState(-122.0841);
  const [zoom, setZoom] = useState(18);
  const [tilesW, setTilesW] = useState(4);
  const [tilesH, setTilesH] = useState(3);
  const [tmpl, setTmpl] = useState(() => {
    try { return localStorage.getItem("arubaplan.tileUrl") ?? DEFAULT_TILES; } catch { return DEFAULT_TILES; }
  });
  const [name, setName] = useState("Campus outdoor");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const safeLat = Math.max(-85, Math.min(85, lat));
  const mPerPx = (156543.03392 * Math.cos((safeLat * Math.PI) / 180)) / 2 ** zoom;

  const build = async () => {
    const projectId = st.project?.id;
    if (!projectId) return;
    setBusy(true);
    setErr(null);
    try {
      try { localStorage.setItem("arubaplan.tileUrl", tmpl); } catch { /* ignore */ }
      const c = lonLatToTile(lon, safeLat, zoom);
      const x0 = Math.floor(c.x - tilesW / 2), y0 = Math.floor(c.y - tilesH / 2);
      const canvas = document.createElement("canvas");
      canvas.width = tilesW * 256;
      canvas.height = tilesH * 256;
      const ctx = canvas.getContext("2d")!;
      const jobs: Promise<void>[] = [];
      for (let ty = 0; ty < tilesH; ty++) for (let tx = 0; tx < tilesW; tx++) {
        const url = tmpl.replace("{z}", String(zoom)).replace("{x}", String(x0 + tx)).replace("{y}", String(y0 + ty));
        jobs.push(new Promise((res, rej) => {
          const img = new Image();
          img.crossOrigin = "anonymous";
          img.onload = () => { ctx.drawImage(img, tx * 256, ty * 256); res(); };
          img.onerror = () => rej(new Error(`tile failed: ${url}`));
          img.src = url;
        }));
      }
      await Promise.all(jobs);
      ctx.fillStyle = "rgba(255,255,255,0.8)";
      ctx.fillRect(canvas.width - 200, canvas.height - 16, 200, 16);
      ctx.fillStyle = "#333";
      ctx.font = "11px sans-serif";
      ctx.fillText("© OpenStreetMap contributors", canvas.width - 195, canvas.height - 4);
      const blob = await new Promise<Blob>((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error("failed to encode map canvas"))), "image/png"));
      const r = await api.upload<{ asset_id: string; width_px: number; height_px: number }>("/api/floorplans/import", blob, "campus.png", { project_id: projectId });
      const cur = useEditor.getState().project;
      if (!cur || cur.id !== projectId) return;
      const bId = uid("b_");
      const f = newFloor({ building_id: bId, name, outdoor: true, geo: { lat: safeLat, lon, zoom }, scale_m_per_px: mPerPx,
        image: { asset_id: r.asset_id, width_px: r.width_px, height_px: r.height_px, mime: "image/png" },
        width_m: r.width_px * mPerPx, depth_m: r.height_px * mPerPx, slab_material_id: "wood_floor" });
      st.mutate((d) => {
        d.buildings.push({ id: bId, name: "Campus (outdoor)", address: `${safeLat.toFixed(5)}, ${lon.toFixed(5)}` });
        d.floors.push(f);
        d.settings.max_range_m = Math.max(d.settings.max_range_m, 400);
      });
      st.set("floorId", f.id);
      st.notify("success", `Campus map imported at ${(1 / mPerPx).toFixed(2)} px/m. Set the environment to “Outdoor campus” in Settings for outdoor-only projects.`);
      onClose();
    } catch (e) {
      setErr(`${e}. The tile server must allow cross-origin requests; you can also import a georeferenced image instead.`);
    }
    setBusy(false);
  };

  return (
    <Modal title="Campus / outdoor map" onClose={onClose} footer={<><button onClick={onClose}>Cancel</button><button className="primary" disabled={busy} onClick={build}>{busy ? "Fetching tiles…" : "Create outdoor area"}</button></>}>
      <div className="row2">
        <Field label="Latitude"><Num value={lat} step={0.0001} min={-85} max={85} onChange={setLat} /></Field>
        <Field label="Longitude"><Num value={lon} step={0.0001} min={-180} max={180} onChange={setLon} /></Field>
      </div>
      <div className="row3">
        <Field label="Zoom (15–19)"><Num value={zoom} min={14} max={19} onChange={(v) => setZoom(Math.round(v))} /></Field>
        <Field label="Tiles wide"><Num value={tilesW} min={1} max={12} onChange={(v) => setTilesW(Math.round(v))} /></Field>
        <Field label="Tiles high"><Num value={tilesH} min={1} max={12} onChange={(v) => setTilesH(Math.round(v))} /></Field>
      </div>
      <Field label="Tile URL template" hint="any XYZ tile service you are licensed to use (satellite imagery requires a provider key)"><Text value={tmpl} onChange={setTmpl} /></Field>
      <Field label="Area name"><Text value={name} onChange={setName} /></Field>
      <p className="muted small">Scale is derived from Web Mercator: {mPerPx.toFixed(3)} m/px → area ≈ {(tilesW * 256 * mPerPx).toFixed(0)} × {(tilesH * 256 * mPerPx).toFixed(0)} m.
        Place outdoor APs (AP-675) and set mesh roles in the AP inspector; mesh link budgets are in the Review tab.</p>
      {err && <p className="warn small">{err}</p>}
    </Modal>
  );
}
