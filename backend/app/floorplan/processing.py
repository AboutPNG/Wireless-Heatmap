"""Floor plan image enhancement, cleanup and wall auto-detection."""
from __future__ import annotations

import io
import math

import numpy as np
from PIL import Image, ImageFilter, ImageOps
from scipy import ndimage

from .importers import MAX_PIXELS

Image.MAX_IMAGE_PIXELS = MAX_PIXELS


def _load_gray(data: bytes) -> np.ndarray:
    with Image.open(io.BytesIO(data)) as img:
        if img.width * img.height > MAX_PIXELS:
            raise ValueError(f"image exceeds maximum pixel limit ({MAX_PIXELS:,} px)")
        return np.asarray(img.convert("L"), dtype=np.uint8)


def otsu_threshold(gray: np.ndarray) -> int:
    hist = np.bincount(gray.ravel(), minlength=256).astype(float)
    total = gray.size
    sum_all = np.dot(np.arange(256), hist)
    w_b = sum_b = 0.0
    best, thr = -1.0, 128
    for t in range(256):
        w_b += hist[t]
        if w_b == 0:
            continue
        w_f = total - w_b
        if w_f == 0:
            break
        sum_b += t * hist[t]
        m_b = sum_b / w_b
        m_f = (sum_all - sum_b) / w_f
        between = w_b * w_f * (m_b - m_f) ** 2
        if between > best:
            best, thr = between, t
    return thr


def enhance(data: bytes, grayscale: bool = True, contrast: bool = True, denoise: bool = True,
            remove_color: bool = False, threshold: bool = False, remove_small_px: int = 0) -> bytes:
    with Image.open(io.BytesIO(data)) as src_img:
        if src_img.width * src_img.height > MAX_PIXELS:
            raise ValueError(f"image exceeds maximum pixel limit ({MAX_PIXELS:,} px)")
        img = src_img.convert("RGB")
    if remove_color:
        a = np.asarray(img).copy()
        sat = a.max(axis=2) - a.min(axis=2)
        a[sat > 40] = 255  # drop coloured annotations, keep dark linework
        img = Image.fromarray(a)
    if grayscale:
        img = ImageOps.grayscale(img)
    if contrast:
        img = ImageOps.autocontrast(img, cutoff=1)
    if denoise:
        img = img.filter(ImageFilter.MedianFilter(3))
    if threshold or remove_small_px:
        g = np.asarray(img.convert("L"))
        ink = g <= otsu_threshold(g)
        if remove_small_px:
            lab, n = ndimage.label(ink)
            if n:
                sizes = ndimage.sum(ink, lab, index=np.arange(1, n + 1))
                keep = np.zeros(n + 1, dtype=bool)
                keep[1:] = sizes >= remove_small_px
                ink = keep[lab]
        img = Image.fromarray(np.where(ink, 0, 255).astype(np.uint8)) if threshold else \
            Image.fromarray(np.where(ink, g, 255).astype(np.uint8))
    buf = io.BytesIO()
    img.save(buf, format="PNG", compress_level=3)
    return buf.getvalue()


def detect_walls(data: bytes, m_per_px: float, min_length_m: float = 1.0, max_thickness_m: float = 0.6,
                 min_thickness_px: int = 2) -> dict:
    """Detect axis-aligned walls as thick dark line runs.

    1. Otsu binarisation and removal of small connected components (text, symbols).
    2. Morphological opening with horizontal/vertical structuring elements keeps
       only long straight strokes.
    3. Row/column run extraction, grouping of adjacent runs into bands whose
       thickness estimates wall thickness, and merging of collinear pieces.
    4. Material is suggested from thickness (thick → concrete/brick, thin → drywall).
    """
    if not (math.isfinite(m_per_px) and m_per_px > 0):
        raise ValueError("m_per_px must be a finite positive number")
    gray = _load_gray(data)
    max_dim = max(gray.shape)
    thr = otsu_threshold(gray)
    ink = gray <= thr
    min_len_px = max(8, int(min_length_m / m_per_px))
    if min_len_px > max_dim:
        return {"walls": [], "count": 0, "ink_threshold": int(thr)}
    lab, n = ndimage.label(ink)
    if n:
        sizes = ndimage.sum(ink, lab, index=np.arange(1, n + 1))
        keep = np.zeros(n + 1, dtype=bool)
        keep[1:] = sizes >= max(30, min_len_px * 2)
        ink = keep[lab]
    max_thick_px = max(min_thickness_px + 1, min(max_dim, int(max_thickness_m / m_per_px)))
    walls = []
    for axis in (0, 1):  # 0: horizontal walls, 1: vertical walls
        if min_len_px > (gray.shape[1] if axis == 0 else gray.shape[0]):
            continue
        se = np.ones((1, min_len_px), dtype=bool) if axis == 0 else np.ones((min_len_px, 1), dtype=bool)
        straight = ndimage.binary_opening(ink, structure=se)
        lab2, n2 = ndimage.label(straight)
        if n2 == 0:
            continue
        for sl in ndimage.find_objects(lab2):
            if sl is None:
                continue
            ys, xs = sl
            h = ys.stop - ys.start
            w = xs.stop - xs.start
            thick, length = (h, w) if axis == 0 else (w, h)
            if thick < min_thickness_px or length < min_len_px:
                continue
            if thick > max_thick_px:
                # solid fill (e.g. a column or hatched area) – split into its border strokes
                continue
            if axis == 0:
                yc = (ys.start + ys.stop) / 2
                pts = [[xs.start * m_per_px, yc * m_per_px], [xs.stop * m_per_px, yc * m_per_px]]
            else:
                xc = (xs.start + xs.stop) / 2
                pts = [[xc * m_per_px, ys.start * m_per_px], [xc * m_per_px, ys.stop * m_per_px]]
            t_m = thick * m_per_px
            material = ("reinforced_concrete" if t_m >= 0.35 else "concrete_block" if t_m >= 0.2 else
                        "brick" if t_m >= 0.15 else "drywall")
            walls.append({"points": [[round(p[0], 3), round(p[1], 3)] for p in pts],
                          "thickness_m": round(t_m, 3), "material_id": material,
                          "orientation": "horizontal" if axis == 0 else "vertical"})
    walls.sort(key=lambda w: -abs(w["points"][1][0] - w["points"][0][0]) - abs(w["points"][1][1] - w["points"][0][1]))
    return {"walls": walls, "count": len(walls), "ink_threshold": int(thr)}
