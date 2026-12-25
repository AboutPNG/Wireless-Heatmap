import { useMemo, useRef, useState } from "react";
import { LIBRARY, ResolvedLibrary } from "../engine/library";
import { api } from "../lib/api";
import { useEditor } from "../store/editor";
import type { Band, Material } from "../types/project";
import { PolarPattern } from "./charts/Charts";
import { Num, Pill, Tabs, Text, Select } from "./ui";

export function LibraryView() {
  const [tab, setTab] = useState<"aps" | "materials" | "clients">("aps");
  return (
    <div className="library">
      <Tabs value={tab} onChange={setTab} tabs={[{ id: "aps", label: "Access points" }, { id: "materials", label: "Construction materials" }, { id: "clients", label: "Client devices" }]} />
      {tab === "aps" && <ApModels />}
      {tab === "materials" && <Materials />}
      {tab === "clients" && <Clients />}
    </div>
  );
}

function ApModels() {
  const st = useEditor();
  const p = st.project!;
  const lib = useMemo(() => new ResolvedLibrary(p), [p.ap_overrides]);
  const [sel, setSel] = useState(lib.hasModel(st.toolOpts.apModelId) ? st.toolOpts.apModelId : "AP-635");
  const [query, setQuery] = useState("");
  const [band, setBand] = useState<Band>("5");
  const fileRef = useRef<HTMLInputElement>(null);
  const m = lib.model(sel);
  const activeBand = m.bands.includes(band) ? band : m.bands[0];
  const pat = m.patterns[activeBand] ?? Object.values(m.patterns)[0];
  const override = (patch: any) => st.mutate((d) => {
    const cur = d.ap_overrides[sel] ?? {};
    d.ap_overrides[sel] = deepAssign(cur, patch);
  });
  const importPattern = async (f: File) => {
    try {
      const r = await api.upload<any>("/api/library/antenna-pattern/parse", f, f.name);
      override({ patterns: { [activeBand]: { h: r.h, v: r.v, synthetic: false, meta: r.meta } }, ...(r.meta?.gain_dbi !== undefined ? { gain_dbi: { [activeBand]: r.meta.gain_dbi } } : {}) });
      st.notify("success", `Imported ${f.name} for ${sel} ${activeBand} GHz`);
    } catch (e) { st.notify("error", `Pattern import failed: ${e}`); }
  };
  const used = new Map<string, number>();
  for (const f of p.floors) for (const a of f.aps) used.set(a.model_id, (used.get(a.model_id) ?? 0) + 1);
  const matches = [...lib.models.values()].filter(x =>
    [x.vendor, x.series, x.id, x.wifi, x.environment].join(" ").toLowerCase().includes(query.trim().toLowerCase()));
  const vendors = [...new Set(matches.map(x => x.vendor ?? "Custom"))].sort();
  return (
    <div className="lib-split">
      <div className="lib-list">
        <input type="text" aria-label="Search AP library" placeholder="Find vendor, model or Wi-Fi…" value={query} onChange={e => setQuery(e.target.value)} />
        {!matches.length && <p>No models found.</p>}
        {vendors.map(vendor => (
          <div key={vendor}>
            <h4>{vendor}</h4>
            {matches.filter(x => (x.vendor ?? "Custom") === vendor).map((x) => (
              <button key={x.id} className={`lib-item ${sel === x.id ? "active" : ""}`} onClick={() => setSel(x.id)}>
                <strong>{x.id}</strong>
                <span className="muted small">{x.wifi.split(" (")[0]} · {x.environment}</span>
                <span>{!x.verified && <Pill tone="warn">unverified</Pill>}{p.ap_overrides[x.id] && <Pill tone="info">edited</Pill>}{used.get(x.id) ? <Pill tone="muted">{used.get(x.id)} in use</Pill> : null}</span>
              </button>
            ))}
          </div>
        ))}
      </div>
      <div className="lib-detail">
        <h2>{m.id} <span className="muted">{m.family}</span></h2>
        <button className="primary" onClick={() => {
          st.setToolOpts({ apModelId: m.id });
          st.setView({ showAps: true });
          useEditor.setState({ panel: "design", tool: "ap", selection: null, band: m.bands.includes(st.band) ? st.band : "5" });
        }}>Place {m.id} on map</button>
        <p>{m.description}</p>
        {!m.verified && <p className="warn small">No public datasheet was found for this model; values are modelled on its closest sibling. Verify before use.</p>}
        <p className="muted small">{m.source?.startsWith("https://") ? <a href={m.source} target="_blank" rel="noreferrer">Manufacturer specifications ↗</a> : m.source}</p>
        <table className="grid-table">
          <thead><tr><th>Band</th><th>Peak gain (dBi)</th><th>Max conducted (dBm)</th><th>Spatial streams</th><th>Channel widths</th></tr></thead>
          <tbody>{m.bands.map((b) => {
            const slot = m.radios.find((r) => r.bands.includes(b));
            return (
              <tr key={b}><td>{b} GHz</td>
                <td><Num value={m.gain_dbi[b]} step={0.1} onChange={(v) => override({ gain_dbi: { [b]: v } })} width={70} /></td>
                <td><Num value={m.max_tx_dbm[b]} step={1} onChange={(v) => override({ max_tx_dbm: { [b]: v } })} width={70} /></td>
                <td>{slot?.spatial_streams[b]}×{slot?.spatial_streams[b]}</td>
                <td>{slot?.widths[b]?.join(" / ")} MHz</td></tr>
            );
          })}</tbody>
        </table>
        <table className="kv"><tbody>
          <tr><th>Wi-Fi generation</th><td>{m.wifi}</td></tr>
          <tr><th>Radios</th><td>{m.radios.map((r) => `slot ${r.slot}: ${r.bands.join("/")} GHz`).join(" · ")}</td></tr>
          <tr><th>Antenna</th><td>{m.antenna_type} ({m.mounting} mount, {m.environment})</td></tr>
          <tr><th>Advertised aggregate PHY</th><td>{(m.max_data_rate_mbps / 1000).toFixed(2)} Gbps</td></tr>
          <tr><th>Uplink / power</th><td>{m.uplink} · {m.power_draw_w} W</td></tr>
        </tbody></table>
        <div className="row">
          <div className="seg">{m.bands.map((b) => <button key={b} className={activeBand === b ? "active" : ""} onClick={() => setBand(b)}>{b} GHz</button>)}</div>
          <button onClick={() => fileRef.current?.click()}>Import pattern (.msi / .pln)…</button>
          <input ref={fileRef} type="file" accept=".msi,.pln,.txt" hidden onChange={(e) => { const f = e.target.files?.[0]; e.currentTarget.value = ""; if (f) importPattern(f); }} />
          {p.ap_overrides[sel] && <button className="danger" onClick={() => st.mutate((d) => { delete d.ap_overrides[sel]; })}>Reset to built-in</button>}
        </div>
        {pat && (
          <div className="polars">
            <PolarPattern values={pat.h} mode="h" title={`Horizontal (azimuth) · ${activeBand} GHz`} />
            <PolarPattern values={pat.v} mode="v" title={`Vertical (elevation) · ${activeBand} GHz`} />
            <p className="muted small">{pat.synthetic ? `Synthetic “${pat.recipe}” pattern, estimated without a measured radiation plot. Import a measured pattern to replace it.` : pat.hemisphere ? <>Digitized from <a href={pat.meta.plot} target="_blank" rel="noreferrer">Ubiquiti’s chamber plot ↗</a>. Measured lower hemisphere at 5° intervals. Modelled above the horizon. Cuts at −20° elevation and 0° azimuth.</> : "Imported pattern."} Rings at −10/−20/−30 dB relative to peak.</p>
          </div>
        )}
      </div>
    </div>
  );
}

function deepAssign(target: any, patch: any) {
  const out = { ...target };
  for (const [k, v] of Object.entries(patch)) {
    out[k] = v && typeof v === "object" && !Array.isArray(v) && out[k] && typeof out[k] === "object" ? deepAssign(out[k], v) : v;
  }
  return out;
}

function Materials() {
  const st = useEditor();
  const p = st.project!;
  const all = useMemo(() => {
    const m = new Map<string, Material>(LIBRARY.materials.map((x) => [x.id, x]));
    for (const x of p.materials) m.set(x.id, x);
    return [...m.values()];
  }, [p.materials]);
  const edit = (id: string, patch: Partial<Material>) => st.mutate((d) => {
    const idx = d.materials.findIndex((x) => x.id === id);
    if (idx >= 0) {
      d.materials[idx] = { ...d.materials[idx], ...patch, builtin: false };
    } else {
      d.materials.push({ ...structuredClone(all.find((x) => x.id === id)!), ...patch, builtin: false });
    }
  });
  return (
    <div className="lib-table">
      <p className="muted">Attenuation per band in dB (dB per metre for zone materials). Edits apply to this project and re-run the simulation.</p>
      <table className="grid-table">
        <thead><tr><th /><th>Material</th><th>Type</th><th>2.4 GHz</th><th>5 GHz</th><th>6 GHz</th><th>Reflection loss</th><th /></tr></thead>
        <tbody>{all.map((m) => (
          <tr key={m.id}>
            <td><input type="color" value={m.color.slice(0, 7)} onChange={(e) => edit(m.id, { color: e.target.value })} /></td>
            <td><Text value={m.name} onChange={(v) => edit(m.id, { name: v })} /></td>
            <td>{m.kind}{m.per_meter ? " (dB/m)" : ""}</td>
            {(["2.4", "5", "6"] as const).map((b) => <td key={b}><Num value={m.loss_db[b]} step={0.5} min={0} width={64} onChange={(v) => edit(m.id, { loss_db: { ...m.loss_db, [b]: v } })} /></td>)}
            <td><Num value={m.reflection_loss_db} step={1} min={0} width={64} onChange={(v) => edit(m.id, { reflection_loss_db: v })} /></td>
            <td>{p.materials.some((x) => x.id === m.id) && <button className="small" onClick={() => {
              const isBuiltin = LIBRARY.materials.some((x) => x.id === m.id);
              if (!isBuiltin) {
                const inUse = p.floors.some((f) => f.walls.some((w) => w.material_id === m.id || w.layers?.includes(m.id)) || f.obstacles.some((o) => o.material_id === m.id));
                if (inUse && !confirm(`“${m.name}” is used by walls or obstacles on a floor. Delete anyway (they will fall back to drywall)?`)) return;
              }
              st.mutate((d) => { d.materials = d.materials.filter((x) => x.id !== m.id); });
            }}>{LIBRARY.materials.some((x) => x.id === m.id) ? "Reset" : "Delete"}</button>}</td>
          </tr>
        ))}</tbody>
      </table>
      <button onClick={() => st.mutate((d) => { d.materials.push({ id: `custom_${Date.now().toString(36)}`, name: "Custom material", kind: "wall", per_meter: false, loss_db: { "2.4": 5, "5": 7, "6": 8 }, reflection_loss_db: 8, color: "#6b7280" }); })}>+ Custom material</button>
    </div>
  );
}

function Clients() {
  const st = useEditor();
  const p = st.project!;
  const lib = useMemo(() => new ResolvedLibrary(p), [p.client_overrides]);
  const edit = (id: string, patch: any) => st.mutate((d) => { d.client_overrides[id] = { ...(d.client_overrides[id] ?? {}), ...patch }; });
  return (
    <div className="lib-table">
      <p className="muted">Radio specifications used by the client simulator, capacity planner and roaming analyser.</p>
      <table className="grid-table">
        <thead><tr><th>Client</th><th>Std</th><th>Bands</th><th>SS</th><th>Max width</th><th>Tx 5 GHz</th><th>Ant. gain</th><th>NF</th><th>Roam trigger</th><th>Roam Δ</th><th>k/v/r</th></tr></thead>
        <tbody>{[...lib.clients.values()].map((c) => (
          <tr key={c.id}>
            <td><span className="dot" style={{ background: c.color }} /> {c.name}</td>
            <td>{c.standard}</td><td>{c.bands.join("/")}</td>
            <td><Num value={c.spatial_streams} min={1} max={4} width={48} onChange={(v) => edit(c.id, { spatial_streams: Math.round(v) })} /></td>
            <td><Select value={c.max_width} options={[20,40,80,160,320].filter(w=>w<=LIBRARY.standards[c.standard].max_width).map(w=>({value:w,label:String(w)}))}
              onChange={v=>edit(c.id, {max_width:v})} /></td>
            <td><Num value={c.tx_power_dbm["5"] ?? null} width={56} onChange={(v) => edit(c.id, { tx_power_dbm: { ...c.tx_power_dbm, "5": v } })} /></td>
            <td><Num value={c.antenna_gain_dbi} step={0.5} width={56} onChange={(v) => edit(c.id, { antenna_gain_dbi: v })} /></td>
            <td><Num value={c.noise_figure_db} step={0.5} width={56} onChange={(v) => edit(c.id, { noise_figure_db: v })} /></td>
            <td><Num value={c.roam_threshold_dbm} width={56} onChange={(v) => edit(c.id, { roam_threshold_dbm: v })} /></td>
            <td><Num value={c.roam_delta_db} width={48} onChange={(v) => edit(c.id, { roam_delta_db: v })} /></td>
            <td>{[c.supports_11k, c.supports_11v, c.supports_11r].map((x) => (x ? "✓" : "–")).join(" ")}</td>
          </tr>
        ))}</tbody>
      </table>
    </div>
  );
}
