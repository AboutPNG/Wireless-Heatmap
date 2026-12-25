"""Automatic RF channel planning.

Algorithm
---------
1. Build a weighted interference graph between all access radios of a band
   (all floors).  Edge weight W[i, j] is the area (m²) where radio i serves
   clients and radio j is heard above the CCA threshold (and vice versa) –
   i.e. the area that would suffer co-channel contention if both shared a channel.
2. For each candidate channel width, enumerate the available bonded blocks for
   the regulatory domain (DFS / weather-radar / UNII-4 / exclusions applied;
   6 GHz primaries placed on PSC channels).
3. Greedy DSATUR-style assignment (heaviest radios first) followed by
   simulated-annealing local search minimising
   ``Σ W[i,j] · overlap(block_i, block_j) + DFS penalties``.
4. Auto width: pick the width maximising an estimated capacity score
   (width gain × fraction of cell free of contention).
5. 2.4 GHz: optionally recommend radios to disable while keeping IoT coverage.
"""
from __future__ import annotations

import math
import random

import numpy as np

from ..rf import channels as chn
from ..sim.simulation import SimContext, coverage_mask

WIDTH_GAIN = {20: 1.0, 40: 2.0, 80: 4.0, 160: 8.0, 320: 16.0}
SNR_PENALTY_PER_DOUBLING = 0.85


def _interference_graph(ctx: SimContext, band: str, res: float, fixed_ids=frozenset()):
    radios = ctx.scene.radio_sources(band)
    # Placement changes just one floor. Only evaluate receivers that could
    # hear a movable AP, while retaining all their potential interferers.
    floors = ctx.scene.floors_sorted
    span = ctx.project.settings.floor_bleed_floors
    if fixed_ids:
        moving = {r.floor_index for r in radios if r.ap_id not in fixed_ids}
        receivers = {j for i in moving for j in range(max(0, i-span), min(len(floors), i+span+1))}
        floors = [f for i, f in enumerate(floors) if i in receivers]
        radios = [r for r in radios if any(abs(i-r.floor_index) <= span for i in receivers)]
    index = {(r.ap_id, r.slot): i for i, r in enumerate(radios)}
    R = len(radios)
    W = np.zeros((R, R))
    area = np.zeros(R)
    cca = ctx.project.settings.cca_threshold_dbm
    for f in floors:
        # Channel assignment only needs the strongest radio and CCA, not
        # all twenty simulation metrics and their interference matrices.
        fi = ctx.scene.floor_index[f.id]
        sources = [r for r in radios if abs(r.floor_index - fi) <= span]
        if not sources:
            continue
        grid = ctx.grid(f.id, res)
        cell = res * res
        mask = coverage_mask(f, grid)
        P = ctx.radio_grids(sources, grid)[:, mask]
        best = np.argmax(P, axis=0)
        heard = P >= cca
        loc = [index[s.ap_id, s.slot] for s in sources]
        for a, gi in enumerate(loc):
            served = best == a
            if not served.any():
                continue
            area[gi] += served.sum() * cell
            cnt = heard[:, served].sum(axis=1) * cell
            for b, gj in enumerate(loc):
                if gj != gi:
                    W[gi, gj] += cnt[b]
    W = W + W.T
    return radios, W, np.maximum(area, 1.0)


def _ovl(band, a, b):
    if a[0] == b[0]:
        return 1.0
    ca = chn.radio_center_mhz(band, a[0], a[1])
    cb = chn.radio_center_mhz(band, b[0], b[1])
    o = max(chn.overlap_factor(ca, a[1], cb, b[1]), chn.overlap_factor(cb, b[1], ca, a[1]))
    # different primaries but overlapping blocks: secondary-channel CCA at -62 dBm
    return o * 0.5 if o > 0.05 else o


def _assign(band, W, area, blocks_per_radio, dfs_pen, seed, iterations):
    R = len(blocks_per_radio)
    rng = random.Random(seed)
    order = sorted(range(R), key=lambda i: -W[i].sum())
    assign = [None] * R
    usage = {}
    ovl_cache: dict[tuple, float] = {}

    def ovl(a, b):
        key = (a, b) if a <= b else (b, a)
        v = ovl_cache.get(key)
        if v is None:
            v = _ovl(band, a, b)
            ovl_cache[key] = v
        return v

    neighbors = [np.flatnonzero(row > 0).tolist() for row in W]

    def cost_of(i, blk):
        c = 0.0
        for j in neighbors[i]:
            if j != i and assign[j] is not None:
                c += W[i, j] * ovl(blk, assign[j])
        return c + dfs_pen(i, blk)

    for i in order:
        best = None
        for blk in blocks_per_radio[i]:
            c = cost_of(i, blk) + 1e-3 * usage.get(blk, 0)
            if best is None or c < best[0]:
                best = (c, blk)
        assign[i] = best[1]
        usage[best[1]] = usage.get(best[1], 0) + 1

    def total():
        t = 0.0
        for i in range(R):
            for j in range(i + 1, R):
                if W[i, j] > 0:
                    t += W[i, j] * ovl(assign[i], assign[j])
            t += dfs_pen(i, assign[i])
        return t

    cur = total()
    temp = max(cur * 0.05, 1.0)
    for it in range(iterations):
        i = rng.randrange(R) if R else 0
        if R == 0 or len(blocks_per_radio[i]) < 2:
            continue
        old = assign[i]
        old_c = cost_of(i, old)
        new = rng.choice(blocks_per_radio[i])
        if new == old:
            continue
        assign[i] = new
        new_c = cost_of(i, new)
        d = new_c - old_c
        if d <= 0 or rng.random() < math.exp(-d / max(temp, 1e-6)):
            cur += d
        else:
            assign[i] = old
        temp *= 0.997
    # final greedy polish
    improved = True
    while improved:
        improved = False
        for i in range(R):
            base = cost_of(i, assign[i])
            for blk in blocks_per_radio[i]:
                if blk != assign[i]:
                    old = assign[i]
                    assign[i] = blk
                    if cost_of(i, blk) < base - 1e-9:
                        improved = True
                        base = cost_of(i, blk)
                    else:
                        assign[i] = old
    return assign, total()


def plan_channels(project, band: str, allow_dfs: bool = True, exclude_weather: bool = True, unii4: bool = False,
                  width: int | str = "auto", exclude: list[int] | None = None, avoid_dfs_for_voice: bool = True,
                  iterations: int = 4000, seed: int = 1, res: float = 1.0, ctx: SimContext | None = None,
                  fixed_ids: frozenset[str] = frozenset()) -> dict:
    ctx = ctx or SimContext(project, fidelity="fast")
    radios, W, area = _interference_graph(ctx, band, res, fixed_ids)
    domain = project.regulatory_domain
    if not radios:
        return {"band": band, "assignments": [], "message": "no enabled radios on this band"}
    lib = ctx.lib
    if band == "2.4":
        widths = [20]
    elif width == "auto":
        eht = any(r.eht and r.ap_id not in fixed_ids for r in radios)
        widths = ([320] if eht else []) + [160, 80, 40, 20] if band == "6" else [80, 40, 20]
        if project.design_profile == "high_density":
            widths = [w for w in widths if w <= 40]
    else:
        wi = int(width)
        if wi not in WIDTH_GAIN:
            raise ValueError(f"unsupported channel width {wi}; valid: {sorted(WIDTH_GAIN)}")
        widths = [wi]
    voice = project.design_profile in ("voice",) and avoid_dfs_for_voice

    def model_max_width(r):
        for slot in lib.model(r.model_id)["radios"]:
            if slot["slot"] == r.slot:
                return max(slot["widths"].get(band, [20]))
        return 20

    results = []
    for w in widths:
        blocks_cache = {}
        per_radio = []
        for r in radios:
            rw = min(w, model_max_width(r))
            if rw not in blocks_cache:
                blocks_cache[rw] = [(p, rw) for p in chn.candidate_blocks(domain, band, rw, allow_dfs, exclude_weather,
                                                                          unii4, exclude)]
            per_radio.append([(r.channel, r.width)] if r.ap_id in fixed_ids else blocks_cache[rw])
        if any(not b for b in per_radio):
            continue

        def dfs_pen(i, blk, _area=area):
            if band != "5" or not chn.is_dfs(domain, band, blk[0], blk[1]):
                return 0.0
            return _area[i] * (0.3 if voice else 0.02)

        assign, cost = _assign(band, W, area, per_radio, dfs_pen, seed, iterations)
        conflict = np.zeros(len(radios))
        for i in range(len(radios)):
            for j in range(len(radios)):
                if i != j and W[i, j] > 0:
                    conflict[i] += W[i, j] * _ovl(band, assign[i], assign[j])
        frac = np.minimum(conflict / (2 * area), 1.0)
        gains = np.array([WIDTH_GAIN[a[1]] * SNR_PENALTY_PER_DOUBLING ** math.log2(a[1] / 20) for a in assign])
        score = float(np.sum(gains * (1 - 0.7 * frac)))
        results.append({"width": w, "assign": assign, "cost": cost, "frac": frac, "score": score,
                        "channels_available": len(blocks_cache.get(w, []) or next(iter(blocks_cache.values())))})
    if not results:
        return {"band": band, "assignments": [], "message": "no valid channels for the chosen constraints"}
    chosen = max(results, key=lambda r: r["score"])

    before_cost = 0.0
    for i in range(len(radios)):
        for j in range(i + 1, len(radios)):
            if W[i, j] > 0:
                before_cost += W[i, j] * _ovl(band, (radios[i].channel, radios[i].width),
                                               (radios[j].channel, radios[j].width))
    assignments = []
    for i, r in enumerate(radios):
        p, rw = chosen["assign"][i]
        assignments.append({
            "ap_id": r.ap_id, "ap_name": r.ap_name, "slot": r.slot, "band": band, "floor_id": r.floor_id,
            "channel": p, "width": rw, "previous": {"channel": r.channel, "width": r.width},
            "dfs": chn.is_dfs(domain, band, p, rw), "contention_pct": round(float(chosen["frac"][i]) * 100, 1),
            "center_mhz": chn.radio_center_mhz(band, p, rw),
        })
    conflicts = []
    for i in range(len(radios)):
        for j in range(i + 1, len(radios)):
            if W[i, j] <= 0:
                continue
            o = _ovl(band, chosen["assign"][i], chosen["assign"][j])
            share = W[i, j] * o / (area[i] + area[j])
            if o > 0.05 and share > 0.05:
                conflicts.append({"a": radios[i].ap_name, "b": radios[j].ap_name,
                                  "channel_a": chosen["assign"][i][0], "channel_b": chosen["assign"][j][0],
                                  "type": "CCI" if chosen["assign"][i][0] == chosen["assign"][j][0] else "ACI",
                                  "overlap_area_m2": round(float(W[i, j] * o / 2), 1),
                                  "share_pct": round(float(share) * 100, 1)})
    conflicts.sort(key=lambda c: -c["share_pct"])
    out = {
        "band": band,
        "width": chosen["width"],
        "widths_evaluated": [{"width": r["width"], "score": round(r["score"], 2), "cost": round(r["cost"], 1),
                              "avg_contention_pct": round(float(np.mean(r["frac"])) * 100, 1)} for r in results],
        "assignments": assignments,
        "cost_before": round(before_cost, 1),
        "cost_after": round(chosen["cost"], 1),
        "conflicts": conflicts[:50],
        "dfs_radios": sum(1 for a in assignments if a["dfs"]),
    }
    if band == "2.4" and not fixed_ids:
        out["disable_recommendations"] = recommend_24_disable(ctx, res)
    return out


def recommend_24_disable(ctx: SimContext, res: float = 1.0, min_rssi: float = -70.0, goal_pct: float = 95.0,
                         max_avg_cci: float = 1.0) -> list[dict]:
    """Greedy: turn off 2.4 GHz radios that add contention without being needed for coverage."""
    floors = ctx.scene.floors_sorted
    sims = [ctx.floor_sim(f.id, "2.4", res) for f in floors]
    sims = [s for s in sims if s.sources]
    if not sims:
        return []
    sims = [(s, s.P[:, s.mask]) for s in sims]
    keys = list(dict.fromkeys(f"{src.ap_id}:{src.slot}" for sm, _ in sims for src in sm.sources))
    active = {k: True for k in keys}
    names = {f"{src.ap_id}:{src.slot}": (src.ap_name, src.ap_id, src.slot) for sm, _ in sims for src in sm.sources}

    def evaluate():
        cov, cci = [], []
        for sm, pm in sims:
            if pm.shape[1] == 0:
                continue
            rows = [i for i, src in enumerate(sm.sources) if active[f"{src.ap_id}:{src.slot}"]]
            if not rows:
                cov.append(0.0)
                cci.append(0.0)
                continue
            P = pm[rows]
            best = P.max(axis=0)
            cov.append(float((best >= min_rssi).mean() * 100))
            cci.append(float(((P >= ctx.project.settings.cca_threshold_dbm).sum(axis=0) / 3.0).mean()))
        if not cov:
            return 100.0, 0.0
        return min(cov), float(np.mean(cci))

    base_cov, base_cci = evaluate()
    if base_cci <= max_avg_cci:
        return []
    recs = []
    # Precompute coverage share per radio so sorting doesn't scan inside a lambda
    cov_share: dict[str, float] = {}
    for sm, pm in sims:
        if pm.shape[1] == 0:
            continue
        for i, src in enumerate(sm.sources):
            rid = f"{src.ap_id}:{src.slot}"
            cov_share[rid] = cov_share.get(rid, 0.0) + float((pm[i] >= min_rssi).mean())
    for k in sorted(keys, key=lambda k: cov_share.get(k, 0.0)):
        active[k] = False
        cov, cci = evaluate()
        if cov >= min(goal_pct, base_cov) and cci < base_cci:
            name, ap_id, slot = names[k]
            recs.append({"ap_id": ap_id, "ap_name": name, "slot": slot, "action": "disable 2.4 GHz radio",
                         "coverage_pct_after": round(cov, 1), "avg_cochannel_after": round(cci, 2)})
            base_cci = cci
            if cci <= max_avg_cci:
                break
        else:
            active[k] = True
    return recs


def apply_channel_plan(project, bands=("2.4", "5", "6"), iterations: int = 1500, **kw) -> dict:
    """Run the planner for each band and write the result into the project (in place)."""
    results = {}
    ctx = kw.pop("ctx", None) or SimContext(project, fidelity="fast")
    for b in bands:
        res = plan_channels(project, b, iterations=iterations, ctx=ctx, **kw)
        results[b] = res
        by = {(a["ap_id"], a["slot"]): a for a in res.get("assignments", [])}
        for f in project.floors:
            for ap in f.aps:
                for r in ap.radios:
                    a = by.get((ap.id, r.slot))
                    if a and r.band == b:
                        r.channel = a["channel"]
                        r.width = a["width"]
    return results
