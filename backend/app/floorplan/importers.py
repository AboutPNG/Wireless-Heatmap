"""Floor plan import: normalises PNG/JPG/WEBP/PDF/TIFF/DXF into a browser-ready raster.

SVG is rasterised in the browser (exact vector rendering) and uploaded as PNG.
DXF imports also return wall segments (in metres, using $INSUNITS) so CAD
drawings can be traced automatically.
"""
from __future__ import annotations

import io
import math

import numpy as np
from PIL import Image, ImageDraw

MAX_PIXELS = 40_000_000
TARGET_LONG_EDGE = 4000
MAX_DXF_SEGMENTS = 250_000
Image.MAX_IMAGE_PIXELS = MAX_PIXELS

# DXF $INSUNITS → metres
DXF_UNITS = {0: None, 1: 0.0254, 2: 0.3048, 3: 1609.344, 4: 0.001, 5: 0.01, 6: 1.0, 7: 1000.0,
             8: 2.54e-8, 9: 2.54e-5, 10: 0.9144, 14: 0.1}
DXF_UNIT_NAMES = {1: "inches", 2: "feet", 3: "miles", 4: "millimeters", 5: "centimeters", 6: "meters",
                  7: "kilometers", 8: "microinches", 9: "mils", 10: "yards", 14: "decimeters"}


def _to_png(img: Image.Image) -> bytes:
    if img.mode in ("I;16", "I;16B", "I;16L", "I", "F"):
        arr = np.asarray(img, dtype=np.float64)
        lo, hi = float(arr.min()), float(arr.max())
        norm = ((arr - lo) / (hi - lo) * 255.0) if hi > lo else np.zeros_like(arr)
        img = Image.fromarray(norm.astype(np.uint8), mode="L")
    elif img.mode not in ("RGB", "RGBA", "L"):
        img = img.convert("RGBA" if "A" in img.getbands() else "RGB")
    buf = io.BytesIO()
    img.save(buf, format="PNG", compress_level=3)
    return buf.getvalue()


def _limit(img: Image.Image) -> Image.Image:
    w, h = img.size
    if w * h > MAX_PIXELS:
        f = math.sqrt(MAX_PIXELS / (w * h))
        img = img.resize((max(1, int(w * f)), max(1, int(h * f))), Image.LANCZOS)
    return img


def import_raster(data: bytes) -> dict:
    with Image.open(io.BytesIO(data)) as img:
        pages = getattr(img, "n_frames", 1)
        img.seek(0)
        if img.width * img.height > MAX_PIXELS:
            raise ValueError(f"image exceeds maximum pixel limit ({MAX_PIXELS:,} px)")
        copy = _limit(img.copy())
    return {"png": _to_png(copy), "width_px": copy.width, "height_px": copy.height, "pages": pages}


def import_tiff(data: bytes, page: int = 0) -> dict:
    with Image.open(io.BytesIO(data)) as img:
        pages = getattr(img, "n_frames", 1)
        img.seek(max(0, min(page, pages - 1)))
        if img.width * img.height > MAX_PIXELS:
            raise ValueError(f"image exceeds maximum pixel limit ({MAX_PIXELS:,} px)")
        copy = _limit(img.copy())
    return {"png": _to_png(copy), "width_px": copy.width, "height_px": copy.height, "pages": pages}


def import_pdf(data: bytes, page: int = 0, dpi: int = 150) -> dict:
    import pypdfium2 as pdfium

    dpi = max(36, min(600, int(dpi)))
    pdf = pdfium.PdfDocument(data)
    try:
        n = len(pdf)
        if n == 0:
            raise ValueError("PDF contains no pages")
        pg = pdf[max(0, min(page, n - 1))]
        try:
            w_pt, h_pt = pg.get_size()
            if max(w_pt, h_pt) <= 0:
                raise ValueError("PDF page has zero dimensions")
            scale = dpi / 72.0
            if max(w_pt, h_pt) * scale > TARGET_LONG_EDGE * 1.5:
                scale = TARGET_LONG_EDGE * 1.5 / max(w_pt, h_pt)
            bitmap = pg.render(scale=scale)
            try:
                img = _limit(bitmap.to_pil())
            finally:
                bitmap.close()
        finally:
            pg.close()
    finally:
        pdf.close()
    # PDF page size gives a physical scale only if the drawing is 1:1, so report it as a hint.
    return {"png": _to_png(img), "width_px": img.width, "height_px": img.height, "pages": n,
            "hint_m_per_px": 0.0254 / (72.0 * scale)}


def import_dxf(data: bytes, layers: list[str] | None = None, wall_layers: list[str] | None = None,
               px_per_unit: float | None = None) -> dict:
    import ezdxf
    from ezdxf import recover

    try:
        doc, _ = recover.read(io.BytesIO(data))
    except Exception:  # ezdxf may need text stream for ASCII DXF
        doc = ezdxf.read(io.StringIO(data.decode("utf-8", errors="ignore")))
    msp = doc.modelspace()
    insunits = int(doc.header.get("$INSUNITS", 0) or 0)
    unit_m = DXF_UNITS.get(insunits)
    segs: list[tuple[float, float, float, float, str]] = []
    all_layers = sorted({e.dxf.layer for e in msp if e.dxf.hasattr("layer")})

    def add(x1, y1, x2, y2, layer):
        if len(segs) >= MAX_DXF_SEGMENTS:
            raise ValueError(f"DXF exceeds maximum segment limit ({MAX_DXF_SEGMENTS:,})")
        if all(math.isfinite(v) for v in (x1, y1, x2, y2)):
            segs.append((x1, y1, x2, y2, layer))

    def handle(e, layer):
        t = e.dxftype()
        if t == "LINE":
            add(e.dxf.start.x, e.dxf.start.y, e.dxf.end.x, e.dxf.end.y, layer)
        elif t in ("LWPOLYLINE", "POLYLINE"):
            pts = [(p[0], p[1]) for p in (e.get_points("xy") if t == "LWPOLYLINE" else
                                          [(v.dxf.location.x, v.dxf.location.y) for v in e.vertices])]
            closed = e.closed if t == "LWPOLYLINE" else e.is_closed
            if closed and pts:
                pts.append(pts[0])
            for a, b in zip(pts[:-1], pts[1:]):
                add(a[0], a[1], b[0], b[1], layer)
        elif t in ("ARC", "CIRCLE"):
            c = e.dxf.center
            r = e.dxf.radius
            if t == "ARC":
                a0 = math.radians(e.dxf.start_angle) % (2 * math.pi)
                a1 = math.radians(e.dxf.end_angle) % (2 * math.pi)
                span = (a1 - a0) % (2 * math.pi)
                if span <= 1e-9:
                    span = 2 * math.pi
                a1 = a0 + span
            else:
                a0, a1 = 0.0, 2 * math.pi
            n = max(6, min(360, int((a1 - a0) / (math.pi / 18))))
            pts = [(c.x + r * math.cos(a0 + (a1 - a0) * i / n), c.y + r * math.sin(a0 + (a1 - a0) * i / n))
                   for i in range(n + 1)]
            for a, b in zip(pts[:-1], pts[1:]):
                add(a[0], a[1], b[0], b[1], layer)

    for e in msp:
        layer = e.dxf.layer if e.dxf.hasattr("layer") else "0"
        if layers and layer not in layers:
            continue
        if e.dxftype() == "INSERT":
            try:
                for ve in e.virtual_entities():
                    handle(ve, layer)
            except Exception:
                continue
        else:
            handle(e, layer)
    if not segs:
        raise ValueError("DXF contains no drawable LINE/POLYLINE/ARC entities on the selected layers")
    a = np.asarray([s[:4] for s in segs], dtype=float)
    xmin = float(min(a[:, 0].min(), a[:, 2].min()))
    xmax = float(max(a[:, 0].max(), a[:, 2].max()))
    ymin = float(min(a[:, 1].min(), a[:, 3].min()))
    ymax = float(max(a[:, 1].max(), a[:, 3].max()))
    w_u, h_u = max(xmax - xmin, 1e-6), max(ymax - ymin, 1e-6)
    if px_per_unit is None:
        px_per_unit = TARGET_LONG_EDGE / max(w_u, h_u)
    W = int(math.ceil(w_u * px_per_unit)) + 40
    H = int(math.ceil(h_u * px_per_unit)) + 40
    if W * H > MAX_PIXELS:
        scale_down = math.sqrt(MAX_PIXELS / (W * H))
        px_per_unit *= scale_down
        W = max(41, int(math.ceil(w_u * px_per_unit)) + 40)
        H = max(41, int(math.ceil(h_u * px_per_unit)) + 40)
    img = Image.new("RGB", (W, H), "white")
    d = ImageDraw.Draw(img)

    def tx(x, y):  # DXF y-up → image y-down, 20 px margin
        return (20 + (x - xmin) * px_per_unit, 20 + (ymax - y) * px_per_unit)

    for x1, y1, x2, y2, layer in segs:
        d.line([tx(x1, y1), tx(x2, y2)], fill=(30, 30, 30), width=2)
    m_per_px = (unit_m / px_per_unit) if unit_m else None
    walls = []
    if m_per_px:
        wl = set(wall_layers) if wall_layers is not None else {l for l in all_layers if "WALL" in l.upper()}
        for x1, y1, x2, y2, layer in segs:
            if layer in wl:
                p1, p2 = tx(x1, y1), tx(x2, y2)
                if math.hypot(p2[0] - p1[0], p2[1] - p1[1]) * m_per_px >= 0.3:
                    walls.append({"points": [[round(p1[0] * m_per_px, 3), round(p1[1] * m_per_px, 3)],
                                             [round(p2[0] * m_per_px, 3), round(p2[1] * m_per_px, 3)]],
                                  "layer": layer})
    return {"png": _to_png(img), "width_px": W, "height_px": H, "pages": 1, "layers": all_layers,
            "units": DXF_UNIT_NAMES.get(insunits, "unitless"), "scale_m_per_px": m_per_px, "walls": walls,
            "segments": len(segs)}


def import_any(filename: str, data: bytes, page: int = 0, **kw) -> dict:
    ext = filename.lower().rsplit(".", 1)[-1] if "." in filename else ""
    if ext == "pdf":
        return import_pdf(data, page=page, dpi=kw.get("dpi", 150))
    if ext in ("tif", "tiff"):
        return import_tiff(data, page=page)
    if ext == "dxf":
        return import_dxf(data, layers=kw.get("layers"), wall_layers=kw.get("wall_layers"))
    if ext in ("png", "jpg", "jpeg", "webp", "bmp", "gif"):
        return import_raster(data)
    if ext == "svg":
        raise ValueError("SVG is rasterised in the browser; upload the resulting PNG")
    raise ValueError(f"unsupported floor plan format: .{ext}")
