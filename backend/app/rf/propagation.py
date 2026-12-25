"""Hybrid indoor RF propagation engine.

Implements (see docs/rf-engine.md for the full derivation):

* Distance term – dual-slope log-distance (``hybrid``/``log_distance``), free
  space (``cost231`` multi-wall model) or ITU-R P.1238 (``itu``).
* Material attenuation – per-band wall losses with optional incidence-angle
  dependence, partial-height walls, multi-layer walls, polygon obstacles
  (edge mode) and attenuation volumes (dB/m, e.g. shelving or crowds).
* Floors – slab losses with COST-231 non-linear multi-floor aggregation and
  atrium/stairwell openings.
* Ray-tracing approximation – first-order specular reflections (image method)
  off the strongest nearby reflectors and corner diffraction (dominant-path
  model).  Multipath components are combined as an incoherent power sum.
* Antenna – 3-D gain from separable azimuth/elevation patterns.

The TypeScript engine (frontend/src/engine/propagation.ts) mirrors this module;
``tests/test_parity_fixture.py`` and the frontend parity test keep them aligned.
"""
from __future__ import annotations

import hashlib
import json
import math
import threading
from dataclasses import dataclass, field

import numpy as np

from . import channels as chn
from .geometry import points_in_polygon, polygon_edges, polyline_segments
from .library import ResolvedLibrary

COST231_B = 0.46
MIN_DIST_M = 1.0
MAX_ATT_DB = 40.0
_AZ_AXIS = np.arange(361, dtype=np.float64)
_EL_AXIS = np.arange(181, dtype=np.float64)
CHUNK_ELEMS = 1_500_000


def lin(dbm):
    return np.power(10.0, np.asarray(dbm, dtype=np.float64) / 10.0)


def db(x):
    with np.errstate(divide="ignore"):
        return 10.0 * np.log10(np.maximum(np.asarray(x, dtype=np.float64), 1e-30))


# ---------------------------------------------------------------------------
# Scene construction
# ---------------------------------------------------------------------------
@dataclass
class WallSet:
    ax: np.ndarray
    ay: np.ndarray
    bx: np.ndarray
    by: np.ndarray
    zlo: np.ndarray
    zhi: np.ndarray
    loss: dict  # band -> (W,)
    refl: np.ndarray
    floor: np.ndarray

    @property
    def n(self) -> int:
        return int(self.ax.shape[0])

    def subset(self, mask: np.ndarray) -> "WallSet":
        return WallSet(self.ax[mask], self.ay[mask], self.bx[mask], self.by[mask], self.zlo[mask], self.zhi[mask],
                       {b: v[mask] for b, v in self.loss.items()}, self.refl[mask], self.floor[mask])


@dataclass
class VolumeZone:
    floor: int
    poly: np.ndarray  # world coords
    edges: np.ndarray  # (E, 4)
    zlo: float
    zhi: float
    loss_per_m: dict


@dataclass
class FloorInfo:
    index: int
    id: str
    elevation: float
    height: float
    ox: float
    oy: float
    slab_loss: dict
    openings: list  # list of world-coordinate polygons


@dataclass
class RadioSource:
    key: str
    ap_id: str
    ap_name: str
    model_id: str
    slot: int
    band: str
    channel: int
    width: int
    center_mhz: float
    floor_index: int
    floor_id: str
    x: float
    y: float
    z: float
    lx: float
    ly: float
    tx_dbm: float
    eirp_dbm: float
    gain_peak: float
    pattern_h: np.ndarray
    pattern_v: np.ndarray
    azimuth: float
    downtilt: float
    ss: int
    enabled: bool
    eht: bool = False
    hemisphere: np.ndarray | None = None


@dataclass
class Grid:
    floor_id: str
    res: float
    nx: int
    ny: int
    xs: np.ndarray  # floor-local cell centres
    ys: np.ndarray
    px: np.ndarray = field(repr=False)  # flattened floor-local
    py: np.ndarray = field(repr=False)

    @property
    def shape(self) -> tuple[int, int]:
        return (self.ny, self.nx)


def make_grid(floor, res: float) -> Grid:
    nx = max(1, int(math.ceil(floor.width_m / res)))
    ny = max(1, int(math.ceil(floor.depth_m / res)))
    xs = (np.arange(nx) + 0.5) * res
    ys = (np.arange(ny) + 0.5) * res
    gx, gy = np.meshgrid(xs, ys)
    return Grid(floor.id, res, nx, ny, xs, ys, gx.ravel(), gy.ravel())


class Scene:
    """Flattened, world-coordinate representation of a project for the engine."""

    def __init__(self, project, lib: ResolvedLibrary | None = None):
        self.project = project
        self.lib = lib or ResolvedLibrary(project)
        self.settings = project.settings
        self.floors_sorted = sorted(project.floors, key=lambda f: (f.elevation_m, f.level))
        self.floor_index = {f.id: i for i, f in enumerate(self.floors_sorted)}
        self.floor_infos: list[FloorInfo] = []
        bands = ("2.4", "5", "6")
        ax, ay, bx, by, zlo, zhi, refl, fl = [], [], [], [], [], [], [], []
        loss = {b: [] for b in bands}
        self.volumes: list[VolumeZone] = []
        self.corners: dict[int, np.ndarray] = {}

        for i, f in enumerate(self.floors_sorted):
            ox, oy = f.offset_x_m, f.offset_y_m
            slab = {b: self.lib.material_loss(f.slab_material_id, b) for b in bands}
            self.floor_infos.append(FloorInfo(i, f.id, f.elevation_m, f.floor_height_m, ox, oy, slab,
                                              [np.asarray(o.polygon, dtype=np.float64) + [ox, oy]
                                               for o in f.openings if len(o.polygon) >= 3]))
            corner_pts = []

            def add(seg, mats, bottom, top):
                x1, y1, x2, y2 = seg
                if abs(x1 - x2) < 1e-9 and abs(y1 - y2) < 1e-9:
                    return
                ax.append(x1 + ox); ay.append(y1 + oy); bx.append(x2 + ox); by.append(y2 + oy)
                z0 = f.elevation_m + bottom
                z1 = f.elevation_m + (top if top is not None else f.floor_height_m)
                zlo.append(min(z0, z1))
                zhi.append(max(z0, z1))
                for b in bands:
                    loss[b].append(sum(self.lib.material_loss(m, b) for m in mats))
                refl.append(min(self.lib.material(m)["reflection_loss_db"] for m in mats))
                fl.append(i)
                corner_pts.extend([(x1 + ox, y1 + oy), (x2 + ox, y2 + oy)])

            for w in f.walls:
                mats = [w.material_id] + list(w.layers)
                for seg in polyline_segments(w.points):
                    add(seg, mats, w.bottom_m, w.top_m)
            for o in f.obstacles:
                if len(o.polygon) < 3:
                    continue
                mat = self.lib.material(o.material_id)
                if o.mode == "volume" or mat.get("per_meter"):
                    poly = np.asarray(o.polygon, dtype=np.float64) + [ox, oy]
                    oz0 = f.elevation_m + o.bottom_m
                    oz1 = f.elevation_m + (o.top_m if o.top_m is not None else f.floor_height_m)
                    self.volumes.append(VolumeZone(
                        i, poly, np.asarray(polygon_edges(poly.tolist()), dtype=np.float64),
                        min(oz0, oz1), max(oz0, oz1),
                        {b: self.lib.material_loss(o.material_id, b) for b in bands}))
                else:
                    for seg in polygon_edges(o.polygon):
                        add(seg, [o.material_id], o.bottom_m, o.top_m)
            if corner_pts:
                c = np.unique(np.round(np.asarray(corner_pts), 2), axis=0)
                self.corners[i] = c
            else:
                self.corners[i] = np.zeros((0, 2))

        def arr(v, dtype=np.float64):
            return np.asarray(v, dtype=dtype)

        self.walls = WallSet(arr(ax), arr(ay), arr(bx), arr(by), arr(zlo), arr(zhi),
                             {b: arr(loss[b]) for b in bands}, arr(refl), arr(fl, np.int32))
        self._wall_cache: dict[tuple, WallSet] = {}
        self._wall_lock = threading.Lock()
        env = self.lib.env(self.settings.environment)
        self.n1 = self.settings.n1 if self.settings.n1 is not None else env["n1"]
        self.n2 = self.settings.n2 if self.settings.n2 is not None else env["n2"]
        self.bp = self.settings.breakpoint_m if self.settings.breakpoint_m is not None else env["breakpoint_m"]
        self.itu_env = env.get("itu", "office")

    # -- helpers -------------------------------------------------------------
    def floor_by_id(self, floor_id: str):
        return self.floors_sorted[self.floor_index[floor_id]]

    def walls_on(self, floor_indices: tuple[int, ...]) -> WallSet:
        key = tuple(sorted(set(floor_indices)))
        with self._wall_lock:
            if key not in self._wall_cache:
                self._wall_cache[key] = self.walls.subset(np.isin(self.walls.floor, key))
            return self._wall_cache[key]

    def rx_z(self, floor_index: int, height: float | None = None) -> float:
        return self.floor_infos[floor_index].elevation + (self.settings.rx_height_m if height is None else height)

    def radio_sources(self, band: str | None = None, floor_ids=None, include_disabled=False) -> list[RadioSource]:
        out = []
        domain = self.project.regulatory_domain
        for f in self.floors_sorted:
            if floor_ids is not None and f.id not in floor_ids:
                continue
            fi = self.floor_index[f.id]
            info = self.floor_infos[fi]
            for ap in f.aps:
                try:
                    model = self.lib.model(ap.model_id)
                except KeyError:
                    continue
                for r in ap.radios:
                    if band is not None and r.band != band:
                        continue
                    if not include_disabled and (not r.enabled or r.mode != "access"):
                        continue
                    gain = self.lib.gain_dbi(ap.model_id, r.band)
                    eirp_cap = chn.max_eirp_dbm(domain, r.band, r.channel, r.width)
                    tx = min(r.tx_power_dbm, float(model["max_tx_dbm"].get(r.band, 20.0)), eirp_cap - gain)
                    h, v = self.lib.pattern(ap.model_id, r.band)
                    sig = json.dumps([ap.model_id, ap.x, ap.y, ap.mount_height_m, ap.azimuth_deg, ap.downtilt_deg,
                                      r.band, r.channel, r.width, tx, gain, f.id, info.ox, info.oy, info.elevation,
                                      hashlib.md5(h.tobytes() + v.tobytes()).hexdigest()[:8]])
                    out.append(RadioSource(
                        key=hashlib.sha1(sig.encode()).hexdigest()[:16], ap_id=ap.id, ap_name=ap.name,
                        model_id=ap.model_id, slot=r.slot, band=r.band, channel=r.channel, width=r.width,
                        center_mhz=chn.radio_center_mhz(r.band, r.channel, r.width), floor_index=fi, floor_id=f.id,
                        x=ap.x + info.ox, y=ap.y + info.oy, z=info.elevation + ap.mount_height_m, lx=ap.x, ly=ap.y,
                        tx_dbm=tx, eirp_dbm=tx + gain, gain_peak=gain, pattern_h=h, pattern_v=v,
                        azimuth=ap.azimuth_deg, downtilt=ap.downtilt_deg,
                        ss=self.lib.radio_ss(ap.model_id, r.slot, r.band), enabled=r.enabled,
                        eht=model.get("standard") == "be", hemisphere=self.lib.hemisphere(ap.model_id, r.band)))
        return out


# ---------------------------------------------------------------------------
# Engine
# ---------------------------------------------------------------------------
class PropagationEngine:
    def __init__(self, scene: Scene):
        self.scene = scene
        self.s = scene.settings

    # ---------------------------------------------------------------- terms
    def distance_loss(self, d3, f_mhz: float, band: str):
        d = np.maximum(np.asarray(d3, dtype=np.float64), MIN_DIST_M)
        model = self.s.model
        if model == "itu":
            itu = self.scene.lib.raw["itu_p1238"]
            n_coef = itu["N"][band][self.scene.itu_env]
            return 20 * math.log10(f_mhz) + n_coef * np.log10(d) - 28.0
        fspl1 = 20 * math.log10(f_mhz) - 27.55
        if model == "cost231":
            return fspl1 + 20 * np.log10(d)
        n1, n2, bp = self.scene.n1, self.scene.n2, max(self.scene.bp, MIN_DIST_M)
        return fspl1 + np.where(d <= bp, 10 * n1 * np.log10(d), 10 * n1 * math.log10(bp) + 10 * n2 * np.log10(d / bp))

    def wall_loss(self, sx, sy, sz, px, py, pz, walls: WallSet, band: str, t_min=1e-6, exclude: int | None = None):
        """Total attenuation of walls crossed by segments S->P (S scalar or per-point arrays)."""
        n = np.size(px)
        out = np.zeros(n)
        if walls.n == 0 or n == 0 or self.s.model == "itu":
            return out
        loss = walls.loss[band]
        if exclude is not None:
            loss = loss.copy()
            loss[exclude] = 0.0
        ex = (walls.bx - walls.ax)[None, :]
        ey = (walls.by - walls.ay)[None, :]
        elen = np.hypot(ex, ey)
        zlo, zhi = walls.zlo[None, :], walls.zhi[None, :]
        L = loss[None, :]
        sx_a, sy_a, sz_a = (np.broadcast_to(np.asarray(v, dtype=np.float64), (n,)) for v in (sx, sy, sz))
        px, py = np.asarray(px, dtype=np.float64), np.asarray(py, dtype=np.float64)
        pz = np.broadcast_to(np.asarray(pz, dtype=np.float64), (n,))
        tmin_a = np.broadcast_to(np.asarray(t_min, dtype=np.float64), (n,))
        chunk = max(1, CHUNK_ELEMS // walls.n)
        angle = self.s.angle_dependent_wall_loss
        for s in range(0, n, chunk):
            e = min(n, s + chunk)
            sxc, syc, szc = sx_a[s:e, None], sy_a[s:e, None], sz_a[s:e, None]
            dx = px[s:e, None] - sxc
            dy = py[s:e, None] - syc
            fx = walls.ax[None, :] - sxc
            fy = walls.ay[None, :] - syc
            denom = dx * ey - dy * ex
            ok = np.abs(denom) > 1e-12
            sd = np.where(ok, denom, 1.0)
            t = (fx * ey - fy * ex) / sd
            u = (fx * dy - fy * dx) / sd
            hit = ok & (t > tmin_a[s:e, None]) & (t < 1 - 1e-6) & (u >= 0) & (u < 1)
            z = szc + t * (pz[s:e, None] - szc)
            hit &= (z >= zlo - 1e-6) & (z <= zhi + 1e-6)
            if angle:
                ri, wi = np.nonzero(hit)
                if ri.size:
                    ray_len = np.hypot(dx[ri, 0], dy[ri, 0])
                    cosi = np.abs(denom[ri, wi]) / np.maximum(ray_len * elen[0, wi], 1e-12)
                    af = np.minimum(1.0 / np.maximum(cosi, 0.2), 3.0)
                    np.add.at(out[s:e], ri, L[0, wi] * (0.5 + 0.5 * af))
            else:
                out[s:e] = np.where(hit, L, 0.0).sum(axis=1)
        return out

    def volume_loss(self, sx, sy, sz, px, py, pz, d3, floor_indices, band: str):
        n = np.size(px)
        out = np.zeros(n)
        if self.s.model == "itu" or n == 0:
            return out
        dz = pz - sz
        for vz in self.scene.volumes:
            if vz.floor not in floor_indices:
                continue
            if abs(dz) < 1e-9:
                if sz < vz.zlo - 1e-6 or sz > vz.zhi + 1e-6:
                    continue
                t_lo, t_hi = 0.0, 1.0
            else:
                ta = (vz.zlo - sz) / dz
                tb = (vz.zhi - sz) / dz
                t_lo = max(0.0, min(ta, tb))
                t_hi = min(1.0, max(ta, tb))
                if t_lo >= t_hi:
                    continue
            per_m = vz.loss_per_m[band]
            e = vz.edges
            ex = (e[:, 2] - e[:, 0])[None, :]
            ey = (e[:, 3] - e[:, 1])[None, :]
            dx = (px - sx)[:, None]
            dy = (py - sy)[:, None]
            fx = (e[:, 0] - sx)[None, :]
            fy = (e[:, 1] - sy)[None, :]
            denom = dx * ey - dy * ex
            ok = np.abs(denom) > 1e-12
            sd = np.where(ok, denom, 1.0)
            t = (fx * ey - fy * ex) / sd
            u = (fx * dy - fy * dx) / sd
            hit = ok & (t > 0) & (t < 1) & (u >= 0) & (u < 1)
            ts = np.sort(np.where(hit, t, np.inf), axis=1)
            start_in = bool(points_in_polygon(np.array([sx]), np.array([sy]), vz.poly)[0])
            bounds = np.concatenate([np.zeros((n, 1)), ts, np.ones((n, 1))], axis=1)
            bounds = np.minimum(bounds, 1.0)
            a = np.maximum(bounds[:, :-1], t_lo)
            b = np.minimum(bounds[:, 1:], t_hi)
            seg = np.maximum(b - a, 0.0)
            k = np.arange(seg.shape[1])[None, :]
            state = ((k % 2) == 0) == start_in
            frac = np.where(state, seg, 0.0).sum(axis=1)
            out += per_m * frac * np.asarray(d3)
        return out

    def floor_loss(self, src: RadioSource, rx_floor: int, px, py, pz: float, band: str):
        n = np.size(px)
        if rx_floor == src.floor_index:
            return np.zeros(n)
        lo, hi = sorted((src.floor_index, rx_floor))
        total = np.zeros(n)
        count = np.zeros(n)
        for k in range(lo + 1, hi + 1):
            info = self.scene.floor_infos[k]
            denom = pz - src.z
            t = min(1.0, max(0.0, (info.elevation - src.z) / denom)) if abs(denom) > 1e-9 else 0.5
            ix = src.x + t * (px - src.x)
            iy = src.y + t * (py - src.y)
            blocked = np.ones(n, dtype=bool)
            for op in info.openings:
                blocked &= ~points_in_polygon(ix, iy, op)
            total += np.where(blocked, info.slab_loss[band], 0.0)
            count += blocked
        model = self.s.model
        if model == "itu":
            itu = self.scene.lib.raw["itu_p1238"]
            return np.where(count > 0, itu["lf1"][band] + itu["lf_add"] * (count - 1), 0.0)
        if model == "log_distance":
            return total
        with np.errstate(invalid="ignore", divide="ignore"):
            mean = np.where(count > 0, total / np.maximum(count, 1), 0.0)
            expo = np.where(count > 0, (count + 2) / (count + 1) - COST231_B, 0.0)
            return np.where(count > 0, mean * np.power(np.maximum(count, 1), expo), 0.0)

    @staticmethod
    def antenna_gain(src: RadioSource, dx, dy, dz, d2):
        az = (np.degrees(np.arctan2(dy, dx)) - src.azimuth) % 360.0
        el = np.clip(np.degrees(np.arctan2(dz, d2)) + src.downtilt, -90.0, 90.0)
        ph, pv = src.pattern_h, src.pattern_v
        if src.hemisphere is not None:
            # Interpolate measured 5-degree samples across the azimuth seam.
            grid = src.hemisphere
            u, t = az / 5, np.minimum(18, (el+90)/5)
            col, row = np.floor(u).astype(int), np.floor(t).astype(int)
            frac = u - col

            def sample(r):
                return grid[r, col % 72]*(1-frac) + grid[r, (col+1) % 72]*frac

            front = sample(row)*(1-(t-row)) + sample(np.minimum(18, row+1))*(t-row)
            # Back hemisphere is modelled. Blend at the horizon to avoid a seam.
            blend = np.clip(el / 15, 0, 1)
            back = np.interp(el + 90, _EL_AXIS, pv)
            return src.gain_peak - (front*(1-blend) + back*blend)
        if ph.size == 0:
            h = 0.0
        elif ph.size == 360:
            h = np.interp(az, _AZ_AXIS, np.append(ph, ph[0]))
        else:
            xp = np.linspace(0.0, 360.0, ph.size + 1)
            h = np.interp(az, xp, np.append(ph, ph[0]))
        if pv.size == 0:
            v = 0.0
        elif pv.size == 181:
            v = np.interp(el + 90.0, _EL_AXIS, pv)
        else:
            xp = np.linspace(0.0, 180.0, pv.size)
            v = np.interp(el + 90.0, xp, pv)
        return src.gain_peak - np.minimum(h + v, MAX_ATT_DB)

    # ------------------------------------------------------------ main entry
    def rssi(self, src: RadioSource, px_world, py_world, rx_floor: int, rx_height: float | None = None,
             fidelity: str = "full") -> np.ndarray:
        """Received power (dBm, 0 dBi reference receiver) from one radio at world points."""
        px = np.asarray(px_world, dtype=np.float64)
        py = np.asarray(py_world, dtype=np.float64)
        pz = self.scene.rx_z(rx_floor, rx_height)
        band = src.band
        f = src.center_mhz
        dx, dy = px - src.x, py - src.y
        dz = pz - src.z
        d2 = np.hypot(dx, dy)
        d3 = np.sqrt(d2 * d2 + dz * dz)
        result = np.full(px.shape, -200.0)
        in_range = d2 <= self.s.max_range_m
        if not in_range.any():
            return result
        idx = np.nonzero(in_range)[0]
        dxi, dyi, d2i, d3i = dx[idx], dy[idx], d2[idx], d3[idx]
        pxi, pyi = px[idx], py[idx]
        floors = (src.floor_index, rx_floor)
        walls = self.scene.walls_on(floors)

        gain = self.antenna_gain(src, dxi, dyi, dz, d2i)
        pl = self.distance_loss(d3i, f, band)
        wl = self.wall_loss(src.x, src.y, src.z, pxi, pyi, pz, walls, band)
        vl = self.volume_loss(src.x, src.y, src.z, pxi, pyi, pz, d3i, floors, band) if self.scene.volumes else 0.0
        fl = self.floor_loss(src, rx_floor, pxi, pyi, pz, band)
        p_direct = src.tx_dbm + gain - pl - wl - vl - fl
        fit = self.s.calibration.get(band)
        correction = 0.0
        if fit:
            correction = np.clip(fit.offset_db + fit.slope_db * np.log10(np.maximum(1, d3i)/10), -15, 15)

        hybrid = self.s.model == "hybrid" and fidelity == "full" and rx_floor == src.floor_index
        if not hybrid:
            result[idx] = p_direct + correction
            return result

        p_dom = p_direct
        if self.s.diffraction:
            p_dom = np.maximum(p_dom, self._diffraction(src, pxi, pyi, pz, wl, walls, band))
        total = lin(p_dom)
        if self.s.reflections:
            total = total + self._reflections(src, pxi, pyi, pz, walls, band)
        result[idx] = db(total) + correction
        return result

    # ------------------------------------------------------- ray-tracing parts
    def _reflections(self, src: RadioSource, px, py, pz, walls: WallSet, band: str):
        acc = np.zeros(px.shape)
        same = walls.floor == src.floor_index
        cand = np.nonzero(same & (walls.refl <= self.s.reflector_max_loss_db))[0]
        if cand.size == 0:
            return acc
        from .geometry import point_segment_distance
        dist = point_segment_distance(src.x, src.y, walls.ax[cand], walls.ay[cand], walls.bx[cand], walls.by[cand])
        score = walls.refl[cand] + 20 * np.log10(dist + 1.0)
        chosen = cand[np.argsort(score, kind="stable")[: self.s.max_reflectors]]
        dz = pz - src.z
        for w in chosen:
            ax, ay, bx, by = walls.ax[w], walls.ay[w], walls.bx[w], walls.by[w]
            ex, ey = bx - ax, by - ay
            elen = math.hypot(ex, ey)
            if elen < 0.3:
                continue
            nx_, ny_ = ey / elen, -ex / elen
            sd = (src.x - ax) * nx_ + (src.y - ay) * ny_
            if abs(sd) < 0.05:
                continue
            ix, iy = src.x - 2 * sd * nx_, src.y - 2 * sd * ny_
            pd = (px - ax) * nx_ + (py - ay) * ny_
            same_side = np.sign(pd) == np.sign(sd)
            dx, dy = px - ix, py - iy
            denom = dx * ey - dy * ex
            ok = same_side & (np.abs(denom) > 1e-12)
            sdn = np.where(ok, denom, 1.0)
            fx, fy = ax - ix, ay - iy
            t = (fx * ey - fy * ex) / sdn
            u = (fx * dy - fy * dx) / sdn
            ok &= (t > 0) & (t < 1) & (u >= 0) & (u <= 1)
            zr = src.z + t * dz
            ok &= (zr >= walls.zlo[w]) & (zr <= walls.zhi[w])
            if not ok.any():
                continue
            k = np.nonzero(ok)[0]
            rx_, ry_ = ix + t[k] * dx[k], iy + t[k] * dy[k]
            l2 = np.hypot(dx[k], dy[k])
            l3 = np.sqrt(l2 * l2 + dz * dz)
            gain = self.antenna_gain(src, rx_ - src.x, ry_ - src.y, dz, l2)
            leg1 = self.wall_loss(src.x, src.y, src.z, rx_, ry_, zr[k], walls, band, exclude=int(w))
            leg2 = self.wall_loss(rx_, ry_, zr[k], px[k], py[k], pz, walls, band,
                                  t_min=0.02 / np.maximum(np.hypot(px[k] - rx_, py[k] - ry_), 0.02), exclude=int(w))
            p = src.tx_dbm + gain - self.distance_loss(l3, src.center_mhz, band) - walls.refl[w] - leg1 - leg2
            acc[k] += lin(p)
        return acc

    def _diffraction(self, src: RadioSource, px, py, pz, direct_wall_loss, walls: WallSet, band: str):
        best = np.full(px.shape, -300.0)
        corners = self.scene.corners.get(src.floor_index)
        if corners is None or len(corners) == 0:
            return best
        need = direct_wall_loss >= 6.0  # only where the direct path is materially obstructed
        if not need.any():
            return best
        cd = np.hypot(corners[:, 0] - src.x, corners[:, 1] - src.y)
        near = np.nonzero((cd > 0.3) & (cd <= self.s.max_range_m))[0]
        if near.size == 0:
            return best
        cl = self.wall_loss(src.x, src.y, src.z, corners[near, 0], corners[near, 1], pz, walls, band)
        vis = near[cl <= 3.0]
        if vis.size == 0:
            return best
        vis = vis[np.argsort(cd[vis], kind="stable")[: self.s.max_corners]]
        k = np.nonzero(need)[0]
        qx, qy = px[k], py[k]
        dz = pz - src.z
        cl_map = dict(zip(near.tolist(), cl.tolist()))
        for c in vis:
            cx, cy = corners[c]
            d1 = cd[c]
            vx1, vy1 = cx - src.x, cy - src.y
            vx2, vy2 = qx - cx, qy - cy
            d2c = np.hypot(vx2, vy2)
            cosang = (vx1 * vx2 + vy1 * vy2) / np.maximum(d1 * d2c, 1e-9)
            alpha = np.degrees(np.arccos(np.clip(cosang, -1, 1)))
            ldiff = np.minimum(6.0 + 0.18 * alpha, 25.0)
            l2 = d1 + d2c
            l3 = np.sqrt(l2 * l2 + dz * dz)
            gain = self.antenna_gain(src, vx1, vy1, dz, d1)
            leg2 = self.wall_loss(cx, cy, pz, qx, qy, pz, walls, band, t_min=0.05 / np.maximum(d2c, 0.05))
            p = (src.tx_dbm + gain - self.distance_loss(l3, src.center_mhz, band) - cl_map[int(c)] - leg2 - ldiff)
            best[k] = np.maximum(best[k], p)
        return best

    # ----------------------------------------------------------- convenience
    def grid_rssi(self, src: RadioSource, grid: Grid, fidelity: str = "full") -> np.ndarray:
        fi = self.scene.floor_index[grid.floor_id]
        info = self.scene.floor_infos[fi]
        return self.rssi(src, grid.px + info.ox, grid.py + info.oy, fi, fidelity=fidelity)

    def point_rssi(self, src: RadioSource, floor_id: str, x: float, y: float, rx_height=None,
                   fidelity: str = "full") -> float:
        fi = self.scene.floor_index[floor_id]
        info = self.scene.floor_infos[fi]
        return float(self.rssi(src, np.array([x + info.ox]), np.array([y + info.oy]), fi, rx_height, fidelity)[0])

    def relevant_sources(self, floor_id: str, band: str | None = None) -> list[RadioSource]:
        fi = self.scene.floor_index[floor_id]
        span = self.s.floor_bleed_floors
        return [r for r in self.scene.radio_sources(band) if abs(r.floor_index - fi) <= span]
