import { describe, expect, it } from "vitest";
import type { Pt } from "../types/project";
import { addShape, coincidentVertices, nearestEdge, snapPoint, type SnapScene } from "./snap";

function scene(): SnapScene {
  const s: SnapScene = { verts: [], segs: [] };
  addShape(s, [[0, 0], [10, 0]], false, "wall:a");          // horizontal wall
  addShape(s, [[5, -5], [5, 5]], false, "wall:b");          // crosses wall a at (5,0)
  addShape(s, [[20, 0], [30, 0], [30, 10], [20, 10]], true, "room:r");
  return s;
}
const T = 0.5;

describe("snapPoint", () => {
  it("prefers vertices", () => {
    const r = snapPoint([10.2, 0.1], scene(), { tol: T });
    expect(r.kind).toBe("vertex");
    expect(r.p).toEqual([10, 0]);
  });
  it("snaps to intersections of nearby edges", () => {
    const r = snapPoint([5.2, 0.2], scene(), { tol: T });
    expect(r.kind).toBe("intersection");
    expect(r.p[0]).toBeCloseTo(5);
    expect(r.p[1]).toBeCloseTo(0);
  });
  it("snaps to edge midpoints and to points along edges", () => {
    expect(snapPoint([25.1, 9.9], scene(), { tol: T })).toMatchObject({ kind: "midpoint", p: [25, 10] });
    const e = snapPoint([27.3, 10.3], scene(), { tol: T });
    expect(e.kind).toBe("edge");
    expect(e.p[1]).toBeCloseTo(10);
    expect(e.p[0]).toBeCloseTo(27.3);
  });
  it("lands a 45° ray exactly on an edge", () => {
    // drawing straight down from (27, 20) towards the room's top edge (y = 10)
    const r = snapPoint([27.2, 10.3], scene(), { tol: T, prev: [27, 20], ortho: true });
    expect(r.kind).toBe("edge");
    expect(r.p[0]).toBeCloseTo(27);
    expect(r.p[1]).toBeCloseTo(10);
  });
  it("aligns with nearby vertices on x and y", () => {
    const r = snapPoint([30.2, 14.0], scene(), { tol: T });
    expect(r.kind).toBe("align");
    expect(r.p[0]).toBe(30);
    expect(r.guides.length).toBe(1);
    const both = snapPoint([20.3, -9.8], { verts: [{ p: [20, 0], owner: "x", index: 0 }, { p: [0, -10], owner: "y", index: 0 }], segs: [] }, { tol: T, alignRadius: 50 });
    expect(both.p).toEqual([20, -10]);
  });
  it("snaps to 45° multiples from the previous point", () => {
    const r = snapPoint([50, 40.4], scene(), { tol: T, prev: [40, 40], ortho: true });
    expect(r.kind).toBe("ortho");
    expect(r.p[1]).toBe(40);
    expect(r.angleDeg).toBeCloseTo(0);
    const diag = snapPoint([50.2, 50.6], scene(), { tol: T, prev: [40, 40], ortho: true });
    expect(diag.p[0]).toBeCloseTo(diag.p[1] as number);
  });
  it("ignores excluded vertices and edges and can be disabled", () => {
    const ex = (owner: string) => owner === "wall:a";
    expect(snapPoint([10.2, 0.1], scene(), { tol: T, exclude: ex }).kind).not.toBe("vertex");
    expect(snapPoint([10.2, 0.1], scene(), { tol: T, enabled: false })).toMatchObject({ kind: "free", p: [10.2, 0.1] });
  });
});

describe("vertex helpers", () => {
  it("finds coincident vertices across shapes", () => {
    const s: SnapScene = { verts: [], segs: [] };
    addShape(s, [[0, 0], [5, 0]], false, "wall:a");
    addShape(s, [[5, 0], [5, 5]], false, "wall:b");
    expect(coincidentVertices(s, [5, 0])).toEqual([{ owner: "wall:a", index: 1 }, { owner: "wall:b", index: 0 }]);
  });
  it("finds the nearest edge of open and closed shapes", () => {
    const sq: Pt[] = [[0, 0], [10, 0], [10, 10], [0, 10]];
    expect(nearestEdge(sq, true, [0.2, 5])).toMatchObject({ edge: 3 });
    expect(nearestEdge(sq, false, [0.2, 5])!.edge).not.toBe(3);
  });
});
