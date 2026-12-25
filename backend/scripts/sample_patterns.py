"""Digitize the downward hemisphere in the manufacturer's polar plots.

Run with a directory containing <model>_<band>.png from plot_sources.json.
Only the relative angular response is retained. No graphics are embedded.
"""
import json
from pathlib import Path
import sys

import numpy as np
from PIL import Image
from scipy.spatial import cKDTree

LIB = Path(__file__).resolve().parents[1] / "app" / "library"


def sample(path):
    rgb = np.asarray(Image.open(path).convert("RGB"), dtype=float)
    if rgb.shape != (513, 642, 3):
        raise ValueError(f"Check plot dimensions for {path}")
    # Locate the vertical colour key (+10 to -20 dBi). Use the actual
    # palette in each chart, including the vendor's saturated colour ranges.
    rows, cols = np.where(np.ptp(rgb[:, 505:550], axis=2) > 70)
    x = int(np.median(cols)) + 505
    y0, y1 = rows.min(), rows.max()
    if not 380 <= y1 - y0 <= 410:
        raise ValueError(f"Check plot scale for {path}")
    palette = rgb[y0:y1+1, x]
    unique, inv = np.unique(palette, axis=0, return_inverse=True)
    scale = 10 - 30 * np.arange(len(palette)) / (y1-y0)
    values = np.array([scale[inv == n].mean() for n in range(len(unique))])
    # Registration from the centre dot and the disk's outside circumference.
    cy, cx = np.where((rgb[245:269, 265:295, 2] - rgb[245:269, 265:295, 0]) > 75)
    cx, cy = np.median(cx)+265, np.median(cy)+245
    if not (273 < cx < 288 and 249 < cy < 264):
        raise ValueError(f"Check centre for {path}")
    yy, xx = np.indices(rgb.shape[:2])
    r = np.hypot(xx-cx, yy-cy)
    mask = (xx < 498) & (np.ptp(rgb, axis=2) > 75)
    radius = np.percentile(r[mask], 99.8)
    assert 190 < radius < 208
    # Suppress darkened grid lines which can mimic high-gain red on the scale.
    phi = np.arctan2(yy-cy, xx-cx)
    mask &= np.abs(np.sin(6*phi))*r > 11
    mask &= np.abs(r - np.rint(6*r/radius)*radius/6) > 2
    dist, idx = cKDTree(unique).query(rgb[mask])
    # Reject axes, labels and anti-aliased edges. Local medians interpolate
    # under plot lines. The centre and outermost arc use the nearest samples.
    ok = (dist < 12) & (r[mask] > 10) & (r[mask] < radius-3)
    pixels = np.c_[xx[mask][ok], yy[mask][ok]]
    angle = np.deg2rad(np.arange(0, 360, 5))
    rho = np.clip(np.arange(0, 91, 5)[:, None] * radius / 90, 12, radius-6)
    # Diagram azimuth is counterclockwise. Map azimuth is clockwise.
    targets = np.stack([cx+rho*np.cos(angle), cy+rho*np.sin(angle)], axis=-1)
    distances, near = cKDTree(pixels).query(targets, k=21)
    assert np.max(distances[..., 0]) < 18, path
    gain = np.median(values[idx[ok]][near], axis=-1)
    gain[0] = np.median(gain[0])
    return np.round(np.maximum(0, np.percentile(gain, 99)-gain), 2).tolist()


if __name__ == "__main__":
    data = {}
    for key, url in json.loads((LIB / "plot_sources.json").read_text()).items():
        table = sample(Path(sys.argv[1]) / (key+".png"))
        print(key, np.max(table), table[0][0])
        data[key] = table
    (LIB / "hemispheres.json").write_text(json.dumps(data, separators=(",", ":"))+"\n")
