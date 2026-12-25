import { useEffect, useMemo, useRef, useState } from "react";
import { makeGrid } from "../../engine/propagation";
import { coverageMask } from "../../engine/simulation";
import { fmtArea } from "../../lib/units";
import { ResolvedLibrary } from "../../engine/library";
import { api, loadPlan } from "../../lib/api";
import { currentFloor, useEditor } from "../../store/editor";
import type { AccessPoint, Floor } from "../../types/project";
import { Field, KV, Modal, Num, Pill, Select, Toggle } from "../ui";

interface Placement {
  floor_id: string; model_id: string; new_aps: AccessPoint[]; kept_aps: string[]; solver: string;
  ap_count: number; predicted_coverage_pct: number; oversaturated_pct: number; candidates: number;
  eval_points: number; elapsed_s: number; capacity_notes: string[];
}

const MODES = [
  { value: "coverage", label: "Coverage optimised – minimum AP count at the target" },
  { value: "capacity", label: "Capacity optimised – adds APs where rooms overload airtime" },
  { value: "high_density", label: "High density – -60 dBm, dual coverage, small cells" },
  { value: "voice", label: "Voice – -65 dBm primary with -67 dBm secondary coverage" },
] as const;

function PlacementPreview({ result, floor }: { result: Placement; floor: Floor }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const ctx = canvas.current!.getContext("2d")!;
    const scale = Math.min(760 / floor.width_m, 540 / floor.depth_m);
    const draw = (image?: HTMLImageElement) => {
      ctx.resetTransform();
      ctx.clearRect(0, 0, 800, 580);
      ctx.translate(400 - floor.width_m * scale / 2, 290 - floor.depth_m * scale / 2);
      ctx.scale(scale, scale);
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, floor.width_m, floor.depth_m);
      if (image && floor.image) {
        ctx.drawImage(image, 0, 0, floor.image.width_px * floor.scale_m_per_px, floor.image.height_px * floor.scale_m_per_px);
      }
      for (const zone of floor.zones) {
        ctx.fillStyle = zone.kind === "coverage" ? "#50b9901a" : "#dc3a4244";
        ctx.beginPath();
        zone.polygon.forEach(([x, y]) => ctx.lineTo(x, y));
        ctx.fill();
      }
      ctx.lineWidth = 3 / scale;
      ctx.strokeStyle = "#47647c";
      for (const wall of floor.walls) {
        ctx.beginPath();
        wall.points.forEach(([x, y]) => ctx.lineTo(x, y));
        ctx.stroke();
      }
      const kept = floor.aps.filter(ap => result.kept_aps.includes(ap.id));
      for (const ap of [...kept, ...result.new_aps]) {
        ctx.beginPath();
        ctx.arc(ap.x, ap.y, 10 / scale, 0, 2 * Math.PI);
        ctx.fillStyle = ap.locked ? "#e48012" : "#115dc7";
        ctx.fill();
        ctx.strokeStyle = "white";
        ctx.stroke();
      }
    };
    draw();
    let active = true;
    if (floor.image?.asset_id) loadPlan(floor.image.asset_id).then(img => { if (active) draw(img); })
      .catch(() => { /* Geometry remains available if the plan image is offline. */ });
    return () => { active = false; };
  }, [result, floor]);
  return <div>
    <canvas className="placement-preview" ref={canvas} width={800} height={580} aria-label="Proposed AP locations" />
    <p className="small">Blue · {result.new_aps.length} proposed{result.kept_aps.length > 0 && `   Orange · ${result.kept_aps.length} locked`}</p>
  </div>;
}

export function AutoPlaceDialog({ onClose }: { onClose: () => void }) {
  const st = useEditor();
  const p = st.project!;
  const floor = currentFloor(st)!;
  const lib = useMemo(() => new ResolvedLibrary(p), [p.ap_overrides, p.design_profile, p.requirements_override]);
  const req = lib.requirements(p);
  const availModels = [...lib.models.values()].filter((m) => m.environment === (floor.outdoor ? "outdoor" : "indoor"));
  const [mode, setMode] = useState<string>(p.design_profile === "high_density" ? "high_density" : p.design_profile === "voice" ? "voice" : "coverage");
  const [model, setModel] = useState(availModels.some((m) => m.id === st.toolOpts.apModelId) ? st.toolOpts.apModelId : availModels[0]?.id ?? "AP-635");
  const [target, setTarget] = useState<number>(req?.min_rssi ?? -67);
  const [goal, setGoal] = useState<number>(req?.coverage_goal_pct ?? 95);
  const [height, setHeight] = useState(floor.outdoor ? 6 : 3);
  const [quick, setQuick] = useState(true);
  const [keep, setKeep] = useState(true);
  const [coverNoAp, setCoverNoAp] = useState(false);
  const area = useMemo(() => {
    const res = Math.max(1.0, Math.sqrt((floor.width_m * floor.depth_m) / 25000), Math.max(floor.width_m, floor.depth_m) / 25000);
    const g = makeGrid(floor, res);
    const m = coverageMask(floor, g.px, g.py, !coverNoAp);
    let n = 0;
    for (let i = 0; i < m.length; i++) n += m[i];
    const count = (k: string) => floor.zones.filter((z) => z.kind === k).length;
    return { m2: n * res * res, include: count("coverage"), exclude: count("exclusion"), noAp: count("no_ap") };
  }, [floor, coverNoAp]);
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<Placement | null>(null);
  const [failure, setFailure] = useState("");
  const [elapsed, setElapsed] = useState(0);
  const active = useRef<AbortController | null>(null);
  useEffect(() => {
    setRes(null);
    setFailure("");
    return () => active.current?.abort();
  }, [mode, model, goal, target, height, keep, coverNoAp, quick, p.floors]);
  useEffect(() => {
    if (!busy) return;
    const started = Date.now();
    const timer = setInterval(() => setElapsed(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => clearInterval(timer);
  }, [busy]);
  const run = async () => {
    const controller = new AbortController();
    active.current = controller;
    const timeout = window.setTimeout(() => controller.abort("timeout"), 120000);
    setBusy(true);
    setFailure("");
    setElapsed(0);
    setRes(null);
    try {
      const result = await api.post<Placement>("/api/optimize/placement", { project: p, floor_id: floor.id, mode, model_id: model, target_rssi: mode === "high_density" ? undefined : target,
        coverage_goal_pct: goal, time_limit_s: quick ? 6 : undefined, mount_height_m: height, keep_existing: keep, cover_no_ap_zones: coverNoAp }, controller.signal);
      if (controller.signal.aborted) return;
      if (!Array.isArray(result.new_aps) || !Array.isArray(result.kept_aps) || !Array.isArray(result.capacity_notes) || result.floor_id !== floor.id || result.model_id !== model)
        throw new Error("Unexpected placement result. Please retry.");
      setRes(result);
    } catch (e) {
      if (controller.signal.reason === "timeout") setFailure("The planner took over two minutes. Check floor scale and retry with a smaller coverage zone.");
      else if (!controller.signal.aborted) setFailure(String(e));
    } finally {
      window.clearTimeout(timeout);
      active.current = null;
      setBusy(false);
    }
  };
  const apply = () => {
    if (!res || res.floor_id !== useEditor.getState().floorId) return;
    st.mutateFloor(f => { f.aps = [...f.aps.filter(a => res.kept_aps.includes(a.id)), ...res.new_aps]; });
    st.setToolOpts({ apModelId: model });
    st.setView({ showAps: true, showHeat: true });
    useEditor.setState({ selection: null, inspect: null, band: "5", tool: "select", panel: "design" });
    st.notify("success", `Placed ${res.new_aps.length} APs (${res.solver}).`);
    onClose();
  };
  const locked = floor.aps.filter((a) => a.locked).length;
  return (
    <Modal wide={!!res} title={`Automatic AP placement — ${floor.name}`} onClose={onClose} footer={<>
      <button onClick={onClose}>Cancel</button>
      <button disabled={busy} onClick={run}>{busy ? `Optimising… ${elapsed}s` : res ? "Re-run" : "Run optimiser"}</button>
      <button className="primary" disabled={!res || busy} onClick={apply}>Apply {res ? `${res.new_aps.length} APs` : ""}</button></>}>
      <div className={res ? "placement-layout" : ""}><div>
      {failure && <div role="alert" className="failure">{failure}</div>}
      {busy && <progress aria-label="Calculating placement" />}
      <fieldset className="placement-fields" disabled={busy}>
      <Field label="Optimisation mode"><Select value={mode} onChange={(v: string) => { setMode(v); setTarget(v === "voice" ? -65 : req.min_rssi); }} options={MODES as any} /></Field>
      <div className="row2">
        <Field label="AP model"><Select value={model} onChange={setModel} options={availModels.map((m) => ({ value: m.id, label: [m.vendor, m.id].filter(Boolean).join(" ") }))} /></Field>
        <Field label="Mount height (m)"><Num value={height} step={0.1} min={1} onChange={setHeight} /></Field>
      </div>
      <div className="row2">
        <Field label="Target RSSI (dBm)" hint={mode === "high_density" ? "fixed at -60 dBm in High density mode" : undefined}><Num value={mode === "high_density" ? -60 : target} disabled={mode === "high_density"} onChange={setTarget} /></Field>
        <Field label="Coverage goal (% of area)"><Num value={goal} min={50} max={100} onChange={setGoal} /></Field>
      </div>
      {lib.model(model).wifi.startsWith("Wi-Fi 7") && <p className="muted small">Wi-Fi 7 · 802.11be EHT</p>}
      <Toggle checked={quick} onChange={setQuick} label="Quick search · 6 s solver budget, plus RF calculations" />
      <Toggle checked={keep} onChange={setKeep} label={`Keep ${locked} locked AP${locked === 1 ? "" : "s"}; replace the others`} />
      {area.noAp > 0 && (
        <Toggle checked={coverNoAp} onChange={setCoverNoAp}
          label={`Still require coverage inside the ${area.noAp} No-AP zone${area.noAp === 1 ? "" : "s"} (e.g. stairwells where APs can't be mounted)`} />
      )}
      </fieldset>
      <p className="small">
        <strong>Area to cover: {fmtArea(area.m2, p.units)}</strong> —{" "}
        {area.include ? `${area.include} include (coverage) zone${area.include === 1 ? "" : "s"}` : "inside the building walls (no include zones drawn)"}
        {area.exclude ? `, minus ${area.exclude} excluded zone${area.exclude === 1 ? "" : "s"}` : ""}
        {area.noAp && !coverNoAp ? `, minus ${area.noAp} No-AP zone${area.noAp === 1 ? "" : "s"}` : ""}.
        APs are never placed in excluded or No-AP zones, or outside the area to cover.
      </p>
      <p className="muted small">Uses a fast 5 GHz estimate. Applying replaces {floor.aps.length - (keep ? locked : 0)} APs and switches the map to 5 GHz.
        The full live simulation can differ. You can undo the placement.</p>
      {res && res.predicted_coverage_pct < goal && <p className="warn">Coverage is below the requested goal. Review the zones or change the model before applying.</p>}
      </div>{res && <div>
        <PlacementPreview result={res} floor={floor} />
        <KV rows={[["APs", `${res.ap_count} (${res.new_aps.length} new)`], ["Predicted coverage", <Pill tone={res.predicted_coverage_pct >= goal ? "good" : "warn"}>{res.predicted_coverage_pct}%</Pill>],
          ["Over-saturated area", `${res.oversaturated_pct}%`], ["Solver", res.solver], ["Search space", `${res.candidates} candidates × ${res.eval_points} points`],
          ["Time", `${res.elapsed_s} s`], ...(res.capacity_notes.length ? [["Capacity", res.capacity_notes.join("; ")] as [string, string]] : [])]} />
      </div>}</div>
    </Modal>
  );
}
