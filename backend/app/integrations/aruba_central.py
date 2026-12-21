"""Import HPE Aruba Networking Central floor-plan exports.

Central exports a zip containing ``floorplans.json`` plus ``images/<floor_id>.png``:

* ``floorplans[]`` – name, project_name, floor_id, ``map_uri`` (``file://images/…``),
  ``dimensions[0]`` {width (x extent), length (y extent), height, unit},
  ``wall_segments[]`` {wall_type, start_point{x,y}, end_point{x,y}},
  ``reference_markers[]`` (local x/y/z + latitude/longitude anchors), ``coverage_areas[]``.
* ``accesspoints[]`` – name, floorplan_name, model, ``coordinates[0].coordinate_xyz``,
  ``dot11_radios[]`` {band FREQ_2.4GHZ|FREQ_5GHZ|FREQ_6GHZ, channel, channel_width "20_MHz", transmit_power}.
* ``wall_materials[]`` – name + ``rf_properties.attenuation_flat`` (dB, band independent).

Central coordinates have the origin at the bottom-left of the plan with +y up; this
application uses top-left / +y down, so ``y_app = length − y_central``.  Floors are
aligned with each other using the latitude/longitude anchors when available.
"""
from __future__ import annotations

import io
import json
import math
import re
import zipfile
from dataclasses import dataclass, field

from ..rf import channels as chn
from ..rf.library import ResolvedLibrary
from ..sim.model import (AccessPoint, Building, Customer, Floor, FloorImage, GeoRef, Material, Project, Radio, Wall,
                         Zone, new_id)

UNIT_M = {"meters": 1.0, "meter": 1.0, "m": 1.0, "feet": 0.3048, "foot": 0.3048, "ft": 0.3048,
          "inches": 0.0254, "in": 0.0254, "centimeters": 0.01, "cm": 0.01}
BAND = {"FREQ_2.4GHZ": "2.4", "FREQ_2_4GHZ": "2.4", "FREQ_5GHZ": "5", "FREQ_6GHZ": "6"}
EARTH_R = 6378137.0

# Central wall type → closest built-in material (used when material_mode == "library").
LIBRARY_MAP = [
    (r"steel|fire.*door|metal.*door", "metal_door"),
    (r"coated|low.?e|tinted|double pane", "low_e_glass"),
    (r"glass|window", "glass"),
    (r"cubicle|partition", "cubicle"),
    (r"hollow", "wood_door"),
    (r"elevator", "elevator_shaft"),
    (r"concrete block|cinder|cmu", "concrete_block"),
    (r"reinforced|concrete", "reinforced_concrete"),
    (r"brick", "brick"),
    (r"metal stud", "metal_stud"),
    (r"drywall|wood|plaster|gypsum", "drywall"),
]


@dataclass
class ImportReport:
    floors: list = field(default_factory=list)
    walls: int = 0
    aps: int = 0
    materials: list = field(default_factory=list)
    warnings: list = field(default_factory=list)
    alignment: str = "none"
    zero_power: dict = field(default_factory=dict)
    channels: dict = field(default_factory=dict)
    grid_resolution_m: float | None = None


def _slug(s: str) -> str:
    return re.sub(r"[^a-z0-9]+", "_", s.lower()).strip("_")[:40] or "wall"


def _level_number(name: str, default: int) -> float:
    n = name.lower()
    if re.search(r"\b(basement|lower level|ll|b\d)\b", n):
        return -1 + default * 1e-3
    if re.search(r"\b(ground|gf|lobby)\b", n):
        return 0.5 + default * 1e-3
    m = re.search(r"(\d+)\s*(st|nd|rd|th)?", n)
    return float(m.group(1)) + default * 1e-3 if m else 1000 + default


def _material_props(name: str) -> tuple[str, float, str]:
    n = name.lower()
    if "door" in n:
        kind, color = "door", "#b0b8c4" if ("steel" in n or "metal" in n or "fire" in n) else "#a9744f"
    elif "glass" in n or "window" in n:
        kind, color = "window", "#2a9d8f" if ("coated" in n or "double" in n) else "#5ec8f2"
    elif "concrete" in n or "brick" in n:
        kind, color = "wall", "#5b5b5b" if "concrete" in n and "block" not in n else "#8d8d8d" if "block" in n else "#c0603a"
    elif "cubicle" in n:
        kind, color = "wall", "#c9b37e"
    else:
        kind, color = "wall", "#9aa5b1"
    refl = 1.0 if ("steel" in n or "metal" in n) else 5.0 if "concrete" in n else 7.0 if "glass" in n else 10.0
    return kind, refl, color


def _library_material(name: str) -> str | None:
    n = name.lower()
    for pattern, mid in LIBRARY_MAP:
        if re.search(pattern, n):
            return mid
    return None


def _xyz(obj) -> dict | None:
    if not obj:
        return None
    if isinstance(obj, list):
        obj = obj[0] if obj else None
    if isinstance(obj, dict) and "coordinate_xyz" in obj:
        return obj["coordinate_xyz"]
    return obj if isinstance(obj, dict) and "x" in obj else None


def _anchor_transform(markers, length_m: float, unit: float):
    """Similarity transform app-coords (x, y_down) → local ENU metres, from two geo anchors."""
    pts = []
    for mk in markers or []:
        c = (mk or {}).get("coordinate") or {}
        xyz = c.get("coordinate_xyz")
        ll = c.get("coodinate_lat_long") or c.get("coordinate_lat_long")
        if (xyz and ll and "x" in xyz and "y" in xyz
                and ll.get("latitude") is not None and ll.get("longitude") is not None):
            try:
                pts.append(((float(xyz["x"]) * unit, length_m - float(xyz["y"]) * unit),
                            (float(ll["latitude"]), float(ll["longitude"]))))
            except (TypeError, ValueError):
                continue
    if len(pts) < 2:
        return None
    return pts[:2]


_MAX_ZIP_ENTRIES = 500
_MAX_ZIP_ENTRY_BYTES = 64 * 1024 * 1024
_MAX_ZIP_TOTAL_BYTES = 256 * 1024 * 1024


def _read_zip_limited(z: zipfile.ZipFile, name: str, limit: int = _MAX_ZIP_ENTRY_BYTES) -> bytes:
    with z.open(name) as f:
        chunks: list[bytes] = []
        total = 0
        while True:
            chunk = f.read(1024 * 1024)
            if not chunk:
                break
            total += len(chunk)
            if total > limit:
                raise ValueError(f"archive entry '{name}' exceeds size limit")
            chunks.append(chunk)
        return b"".join(chunks)


def parse_export(data: bytes, filename: str = "export.zip") -> tuple[dict, dict[str, bytes]]:
    images: dict[str, bytes] = {}
    if data[:2] == b"PK":
        with zipfile.ZipFile(io.BytesIO(data)) as z:
            names = z.namelist()
            if len(names) > _MAX_ZIP_ENTRIES:
                raise ValueError("archive contains too many entries")
            jname = next((n for n in names if n.rsplit("/", 1)[-1].lower() == "floorplans.json"), None)
            if jname is None:
                jname = next((n for n in names if n.lower().endswith(".json")), None)
            if jname is None:
                raise ValueError("zip does not contain floorplans.json")
            doc = json.loads(_read_zip_limited(z, jname))
            total = 0
            for n in names:
                if n.endswith("/"):
                    continue
                if n.lower().endswith((".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".tif", ".tiff")):
                    blob = _read_zip_limited(z, n)
                    total += len(blob)
                    if total > _MAX_ZIP_TOTAL_BYTES:
                        raise ValueError("archive exceeds uncompressed size limit")
                    images[n.rsplit("/", 1)[-1]] = blob
    else:
        doc = json.loads(data)
    if not isinstance(doc, dict) or "floorplans" not in doc:
        raise ValueError("not an Aruba Central floor-plan export (no 'floorplans' key)")
    return doc, images


def build_project(doc: dict, images: dict[str, bytes], store_image, *, project_name: str | None = None,
                  material_mode: str = "central", zero_power: str = "default", default_model: str = "AP-505",
                  floor_height_m: float | None = None, regulatory_domain: str = "US",
                  align_floors: bool = True) -> tuple[Project, ImportReport]:
    """Convert a parsed export into a Project. ``store_image(bytes, filename) -> (asset_id, w, h)``."""
    report = ImportReport()
    fps = list(doc.get("floorplans") or [])
    if not fps:
        raise ValueError("export contains no floor plans")
    project_title = project_name or next((f.get("project_name") for f in fps if f.get("project_name")), None) \
        or "Aruba Central import"
    project = Project(name=project_title, regulatory_domain=regulatory_domain, units="ft",
                      customer=Customer(site=project_title, notes="Imported from HPE Aruba Networking Central"))
    lib = ResolvedLibrary(project)

    # --- materials -----------------------------------------------------------
    central_mats = {m.get("name"): (m.get("rf_properties") or {}).get("attenuation_flat")
                    for m in (doc.get("wall_materials") or []) if m.get("name")}
    used_types = {w.get("wall_type") or "Unknown" for f in fps for w in (f.get("wall_segments") or [])}
    mat_ids: dict[str, str] = {}
    used_mids: set[str] = set()
    for wt in sorted(used_types):
        loss = central_mats.get(wt)
        lib_id = _library_material(wt)
        if material_mode == "library" and lib_id:
            mat_ids[wt] = lib_id
            report.materials.append({"central": wt, "central_db": loss, "material_id": lib_id,
                                     "loss_db": lib.material(lib_id)["loss_db"]})
            continue
        if loss is None:
            if lib_id:
                mat_ids[wt] = lib_id
                report.warnings.append(f"Wall type “{wt}” has no attenuation in the export; using library “{lib_id}”.")
                continue
            loss = 6.0
            report.warnings.append(f"Wall type “{wt}” has no attenuation in the export; assumed 6 dB.")
        kind, refl, color = _material_props(wt)
        base_mid = f"central_{_slug(wt)}"
        mid = base_mid
        n = 2
        while mid in used_mids:
            mid = f"{base_mid}_{n}"
            n += 1
        used_mids.add(mid)
        project.materials.append(Material(id=mid, name=f"{wt} (Central)", kind=kind, loss_db={"2.4": loss, "5": loss, "6": loss},
                                          reflection_loss_db=refl, color=color))
        mat_ids[wt] = mid
        report.materials.append({"central": wt, "central_db": loss, "material_id": mid,
                                 "loss_db": {"2.4": loss, "5": loss, "6": loss}})

    # --- floors (ordered bottom → top) ----------------------------------------
    order = sorted(range(len(fps)), key=lambda i: _level_number(fps[i].get("name", ""), i))
    building = Building(id="b_main", name=project_title)
    project.buildings = [building]
    floors_by_name: dict[str, Floor] = {}
    anchors: dict[str, list] = {}
    elevation = 0.0
    for level, i in enumerate(order):
        fp = fps[i]
        name = fp.get("name") or f"Floor {level + 1}"
        dim = (fp.get("dimensions") or [{}])[0] or {}
        unit = UNIT_M.get(str(dim.get("unit", "meters")).lower(), 1.0)
        width_m = float(dim.get("width") or 0) * unit
        length_m = float(dim.get("length") or 0) * unit
        height = floor_height_m or (float(dim.get("height") or 0) * unit) or 3.5
        image = None
        scale = 0.05
        img_key = (fp.get("map_uri") or "").rsplit("/", 1)[-1] or f"{fp.get('floor_id')}.png"
        img_bytes = images.get(img_key) or images.get(f"{fp.get('floor_id')}.png")
        if img_bytes:
            asset_id, w_px, h_px = store_image(img_bytes, img_key)
            if w_px <= 0 or h_px <= 0:
                raise ValueError(f"{name}: floor plan image has zero dimensions")
            image = FloorImage(asset_id=asset_id, width_px=w_px, height_px=h_px, mime="image/png")
            if width_m <= 0 or length_m <= 0:
                report.warnings.append(f"{name}: no dimensions in export; scale must be calibrated manually.")
                width_m, length_m = w_px * 0.05, h_px * 0.05
            scale = width_m / w_px
            sy = length_m / h_px
            if abs(scale - sy) / scale > 0.02:
                report.warnings.append(f"{name}: image aspect does not match dimensions "
                                       f"({1 / scale:.2f} vs {1 / sy:.2f} px/m); using the horizontal scale.")
        else:
            report.warnings.append(f"{name}: floor plan image not found in the export (walls and APs still imported).")
        if width_m <= 0 or length_m <= 0:
            xs: list[float] = []
            ys: list[float] = []
            for w in fp.get("wall_segments") or []:
                for key in ("start_point", "end_point"):
                    pt = w.get(key) or {}
                    try:
                        xs.append(float(pt["x"]))
                        ys.append(float(pt["y"]))
                    except (KeyError, TypeError, ValueError):
                        continue
            width_m = max(1.0, (max(xs) if xs else 50.0) * unit)
            length_m = max(1.0, (max(ys) if ys else 30.0) * unit)
        floor = Floor(id=new_id("f_"), building_id=building.id, name=name, level=level, elevation_m=round(elevation, 3),
                      floor_height_m=round(height, 3), image=image, scale_m_per_px=scale,
                      width_m=round(width_m, 3), depth_m=round(length_m, 3))
        elevation += height
        L = length_m

        def P(pt, _u=unit, _L=L):
            return (round(float(pt["x"]) * _u, 3), round(_L - float(pt["y"]) * _u, 3))

        for w in fp.get("wall_segments") or []:
            try:
                a, b = P(w["start_point"]), P(w["end_point"])
            except (KeyError, TypeError, ValueError):
                continue
            if math.hypot(a[0] - b[0], a[1] - b[1]) < 0.01:
                continue
            floor.walls.append(Wall(points=[a, b], material_id=mat_ids.get(w.get("wall_type") or "Unknown", "drywall")))
        for ca in fp.get("coverage_areas") or []:
            pts = ca.get("points") or ca.get("polygon") or ca.get("vertices") or ca.get("coordinates") or []
            poly = []
            for p in pts:
                d = _xyz(p) or p
                if isinstance(d, dict) and "x" in d and "y" in d:
                    try:
                        poly.append(P(d))
                    except (TypeError, ValueError):
                        continue
            if len(poly) >= 3:
                floor.zones.append(Zone(name=ca.get("name") or "Coverage area", kind="coverage", polygon=poly))
        anc = _anchor_transform(fp.get("reference_markers"), L, unit)
        if anc:
            anchors[floor.id] = anc
            if floor.geo is None:
                floor.geo = GeoRef(lat=anc[0][1][0], lon=anc[0][1][1], zoom=19)
        project.floors.append(floor)
        fname_key = name.strip().lower()
        if fname_key in floors_by_name:
            report.warnings.append(f"Duplicate floor name “{name}” in export; APs matching that name will be assigned to the later floor.")
        floors_by_name[fname_key] = floor
        report.walls += len(floor.walls)
        report.floors.append({"name": name, "level": level, "width_m": round(width_m, 1), "depth_m": round(length_m, 1),
                              "walls": len(floor.walls), "image": bool(image)})

    report.alignment = _align_floors(project.floors, anchors, report) if align_floors else "not aligned (disabled)"
    if align_floors and len(project.floors) > 1:
        ref = project.floors[0]
        for f in project.floors[1:]:
            ox0, oy0 = max(f.offset_x_m, ref.offset_x_m), max(f.offset_y_m, ref.offset_y_m)
            ox1 = min(f.offset_x_m + f.width_m, ref.offset_x_m + ref.width_m)
            oy1 = min(f.offset_y_m + f.depth_m, ref.offset_y_m + ref.depth_m)
            overlap = max(0.0, ox1 - ox0) * max(0.0, oy1 - oy0) / max(f.width_m * f.depth_m, 1e-9)
            if overlap < 0.5:
                report.warnings.append(f"{f.name}: the geo anchors place it {overlap:.0%} over {ref.name} "
                                       f"(offset {f.offset_x_m:.1f}, {f.offset_y_m:.1f} m). If the floors are stacked, "
                                       f"the anchors in Central may be misplaced; adjust Offset X/Y in floor properties.")

    # --- access points ---------------------------------------------------------
    for ap in doc.get("accesspoints") or []:
        fname = (ap.get("floorplan_name") or "").strip().lower()
        floor = floors_by_name.get(fname)
        if floor is None:
            report.warnings.append(f"AP {ap.get('name')}: floor “{ap.get('floorplan_name')}” not in export; skipped.")
            continue
        xyz = _xyz(ap.get("coordinates"))
        if not xyz:
            report.warnings.append(f"AP {ap.get('name')}: no coordinates; skipped.")
            continue
        unit = UNIT_M.get(str(xyz.get("unit", "meters")).lower(), 1.0)
        model_id = (ap.get("model") or "").upper().replace("APIN", "AP-").strip()
        model_id = re.sub(r"^AP-0+", "AP-", model_id)
        if not model_id.startswith("AP-") and re.match(r"^\d{3}", model_id):
            model_id = "AP-" + model_id
        if model_id not in lib.ap_models:
            base = re.match(r"^(AP-\d{3})", model_id)
            fallback = base.group(1) if base and base.group(1) in lib.ap_models else default_model
            report.warnings.append(f"AP {ap.get('name')}: model {ap.get('model')} not in library; modelled as {fallback}.")
            model_id = fallback
        model = lib.model(model_id)
        z = float(xyz.get("z") or 0) * unit
        x = round(float(xyz["x"]) * unit, 3)
        y = round(floor.depth_m - float(xyz["y"]) * unit, 3)
        radios = _radios(ap, model, lib, regulatory_domain, zero_power, report)
        floor.aps.append(AccessPoint(name=ap.get("name") or "AP", model_id=model_id, x=x, y=y,
                                     mount_height_m=round(z, 3) if z > 0.3 else 3.0, mounting=model.get("mounting", "ceiling"),
                                     radios=radios, notes="Imported from Aruba Central"))
        report.aps += 1

    for band, names in sorted(report.zero_power.items()):
        default = lib.raw["defaults"]["tx_dbm"][band]
        action = "imported as disabled" if zero_power == "disabled" else f"set to the {default:g} dBm default"
        report.warnings.insert(0, f"{len(names)} {band} GHz radio(s) have transmit power 0 in the export "
                                  f"(off, or power managed automatically by AirMatch); {action}. "
                                  f"Examples: {', '.join(names[:4])}{'…' if len(names) > 4 else ''}.")
    for band in ("2.4", "5", "6"):
        chans = [r.channel for f in project.floors for a in f.aps for r in a.radios if r.band == band and r.enabled]
        if chans:
            report.channels[band] = sorted(set(chans))
            if len(chans) >= 4 and len(set(chans)) == 1:
                report.warnings.insert(0, f"All {len(chans)} {band} GHz radios are on channel {chans[0]} in the export "
                                          f"(static values, not AirMatch's live plan). Run RF plan → Channel plan "
                                          f"before judging interference.")
    # keep interactive simulation responsive on large floors (≈ 25k grid points per floor)
    biggest = max(f.width_m * f.depth_m for f in project.floors)
    res = 0.5
    while biggest / (res * res) > 25000 and res < 2.0:
        res += 0.25
    project.settings.grid_resolution_m = res
    report.grid_resolution_m = res
    return project, report


def _radios(ap: dict, model: dict, lib: ResolvedLibrary, domain: str, zero_power: str, report: ImportReport) -> list[Radio]:
    defaults = lib.raw["defaults"]
    by_band = {}
    for r in ap.get("dot11_radios") or []:
        b = BAND.get(str(r.get("band", "")).upper())
        if b:
            by_band.setdefault(b, r)
    out: list[Radio] = []
    used_slots = set()
    # each library slot takes the Central radio for one of its bands (preferring its default band)
    for slot in model["radios"]:
        band = next((b for b in slot["bands"] if b in by_band and b not in {o.band for o in out}), None)
        src = by_band.get(band) if band else None
        band = band or slot["bands"][0]
        widths = slot["widths"].get(band, [20])
        if src is None:
            out.append(Radio(slot=slot["slot"], band=band, enabled=False, channel=defaults["channel"][band],
                             width=min(defaults["width"][band], max(widths)),
                             tx_power_dbm=min(defaults["tx_dbm"][band], model["max_tx_dbm"].get(band, 20))))
            continue
        m_w = re.search(r"\d+(?:\.\d+)?", str(src.get("channel_width") or "20"))
        width = int(round(float(m_w.group(0)))) if m_w else 20
        width = max([w for w in widths if w <= width] or [min(widths)])
        raw_ch = src.get("channel")
        try:
            channel = int(raw_ch) if raw_ch not in (None, "", "auto") else defaults["channel"][band]
        except (TypeError, ValueError):
            channel = defaults["channel"][band]
            report.warnings.append(f"AP {ap.get('name') or 'AP'}: invalid {band} GHz channel “{raw_ch}”; using default {channel}.")
        if band != "2.4" and not chn.block_valid(domain, band, channel, width, unii4=True):
            report.warnings.append(f"AP {ap.get('name') or 'AP'}: {band} GHz channel {channel}/{width} is not valid in {domain}; kept as-is.")
        raw_tx = src.get("transmit_power")
        try:
            tx = float(raw_tx) if raw_tx not in (None, "", "auto") else 0.0
        except (TypeError, ValueError):
            tx = 0.0
        enabled = True
        if tx <= 0:
            if zero_power == "disabled":
                enabled = False
            tx = min(defaults["tx_dbm"][band], model["max_tx_dbm"].get(band, 20))
            report.zero_power.setdefault(band, []).append(str(ap.get("name") or "AP"))
        out.append(Radio(slot=slot["slot"], band=band, enabled=enabled, channel=channel, width=width,
                         tx_power_dbm=min(tx, model["max_tx_dbm"].get(band, 30))))
        used_slots.add(slot["slot"])
    missing = set(by_band) - {o.band for o in out}
    if missing:
        report.warnings.append(f"AP {ap.get('name')}: model has no radio for {', '.join(sorted(missing))} GHz; ignored.")
    return out


def _align_floors(floors: list[Floor], anchors: dict, report: ImportReport) -> str:
    """Use each floor's two geo anchors to place all floors in the first anchored floor's frame."""
    anchored = [f for f in floors if f.id in anchors]
    if len(anchored) < 2:
        return "single floor" if len(floors) == 1 else "not aligned (geo anchors missing)"
    lat0, lon0 = anchors[anchored[0].id][0][1]

    def enu(lat, lon):
        return (math.radians(lon - lon0) * EARTH_R * math.cos(math.radians(lat0)), math.radians(lat - lat0) * EARTH_R)

    transforms = {}
    for f in anchored:
        (pa, ga), (pb, gb) = anchors[f.id]
        ea, eb = enu(*ga), enu(*gb)
        # app frame has y down → mirror to a right-handed frame before fitting rotation
        la, lb = (pa[0], -pa[1]), (pb[0], -pb[1])
        vl = (lb[0] - la[0], lb[1] - la[1])
        vg = (eb[0] - ea[0], eb[1] - ea[1])
        dl = math.hypot(*vl)
        dg = math.hypot(*vg)
        if dl < 1e-6 or dg < 1e-6:
            continue
        s = dg / dl
        th = math.atan2(vg[1], vg[0]) - math.atan2(vl[1], vl[0])
        transforms[f.id] = (s, th, la, ea)
    if len(transforms) < 2:
        return "not aligned (degenerate anchors)"
    ref = anchored[0]
    s0, th0, la0, ea0 = transforms[ref.id]
    for f in anchored:
        if f.id not in transforms:
            continue
        s, th, la, ea = transforms[f.id]
        dth = math.degrees((th - th0 + math.pi) % (2 * math.pi) - math.pi)
        if abs(dth) > 3:
            report.warnings.append(f"{f.name}: plan is rotated {dth:.1f}° relative to {ref.name}; floors were not "
                                   f"aligned (offsets only support translation). Align it manually with Offset X/Y.")
            continue
        if abs(s - 1) > 0.05:
            report.warnings.append(f"{f.name}: geo anchors imply a {s:.2f}× scale difference; check the floor scale.")
        # floor origin (0,0) → ENU → reference floor's frame
        ox, oy = -la[0], -la[1]  # vector from anchor A to origin in mirrored frame
        ex = ea[0] + s * (ox * math.cos(th) - oy * math.sin(th))
        ey = ea[1] + s * (ox * math.sin(th) + oy * math.cos(th))
        dx, dy = ex - ea0[0], ey - ea0[1]
        rx = (dx * math.cos(-th0) - dy * math.sin(-th0)) / s0 + la0[0]
        ry = (dx * math.sin(-th0) + dy * math.cos(-th0)) / s0 + la0[1]
        f.offset_x_m = round(rx, 3)
        f.offset_y_m = round(-ry, 3)
    return f"aligned from geo anchors (reference: {ref.name})"
