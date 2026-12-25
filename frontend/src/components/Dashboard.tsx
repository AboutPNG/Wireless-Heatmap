import { useEffect, useState } from "react";
import { engineClient, type FloorResult } from "../engine/engineClient";
import { ResolvedLibrary } from "../engine/library";
import { fmtArea } from "../lib/units";
import { useEditor } from "../store/editor";
import type { Band } from "../types/project";
import type { FloorStats } from "../engine/simulation";
import { Bars, Histogram } from "./charts/Charts";
import { Pill } from "./ui";

interface FloorRow { id: string; name: string; aps: number; capacity: FloorResult["capacity"]; available: number; stats: FloorStats | null }

function availableCapacity(res: FloorResult, band: Band, id: string, efficiency: number) {
  let aggCap = 0;
  const sim = res.sims[band];
  if (!sim?.sources.length) return 0;
  const sum = new Float64Array(sim.sources.length), n = new Float64Array(sim.sources.length);
  for (let i = 0; i < sim.best.length; i++) if (sim.mask[i]) { sum[sim.best[i]] += sim.metrics.data_rate[i]; n[sim.best[i]]++; }
  sim.sources.forEach((s, k) => {
    if (s.floorId !== id || !n[k]) return;
    const rid = `${s.apId}:${s.slot}`;
    const load = res.capacity?.radios.find((x) => x.key === rid);
    aggCap += (sum[k] / n[k]) * efficiency * Math.max(0, 1 - Math.min(1, (load?.utilization_pct ?? 0) / 100));
  });
  return aggCap;
}

export function Dashboard() {
  const st = useEditor();
  const p = st.project!;
  const band = st.band;
  const [rows, setRows] = useState<FloorRow[] | null>(null);
  const [progress, setProgress] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    let cancelled = false;
    setRows(null);
    setError(null);
    (async () => {
      try {
        const out: FloorRow[] = [];
        const floors = [...p.floors].sort((a, b) => a.elevation_m - b.elevation_m);
        for (const [i, f] of floors.entries()) {
          if (cancelled) return;
          setProgress(`Simulating ${f.name} (${i + 1}/${floors.length})…`);
          const res = await engineClient().computeFloor(p, f.id, { signal: controller.signal, fidelity: "full", res: Math.max(p.settings.grid_resolution_m, 0.5) });
          if (cancelled) return;
          out.push({ id: f.id, name: f.name, aps: f.aps.length, capacity: res.capacity, available: availableCapacity(res, band, f.id, p.settings.mac_efficiency), stats: res.sims[band]?.stats() ?? null });
        }
        setRows(out);
        setProgress("");
      } catch (e) {
        if (!cancelled) setError(String(e));
      }
    })();
    return () => { cancelled = true; controller.abort(); };
  }, [p.floors, p.settings, p.materials, p.wlan, p.regulatory_domain, p.design_profile, p.requirements_override, p.ap_overrides, p.client_overrides, band]);

  if (error) return <div className="dashboard"><p className="warn">Simulation failed: {error}</p></div>;
  if (!rows) return <div className="dashboard"><p className="muted">{progress || "Preparing…"}</p></div>;
  const valid = rows.filter((r) => r.stats);
  const area = valid.reduce((s, r) => s + r.stats!.area_m2, 0) || 1;
  const w = (k: keyof FloorStats) => valid.reduce((s, r) => s + (r.stats![k] as number) * r.stats!.area_m2, 0) / area;
  const radios = rows.flatMap((r) => r.capacity?.radios.filter((x) => !x.other_floor) ?? []);
  const rooms = rows.flatMap((r) => r.capacity?.rooms ?? []);
  let capScore = radios.length ? radios.reduce((s, r) => s + (r.utilization_pct <= 50 ? 100 : Math.max(0, 100 - (r.utilization_pct - 50) * 2.5)), 0) / radios.length : 100;
  if (rooms.length) capScore *= rooms.reduce((s, r) => s + r.served_pct, 0) / rooms.length / 100;
  const aggCap = rows.reduce((sum, r) => sum + r.available, 0);
  const delivered = radios.reduce((s, r) => s + r.throughput_mbps, 0);
  const apCount = p.floors.reduce((s, f) => s + f.aps.length, 0);
  const req = new ResolvedLibrary(p).requirements(p);
  const goalPct = req.coverage_goal_pct ?? 95;
  const reqPct = w("requirements_pct"), covPct = w("coverage_pct");
  const p5Text = valid.length ? `${Math.min(...valid.map((r) => r.stats!.p5_rssi)).toFixed(1)} dBm` : "—";
  const tone = (v: number, good: number, warn: number) => (v >= good ? "good" : v >= warn ? "warn" : "bad");
  const hist = new Map<string, number>();
  for (const r of valid) for (const h of r.stats!.rssi_histogram) hist.set(`${h.from}…${h.to}`, (hist.get(`${h.from}…${h.to}`) ?? 0) + (h.pct * r.stats!.area_m2) / area);
  const models = new Map<string, number>();
  for (const f of p.floors) for (const a of f.aps) models.set(a.model_id, (models.get(a.model_id) ?? 0) + 1);
  const chans = new Map<number, number>();
  for (const f of p.floors) for (const a of f.aps) for (const r of a.radios) if (r.band === band && r.enabled) chans.set(r.channel, (chans.get(r.channel) ?? 0) + 1);

  return (
    <div className="dashboard">
      <div className="dash-head">
        <h2>{p.name}</h2>
        <span className="muted">{p.customer.name} · {req?.name} profile · {band} GHz · {p.floors.length} floors · {fmtArea(area, p.units)} design area</span>
      </div>
      <div className="kpis">
        <Kpi label="Coverage score" value={valid.length ? `${reqPct.toFixed(1)}%` : "—"} sub={`all ${req?.name ?? p.design_profile} requirements met`} tone={tone(reqPct, goalPct, Math.max(0, goalPct - 10))} />
        <Kpi label="Capacity score" value={capScore.toFixed(0)} sub={radios.length ? `${radios.length} radios analysed` : "no rooms defined"} tone={tone(capScore, 80, 60)} />
        <Kpi label="AP count" value={String(apCount)} sub={[...models.entries()].map(([m, n]) => `${n}× ${m}`).join(", ") || "—"} tone="info" />
        <Kpi label="Uncovered area" value={valid.length ? `${(100 - covPct).toFixed(1)}%` : "—"} sub={`below ${req?.min_rssi} dBm`} tone={tone(covPct, goalPct, Math.max(0, goalPct - 10))} />
        <Kpi label="Average RSSI" value={valid.length ? `${w("avg_rssi").toFixed(1)} dBm` : "—"} sub={`5th pct ${p5Text}`} tone="info" />
        <Kpi label="Average SNR" value={valid.length ? `${w("avg_snr").toFixed(1)} dB` : "—"} sub={`target ${req?.min_snr} dB`} tone={tone(w("avg_snr"), req?.min_snr ?? 20, (req?.min_snr ?? 20) - 5)} />
        <Kpi label="Predicted throughput" value={`${(aggCap / 1000).toFixed(2)} Gbps`} sub={delivered ? `${delivered.toFixed(0)} Mbps demand delivered` : "aggregate available capacity"} tone="info" />
      </div>
      <div className="dash-grid">
        <div className="card">
          <h3>Coverage by floor</h3>
          <table className="grid-table small">
            <thead><tr><th>Floor</th><th>APs</th><th>Coverage</th><th>Req. met</th><th>Avg RSSI</th><th>Avg SNR</th><th>CCI</th><th>Overlap</th></tr></thead>
            <tbody>{rows.map((r) => (
              <tr key={r.id}><td>{r.name}</td><td>{r.aps}</td>
                <td>{r.stats ? <Pill tone={tone(r.stats.coverage_pct, goalPct, Math.max(0, goalPct - 10))}>{r.stats.coverage_pct}%</Pill> : "—"}</td>
                <td>{r.stats ? `${r.stats.requirements_pct}%` : "—"}</td><td>{r.stats?.avg_rssi ?? "—"}</td><td>{r.stats?.avg_snr ?? "—"}</td>
                <td>{r.stats?.avg_cci ?? "—"}</td><td>{r.stats ? `${r.stats.secondary_pct}%` : "—"}</td></tr>))}</tbody>
          </table>
        </div>
        <div className="card">
          <h3>RSSI distribution (area-weighted)</h3>
          <Histogram data={[...hist.entries()].map(([label, value]) => {
            const from = parseFloat(label);
            return { label, value, color: from >= -60 ? "#1a9850" : from >= -67 ? "#91cf60" : from >= -70 ? "#fee08b" : from >= -75 ? "#fc8d59" : "#d73027" };
          })} unit="%" width={340} />
        </div>
        <div className="card">
          <h3>Radio airtime utilisation (loaded radios, all bands)</h3>
          <Bars data={[...radios].filter((r) => r.clients > 0.5).sort((a, b) => b.utilization_pct - a.utilization_pct).slice(0, 40).map((r) => ({ label: `${r.apName} ${r.band}G`, value: r.utilization_pct,
            color: r.utilization_pct < 50 ? "#1a9850" : r.utilization_pct < 70 ? "#fee08b" : r.utilization_pct < 85 ? "#fc8d59" : "#d73027" }))} unit="%" threshold={70} />
        </div>
        <div className="card">
          <h3>Channel reuse ({band} GHz)</h3>
          <Bars data={[...chans.entries()].sort((a, b) => a[0] - b[0]).map(([c, n]) => ({ label: `ch ${c}`, value: n, color: "#2563eb" }))} />
        </div>
        <div className="card">
          <h3>Rooms</h3>
          {rooms.length ? (
            <table className="grid-table small"><thead><tr><th>Room</th><th>Clients</th><th>Served</th><th>Avg PHY</th><th>UX</th></tr></thead>
              <tbody>{rooms.map((r) => <tr key={r.id}><td>{r.name}</td><td>{r.clients.toFixed(0)}</td><td>{r.served_pct.toFixed(0)}%</td><td>{r.avg_phy_mbps.toFixed(0)}</td><td>{r.grade}</td></tr>)}</tbody></table>
          ) : <p className="muted">No rooms defined.</p>}
        </div>
      </div>
    </div>
  );
}

function Kpi({ label, value, sub, tone }: { label: string; value: string; sub: string; tone: string }) {
  return (
    <div className={`kpi ${tone}`}>
      <div className="kpi-label">{label}</div>
      <div className="kpi-value">{value}</div>
      <div className="kpi-sub">{sub}</div>
    </div>
  );
}
