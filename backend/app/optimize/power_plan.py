"""Transmit power planning (TPC).

RSSI from a radio scales 1:1 with its transmit power, so radio grids are
computed once and power changes are applied as offsets.  Starting from the
maximum allowed power, radios contributing the most redundant overlap are
stepped down while every floor still meets the coverage goal (and secondary
coverage for voice/HD).  Optionally 2.4 GHz is set 6 dB below 5 GHz (Aruba
guidance for balanced cell sizes).
"""
from __future__ import annotations

import numpy as np

from ..rf import channels as chn
from ..sim.simulation import SimContext

MIN_POWER = {"2.4": 3.0, "5": 9.0, "6": 9.0}


def plan_power(project, band: str, step_db: float = 1.0, min_dbm: float | None = None, max_dbm: float | None = None,
               res: float = 1.0, ctx: SimContext | None = None, balance_24: bool = True) -> dict:
    step_db = max(float(step_db), 0.5)
    ctx = ctx or SimContext(project, fidelity="fast")
    req = ctx.requirements()
    goal = req.get("coverage_goal_pct", 95)
    target = req["min_rssi"]
    secondary = req.get("secondary_rssi")
    sims = [ctx.floor_sim(f.id, band, res) for f in ctx.scene.floors_sorted]
    sims = [s for s in sims if s.sources]
    if not sims:
        return {"band": band, "changes": [], "message": "no radios"}
    radios = {f"{src.ap_id}:{src.slot}": src for sm in sims for src in sm.sources}
    lo = min_dbm if min_dbm is not None else MIN_POWER[band]
    lib = ctx.lib
    domain = project.regulatory_domain
    tx_max = {}
    for k, r in radios.items():
        eirp_cap = chn.max_eirp_dbm(domain, band, r.channel, r.width) - r.gain_peak
        cap = min(lib.max_tx(r.model_id, band), eirp_cap)
        tx_max[k] = min(cap, max_dbm) if max_dbm is not None else cap
    offset = {k: max(lo, tx_max[k]) - radios[k].tx_dbm for k in radios}
    # Pre-slice masked signal matrices and AP groupings once
    sim_data = []
    for sm in sims:
        pm = sm.P[:, sm.mask]
        if pm.shape[1] == 0:
            continue
        rids = [f"{s.ap_id}:{s.slot}" for s in sm.sources]
        ap_ids = [s.ap_id for s in sm.sources]
        uniq_aps = {a: i for i, a in enumerate(dict.fromkeys(ap_ids))}
        ap_groups = [np.nonzero([a == u for a in ap_ids])[0] for u in uniq_aps]
        sim_data.append((pm, rids, ap_groups))

    def evaluate():
        worst_cov, worst_sec, overlap = 100.0, 100.0, []
        for pm, rids, ap_groups in sim_data:
            off = np.array([offset[rid] for rid in rids], dtype=np.float32)[:, None]
            P = pm + off
            if len(ap_groups) < P.shape[0]:
                per_ap = np.stack([P[g].max(axis=0) for g in ap_groups])
            else:
                per_ap = P
            if per_ap.shape[0] >= 2:
                part = np.partition(per_ap, -2, axis=0)
                best, sec = part[-1], part[-2]
            else:
                best = per_ap[0]
                sec = None
            worst_cov = min(worst_cov, float((best >= target).mean() * 100))
            if secondary is not None:
                worst_sec = min(worst_sec, float((sec >= secondary).mean() * 100) if sec is not None else 0.0)
            overlap.append(float((per_ap >= target).sum(axis=0).mean()))
        return worst_cov, worst_sec, float(np.mean(overlap)) if overlap else 0.0

    base_cov, base_sec, base_ov = evaluate()
    goal_cov = min(goal, base_cov)
    goal_sec = min(goal, base_sec)
    changed = True
    rounds = 0
    while changed and rounds < 40:
        changed = False
        rounds += 1
        # radios with highest headroom / current power first
        order = sorted(radios, key=lambda k: -(radios[k].tx_dbm + offset[k]))
        for k in order:
            new_tx = radios[k].tx_dbm + offset[k] - step_db
            if new_tx < lo:
                continue
            offset[k] -= step_db
            cov, sec, _ = evaluate()
            if cov >= goal_cov and (secondary is None or sec >= goal_sec):
                changed = True
            else:
                offset[k] += step_db
    cov, sec, ov = evaluate()
    changes = []
    for k, r in radios.items():
        new = round(r.tx_dbm + offset[k], 1)
        changes.append({"ap_id": r.ap_id, "ap_name": r.ap_name, "slot": r.slot, "band": band, "floor_id": r.floor_id,
                        "tx_power_dbm": new, "previous_dbm": round(r.tx_dbm, 1), "eirp_dbm": round(new + r.gain_peak, 1)})
    out = {"band": band, "changes": changes,
           "coverage_pct": round(cov, 1), "secondary_pct": round(sec, 1) if secondary is not None else None,
           "avg_aps_above_target_before": round(base_ov, 2), "avg_aps_above_target_after": round(ov, 2)}
    if band == "5" and balance_24:
        r24_by_ap = {r.ap_id: r for r in ctx.scene.radio_sources("2.4")}
        bal = []
        seen_ap: set[str] = set()
        for c in changes:
            aid = c["ap_id"]
            if aid in seen_ap or aid not in r24_by_ap:
                continue
            seen_ap.add(aid)
            r24 = r24_by_ap[aid]
            cap24 = min(lib.max_tx(r24.model_id, "2.4"),
                        chn.max_eirp_dbm(domain, "2.4", r24.channel, r24.width) - r24.gain_peak)
            bal.append({"ap_id": aid, "tx_power_dbm": round(min(cap24, max(MIN_POWER["2.4"], c["tx_power_dbm"] - 6.0)), 1)})
        out["balanced_24"] = bal
    return out
