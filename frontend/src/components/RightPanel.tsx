import { useEffect, useMemo, useState } from "react";
import { LIBRARY, ResolvedLibrary } from "../engine/library";
import { PropagationEngine, Scene } from "../engine/propagation";
import { inspectPoint, simulateClients, type ClientResult, type PointBand } from "../engine/simulation";
import { api } from "../lib/api";
import { uid } from "../lib/factory";
import { pointInPoly } from "../lib/geometry";
import { currentFloor, useEditor } from "../store/editor";
import { useSim } from "../store/sim";
import { Histogram, LineChart } from "./charts/Charts";
import { Survey } from "./Survey";
import { Inspector } from "./Inspector";
import { Field, KV, Num, Pill, Select, Tabs, fmt } from "./ui";

type Tab = "survey" | "props" | "coverage" | "point" | "capacity" | "clients" | "roaming" | "review";

export function RightPanel() {
  const [tab, setTab] = useState<Tab>(useEditor.getState().selection ? "props" : "coverage");
  const surveyKey = useEditor(s=>s.floorId+"-"+s.band);
  const tool = useEditor(s=>s.tool);
  const inspect = useEditor((s) => s.inspect);
  const roam = useEditor((s) => s.roamResult);
  const selection = useEditor((s) => s.selection);
  useEffect(() => { if (tool === "survey") setTab("survey"); else if (inspect && tool === "inspect") setTab("point"); }, [inspect, tool]);
  useEffect(() => { if (roam) setTab("roaming"); }, [roam]);
  useEffect(() => { if (selection) setTab("props"); }, [selection?.id]);
  return (
    <aside className="rightpanel">
      <Tabs value={tab} onChange={(id: Tab) => { setTab(id); if (id === "survey") useEditor.setState({tool:"survey", selection:null}); else if (tool === "survey") useEditor.setState({tool:"select", inspect:null}); }} tabs={[
        { id: "props", label: "Properties" }, { id: "coverage", label: "Coverage" }, { id: "point", label: "Point" },
        { id: "capacity", label: "Capacity" }, { id: "clients", label: "Clients" }, { id: "roaming", label: "Roaming" }, { id: "review", label: "Review" }, { id: "survey", label: "Survey" },
      ]} />
      <div className="rp-body">
        {tab === "survey" && <Survey key={surveyKey}/>}
        {tab === "props" && <Inspector />}
        {tab === "coverage" && <CoverageTab />}
        {tab === "point" && <PointTab />}
        {tab === "capacity" && <CapacityTab />}
        {tab === "clients" && <ClientsTab />}
        {tab === "roaming" && <RoamingTab />}
        {tab === "review" && <ReviewTab />}
      </div>
    </aside>
  );
}

function CoverageTab() {
  const band = useEditor((s) => s.band);
  const floorId = useEditor((s) => s.floorId);
  const p = useEditor((s) => s.project)!;
  const res = useSim((s) => (s.floorId === floorId ? s.result : null));
  const sim = res?.sims[band];
  const stats = useMemo(() => sim?.stats() ?? null, [sim, res]);
  const error = useSim(s => s.error);
  if (!sim) return <p className="muted">{error ? "Simulation unavailable. Retry on the map." : "Simulating…"}</p>;
  if (!sim.sources.length) return <p className="muted">No {band} GHz radios reach this floor.</p>;
  if (!stats) return <p className="muted">No coverage area defined.</p>;
  const req = sim.req;
  const tone = (v: number, goal: number) => (v >= goal ? "good" : v >= goal - 10 ? "warn" : "bad");
  return (
    <div>
      <div className="coverage-score">
        <span>{band} GHz coverage · ≥ {req.min_rssi} dBm</span>
        <strong>{stats.coverage_pct}%</strong>
        <div><i style={{width: `${stats.coverage_pct}%`}} /></div>
        {LIBRARY.design_profiles[p.design_profile]?.name} · {req.coverage_goal_pct}% goal
      </div>
      <KV rows={[

        ["All requirements met", <Pill tone={tone(stats.requirements_pct, req.coverage_goal_pct)}>{stats.requirements_pct}%</Pill>],
        [`SNR ≥ ${req.min_snr} dB`, `${stats.snr_ok_pct}%`],
        ...(req.secondary_rssi !== null && req.secondary_rssi !== undefined ? [[`Secondary ≥ ${req.secondary_rssi} dBm`, `${stats.secondary_pct}%`] as [string, any]] : []),
        ["Average RSSI", `${stats.avg_rssi} dBm (5th pct ${stats.p5_rssi})`],
        ["Average SNR", `${stats.avg_snr} dB`],
        ["Average PHY rate", `${stats.avg_data_rate} Mbps`],
        ["Avg available throughput", `${stats.avg_capacity} Mbps`],
        ["Co-channel APs (avg / max)", `${stats.avg_cci} / ${stats.max_cci}`],
        ["≥ 4 APs above target", `${stats.overcoverage_pct}%`],
        ["Sticky-client zones", `${stats.sticky_pct}%`],
        ["Area evaluated", `${stats.area_m2} m²`],
      ]} />
      <h4>Failure breakdown</h4>
      <KV rows={Object.entries(stats.failures).map(([k, v]) => [k, `${v}%`])} />
      <h4>RSSI distribution</h4>
      <Histogram data={stats.rssi_histogram.map((h) => ({ label: `${h.from}…${h.to}`, value: h.pct, color: h.from >= -60 ? "#1a9850" : h.from >= -67 ? "#91cf60" : h.from >= -70 ? "#fee08b" : h.from >= -75 ? "#fc8d59" : "#d73027" }))} unit="%" />
      <p className="muted small">{sim.sources.length} radios contribute ({sim.sources.filter((s) => s.floorIndex !== sim.floorIndex).length} from other floors) · grid {sim.grid.nx}×{sim.grid.ny} @ {sim.grid.res} m · {useSim.getState().fidelity} fidelity</p>
    </div>
  );
}

function PointTab() {
  const st = useEditor();
  const p = st.project!;
  const [clientId, setClientId] = useState("wifi7_str");
  const lib = useMemo(() => new ResolvedLibrary(p), [p.client_overrides, p.ap_overrides, p.materials]);
  const result = useMemo<PointBand[] | null>(() => {
    if (!st.inspect || !st.floorId) return null;
    const eng = new PropagationEngine(new Scene(p, lib));
    return inspectPoint(eng, p, st.floorId, st.inspect[0], st.inspect[1], lib.client(clientId), lib.requirements(p), LIBRARY.mcs_modulation);
  }, [st.inspect, p.floors, p.settings, p.materials, p.regulatory_domain, p.design_profile, p.requirements_override, p.ap_overrides, p.client_overrides, st.floorId, clientId, lib]);
  return (
    <div>
      <Field label="Client device">
        <Select value={clientId} onChange={setClientId} options={[...lib.clients.values()].map((c) => ({ value: c.id, label: c.name }))} />
      </Field>
      {!st.inspect && <p className="muted">Choose Inspect and click on the map for an exact (non-gridded) analysis.</p>}
      {result && lib.client(clientId).mlo === "str" && (() => {
        const links = result.filter(b => b.band !== "2.4" && b.standard === "be" && b.supported && b.phy_mbps > 0);
        const paired = links.length === 2 && links[0].serving.apId === links[1].serving.apId;
        return <div className="coverage-score">Wi-Fi 7 · simultaneous 5 + 6 GHz
          {paired ? <><strong>{fmt(links[0].phy_mbps + links[1].phy_mbps, 0)} Mbps</strong>
          Combined PHY ceiling · {links[0].serving.apName}</> : <p>No matching STR pair at this point.</p>}</div>;
      })()}
      {result && result.map((b) => (
        <div key={b.band} className={`point-band ${b.supported ? "" : "unsupported"}`}>
          <h4>{b.band} GHz {!b.supported && <Pill tone="muted">client can't use</Pill>} {b.meets.rssi && b.meets.snr ? <Pill tone="good">meets</Pill> : <Pill tone="bad">below target</Pill>}</h4>
          <KV rows={[
            ["Serving AP", `${b.serving.apName} · ch ${b.serving.channel}/${b.serving.width} MHz`],
            ["RSSI", `${fmt(b.rssi)} dBm`],
            ["Noise floor", `${fmt(b.noise)} dBm`],
            ["SNR / SINR", `${fmt(b.snr)} / ${fmt(b.sinr)} dB`],
            ["MCS · 802.11" + b.standard, b.mcs >= 0 ? `${b.mcs} · ${b.modulation} · ${b.nss}SS @ ${b.width} MHz` : "no link"],
            ["Est. PHY rate", `${fmt(b.phy_mbps, 0)} Mbps`],
            ["Co-channel APs", String(b.cci)],
            ["Retry probability", `${fmt(b.retry_pct)}%`],
            ["Packet loss (after retries)", `${fmt(b.loss_pct, 3)}%`],
            ["Uplink RSSI at AP", `${fmt(b.uplink_rssi)} dBm`],
          ]} />
          {b.candidates.length > 0 && (
            <table className="grid-table small"><thead><tr><th>Roam candidate</th><th>ch</th><th>RSSI</th><th>Δ</th></tr></thead>
              <tbody>{b.candidates.map((c, i) => <tr key={i}><td>{c.src.apName}{c.src.floorId !== st.floorId ? " (other floor)" : ""}</td><td>{c.src.channel}</td><td>{fmt(c.rssi)}</td><td>{fmt(c.delta)}</td></tr>)}</tbody></table>
          )}
        </div>
      ))}
    </div>
  );
}

function CapacityTab() {
  const floorId = useEditor((s) => s.floorId);
  const res = useSim((s) => (s.floorId === floorId ? s.result : null));
  const st = useEditor();
  const cap = res?.capacity;
  if (!cap) return <p className="muted">Draw rooms with people, devices per person and an application profile to run capacity planning. Heatmaps for utilisation, client density, throughput and retries update live.</p>;
  const tone = (g: string) => (g === "Excellent" || g === "Good" ? "good" : g === "Fair" ? "warn" : "bad");
  return (
    <div>
      <KV rows={[["Planned clients", fmt(cap.summary.clients, 0)], ["Busiest radio", `${fmt(cap.summary.max_utilization_pct, 0)}% airtime`],
        ["Average radio", `${fmt(cap.summary.avg_utilization_pct, 0)}%`], ["Expected experience", <Pill tone={tone(cap.summary.grade)}>{cap.summary.grade}</Pill>]]} />
      {cap.summary.overloaded.length > 0 && <p className="warn small">Overloaded: {cap.summary.overloaded.join(", ")}</p>}
      <h4>Rooms</h4>
      <table className="grid-table small"><thead><tr><th>Room</th><th>Clients</th><th>Served</th><th>Avg PHY</th><th>UX</th></tr></thead>
        <tbody>{cap.rooms.map((r) => <tr key={r.id}><td>{r.name}</td><td>{fmt(r.clients, 0)}</td><td>{fmt(r.served_pct, 0)}%</td><td>{fmt(r.avg_phy_mbps, 0)}</td><td><Pill tone={tone(r.grade)}>{r.grade}</Pill></td></tr>)}</tbody></table>
      <h4>Radio load</h4>
      <table className="grid-table small"><thead><tr><th>AP</th><th>Band</th><th>Ch</th><th>Clients</th><th>Airtime</th><th>Delivered</th></tr></thead>
        <tbody>{cap.radios.filter((r) => r.clients > 0.5).map((r) => (
          <tr key={r.key}><td>{r.apName}{r.other_floor ? "*" : ""}</td><td>{r.band}</td><td>{r.channel}</td><td>{fmt(r.clients, 0)}</td>
            <td><Pill tone={r.utilization_pct < 50 ? "good" : r.utilization_pct < 70 ? "warn" : "bad"}>{fmt(r.utilization_pct, 0)}%</Pill></td>
            <td>{fmt(r.throughput_mbps, 0)} / {fmt(r.demand_mbps, 0)} Mbps</td></tr>))}</tbody></table>
      <div className="btn-row">
        {["utilization", "client_density", "capacity", "retries"].map((m) => <button key={m} className="small" onClick={() => st.set("metric", m)}>Show {m.replace("_", " ")}</button>)}
      </div>
    </div>
  );
}

function ClientsTab() {
  const st = useEditor();
  const p = st.project!;
  const floor = currentFloor(st)!;
  const res = useSim((s) => (s.floorId === floor?.id ? s.result : null));
  const [count, setCount] = useState(500);
  const lib = useMemo(() => new ResolvedLibrary(p), [p.client_overrides, p.ap_overrides, p.materials]);
  const results = useMemo<ClientResult[] | null>(() => {
    if (!res || !floor.clients.length) return null;
    return simulateClients(p, res.sims, floor.clients, lib, lib.requirements(p));
  }, [res, floor.clients, p.settings, p.design_profile, p.requirements_override, lib]);
  const generate = () => {
    const polys = floor.rooms.length ? floor.rooms.map((r) => r.polygon) : floor.zones.filter((z) => z.kind === "coverage").map((z) => z.polygon);
    const area = polys.length ? polys : [[[0, 0], [floor.width_m, 0], [floor.width_m, floor.depth_m], [0, floor.depth_m]]] as any;
    const ids = ["laptop_ax211", "phone_flagship", "tablet_pro", "iot_1x1"];
    const w = [0.45, 0.35, 0.12, 0.08];
    const out: { id: string; type_id: string; x: number; y: number }[] = [];
    let guard = 0;
    while (out.length < count && guard++ < count * 50) {
      const x = Math.random() * floor.width_m, y = Math.random() * floor.depth_m;
      if (!area.some((poly: any) => pointInPoly([x, y], poly))) continue;
      let r = Math.random(), k = 0;
      while (r > w[k] && k < w.length - 1) { r -= w[k]; k++; }
      out.push({ id: uid("c_"), type_id: ids[k], x: Math.round(x * 100) / 100, y: Math.round(y * 100) / 100 });
    }
    st.mutateFloor((f) => { f.clients = out; });
  };
  const summary = useMemo(() => {
    if (!results?.length) return null;
    const n = results.length;
    const by = (k: keyof ClientResult) => results.reduce((s, r) => s + (r[k] as number), 0) / n;
    const bands: Record<string, number> = {};
    const aps: Record<string, number> = {};
    for (const r of results) { bands[r.band ?? "none"] = (bands[r.band ?? "none"] ?? 0) + 1; aps[`${r.ap} ${r.band}`] = (aps[`${r.ap} ${r.band}`] ?? 0) + 1; }
    return { n, ok: (results.filter((r) => r.ok).length / n) * 100, rssi: by("rssi"), snr: by("snr"), phy: by("phy_mbps"), retry: by("retry_pct"),
      imb: (results.filter((r) => r.imbalance_db > 6).length / n) * 100, bands, aps: Object.entries(aps).sort((a, b) => b[1] - a[1]).slice(0, 8) };
  }, [results]);
  return (
    <div>
      <div className="row2">
        <Field label="Generate clients"><Num value={count} min={1} max={20000} step={100} onChange={setCount} /></Field>
        <div className="btn-col"><button onClick={generate}>Generate in rooms</button><button className="small" onClick={() => st.mutateFloor((f) => { f.clients = []; })}>Clear</button></div>
      </div>
      {summary ? (
        <>
          <KV rows={[["Clients", String(summary.n)], ["Meet requirements", <Pill tone={summary.ok > 95 ? "good" : summary.ok > 85 ? "warn" : "bad"}>{fmt(summary.ok)}%</Pill>],
            ["Avg RSSI / SNR", `${fmt(summary.rssi)} dBm / ${fmt(summary.snr)} dB`], ["Avg PHY rate", `${fmt(summary.phy, 0)} Mbps`],
            ["Avg retry probability", `${fmt(summary.retry)}%`], ["AP≫client power imbalance", `${fmt(summary.imb)}% of clients`],
            ["Band split", Object.entries(summary.bands).map(([b, n]) => `${b}: ${n}`).join(" · ")]]} />
          <h4>Busiest radios</h4>
          <Histogram data={summary.aps.map(([k, v]) => ({ label: k, value: v, color: "#ff6a00" }))} unit="" />
          <h4>Worst clients</h4>
          <table className="grid-table small"><thead><tr><th>Type</th><th>AP</th><th>RSSI</th><th>SNR</th><th>PHY</th><th>Retry</th></tr></thead>
            <tbody>{[...results!].sort((a, b) => a.rssi - b.rssi).slice(0, 12).map((r) => (
              <tr key={r.id}><td>{lib.clients.get(r.type_id)?.name.split(" (")[0] ?? r.type_id}</td><td>{r.ap} {r.band}</td><td>{fmt(r.rssi)}</td><td>{fmt(r.snr)}</td><td>{fmt(r.phy_mbps, 0)}</td><td>{fmt(r.retry_pct, 0)}%</td></tr>))}</tbody></table>
        </>
      ) : <p className="muted">Place clients with the • tool or generate them. Each client is analysed with its own radio (antenna gain, noise figure, streams, bands, roaming behaviour).</p>}
    </div>
  );
}

function RoamingTab() {
  const rr = useEditor((s) => s.roamResult);
  const project = useEditor((s) => s.project);
  const refY = useMemo(() => (project ? new ResolvedLibrary(project).requirements(project).min_rssi : -67),
    [project?.design_profile, project?.requirements_override]);
  if (!rr) return <p className="muted">Draw a walk path (⤳ tool), select it and press “Analyze roaming”.</p>;
  const r = rr.result;
  if (r.error) return <p className="warn">{r.error}</p>;
  const rec = r.recommended;
  return (
    <div>
      <KV rows={[["Path length", `${rec.length_m} m`], ["Roams", `${rec.roam_count} (${rec.ping_pong_count} ping-pong)`],
        ["Avg / max hand-off", `${rec.avg_handoff_ms} / ${rec.max_handoff_ms} ms`], ["Below requirement", `${rec.below_requirement_pct}% of path`],
        ["Sticky distance", `${rec.sticky_m} m`], ["Voice ready", rec.voice_ready ? <Pill tone="good">yes</Pill> : <Pill tone="bad">no</Pill>]]} />
      <h4>RSSI along path</h4>
      <LineChart series={[{ name: "Associated AP", color: "#ff6a00", points: rec.samples.map((s: any) => [s.d, s.rssi]) },
        { name: "Best available", color: "#2563eb", points: rec.samples.map((s: any, i: number) => [s.d, rec.best_rssi[i]]) }]}
        markers={rec.events.map((e: any) => ({ x: e.at_m, label: `${e.to}` }))} yLabel="dBm" xLabel="m" refY={refY} />
      <h4>Fast-roaming effectiveness</h4>
      <table className="grid-table small"><thead><tr><th>Feature</th><th>Metric</th><th>Without</th><th>With</th><th>Gain</th></tr></thead>
        <tbody>{Object.entries(r.effectiveness).map(([k, v]: any) => <tr key={k}><td>802.{k}</td><td>{v.metric}</td><td>{v.baseline}</td><td>{v.with}</td><td>{v.improvement_pct}%</td></tr>)}</tbody></table>
      <h4>Roam events</h4>
      <table className="grid-table small"><thead><tr><th>At</th><th>From → to</th><th>Trigger</th><th>RSSI</th><th>Hand-off</th></tr></thead>
        <tbody>{rec.events.map((e: any, i: number) => <tr key={i} className={e.ping_pong ? "bad-row" : ""}><td>{e.at_m} m</td><td>{e.from} → {e.to} ({e.to_band})</td><td>{e.trigger}</td><td>{e.rssi_before}→{e.rssi_after}</td><td>{e.handoff_ms} ms</td></tr>)}</tbody></table>
    </div>
  );
}

function ReviewTab() {
  const st = useEditor();
  const [data, setData] = useState<any | null>(null);
  const [busy, setBusy] = useState(false);
  const [bleed, setBleed] = useState<any[] | null>(null);
  const [mesh, setMesh] = useState<any | null>(null);
  const runBleed = async () => {
    try { setBleed(await api.post<any[]>("/api/simulate/multifloor", { project: st.project, band: st.band })); }
    catch (e) { st.notify("error", String(e)); }
  };
  const runMesh = async () => {
    try { setMesh(await api.post("/api/simulate/mesh", { project: st.project, band: "5" })); }
    catch (e) { st.notify("error", String(e)); }
  };
  const meshAps = st.project!.floors.some((f) => f.aps.some((a) => a.mesh_role !== "none"));
  const run = async () => {
    setBusy(true);
    try { setData(await api.post("/api/analysis", { project: st.project, fidelity: "fast" })); }
    catch (e) { st.notify("error", `Design review failed: ${e}`); }
    setBusy(false);
  };
  return (
    <div>
      <button className="primary" disabled={busy} onClick={run}>{busy ? "Reviewing…" : "Run design review"}</button>
      <p className="muted small">Checks coverage holes, SNR, secondary coverage, over-coverage, CCI/ACI, 2.4 GHz channel use, DFS in voice designs, power balance, capacity, mounting and AP spacing across all floors.</p>
      <div className="btn-row">
        <button className="small" disabled={st.project!.floors.length < 2} onClick={runBleed}>Floor bleed-through ({st.band} GHz)</button>
        <button className="small" disabled={!meshAps} title={meshAps ? "" : "Set AP mesh roles (portal / point) first"} onClick={runMesh}>Mesh links</button>
      </div>
      {bleed && (
        <table className="grid-table small"><thead><tr><th>Floor</th><th>Other-floor radios</th><th>≥ target</th><th>Served cross-floor</th><th>Max</th></tr></thead>
          <tbody>{bleed.map((b) => <tr key={b.floor_id} title={Object.entries(b.top_offenders ?? {}).map(([k, v]) => `${k}: ${v}%`).join("\n")}>
            <td>{b.floor}</td><td>{b.other_floor_radios}</td><td>{b.bleed_above_requirement_pct ?? 0}%</td><td>{b.served_by_other_floor_pct ?? 0}%</td><td>{b.max_bleed_dbm ?? "—"} dBm</td></tr>)}</tbody></table>
      )}
      {mesh && (
        <>
          <h4>Mesh links (5 GHz) · portals: {mesh.portals.join(", ") || "none"}</h4>
          <table className="grid-table small"><thead><tr><th>Link</th><th>Dist</th><th>RSSI</th><th>SNR</th><th>PHY</th></tr></thead>
            <tbody>{mesh.links.map((l: any, i: number) => <tr key={i} className={l.usable ? "" : "bad-row"}><td>{l.a} ↔ {l.b}</td><td>{l.distance_m} m</td><td>{l.rssi}</td><td>{l.snr}</td><td>{l.phy_mbps}</td></tr>)}</tbody></table>
          <ul className="small">{Object.entries(mesh.paths).map(([k, v]: any) => <li key={k}>{k}: {v.hops !== null ? `${v.hops} hop(s) via ${v.path.join(" → ")} · ~${v.est_throughput_mbps} Mbps` : v.error}</li>)}</ul>
        </>
      )}
      {data && (
        <>
          <KV rows={[["Coverage score", `${data.kpis.coverage_score}%`], ["Capacity score", `${data.kpis.capacity_score}`],
            ["Findings", `${data.kpis.findings.high ?? 0} high · ${data.kpis.findings.medium ?? 0} medium · ${data.kpis.findings.low ?? 0} low`]]} />
          <ul className="findings">
            {data.recommendations.map((r: any, i: number) => (
              <li key={i} className={r.severity}>
                <div className="f-title"><Pill tone={r.severity === "high" ? "bad" : r.severity === "medium" ? "warn" : "info"}>{r.severity}</Pill> {r.title}</div>
                <div className="f-detail">{r.detail}</div>
                {r.floor_id && Number.isFinite(r.x) && Number.isFinite(r.y) && (
                  <button className="link small" onClick={() => { st.set("floorId", r.floor_id); st.set("inspect", [r.x, r.y]); }}>Show on map</button>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
