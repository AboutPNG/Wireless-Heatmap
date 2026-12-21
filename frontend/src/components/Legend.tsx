import { useMemo } from "react";
import { categoricalColor, metricDef } from "../render/colormap";
import { useEditor } from "../store/editor";
import { useSim } from "../store/sim";

export function Legend() {
  const metric = useEditor((s) => s.metric);
  const band = useEditor((s) => s.band);
  const p = useEditor((s) => s.project)!;
  const floorId = useEditor((s) => s.floorId);
  const sim = useSim((s) => (s.floorId === floorId ? s.result?.sims[band] : undefined));
  const md = metricDef(metric);
  const cats = useMemo(() => {
    if (md.kind !== "categorical" || !sim) return [];
    if (metric === "channel") return [...new Set(sim.sources.map((s) => s.channel))].sort((a, b) => a - b).map((c) => ({ v: c, label: `ch ${c}` }));
    return sim.sources.map((s, i) => ({ v: i, label: s.apName })).slice(0, 24);
  }, [md.kind, sim, metric]);
  return (
    <div className="legend" aria-label="Heatmap legend">
      <div className="legend-title">{md.label} · {band} GHz {md.unit && <span className="muted">({md.unit})</span>}</div>
      <div className="legend-items">
        {md.kind !== "categorical" && [...md.stops].reverse().map(([v, c, label]) => (
          <span key={v} className="legend-item"><i style={{ background: c }} />{label}</span>
        ))}
        {cats.map((c) => {
          const [r, g, b] = categoricalColor(c.v);
          return <span key={c.v} className="legend-item"><i style={{ background: `rgb(${r},${g},${b})` }} />{c.label}</span>;
        })}
      </div>
      {metric === "rssi" && sim && <div className="legend-foot muted">Design target: {sim.req.min_rssi} dBm ({sim.req.name ?? p.design_profile})</div>}
    </div>
  );
}
