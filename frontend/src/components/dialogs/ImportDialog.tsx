import { useEffect, useRef, useState } from "react";
import { api, loadPlan } from "../../lib/api";
import { uid } from "../../lib/factory";
import { currentFloor, useEditor } from "../../store/editor";
import type { Pt } from "../../types/project";
import { Field, Modal, Num, Select, Toggle } from "../ui";

const ACCEPT = ".png,.jpg,.jpeg,.webp,.pdf,.tif,.tiff,.svg,.dxf";

interface ImportResult {
  asset_id: string; width_px: number; height_px: number; pages: number; hint_m_per_px?: number;
  layers?: string[]; units?: string; scale_m_per_px?: number | null; walls?: { points: Pt[]; layer: string }[];
}

async function rasteriseSvg(file: File, longEdge = 4000): Promise<Blob> {
  const text = await file.text();
  const url = URL.createObjectURL(new Blob([text], { type: "image/svg+xml" }));
  try {
    const img = await new Promise<HTMLImageElement>((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
    const w0 = img.naturalWidth || 1600, h0 = img.naturalHeight || 1000;
    const k = longEdge / Math.max(w0, h0);
    const c = document.createElement("canvas");
    c.width = Math.round(w0 * k); c.height = Math.round(h0 * k);
    const ctx = c.getContext("2d")!;
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(img, 0, 0, c.width, c.height);
    return await new Promise<Blob>((res) => c.toBlob((b) => res(b!), "image/png"));
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function ImportDialog({ onClose }: { onClose: () => void }) {
  const st = useEditor();
  const floor = currentFloor(st)!;
  const [file, setFile] = useState<File | null>(null);
  const [page, setPage] = useState(1);
  const [dpi, setDpi] = useState(150);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [wallLayers, setWallLayers] = useState<string[]>([]);
  const [importWalls, setImportWalls] = useState(true);
  const [wallMat, setWallMat] = useState("drywall");
  const [replace, setReplace] = useState(true);
  const inp = useRef<HTMLInputElement>(null);
  const uploadSeq = useRef(0);
  const ext = file?.name.split(".").pop()?.toLowerCase() ?? "";

  const upload = async (f: File, pg = page, layers = wallLayers, dpiVal = dpi) => {
    const seq = ++uploadSeq.current;
    setBusy(true);
    setError(null);
    try {
      let body: Blob = f, name = f.name;
      if (f.name.toLowerCase().endsWith(".svg")) { body = await rasteriseSvg(f); name = f.name + ".png"; }
      const r = await api.upload<ImportResult>("/api/floorplans/import", body, name,
        { page: String(pg - 1), dpi: String(dpiVal), wall_layers: layers.join(","), project_id: st.project!.id });
      if (seq !== uploadSeq.current) return;
      setResult(r);
      if (r.layers && !layers.length) setWallLayers(r.layers.filter((l) => /wall/i.test(l)));
    } catch (e) {
      if (seq === uploadSeq.current) setError(String(e));
    }
    if (seq === uploadSeq.current) setBusy(false);
  };

  const selectFile = (f: File) => {
    setFile(f);
    setPage(1);
    setWallLayers([]);
    setResult(null);
    setError(null);
    upload(f, 1, [], dpi);
  };

  const apply = () => {
    if (!result) return;
    const scale = result.scale_m_per_px ?? (floor.image ? floor.scale_m_per_px : 0.05);
    st.mutateFloor((f) => {
      f.image = { asset_id: result.asset_id, width_px: result.width_px, height_px: result.height_px, mime: "image/png" };
      f.scale_m_per_px = scale;
      f.width_m = Math.round(result.width_px * scale * 100) / 100;
      f.depth_m = Math.round(result.height_px * scale * 100) / 100;
      if (replace && result.walls?.length) f.walls = [];
      if (importWalls && result.walls && wallLayers.length) {
        for (const w of result.walls) if (wallLayers.includes(w.layer)) f.walls.push({ id: uid("w_"), points: w.points, material_id: wallMat, layers: [], bottom_m: 0, top_m: null });
      }
    });
    window.dispatchEvent(new Event("arubaplan:fit"));
    if (!result.scale_m_per_px) {
      st.set("tool", "scale");
      st.notify("info", "Plan imported. Now click both ends of a known dimension to set the scale.");
    } else st.notify("success", `DXF imported in ${result.units} with automatic scale and ${result.walls?.length ?? 0} wall segments.`);
    onClose();
  };

  return (
    <Modal title={`Import floor plan — ${floor.name}`} onClose={onClose} wide footer={<>
      <button onClick={onClose}>Cancel</button>
      <button className="primary" disabled={!result || busy} onClick={apply}>Use this plan</button></>}>
      <div className="dropzone" onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => { e.preventDefault(); const f = e.dataTransfer.files[0]; if (f) selectFile(f); }}
        onClick={() => inp.current?.click()}>
        <input ref={inp} type="file" accept={ACCEPT} hidden onChange={(e) => { const f = e.target.files?.[0]; e.currentTarget.value = ""; if (f) selectFile(f); }} />
        {file ? <strong>{file.name}</strong> : <span>Drop a floor plan here or click to browse</span>}
        <span className="muted small">PNG · JPG · WEBP · PDF · TIFF · SVG · CAD DXF</span>
      </div>
      {(ext === "pdf" || ext === "tif" || ext === "tiff") && (
        <div className="row2">
          <Field label={`Page${result ? ` (of ${result.pages})` : ""}`}><Num value={page} min={1} max={result?.pages ?? 999} onChange={(v) => { setPage(v); if (file) upload(file, v, wallLayers, dpi); }} /></Field>
          {ext === "pdf" && <Field label="Render DPI"><Num value={dpi} min={72} max={400} step={25} onChange={(v) => { setDpi(v); if (file) upload(file, page, wallLayers, v); }} /></Field>}
        </div>
      )}
      {busy && <p className="muted">Processing…</p>}
      {error && <p className="warn">{error}</p>}
      {result && (
        <div className="import-preview">
          <PlanPreview id={result.asset_id} />
          <div>
            <p>{result.width_px} × {result.height_px} px{result.pages > 1 ? ` · ${result.pages} pages` : ""}</p>
            {result.scale_m_per_px ? <p className="good">Scale from DXF units ({result.units}): {(1 / result.scale_m_per_px).toFixed(1)} px/m</p>
              : <p className="muted">You will calibrate the scale after import (click two points of a known length).</p>}
            {result.layers && (
              <>
                <Field label="Wall layers (DXF)">
                  <div className="chips">{result.layers.map((l) => (
                    <label key={l} className="chip"><input type="checkbox" checked={wallLayers.includes(l)}
                      onChange={(e) => { const next = e.target.checked ? [...wallLayers, l] : wallLayers.filter((x) => x !== l); setWallLayers(next); if (file) upload(file, page, next); }} />{l}</label>))}</div>
                </Field>
                <Toggle checked={importWalls} onChange={setImportWalls} label={`Create ${result.walls?.length ?? 0} walls from these layers`} />
                <Field label="Wall material">
                  <Select value={wallMat} onChange={setWallMat} options={[["drywall", "Drywall"], ["concrete_block", "Concrete block"], ["brick", "Brick"], ["reinforced_concrete", "Reinforced concrete"], ["metal_stud", "Metal stud"]].map(([v, l]) => ({ value: v, label: l }))} />
                </Field>
                <Toggle checked={replace} onChange={setReplace} label="Replace existing walls on this floor" />
              </>
            )}
            {result.hint_m_per_px && <p className="muted small">PDF hint: at 1:1 print scale this is {(1 / result.hint_m_per_px).toFixed(1)} px/m (architectural drawings are usually scaled – calibrate anyway).</p>}
          </div>
        </div>
      )}
    </Modal>
  );
}

function PlanPreview({ id }: { id: string }) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let active = true;
    loadPlan(id).then(img => {
      if (!active || !host.current) return;
      img.alt = "Imported plan preview";
      host.current.replaceChildren(img);
    }).catch(() => { if (active && host.current) host.current.textContent = "Preview unavailable"; });
    return () => { active = false; host.current?.replaceChildren(); };
  }, [id]);
  return <div ref={host} />;
}
