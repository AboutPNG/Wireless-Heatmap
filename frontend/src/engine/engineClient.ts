// Main-thread coordinator: a pool of propagation workers plus a per-radio grid cache.
// Moving one AP recomputes only that AP's grids; wall edits invalidate the affected floors.
import type { Band, Project } from "../types/project";
import { ResolvedLibrary } from "./library";
import { PropagationEngine, Scene, makeGrid, sceneSignature } from "./propagation";
import { FloorSim, runCapacity, type CapacityResult } from "./simulation";

interface Pending { resolve: (r: { key: string; data: Float32Array }[]) => void; reject: (e: Error) => void }

export interface FloorResult {
  sims: Partial<Record<Band, FloorSim>>;
  capacity: CapacityResult | null;
  elapsedMs: number;
  computedRadios: number;
}

const MAX_CACHE = 2500;

export class EngineClient {
  private workers: Worker[] = [];
  private workerProjects: (Project | null)[] = [];
  private workerPending = new Map<number, Set<number>>();
  private pending = new Map<number, Pending & { workerIdx: number }>();
  private jobSeq = 0;
  private cache = new Map<string, Float32Array>();
  private rr = 0;

  constructor(size = Math.max(1, Math.min(6, (navigator.hardwareConcurrency || 4) - 1))) {
    for (let i = 0; i < size; i++) {
      const w = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
      this.workerProjects.push(null);
      this.workerPending.set(i, new Set());
      const failWorker = (msg: string) => {
        const ids = this.workerPending.get(i);
        if (!ids) return;
        for (const id of ids) {
          const p = this.pending.get(id);
          if (p) {
            this.pending.delete(id);
            p.reject(new Error(msg));
          }
        }
        ids.clear();
      };
      w.onmessage = (ev) => {
        const { jobId, results, error } = ev.data;
        const p = this.pending.get(jobId);
        if (!p) return;
        this.pending.delete(jobId);
        this.workerPending.get(p.workerIdx)?.delete(jobId);
        if (error) p.reject(new Error(error));
        else p.resolve(results);
      };
      w.onerror = (ev) => failWorker(ev.message || "propagation worker crashed");
      w.onmessageerror = () => failWorker("propagation worker message deserialization failed");
      this.workers.push(w);
    }
  }

  get poolSize() {
    return this.workers.length;
  }

  private syncWorker(workerIdx: number, project: Project) {
    if (this.workerProjects[workerIdx] === project) return;
    this.workerProjects[workerIdx] = project;
    this.workers[workerIdx].postMessage({ type: "project", project });
  }

  private run(workerIdx: number, floorId: string, res: number, keys: string[], fidelity: "fast" | "full") {
    const jobId = ++this.jobSeq;
    return new Promise<{ key: string; data: Float32Array }[]>((resolve, reject) => {
      this.pending.set(jobId, { resolve, reject, workerIdx });
      this.workerPending.get(workerIdx)?.add(jobId);
      this.workers[workerIdx].postMessage({ type: "grid", jobId, floorId, res, keys, fidelity });
    });
  }

  private getCached(key: string): Float32Array | undefined {
    const hit = this.cache.get(key);
    if (hit !== undefined) {
      // LRU touch
      this.cache.delete(key);
      this.cache.set(key, hit);
    }
    return hit;
  }

  private remember(key: string, data: Float32Array) {
    if (this.cache.has(key)) this.cache.delete(key);
    else if (this.cache.size >= MAX_CACHE) {
      const first = this.cache.keys().next().value;
      if (first !== undefined) this.cache.delete(first);
    }
    this.cache.set(key, data);
  }

  clear() {
    this.cache.clear();
  }

  /** Compute simulations for one floor (all bands so capacity metrics are consistent). */
  async computeFloor(project: Project, floorId: string, opts: { res?: number; fidelity?: "fast" | "full"; bands?: Band[] } = {}):
    Promise<FloorResult> {
    if (!this.workers.length) throw new Error("EngineClient disposed");
    const t0 = performance.now();
    const res = opts.res ?? project.settings.grid_resolution_m;
    const fidelity = opts.fidelity ?? "full";
    const bands = opts.bands ?? (["2.4", "5", "6"] as Band[]);
    const bandSet = new Set(bands);
    const lib = new ResolvedLibrary(project);
    const scene = new Scene(project, lib);
    const engine = new PropagationEngine(scene);
    const floor = scene.floorById(floorId);
    const fi = scene.floorIndex.get(floorId)!;
    const span = project.settings.floor_bleed_floors;
    const nearFloors = scene.floorsSorted.filter((_, i) => Math.abs(i - fi) <= span).map((f) => f.id);
    const sig = sceneSignature(project, nearFloors);
    const grid = makeGrid(floor, res);
    const all = engine.relevantSources(floorId).filter((s) => bandSet.has(s.band));
    const keyFor = (k: string, fid: string) => `${floorId}|${res}|${fid}|${sig}|${k}`;
    const cacheKey = (k: string) => keyFor(k, fidelity);
    // A full-fidelity grid is always an acceptable answer for a fast request (e.g. the
    // APs that are not being dragged), so only genuinely new radios get computed.
    const lookup = (k: string) => this.getCached(cacheKey(k)) ?? (fidelity === "fast" ? this.getCached(keyFor(k, "full")) : undefined);
    const missing = [...new Set(all.map((s) => s.key))].filter((k) => !lookup(k));
    if (missing.length) {
      const chunks: string[][] = this.workers.map(() => []);
      missing.forEach((k) => chunks[this.rr++ % this.workers.length].push(k));
      const results = await Promise.all(chunks.map((c, i) => {
        if (!c.length) return Promise.resolve([]);
        this.syncWorker(i, project);
        return this.run(i, floorId, res, c, fidelity);
      }));
      for (const r of results.flat()) this.remember(cacheKey(r.key), r.data);
    }
    const req = lib.requirements(project);
    const sims: Partial<Record<Band, FloorSim>> = {};
    for (const b of bands) {
      const srcs = all.filter((s) => s.band === b);
      const P = srcs.map((s) => lookup(s.key) ?? new Float32Array(grid.px.length).fill(-200));
      sims[b] = new FloorSim(scene, project, floorId, b, grid, srcs, P, req);
    }
    const capacity = floor.rooms.length && bands.length === 3 ? runCapacity(project, floorId, sims, lib) : null;
    return { sims, capacity, elapsedMs: performance.now() - t0, computedRadios: missing.length };
  }

  dispose() {
    for (const p of this.pending.values()) p.reject(new Error("EngineClient disposed"));
    this.pending.clear();
    this.workerPending.clear();
    for (const w of this.workers) w.terminate();
    this.workers = [];
    this.workerProjects = [];
  }
}

let shared: EngineClient | null = null;
export function engineClient() {
  if (!shared) shared = new EngineClient();
  return shared;
}
