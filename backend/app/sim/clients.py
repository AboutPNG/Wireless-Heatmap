"""Simulated client engine: per-client link analysis and point inspection."""
from __future__ import annotations

import numpy as np

from ..rf import channels as chn
from ..rf import phy
from ..rf.geometry import points_in_polygon
from .capacity import choose_band
from .simulation import SimContext, radio_summary

ROAM_SCAN_FLOOR = -80.0


def _cell_index(grid, xs, ys):
    ix = np.clip((np.asarray(xs) / grid.res).astype(int), 0, grid.nx - 1)
    iy = np.clip((np.asarray(ys) / grid.res).astype(int), 0, grid.ny - 1)
    return iy * grid.nx + ix


def generate_clients(floor, count: int, mix: dict[str, float], seed: int = 7, region: str = "rooms") -> list[dict]:
    rng = np.random.default_rng(seed)
    polys = [r.polygon for r in floor.rooms if len(r.polygon) >= 3] if region == "rooms" else []
    if not polys:
        polys = [z.polygon for z in floor.zones if z.kind == "coverage" and len(z.polygon) >= 3]
    if not polys:
        polys = [[(0, 0), (floor.width_m, 0), (floor.width_m, floor.depth_m), (0, floor.depth_m)]]
    xs, ys = [], []
    max_iters = 50
    for _ in range(max_iters):
        if len(xs) >= count:
            break
        n = max(64, (count - len(xs)) * 3)
        px = rng.uniform(0, floor.width_m, n)
        py = rng.uniform(0, floor.depth_m, n)
        ok = np.zeros(n, dtype=bool)
        for p in polys:
            ok |= points_in_polygon(px, py, p)
        xs.extend(px[ok].tolist())
        ys.extend(py[ok].tolist())
    if len(xs) < count:
        rem = count - len(xs)
        xs.extend(rng.uniform(0, max(floor.width_m, 1e-3), rem).tolist())
        ys.extend(rng.uniform(0, max(floor.depth_m, 1e-3), rem).tolist())
    ids = list(mix.keys()) or ["laptop_ax211"]
    w = np.asarray([max(0.0, float(mix.get(i, 1.0))) for i in ids], dtype=float)
    total_w = float(w.sum())
    w = (np.ones_like(w) / len(w)) if total_w <= 0 else (w / total_w)
    types = rng.choice(ids, size=count, p=w)
    return [{"id": f"vc{i}", "type_id": str(types[i]), "x": round(xs[i], 2), "y": round(ys[i], 2)} for i in range(count)]


def simulate_clients(ctx: SimContext, floor_id: str, clients: list[dict], retry_limit: int = 7) -> dict:
    """Vectorised analysis of many virtual clients (10k+) using grid lookups."""
    s = ctx.project.settings
    sims = {b: ctx.floor_sim(floor_id, b) for b in ("2.4", "5", "6")}
    sims = {b: sm for b, sm in sims.items() if sm.sources}
    if not sims or not clients:
        return {"clients": [], "summary": {"count": len(clients)}}
    grid = next(iter(sims.values())).grid
    xs = np.array([c["x"] for c in clients])
    ys = np.array([c["y"] for c in clients])
    cell = _cell_index(grid, xs, ys)
    types = np.array([c["type_id"] for c in clients])
    req = ctx.requirements()
    n = len(clients)
    out = {k: np.zeros(n) for k in ("snr", "sinr", "rate", "imbalance")}
    out["rssi"] = np.full(n, -120.0)
    out["ul_rssi"] = np.full(n, -120.0)
    out["retry"] = np.ones(n)
    out["loss"] = np.ones(n)
    out_mcs = np.full(n, -1, dtype=int)
    out_band = np.full(n, "", dtype=object)
    out_ap = np.full(n, "", dtype=object)
    out_cands = np.zeros(n, dtype=int)
    load = {}
    for tid in np.unique(types):
        client = ctx.lib.client(str(tid))
        sel = np.nonzero(types == tid)[0]
        choice = choose_band(client, {b: sm.metrics["rssi"][cell[sel]].astype(float) for b, sm in sims.items()})
        for b in set(choice.tolist()):
            if not b:
                continue
            sm = sims[b]
            ii = sel[choice == b]
            idx = cell[ii]
            best = sm.best[idx]
            gain = client.get("antenna_gain_dbi", 0.0)
            nf_delta = client.get("noise_figure_db", 7.0) - 7.0
            rssi = sm.metrics["rssi"][idx] + gain
            snr = sm.metrics["snr"][idx] + gain - nf_delta
            sinr = sm.metrics["sinr"][idx] + gain - nf_delta
            widths = np.array([x.width for x in sm.sources])[best]
            ss = np.array([x.ss for x in sm.sources])[best]
            mcs = np.full(len(ii), -1)
            rate = np.zeros(len(ii))
            for w in np.unique(widths):
                for k in np.unique(ss):
                    m = (widths == w) & (ss == k)
                    mm, rr = phy.select_mcs(sinr[m] - s.fade_margin_db, int(min(w, client.get("max_width", 160))),
                                            int(min(k, client.get("spatial_streams", 1))), client.get("standard", "ax"))
                    mcs[m] = mm
                    rate[m] = rr
            per = phy.link_per(sinr, mcs)
            retry = phy.retry_probability(per, sm.metrics["cci"][idx], sm.metrics["client_density"][idx] * 0.5)
            tx_ap = np.array([x.tx_dbm for x in sm.sources])[best]
            ctx_tx = client["tx_power_dbm"].get(b, 15)
            ul = rssi - tx_ap + ctx_tx
            P = sm.P[:, idx]
            cands = ((P + gain >= ROAM_SCAN_FLOOR) & (P >= (rssi - gain)[None, :] - 10)).sum(axis=0) - 1
            out["rssi"][ii] = rssi
            out["snr"][ii] = snr
            out["sinr"][ii] = sinr
            out["rate"][ii] = rate
            out["retry"][ii] = retry
            out["loss"][ii] = phy.packet_loss(retry, retry_limit)
            out["ul_rssi"][ii] = ul
            out["imbalance"][ii] = tx_ap - ctx_tx
            out_mcs[ii] = mcs
            out_band[ii] = b
            out_ap[ii] = np.array([x.ap_name for x in sm.sources], dtype=object)[best]
            out_cands[ii] = np.maximum(cands, 0)
            for name in np.unique(out_ap[ii]):
                load[f"{name} {b}"] = load.get(f"{name} {b}", 0) + int((out_ap[ii] == name).sum())
    ok = (out["rssi"] + 0 >= req["min_rssi"]) & (out["snr"] >= req["min_snr"])
    rows = []
    for i, c in enumerate(clients):
        rows.append({"id": c["id"], "type_id": c["type_id"], "x": c["x"], "y": c["y"], "band": out_band[i],
                     "ap": out_ap[i], "rssi": round(float(out["rssi"][i]), 1), "snr": round(float(out["snr"][i]), 1),
                     "sinr": round(float(out["sinr"][i]), 1), "mcs": int(out_mcs[i]),
                     "phy_mbps": round(float(out["rate"][i]), 1), "retry_pct": round(float(out["retry"][i]) * 100, 1),
                     "loss_pct": round(float(out["loss"][i]) * 100, 3), "uplink_rssi": round(float(out["ul_rssi"][i]), 1),
                     "power_imbalance_db": round(float(out["imbalance"][i]), 1),
                     "roam_candidates": int(out_cands[i]), "meets_requirements": bool(ok[i])})
    bands, counts = np.unique(out_band.astype(str), return_counts=True)
    return {
        "clients": rows,
        "summary": {
            "count": n,
            "meets_requirements_pct": round(float(ok.mean() * 100), 1),
            "avg_rssi": round(float(out["rssi"].mean()), 1),
            "avg_snr": round(float(out["snr"].mean()), 1),
            "avg_phy_mbps": round(float(out["rate"].mean()), 1),
            "avg_retry_pct": round(float(out["retry"].mean() * 100), 1),
            "band_split": {str(b): int(c) for b, c in zip(bands, counts)},
            "per_radio": dict(sorted(load.items(), key=lambda kv: -kv[1])),
            "power_imbalance_warn_pct": round(float((out["imbalance"] > 6).mean() * 100), 1),
        },
    }


def inspect_point(ctx: SimContext, floor_id: str, x: float, y: float, client_type: str = "laptop_ax211") -> dict:
    """Exact (non-gridded) analysis at one location for every radio in range."""
    engine = ctx.engine
    s = ctx.project.settings
    client = ctx.lib.client(client_type)
    req = ctx.requirements()
    gain = client.get("antenna_gain_dbi", 0.0)
    nf_delta = client.get("noise_figure_db", 7.0) - 7.0
    result = {"x": x, "y": y, "client": client["id"], "bands": {}}
    for band in ("2.4", "5", "6"):
        sources = engine.relevant_sources(floor_id, band)
        if not sources:
            continue
        p = np.array([engine.point_rssi(src, floor_id, x, y) for src in sources])
        b = int(np.argmax(p))
        srv = sources[b]
        nf = chn.noise_dbm(s.noise_floor_20mhz, band, srv.width)
        interf = sum(10 ** (p[j] / 10) * chn.overlap_factor(sources[j].center_mhz, sources[j].width, srv.center_mhz,
                                                             srv.width) for j in range(len(sources)) if j != b)
        interf *= s.interference_duty
        rssi_c = p[b] + gain
        snr = rssi_c - nf - nf_delta
        sinr = rssi_c - 10 * np.log10(10 ** (nf / 10) + interf) - nf_delta
        width = int(min(srv.width, client["max_width"]))
        nss = int(min(srv.ss, client["spatial_streams"]))
        mcs, rate = phy.select_mcs(np.array([sinr - s.fade_margin_db]), width, nss, client.get("standard", "ax"))
        cci = int(sum(1 for j in range(len(sources)) if j != b and sources[j].channel == srv.channel
                      and p[j] >= s.cca_threshold_dbm))
        per = float(phy.link_per(np.array([sinr]), mcs)[0])
        retry = float(phy.retry_probability(per, cci))
        order = np.argsort(-p)
        cands = [dict(radio_summary(sources[j]), rssi=round(float(p[j] + gain), 1),
                      delta_db=round(float(p[j] - p[b]), 1),
                      floor_id=sources[j].floor_id)
                 for j in order if j != b and p[j] + gain >= ROAM_SCAN_FLOOR][:7]
        result["bands"][band] = {
            "supported_by_client": band in client["bands"],
            "serving": dict(radio_summary(srv), rssi=round(float(rssi_c), 1)),
            "rssi": round(float(rssi_c), 1),
            "noise_dbm": round(nf, 1),
            "snr": round(float(snr), 1),
            "sinr": round(float(sinr), 1),
            "mcs": int(mcs[0]),
            "modulation": ctx.lib.raw["mcs_modulation"][int(mcs[0])] if mcs[0] >= 0 else "no link",
            "phy_mbps": round(float(rate[0]), 1),
            "spatial_streams": nss,
            "width": width,
            "cci": cci,
            "retry_pct": round(retry * 100, 1),
            "packet_loss_pct": round(float(phy.packet_loss(retry)) * 100, 3),
            "uplink_rssi": round(float(p[b] - srv.tx_dbm + client["tx_power_dbm"].get(band, 15) + gain), 1),
            "roaming_candidates": cands,
            "meets": {"rssi": bool(rssi_c >= req["min_rssi"]), "snr": bool(snr >= req["min_snr"])},
        }
    return result
