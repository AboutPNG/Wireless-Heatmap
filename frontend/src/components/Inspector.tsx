import { useMemo } from "react";
import * as chn from "../engine/channels";
import { LIBRARY, ResolvedLibrary } from "../engine/library";
import { api } from "../lib/api";
import { defaultRadios } from "../lib/factory";
import { polygonArea } from "../lib/geometry";
import { fmtArea, fmtLen } from "../lib/units";
import { currentFloor, useEditor } from "../store/editor";
import type { AccessPoint, Band, Radio } from "../types/project";
import { duplicateSelection, findEntity, removeEntity } from "./MapCanvas";
import { Field, Num, Pill, Select, Text, Toggle } from "./ui";

export function Inspector() {
  const st = useEditor();
  const p = st.project!;
  const floor = currentFloor(st)!;
  const sel = st.selection;
  const lib = useMemo(() => new ResolvedLibrary(p), [p.materials, p.ap_overrides, p.client_overrides]);
  if (!sel) {
    return (
      <div className="inspector empty">
        <p className="muted">Select an object on the map to edit it, or pick a tool on the left.</p>
        <FloorSummary />
      </div>
    );
  }
  const ent: any = findEntity(floor, sel.kind, sel.id);
  if (!ent) return <div className="inspector empty"><p className="muted">Selection no longer exists.</p></div>;
  const upd = (fn: (e: any) => void) => st.mutateFloor((f) => { const e = findEntity(f, sel.kind, sel.id); if (e) fn(e); });
  const mats = [...new Map([...LIBRARY.materials, ...p.materials].map((m) => [m.id, m])).values()];
  const del = () => { st.mutateFloor((f) => removeEntity(f, sel.kind, sel.id)); st.select(null); };

  return (
    <div className="inspector">
      <div className="insp-head">
        <h3>{{ ap: "Access point", wall: "Wall", room: "Room", zone: "Zone", obstacle: "Obstacle", opening: "Floor opening", client: "Virtual client", path: "Walk path" }[sel.kind]}</h3>
        <div className="row"><button className="small" onClick={duplicateSelection} title="Duplicate (Ctrl+D)">Duplicate</button>
          <button className="small danger" disabled={sel.kind === "ap" && ent.locked} onClick={del}>Delete</button></div>
      </div>
      {sel.kind === "ap" && <ApEditor ap={ent} upd={upd} lib={lib} domain={p.regulatory_domain} />}
      {sel.kind === "wall" && (
        <>
          <Field label="Material">
            <Select value={ent.material_id} onChange={(v) => upd((w) => { w.material_id = v; })}
              options={mats.filter((m) => !m.per_meter && m.kind !== "floor").map((m) => ({ value: m.id, label: `${m.name} (${m.loss_db["2.4"]}/${m.loss_db["5"]}/${m.loss_db["6"]} dB)` }))} />
          </Field>
          <Field label="Extra layers (multi-layer wall)">
            <div className="chips">
              {ent.layers.map((l: string, i: number) => (
                <span key={i} className="chip">{lib.material(l).name}<button onClick={() => upd((w) => { w.layers.splice(i, 1); })}>×</button></span>
              ))}
              <Select value="" onChange={(v) => v && upd((w) => { w.layers.push(v); })}
                options={[{ value: "", label: "+ add layer" }, ...mats.filter((m) => !m.per_meter && m.kind !== "floor").map((m) => ({ value: m.id, label: m.name }))]} />
            </div>
          </Field>
          <div className="row2">
            <Field label="Bottom (m)"><Num value={ent.bottom_m} step={0.1} min={0} onChange={(v) => upd((w) => { w.bottom_m = v; })} /></Field>
            <Field label="Top (m)" hint="blank = full height"><Num value={ent.top_m} step={0.1} min={0.1} onChange={(v) => upd((w) => { w.top_m = v; })} /></Field>
          </div>
          {ent.top_m !== null && <button className="small" onClick={() => upd((w) => { w.top_m = null; })}>Make full height</button>}
          <p className="muted small">
            Length {fmtLen(ent.points.slice(1).reduce((s: number, q: number[], i: number) => s + Math.hypot(q[0] - ent.points[i][0], q[1] - ent.points[i][1]), 0), p.units)} ·
            total loss {[lib.material(ent.material_id), ...ent.layers.map((l: string) => lib.material(l))].reduce((s, m) => s + m.loss_db["5"], 0)} dB @ 5 GHz
            {ent.arc ? " · curved" : ""}
          </p>
        </>
      )}
      {sel.kind === "obstacle" && (
        <>
          <Field label="Name"><Text value={ent.name} onChange={(v) => upd((o) => { o.name = v; })} /></Field>
          <Field label="Material">
            <Select value={ent.material_id} onChange={(v) => upd((o) => { o.material_id = v; if (lib.material(v).per_meter) o.mode = "volume"; })}
              options={mats.filter((m) => m.kind !== "floor").map((m) => ({ value: m.id, label: `${m.name} (${m.loss_db["5"]}${m.per_meter ? " dB/m" : " dB"})` }))} />
          </Field>
          <Field label="Mode">
            <Select value={ent.mode} onChange={(v) => upd((o) => { o.mode = v; })}
              options={[{ value: "edges", label: "Solid – each crossed edge attenuates" }, { value: "volume", label: "Volume – dB per metre inside" }]} />
          </Field>
          <div className="row2">
            <Field label="Bottom (m)"><Num value={ent.bottom_m} step={0.1} min={0} onChange={(v) => upd((o) => { o.bottom_m = v; })} /></Field>
            <Field label="Top (m)"><Num value={ent.top_m} step={0.1} onChange={(v) => upd((o) => { o.top_m = v; })} /></Field>
          </div>
          <p className="muted small">Area {fmtArea(polygonArea(ent.polygon), p.units)}</p>
        </>
      )}
      {sel.kind === "room" && (
        <>
          <Field label="Name"><Text value={ent.name} onChange={(v) => upd((r) => { r.name = v; })} /></Field>
          <div className="row2">
            <Field label="People"><Num value={ent.people} min={0} onChange={(v) => upd((r) => { r.people = Math.round(v); })} /></Field>
            <Field label="Devices / person"><Num value={ent.devices_per_person} step={0.5} min={0} onChange={(v) => upd((r) => { r.devices_per_person = v; })} /></Field>
          </div>
          <Field label="Application profile">
            <Select value={ent.app_profile} onChange={(v) => upd((r) => { r.app_profile = v; })}
              options={Object.entries(LIBRARY.app_profiles).map(([id, a]) => ({ value: id, label: `${a.name} (${a.mbps} Mbps)` }))} />
          </Field>
          <Field label={`Simultaneously active ${Math.round(ent.active_ratio * 100)}%`}>
            <input type="range" min={0.05} max={1} step={0.05} value={ent.active_ratio} onChange={(e) => upd((r) => { r.active_ratio = +e.target.value; })} />
          </Field>
          <Field label="Client mix">
            <div className="mix">
              {LIBRARY.clients.filter((c) => c.id !== "custom").map((c) => (
                <div key={c.id} className="mix-row">
                  <span className="dot" style={{ background: c.color }} /><span className="mix-name">{c.name}</span>
                  <Num value={Math.round((ent.client_mix[c.id] ?? 0) * 100)} min={0} max={100} suffix="%" width={52}
                    onChange={(v) => upd((r) => { if (v > 0) r.client_mix[c.id] = v / 100; else delete r.client_mix[c.id]; })} />
                </div>
              ))}
            </div>
          </Field>
          <p className="muted small">{Math.round(ent.people * ent.devices_per_person)} clients ({Math.round(ent.people * ent.devices_per_person * ent.active_ratio)} active) · {fmtArea(polygonArea(ent.polygon), p.units)}</p>
        </>
      )}
      {sel.kind === "zone" && (
        <>
          <Field label="Name"><Text value={ent.name} onChange={(v) => upd((z) => { z.name = v; })} /></Field>
          <Field label="Type">
            <Select value={ent.kind} onChange={(v) => upd((z) => { z.kind = v; })}
              options={[{ value: "coverage", label: "Include – coverage required" }, { value: "exclusion", label: "Exclude – no coverage, no APs" }, { value: "no_ap", label: "No-AP – no APs mounted here" }]} />
          </Field>
          <p className="muted small">Area {fmtArea(polygonArea(ent.polygon), p.units)}</p>
        </>
      )}
      {sel.kind === "opening" && <Field label="Name"><Text value={ent.name} onChange={(v) => upd((o) => { o.name = v; })} /></Field>}
      {sel.kind === "client" && (
        <Field label="Client type">
          <Select value={ent.type_id} onChange={(v) => upd((c) => { c.type_id = v; })} options={LIBRARY.clients.map((c) => ({ value: c.id, label: c.name }))} />
        </Field>
      )}
      {sel.kind === "path" && <PathEditor path={ent} upd={upd} />}
    </div>
  );
}

function ApEditor({ ap, upd, lib, domain }: { ap: AccessPoint; upd: (fn: (a: AccessPoint) => void) => void; lib: ResolvedLibrary; domain: string }) {
  const model = lib.models.get(ap.model_id);
  return (
    <>
      <div className="row2">
        <Field label="Name"><Text value={ap.name} onChange={(v) => upd((a) => { a.name = v; })} /></Field>
        <Field label="Model">
          <Select value={ap.model_id} onChange={(v) => upd((a) => { a.model_id = v; a.radios = defaultRadios(lib, v, domain); a.mounting = lib.model(v).mounting; })}
            options={[...lib.models.values()].map((m) => ({ value: m.id, label: [m.vendor, m.id].filter(Boolean).join(" ") }))} />
        </Field>
      </div>
      {model && (
        <p className="muted small">
          {model.family} · {model.antenna_type} {model.verified ? "" : <Pill tone="warn">unverified specs</Pill>}
        </p>
      )}
      <div className="row3">
        <Field label="Height (m)"><Num value={ap.mount_height_m} step={0.1} min={0.5} onChange={(v) => upd((a) => { a.mount_height_m = v; })} /></Field>
        <Field label="Azimuth (°)"><Num value={ap.azimuth_deg} step={15} onChange={(v) => upd((a) => { a.azimuth_deg = ((v % 360) + 360) % 360; })} /></Field>
        <Field label="Downtilt (°)"><Num value={ap.downtilt_deg} step={5} min={-90} max={90} onChange={(v) => upd((a) => { a.downtilt_deg = v; })} /></Field>
      </div>
      <div className="row2">
        <Field label="Mounting">
          <Select value={ap.mounting} onChange={(v) => upd((a) => { a.mounting = v; })} options={[{ value: "ceiling", label: "Ceiling" }, { value: "wall", label: "Wall" }, { value: "pole", label: "Pole" }]} />
        </Field>
        <Field label="Mesh role">
          <Select value={ap.mesh_role} onChange={(v) => upd((a) => { a.mesh_role = v; })} options={[{ value: "none", label: "None" }, { value: "portal", label: "Portal (wired)" }, { value: "point", label: "Mesh point" }]} />
        </Field>
      </div>
      <Toggle checked={ap.locked} onChange={(v) => upd((a) => { a.locked = v; })} label="Locked (auto-placement keeps it)" />
      <h4>Radios</h4>
      {ap.radios.map((r, i) => <RadioEditor key={i} r={r} slot={model?.radios.find((s) => s.slot === r.slot)} domain={domain}
        maxTx={model?.max_tx_dbm[r.band] ?? 24} gain={model?.gain_dbi[r.band] ?? 0}
        upd={(fn) => upd((a) => fn(a.radios[i]))} />)}
      <Field label="Notes"><Text value={ap.notes} onChange={(v) => upd((a) => { a.notes = v; })} placeholder="Install notes, cable ID…" /></Field>
    </>
  );
}

function RadioEditor({ r, slot, domain, maxTx, gain, upd }: { r: Radio; slot: any; domain: string; maxTx: number; gain: number; upd: (fn: (r: Radio) => void) => void }) {
  const widths: number[] = slot?.widths?.[r.band] ?? [20];
  const prim = chn.validPrimaries(domain, r.band, r.width);
  const eirpCap = chn.maxEirpDbm(domain, r.band, r.channel, r.width);
  const eff = Math.min(r.tx_power_dbm, maxTx, eirpCap - gain);
  return (
    <div className={`radio ${r.enabled ? "" : "off"}`}>
      <div className="radio-head">
        <Toggle checked={r.enabled} onChange={(v) => upd((x) => { x.enabled = v; })} label={`Slot ${r.slot}`} />
        {slot && slot.bands.length > 1 ? (
          <Select value={r.band} onChange={(v: Band) => upd((x) => {
            x.band = v;
            const ws: number[] = slot.widths[v] ?? [20];
            x.width = Math.min(LIBRARY.defaults.width[v], Math.max(...ws));
            x.channel = chn.validPrimaries(domain, v, x.width)[0] ?? LIBRARY.defaults.channel[v];
          })} options={slot.bands.map((b: Band) => ({ value: b, label: `${b} GHz` }))} />
        ) : <strong>{r.band} GHz</strong>}
        <Select value={r.mode} onChange={(v) => upd((x) => { x.mode = v; })} options={[{ value: "access", label: "Access" }, { value: "monitor", label: "Monitor" }]} />
      </div>
      <div className="row3">
        <Field label="Channel">
          <Select value={r.channel} onChange={(v) => upd((x) => { x.channel = v; })}
            options={(prim.includes(r.channel) ? prim : [r.channel, ...prim]).map((c) => ({ value: c, label: `${c}${chn.isDfs(domain, r.band, c, 20) ? " (DFS)" : ""}` }))} />
        </Field>
        <Field label="Width">
          <Select value={r.width} onChange={(v) => upd((x) => { x.width = v; if (!chn.blockValid(domain, x.band, x.channel, v, true)) x.channel = chn.validPrimaries(domain, x.band, v)[0] ?? x.channel; })}
            options={widths.map((w) => ({ value: w, label: `${w} MHz` }))} />
        </Field>
        <Field label="Tx (dBm)"><Num value={r.tx_power_dbm} step={1} min={0} max={30} onChange={(v) => upd((x) => { x.tx_power_dbm = v; })} /></Field>
      </div>
      <p className="muted small">EIRP {(eff + gain).toFixed(1)} dBm (cap {eirpCap.toFixed(1)}){eff < r.tx_power_dbm ? ` · limited to ${eff.toFixed(1)} dBm conducted` : ""} · centre {chn.radioCenterMhz(r.band, r.channel, r.width)} MHz · block {chn.bondedBlock(r.band, r.channel, r.width)[0].join(",")}</p>
    </div>
  );
}

function PathEditor({ path, upd }: { path: any; upd: (fn: (p: any) => void) => void }) {
  const st = useEditor();
  const run = async () => {
    try {
      const res = await api.post<any>("/api/simulate/roaming", { project: st.project, floor_id: st.floorId, points: path.points, client_type: path.client_type_id });
      st.set("roamResult", { floorId: st.floorId, pathId: path.id, result: res });
    } catch (e) {
      st.notify("error", `Roaming analysis failed: ${e}`);
    }
  };
  return (
    <>
      <Field label="Name"><Text value={path.name} onChange={(v) => upd((p) => { p.name = v; })} /></Field>
      <Field label="Client">
        <Select value={path.client_type_id} onChange={(v) => upd((p) => { p.client_type_id = v; })} options={LIBRARY.clients.map((c) => ({ value: c.id, label: c.name }))} />
      </Field>
      <button className="primary" onClick={run}>Analyze roaming</button>
      <p className="muted small">Results appear in the Roaming tab; roam events are drawn on the map.</p>
    </>
  );
}

function FloorSummary() {
  const st = useEditor();
  const f = currentFloor(st)!;
  const p = st.project!;
  return (
    <table className="kv"><tbody>
      <tr><th>Access points</th><td>{f.aps.length}</td></tr>
      <tr><th>Walls</th><td>{f.walls.length}</td></tr>
      <tr><th>Rooms</th><td>{f.rooms.length} ({f.rooms.reduce((s, r) => s + r.people * r.devices_per_person, 0)} clients)</td></tr>
      <tr><th>Virtual clients</th><td>{f.clients.length}</td></tr>
      <tr><th>Floor extent</th><td>{fmtLen(f.width_m, p.units)} × {fmtLen(f.depth_m, p.units)}</td></tr>
    </tbody></table>
  );
}
