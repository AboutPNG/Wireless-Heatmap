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

/** Mount once: keeps useSim in sync with the editor's project/floor. */
export function useSimulationDriver() {
  const project = useEditor((s) => s.project);
  const floorId = useEditor((s) => s.floorId);
  const dragging = useEditor((s) => s.transientBase !== null);
  const recomputeSeq = useSim((s) => s.recomputeSeq);
  const seq = useRef(0);
  const timer = useRef<number | undefined>(undefined);
  const last = useRef<{ project: unknown; floorId: string | null; fidelity: string; seq: number } | null>(null);

  useEffect(() => {
    if (!project || !floorId || !project.floors.some((f) => f.id === floorId)) {
      last.current = null;
      useSim.setState({ floorId: null, result: null, error: null, fidelity: "full" });
      return;
    }
    const fidelity: "fast" | "full" = dragging ? "fast" : "full";
    const prev = last.current;
    // Skip recompute if only non-RF metadata (e.g. version bumped on autosave) changed.
    if (prev && prev.seq === recomputeSeq && prev.floorId === floorId
      && (prev.fidelity === "full" || prev.fidelity === fidelity)) {
      const p = prev.project as typeof project;
      if (p === project || (
        p.floors === project.floors && p.settings === project.settings && p.materials === project.materials
        && p.wlan === project.wlan && p.regulatory_domain === project.regulatory_domain
        && p.design_profile === project.design_profile && p.requirements_override === project.requirements_override
        && p.ap_overrides === project.ap_overrides && p.client_overrides === project.client_overrides
      )) return;
    }
    const my = ++seq.current;
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(async () => {
      useEditor.getState().set("computing", true);
      try {
        const res = await engineClient().computeFloor(project, floorId, { fidelity });
        if (my !== seq.current) return;
        last.current = { project, floorId, fidelity, seq: recomputeSeq };
        useSim.setState({ floorId, result: res, error: null, fidelity });
        useEditor.getState().set("lastCompute", { ms: Math.round(res.elapsedMs), radios: res.computedRadios });
      } catch (e) {
        if (my === seq.current) useSim.setState({ error: String(e) });
      } finally {
        if (my === seq.current) useEditor.getState().set("computing", false);
      }
    }, dragging ? 16 : 120);
    return () => window.clearTimeout(timer.current);
  }, [project, floorId, dragging, recomputeSeq]);
}
