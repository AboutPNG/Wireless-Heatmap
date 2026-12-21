/// <reference lib="webworker" />
// Propagation worker: computes per-radio RSSI grids off the main thread.
import type { Project } from "../types/project";
import { ResolvedLibrary } from "./library";
import { PropagationEngine, Scene, makeGrid } from "./propagation";

let project: Project | null = null;
let engine: PropagationEngine | null = null;

type Msg =
  | { type: "project"; project: Project }
  | { type: "grid"; jobId: number; floorId: string; res: number; keys: string[]; fidelity: "fast" | "full" };

self.onmessage = (ev: MessageEvent<Msg>) => {
  const msg = ev.data;
  if (msg.type === "project") {
    project = msg.project;
    engine = null;
    return;
  }
  if (msg.type === "grid") {
    try {
      if (!project) throw new Error("no project loaded in worker");
      if (!engine) engine = new PropagationEngine(new Scene(project, new ResolvedLibrary(project)));
      const floor = engine.scene.floorById(msg.floorId);
      const grid = makeGrid(floor, msg.res);
      const wanted = new Set(msg.keys);
      const seen = new Set<string>();
      const sources = engine.relevantSources(msg.floorId).filter((s) => {
        if (!wanted.has(s.key) || seen.has(s.key)) return false;
        seen.add(s.key);
        return true;
      });
      const results: { key: string; data: Float32Array }[] = [];
      for (const s of sources) results.push({ key: s.key, data: engine.gridRssi(s, grid, msg.fidelity) });
      (self as DedicatedWorkerGlobalScope).postMessage({ jobId: msg.jobId, results }, results.map((r) => r.data.buffer));
    } catch (e) {
      (self as DedicatedWorkerGlobalScope).postMessage({ jobId: msg.jobId, error: String(e) });
    }
  }
};
