"""Capacity planning: room client demand → per-radio airtime, utilisation and UX."""
from __future__ import annotations

import numpy as np

from ..rf import phy
from ..rf.geometry import points_in_polygon, polygon_area
from .simulation import FloorSimulation, SimContext, s_overhead

BAND_PREF = ("6", "5", "2.4")
BAND_MIN_RSSI = {"6": -70.0, "5": -75.0, "2.4": -82.0}


def grade(util: float) -> str:
    if util < 0.5:
        return "Excellent"
    if util < 0.7:
        return "Good"
    if util < 0.85:
        return "Fair"
    return "Poor"


def choose_band(client: dict, rssi_by_band: dict[str, np.ndarray]) -> np.ndarray:
    """Band-steering decision per point (ClientMatch-like): best band the client supports
    that meets its minimum signal, else the strongest supported band."""
    n = len(next(iter(rssi_by_band.values())))
    choice = np.full(n, "", dtype=object)
    for b in BAND_PREF:
        if b in client["bands"] and b in rssi_by_band:
            ok = (choice == "") & (rssi_by_band[b] >= BAND_MIN_RSSI[b])
            choice[ok] = b
    rest = choice == ""
    if rest.any():
        cand = [b for b in client["bands"] if b in rssi_by_band]
        if cand:
            stack = np.stack([rssi_by_band[b] for b in cand])
            choice[rest] = np.asarray(cand, dtype=object)[np.argmax(stack[:, rest], axis=0)]
    return choice


def client_link(sim: FloorSimulation, client: dict, idx: np.ndarray, settings):
    """Client-specific downlink metrics at grid indices idx served by the best radio."""
    best = sim.best[idx]
    rssi = sim.metrics["rssi"][idx].astype(np.float64) + client.get("antenna_gain_dbi", 0.0)
    nf_delta = client.get("noise_figure_db", 7.0) - 7.0
    sinr = sim.metrics["sinr"][idx].astype(np.float64) + client.get("antenna_gain_dbi", 0.0) - nf_delta
    widths = np.array([s.width for s in sim.sources])[best]
    ss = np.array([s.ss for s in sim.sources])[best]
    mcs = np.full(len(idx), -1, dtype=np.int16)
    rate = np.zeros(len(idx))
    for w in np.unique(widths):
        for n_ in np.unique(ss):
            sel = (widths == w) & (ss == n_)
            if sel.any():
                eff_w = int(min(w, client.get("max_width", 160)))
                nss = int(min(n_, client.get("spatial_streams", 1)))
                mm, rr = phy.select_mcs(sinr[sel] - settings.fade_margin_db, eff_w, nss, client.get("standard", "ax"))
                mcs[sel] = mm
                rate[sel] = rr
    return best, rssi, sinr, mcs, rate


def run_capacity(ctx: SimContext, floor_id: str, sims: dict[str, FloorSimulation] | None = None) -> dict:
    project = ctx.project
    floor = ctx.scene.floor_by_id(floor_id)
    s = project.settings
    lib = ctx.lib
    apps = lib.raw["app_profiles"]
    sims = sims or {b: ctx.floor_sim(floor_id, b) for b in ("2.4", "5", "6")}
    sims = {b: sm for b, sm in sims.items() if sm.sources}
    radio_rows: dict[str, dict] = {}
    for b, sm in sims.items():
        for k, src in enumerate(sm.sources):
            if src.floor_id != floor_id:
                continue
            rid = f"{src.ap_id}:{src.slot}"
            radio_rows[rid] = {"key": rid, "ap_id": src.ap_id, "ap_name": src.ap_name, "band": b,
                               "channel": src.channel, "width": src.width, "clients": 0.0, "active": 0.0,
                               "airtime": 0.0, "demand_mbps": 0.0, "rate_sum": 0.0, "rate_weight": 0.0}
    rooms_out = []
    if not sims:
        return {"radios": [], "rooms": [], "summary": {"clients": 0}}
    grid = next(iter(sims.values())).grid
    rssi_by_band = {b: sm.metrics["rssi"].astype(np.float64) for b, sm in sims.items()}
    for room in floor.rooms:
        if len(room.polygon) < 3:
            continue
        idx = np.nonzero(points_in_polygon(grid.px, grid.py, room.polygon))[0]
        total = room.people * room.devices_per_person
        demand = apps.get(room.app_profile, apps["web"])["mbps"]
        if idx.size == 0 or total <= 0:
            rooms_out.append({"id": room.id, "name": room.name, "clients": total, "served_pct": 0.0,
                              "area_m2": round(polygon_area(room.polygon), 1), "grade": "n/a"})
            continue
        served = 0.0
        rate_acc = 0.0
        mix = room.client_mix or {"laptop_ax211": 1.0}
        mix_total = sum(mix.values()) or 1.0
        radios_used: dict[str, float] = {}
        for cid, frac in mix.items():
            client = lib.client(cid)
            n_type = total * frac / mix_total
            per_point = n_type / idx.size
            choice = choose_band(client, {b: v[idx] for b, v in rssi_by_band.items()})
            for b in set(choice.tolist()):
                if not b or b not in sims:
                    continue
                sm = sims[b]
                sub = idx[choice == b]
                best, _, _, mcs, rate = client_link(sm, client, sub, s)
                for k in np.unique(best):
                    src = sm.sources[k]
                    rid = f"{src.ap_id}:{src.slot}"
                    sel = best == k
                    cnt = per_point * sel.sum()
                    if rid not in radio_rows:
                        # served by an AP on another floor
                        radio_rows[rid] = {"key": rid, "ap_id": src.ap_id, "ap_name": src.ap_name, "band": b,
                                           "channel": src.channel, "width": src.width, "clients": 0.0,
                                           "active": 0.0, "airtime": 0.0, "demand_mbps": 0.0,
                                           "rate_sum": 0.0, "rate_weight": 0.0, "other_floor": True}
                    row = radio_rows[rid]
                    r = rate[sel]
                    ok = r > 0
                    eff = np.where(ok, r * s.mac_efficiency, np.inf)
                    act = per_point * room.active_ratio
                    row["clients"] += cnt
                    row["active"] += act * sel.sum()
                    row["airtime"] += float((act * demand / eff).sum())
                    row["demand_mbps"] += act * sel.sum() * demand
                    row["rate_sum"] += float((per_point * r).sum())
                    row["rate_weight"] += cnt
                    served += per_point * ok.sum()
                    rate_acc += float((per_point * r).sum())
                    radios_used[rid] = radios_used.get(rid, 0) + cnt
        rooms_out.append({"id": room.id, "name": room.name, "clients": round(total, 1),
                          "active_clients": round(total * room.active_ratio, 1),
                          "demand_mbps_per_client": demand, "app_profile": room.app_profile,
                          "served_pct": round(served / total * 100, 1),
                          "avg_phy_mbps": round(rate_acc / max(served, 1e-9), 1),
                          "area_m2": round(polygon_area(room.polygon), 1),
                          "radios": radios_used})

    # Utilisation including co-channel contention
    keys = list(radio_rows)
    util_own = {k: radio_rows[k]["airtime"] + s_overhead(radio_rows[k]["band"], project.wlan.ssid_count) for k in keys}
    util = dict(util_own)
    for b, sm in sims.items():
        K = len(sm.sources)
        if K < 2:
            continue
        P = sm.P
        cca = s.cca_threshold_dbm
        for i, si in enumerate(sm.sources):
            ri = f"{si.ap_id}:{si.slot}"
            served = sm.best == i
            if not served.any() or ri not in util:
                continue
            heard = (P[:, served] >= cca).mean(axis=1)
            for j, sj in enumerate(sm.sources):
                rj = f"{sj.ap_id}:{sj.slot}"
                if j == i or rj not in util_own:
                    continue
                if sm.same_primary[j, i] or sm.overlap[j, i] > 0.5:
                    util[ri] += radio_rows[rj]["airtime"] * float(heard[j])
    rows = []
    for k in keys:
        r = radio_rows[k]
        u = util[k]
        r["utilization_pct"] = round(min(u, 1.5) * 100, 1)
        r["own_airtime_pct"] = round(util_own[k] * 100, 1)
        r["throughput_mbps"] = round(r["demand_mbps"] * (1 if u <= 1 else 1 / u), 1)
        r["satisfaction_pct"] = round(min(1.0, 1 / max(u, 1e-9)) * 100, 1)
        r["grade"] = grade(u)
        r["avg_phy_mbps"] = round(r["rate_sum"] / r["rate_weight"], 1) if r["rate_weight"] > 0 else 0.0
        del r["rate_sum"], r["rate_weight"]
        r["clients"] = round(r["clients"], 1)
        r["active"] = round(r["active"], 1)
        r["demand_mbps"] = round(r["demand_mbps"], 1)
        r["airtime"] = round(r["airtime"], 4)
        rows.append(r)
    by_key = {r["key"]: r for r in rows}
    for room in rooms_out:
        used = room.pop("radios", {}) or {}
        if used:
            worst = max(used, key=lambda k: by_key[k]["utilization_pct"] if k in by_key else 0)
            room["grade"] = by_key[worst]["grade"] if worst in by_key else "n/a"
            room["radios"] = [{"ap_name": by_key[k]["ap_name"], "band": by_key[k]["band"], "clients": round(v, 1)}
                              for k, v in sorted(used.items(), key=lambda kv: -kv[1]) if k in by_key]
        else:
            room.setdefault("grade", "n/a")

    # Push results into the band simulations so capacity heatmaps update.
    for b, sm in sims.items():
        K = len(sm.sources)
        ub = np.array([util.get(f"{src.ap_id}:{src.slot}", s_overhead(b, project.wlan.ssid_count)) for src in sm.sources])
        cb = np.array([radio_rows.get(f"{src.ap_id}:{src.slot}", {}).get("clients", 0.0) for src in sm.sources])
        ab = np.array([radio_rows.get(f"{src.ap_id}:{src.slot}", {}).get("active", 0.0) for src in sm.sources])
        if K:
            sm.apply_capacity(ub, cb, ab)

    total_clients = sum(r["clients"] for r in rooms_out if isinstance(r.get("clients"), (int, float)))
    worst = max((r["utilization_pct"] for r in rows), default=0.0)
    return {
        "radios": sorted(rows, key=lambda r: (r["ap_name"], r["band"])),
        "rooms": rooms_out,
        "summary": {
            "clients": round(total_clients, 1),
            "radios_loaded": len([r for r in rows if r["clients"] > 0]),
            "max_utilization_pct": worst,
            "avg_utilization_pct": round(float(np.mean([r["utilization_pct"] for r in rows])) if rows else 0.0, 1),
            "overloaded_radios": [r["ap_name"] + " " + r["band"] + " GHz" for r in rows if r["utilization_pct"] >= 85],
            "grade": grade(worst / 100),
        },
    }
