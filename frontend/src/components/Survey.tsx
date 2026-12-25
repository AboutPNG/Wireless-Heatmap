import { useEffect, useRef, useState } from "react";
import { api, downloadBlob } from "../lib/api";
import { currentFloor, useEditor } from "../store/editor";
import type { Calibration, Reading } from "../types/project";
import { Field, Select, KV } from "./ui";

interface Preview { fit: Calibration; training_db: number; folds: number; locations: number }
const header = "ap_id,slot,x_m,y_m,rssi_dbm";

export function Survey() {
  const st = useEditor(), p = st.project!, floor = currentFloor(st)!;
  const band = st.band, applied = p.settings.calibration?.[band];
  const rows = (floor.readings ?? []).filter(r => r.band === band);
  const radios = floor.aps.flatMap(a => a.radios.filter(r => r.enabled && r.mode === "access" && r.band === band)
    .map(r => ({ id: a.id, name: a.name, slot: r.slot, value: a.id+"|"+r.slot, label: a.name+" · ch "+r.channel })));
  const [selected, choose] = useState("");
  const radio = radios.find(r => r.value === selected) ?? radios[0];
  const [reading, setReading] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const summary = useRef<HTMLDivElement>(null);
  useEffect(() => { if (preview) summary.current?.scrollIntoView({block:"nearest"}); }, [preview]);
  const file = useRef<HTMLInputElement>(null);
  const point = st.inspect;
  const valid = point && point[0]>=0 && point[1]>=0 && point[0]<=floor.width_m && point[1]<=floor.depth_m;
  const rssi = Number(reading);
  useEffect(() => {
    setPreview(null); setError(""); setBusy(false);
  }, [p.floors, p.settings, p.materials, p.ap_overrides, p.regulatory_domain]);
  const append = (samples: Reading[]) => {
    if (!samples.length || rows.length + samples.length > 1000) {
      setError("Add between 1 and 1,000 readings per band."); return;
    }
    if (currentFloor(useEditor.getState()) !== floor) return;
    st.mutateFloor(f => { (f.readings ??= []).push(...samples); });
    setReading("");
  };
  const run = async () => {
    setBusy(true); setError(""); setPreview(null);
    try {
      const res = await api.post<Preview>("/api/simulate/calibrate", { project:p, floor_id:floor.id, band }, AbortSignal.timeout(60000));
      const now = useEditor.getState().project;
      if (now?.floors === p.floors && now.settings === p.settings) setPreview(res);
    } catch (e) { setError(String(e)); }
    finally { setBusy(false); }
  };
  const importFile = async (f: File) => {
    try {
      if (f.size > 256000) throw Error("CSV file is too large.");
      const [first,...lines] = (await f.text()).trim().split(/\r?\n/);
      if (first.trim() !== header) throw Error("Use the header from the CSV template.");
      append(lines.map((line,i) => {
        const parts = line.split(",").map(v=>v.trim());
        const [id,slot,x,y,power] = parts;
        const matches = radios.filter(a => (a.id===id || a.name===id) && a.slot===Number(slot));
        if (parts.length!==5 || !parts.every(Boolean) || matches.length!==1 ||
          !(+x>=0 && +x<=floor.width_m && +y>=0 && +y<=floor.depth_m && +power>=-120 && +power<=-1))
          throw Error("Check AP, slot, coordinates and signal on line "+(i+2)+".");
        return {ap_id:matches[0].id,slot:+slot,x:+x,y:+y,rssi:+power,band};
      }));
    } catch(e) { setError(String(e)); }
  };
  const exportFile = () => {
    const body = rows.length ? rows.map(r=>[r.ap_id,r.slot,r.x,r.y,r.rssi]) : radios.map(a=>[a.id,a.slot,"","",""]);
    const csv = [header,...body.map(row=>row.join(","))].join("\n");
    downloadBlob(new Blob([csv],{type:"text/csv"}), "arktic-survey-"+band+"GHz.csv");
  };
  const apply = (fit?: Calibration) => {
    st.mutate(d => {
      const all = d.settings.calibration ??= {};
      if (fit) all[band] = fit;
      else delete all[band];
    });
    st.notify("success", band+" GHz calibration "+(fit ? "applied" : "removed")+" across the project.");
  };
  return <div className="survey">
    <h3>RF calibration · {band} GHz</h3>
    {applied && <div className="survey-note">Active across all floors · {applied.offset_db} dB at 10 m · {applied.slope_db} dB/decade
      <button onClick={()=>apply()}>Reset {band} GHz</button></div>}
    <p>Click the map at each survey location. Record the signal from the selected radio at {p.settings.rx_height_m} m receiver height.</p>
    {st.tool !== "survey" && <button onClick={()=>st.set("tool","survey")}>Pick locations</button>}
    {!!radio && <>
      <Field label="Survey radio"><Select value={radio.value} options={radios} onChange={choose}/></Field>
      <div className="muted small">{valid ? point.map(v=>v.toFixed(2)+" m").join(" × ") : "Choose a point inside the floor."} · Slot {radio.slot}</div>
      <div className="row">
        <input type="number" aria-label="Measured RSSI" value={reading} min={-120} max={-1} placeholder="RSSI in dBm" onChange={e=>setReading(e.target.value)} />
        <button disabled={!valid || !(rssi>=-120 && rssi<=-1)} onClick={()=>point && append([{ap_id:radio.id,slot:radio.slot,band,x:point[0],y:point[1],rssi}])}>Add reading</button>
      </div>
    </>}
    {!radio && <p className="warn">Enable an access radio on this floor and band.</p>}
    <h4>{rows.length} readings · {floor.name}</h4>
    <div className="row"><button onClick={exportFile}>{rows.length ? "Export CSV" : "CSV template"}</button>
      <button disabled={!radio} onClick={()=>file.current?.click()}>Import CSV</button>
      <input ref={file} hidden type="file" accept=".csv" aria-label="Survey CSV" onChange={e=>{ const f=e.target.files?.[0]; e.target.value=""; if(f) void importFile(f); }}/>
    </div>
    <p className="small muted">CSV uses AP ID or unique name, slot, x and y in metres from the top left, and RSSI in dBm. Use the current floor and band.</p>
    {!!rows.length && <div className="survey-table"><table className="grid-table small">
      <thead><tr><th>Radio</th><th>Location</th><th>dBm</th><th/></tr></thead>
      <tbody>{rows.map((r,i)=><tr key={i}><td>{radios.find(a=>a.id===r.ap_id && a.slot===r.slot)?.name ?? "Missing"}</td>
        <td>{+r.x.toFixed(1)}, {+r.y.toFixed(1)}</td><td>{+r.rssi.toFixed(1)}</td>
        <td><button aria-label={"Remove reading "+(i+1)} onClick={()=>st.mutateFloor(f=>{f.readings!.splice(floor.readings!.indexOf(r),1);})}>×</button></td>
      </tr>)}</tbody></table></div>}
    <p className="small muted">Use at least three locations. Six or more samples over a wide range of distances allow a distance correction.</p>
    <button className="primary" disabled={rows.length<3 || busy} onClick={run}>{busy?"Fitting…":"Preview calibration"}</button>
    {error && <p role="alert" className="failure">{error}</p>}
    {preview && <div ref={summary}>
      <h4>Prediction error · {preview.locations} locations</h4>
      <KV rows={[["Original RMSE", preview.fit.before_db+" dB"],["Fitted RMSE",preview.training_db+" dB"],
        [preview.folds+"-fold validation",preview.fit.validation_db+" dB"],["At 10 m",preview.fit.offset_db+" dB"],
        ["Distance correction",preview.fit.slope_db+" dB/decade"]]}/>
      {preview.fit.validation_db >= preview.fit.before_db && <p className="warn">Validation did not improve. Check the readings before applying.</p>}
      <p className="small">This replaces the {band} GHz correction on every floor. Refit after changing the APs, materials or scale.</p>
      <button className="primary" onClick={()=>apply(preview.fit)}>Apply to project</button>
    </div>}
  </div>;
}
