import { useState } from "react";
import { fmtLen, fromUnits, UNIT_LABEL } from "../../lib/units";
import { currentFloor, useEditor } from "../../store/editor";
import type { Floor, Units } from "../../types/project";
import { Field, Modal, Num, Select } from "../ui";

/** Rescale every coordinate on the floor by k (geometry is stored in metres). */
export function rescaleFloor(f: Floor, k: number) {
  const s = (p: [number, number]): [number, number] => [p[0] * k, p[1] * k];
  f.walls.forEach((w) => { w.points = w.points.map(s); if (w.arc) w.arc = { ...w.arc, cx: w.arc.cx * k, cy: w.arc.cy * k, r: w.arc.r * k }; });
  for (const list of [f.obstacles, f.openings, f.zones, f.rooms]) (list as any[]).forEach((o) => { o.polygon = o.polygon.map(s); });
  f.aps.forEach((a) => { a.x *= k; a.y *= k; });
  f.readings?.forEach(r => { r.x *= k; r.y *= k; });
  f.clients.forEach((c) => { c.x *= k; c.y *= k; });
  f.paths.forEach((p) => { p.points = p.points.map(s); });
  f.width_m *= k;
  f.depth_m *= k;
  f.scale_m_per_px *= k;
}

export function ScaleDialog({ measuredM, onClose }: { measuredM: number; onClose: () => void }) {
  const st = useEditor();
  const p = st.project!;
  const floor = currentFloor(st)!;
  const [units, setUnits] = useState<Units>(p.units);
  const [value, setValue] = useState(40);
  const apply = () => {
    const known = fromUnits(value, units);
    if (!(known > 0) || measuredM <= 0) return;
    const k = known / measuredM;
    st.mutateFloor((f) => rescaleFloor(f, k));
    st.notify("success", `Scale set: ${(1 / (floor.scale_m_per_px * k)).toFixed(2)} px per metre`);
    window.dispatchEvent(new Event("arubaplan:fit"));
    onClose();
  };
  return (
    <Modal title="Set real-world scale" onClose={onClose} footer={<><button onClick={onClose}>Cancel</button><button className="primary" onClick={apply}>Apply scale</button></>}>
      <p>The line you drew currently measures <strong>{fmtLen(measuredM, p.units)}</strong> ({(measuredM / floor.scale_m_per_px).toFixed(0)} px on the plan). Enter its real length:</p>
      <div className="row2">
        <Field label="Known length"><Num value={value} step={0.5} min={0.01} onChange={setValue} /></Field>
        <Field label="Units"><Select value={units} onChange={setUnits} options={(["ft", "in", "m", "cm"] as Units[]).map((u) => ({ value: u, label: UNIT_LABEL[u] }))} /></Field>
      </div>
      <p className="muted small">All walls, APs, rooms and zones on this floor are rescaled with the drawing so nothing shifts relative to the plan.</p>
    </Modal>
  );
}
