import { useState } from "react";
import { LIBRARY } from "../../engine/library";
import { engineClient } from "../../engine/engineClient";
import { useEditor } from "../../store/editor";
import { forceSimRecompute } from "../../store/sim";
import type { Project, Units } from "../../types/project";
import { Field, Modal, Num, Select, Tabs, Text, Toggle } from "../ui";

export function SettingsDialog({ onClose }: { onClose: () => void }) {
  const st = useEditor();
  const p = st.project!;
  const [tab, setTab] = useState<"project" | "requirements" | "propagation" | "wlan" | "system">("project");
  const m = (fn: (d: Project) => void) => st.mutate(fn);
  const s = p.settings;
  const env = LIBRARY.environments[s.environment];
  const prof = LIBRARY.design_profiles[p.design_profile];
  const req = { ...prof, ...(p.requirements_override ?? {}) };
  const setReq = (patch: Partial<typeof req>) => m((d) => { d.requirements_override = { ...req, ...(d.requirements_override ?? {}), ...patch } as any; });
  return (
    <Modal title="Project settings" onClose={onClose} wide footer={<button className="primary" onClick={onClose}>Done</button>}>
      <Tabs value={tab} onChange={setTab} tabs={[{ id: "project", label: "Project" }, { id: "requirements", label: "Requirements" },
        { id: "propagation", label: "Propagation model" }, { id: "wlan", label: "WLAN & roaming" }, { id: "system", label: "System" }]} />
      {tab === "project" && (
        <div className="form-grid">
          <Field label="Project name"><Text value={p.name} onChange={(v) => m((d) => { d.name = v; })} /></Field>
          <Field label="Customer"><Text value={p.customer.name} onChange={(v) => m((d) => { d.customer.name = v; })} /></Field>
          <Field label="Contact"><Text value={p.customer.contact} onChange={(v) => m((d) => { d.customer.contact = v; })} /></Field>
          <Field label="Email"><Text value={p.customer.email} onChange={(v) => m((d) => { d.customer.email = v; })} /></Field>
          <Field label="Site / address"><Text value={p.customer.site} onChange={(v) => m((d) => { d.customer.site = v; })} /></Field>
          <Field label="Notes"><Text value={p.customer.notes} onChange={(v) => m((d) => { d.customer.notes = v; })} /></Field>
          <Field label="Regulatory domain"><Select value={p.regulatory_domain} onChange={(v) => m((d) => { d.regulatory_domain = v; })}
            options={Object.entries(LIBRARY.regulatory).map(([id, r]) => ({ value: id as Project["regulatory_domain"], label: r.name }))} /></Field>
          <Field label="Display units"><Select value={p.units} onChange={(v: Units) => m((d) => { d.units = v; })}
            options={[{ value: "ft", label: "Feet" }, { value: "in", label: "Inches" }, { value: "m", label: "Meters" }, { value: "cm", label: "Centimeters" }]} /></Field>
        </div>
      )}
      {tab === "requirements" && (
        <>
          <Field label="Design profile"><Select value={p.design_profile} onChange={(v) => m((d) => { d.design_profile = v; d.requirements_override = null; })}
            options={Object.entries(LIBRARY.design_profiles).map(([id, d]) => ({ value: id, label: d.name }))} /></Field>
          <div className="form-grid">
            <Field label="Min primary RSSI (dBm)"><Num value={req.min_rssi} onChange={(v) => setReq({ min_rssi: v })} /></Field>
            <Field label="Min SNR (dB)"><Num value={req.min_snr} onChange={(v) => setReq({ min_snr: v })} /></Field>
            <Field label="Secondary coverage (dBm)" hint="blank = not required"><Num value={req.secondary_rssi} onChange={(v) => setReq({ secondary_rssi: v })} /></Field>
            <Field label="Max co-channel APs"><Num value={req.max_cci} min={0} onChange={(v) => setReq({ max_cci: Math.round(v) })} /></Field>
            <Field label="Min data rate (Mbps)"><Num value={req.min_rate_mbps} min={0} onChange={(v) => setReq({ min_rate_mbps: v })} /></Field>
            <Field label="Coverage goal (%)"><Num value={req.coverage_goal_pct} min={50} max={100} onChange={(v) => setReq({ coverage_goal_pct: v })} /></Field>
          </div>
          {p.requirements_override && <button className="small" onClick={() => m((d) => { d.requirements_override = null; })}>Reset to {prof.name} defaults</button>}
          <p className="muted small">Warnings and requirement-failure heatmaps use these thresholds.</p>
        </>
      )}
      {tab === "propagation" && (
        <div className="form-grid">
          <Field label="Model"><Select value={s.model} onChange={(v) => m((d) => { d.settings.model = v; })} options={[
            { value: "hybrid", label: "Hybrid (log-distance + walls + reflections + diffraction)" }, { value: "log_distance", label: "Log-distance + walls" },
            { value: "cost231", label: "COST-231 multi-wall" }, { value: "itu", label: "ITU-R P.1238 (site-general)" }]} /></Field>
          <Field label="Environment"><Select value={s.environment} onChange={(v) => m((d) => { d.settings.environment = v; })}
            options={Object.entries(LIBRARY.environments).map(([id, e]) => ({ value: id, label: e.name }))} /></Field>
          <Field label={`Exponent n1 (default ${env?.n1})`}><Num value={s.n1} step={0.1} onChange={(v) => m((d) => { d.settings.n1 = v; })} /></Field>
          <Field label={`Exponent n2 (default ${env?.n2})`}><Num value={s.n2} step={0.1} onChange={(v) => m((d) => { d.settings.n2 = v; })} /></Field>
          <Field label={`Breakpoint m (default ${env?.breakpoint_m})`}><Num value={s.breakpoint_m} step={1} onChange={(v) => m((d) => { d.settings.breakpoint_m = v; })} /></Field>
          <Field label="Heatmap reference client"><Select value={s.reference_phy ?? "be"} onChange={v => m(d => { d.settings.reference_phy = v; })}
            options={[{value: "be", label: "Wi-Fi 7 · 2×2 · 320 MHz"}, {value: "ax", label: "Wi-Fi 6E · 2×2 · 160 MHz"}]} /></Field>
          <Field label="Client height (m)"><Num value={s.rx_height_m} step={0.1} min={0} onChange={(v) => m((d) => { d.settings.rx_height_m = v; })} /></Field>
          <Field label="Grid resolution (m)"><Num value={s.grid_resolution_m} step={0.25} min={0.25} max={5} onChange={(v) => m((d) => { d.settings.grid_resolution_m = v; })} /></Field>
          <Field label="Max range (m)"><Num value={s.max_range_m} step={10} min={10} onChange={(v) => m((d) => { d.settings.max_range_m = v; })} /></Field>
          <Field label="Fade margin (dB)"><Num value={s.fade_margin_db} step={1} min={0} onChange={(v) => m((d) => { d.settings.fade_margin_db = v; })} /></Field>
          <Field label="Interferer duty cycle"><Num value={s.interference_duty} step={0.05} min={0} max={1} onChange={(v) => m((d) => { d.settings.interference_duty = v; })} /></Field>
          <Field label="CCA threshold (dBm)"><Num value={s.cca_threshold_dbm} onChange={(v) => m((d) => { d.settings.cca_threshold_dbm = v; })} /></Field>
          <Field label="Floors simulated above/below"><Num value={s.floor_bleed_floors} min={0} max={10} onChange={(v) => m((d) => { d.settings.floor_bleed_floors = Math.round(v); })} /></Field>
          <Field label="Max reflectors per AP"><Num value={s.max_reflectors} min={0} max={30} onChange={(v) => m((d) => { d.settings.max_reflectors = Math.round(v); })} /></Field>
          <Field label="Max diffraction corners"><Num value={s.max_corners} min={0} max={60} onChange={(v) => m((d) => { d.settings.max_corners = Math.round(v); })} /></Field>
          <Field label="MAC efficiency"><Num value={s.mac_efficiency} step={0.05} min={0.2} max={0.95} onChange={(v) => m((d) => { d.settings.mac_efficiency = v; })} /></Field>
          {(["2.4", "5", "6"] as const).map((b) => (
            <Field key={b} label={`Noise floor ${b} GHz (20 MHz)`}><Num value={s.noise_floor_20mhz[b]} onChange={(v) => m((d) => { d.settings.noise_floor_20mhz[b] = v; })} /></Field>
          ))}
          <Toggle checked={s.reflections} onChange={(v) => m((d) => { d.settings.reflections = v; })} label="Reflections (image method)" />
          <Toggle checked={s.diffraction} onChange={(v) => m((d) => { d.settings.diffraction = v; })} label="Corner diffraction" />
          <Toggle checked={s.angle_dependent_wall_loss} onChange={(v) => m((d) => { d.settings.angle_dependent_wall_loss = v; })} label="Incidence-angle wall loss" />
        </div>
      )}
      {tab === "wlan" && (
        <div className="form-grid">
          <Field label="SSIDs per radio" hint="beacon overhead"><Num value={p.wlan.ssid_count} min={1} max={16} onChange={(v) => m((d) => { d.wlan.ssid_count = Math.round(v); })} /></Field>
          <Field label="Security"><Select value={p.wlan.security} onChange={(v) => m((d) => { d.wlan.security = v; })}
            options={[{ value: "enterprise", label: "WPA2/WPA3-Enterprise (802.1X)" }, { value: "sae", label: "WPA3-Personal (SAE)" }, { value: "psk", label: "WPA2-PSK" }, { value: "open", label: "Open / OWE" }]} /></Field>
          <Field label="RADIUS round-trip (ms)"><Num value={p.wlan.radius_rtt_ms} min={1} onChange={(v) => m((d) => { d.wlan.radius_rtt_ms = v; })} /></Field>
          <Field label="ClientMatch / 11v steer below (dBm)"><Num value={p.wlan.network_steer_threshold_dbm} onChange={(v) => m((d) => { d.wlan.network_steer_threshold_dbm = v; })} /></Field>
          <Toggle checked={p.wlan.dot11k} onChange={(v) => m((d) => { d.wlan.dot11k = v; })} label="802.11k neighbour reports" />
          <Toggle checked={p.wlan.dot11r} onChange={(v) => m((d) => { d.wlan.dot11r = v; })} label="802.11r Fast BSS Transition" />
          <Toggle checked={p.wlan.dot11v} onChange={(v) => m((d) => { d.wlan.dot11v = v; })} label="802.11v BSS Transition Mgmt" />
          <Toggle checked={p.wlan.okc} onChange={(v) => m((d) => { d.wlan.okc = v; })} label="Opportunistic Key Caching" />
        </div>
      )}
      {tab === "system" && (
        <>
          <Field label="API key (sent as X-API-Key)"><Text value={(() => { try { return localStorage.getItem("arubaplan.apiKey") ?? ""; } catch { return ""; } })()} onChange={(v) => { try { v ? localStorage.setItem("arubaplan.apiKey", v) : localStorage.removeItem("arubaplan.apiKey"); } catch { /* ignore */ } }} /></Field>
          <p className="muted small">Simulation runs in {engineClient().poolSize} Web Worker thread(s) with WebGL2 rendering. Per-radio results are cached, so moving one AP recomputes only that AP.</p>
          <button onClick={() => { engineClient().clear(); forceSimRecompute(); }}>Clear simulation cache</button>
        </>
      )}
    </Modal>
  );
}
