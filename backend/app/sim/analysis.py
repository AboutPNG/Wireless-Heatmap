"""Project-wide analysis: dashboard KPIs, recommendations, inventory."""
from __future__ import annotations

from collections import Counter

import numpy as np
from scipy import ndimage

from ..rf import channels as chn
from .capacity import run_capacity
from .simulation import SimContext

DESIGN_BAND_ORDER = ("5", "6", "2.4")


def ap_inventory(ctx: SimContext) -> list[dict]:
    rows = []
    for f in ctx.scene.floors_sorted:
        for ap in f.aps:
            model = ctx.lib.ap_models.get(ap.model_id, {})
            rows.append({
                "id": ap.id, "name": ap.name, "model_id": ap.model_id, "series": model.get("series"),
                "floor_id": f.id, "floor": f.name, "x_m": round(ap.x, 2), "y_m": round(ap.y, 2),
                "mount_height_m": ap.mount_height_m, "mounting": ap.mounting, "azimuth_deg": ap.azimuth_deg,
                "radios": [{"slot": r.slot, "band": r.band, "enabled": r.enabled, "mode": r.mode,
                            "channel": r.channel, "width": r.width, "tx_power_dbm": r.tx_power_dbm,
                            "eirp_dbm": round(min(
                                r.tx_power_dbm,
                                model.get("max_tx_dbm", {}).get(r.band, 30),
                                chn.max_eirp_dbm(ctx.project.regulatory_domain, r.band, r.channel, r.width)
                                - model.get("gain_dbi", {}).get(r.band, 0),
                            ) + model.get("gain_dbi", {}).get(r.band, 0), 1),
                            "dfs": chn.is_dfs(ctx.project.regulatory_domain, r.band, r.channel, r.width)}
                           for r in ap.radios],
                "power_draw_w": model.get("power_draw_w"), "uplink": model.get("uplink"),
                "verified_model": model.get("verified", True),
            })
    return rows


def _holes(sim, min_rssi, res):
    fail = (sim.metrics["rssi"] < min_rssi) & sim.mask
    grid = fail.reshape(sim.grid.shape)
    lab, n = ndimage.label(grid)
    out = []
    if n == 0:
        return out
    sizes = ndimage.sum(grid, lab, index=np.arange(1, n + 1))
    centers = ndimage.center_of_mass(grid, lab, index=np.arange(1, n + 1))
    for sz, (cy, cx) in sorted(zip(sizes, centers), key=lambda t: -t[0])[:5]:
        area = float(sz) * res * res
        if area >= 4.0:
            out.append({"area_m2": round(area, 1), "x": round((cx + 0.5) * res, 1), "y": round((cy + 0.5) * res, 1)})
    return out


def recommendations(ctx: SimContext, sims: dict, capacity: dict) -> list[dict]:
    """Rule-based design review findings, most severe first."""
    recs = []
    req = ctx.requirements()
    domain = ctx.project.regulatory_domain
    s = ctx.project.settings

    def add(sev, cat, title, detail, floor_id=None, x=None, y=None, aps=None):
        recs.append({"severity": sev, "category": cat, "title": title, "detail": detail, "floor_id": floor_id,
                     "x": x, "y": y, "aps": aps or []})

    for (fid, band), sim in sims.items():
        floor = ctx.scene.floor_by_id(fid)
        st = sim.stats()
        if not sim.sources or st.get("area_m2", 0) == 0:
            continue
        if st.get("coverage_pct", 100) < req.get("coverage_goal_pct", 95):
            for h in _holes(sim, req["min_rssi"], sim.grid.res):
                add("high", "coverage", f"Coverage hole on {floor.name} ({band} GHz)",
                    f"{h['area_m2']} m² below {req['min_rssi']} dBm. Add an AP near ({h['x']}, {h['y']}) m or "
                    f"increase power on adjacent APs.", fid, h["x"], h["y"])
        if st.get("failures", {}).get("snr", 0) > 5:
            add("medium", "snr", f"Low SNR on {floor.name} ({band} GHz)",
                f"{st['failures']['snr']}% of the area is below {req['min_snr']} dB SNR.", fid)
        if req.get("secondary_rssi") is not None and st.get("secondary_pct", 100) < req.get("coverage_goal_pct", 95):
            add("high", "roaming", f"Insufficient secondary coverage on {floor.name} ({band} GHz)",
                f"Only {st['secondary_pct']}% of the area hears a second AP at ≥ {req['secondary_rssi']} dBm; "
                f"voice/real-time clients need overlap for seamless roaming.", fid)
        if st.get("overcoverage_pct", 0) > 15:
            add("medium", "overlap", f"Excessive overlap on {floor.name} ({band} GHz)",
                f"{st['overcoverage_pct']}% of the area hears ≥ 4 APs above {req['min_rssi']} dBm. Reduce transmit "
                f"power (run Power Plan) or remove APs to cut co-channel contention.", fid)
        if st.get("avg_cci", 0) > req.get("max_cci", 2):
            add("high" if band != "2.4" else "medium", "cci", f"Co-channel interference on {floor.name} ({band} GHz)",
                f"Average {st['avg_cci']} co-channel APs heard above {s.cca_threshold_dbm} dBm (max {st['max_cci']}). "
                f"Run the channel planner" + (", narrow channel width" if band != "2.4" else
                                              " or disable redundant 2.4 GHz radios") + ".", fid)
        if st.get("sticky_pct", 0) > 10:
            add("low", "roaming", f"Sticky-client zones on {floor.name} ({band} GHz)",
                f"{st['sticky_pct']}% of the area is a sticky-client risk. Enable 802.11v BSS transition / ClientMatch.",
                fid)
        # ACI on 2.4 non-standard channels
        if band == "2.4":
            odd = sorted({src.ap_name for src in sim.sources if src.channel not in (1, 6, 11) and domain == "US"})
            if odd:
                add("high", "aci", "2.4 GHz overlapping channels",
                    f"Radios on channels other than 1/6/11 cause adjacent-channel interference: {', '.join(odd)}.", fid)
            wide = sorted({src.ap_name for src in sim.sources if src.width > 20})
            if wide:
                add("high", "aci", "40 MHz in 2.4 GHz", f"Use 20 MHz channels in 2.4 GHz: {', '.join(wide)}.", fid)
        if band == "5" and ctx.project.design_profile in ("voice", "high_density"):
            dfs = sorted({src.ap_name for src in sim.sources if chn.is_dfs(domain, "5", src.channel, src.width)})
            if dfs and ctx.project.design_profile == "voice":
                add("low", "dfs", "DFS channels in a voice design",
                    f"Radar events force channel changes that disrupt calls. Consider non-DFS channels for: "
                    f"{', '.join(dfs[:12])}.", fid)
            wide = sorted({src.ap_name for src in sim.sources if src.width >= 80})
            if wide:
                add("medium", "width", "Wide channels in a high-density design",
                    f"80/160 MHz reduces channel reuse; use 20/40 MHz on: {', '.join(wide[:12])}.", fid)

    for r in capacity.get("radios", []):
        if r["utilization_pct"] >= 85:
            add("high", "capacity", f"{r['ap_name']} {r['band']} GHz overloaded",
                f"Predicted channel utilisation {r['utilization_pct']}% with {r['clients']} clients. "
                f"Add APs in the served rooms or move clients to 6 GHz.", aps=[r["ap_id"]])
        elif r["utilization_pct"] >= 70:
            add("medium", "capacity", f"{r['ap_name']} {r['band']} GHz busy",
                f"Predicted channel utilisation {r['utilization_pct']}%.", aps=[r["ap_id"]])

    # hardware / config checks
    for f in ctx.scene.floors_sorted:
        for i, a in enumerate(f.aps):
            model = ctx.lib.ap_models.get(a.model_id, {})
            if not model:
                add("high", "config", f"Unknown AP model {a.model_id}", f"{a.name} uses a model not in the library.", f.id)
                continue
            if not model.get("verified", True):
                add("low", "library", f"{a.model_id} parameters unverified",
                    f"{a.name}: no public datasheet was found for {a.model_id}; verify RF parameters.", f.id, a.x, a.y)
            if a.mount_height_m > 6 and (model.get("pattern_recipe") or {}).get("type") == "downtilt_omni":
                add("medium", "mounting", f"{a.name} mounted at {a.mount_height_m} m",
                    "Down-tilt omni APs above ~6 m lose coverage at the floor; consider directional antennas.",
                    f.id, a.x, a.y, [a.id])
            for b in f.aps[i + 1:]:
                if np.hypot(a.x - b.x, a.y - b.y) < 3.0:
                    add("medium", "placement", f"{a.name} and {b.name} are < 3 m apart",
                        "Closely spaced APs add contention without coverage benefit.", f.id, a.x, a.y, [a.id, b.id])
            p5 = next((r.tx_power_dbm for r in a.radios if r.band == "5" and r.enabled), None)
            p24 = next((r.tx_power_dbm for r in a.radios if r.band == "2.4" and r.enabled), None)
            if p5 is not None and p24 is not None and p24 > p5 - 3:
                add("low", "power", f"{a.name}: 2.4 GHz power not reduced",
                    "Set 2.4 GHz ~6 dB below 5 GHz so cell sizes match and clients prefer 5/6 GHz.", f.id, a.x, a.y, [a.id])
            if p5 is not None and p5 > 18:
                add("low", "power", f"{a.name}: high 5 GHz power ({p5} dBm)",
                    "Most clients transmit at 14–17 dBm; AP power far above client power creates one-way links.",
                    f.id, a.x, a.y, [a.id])
    has24 = any(r.band == "2.4" and r.enabled for f in ctx.scene.floors_sorted for a in f.aps for r in a.radios)
    needs24 = any(rm.client_mix.get("iot_1x1", 0) > 0 for f in ctx.scene.floors_sorted for rm in f.rooms)
    if needs24 and not has24:
        add("high", "config", "No 2.4 GHz radios enabled", "Rooms include 2.4 GHz-only IoT clients but no AP radio "
            "operates in 2.4 GHz.")
    if not ctx.project.wlan.dot11r and ctx.project.design_profile == "voice":
        add("medium", "roaming", "802.11r disabled in a voice design", "Enable 802.11r (Fast BSS Transition) to keep "
            "802.1X roams under 50 ms.")
    order = {"high": 0, "medium": 1, "low": 2}
    recs.sort(key=lambda r: order[r["severity"]])
    return recs


def analyze_project(ctx: SimContext, floor_ids=None, bands=("2.4", "5", "6"), res: float | None = None) -> dict:
    floors = [f for f in ctx.scene.floors_sorted if floor_ids is None or f.id in floor_ids]
    sims = {}
    for f in floors:
        for b in bands:
            sims[(f.id, b)] = ctx.floor_sim(f.id, b, res)
    caps = {f.id: run_capacity(ctx, f.id, {b: sims[(f.id, b)] for b in bands}) for f in floors}
    per_floor = []
    for f in floors:
        per_floor.append({"floor_id": f.id, "floor": f.name, "aps": len(f.aps),
                          "bands": {b: sims[(f.id, b)].stats() for b in bands if sims[(f.id, b)].sources},
                          "capacity": caps[f.id]["summary"]})
    merged_cap = {"radios": [r for c in caps.values() for r in c["radios"]],
                  "rooms": [r for c in caps.values() for r in c["rooms"]]}
    recs = recommendations(ctx, sims, merged_cap)

    # KPIs on the design band (best of 5/6 that has radios)
    design_band = next((b for b in DESIGN_BAND_ORDER if any(sims[(f.id, b)].sources for f in floors if (f.id, b) in sims)), "5")
    area = cov = snr_ok = req_ok = 0.0
    rssi_acc = snr_acc = cap_acc = 0.0
    for f in floors:
        sm = sims.get((f.id, design_band))
        if sm is None or not sm.sources:
            continue
        st = sm.stats()
        a = st.get("area_m2", 0)
        if not a:
            continue
        area += a
        cov += a * st["coverage_pct"]
        req_ok += a * st["requirements_pct"]
        snr_ok += a * st["snr_ok_pct"]
        rssi_acc += a * st["avg_rssi"]
        snr_acc += a * st["avg_snr"]
        cap_acc += a * st["avg_capacity"]
    area = max(area, 1e-9)
    utils = [r["utilization_pct"] for r in merged_cap["radios"]]
    cap_score = 100.0
    if utils:
        cap_score = float(np.mean([100.0 if u <= 50 else max(0.0, 100 - (u - 50) * 2.5) for u in utils]))
    served = [r.get("served_pct", 100) for r in merged_cap["rooms"] if isinstance(r.get("served_pct"), (int, float))]
    if served:
        cap_score = cap_score * float(np.mean(served)) / 100
    agg_tput = sum(r.get("throughput_mbps", 0) for r in merged_cap["radios"])
    models = Counter(a.model_id for f in floors for a in f.aps)
    sev = Counter(r["severity"] for r in recs)
    return {
        "design_band": design_band,
        "requirements": ctx.requirements(),
        "kpis": {
            "coverage_score": round(req_ok / area, 1),
            "coverage_pct": round(cov / area, 1),
            "capacity_score": round(cap_score, 1),
            "ap_count": sum(len(f.aps) for f in floors),
            "uncovered_pct": round(100 - cov / area, 1),
            "avg_rssi": round(rssi_acc / area, 1),
            "avg_snr": round(snr_acc / area, 1),
            "avg_capacity_mbps": round(cap_acc / area, 1),
            "predicted_throughput_mbps": round(agg_tput, 1),
            "clients": round(sum(c["summary"].get("clients", 0) for c in caps.values()), 1),
            "area_m2": round(area, 1),
            "findings": dict(sev),
        },
        "models": dict(models),
        "floors": per_floor,
        "capacity": merged_cap,
        "recommendations": recs,
    }
