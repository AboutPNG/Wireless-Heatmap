import { useMemo } from "react";
import { categoricalColor, colorScale, metricDef } from "../render/colormap";
import { useEditor } from "../store/editor";
import { useSim } from "../store/sim";

export function Legend() {
  const metric = useEditor((s) => s.metric);
  const band = useEditor((s) => s.band);
  const p = useEditor((s) => s.project)!;
  const floorId = useEditor((s) => s.floorId);
  const sim = useSim((s) => (s.floorId === floorId ? s.result?.sims[band] : undefined));
  const visible = useEditor(s => s.view.showHeat);
  const gradient = useEditor(s => s.view.continuousRssi);
  const md = metricDef(colorScale(metric, gradient));
  const cats = useMemo(() => {
    if (md.kind !== "categorical" || !sim) return [];
    if (metric === "channel") return [...new Set(sim.sources.map((s) => s.channel))].sort((a, b) => a - b).map((c) => ({ v: c, label: `ch ${c}` }));
    return sim.sources.map((s, i) => ({ v: i, label: s.apName })).slice(0, 24);
  }, [md.kind, sim, metric]);
  if (!visible) return null;
  return (
    <div className="legend" aria-label="Heatmap legend">
      <div className="legend-title">{md.label} · {band} GHz {md.unit && <span className="muted">({md.unit})</span>}</div>
      {metric === "rssi" && <button className="small scale-choice" onClick={() => useEditor.getState().setView({ continuousRssi: !gradient })}>
        {gradient ? "Show thresholds" : "Show gradient"}</button>}
      <div className="legend-items">
        {md.kind !== "categorical" && [...md.stops].reverse().map(([v, c, label]) => (
          <span key={v} className="legend-item"><i style={{ background: c }} />{label}</span>
        ))}
        {cats.map((c) => {
          const [r, g, b] = categoricalColor(c.v);
          return <span key={c.v} className="legend-item"><i style={{ background: `rgb(${r},${g},${b})` }} />{c.label}</span>;
        })}
      </div>
      {p.settings.calibration?.[band] && <span className="small">Survey correction active · {band} GHz</span>}
      {metric === "mlo_phy" && <div className="legend-foot muted">{band === "2.4" ? "Choose 5 or 6 GHz to see paired links." : p.settings.reference_phy === "ax" ? "Select a Wi-Fi 7 reference client in Settings." : "Same AP on both bands · combined PHY ceiling for a simultaneous dual-radio client."}</div>}
      {metric === "rssi" && sim && <div className="legend-foot muted">Design target: {sim.req.min_rssi} dBm ({sim.req.name ?? p.design_profile})</div>}
    </div>
  );
}
