"""Automatic AP placement.

Pipeline
--------
1. Candidate sites on a regular lattice inside the coverage area (plus room
   centroids), excluding exclusion/no-AP zones and positions within 0.4 m of a wall.
2. Signal matrix R[c, g]: predicted 5 GHz RSSI from each candidate at every
   evaluation point (fast-fidelity engine, threaded).
3. **Minimum AP count**: integer linear program solved with HiGHS
   (``scipy.optimize.milp``)::

       minimise   Σ_c cost_c · x_c
       subject to Σ_c A[g,c] x_c ≥ k_g · y_g        ∀ g   (k = 1, or 2 for voice/HD overlap)
                  Σ_g w_g y_g     ≥ goal · Σ_g w_g         (coverage goal, e.g. 95 %)
                  x, y ∈ {0, 1}

   Evaluation points with identical coverage signatures are merged (weights w_g)
   which shrinks the model by 1–2 orders of magnitude.  A greedy max-coverage
   heuristic is the fallback when the solver hits its time limit.
4. Local search refinement: move APs to neighbouring candidates to reduce
   over-saturation (points hearing ≥ 4 APs above target) and improve overlap
   balance; drop redundant APs.
5. Capacity / high-density modes: add APs in the most loaded rooms until no
   radio exceeds the airtime threshold.
"""
from __future__ import annotations

import math
import time
from concurrent.futures import ThreadPoolExecutor
from threading import Event

import numpy as np
from scipy.optimize import Bounds, LinearConstraint, milp
from scipy.sparse import csr_matrix, hstack, diags

from ..config import settings as app_settings
from ..rf import channels as chn
from ..rf.geometry import point_segment_distance, points_in_polygon, polygon_centroid
from ..rf.propagation import RadioSource, make_grid
from ..sim.model import AccessPoint, Radio, new_id
from ..sim.simulation import SimContext, coverage_mask
from .channel_plan import apply_channel_plan

MODES = {
    "coverage": {"tx": {"2.4": 12.0, "5": 18.0, "6": 18.0}, "k": 1, "spacing": 3.0, "room_bias": 0.0},
    "capacity": {"tx": {"2.4": 9.0, "5": 15.0, "6": 15.0}, "k": 1, "spacing": 3.0, "room_bias": 0.05, "util_max": 0.6},
    "high_density": {"tx": {"2.4": 6.0, "5": 12.0, "6": 12.0}, "k": 2, "spacing": 2.5, "room_bias": 0.1,
                     "target": -60.0, "util_max": 0.5},
    "voice": {"tx": {"2.4": 9.0, "5": 15.0, "6": 15.0}, "k": 2, "spacing": 3.0, "room_bias": 0.0},
}


def synthetic_source(ctx: SimContext, model_id: str, band: str, floor_id: str, x: float, y: float, tx: float,
                     mount_h: float = 3.0, width: int = 40, channel: int | None = None) -> RadioSource:
    lib = ctx.lib
    fi = ctx.scene.floor_index[floor_id]
    info = ctx.scene.floor_infos[fi]
    gain = lib.gain_dbi(model_id, band)
    channel = channel or lib.raw["defaults"]["channel"][band]
    eirp_cap = chn.max_eirp_dbm(ctx.project.regulatory_domain, band, channel, width)
    tx = min(tx, lib.max_tx(model_id, band), eirp_cap - gain)
    h, v = lib.pattern(model_id, band)
    return RadioSource(key=f"cand:{model_id}:{band}:{x:.2f}:{y:.2f}:{tx}", ap_id="cand", ap_name="cand",
                       model_id=model_id, slot=1, band=band, channel=channel, width=width,
                       center_mhz=chn.radio_center_mhz(band, channel, width), floor_index=fi, floor_id=floor_id,
                       x=x + info.ox, y=y + info.oy, z=info.elevation + mount_h, lx=x, ly=y, tx_dbm=tx,
                       eirp_dbm=tx + gain, gain_peak=gain, pattern_h=h, pattern_v=v, azimuth=0.0, downtilt=0.0,
                       ss=2, enabled=True, hemisphere=lib.hemisphere(model_id, band))


def default_radios(lib, model_id: str, tx: dict) -> list[Radio]:
    model = lib.model(model_id)
    d = lib.raw["defaults"]
    radios = []
    for r in model["radios"]:
        b = r["bands"][0]
        width = min(d["width"][b], max(r["widths"].get(b, [20])))
        radios.append(Radio(slot=r["slot"], band=b, channel=d["channel"][b], width=width,
                            tx_power_dbm=min(tx.get(b, d["tx_dbm"][b]), model["max_tx_dbm"].get(b, 20))))
    return radios


def _candidates(floor, grid_mask_fn, spacing, include_rooms=True):
    xs = np.arange(min(spacing, floor.width_m) / 2, floor.width_m, spacing)
    ys = np.arange(min(spacing, floor.depth_m) / 2, floor.depth_m, spacing)
    gx, gy = np.meshgrid(xs, ys)
    cx, cy = gx.ravel(), gy.ravel()
    room_pts = []
    if include_rooms:
        for r in floor.rooms:
            if len(r.polygon) >= 3:
                room_pts.append(polygon_centroid(r.polygon))
    if room_pts:
        rp = np.asarray(room_pts)
        cx = np.concatenate([cx, rp[:, 0]])
        cy = np.concatenate([cy, rp[:, 1]])
    is_room = np.zeros(cx.shape, dtype=bool)
    if room_pts:
        is_room[-len(room_pts):] = True
    cx, cy = np.round(cx, 2), np.round(cy, 2)
    ok = grid_mask_fn(cx, cy)
    ok &= (cx >= 0) & (cx <= floor.width_m) & (cy >= 0) & (cy <= floor.depth_m)
    for ap in floor.aps:
        ok &= np.hypot(cx - ap.x, cy - ap.y) >= 0.4
    for z in floor.zones:
        if z.kind in ("exclusion", "no_ap") and len(z.polygon) >= 3:
            ok &= ~points_in_polygon(cx, cy, z.polygon)
    for o in floor.obstacles:
        if len(o.polygon) >= 3:
            ok &= ~points_in_polygon(cx, cy, o.polygon)
    segs = [(p[i], p[i + 1]) for w in floor.walls for p in [w.points] for i in range(len(p) - 1)]
    if segs and ok.any():
        idx = np.nonzero(ok)[0]
        qx, qy = cx[idx], cy[idx]
        keep = np.ones(idx.shape, dtype=bool)
        for (ax, ay), (bx, by) in segs:
            keep &= point_segment_distance(qx, qy, ax, ay, bx, by) >= 0.4
            if not keep.any():
                break
        ok[idx] = keep
    # A room centre can coincide with a lattice point. Count it only once
    # for dual coverage and keep the room preference.
    sites = {}
    for x, y, room in zip(cx[ok], cy[ok], is_room[ok]):
        sites[round(float(x), 2), round(float(y), 2)] = room
    points = np.asarray(list(sites)).reshape(-1, 2)
    return points[:, 0], points[:, 1], np.asarray(list(sites.values()), dtype=bool)


class PlacementCancelled(Exception):
    """The caller has retired this search."""


def _checkpoint(stopped: Event | None):
    if stopped is not None and stopped.is_set():
        raise PlacementCancelled()


def _signal_matrix(ctx, model_id, band, floor_id, cx, cy, tx, mount_h, grid, eval_idx, stopped=None):
    info = ctx.scene.floor_infos[ctx.scene.floor_index[floor_id]]
    fi = ctx.scene.floor_index[floor_id]
    gx = grid.px[eval_idx] + info.ox
    gy = grid.py[eval_idx] + info.oy

    def one(c):
        _checkpoint(stopped)
        src = synthetic_source(ctx, model_id, band, floor_id, float(cx[c]), float(cy[c]), tx, mount_h)
        return ctx.engine.rssi(src, gx, gy, fi, fidelity="fast").astype(np.float32)

    with ThreadPoolExecutor(max_workers=app_settings.workers) as ex:
        rows = list(ex.map(one, range(len(cx))))
    return np.stack(rows) if rows else np.zeros((0, len(eval_idx)), dtype=np.float32)


def _solve_ilp(A: np.ndarray, base: np.ndarray, k_req: np.ndarray, goal: float, cost: np.ndarray, time_limit: float):
    """A: (G, C) bool.  Returns selected candidate indices or None."""
    G, C = A.shape
    need = np.maximum(k_req - base, 0)
    coverable = A.sum(axis=1) >= need
    pre_ok = need == 0
    # merge identical rows (signature + need)
    rows = np.packbits(A, axis=1)
    sig = np.concatenate([rows, need[:, None].astype(np.uint8)], axis=1)
    sel = coverable & ~pre_ok
    uniq, counts = np.unique(sig[sel], axis=0, return_counts=True)
    Gs = len(uniq)
    total_w = float(G)
    required = goal * total_w - float(pre_ok.sum())
    if Gs == 0 or required <= 0:
        return np.array([], dtype=int), "trivial"
    # HiGHS can allocate many copies of a dense constraint matrix.
    if Gs * C > 1_000_000 or time_limit <= 0:
        return None, "budget"
    Au = np.unpackbits(uniq[:, :-1], axis=1)[:, :C].astype(float)
    ku = uniq[:, -1].astype(float)
    w = counts.astype(float)
    # constraints: Au x - k y >= 0 ; w·y >= required
    A1 = hstack([csr_matrix(Au), diags(-ku)])
    A2 = csr_matrix(np.concatenate([np.zeros(C), w])[None, :])
    cons = [LinearConstraint(A1, lb=0, ub=np.inf), LinearConstraint(A2, lb=min(required, w.sum()), ub=np.inf)]
    c = np.concatenate([cost, np.zeros(Gs)])
    res = milp(c, constraints=cons, integrality=np.ones(C + Gs), bounds=Bounds(0, 1),
               options={"time_limit": time_limit, "disp": False, "mip_rel_gap": 0.03})
    if res.x is None:
        return None, f"ilp:{res.status}"
    x = np.round(res.x[:C]).astype(bool)
    gap = getattr(res, "mip_gap", None)
    status = "within tolerance" if res.status == 0 else "time limit reached"
    if gap is not None and math.isfinite(gap):
        status += f", gap {gap:.1%}"
    return np.nonzero(x)[0], status


def _greedy(A, base, k_req, goal, cost):
    count = base.copy().astype(int)
    chosen = []
    while (count >= k_req).mean() < goal:
        deficit = (count < k_req)
        gain = A[deficit].sum(axis=0).astype(float) / cost
        if chosen:
            gain[chosen] = -1
        c = int(np.argmax(gain))
        if gain[c] <= 0:
            break
        chosen.append(c)
        count += A[:, c]
    return np.asarray(chosen, dtype=int)


def _objective(R, sel, target, k_req, base_count, oversat_pen=0.15):
    cnt = base_count + (R[sel].__ge__(target).sum(axis=0) if len(sel) else 0)
    cov = float((cnt >= k_req).mean())
    over = float((cnt >= 4).mean())
    if len(sel) > 1:
        part = np.partition(R[sel], -2, axis=0)
        sec = float((part[-2] >= target - 5).mean())
    else:
        sec = 0.0
    return cov - oversat_pen * over + 0.05 * sec, cov


def _refine(R, sel, cx, cy, target, k_req, base_count, spacing, goal, deadline):
    sel = list(sel)
    sel_set = set(sel)
    best_score, best_cov = _objective(R, np.array(sel, dtype=int), target, k_req, base_count)
    improved = True
    while improved and time.time() < deadline:
        improved = False
        # removal
        for i in range(len(sel)):
            if time.time() >= deadline:
                return np.asarray(sel, dtype=int), best_cov
            trial = sel[:i] + sel[i + 1:]
            sc, cov = _objective(R, np.array(trial, dtype=int), target, k_req, base_count)
            if cov >= goal - 1e-9 and cov >= best_cov - 0.005:
                sel, best_score, best_cov = trial, sc, cov
                sel_set = set(sel)
                improved = True
                break
        if improved:
            continue
        # moves to neighbouring candidates
        for i in range(len(sel)):
            c = sel[i]
            d = np.hypot(cx - cx[c], cy - cy[c])
            neigh = np.nonzero((d > 0) & (d <= 2.2 * spacing))[0]
            for nb in neigh:
                nb_i = int(nb)
                if nb_i in sel_set:
                    continue
                trial = sel.copy()
                trial[i] = nb_i
                sc, cov = _objective(R, np.array(trial, dtype=int), target, k_req, base_count)
                if sc > best_score + 1e-4 and cov >= min(goal, best_cov):
                    sel_set.discard(sel[i])
                    sel_set.add(nb_i)
                    sel, best_score, best_cov = trial, sc, cov
                    improved = True
                    break
            if time.time() > deadline:
                break
    return np.asarray(sel, dtype=int), best_cov


def auto_place(project, floor_id: str, mode: str = "coverage", model_id: str = "AP-635", target_rssi: float | None = None,
               coverage_goal_pct: float | None = None, mount_height_m: float = 3.0, keep_existing: bool = True,
               max_aps: int = 400, time_limit_s: float | None = None, assign_channels: bool = True,
               cover_no_ap_zones: bool = False, stopped: Event | None = None) -> dict:
    _checkpoint(stopped)
    t0 = time.time()
    time_limit = time_limit_s or app_settings.optimizer_time_limit_s
    mcfg = MODES.get(mode, MODES["coverage"])
    work = project.model_copy(deep=True)
    floor = work.floor(floor_id)
    existing = [ap for ap in floor.aps if keep_existing and ap.locked]
    floor.aps = list(existing)
    ctx = SimContext(work, fidelity="fast")
    model = ctx.lib.ap_models.get(model_id)
    if not model or not any(r["bands"][0] == "5" for r in model["radios"]):
        return {"error": "Select an AP model with an active 5 GHz radio."}
    req = ctx.requirements()
    target = target_rssi if target_rssi is not None else mcfg.get("target", -65 if mode == "voice" else req["min_rssi"])
    goal = (coverage_goal_pct if coverage_goal_pct is not None else req.get("coverage_goal_pct", 95)) / 100.0
    k = mcfg["k"] if mode in ("voice", "high_density") else 1
    band = "5"
    res = max(1.0, project.settings.grid_resolution_m * 2)
    area = floor.width_m * floor.depth_m
    res = max(res, math.sqrt(area / 6000.0), max(floor.width_m, floor.depth_m) / 6000)  # cap evaluation points
    grid = make_grid(floor, res)
    # No-AP zones only forbid mounting; by default they are not part of the coverage target
    mask = coverage_mask(floor, grid, exclude_no_ap=not cover_no_ap_zones)
    eval_idx = np.nonzero(mask)[0]
    if eval_idx.size == 0:
        return {"error": "no coverage area"}
    spacing = mcfg["spacing"]
    spacing = max(spacing, math.sqrt(area / 900.0), max(floor.width_m, floor.depth_m) / 900)  # cap candidate count

    def in_cov(x, y):
        fake = type("G", (), {"px": x, "py": y})
        return coverage_mask(floor, fake, exclude_no_ap=not cover_no_ap_zones)

    level_idx = [f.id for f in sorted(work.floors, key=lambda f: (f.elevation_m, f.level))].index(floor_id)
    prefix = f"AP-{level_idx + 1}"
    taken = frozenset(a.name for f in work.floors for a in f.aps if f.id != floor_id) | {a.name for a in existing}
    cx, cy, is_room = _candidates(floor, in_cov, spacing, include_rooms=True)
    if len(cx) > 1500:
        # Imported room lists are unbounded. Sample their sites uniformly.
        lattice = np.flatnonzero(~is_room)[:900]
        rooms = np.flatnonzero(is_room)
        idx = np.r_[lattice, rooms[np.linspace(0, len(rooms)-1, 1500-len(lattice), dtype=int)]]
        cx, cy, is_room = cx[idx], cy[idx], is_room[idx]
    if len(cx) == 0:
        return {"error": "no valid candidate locations (check zones and walls)"}
    tx = mcfg["tx"][band]
    R = _signal_matrix(ctx, model_id, band, floor_id, cx, cy, tx, mount_height_m, grid, eval_idx, stopped)
    _checkpoint(stopped)
    eff_target = (req["secondary_rssi"] if req.get("secondary_rssi") is not None else -67.0) if mode == "voice" else target
    # existing locked APs
    base_count = np.zeros(len(eval_idx), dtype=int)
    primary = np.zeros(len(eval_idx), dtype=bool)
    if existing:
        by_ap = {}
        for src in ctx.scene.radio_sources(band, floor_ids=[floor_id]):
            info = ctx.scene.floor_infos[src.floor_index]
            p = ctx.engine.rssi(src, grid.px[eval_idx] + info.ox, grid.py[eval_idx] + info.oy, src.floor_index,
                                fidelity="fast")
            primary |= p >= target
            by_ap[src.ap_id] = by_ap.get(src.ap_id, False) | (p >= eff_target)
        for covered in by_ap.values():
            base_count += covered
    A = (R >= eff_target).T  # (G, C)
    k_req = np.full(len(eval_idx), k)
    cost = 1.0 - mcfg["room_bias"] * is_room.astype(float)
    # The time budget is for optimisation: building the signal matrix above can take most of
    # the user's limit on large floors, which used to leave the ILP a few seconds and return
    # its first (very poor) incumbent – e.g. 100 APs where ~10 suffice.
    deadline = time.time() + time_limit

    def meets(s):
        cnt = base_count + (A[:, s].sum(axis=1) if len(s) else 0)
        return float((cnt >= k_req).mean()) >= goal - 1e-9

    sel = _greedy(A, base_count, k_req, goal, cost)  # fast baseline, even if the target is unreachable
    solver = "greedy + local search"
    ilp_sel = None
    if len(sel) > (0 if existing else k):
        ilp_sel, ilp_info = _solve_ilp(A, base_count, k_req, goal, cost,
                                       min(30.0, time_limit * 0.5, deadline - time.time()))
    if ilp_sel is not None and len(ilp_sel) < len(sel) and meets(ilp_sel):
        sel = ilp_sel
        solver = f"ILP ({ilp_info}) + local search"
    _checkpoint(stopped)
    sel, cov = _refine(R, sel, cx, cy, eff_target, k_req, base_count, spacing, goal, deadline)
    sel = list(sel[:max(0, max_aps - len(existing))])

    # Voice needs both a primary and a distinct secondary. Supplement
    # the overlap solution wherever both signals were below the primary.
    if mode == "voice":
        dual = base_count + A[:, sel].sum(axis=1) >= k_req
        primary |= (R[sel] >= target).any(axis=0)
        while (dual & primary).mean() < goal and len(sel) + len(existing) < max_aps:
            gain = (R[:, dual & ~primary] >= target).sum(axis=1)
            nb = int(np.argmax(gain))
            if not gain[nb]:
                break
            sel.append(nb)
            primary |= R[nb] >= target
            dual = base_count + A[:, sel].sum(axis=1) >= k_req

    # Neighbouring and locked radios must retain their real assignments.
    fixed = frozenset(a.id for f in work.floors for a in f.aps)
    total_area = sum(f.width_m * f.depth_m for f in work.floors)
    plan_res = max(1.0, math.sqrt(total_area / 25000),
                   max(max(f.width_m, f.depth_m) for f in work.floors) / 6000)
    work.settings.grid_resolution_m = res
    # capacity augmentation
    capacity_notes = []
    if mode in ("capacity", "high_density") and floor.rooms:
        from ..sim.capacity import run_capacity
        for _ in range(12):
            _checkpoint(stopped)
            if time.time() > deadline or len(sel) + len(existing) >= max_aps:
                break
            floor.aps = list(existing) + _make_aps(ctx.lib, model_id, cx, cy, sel, mcfg, mount_height_m, 0, prefix, taken)
            apply_channel_plan(work, bands=("5", "6"), iterations=600, res=plan_res, fixed_ids=fixed)
            _checkpoint(stopped)
            cctx = SimContext(work, fidelity="fast")
            cap = run_capacity(cctx, floor_id)
            hot = [r for r in cap["radios"] if r["band"] in ("5", "6") and r["utilization_pct"] / 100 > mcfg.get("util_max", 0.7)]
            if not hot:
                break
            worst = max(hot, key=lambda r: r["utilization_pct"])
            # The busiest radio may be serving this room from another floor.
            rooms = [rm for rm in cap["rooms"] if any(x["key"] == worst["key"] for x in rm.get("radios", []))]
            target_room = max(rooms, key=lambda rm: rm["clients"], default=None)
            if target_room is None:
                break
            room = next(r for r in floor.rooms if r.id == target_room["id"])
            rcx, rcy = polygon_centroid(room.polygon)
            d = np.hypot(cx - rcx, cy - rcy)
            d[sel] = np.inf
            nb = int(np.argmin(d))
            if not np.isfinite(d[nb]):
                break
            sel.append(nb)
            capacity_notes.append(f"Added AP near {room.name} ({worst['ap_name']} at {worst['utilization_pct']}% airtime)")

    _checkpoint(stopped)
    new_aps = _make_aps(ctx.lib, model_id, cx, cy, sel, mcfg, mount_height_m, 0, prefix, taken)
    if assign_channels and new_aps:
        floor.aps = list(existing) + new_aps
        apply_channel_plan(work, iterations=1500, res=plan_res, fixed_ids=fixed)
    final_cnt = base_count + (R[sel] >= eff_target).sum(axis=0) if len(sel) else base_count
    covered = final_cnt >= k_req
    if mode == "voice":
        covered &= primary
    if not existing and not new_aps:
        return {"error": "No candidate reaches the target. Check the scale, zones and RSSI threshold."}
    return {
        "floor_id": floor_id,
        "mode": mode,
        "model_id": model_id,
        "target_rssi": target,
        "solver": solver,
        "candidates": int(len(cx)),
        "eval_points": int(len(eval_idx)),
        "ap_count": len(new_aps) + len(existing),
        "new_aps": [a.model_dump() for a in new_aps],
        "kept_aps": [a.id for a in existing],
        "predicted_coverage_pct": round(float(covered.mean() * 100), 1),
        "oversaturated_pct": round(float((final_cnt >= 4).mean() * 100), 1),
        "capacity_notes": capacity_notes,
        "elapsed_s": round(time.time() - t0, 2),
    }


def _make_aps(lib, model_id, cx, cy, sel, mcfg, mount_h, start=0, prefix="AP-1", taken=frozenset()):
    aps = []
    model = lib.model(model_id)
    n = start
    for c in sel:
        n += 1
        while f"{prefix}{n:02d}" in taken:
            n += 1
        aps.append(AccessPoint(id=new_id("ap_"), name=f"{prefix}{n:02d}", model_id=model_id,
                               x=round(float(cx[c]), 2), y=round(float(cy[c]), 2), mount_height_m=mount_h,
                               mounting=model.get("mounting", "ceiling"),
                               radios=default_radios(lib, model_id, mcfg["tx"])))
    return aps
