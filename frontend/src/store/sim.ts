// Live simulation results for the active floor, recomputed when the design changes.
import { useEffect, useRef } from "react";
import { create } from "zustand";
import { engineClient, type FloorResult } from "../engine/engineClient";
import type { Band } from "../types/project";
import { useEditor } from "./editor";

interface SimState {
  floorId: string | null;
  result: FloorResult | null;
  error: string | null;
  fidelity: "fast" | "full";
  recomputeSeq: number;
}

export const useSim = create<SimState>(() => ({ floorId: null, result: null, error: null, fidelity: "full", recomputeSeq: 0 }));

export const forceSimRecompute = () => useSim.setState((s) => ({ recomputeSeq: s.recomputeSeq + 1 }));

export const simFor = (band: Band) => useSim.getState().result?.sims[band] ?? null;

/** Only the active editor owns a live job. A drag samples at most one
 * preview at a time, then releases the pool for the final calculation. */
export function useSimulationDriver() {
  const project = useEditor(s => s.project);
  const floorId = useEditor(s => s.floorId);
  const design = useEditor(s => s.panel === "design");
  const dragging = useEditor(s => s.transientBase !== null);
  const recomputeSeq = useSim(s => s.recomputeSeq);
  const latest = useRef(project);
  latest.current = project;
  // During a drag use the original snapshot as a stable effect dependency.
  const base = useEditor(s => s.transientBase ?? s.project);

  useEffect(() => {
    if (!design || !base || !floorId || !base.floors.some(f => f.id === floorId)) {
      useSim.setState({ floorId: null, result: null, error: null });
      useEditor.setState({ computing: false });
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    const fidelity = dragging ? "fast" : "full";
    useSim.setState(s => ({ floorId, result: s.floorId === floorId ? s.result : null, error: null }));
    useEditor.setState({ computing: true });
    let previous: typeof project = null;
    let timer: number;
    const run = async () => {
      const current = latest.current;
      if (signal.aborted || !current) return;
      if (dragging && current === previous) {
        timer = window.setTimeout(run, 60);
        return;
      }
      previous = current;
      try {
        const result = await engineClient().computeFloor(current, floorId, { fidelity, signal });
        if (signal.aborted) return;
        useSim.setState({ floorId, result, error: null, fidelity });
        useEditor.setState({ lastCompute: { ms: Math.round(result.elapsedMs), radios: result.computedRadios } });
        if (dragging) timer = window.setTimeout(run, 60);
        else useEditor.setState({ computing: false });
      } catch (e) {
        if (!signal.aborted) {
          useSim.setState({ error: String(e), result: null });
          useEditor.setState({ computing: false, lastCompute: null });
        }
      }
    };
    timer = window.setTimeout(run, dragging ? 30 : 100);
    return () => { window.clearTimeout(timer); controller.abort(); };
    // Autosave replaces the project wrapper but preserves RF input references.
  }, [design, floorId, dragging, recomputeSeq, base?.id, base?.floors, base?.settings, base?.materials,
    base?.wlan, base?.regulatory_domain, base?.design_profile, base?.requirements_override, base?.ap_overrides, base?.client_overrides]);
}
