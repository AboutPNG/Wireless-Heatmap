"""Run capacity, virtual client and placement checks on the stress tower."""
import json
import sys
import time
from pathlib import Path
from zipfile import ZipFile

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app.sim.model import Project
from app.sim.simulation import SimContext
from app.sim.capacity import run_capacity
from app.sim.clients import generate_clients, simulate_clients
from app.optimize.placement import auto_place


def exercise(project):
    metrics = []
    for i, f in enumerate(project.floors):
        start = time.monotonic()
        # A floor-local context releases per-radio arrays after each iteration.
        context = SimContext(project)
        run_capacity(context, f.id)
        clients = generate_clients(f, 1000, {"wifi7_str": .6, "laptop_ax211": .3, "legacy_ac_laptop": .1}, seed=i+1)
        out = simulate_clients(context, f.id, clients)
        assert len(out["clients"]) == 1000
        assert all(r["mcs"] <= 13 and r["phy_mbps"] >= 0 for r in out["clients"])
        metrics.append({"floor": f.id, "seconds": round(time.monotonic()-start, 3), **out["summary"]})
        print(f.name, metrics[-1]["seconds"], flush=True)

    middle = project.floors[len(project.floors)//2-1]
    proposals = []
    snapshot = project.model_dump_json()
    for model in ("U7-Pro", "EAP773"):
        res = auto_place(project, middle.id, mode="coverage", model_id=model, time_limit_s=6)
        assert res.get("new_aps") and snapshot == project.model_dump_json()
        proposals.append({k: res[k] for k in ("model_id", "floor_id", "ap_count", "predicted_coverage_pct", "elapsed_s")})
        print(proposals[-1], flush=True)
    return {"clients_by_floor": metrics, "proposals": proposals}


if __name__ == "__main__":
    with ZipFile(sys.argv[1]) as z:
        p = Project.model_validate_json(z.read("project.json"))
    Path(sys.argv[2]).write_text(json.dumps(exercise(p), indent=2, allow_nan=False)+"\n")
