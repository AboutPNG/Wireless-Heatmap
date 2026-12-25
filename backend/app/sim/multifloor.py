"""Multi-floor (3-D) analysis: floor bleed-through and outdoor mesh links."""
from __future__ import annotations

import heapq

import numpy as np

from ..rf import channels as chn
from ..rf import phy
from .simulation import SimContext


def bleed_through(ctx: SimContext, band: str = "5") -> list[dict]:
    """For each floor: how strongly APs on other floors are heard, and where
    a client would prefer an AP on a different floor."""
    req = ctx.requirements()
    out = []
    for f in ctx.scene.floors_sorted:
        sim = ctx.floor_sim(f.id, band)
        if not sim.sources:
            out.append({"floor_id": f.id, "floor": f.name, "band": band, "other_floor_radios": 0})
            continue
        fi = ctx.scene.floor_index[f.id]
        other = np.array([s.floor_index != fi for s in sim.sources])
        mask = sim.mask
        bleed = sim.metrics["floor_bleed"][mask]
        best_other = other[sim.best][mask]
        offenders = {}
        if other.any() and mask.any():
            P = sim.P[:, mask]
            for k in np.nonzero(other)[0]:
                pct = float((P[k] >= req["min_rssi"]).mean() * 100)
                if pct > 0.5:
                    s = sim.sources[k]
                    offenders[f"{s.ap_name} ({s.band} GHz ch {s.channel})"] = round(pct, 1)
        out.append({
            "floor_id": f.id, "floor": f.name, "band": band,
            "other_floor_radios": int(other.sum()),
            "bleed_above_requirement_pct": round(float((bleed >= req["min_rssi"]).mean() * 100), 1) if bleed.size else 0,
            "bleed_above_cca_pct": round(float((bleed >= ctx.project.settings.cca_threshold_dbm).mean() * 100), 1)
            if bleed.size else 0,
            "served_by_other_floor_pct": round(float(best_other.mean() * 100), 1) if best_other.size else 0,
            "max_bleed_dbm": round(float(bleed.max()), 1) if bleed.size else None,
            "top_offenders": dict(sorted(offenders.items(), key=lambda kv: -kv[1])[:8]),
        })
    return out


def mesh_links(ctx: SimContext, band: str = "5", min_snr: float = 20.0) -> dict:
    """Outdoor/indoor mesh planning: AP-to-AP link budget and best path to a portal."""
    sources = [s for s in ctx.scene.radio_sources(band)]
    aps = {}
    for f in ctx.scene.floors_sorted:
        for ap in f.aps:
            if ap.mesh_role != "none":
                aps[ap.id] = ap
    nodes = [s for s in sources if s.ap_id in aps]
    links = []
    s = ctx.project.settings
    width = 20 if band == "2.4" else 80
    nf = chn.noise_dbm(s.noise_floor_20mhz, band, width)
    adj: dict[str, list[tuple[str, float]]] = {ap_id: [] for ap_id in aps}
    for i, a in enumerate(nodes):
        for b in nodes[i + 1:]:
            if a.ap_id == b.ap_id:
                continue
            # AP-to-AP: receiver at b's mounting height on b's floor, both directional antenna gains
            fi_b = b.floor_index
            fi_a = a.floor_index
            dist3 = float(np.sqrt((a.x - b.x) ** 2 + (a.y - b.y) ** 2 + (a.z - b.z) ** 2))
            p_ab = float(ctx.engine.rssi(a, np.array([b.x]), np.array([b.y]), fi_b,
                                         rx_height=b.z - ctx.scene.floor_infos[fi_b].elevation)[0])
            g_ba = float(ctx.engine.antenna_gain(b, a.x - b.x, a.y - b.y, a.z - b.z, max(dist3, 1e-6)))
            p_ba = float(ctx.engine.rssi(b, np.array([a.x]), np.array([a.y]), fi_a,
                                         rx_height=a.z - ctx.scene.floor_infos[fi_a].elevation)[0])
            g_ab = float(ctx.engine.antenna_gain(a, b.x - a.x, b.y - a.y, b.z - a.z, max(dist3, 1e-6)))
            p = min(p_ab + g_ba, p_ba + g_ab)
            snr = p - nf
            mcs, rate = phy.select_mcs(np.array([snr]), width, min(a.ss, b.ss), "be" if a.eht and b.eht else "ax")
            usable = snr >= min_snr
            links.append({"a": a.ap_name, "b": b.ap_name, "a_id": a.ap_id, "b_id": b.ap_id,
                          "distance_m": round(dist3, 1), "rssi": round(p, 1), "snr": round(snr, 1),
                          "mcs": int(mcs[0]), "phy_mbps": round(float(rate[0]), 1), "usable": bool(usable),
                          "ax": a.lx, "ay": a.ly, "bx": b.lx, "by": b.ly})
            if usable and rate[0] > 0:
                adj[a.ap_id].append((b.ap_id, float(rate[0])))
                adj[b.ap_id].append((a.ap_id, float(rate[0])))
    portals = [i for i, ap in aps.items() if ap.mesh_role == "portal"]
    paths = {}
    for ap_id, ap in aps.items():
        if ap.mesh_role != "point":
            continue
        # widest-path (max bottleneck) search with hop penalty
        best = {ap_id: (float("inf"), 0, [ap_id])}
        heap = [(-float("inf"), 0, ap_id, [ap_id])]
        found = None
        while heap:
            neg_bw, hops, node, path = heapq.heappop(heap)
            if -neg_bw < best[node][0]:
                continue
            if node in portals:
                found = (-neg_bw, hops, path)
                break
            for nxt, rate in adj.get(node, []):
                bw = min(-neg_bw, rate)
                if nxt not in best or bw > best[nxt][0]:
                    best[nxt] = (bw, hops + 1, path + [nxt])
                    heapq.heappush(heap, (-bw, hops + 1, nxt, path + [nxt]))
        if found:
            bw, hops, path = found
            eff = bw * s.mac_efficiency / max(1, hops)  # single-radio mesh halves per hop
            paths[ap.name] = {"hops": hops, "bottleneck_phy_mbps": round(bw, 1), "est_throughput_mbps": round(eff, 1),
                              "path": [aps[p].name for p in path]}
        else:
            paths[ap.name] = {"hops": None, "error": "no usable path to a portal"}
    return {"band": band, "links": links, "paths": paths, "portals": [aps[p].name for p in portals]}
