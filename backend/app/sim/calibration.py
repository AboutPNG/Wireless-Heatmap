"""Fit project-wide, per-band residuals against one floor's survey."""
import math
from collections import defaultdict

import numpy as np

from .model import Calibration
from .simulation import SimContext


def _fit(x, residual):
    # x is decades from 10 m. Avoid estimating distance dependence from
    # a cluster of measurements taken at nearly the same range.
    slope = 0.0
    offset = float(np.median(residual))
    if len(x) >= 6 and np.ptp(x) >= 0.5:
        for _ in range(12):
            errors = np.abs(residual - (offset + slope*x))
            weights = 2.0 / np.maximum(2.0, errors)  # Huber weights, 2 dB knee
            xc = x - np.average(x, weights=weights)
            slope = np.clip(np.dot(weights*xc, residual) / np.dot(weights*xc, xc), -10, 10)
            offset = np.average(residual - slope*x, weights=weights)
    return float(np.clip(offset, -15, 15)), float(slope)


def fit_survey(project, floor_id, band):
    # Always fit the uncalibrated prediction, including on repeat fits.
    baseline = project.model_copy(deep=True)
    baseline.settings.calibration.clear()
    f = baseline.floor(floor_id)
    ctx = SimContext(baseline)
    radios = {(s.ap_id, s.slot): s for s in ctx.scene.radio_sources(band, floor_ids=[floor_id])}
    grouped = defaultdict(list)
    for r in f.readings:
        if r.band == band:
            grouped[(r.ap_id, r.slot, r.x, r.y)].append(r.rssi)
    if not 3 <= len(grouped) <= 1000:
        raise ValueError("Use 3–1,000 distinct AP and location pairs on this band.")
    data, locations = [], {}
    for (ap_id, slot, x, y), samples in grouped.items():
        src = radios.get((ap_id, slot))
        if src is None:
            raise ValueError("A surveyed radio is missing or disabled. Check the AP and band.")
        if x > f.width_m or y > f.depth_m:
            raise ValueError("A measurement is outside the floor. Check the scale and coordinates.")
        prediction = ctx.engine.point_rssi(src, floor_id, x, y)
        if prediction <= -199:
            raise ValueError(f"{src.ap_name} is outside the simulation range at ({x}, {y}).")
        distance = math.dist((src.lx, src.ly, src.z), (x, y, f.elevation_m + baseline.settings.rx_height_m))
        location = locations.setdefault((x, y), len(locations))
        data.append((math.log10(max(distance, 1)/10), np.median(samples)-prediction, location))
    if len(locations) < 3:
        raise ValueError("Sample at least three different map locations.")
    x, residual, groups = np.asarray(data).T
    offset, slope = _fit(x, residual)
    # Group colocated observations to keep repeat samples out of validation.
    folds = min(5, len(locations))
    held_out = np.empty_like(x)
    for i in range(folds):
        test = groups % folds == i
        a, b = _fit(x[~test], residual[~test])
        held_out[test] = residual[test] - np.clip(a+b*x[test], -15, 15)
    def rmse(v):
        return round(float(np.sqrt(np.mean(v*v))), 2)
    fit = Calibration(offset_db=round(offset, 3), slope_db=round(slope, 3), count=len(x),
                      floor_id=floor_id, before_db=rmse(residual), validation_db=rmse(held_out))
    return {"fit": fit.model_dump(), "folds": folds, "locations": len(locations),
            "training_db": rmse(residual-np.clip(offset+slope*x, -15, 15))}
