"""Vectorised 2-D geometry helpers."""
from __future__ import annotations

import numpy as np


def points_in_polygon(px: np.ndarray, py: np.ndarray, poly) -> np.ndarray:
    """Even-odd ray casting; poly is a sequence of (x, y)."""
    poly = np.asarray(poly, dtype=np.float64)
    inside = np.zeros(np.shape(px), dtype=bool)
    if len(poly) < 3:
        return inside
    xj, yj = poly[-1]
    for xi, yi in poly:
        cond = (yi > py) != (yj > py)
        with np.errstate(divide="ignore", invalid="ignore"):
            xint = (xj - xi) * (py - yi) / (yj - yi) + xi
        inside ^= cond & (px < xint)
        xj, yj = xi, yi
    return inside


def polygon_area(poly) -> float:
    p = np.asarray(poly, dtype=np.float64)
    if len(p) < 3:
        return 0.0
    x, y = p[:, 0], p[:, 1]
    return float(abs(np.dot(x, np.roll(y, -1)) - np.dot(y, np.roll(x, -1))) / 2)


def polygon_centroid(poly) -> tuple[float, float]:
    p = np.asarray(poly, dtype=np.float64)
    if len(p) == 0:
        return 0.0, 0.0
    x, y = p[:, 0], p[:, 1]
    cross = x * np.roll(y, -1) - np.roll(x, -1) * y
    a = cross.sum() / 2
    if abs(a) < 1e-9:
        return float(x.mean()), float(y.mean())
    cx = ((x + np.roll(x, -1)) * cross).sum() / (6 * a)
    cy = ((y + np.roll(y, -1)) * cross).sum() / (6 * a)
    return float(cx), float(cy)


def polyline_segments(points) -> list[tuple[float, float, float, float]]:
    return [(points[i][0], points[i][1], points[i + 1][0], points[i + 1][1]) for i in range(len(points) - 1)]


def polygon_edges(poly) -> list[tuple[float, float, float, float]]:
    n = len(poly)
    return [(poly[i][0], poly[i][1], poly[(i + 1) % n][0], poly[(i + 1) % n][1]) for i in range(n)]


def point_segment_distance(px, py, ax, ay, bx, by):
    ex, ey = bx - ax, by - ay
    l2 = ex * ex + ey * ey
    t = np.clip(((px - ax) * ex + (py - ay) * ey) / np.where(l2 > 0, l2, 1), 0, 1)
    return np.hypot(px - (ax + t * ex), py - (ay + t * ey))
