"""Aruba Central floor-plan export import (synthetic export mirroring Central's schema)."""
import io
import json
import math
import zipfile

import pytest
from PIL import Image

from app.integrations import aruba_central

LAT0, LON0 = 45.0, 7.0  # arbitrary reference point for the synthetic export
R = 6378137.0


def geo(e, n):
    """ENU metres → lat/lon around (LAT0, LON0)."""
    return {"latitude": LAT0 + math.degrees(n / R), "longitude": LON0 + math.degrees(e / (R * math.cos(math.radians(LAT0))))}


def make_export(shift=(10.0, 5.0)):
    # Floor 1: 40 x 20 m, north-up (Central x = east, y = north). Floor 2: 20 x 10 m, its
    # origin sits at `shift` (east, north) from floor 1's origin.
    def floor(fid, name, w, l, origin):
        ox, oy = origin
        return {"name": name, "project_name": "Test Campus", "floor_id": fid, "map_uri": f"file://images/{fid}.png",
                "dimensions": [{"width": w, "length": l, "height": 3.0, "unit": "meters"}],
                "wall_segments": [
                    {"wall_type": "Concrete", "start_point": {"x": 0, "y": 0}, "end_point": {"x": w, "y": 0}},
                    {"wall_type": "Drywall, wood door(solid)", "start_point": {"x": w / 2, "y": 0}, "end_point": {"x": w / 2, "y": l}}],
                "reference_markers": [
                    {"name": "A1", "coordinate": {"coordinate_xyz": {"x": 1, "y": 1, "z": 0, "unit": "meters"},
                                                  "coodinate_lat_long": geo(ox + 1, oy + 1)}},
                    {"name": "A2", "coordinate": {"coordinate_xyz": {"x": w - 1, "y": l - 1, "z": 0, "unit": "meters"},
                                                  "coodinate_lat_long": geo(ox + w - 1, oy + l - 1)}}],
                "coverage_areas": []}

    doc = {"floorplans": [floor("f2", "2nd fl", 20, 10, shift), floor("f1", "1st Fl", 40, 20, (0, 0))],
           "accesspoints": [
               {"name": "AP-A", "floorplan_name": "1st Fl", "model": "AP-505",
                "coordinates": [{"coordinate_xyz": {"x": 5, "y": 15, "z": 3.0, "unit": "meters"}}],
                "dot11_radios": [{"id": 1, "band": "FREQ_2.4GHZ", "channel": 6, "channel_width": "20_MHz", "transmit_power": 0},
                                 {"id": 2, "band": "FREQ_5GHZ", "channel": 36, "channel_width": "40_MHz", "transmit_power": 15}]},
               {"name": "AP-B", "floorplan_name": "2nd fl", "model": "AP-999",
                "coordinates": [{"coordinate_xyz": {"x": 10, "y": 5, "z": 3.0, "unit": "meters"}}],
                "dot11_radios": [{"id": 2, "band": "FREQ_5GHZ", "channel": 149, "channel_width": "80_MHz", "transmit_power": 17}]}],
           "wall_materials": [{"name": "Concrete", "rf_properties": {"attenuation_flat": 15.0}},
                              {"name": "Drywall, wood door(solid)", "rf_properties": {"attenuation_flat": 6.0}}]}
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("floorplans.json", json.dumps(doc))
        for fid, (w, h) in {"f1": (400, 200), "f2": (200, 100)}.items():
            ib = io.BytesIO()
            Image.new("RGB", (w, h), "white").save(ib, "PNG")
            z.writestr(f"images/{fid}.png", ib.getvalue())
    return buf.getvalue()


def build(data, **kw):
    doc, images = aruba_central.parse_export(data)
    stored = []

    def store(blob, name):
        img = Image.open(io.BytesIO(blob))
        stored.append(name)
        return f"asset_{len(stored)}", img.width, img.height

    return aruba_central.build_project(doc, images, store, **kw)


def test_import_geometry_materials_and_aps():
    p, rep = build(make_export())
    assert [f.name for f in p.floors] == ["1st Fl", "2nd fl"]  # ordered bottom → top by name
    f1, f2 = p.floors
    assert (f1.elevation_m, f2.elevation_m) == (0.0, 3.0)
    assert f1.scale_m_per_px == pytest.approx(0.1) and f1.image.width_px == 400
    # y flipped: Central y=0 (bottom) → app y = length
    concrete = next(w for w in f1.walls if w.material_id == "central_concrete")
    assert concrete.points == [(0.0, 20.0), (40.0, 20.0)]
    ap = f1.aps[0]
    assert (ap.x, ap.y, ap.mount_height_m) == (5.0, 5.0, 3.0)
    r24 = next(r for r in ap.radios if r.band == "2.4")
    r5 = next(r for r in ap.radios if r.band == "5")
    assert (r24.channel, r24.tx_power_dbm, r24.enabled) == (6, 12.0, True)  # 0 dBm → default power
    assert (r5.channel, r5.width, r5.tx_power_dbm) == (36, 40, 15.0)
    mats = {m.id: m for m in p.materials}
    assert mats["central_concrete"].loss_db == {"2.4": 15.0, "5": 15.0, "6": 15.0}
    # unknown model falls back, 80 MHz is capped to the AP-505's 80 MHz max, missing 2.4 radio disabled
    b = f2.aps[0]
    assert b.model_id == "AP-505" and any("AP-999" in w for w in rep.warnings)
    assert next(r for r in b.radios if r.band == "5").width == 80
    assert not next(r for r in b.radios if r.band == "2.4").enabled
    assert any("transmit power 0" in w for w in rep.warnings)


def test_geo_anchor_alignment():
    p, rep = build(make_export(shift=(10.0, 5.0)))
    f1, f2 = p.floors
    assert rep.alignment.startswith("aligned")
    # floor-2 origin is 10 m east and 5 m north of floor 1's origin. App frames are top-left/y-down:
    # top edges are 20 m (f1) and 5 + 10 = 15 m (f2) north of f1's origin → f2 is 5 m lower in app y.
    assert f2.offset_x_m == pytest.approx(10.0, abs=0.05)
    assert f2.offset_y_m == pytest.approx(5.0, abs=0.05)


def test_library_material_mode_and_disabled_zero_power():
    p, _ = build(make_export(), material_mode="library", zero_power="disabled")
    ids = {w.material_id for f in p.floors for w in f.walls}
    assert ids == {"reinforced_concrete", "drywall"} and not p.materials
    assert not next(r for r in p.floors[0].aps[0].radios if r.band == "2.4").enabled


def test_rejects_non_central_files():
    with pytest.raises(ValueError):
        aruba_central.parse_export(json.dumps({"hello": 1}).encode())
