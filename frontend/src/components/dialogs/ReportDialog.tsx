import { useState } from "react";
import { api, downloadBlob } from "../../lib/api";
import { METRICS } from "../../render/colormap";
import { useEditor } from "../../store/editor";
import type { Band } from "../../types/project";
import { Field, Modal, Text, Toggle } from "../ui";

export function ReportDialog({ onClose }: { onClose: () => void }) {
  const st = useEditor();
  const p = st.project!;
  const [bands, setBands] = useState<Band[]>(["5", "6"]);
  const [metrics, setMetrics] = useState<string[]>(["rssi", "snr", "data_rate", "cci", "capacity"]);
  const [author, setAuthor] = useState("");
  const [roaming, setRoaming] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const toggle = <T,>(list: T[], v: T) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

  const gen = async (fmt: "pdf" | "docx" | "xlsx") => {
    setBusy(fmt.toUpperCase());
    try {
      const { blob, filename } = await api.blob(`/api/reports/${fmt}`, { project: p, options: { bands, metrics, author, include_roaming: roaming } });
      downloadBlob(blob, filename);
    } catch (e) { st.notify("error", `Report failed: ${e}`); }
    setBusy(null);
  };
  const png = () => {
    const layers = document.querySelectorAll<HTMLCanvasElement>(".map-wrap canvas");
    if (!layers.length) { st.notify("info", "Open the Design view to export the current map as PNG."); return; }
    const c = document.createElement("canvas");
    c.width = layers[0].width; c.height = layers[0].height;
    const ctx = c.getContext("2d")!;
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, c.width, c.height);
    layers.forEach((l) => ctx.drawImage(l, 0, 0));
    c.toBlob((b) => b && downloadBlob(b, `${p.name} - ${st.band}GHz - ${st.metric}.png`), "image/png");
  };

  return (
    <Modal title="Reports & export" onClose={onClose} footer={<button onClick={onClose}>Close</button>}>
      <Field label="Prepared by"><Text value={author} onChange={setAuthor} placeholder="Engineer name / company" /></Field>
      <Field label="Bands">
        <div className="chips">{(["2.4", "5", "6"] as Band[]).map((b) => <label key={b} className="chip"><input type="checkbox" checked={bands.includes(b)} onChange={() => setBands(toggle(bands, b))} />{b} GHz</label>)}</div>
      </Field>
      <Field label="Heatmaps per floor and band">
        <div className="chips">{METRICS.filter((m) => !["channel", "serving", "requirements"].includes(m.id)).map((m) => (
          <label key={m.id} className="chip"><input type="checkbox" checked={metrics.includes(m.id)} onChange={() => setMetrics(toggle(metrics, m.id))} />{m.label}</label>))}</div>
      </Field>
      <Toggle checked={roaming} onChange={setRoaming} label="Include roaming analysis for walk paths" />
      <p className="muted small">Reports include customer & building information, AP inventory / BOM, heatmaps with legends, coverage statistics,
        capacity analysis, channel plan, roaming, multi-floor bleed-through, recommendations and methodology.</p>
      <div className="btn-row">
        <button className="primary" disabled={!!busy} onClick={() => gen("pdf")}>PDF report</button>
        <button disabled={!!busy} onClick={() => gen("docx")}>Word (.docx)</button>
        <button disabled={!!busy} onClick={() => gen("xlsx")}>Excel (.xlsx)</button>
        <button disabled={!!busy} onClick={png}>PNG (current view)</button>
        <button disabled={!!busy} onClick={async () => {
          setBusy("EXPORT");
          try { await api.exportProject(p.id, `${p.name}.wlanplan`); }
          catch (e) { st.notify("error", `Export failed: ${e}`); }
          setBusy(null);
        }}>Project file (.wlanplan)</button>
      </div>
      {busy && <p className="muted">Generating {busy}… large projects can take a minute.</p>}
    </Modal>
  );
}
