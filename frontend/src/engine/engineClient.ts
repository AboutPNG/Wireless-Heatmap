// Main-thread coordinator: a pool of propagation workers plus a per-radio grid cache.
// Moving one AP recomputes only that AP's grids; wall edits invalidate the affected floors.
import type { Band, Floor, Project } from "../types/project";
import { ResolvedLibrary } from "./library";
import { PropagationEngine, Scene, makeGrid, sceneSignature } from "./propagation";
import { FloorSim, runCapacity, type CapacityResult } from "./simulation";

type GridReply = { key: string; data: Float32Array }[];
interface Slot {
  worker?: Worker;
  project?: Project;
  cancel?: () => void;
}

export interface FloorResult {
  sims: Partial<Record<Band, FloorSim>>;
  capacity: CapacityResult | null;
  elapsedMs: number;
  computedRadios: number;
}

// Bound both the metric arrays and the radio × receiver matrix. Long,
// narrow plans also have to fit into a WebGL texture.
export function liveResolution(floor: Floor, requested: number, radios: number) {
  const { width_m: w, depth_m: h } = floor;
  if (![w, h, requested].every(x => Number.isFinite(x) && x > 0)) throw new Error("Check floor dimensions and grid resolution.");
  const limit = Math.max(1, Math.min(180000, Math.floor(6000000 / Math.max(1, radios))));
  let res = Math.max(requested, w / 4096, h / 4096, Math.sqrt(w * h / limit));
  while (Math.ceil(w / res) * Math.ceil(h / res) > limit) res *= 1.01;
  return res === requested ? res : Math.ceil(res * 1000) / 1000;
}

export class EngineClient {
  private slots: Slot[];
  private jobSeq = 0;
  private cache = new Map<string, Float32Array>();
  private bytes = 0;
  private rr = 0;
  private tail: Promise<void> = Promise.resolve();

  constructor(size = Math.max(1, Math.min(6, (navigator.hardwareConcurrency || 4) - 1)),
              private cacheBudget = 96 * 1024 * 1024, private timeoutMs = 60000) {
    this.slots = Array.from({ length: size }, () => ({}));
  }

  get poolSize() { return this.slots.length; }

  private run(slot: Slot, project: Project, floorId: string, res: number, keys: string[],
              fidelity: "fast" | "full", signal: AbortSignal) {
    const jobId = ++this.jobSeq;
    return new Promise<GridReply>((resolve, reject) => {
      signal.throwIfAborted();
      const worker = slot.worker ??= new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
      const cancel = () => fail(new DOMException("Simulation cancelled", "AbortError"));
      const timer = setTimeout(() => fail(new Error("Simulation timed out. Try a coarser grid.")), this.timeoutMs);
      const cleanup = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", cancel);
        slot.cancel = undefined;
        worker.onmessage = worker.onerror = worker.onmessageerror = null;
      };
      const fail = (e: unknown) => {
        cleanup();
        worker.terminate();
        slot.worker = slot.project = undefined;
        reject(e);
      };
      slot.cancel = cancel;
      signal.addEventListener("abort", cancel, { once: true });
      worker.onerror = e => fail(new Error(e.message || "Propagation worker stopped."));
      worker.onmessageerror = () => fail(new Error("Could not read worker response."));
      worker.onmessage = ({ data }) => {
        if (data?.jobId !== jobId || !Array.isArray(data.results)) {
          fail(new Error(data?.error || "Invalid simulation response."));
          return;
        }
        cleanup();
        resolve(data.results);
      };
      try {
        if (slot.project !== project) {
          worker.postMessage({ type: "project", project });
          slot.project = project;
        }
        worker.postMessage({ type: "grid", jobId, floorId, res, keys, fidelity });
      } catch (e) { fail(e); }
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
    this.bytes -= this.cache.get(key)?.byteLength ?? 0;
    this.cache.delete(key);
    this.cache.set(key, data);
    this.bytes += data.byteLength;
    while (this.bytes > this.cacheBudget || this.cache.size > 2500) {
      const first = this.cache.keys().next().value!;
      this.bytes -= this.cache.get(first)!.byteLength;
      this.cache.delete(first);
    }
  }

  clear() {
    this.cache.clear();
    this.bytes = 0;
  }

  // One floor at a time across the editor, dashboard and 3D. Each slot
  // receives at most one outstanding batch. Skip retired work before cloning.
  computeFloor(project: Project, floorId: string, opts: ComputeOptions = {}): Promise<FloorResult> {
    const next = this.tail.then(() => this.compute(project, floorId, opts));
    this.tail = next.then(() => {}, () => {});
    return next;
  }

  private async compute(project: Project, floorId: string, opts: ComputeOptions): Promise<FloorResult> {
    opts.signal?.throwIfAborted();
    if (!this.slots.length) throw new Error("EngineClient disposed");
    const t0 = performance.now();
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
    const all = engine.relevantSources(floorId).filter((s) => bandSet.has(s.band));
    const res = liveResolution(floor, opts.res ?? project.settings.grid_resolution_m, all.length);
    const grid = makeGrid(floor, res);
    const keyFor = (k: string, fid: string) => `${floorId}|${res}|${fid}|${sig}|${k}`;
    const cacheKey = (k: string) => keyFor(k, fidelity);
    // A full-fidelity grid is always an acceptable answer for a fast request (e.g. the
    // APs that are not being dragged), so only genuinely new radios get computed.
    const lookup = (k: string) => this.getCached(cacheKey(k)) ?? (fidelity === "fast" ? this.getCached(keyFor(k, "full")) : undefined);
    // Pin hits for this frame. LRU eviction while inserting a batch must
    // never turn a valid radio into a silent -200 dBm fallback.
    const frame = new Map<string, Float32Array>();
    const missing: string[] = [];
    for (const key of new Set(all.map(s => s.key))) {
      const hit = lookup(key);
      if (hit) frame.set(key, hit);
      else missing.push(key);
    }
    if (missing.length) {
      const chunks: string[][] = this.slots.map(() => []);
      missing.forEach(k => chunks[this.rr++ % chunks.length].push(k));
      const batch = new AbortController();
      const abort = () => batch.abort();
      opts.signal?.addEventListener("abort", abort, { once: true });
      try {
        await Promise.all(chunks.map(async (keys, i) => {
          if (!keys.length) return;
          const results = await this.run(this.slots[i], project, floorId, res, keys, fidelity, batch.signal);
          for (const { key, data } of results) {
            if (!(data instanceof Float32Array) || data.length !== grid.px.length) throw new Error("Invalid radio grid.");
            frame.set(key, data);
            this.remember(cacheKey(key), data);
          }
          if (keys.some(k => !frame.has(k))) throw new Error("Incomplete radio grids.");
        }));
      } finally {
        opts.signal?.removeEventListener("abort", abort);
        batch.abort();
      }
    }
    opts.signal?.throwIfAborted();
    const req = lib.requirements(project);
    const sims: Partial<Record<Band, FloorSim>> = {};
    for (const b of bands) {
      const srcs = all.filter((s) => s.band === b);
      const P = srcs.map((s) => frame.get(s.key)!);
      sims[b] = new FloorSim(scene, project, floorId, b, grid, srcs, P, req);
    }
    // STR potential for a dual-radio reference client. Do not add
    // unrelated APs, a dead link or a legacy radio to the estimate.
    const a = sims["5"], b = sims["6"];
    if (a?.sources.length && b?.sources.length && project.settings.reference_phy !== "ax") {
      for (let i = 0; i < grid.px.length; i++) {
        const x = a.sources[a.best[i]], y = b.sources[b.best[i]];
        if (x.eht && y.eht && x.apId === y.apId && a.metrics.data_rate[i] > 0 && b.metrics.data_rate[i] > 0) {
          a.metrics.mlo_phy[i] = b.metrics.mlo_phy[i] = a.metrics.data_rate[i] + b.metrics.data_rate[i];
        }
      }
    }
    const capacity = floor.rooms.length && bands.length === 3 ? runCapacity(project, floorId, sims, lib) : null;
    return { sims, capacity, elapsedMs: performance.now() - t0, computedRadios: missing.length };
  }

  dispose() {
    for (const slot of this.slots) {
      slot.cancel?.();
      slot.worker?.terminate();
    }
    this.slots = [];
    this.clear();
  }
}

interface ComputeOptions { res?: number; fidelity?: "fast" | "full"; bands?: Band[]; signal?: AbortSignal }

let shared: EngineClient | null = null;
export function engineClient() {
  if (!shared) shared = new EngineClient();
  return shared;
}
