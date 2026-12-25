import { useState } from "react";
import { api } from "../../lib/api";
import { useEditor } from "../../store/editor";
import type { Band } from "../../types/project";
import { Field, Modal, Pill, Select, Tabs, Toggle } from "../ui";

export function ChannelDialog({ onClose }: { onClose: () => void }) {
  const st = useEditor();
  const p = st.project!;
  const [tab, setTab] = useState<"channels" | "power">("channels");
  const [band, setBand] = useState<Band>(st.band);
  const [allowDfs, setAllowDfs] = useState(true);
  const [weather, setWeather] = useState(true);
  const [unii4, setUnii4] = useState(false);
  const [width, setWidth] = useState<string>("auto");
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<any | null>(null);
  const [pw, setPw] = useState<any | null>(null);
  const [balance, setBalance] = useState(true);

  const runChannels = async () => {
    setBusy(true);
    try {
      setRes(await api.post("/api/optimize/channels", { project: p, band, allow_dfs: allowDfs, exclude_weather: weather, unii4, width: width === "auto" ? "auto" : +width }));
    } catch (e) { st.notify("error", String(e)); }
    setBusy(false);
  };
  const runPower = async () => {
    setBusy(true);
    try { setPw(await api.post("/api/optimize/power", { project: p, band })); } catch (e) { st.notify("error", String(e)); }
    setBusy(false);
  };
  const applyChannels = () => {
    const by = new Map(res.assignments.map((a: any) => [`${a.ap_id}|${a.slot}`, a]));
    const disable = new Set((res.disable_recommendations ?? []).map((d: any) => `${d.ap_id}|${d.slot}`));
    st.mutate((d) => {
      for (const f of d.floors) for (const ap of f.aps) for (const r of ap.radios) {
        const a: any = by.get(`${ap.id}|${r.slot}`);
        if (a && r.band === band) { r.channel = a.channel; r.width = a.width; }
        if (disable.has(`${ap.id}|${r.slot}`) && r.band === "2.4") r.enabled = false;
      }
    });
    st.notify("success", `Applied ${band} GHz channel plan to ${res.assignments.length} radios.`);
    onClose();
  };
  const applyPower = () => {
    const by = new Map(pw.changes.map((c: any) => [`${c.ap_id}|${c.slot}`, c]));
    const b24 = new Map((pw.balanced_24 ?? []).map((c: any) => [c.ap_id, c.tx_power_dbm]));
    st.mutate((d) => {
      for (const f of d.floors) for (const ap of f.aps) for (const r of ap.radios) {
        const c: any = by.get(`${ap.id}|${r.slot}`);
        if (c && r.band === band) r.tx_power_dbm = c.tx_power_dbm;
        if (balance && r.band === "2.4" && b24.has(ap.id)) r.tx_power_dbm = b24.get(ap.id) as number;
      }
    });
    st.notify("success", "Applied transmit power plan.");
    onClose();
  };

  return (
    <Modal title="RF planning" onClose={onClose} wide footer={<>
      <button onClick={onClose}>Close</button>
      {tab === "channels" ? <><button disabled={busy} onClick={runChannels}>{busy ? "Planning…" : "Plan channels"}</button><button className="primary" disabled={!res?.assignments?.length || busy} onClick={applyChannels}>Apply</button></>
        : <><button disabled={busy} onClick={runPower}>{busy ? "Planning…" : "Plan power"}</button><button className="primary" disabled={!pw || busy} onClick={applyPower}>Apply</button></>}
    </>}>
      <Tabs value={tab} onChange={setTab} tabs={[{ id: "channels", label: "Channel plan" }, { id: "power", label: "Transmit power" }]} />
      <div className="seg">{(["2.4", "5", "6"] as Band[]).map((b) => <button key={b} className={band === b ? "active" : ""} onClick={() => { setBand(b); setWidth("auto"); setRes(null); setPw(null); }}>{b} GHz</button>)}</div>
      {tab === "channels" && (
        <>
          <div className="row3">
            {band === "5" && <Toggle checked={allowDfs} onChange={setAllowDfs} label="Allow DFS channels" />}
            {band === "5" && <Toggle checked={weather} onChange={setWeather} label="Exclude 120–128 (weather radar)" />}
            {band === "5" && p.regulatory_domain === "US" && <Toggle checked={unii4} onChange={setUnii4} label="UNII-4 (169–177)" />}
            {band !== "2.4" && <Field label="Width"><Select value={width} onChange={v => {setWidth(v); setRes(null);}} options={[{ value: "auto", label: "Auto (maximise capacity)" }, ...(band === "6" ? [20, 40, 80, 160, 320] : [20, 40, 80, 160]).map((w) => ({ value: String(w), label: `${w} MHz` }))]} /></Field>}
          </div>
          <p className="muted small">{band === "2.4" ? "Uses 1/6/11 only and recommends 2.4 GHz radios to disable where they add contention without coverage benefit." :
            band === "6" ? "Primaries are placed on preferred scanning channels (PSC) so 6 GHz clients discover APs quickly." :
              "DFS-aware: non-DFS channels are preferred (strongly in voice designs) and DFS is used only when it lowers contention."}</p>
          {res && res.assignments?.length > 0 && (
            <>
              <p>Chosen width <strong>{res.width} MHz</strong> · interference cost {res.cost_before} → <strong>{res.cost_after}</strong> m²·overlap · {res.dfs_radios} DFS radios</p>
              {res.widths_evaluated?.length > 1 && <p className="muted small">Width scores: {res.widths_evaluated.map((w: any) => `${w.width} MHz → ${w.score} (contention ${w.avg_contention_pct}%)`).join(" · ")}</p>}
              <div className="scroll">
                <table className="grid-table small"><thead><tr><th>AP</th><th>Before</th><th>After</th><th>DFS</th><th>Contention</th></tr></thead>
                  <tbody>{res.assignments.map((a: any) => (
                    <tr key={`${a.ap_id}:${a.slot}`}><td>{a.ap_name}</td><td>{a.previous.channel}/{a.previous.width}</td><td><strong>{a.channel}/{a.width}</strong></td>
                      <td>{a.dfs ? "yes" : ""}</td><td><Pill tone={a.contention_pct < 10 ? "good" : a.contention_pct < 30 ? "warn" : "bad"}>{a.contention_pct}%</Pill></td></tr>))}</tbody></table>
              </div>
              {res.conflicts?.length > 0 && <><h4>Remaining conflicts</h4><ul className="small">{res.conflicts.slice(0, 10).map((c: any, i: number) => <li key={i}>{c.type}: {c.a} (ch {c.channel_a}) ↔ {c.b} (ch {c.channel_b}) – {c.share_pct}% of cells</li>)}</ul></>}
              {res.disable_recommendations?.length > 0 && <><h4>Disable 2.4 GHz radios (applied with the plan)</h4><ul className="small">{res.disable_recommendations.map((d: any) => <li key={d.ap_id}>{d.ap_name} – coverage stays {d.coverage_pct_after}%, avg co-channel APs → {d.avg_cochannel_after}</li>)}</ul></>}
            </>
          )}
          {res && !res.assignments?.length && <p className="warn">{res.message}</p>}
        </>
      )}
      {tab === "power" && (
        <>
          <p className="muted small">Steps each radio down from its current power while every floor still meets the coverage goal (and secondary coverage for voice/HD). Reduces overlap and co-channel contention.</p>
          {band === "5" && <Toggle checked={balance} onChange={setBalance} label="Also set 2.4 GHz 6 dB below 5 GHz (balanced cells)" />}
          {pw && pw.changes && (
            <>
              <p>Coverage after: <strong>{pw.coverage_pct}%</strong>{pw.secondary_pct !== null ? ` · secondary ${pw.secondary_pct}%` : ""} · APs above target per point {pw.avg_aps_above_target_before} → <strong>{pw.avg_aps_above_target_after}</strong></p>
              <div className="scroll">
                <table className="grid-table small"><thead><tr><th>AP</th><th>Before</th><th>After</th><th>EIRP</th></tr></thead>
                  <tbody>{pw.changes.map((c: any) => <tr key={`${c.ap_id}:${c.slot}`}><td>{c.ap_name}</td><td>{c.previous_dbm} dBm</td><td><strong>{c.tx_power_dbm} dBm</strong></td><td>{c.eirp_dbm} dBm</td></tr>)}</tbody></table>
              </div>
            </>
          )}
        </>
      )}
    </Modal>
  );
}
