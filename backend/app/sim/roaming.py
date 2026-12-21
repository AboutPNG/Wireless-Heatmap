"""Roaming analyser: walks a client along a path and simulates roaming decisions.

Model
-----
* Signal along the path is computed exactly (not gridded) every ``step_m``.
* Client-driven roam: when the current AP drops below the client's roam trigger
  and a candidate is at least ``roam_delta`` dB stronger.
* 802.11v (BSS Transition Management, Aruba ClientMatch-style): when the current
  AP is below the network steering threshold and a candidate is >= 10 dB stronger,
  the network asks the client to move earlier.
* 802.11k: neighbour reports shrink the scan to the neighbour channels.
* 802.11r (FT) / OKC: shorten re-authentication on 802.1X networks.

Roam (hand-off) time = re-association + authentication; scan time is reported
separately because modern clients scan in the background before roaming.
"""
from __future__ import annotations

import math

import numpy as np

from ..rf import channels as chn
from .simulation import SimContext

DWELL_ACTIVE_MS = 20.0
DWELL_PASSIVE_MS = 110.0
REASSOC_MS = 5.0


def _sample_path(points, step):
    pts = np.asarray(points, dtype=float)
    if len(pts) == 0:
        return np.zeros((0, 2), dtype=float), np.zeros(0, dtype=float)
    out = [pts[0]]
    dist = [0.0]
    for a, b in zip(pts[:-1], pts[1:]):
        seg = float(np.hypot(*(b - a)))
        n = max(1, int(math.ceil(seg / step)))
        for i in range(1, n + 1):
            out.append(a + (b - a) * i / n)
            dist.append(dist[-1] + seg / n)
    return np.asarray(out), np.asarray(dist)


def _auth_ms(wlan, use_r: bool, client: dict) -> float:
    if wlan.security in ("open",):
        return 2.0
    if wlan.security in ("psk", "sae"):
        return 12.0 if not (use_r and client["supports_11r"]) else 8.0
    # 802.1X
    if use_r and client["supports_11r"]:
        return 10.0
    if wlan.okc:
        return 25.0
    return 4 * wlan.radius_rtt_ms + 80.0


def _scan_ms(n_channels: int, passive_channels: int) -> float:
    return (n_channels - passive_channels) * DWELL_ACTIVE_MS + passive_channels * DWELL_PASSIVE_MS


def simulate_walk(ctx: SimContext, floor_id: str, points, client_type: str, features: dict, step_m: float = 0.5,
                  min_rssi: float | None = None, _precomputed: tuple | None = None) -> dict:
    wlan = ctx.project.wlan
    client = ctx.lib.client(client_type)
    req = ctx.requirements()
    min_rssi = req["min_rssi"] if min_rssi is None else min_rssi
    gain = client.get("antenna_gain_dbi", 0.0)
    if _precomputed is not None:
        samples, dist, bands, sources, P = _precomputed
    else:
        samples, dist = _sample_path(points, step_m)
        if len(samples) == 0:
            return {"error": "empty path"}
        bands = [b for b in ("6", "5", "2.4") if b in client["bands"]]
        sources = []
        for b in bands:
            sources += ctx.engine.relevant_sources(floor_id, b)
        if not sources:
            return {"error": "no radios on supported bands"}
        fi = ctx.scene.floor_index[floor_id]
        info = ctx.scene.floor_infos[fi]
        P = np.stack([ctx.engine.rssi(s, samples[:, 0] + info.ox, samples[:, 1] + info.oy, fi,
                                      rx_height=client.get("height_m")) for s in sources]) + gain
    # band preference: penalise lower bands so the client prefers 6/5 GHz at similar signal
    pref = np.array([{"6": 0.0, "5": -3.0, "2.4": -10.0}[s.band] for s in sources])[:, None]
    use_k = features.get("11k", wlan.dot11k) and client["supports_11k"]
    use_v = features.get("11v", wlan.dot11v) and client["supports_11v"]
    use_r = features.get("11r", wlan.dot11r) and client["supports_11r"]
    trigger = client["roam_threshold_dbm"]
    delta = client["roam_delta_db"]
    steer = wlan.network_steer_threshold_dbm

    domain_id = ctx.project.regulatory_domain
    dom = chn.domain(domain_id)
    full_scan_channels = {
        "2.4": len(chn.domain_channels(domain_id, "2.4")),
        "5": len(chn.domain_channels(domain_id, "5")),
        "6": len([c for c in chn.domain_channels(domain_id, "6") if c in chn.PSC_6GHZ]),
    }
    full_dfs_channels = len(dom.get("dfs", []))

    cur = int(np.argmax(P[:, 0] + pref[:, 0]))
    events = []
    rssi_trace = []
    below = 0.0
    sticky = 0.0
    last_roam_at = -1e9
    history = [cur]
    for i in range(len(samples)):
        p = P[:, i]
        rc = p[cur]
        best = int(np.argmax(p + pref[:, 0]))
        reason = None
        if best != cur:
            if rc < trigger and p[best] >= rc + delta:
                reason = "client"
            elif use_v and rc < steer and p[best] >= rc + 10.0:
                reason = "11v"
        if reason and dist[i] - last_roam_at >= 1.0:
            neigh = [j for j in range(len(sources)) if p[j] >= -80.0 and j != cur]
            if use_k:
                chan_set = {(sources[j].band, sources[j].channel) for j in neigh}
                chans = len(chan_set) or 1
                dfs = sum(1 for b_, c_ in chan_set if chn.is_dfs(domain_id, b_, c_, 20))
            else:
                chans = sum(full_scan_channels[b] for b in bands)
                dfs = full_dfs_channels if "5" in bands else 0
            scan = _scan_ms(chans, min(dfs, chans))
            handoff = REASSOC_MS + _auth_ms(wlan, use_r, client)
            ping_pong = len(history) >= 2 and history[-2] == best and dist[i] - last_roam_at < 5.0
            events.append({"at_m": round(float(dist[i]), 1), "x": round(float(samples[i, 0]), 2),
                           "y": round(float(samples[i, 1]), 2), "from": sources[cur].ap_name,
                           "from_band": sources[cur].band, "to": sources[best].ap_name, "to_band": sources[best].band,
                           "rssi_before": round(float(rc), 1), "rssi_after": round(float(p[best]), 1),
                           "trigger": reason, "scan_ms": round(scan, 1), "handoff_ms": round(handoff, 1),
                           "ping_pong": bool(ping_pong)})
            cur = best
            history.append(best)
            last_roam_at = dist[i]
            rc = p[cur]
        rssi_trace.append(round(float(rc), 1))
        seg = float(dist[i] - dist[i - 1]) if i else 0.0
        if rc < min_rssi:
            below += seg
            if p.max() >= min_rssi:
                sticky += seg
    total = float(dist[-1]) if len(dist) else 0.0
    handoffs = [e["handoff_ms"] for e in events]
    return {
        "client": client["id"],
        "features": {"11k": bool(use_k), "11v": bool(use_v), "11r": bool(use_r)},
        "length_m": round(total, 1),
        "samples": [{"d": round(float(d), 1), "x": round(float(x), 2), "y": round(float(y), 2), "rssi": r}
                    for d, (x, y), r in zip(dist, samples, rssi_trace)],
        "best_rssi": [round(float(v), 1) for v in P.max(axis=0)],
        "events": events,
        "roam_count": len(events),
        "ping_pong_count": sum(1 for e in events if e["ping_pong"]),
        "avg_handoff_ms": round(float(np.mean(handoffs)), 1) if handoffs else 0.0,
        "max_handoff_ms": round(float(np.max(handoffs)), 1) if handoffs else 0.0,
        "below_requirement_m": round(below, 1),
        "below_requirement_pct": round(below / total * 100, 1) if total else 0.0,
        "sticky_m": round(sticky, 1),
        "voice_ready": bool((not handoffs or max(handoffs) <= 50.0) and below / max(total, 1e-9) < 0.05),
    }


def roaming_analysis(ctx: SimContext, floor_id: str, points, client_type: str, step_m: float = 0.5) -> dict:
    """Runs the walk with each fast-roaming feature to measure its effectiveness."""
    client = ctx.lib.client(client_type)
    samples, dist = _sample_path(points, step_m)
    if len(samples) == 0:
        return {"error": "empty path"}
    bands = [b for b in ("6", "5", "2.4") if b in client["bands"]]
    sources = []
    for b in bands:
        sources += ctx.engine.relevant_sources(floor_id, b)
    if not sources:
        return {"error": "no radios on supported bands"}
    fi = ctx.scene.floor_index[floor_id]
    info = ctx.scene.floor_infos[fi]
    gain = client.get("antenna_gain_dbi", 0.0)
    P = np.stack([ctx.engine.rssi(s, samples[:, 0] + info.ox, samples[:, 1] + info.oy, fi,
                                  rx_height=client.get("height_m")) for s in sources]) + gain
    precomputed = (samples, dist, bands, sources, P)
    scenarios = {
        "baseline": {"11k": False, "11v": False, "11r": False},
        "11k": {"11k": True, "11v": False, "11r": False},
        "11v": {"11k": False, "11v": True, "11r": False},
        "11r": {"11k": False, "11v": False, "11r": True},
        "all": {"11k": True, "11v": True, "11r": True},
    }
    runs = {k: simulate_walk(ctx, floor_id, points, client_type, f, step_m=step_m, _precomputed=precomputed)
            for k, f in scenarios.items()}
    base = runs["baseline"]

    def avg_scan(r):
        return float(np.mean([e["scan_ms"] for e in r["events"]])) if r["events"] else 0.0

    def improvement(a, b):
        return round((a - b) / a * 100, 1) if a > 0 else 0.0

    eff = {
        "11k": {"metric": "scan time per roam (ms)", "baseline": round(avg_scan(base), 1),
                "with": round(avg_scan(runs["11k"]), 1),
                "improvement_pct": improvement(avg_scan(base), avg_scan(runs["11k"]))},
        "11r": {"metric": "hand-off time per roam (ms)", "baseline": base["avg_handoff_ms"],
                "with": runs["11r"]["avg_handoff_ms"],
                "improvement_pct": improvement(base["avg_handoff_ms"], runs["11r"]["avg_handoff_ms"])},
        "11v": {"metric": "distance below requirement while sticky (m)", "baseline": base["sticky_m"],
                "with": runs["11v"]["sticky_m"],
                "improvement_pct": improvement(base["sticky_m"], runs["11v"]["sticky_m"])},
    }
    return {"runs": runs, "effectiveness": eff, "recommended": runs["all"]}
