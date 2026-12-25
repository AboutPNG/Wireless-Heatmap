import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { demoProject, newFloor, newAp, newProject } from "../lib/factory";
import { EngineClient, liveResolution } from "./engineClient";
import { LIBRARY, ResolvedLibrary } from "./library";
import { buildingFootprint } from "./simulation";
import { useEditor } from "../store/editor";

class TestWorker {
  static action = "ok";
  static terminated = 0;
  static sent = 0;
  onmessage?: (ev: {data: unknown}) => void;
  onerror?: (ev: {message: string}) => void;
  terminate() { TestWorker.terminated++; }
  postMessage(msg: { type: string; jobId: number; keys: string[] }) {
    if (msg.type !== "grid") return;
    TestWorker.sent++;
    if (TestWorker.action === "hang") return;
    queueMicrotask(() => {
      if (TestWorker.action === "crash") return this.onerror?.({ message: "worker failed" });
      const results = TestWorker.action === "incomplete" ? [] : msg.keys.map(key => ({
        key, data: new Float32Array(4).fill(-53),
      }));
      this.onmessage?.({ data: { jobId: msg.jobId, results } });
    });
  }
}

function smallProject() {
  const project = newProject();
  const f = project.floors[0];
  f.width_m = f.depth_m = 1;
  f.aps.push(newAp(new ResolvedLibrary(), "U7-Pro", 0.4, 0.5, "one"));
  return project;
}

describe("live simulations", () => {
  beforeEach(() => {
    vi.stubGlobal("Worker", TestWorker);
    TestWorker.action = "ok";
    TestWorker.terminated = TestWorker.sent = 0;
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  it.each(["crash", "hang", "incomplete"])("recovers after a worker %s", async action => {
    const client = new EngineClient(1, 1000, 30);
    const p = smallProject(), id = p.floors[0].id;
    TestWorker.action = action;
    await expect(client.computeFloor(p, id)).rejects.toThrow();
    if (action !== "incomplete") expect(TestWorker.terminated).toBe(1);
    TestWorker.action = "ok";
    const next = await client.computeFloor(p, id);
    expect(next.sims["6"]?.metrics.rssi[0]).toBe(-53);
    client.dispose();
  });

  it("retires in-flight and queued jobs without blocking the next floor", async () => {
    const client = new EngineClient(1);
    const p = smallProject(), id = p.floors[0].id;
    const controller = new AbortController();
    const { signal } = controller;
    TestWorker.action = "hang";
    const results = Promise.allSettled([client.computeFloor(p, id, { signal }), client.computeFloor(p, id, { signal })]);
    await Promise.resolve();
    controller.abort();
    TestWorker.action = "ok";
    const next = await client.computeFloor(p, id);
    expect((await results).map(r => r.status)).toEqual(["rejected", "rejected"]);
    expect(TestWorker.sent).toBe(2);
    expect(next.computedRadios).toBe(3);
    client.dispose();
  });

  it("pins current grids even with room for just one cached radio", async () => {
    const client = new EngineClient(1, 16);
    const p = smallProject();
    for (let i = 0; i < 2; i++) {
      const result = await client.computeFloor(p, p.floors[0].id);
      for (const sim of Object.values(result.sims)) expect(sim.metrics.rssi[0]).toBe(-53);
    }
    client.dispose();
  });

  it("bounds campus grids and preserves ordinary indoor resolution", () => {
    const p = demoProject();
    expect(liveResolution(p.floors[0], 0.5, 48)).toBe(0.5);
    const campus = newFloor({ width_m: 10000, depth_m: 5000, walls: p.floors[0].walls });
    const res = liveResolution(campus, 0.25, 600);
    expect(Math.ceil(10000 / res) * Math.ceil(5000 / res)).toBeLessThanOrEqual(10000);
    expect(buildingFootprint(campus)!.raster.length).toBeLessThanOrEqual(2100000);
    expect(() => liveResolution(campus, 0, 3)).toThrow();
  });

  it("keeps other floors shared while dragging and makes one undo step", () => {
    const p = demoProject();
    const editor = useEditor.getState();
    editor.load(p);
    editor.beginTransient();
    for (let i = 0; i < 8; i++) editor.mutateFloor(f => { f.aps[0].x++; });
    editor.endTransient();
    expect(useEditor.getState().history).toHaveLength(1);
    expect(useEditor.getState().project!.floors[1]).toBe(p.floors[1]);
    editor.undo();
    expect(useEditor.getState().project).toBe(p);
    editor.close();
  });

  it("constructs every vendor profile with its supported bands", () => {
    const lib = new ResolvedLibrary();
    for (const m of LIBRARY.ap_models.filter(m => m.vendor !== "Aruba")) {
      expect(newAp(lib, m.id, 0, 0, "test").radios.map(r => r.band)).toEqual(m.bands);
    }
  });
});
