"""Per-floor, per-band simulation: radio grids → heatmap metrics and statistics."""
from __future__ import annotations

import math
from concurrent.futures import ThreadPoolExecutor

import numpy as np

from ..config import settings as app_settings
from ..rf import channels as chn
from ..rf import phy
from ..rf.geometry import points_in_polygon
from ..rf.library import ResolvedLibrary
from ..rf.propagation import Grid, PropagationEngine, RadioSource, Scene, db, lin, make_grid

METRICS = [
    "mlo_phy", "rssi", "snr", "sinr", "noise", "data_rate", "mcs", "cci", "aci", "coverage_count", "secondary",
    "channel", "serving", "requirements", "sticky", "floor_bleed",
    # capacity-derived (filled by capacity engine)
    "utilization", "client_density", "capacity", "retries", "packet_loss",
]


def link_rates(sources, best, sinr, client, margin):
    """Group observations by negotiated standard, width and stream count."""
    mcs = np.full(len(best), -1, dtype=np.int16)
    rate = np.zeros(len(best))
    modes = {}
    indices = []
    for radio in sources:
        standard = phy.negotiate(radio.eht, client.get("standard", "ax"))
        mode = (standard, min(radio.width, client.get("max_width", 160)),
                min(radio.ss, client.get("spatial_streams", 1)))
        indices.append(modes.setdefault(mode, len(modes)))
    served = np.asarray(indices, dtype=int)[best]
    for (standard, width, streams), index in modes.items():
        sel = served == index
        if sel.any():
            mcs[sel], rate[sel] = phy.select_mcs(sinr[sel], width, streams, standard, margin)
    return mcs, rate


class SimContext:
    """Shared, cached state for simulations over one project revision."""

    def __init__(self, project, lib: ResolvedLibrary | None = None, fidelity: str = "full"):
        self.project = project
        self.lib = lib or ResolvedLibrary(project)
        self.scene = Scene(project, self.lib)
        self.engine = PropagationEngine(self.scene)
        self.fidelity = fidelity
        self._grids: dict[tuple[str, float], Grid] = {}
        self._rssi: dict[tuple[str, str, float, str], np.ndarray] = {}
        self._floor_sims: dict[tuple[str, str, float], "FloorSimulation"] = {}

    def grid(self, floor_id: str, res: float | None = None) -> Grid:
        res = res or self.project.settings.grid_resolution_m
        key = (floor_id, res)
        if key not in self._grids:
            self._grids[key] = make_grid(self.scene.floor_by_id(floor_id), res)
        return self._grids[key]

    def radio_grid(self, src: RadioSource, grid: Grid) -> np.ndarray:
        key = (src.key, grid.floor_id, grid.res, self.fidelity)
        if key not in self._rssi:
            self._rssi[key] = self.engine.grid_rssi(src, grid, self.fidelity).astype(np.float32)
        return self._rssi[key]

    def radio_grids(self, sources: list[RadioSource], grid: Grid) -> np.ndarray:
        if not sources:
            return np.zeros((0, grid.nx * grid.ny), dtype=np.float32)
        seen: set[str] = set()
        missing: list[RadioSource] = []
        for s in sources:
            if s.key in seen or (s.key, grid.floor_id, grid.res, self.fidelity) in self._rssi:
                continue
            seen.add(s.key)
            missing.append(s)
        if len(missing) > 1 and app_settings.workers > 1:
            with ThreadPoolExecutor(max_workers=app_settings.workers) as ex:
                for s, arr in zip(missing, ex.map(lambda s: self.engine.grid_rssi(s, grid, self.fidelity), missing)):
                    self._rssi[(s.key, grid.floor_id, grid.res, self.fidelity)] = arr.astype(np.float32)
        return np.stack([self.radio_grid(s, grid) for s in sources])

    def floor_sim(self, floor_id: str, band: str, res: float | None = None) -> "FloorSimulation":
        res = res or self.project.settings.grid_resolution_m
        key = (floor_id, band, res)
        if key not in self._floor_sims:
            self._floor_sims[key] = FloorSimulation(self, floor_id, band, res)
        return self._floor_sims[key]

    def requirements(self) -> dict:
        return self.lib.requirements(self.project)


FOOTPRINT_RES = 0.5


def footprint_resolution(floor):
    # An imported campus may span many km. Keep the footprint raster
    # bounded independently of the RF sampling resolution.
    return max(FOOTPRINT_RES, math.sqrt(floor.width_m * floor.depth_m / 2_000_000),
               floor.width_m / 8192, floor.depth_m / 8192)


def building_footprint(floor) -> np.ndarray | None:
    """Raster (ny, nx) at FOOTPRINT_RES of cells enclosed by walls on all four sides.

    Walls (and solid obstacle edges) are rasterised; a cell is inside the building when
    there is a wall somewhere to its left, right, above and below. This drops the empty
    margins and notches of a floor plan without needing an outline to be drawn.
    Mirrored in frontend/src/engine/simulation.ts (buildingFootprint).
    """
    r = footprint_resolution(floor)
    nx = max(1, int(math.ceil(floor.width_m / r)))
    ny = max(1, int(math.ceil(floor.depth_m / r)))
    segs = [(w.points[i], w.points[i + 1]) for w in floor.walls for i in range(len(w.points) - 1)]
    for o in floor.obstacles:
        if o.mode == "edges" and len(o.polygon) >= 3:
            n = len(o.polygon)
            segs += [(o.polygon[i], o.polygon[(i + 1) % n]) for i in range(n)]
    if not segs:
        return None
    wall = np.zeros((ny, nx), dtype=bool)
    for a, b in segs:
        length = math.hypot(b[0] - a[0], b[1] - a[1])
        k = max(2, int(math.ceil(length / (r / 2))) + 1)
        t = np.linspace(0.0, 1.0, k)
        # clamp: walls drawn exactly on (or slightly beyond) the plan edge still close the building
        ix = np.clip(np.floor((a[0] + t * (b[0] - a[0])) / r).astype(int), 0, nx - 1)
        iy = np.clip(np.floor((a[1] + t * (b[1] - a[1])) / r).astype(int), 0, ny - 1)
        wall[iy, ix] = True
    left = np.maximum.accumulate(wall, axis=1)
    right = np.maximum.accumulate(wall[:, ::-1], axis=1)[:, ::-1]
    up = np.maximum.accumulate(wall, axis=0)
    down = np.maximum.accumulate(wall[::-1, :], axis=0)[::-1, :]
    return left & right & up & down


def _sample_raster(raster: np.ndarray, px, py, res) -> np.ndarray:
    ny, nx = raster.shape
    ix = np.floor(np.asarray(px) / res).astype(int)
    iy = np.floor(np.asarray(py) / res).astype(int)
    ok = (ix >= 0) & (ix < nx) & (iy >= 0) & (iy < ny)
    out = np.zeros(np.shape(px), dtype=bool)
    out[ok] = raster[iy[ok], ix[ok]]
    return out


def coverage_mask(floor, grid, exclude_no_ap: bool = False) -> np.ndarray:
    """Points that must meet the design requirement.

    * Coverage zones drawn → their union ("include" areas).
    * Otherwise → the building footprint (enclosed by walls) plus rooms; the whole floor
      when there are no walls.
    * Exclusion zones are always removed; No-AP zones too when ``exclude_no_ap``.
    """
    px, py = grid.px, grid.py
    cov = [z for z in floor.zones if z.kind == "coverage" and len(z.polygon) >= 3]
    if cov:
        mask = np.zeros(np.shape(px), dtype=bool)
        for z in cov:
            mask |= points_in_polygon(px, py, z.polygon)
    else:
        fp = building_footprint(floor)
        mask = _sample_raster(fp, px, py, footprint_resolution(floor)) if fp is not None else np.ones(np.shape(px), dtype=bool)
        for rm in floor.rooms:
            if len(rm.polygon) >= 3:
                mask |= points_in_polygon(px, py, rm.polygon)
    for z in floor.zones:
        if len(z.polygon) >= 3 and (z.kind == "exclusion" or (exclude_no_ap and z.kind == "no_ap")):
            mask &= ~points_in_polygon(px, py, z.polygon)
    return mask


class FloorSimulation:
    def __init__(self, ctx: SimContext, floor_id: str, band: str, res: float):
        self.ctx = ctx
        self.project = ctx.project
        self.floor = ctx.scene.floor_by_id(floor_id)
        self.floor_index = ctx.scene.floor_index[floor_id]
        self.band = band
        self.grid = ctx.grid(floor_id, res)
        s = self.project.settings
        self.sources = ctx.engine.relevant_sources(floor_id, band)
        self.P = ctx.radio_grids(self.sources, self.grid)  # (K, N) float32
        self.mask = coverage_mask(self.floor, self.grid)
        self.req = ctx.requirements()
        self.metrics: dict[str, np.ndarray] = {}
        self._compute(s)
        self.metrics["mlo_phy"] = np.zeros_like(self.metrics["data_rate"])

    # ------------------------------------------------------------------
    def _overlap_matrix(self) -> np.ndarray:
        K = len(self.sources)
        O = np.zeros((K, K))
        for j, a in enumerate(self.sources):
            for i, b in enumerate(self.sources):
                O[j, i] = chn.overlap_factor(a.center_mhz, a.width, b.center_mhz, b.width)
        return O

    def _compute(self, s) -> None:
        K = len(self.sources)
        N = self.grid.nx * self.grid.ny
        noise20 = s.noise_floor_20mhz
        m = self.metrics
        if K == 0:
            nf = chn.noise_dbm(noise20, self.band, 20)
            for k in METRICS:
                m[k] = np.full(N, np.nan, dtype=np.float32)
            m["rssi"][:] = -120
            m["noise"][:] = nf
            m["snr"][:] = -120 - nf
            m["sinr"][:] = m["snr"]
            m["data_rate"][:] = 0
            m["mcs"][:] = -1
            m["secondary"][:] = -120
            m["floor_bleed"][:] = -120
            m["sticky"][:] = 0
            m["utilization"][:] = 0
            m["client_density"][:] = 0
            m["capacity"][:] = 0
            m["retries"][:] = 100
            m["packet_loss"][:] = 100
            m["coverage_count"][:] = 0
            m["cci"][:] = 0
            m["aci"][:] = 0
            m["requirements"][:] = self.mask.astype(np.float32)
            self.best = np.zeros(N, dtype=np.int32)
            self.overlap = np.zeros((0, 0))
            self.same_primary = np.zeros((0, 0), dtype=bool)
            return
        P = self.P.astype(np.float64)
        best = np.argmax(P, axis=0)
        rssi = P[best, np.arange(N)]
        self.best = best
        widths = np.array([src.width for src in self.sources])
        primaries = np.array([src.channel for src in self.sources])
        noise_floor = np.array([chn.noise_dbm(noise20, self.band, w) for w in widths])[best]

        O = self._overlap_matrix()
        self.overlap = O
        same_primary = primaries[:, None] == primaries[None, :]
        self.same_primary = same_primary
        Lp = lin(P)
        Og = O[:, best]  # (K, N): overlap of each radio into the serving channel
        notself = np.ones((K, N), dtype=bool)
        notself[best, np.arange(N)] = False
        interf = (Lp * Og * notself).sum(axis=0) * s.interference_duty
        noise_total = db(lin(noise_floor) + interf)
        snr = rssi - noise_floor
        sinr = rssi - noise_total
        cca = s.cca_threshold_dbm
        sp = same_primary[:, best] | (Og > 0.5)
        cci = ((P >= cca) & sp & notself).sum(axis=0)
        with np.errstate(divide="ignore"):
            ovl_db = 10 * np.log10(np.maximum(Og, 1e-12))
        aci = ((P + ovl_db >= cca) & (Og > 0.01) & ~sp & notself).sum(axis=0)

        # per-AP second best (distinct APs)
        ap_ids = [src.ap_id for src in self.sources]
        uniq = {a: i for i, a in enumerate(dict.fromkeys(ap_ids))}
        if len(uniq) < K:
            per_ap = np.full((len(uniq), N), -300.0)
            for k, a in enumerate(ap_ids):
                per_ap[uniq[a]] = np.maximum(per_ap[uniq[a]], P[k])
        else:
            per_ap = P
        if per_ap.shape[0] >= 2:
            part = np.partition(per_ap, -2, axis=0)
            second = part[-2]
        else:
            second = np.full(N, -120.0)

        min_rssi = self.req["min_rssi"]
        cov_count = (per_ap >= min_rssi).sum(axis=0)

        ref = {"standard": s.reference_phy, "spatial_streams": 2, "max_width": 320}
        mcs, rate = link_rates(self.sources, best, sinr, ref, s.fade_margin_db)

        # requirement failures (bit flags packed into a float for transport)
        fail = np.zeros(N, dtype=np.int32)
        fail |= (rssi < min_rssi).astype(np.int32) * 1
        fail |= (snr < self.req["min_snr"]).astype(np.int32) * 2
        if self.req.get("secondary_rssi") is not None:
            fail |= (second < self.req["secondary_rssi"]).astype(np.int32) * 4
        fail |= (cci > self.req.get("max_cci", 99)).astype(np.int32) * 8
        fail |= (rate < self.req.get("min_rate_mbps", 0)).astype(np.int32) * 16
        fail = np.where(self.mask, fail, 0)

        # Sticky-client zone: a client arriving from the adjacent cell (the second-best
        # AP) is still above a typical roam trigger (-75 dBm), so it does not roam, yet
        # sits below the design requirement while the best AP is >= 10 dB stronger.
        sticky_trigger = -75.0
        sticky = (second >= sticky_trigger) & (second < min_rssi - 3.0) & (rssi >= min_rssi) & (rssi - second >= 10.0)

        other_floor = np.array([src.floor_index != self.floor_index for src in self.sources])
        bleed = P[other_floor].max(axis=0) if other_floor.any() else np.full(N, -120.0)

        m["rssi"] = rssi.astype(np.float32)
        m["snr"] = snr.astype(np.float32)
        m["sinr"] = sinr.astype(np.float32)
        m["noise"] = noise_total.astype(np.float32)
        m["data_rate"] = rate.astype(np.float32)
        m["mcs"] = mcs.astype(np.float32)
        m["cci"] = cci.astype(np.float32)
        m["aci"] = aci.astype(np.float32)
        m["coverage_count"] = cov_count.astype(np.float32)
        m["secondary"] = second.astype(np.float32)
        m["channel"] = primaries[best].astype(np.float32)
        m["serving"] = best.astype(np.float32)
        m["requirements"] = fail.astype(np.float32)
        m["sticky"] = sticky.astype(np.float32)
        m["floor_bleed"] = bleed.astype(np.float32)
        # Defaults for capacity-derived metrics (no rooms → only beacon overhead)
        overhead = s_overhead(self.band, self.project.wlan.ssid_count)
        util = np.full(N, overhead)
        m["utilization"] = (util * 100).astype(np.float32)
        m["client_density"] = np.zeros(N, dtype=np.float32)
        m["capacity"] = (rate * s.mac_efficiency * (1 - util)).astype(np.float32)
        per = phy.link_per(sinr, mcs)
        retry = phy.retry_probability(per, cci, 0)
        m["retries"] = (retry * 100).astype(np.float32)
        m["packet_loss"] = (phy.packet_loss(retry) * 100).astype(np.float32)
        self._per = per

    # ------------------------------------------------------------------
    def apply_capacity(self, util_by_radio: np.ndarray, clients_by_radio: np.ndarray, active_by_radio: np.ndarray):
        if not self.sources:
            return
        s = self.project.settings
        best = self.best
        util = np.clip(util_by_radio[best], 0, 1.5)
        m = self.metrics
        m["utilization"] = (util * 100).astype(np.float32)
        m["client_density"] = clients_by_radio[best].astype(np.float32)
        m["capacity"] = (m["data_rate"] * s.mac_efficiency * np.maximum(0.02, 1 - np.minimum(util, 1))).astype(np.float32)
        retry = phy.retry_probability(self._per, m["cci"], active_by_radio[best])
        m["retries"] = (retry * 100).astype(np.float32)
        m["packet_loss"] = (phy.packet_loss(retry) * 100).astype(np.float32)

    # ------------------------------------------------------------------
    def stats(self) -> dict:
        m = self.metrics
        mask = self.mask
        n = int(mask.sum())
        cell_area = self.grid.res ** 2
        if n == 0:
            return {"area_m2": 0}
        rssi = m["rssi"][mask]
        snr = m["snr"][mask]
        req = self.req
        fail = m["requirements"][mask].astype(np.int32)
        out = {
            "band": self.band,
            "area_m2": round(n * cell_area, 1),
            "ap_radios": len([s for s in self.sources if s.floor_index == self.floor_index]),
            "coverage_pct": round(float((rssi >= req["min_rssi"]).mean() * 100), 2),
            "snr_ok_pct": round(float((snr >= req["min_snr"]).mean() * 100), 2),
            "requirements_pct": round(float((fail == 0).mean() * 100), 2),
            "uncovered_pct": round(float((rssi < req["min_rssi"]).mean() * 100), 2),
            "avg_rssi": round(float(np.mean(rssi)), 1),
            "avg_snr": round(float(np.mean(snr)), 1),
            "p5_rssi": round(float(np.percentile(rssi, 5)), 1),
            "avg_data_rate": round(float(np.mean(m["data_rate"][mask])), 1),
            "avg_capacity": round(float(np.mean(m["capacity"][mask])), 1),
            "avg_cci": round(float(np.mean(m["cci"][mask])), 2),
            "max_cci": int(np.max(m["cci"][mask])),
            "secondary_pct": round(float((m["secondary"][mask] >= (req["secondary_rssi"] if req.get("secondary_rssi") is not None else req["min_rssi"])).mean() * 100), 2),
            "overcoverage_pct": round(float((m["coverage_count"][mask] >= 4).mean() * 100), 2),
            "avg_utilization": round(float(np.mean(m["utilization"][mask])), 1),
            "avg_retries": round(float(np.mean(m["retries"][mask])), 1),
            "sticky_pct": round(float(np.mean(m["sticky"][mask]) * 100), 2),
            "failures": {
                "rssi": round(float(((fail & 1) > 0).mean() * 100), 2),
                "snr": round(float(((fail & 2) > 0).mean() * 100), 2),
                "secondary": round(float(((fail & 4) > 0).mean() * 100), 2),
                "cci": round(float(((fail & 8) > 0).mean() * 100), 2),
                "rate": round(float(((fail & 16) > 0).mean() * 100), 2),
            },
        }
        hist_edges = [-120, -80, -75, -70, -67, -65, -62, -60, -50, 0]
        h, _ = np.histogram(rssi, bins=hist_edges)
        out["rssi_histogram"] = [{"from": hist_edges[i], "to": hist_edges[i + 1], "pct": round(float(h[i] / n * 100), 2)}
                                 for i in range(len(h))]
        return out

    def metric_grid(self, name: str) -> np.ndarray:
        if name == "mlo_phy" and self.band in ("5", "6") and self.sources and self.project.settings.reference_phy == "be":
            other = self.ctx.floor_sim(self.floor.id, "5" if self.band == "6" else "6", self.grid.res)
            if other.sources:
                a = np.array([r.ap_id if r.eht else "" for r in self.sources])[self.best]
                b = np.array([r.ap_id if r.eht else "" for r in other.sources])[other.best]
                x, y = self.metrics["data_rate"], other.metrics["data_rate"]
                self.metrics[name] = np.where((a != "") & (a == b) & (x > 0) & (y > 0), x+y, 0)
        return self.metrics[name].reshape(self.grid.shape)


def s_overhead(band: str, ssid_count: int) -> float:
    per_ssid = 0.03 if band == "2.4" else 0.005
    return min(0.6, per_ssid * max(1, ssid_count))


def radio_summary(src: RadioSource) -> dict:
    return {"key": src.key, "ap_id": src.ap_id, "ap_name": src.ap_name, "model_id": src.model_id, "slot": src.slot,
            "band": src.band, "channel": src.channel, "width": src.width, "tx_dbm": round(src.tx_dbm, 1),
            "eirp_dbm": round(src.eirp_dbm, 1), "floor_id": src.floor_id, "x": src.lx, "y": src.ly}


def mean_or(a, default=0.0):
    return float(np.mean(a)) if np.size(a) else default

