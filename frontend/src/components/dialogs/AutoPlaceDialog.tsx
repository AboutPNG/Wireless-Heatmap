import { useMemo, useState } from "react";
import { makeGrid } from "../../engine/propagation";
import { coverageMask } from "../../engine/simulation";
import { fmtArea } from "../../lib/units";
import { ResolvedLibrary } from "../../engine/library";
import { api } from "../../lib/api";
import { currentFloor, useEditor } from "../../store/editor";
import type { AccessPoint } from "../../types/project";
import { Field, KV, Modal, Num, Pill, Select, Toggle } from "../ui";

const MODES = [
  { value: "coverage", label: "Coverage optimised – minimum AP count at the target" },
  { value: "capacity", label: "Capacity optimised – adds APs where rooms overload airtime" },
  { value: "high_density", label: "High density – -60 dBm, dual coverage, small cells" },
  { value: "voice", label: "Voice – -65 dBm primary with -67 dBm secondary coverage" },
] as const;

export function AutoPlaceDialog({ onClose }: { onClose: () => void }) {
  const st = useEditor();
  const p = st.project!;
  const floor = currentFloor(st)!;
  const lib = useMemo(() => new ResolvedLibrary(p), [p.ap_overrides, p.design_profile, p.requirements_override]);
  const req = lib.requirements(p);
  const availModels = [...lib.models.values()].filter((m) => m.environment === (floor.outdoor ? "outdoor" : "indoor") || floor.outdoor);
  const [mode, setMode] = useState<string>(p.design_profile === "high_density" ? "high_density" : p.design_profile === "voice" ? "voice" : "coverage");
  const [model, setModel] = useState(availModels.some((m) => m.id === st.toolOpts.apModelId) ? st.toolOpts.apModelId : availModels[0]?.id ?? "AP-635");
  const [target, setTarget] = useState<number>(req?.min_rssi ?? -67);
  const [goal, setGoal] = useState<number>(req?.coverage_goal_pct ?? 95);
  const [height, setHeight] = useState(3);
  const [keep, setKeep] = useState(true);
  const [coverNoAp, setCoverNoAp] = useState(false);
  const area = useMemo(() => {
    const res = Math.max(1.0, Math.sqrt((floor.width_m * floor.depth_m) / 25000));
    const g = makeGrid(floor, res);
    const m = coverageMask(floor, g.px, g.py, !coverNoAp);
    let n = 0;
    for (let i = 0; i < m.length; i++) n += m[i];
    const count = (k: string) => floor.zones.filter((z) => z.kind === k).length;
    return { m2: n * res * res, include: count("coverage"), exclude: count("exclusion"), noAp: count("no_ap") };
  }, [floor, coverNoAp]);
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<any | null>(null);
  const run = async () => {
    setBusy(true);
    setRes(null);
    try {
      setRes(await api.post("/api/optimize/placement", { project: p, floor_id: floor.id, mode, model_id: model, target_rssi: mode === "high_density" ? undefined : target,
        coverage_goal_pct: goal, mount_height_m: height, keep_existing: keep, cover_no_ap_zones: coverNoAp }));
    } catch (e) { st.notify("error", `Auto-placement failed: ${e}`); }
    setBusy(false);
  };
  const apply = () => {
    st.mutateFloor((f) => { f.aps = [...f.aps.filter((a) => keep && a.locked), ...(res.new_aps as AccessPoint[])]; });
    st.notify("success", `Placed ${res.new_aps.length} APs (${res.solver}).`);
    onClose();
  };
  const locked = floor.aps.filter((a) => a.locked).length;
  return (
    <Modal title={`Automatic AP placement — ${floor.name}`} onClose={onClose} footer={<>
      <button onClick={onClose}>Cancel</button>
      <button disabled={busy} onClick={run}>{busy ? "Optimising…" : res ? "Re-run" : "Run optimiser"}</button>
      <button className="primary" disabled={!res || busy} onClick={apply}>Apply {res ? `${res.new_aps.length} APs` : ""}</button></>}>
      <Field label="Optimisation mode"><Select value={mode} onChange={setMode} options={MODES as any} /></Field>
      <div className="row2">
        <Field label="AP model"><Select value={model} onChange={setModel} options={availModels.map((m) => ({ value: m.id, label: m.id }))} /></Field>
        <Field label="Mount height (m)"><Num value={height} step={0.1} min={1} onChange={setHeight} /></Field>
      </div>
      <div className="row2">
        <Field label="Target RSSI (dBm)" hint={mode === "high_density" ? "fixed at -60 dBm in High density mode" : undefined}><Num value={mode === "high_density" ? -60 : target} disabled={mode === "high_density"} onChange={setTarget} /></Field>
        <Field label="Coverage goal (% of area)"><Num value={goal} min={50} max={100} onChange={setGoal} /></Field>
      </div>
      <Toggle checked={keep} onChange={setKeep} label={`Keep ${locked} locked AP${locked === 1 ? "" : "s"}; replace the others`} />
      {area.noAp > 0 && (
        <Toggle checked={coverNoAp} onChange={setCoverNoAp}
          label={`Still require coverage inside the ${area.noAp} No-AP zone${area.noAp === 1 ? "" : "s"} (e.g. stairwells where APs can't be mounted)`} />
      )}
      <p className="small">
        <strong>Area to cover: {fmtArea(area.m2, p.units)}</strong> —{" "}
        {area.include ? `${area.include} include (coverage) zone${area.include === 1 ? "" : "s"}` : "inside the building walls (no include zones drawn)"}
        {area.exclude ? `, minus ${area.exclude} excluded zone${area.exclude === 1 ? "" : "s"}` : ""}
        {area.noAp && !coverNoAp ? `, minus ${area.noAp} No-AP zone${area.noAp === 1 ? "" : "s"}` : ""}.
        APs are never placed in excluded or No-AP zones, or outside the area to cover.
      </p>
      <p className="muted small">Finds the fewest APs that reach the target over the coverage goal: a greedy solution first, an exact
        integer program (HiGHS) when it can beat it in time, then local refinement against over-saturation. Voice and High density
        require two APs at every point, so they need several times more APs. Channels are assigned automatically.</p>
      {res && (
        <KV rows={[["APs", `${res.ap_count} (${res.new_aps.length} new)`], ["Predicted coverage", <Pill tone={res.predicted_coverage_pct >= goal ? "good" : "warn"}>{res.predicted_coverage_pct}%</Pill>],
          ["Over-saturated area", `${res.oversaturated_pct}%`], ["Solver", res.solver], ["Search space", `${res.candidates} candidates × ${res.eval_points} points`],
          ["Time", `${res.elapsed_s} s`], ...(res.capacity_notes.length ? [["Capacity", res.capacity_notes.join("; ")] as [string, string]] : [])]} />
      )}
    </Modal>
  );
}
