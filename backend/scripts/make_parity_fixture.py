"""Writes shared/fixtures/parity.json: a project plus reference RSSI values that the
TypeScript engine must reproduce (frontend/src/engine/parity.test.ts)."""
from __future__ import annotations

import json
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "backend"))
sys.path.insert(0, str(ROOT / "backend" / "tests"))

from fixtures import school_project  # noqa: E402

from app.sim.model import Obstacle  # noqa: E402
from app.sim.simulation import SimContext  # noqa: E402


def main():
    p = school_project(2)
    p.floors[0].obstacles.append(Obstacle(polygon=[(44, 20), (48, 20), (48, 28), (44, 28)], material_id="shelving",
                                          mode="volume"))
    p.floors[0].obstacles.append(Obstacle(polygon=[(2, 20), (5, 20), (5, 23), (2, 23)], material_id="elevator_shaft"))
    pts = [(x, y) for x in (3, 9.5, 15, 21, 27.5, 33, 41, 46, 52, 58.5) for y in (2.5, 7, 11.5, 15, 19, 24, 29)]
    out = {"project": p.model_dump(mode="json"), "points": pts, "cases": []}
    for model in ("hybrid", "log_distance", "cost231", "itu"):
        q = p.model_copy(deep=True)
        q.settings.model = model
        for fidelity in ("full", "fast"):
            if model != "hybrid" and fidelity == "full":
                continue
            ctx = SimContext(q, fidelity=fidelity)
            for band in ("2.4", "5", "6"):
                for src in ctx.scene.radio_sources(band):
                    if src.ap_id not in ("f1_ap1", "f1_ap5", "f2_ap2"):
                        continue
                    vals = [round(ctx.engine.point_rssi(src, "f1", x, y, fidelity=fidelity), 4) for x, y in pts]
                    out["cases"].append({"model": model, "fidelity": fidelity, "band": band, "ap_id": src.ap_id,
                                         "floor_id": "f1", "rssi": vals})
    # coverage masks: building footprint (no zones) and with exclusion / no-AP zones
    from app.rf.propagation import make_grid
    from app.sim.model import Zone
    from app.sim.simulation import coverage_mask
    q = p.model_copy(deep=True)
    fl = q.floors[0]
    fl.zones = [Zone(kind="exclusion", polygon=[(0, 0), (8, 0), (8, 8), (0, 8)]),
                Zone(kind="no_ap", polygon=[(30, 20), (40, 20), (40, 28), (30, 28)])]
    fl.walls = [w for w in fl.walls if not (w.points[0] == (0.0, 0.0) and len(w.points) == 5)]  # drop the shell
    fl.walls.append(fl.walls[0].model_copy(update={"points": [(2, 2), (45, 2), (58, 15), (58, 29), (2, 29), (2, 2)]}))
    grid = make_grid(fl, 0.5)
    out["mask_floor"] = fl.model_dump(mode="json")
    out["masks"] = {flag: "".join("1" if v else "0" for v in coverage_mask(fl, grid, exclude_no_ap=flag == "no_ap"))
                    for flag in ("default", "no_ap")}
    path = ROOT / "shared" / "fixtures" / "parity.json"
    path.write_text(json.dumps(out))
    print(f"wrote {path} with {len(out['cases'])} cases x {len(pts)} points")


if __name__ == "__main__":
    main()
