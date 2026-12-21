"""Server-side heatmap rendering (PNG) used by reports and the PNG export API."""
from __future__ import annotations

import io

import numpy as np
from PIL import Image, ImageDraw, ImageFont
from scipy import ndimage

from ..rf.library import load_library

MAX_W = 1800
HEAT_ALPHA = 0.62


def _hex(c: str) -> tuple[int, int, int, int]:
    c = c.lstrip("#")
    if len(c) == 3:
        c = "".join(ch * 2 for ch in c)
    r, g, b = int(c[0:2], 16), int(c[2:4], 16), int(c[4:6], 16)
    a = int(c[6:8], 16) if len(c) == 8 else 255
    return r, g, b, a


def metric_def(metric: str) -> dict:
    for m in load_library()["metrics"]:
        if m["id"] == metric:
            return m
    raise KeyError(metric)


def _categorical(values: np.ndarray) -> np.ndarray:
    v = np.nan_to_num(values, nan=-1).astype(np.int64)
    h = (v * 2654435761) % 360
    hue = h / 360.0
    rgb = np.zeros(v.shape + (4,), dtype=np.uint8)
    # HSV → RGB with s=0.65, v=0.9
    s, val = 0.65, 0.9
    i = np.floor(hue * 6).astype(int)
    f = hue * 6 - i
    p, q, t = val * (1 - s), val * (1 - f * s), val * (1 - (1 - f) * s)
    lut = [(val, t, p), (q, val, p), (p, val, t), (p, q, val), (t, p, val), (val, p, q)]
    for k in range(6):
        sel = (i % 6) == k
        if not sel.any():
            continue
        for ch in range(3):
            comp = lut[k][ch]
            if np.isscalar(comp):
                rgb[..., ch][sel] = int(comp * 255)
            else:
                rgb[..., ch][sel] = (comp[sel] * 255).astype(np.uint8)
    rgb[..., 3] = np.where(v >= 0, 255, 0)
    return rgb


def colorize(values: np.ndarray, metric: str) -> np.ndarray:
    md = metric_def(metric)
    out = np.zeros(values.shape + (4,), dtype=np.uint8)
    if md["kind"] == "categorical":
        return _categorical(values)
    stops = sorted(md["stops"], key=lambda s: s[0])
    th = np.array([s[0] for s in stops], dtype=float)
    cols = np.array([_hex(s[1]) for s in stops], dtype=float)
    v = np.nan_to_num(values, nan=-1e9)
    if md["kind"] == "step":
        idx = np.searchsorted(th, v, side="right") - 1
        ok = idx >= 0
        out[ok] = cols[np.clip(idx[ok], 0, len(cols) - 1)].astype(np.uint8)
    else:
        ok = v >= th[0]
        for ch in range(4):
            out[..., ch] = np.where(ok, np.interp(v, th, cols[:, ch]), 0).astype(np.uint8)
    return out


def _font(size):
    for name in ("DejaVuSans.ttf", "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", "Arial.ttf"):
        try:
            return ImageFont.truetype(name, size)
        except OSError:
            continue
    return ImageFont.load_default()


def render_heatmap(sim, metric: str, floor_image: bytes | None = None, show_walls=True, show_aps=True,
                   show_labels=True, materials: dict | None = None, max_w: int = MAX_W,
                   extra_points: list[dict] | None = None) -> bytes:
    floor = sim.floor
    fw = max(floor.width_m, 1e-9)
    fd = max(floor.depth_m, 1e-9)
    aspect = fd / fw
    W = min(max_w, max(600, int(fw / sim.grid.res * 4)))
    H = max(1, min(6000, int(W * aspect)))
    ppm = W / fw  # pixels per metre

    if floor_image:
        with Image.open(io.BytesIO(floor_image)) as src_im:
            base = src_im.convert("RGBA")
        # crop to floor extent before resizing to avoid huge allocations on miscalibrated scales
        scale_m = max(floor.scale_m_per_px, 1e-9)
        crop_w = min(base.width, max(1, int(round(fw / scale_m))))
        crop_h = min(base.height, max(1, int(round(fd / scale_m))))
        base = base.crop((0, 0, crop_w, crop_h))
        dst_w = min(W, max(1, int(round(crop_w * scale_m * ppm))))
        dst_h = min(H, max(1, int(round(crop_h * scale_m * ppm))))
        base = base.resize((dst_w, dst_h), Image.LANCZOS)
        canvas = Image.new("RGBA", (W, H), (255, 255, 255, 255))
        canvas.paste(base, (0, 0))
        base = canvas
    else:
        base = Image.new("RGBA", (W, H), (250, 250, 250, 255))

    grid = sim.metric_grid(metric).astype(float)
    md = metric_def(metric)
    zy, zx = H / grid.shape[0], W / grid.shape[1]
    if md["kind"] in ("categorical", "step"):
        fill = -1 if md["kind"] == "categorical" else -1e9
        zoom = ndimage.zoom(np.nan_to_num(grid, nan=fill), (zy, zx), order=0)
    else:
        valid = np.isfinite(grid).astype(float)
        vals = np.where(np.isfinite(grid), grid, 0.0)
        num = ndimage.zoom(vals, (zy, zx), order=1)
        den = ndimage.zoom(valid, (zy, zx), order=1)
        with np.errstate(divide="ignore", invalid="ignore"):
            zoom = np.where(den > 1e-3, num / den, np.nan)
    zoom = zoom[:H, :W]
    if zoom.shape != (H, W):
        zoom = np.pad(zoom, ((0, H - zoom.shape[0]), (0, W - zoom.shape[1])), mode="edge")
    rgba = colorize(zoom, metric)
    rgba[..., 3] = (rgba[..., 3].astype(float) * HEAT_ALPHA).astype(np.uint8)
    mask = sim.mask.reshape(sim.grid.shape)
    mz = ndimage.zoom(mask.astype(float), (H / mask.shape[0], W / mask.shape[1]), order=0)[:H, :W] > 0.5
    if mz.shape == (H, W):
        rgba[..., 3] = np.where(mz, rgba[..., 3], (rgba[..., 3] * 0.25).astype(np.uint8))
    heat = Image.fromarray(rgba, "RGBA")
    out = Image.alpha_composite(base, heat)
    lib = load_library()
    mats = materials or {m_["id"]: m_ for m_ in lib["materials"]}
    if show_walls and floor.obstacles:
        # translucent fills need a separate layer: ImageDraw replaces pixels instead of blending
        layer = Image.new("RGBA", out.size, (0, 0, 0, 0))
        ld = ImageDraw.Draw(layer)
        for o in floor.obstacles:
            if len(o.polygon) >= 3:
                col = _hex(mats.get(o.material_id, {}).get("color", "#555555"))
                ld.polygon([(p[0] * ppm, p[1] * ppm) for p in o.polygon], fill=col[:3] + (90,))
        out = Image.alpha_composite(out, layer)
    d = ImageDraw.Draw(out)
    if show_walls:
        for w in floor.walls:
            col = _hex(mats.get(w.material_id, {}).get("color", "#555555"))
            pts = [(p[0] * ppm, p[1] * ppm) for p in w.points]
            if len(pts) >= 2:
                d.line(pts, fill=col[:3] + (255,), width=max(2, int(ppm * 0.15)))
        for o in floor.obstacles:
            if len(o.polygon) >= 3:
                col = _hex(mats.get(o.material_id, {}).get("color", "#555555"))
                d.polygon([(p[0] * ppm, p[1] * ppm) for p in o.polygon], outline=col[:3] + (255,))
    font = _font(max(11, int(W / 110)))
    if show_aps:
        r = max(6, int(W / 160))
        for ap in floor.aps:
            x, y = ap.x * ppm, ap.y * ppm
            d.ellipse([x - r, y - r, x + r, y + r], fill=(255, 102, 0, 255), outline=(40, 40, 40, 255), width=2)
        if show_labels:
            placed: list[tuple[float, float, float, float]] = [(ap.x * ppm - r, ap.y * ppm - r, ap.x * ppm + r, ap.y * ppm + r)
                                                               for ap in floor.aps]
            th = r * 2 + 6
            for ap in floor.aps:
                x, y = ap.x * ppm, ap.y * ppm
                label = ap.name
                band_r = next((rr for rr in ap.radios if rr.band == sim.band and rr.enabled), None)
                if band_r:
                    label += f"  ch{band_r.channel}/{band_r.width}"
                tw = d.textlength(label, font=font)
                # candidate label boxes: right, left, above, below, then right shifted down
                cands = [(x + r + 4, y - r - 2), (x - r - 6 - tw, y - r - 2), (x - tw / 2, y - r - th - 2),
                         (x - tw / 2, y + r + 2), (x + r + 4, y + r + 2), (x - r - 6 - tw, y + r + 2)]

                def box(c):
                    return (c[0] - 2, c[1], c[0] + tw + 2, c[1] + th)

                def free(b):
                    inside = b[0] >= 0 and b[1] >= 0 and b[2] <= W and b[3] <= H
                    return inside and not any(b[0] < q[2] and b[2] > q[0] and b[1] < q[3] and b[3] > q[1] for q in placed)

                choice = next((c for c in cands if free(box(c))), cands[0] if x + r + 8 + tw < W else cands[1])
                b = box(choice)
                placed.append(b)
                d.rectangle(b, fill=(255, 255, 255, 225))
                d.text((choice[0], choice[1] + 2), label, fill=(20, 20, 20, 255), font=font)
    for p in extra_points or []:
        x, y = p["x"] * ppm, p["y"] * ppm
        d.ellipse([x - 3, y - 3, x + 3, y + 3], fill=_hex(p.get("color", "#1f77b4"))[:3] + (255,))
    # scale bar
    bar_m = 10 if floor.width_m > 40 else 5
    bx, by = 20, H - 24
    d.rectangle([bx - 6, by - 18, bx + bar_m * ppm + 50, by + 8], fill=(255, 255, 255, 220))
    d.line([(bx, by), (bx + bar_m * ppm, by)], fill=(0, 0, 0, 255), width=3)
    d.text((bx + bar_m * ppm + 6, by - 12), f"{bar_m} m", fill=(0, 0, 0, 255), font=font)
    buf = io.BytesIO()
    out.convert("RGB").save(buf, format="PNG", compress_level=3)
    return buf.getvalue()


def render_legend(metric: str, width: int = 900) -> bytes:
    md = metric_def(metric)
    stops = md["stops"]
    font = _font(14)
    h = 44
    probe = ImageDraw.Draw(Image.new("RGB", (1, 1)))
    if stops:
        needed = 16 + sum(40 + int(probe.textlength(label, font=font)) for _, _, label in stops)
        width = max(width, needed)
    img = Image.new("RGB", (width, h), "white")
    d = ImageDraw.Draw(img)
    if not stops:
        d.text((8, 12), f"{md['label']}: colour per value", fill="black", font=font)
    else:
        x = 8
        for v, col, label in stops:
            c = _hex(col)
            d.rectangle([x, 12, x + 22, 32], fill=c[:3], outline=(80, 80, 80))
            d.text((x + 28, 14), label, fill="black", font=font)
            x += 40 + int(d.textlength(label, font=font))
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()
