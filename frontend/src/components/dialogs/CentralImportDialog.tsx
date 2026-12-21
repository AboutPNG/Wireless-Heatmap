import { useRef, useState } from "react";
import { api } from "../../lib/api";
import { useEditor } from "../../store/editor";
import type { Project } from "../../types/project";
import { Field, KV, Modal, Pill, Select, Text, Toggle } from "../ui";

interface Report {
  floors: { name: string; level: number; width_m: number; depth_m: number; walls: number; image: boolean }[];
  walls: number;
  aps: number;
  materials: { central: string; central_db: number | null; material_id: string; loss_db: Record<string, number> }[];
  warnings: string[];
  alignment: string;
  channels: Record<string, number[]>;
  grid_resolution_m: number | null;
}

/** Import an HPE Aruba Networking Central floor-plan export (.zip with floorplans.json + images). */
export function CentralImportDialog({ onClose }: { onClose: () => void }) {
  const load = useEditor((s) => s.load);
  const inp = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [name, setName] = useState("");
  const [materialMode, setMaterialMode] = useState<"central" | "library">("central");
  const [zeroPower, setZeroPower] = useState<"default" | "disabled">("default");
  const [align, setAlign] = useState(true);
  const [domain, setDomain] = useState<"US" | "ETSI">("US");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ project: Project; report: Report } | null>(null);

  const run = async () => {
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      setResult(await api.upload("/api/import/aruba-central", file, file.name, {
        project_name: name, material_mode: materialMode, zero_power: zeroPower, align_floors: String(align), regulatory_domain: domain,
      }));
    } catch (e) {
      setError(String(e));
    }
    setBusy(false);
  };

  if (result) {
    const r = result.report;
    return (
      <Modal title="Aruba Central import complete" onClose={onClose} wide footer={<>
        <button onClick={onClose}>Close</button>
        <button className="primary" onClick={() => { load(result.project); onClose(); }}>Open project</button></>}>
        <KV rows={[
          ["Project", result.project.name],
          ["Floors", r.floors.map((f) => `${f.name} (${f.width_m} × ${f.depth_m} m, ${f.walls} walls${f.image ? "" : ", no image"})`).join(" · ")],
          ["Access points", String(r.aps)],
          ["Walls", String(r.walls)],
          ["Floor alignment", r.alignment],
          ["Channels in export", Object.entries(r.channels).map(([b, c]) => `${b} GHz: ${c.join(", ")}`).join(" · ") || "—"],
          ["Simulation grid", r.grid_resolution_m ? `${r.grid_resolution_m} m (chosen for floor size; change in Settings)` : "—"],
        ]} />
        <h4>Wall materials</h4>
        <table className="grid-table small">
          <thead><tr><th>Central wall type</th><th>Central dB</th><th>Imported as</th><th>2.4 / 5 / 6 GHz</th></tr></thead>
          <tbody>{r.materials.map((m) => (
            <tr key={m.central}><td>{m.central}</td><td>{m.central_db ?? "—"}</td><td>{m.material_id}</td>
              <td>{m.loss_db["2.4"]} / {m.loss_db["5"]} / {m.loss_db["6"]}</td></tr>))}</tbody>
        </table>
        {r.warnings.length > 0 && (
          <>
            <h4>Review before relying on results <Pill tone="warn">{r.warnings.length}</Pill></h4>
            <ul className="small">{r.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>
          </>
        )}
      </Modal>
    );
  }

  return (
    <Modal title="Import from Aruba Central" onClose={onClose} footer={<>
      <button onClick={onClose}>Cancel</button>
      <button className="primary" disabled={!file || busy} onClick={run}>{busy ? "Importing…" : "Import"}</button></>}>
      <div className="dropzone" onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => { e.preventDefault(); const f = e.dataTransfer.files[0]; if (f) setFile(f); }}
        onClick={() => inp.current?.click()}>
        <input ref={inp} type="file" accept=".zip,.json" hidden onChange={(e) => e.target.files?.[0] && setFile(e.target.files[0])} />
        {file ? <strong>{file.name}</strong> : <span>Drop the Central floor-plan export (.zip) here or click to browse</span>}
        <span className="muted small">Floors, plan images, scale, walls (with Central's materials), AP positions, models, channels and power</span>
      </div>
      <Field label="Project name" hint="defaults to the Central project name"><Text value={name} onChange={setName} placeholder="optional" /></Field>
      <Field label="Wall materials">
        <Select value={materialMode} onChange={setMaterialMode} options={[
          { value: "central", label: "Keep Central's attenuation (flat dB, same in every band)" },
          { value: "library", label: "Map to built-in materials (frequency-dependent)" }]} />
      </Field>
      <Field label="Radios exported with 0 dBm transmit power">
        <Select value={zeroPower} onChange={setZeroPower} options={[
          { value: "default", label: "Treat as automatic power – use the default for the band" },
          { value: "disabled", label: "Treat as radio off – import disabled" }]} />
      </Field>
      <div className="row2">
        <Field label="Regulatory domain"><Select value={domain} onChange={setDomain} options={[{ value: "US", label: "United States (FCC)" }, { value: "ETSI", label: "Europe (ETSI)" }]} /></Field>
        <div className="btn-col"><Toggle checked={align} onChange={setAlign} label="Align floors using Central's geo anchors" /></div>
      </div>
      {error && <p className="warn">{error}</p>}
    </Modal>
  );
}
