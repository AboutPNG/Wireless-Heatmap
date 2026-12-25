import { useState } from "react";
import { LIBRARY } from "../engine/library";
import { api } from "../lib/api";
import { newFloor, uid } from "../lib/factory";
import { fmtLen } from "../lib/units";
import { currentFloor, useEditor } from "../store/editor";
import type { Pt } from "../types/project";
import { GisDialog } from "./dialogs/GisDialog";
import { Field, Num, Section, Select, Text, Toggle } from "./ui";

export function FloorPanel() {
  const st = useEditor();
  const p = st.project!;
  const floor = currentFloor(st);
  const [busy, setBusy] = useState<string | null>(null);
  const [gis, setGis] = useState(false);
  const floorsByBuilding = p.buildings.map((b) => ({ b, floors: p.floors.filter((f) => f.building_id === b.id).sort((x, y) => y.elevation_m - x.elevation_m) }));
  const orphan = p.floors.filter((f) => !p.buildings.some((b) => b.id === f.building_id));
  const slabMats = [...new Map([...LIBRARY.materials, ...p.materials].filter((m) => m.kind === "floor").map((m) => [m.id, m])).values()];

  const addFloor = (buildingId: string) => {
    const same = p.floors.filter((f) => f.building_id === buildingId);
    const top = same.sort((a, b) => b.elevation_m - a.elevation_m)[0];
    const f = newFloor({ building_id: buildingId, name: `Floor ${same.length + 1}`, level: same.length,
      elevation_m: top ? top.elevation_m + top.floor_height_m : 0, width_m: top?.width_m ?? 50, depth_m: top?.depth_m ?? 30,
      scale_m_per_px: top?.scale_m_per_px ?? 0.05, image: top?.image ? { ...top.image } : null });
    st.mutate((d) => { d.floors.push(f); });
    st.set("floorId", f.id);
  };

  const enhance = async (opts: Record<string, any>) => {
    if (!floor?.image?.asset_id) return;
    const targetFloorId = floor.id;
    const assetId = floor.image.asset_id;
    setBusy("Enhancing…");
    try {
      const r = await api.post<{ asset_id: string }>(`/api/floorplans/${encodeURIComponent(assetId)}/enhance`, opts);
      st.mutate((d) => { const f = d.floors.find((x) => x.id === targetFloorId); if (f?.image) f.image.asset_id = r.asset_id; });
    } catch (e) { st.notify("error", String(e)); }
    setBusy(null);
  };

  const detectWalls = async () => {
    if (!floor?.image?.asset_id) return;
    const targetFloorId = floor.id;
    const assetId = floor.image.asset_id;
    const scale = floor.scale_m_per_px;
    setBusy("Detecting walls…");
    try {
      const r = await api.post<{ walls: { points: Pt[]; material_id: string }[]; count: number }>(
        `/api/floorplans/${encodeURIComponent(assetId)}/detect-walls`, { m_per_px: scale, min_length_m: 1.0 });
      if (!r.count) st.notify("info", "No walls detected – try enhancing the image or calibrating the scale first.");
      else if (confirm(`Add ${r.count} detected walls (material guessed from line thickness)?`)) {
        st.mutate((d) => {
          const f = d.floors.find((x) => x.id === targetFloorId);
          if (f) for (const w of r.walls) f.walls.push({ id: uid("w_"), points: w.points, material_id: w.material_id, layers: [], bottom_m: 0, top_m: null });
        });
      }
    } catch (e) { st.notify("error", String(e)); }
    setBusy(null);
  };

  const selectFloor = (id: string) => {
    if (id === st.floorId) return;
    useEditor.setState({ floorId: id, selection: null, inspect: null });
  };

  return (
    <aside className="floorpanel">
      <Section title="Buildings & floors" actions={
        <button className="small" onClick={() => st.mutate((d) => { d.buildings.push({ id: uid("b_"), name: `Building ${d.buildings.length + 1}`, address: "" }); })}>+ Building</button>}>
        {floorsByBuilding.map(({ b, floors }) => (
          <div key={b.id} className="bldg">
            <div className="bldg-head">
              <Text value={b.name} onChange={(v) => st.mutate((d) => { d.buildings.find((x) => x.id === b.id)!.name = v; })} />
              <button className="small" onClick={() => addFloor(b.id)} title="Add floor above">+ Floor</button>
            </div>
            {floors.map((f) => (
              <button key={f.id} className={`floor-item ${f.id === st.floorId ? "active" : ""}`} onClick={() => selectFloor(f.id)}>
                <span>{f.outdoor ? "🌳 " : ""}{f.name}</span>
                <span className="muted small">{f.aps.length} APs · {fmtLen(f.elevation_m, p.units)}</span>
              </button>
            ))}
          </div>
        ))}
        {orphan.map((f) => <button key={f.id} className="floor-item" onClick={() => selectFloor(f.id)}>{f.name}</button>)}
        <button className="small" onClick={() => setGis(true)}>+ Campus / outdoor map…</button>
      </Section>

      {floor && (
        <details><summary>Floor properties</summary><div className="floor-settings">
          <Field label="Name"><Text value={floor.name} onChange={(v) => st.mutateFloor((f) => { f.name = v; })} /></Field>
          <div className="row2">
            <Field label="Elevation (m)"><Num value={floor.elevation_m} step={0.1} onChange={(v) => st.mutateFloor((f) => { f.elevation_m = v; })} /></Field>
            <Field label="Floor height (m)"><Num value={floor.floor_height_m} step={0.1} min={2} onChange={(v) => st.mutateFloor((f) => { f.floor_height_m = v; })} /></Field>
          </div>
          <Field label="Floor slab">
            <Select value={floor.slab_material_id} onChange={(v) => st.mutateFloor((f) => { f.slab_material_id = v; })}
              options={slabMats.map((m) => ({ value: m.id, label: `${m.name} (${m.loss_db["5"]} dB)` }))} />
          </Field>
          <div className="row2">
            <Field label="Width (m)"><Num value={floor.width_m} step={1} min={1} onChange={(v) => st.mutateFloor((f) => { f.width_m = v; })} /></Field>
            <Field label="Depth (m)"><Num value={floor.depth_m} step={1} min={1} onChange={(v) => st.mutateFloor((f) => { f.depth_m = v; })} /></Field>
          </div>
          <div className="row2">
            <Field label="Offset X (m)" hint="aligns floors"><Num value={floor.offset_x_m} step={0.1} onChange={(v) => st.mutateFloor((f) => { f.offset_x_m = v; })} /></Field>
            <Field label="Offset Y (m)"><Num value={floor.offset_y_m} step={0.1} onChange={(v) => st.mutateFloor((f) => { f.offset_y_m = v; })} /></Field>
          </div>
          <Field label="Scale" hint={floor.image ? `${(1 / floor.scale_m_per_px).toFixed(1)} px per metre · use Set scale to calibrate` : "no plan image"}>
            <Num value={floor.scale_m_per_px} step={0.001} min={0.00001} suffix="m/px" onChange={(v) => st.mutateFloor((f) => {
              f.scale_m_per_px = v;
              if (f.image) { f.width_m = Math.max(f.width_m, f.image.width_px * v); f.depth_m = Math.max(f.depth_m, f.image.height_px * v); }
            })} />
          </Field>
          <Toggle checked={floor.outdoor} onChange={(v) => st.mutateFloor((f) => { f.outdoor = v; })} label="Outdoor / campus area" />
          {floor.image?.asset_id && (
            <div className="btn-row">
              <button className="small" disabled={!!busy} onClick={() => enhance({ grayscale: true, contrast: true, denoise: true })}>Enhance</button>
              <button className="small" disabled={!!busy} onClick={() => enhance({ remove_color: true, threshold: true, remove_small_px: 25 })}>Clean up</button>
              <button className="small" disabled={!!busy} onClick={detectWalls}>Detect walls</button>
            </div>
          )}
          {busy && <p className="muted small">{busy}</p>}
          <div className="btn-row">
            <button className="small danger" disabled={p.floors.length < 2} onClick={() => {
              if (!confirm(`Delete ${floor.name} and everything on it?`)) return;
              st.mutate((d) => { d.floors = d.floors.filter((f) => f.id !== floor.id); });
              useEditor.setState({ floorId: p.floors.find((f) => f.id !== floor.id)?.id ?? null, selection: null, inspect: null });
            }}>Delete floor</button>
          </div>
        </div></details>
      )}

      <Section title="Layers">
        <div className="layers">
          {([["showHeat", "Heatmap"], ["contours", "Contours"], ["smooth", "Smooth"], ["showWalls", "Walls"], ["showRooms", "Rooms"],
            ["showZones", "Zones"], ["showAps", "APs"], ["showLabels", "Labels"], ["showClients", "Clients"], ["showPaths", "Paths"],
            ["showGrid", "Grid"], ["showRulers", "Rulers"], ["grayscalePlan", "Grey plan"], ["showOtherFloorAps", "APs ±1 floor"]] as const).map(([k, label]) => (
            <Toggle key={k} checked={st.view[k] as boolean} onChange={(v) => st.setView({ [k]: v })} label={label} />
          ))}
        </div>
        <Field label={`Heatmap opacity ${Math.round(st.view.heatOpacity * 100)}%`}>
          <input type="range" min={0.1} max={1} step={0.05} value={st.view.heatOpacity} onChange={(e) => st.setView({ heatOpacity: +e.target.value })} />
        </Field>
        <Field label={`Plan opacity ${Math.round(st.view.planOpacity * 100)}%`}>
          <input type="range" min={0} max={1} step={0.05} value={st.view.planOpacity} onChange={(e) => st.setView({ planOpacity: +e.target.value })} />
        </Field>
      </Section>
      {floor && floor.aps.length > 0 && <Section title={`Access points · ${floor.aps.length}`}>
        {floor.aps.map(ap => <button className={`floor-item ${st.selection?.id === ap.id ? "active" : ""}`} key={ap.id}
          onClick={() => {
            st.setView({ showAps: true });
            useEditor.setState({ selection: { kind: "ap", id: ap.id }, tool: "select", showInspector: true });
            window.dispatchEvent(new CustomEvent("planner:locate", { detail: [ap.x, ap.y] }));
          }}><span>{ap.name}</span><span className="muted small">{ap.model_id}</span></button>)}
      </Section>}
      {gis && <GisDialog onClose={() => setGis(false)} />}
    </aside>
  );
}
