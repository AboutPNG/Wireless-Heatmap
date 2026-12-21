"""Regression tests for security, crash, and calculation fixes."""
from __future__ import annotations

import io
import json
import os
import tempfile
import zipfile

import numpy as np
import pytest
from openpyxl import load_workbook
from PIL import Image

_tmp = tempfile.mkdtemp(prefix="arubaplan-reg-")
os.environ["ARUBAPLAN_DATA_DIR"] = _tmp
os.environ["DATABASE_URL"] = f"sqlite:///{_tmp}/reg.db"

from fastapi.testclient import TestClient  # noqa: E402

from app.config import settings  # noqa: E402
from app.floorplan.importers import DXF_UNITS, import_dxf  # noqa: E402
from app.floorplan.processing import detect_walls  # noqa: E402
from app.integrations import aruba_central  # noqa: E402
from app.library.patterns import parse_planet_msi  # noqa: E402
from app.main import app  # noqa: E402
from app.optimize.channel_plan import plan_channels, recommend_24_disable  # noqa: E402
from app.optimize.power_plan import plan_power  # noqa: E402
from app.reports import builder  # noqa: E402
from app.rf import channels as chn  # noqa: E402
from app.rf.geometry import polygon_centroid  # noqa: E402
from app.sim.analysis import analyze_project, ap_inventory  # noqa: E402
from app.sim.capacity import run_capacity  # noqa: E402
from app.sim.clients import generate_clients, simulate_clients  # noqa: E402
from app.sim.model import AccessPoint, Floor, Project, Radio, Room, Zone  # noqa: E402
from app.sim.multifloor import mesh_links  # noqa: E402
from app.sim.roaming import simulate_walk  # noqa: E402
from app.sim.simulation import SimContext  # noqa: E402
from fixtures import school_project  # noqa: E402


def test_health_exempt_from_api_key_and_auth_enforced():
    old = settings.api_key
    settings.api_key = "secret-key-123"
    try:
        with TestClient(app) as c:
            assert c.get("/api/health").status_code == 200
            assert c.get("/api/projects").status_code == 401
            assert c.get("/api/projects", headers={"X-API-Key": "wrong"}).status_code == 401
            assert c.get("/api/projects", headers={"X-API-Key": "secret-key-123"}).status_code == 200
    finally:
        settings.api_key = old


def test_report_xml_escape_and_excel_formula_injection():
    p = school_project(1)
    p.name = 'R&D <Lab> "=1+1"'
    p.customer.name = "=HYPERLINK(\"http://evil.example\")"
    p.floors[0].aps[0].name = "+CMD|'/C calc'!A0"
    data = builder.build_report_data(p, {"bands": ["5"], "metrics": [], "include_requirements": False}, {})
    assert data.figures == []  # metrics=[] must not fall back to DEFAULT_METRICS
    pdf = builder.to_pdf(data)
    assert pdf[:4] == b"%PDF"
    xlsx = builder.to_xlsx(data)
    wb = load_workbook(io.BytesIO(xlsx))
    ws = wb["AP Inventory"]
    ap_names = [row[0].value for row in ws.iter_rows(min_row=2)]
    assert any(isinstance(n, str) and n.startswith("'+CMD") for n in ap_names)


def test_empty_coverage_mask_does_not_crash_analysis_or_24_disable():
    p = school_project(1)
    f = p.floors[0]
    f.zones = [Zone(kind="exclusion", polygon=[(0, 0), (f.width_m, 0), (f.width_m, f.depth_m), (0, f.depth_m)])]
    ctx = SimContext(p, fidelity="fast")
    an = analyze_project(ctx, bands=("2.4", "5"))
    assert an["kpis"]["area_m2"] > 0 or an["kpis"]["coverage_score"] == 0.0
    assert recommend_24_disable(ctx) == []


def test_capacity_distinct_radios_with_identical_position():
    # Two APs placed at the exact same coordinates must not collide on RadioSource.key
    f = Floor(
        id="f1", width_m=20, depth_m=20,
        aps=[
            AccessPoint(id="ap1", name="AP-1", model_id="AP-635", x=10, y=10,
                        radios=[Radio(slot=1, band="5", channel=36, width=40, tx_power_dbm=15)]),
            AccessPoint(id="ap2", name="AP-2", model_id="AP-635", x=10, y=10,
                        radios=[Radio(slot=1, band="5", channel=36, width=40, tx_power_dbm=15)]),
        ],
        rooms=[Room(id="r1", name="R1", polygon=[(0, 0), (20, 0), (20, 20), (0, 20)], people=10, devices_per_person=1)],
    )
    cap = run_capacity(SimContext(Project(floors=[f]), fidelity="fast"), "f1")
    keys = [r["key"] for r in cap["radios"]]
    assert len(keys) == 2 and len(set(keys)) == 2


def test_unconnected_client_defaults_and_generate_clients_edge_cases():
    f = Floor(id="f1", width_m=20, depth_m=20,
              aps=[AccessPoint(id="ap1", name="AP-1", model_id="AP-635", x=10, y=10,
                               radios=[Radio(slot=2, band="6", channel=5, width=80, tx_power_dbm=15)])],
              rooms=[Room(id="r1", name="Line", polygon=[(5, 5), (6, 5), (7, 5)])])  # zero-area polygon
    cl = generate_clients(f, 10, {"iot_1x1": 0.0}, seed=1, region="rooms")
    assert len(cl) == 10
    res = simulate_clients(SimContext(Project(floors=[f]), fidelity="fast"), "f1",
                           [{"id": "c1", "type_id": "iot_1x1", "x": 10, "y": 10}])
    row = res["clients"][0]
    assert row["rssi"] == -120.0 and row["retry_pct"] == 100.0 and row["loss_pct"] == 100.0


def test_channel_eirp_bonded_and_power_plan_max_dbm():
    # 5 GHz 160 MHz primary 36 spans UNII-1 + DFS UNII-2A (max 30 dBm in US, not 36 dBm)
    assert chn.max_eirp_dbm("US", "5", 36, 160) == 30.0
    assert chn.overlap_factor(5180, 0, 5180, 20) == 0.0
    p = school_project(1)
    pw = plan_power(p, "5", max_dbm=12.0)
    assert all(c["tx_power_dbm"] <= 12.0 for c in pw["changes"])
    assert all(c["ap_id"] for c in pw["balanced_24"])
    inv = ap_inventory(SimContext(p))
    assert all(r["eirp_dbm"] <= chn.max_eirp_dbm("US", r["band"], r["channel"], r["width"]) + 1e-6
               for a in inv for r in a["radios"])
    with pytest.raises(ValueError):
        plan_channels(p, "5", width=33)


def test_patterns_processing_dxf_and_geometry_guards():
    assert polygon_centroid([]) == (0.0, 0.0)
    assert DXF_UNITS[8] == pytest.approx(2.54e-8)
    assert DXF_UNITS[9] == pytest.approx(2.54e-5)
    with pytest.raises(ValueError):
        parse_planet_msi("NAME bad\nGAIN N/A\nHORIZONTAL 360\n0 0\nVERTICAL 360\n0 0\n")
    buf = io.BytesIO()
    Image.new("RGB", (64, 64), "white").save(buf, "PNG")
    with pytest.raises(ValueError):
        detect_walls(buf.getvalue(), 0.0)
    with pytest.raises(ValueError):
        detect_walls(buf.getvalue(), -1.0)
    import ezdxf
    d = ezdxf.new()
    d.header["$INSUNITS"] = 6
    d.modelspace().add_arc((10, 10), 5, start_angle=0, end_angle=1e8)
    s = io.StringIO()
    d.write(s)
    out = import_dxf(s.getvalue().encode())
    assert out["segments"] <= 360


def test_aruba_central_float_width_and_apin_model():
    doc = {
        "floorplans": [{"name": "Floor 1", "floor_id": "f1",
                        "dimensions": [{"width": 20, "length": 10, "height": 3, "unit": "meters"}],
                        "wall_segments": []}],
        "accesspoints": [{"name": None, "floorplan_name": "Floor 1", "model": "APIN0505",
                          "coordinates": [{"coordinate_xyz": {"x": 5, "y": 5, "z": 3, "unit": "meters"}}],
                          "dot11_radios": [{"id": 1, "band": "FREQ_5GHZ", "channel": "auto",
                                            "channel_width": "20.0", "transmit_power": 0}]}],
        "wall_materials": [],
    }
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("floorplans.json", json.dumps(doc))
    parsed, imgs = aruba_central.parse_export(buf.getvalue())
    proj, rep = aruba_central.build_project(parsed, imgs, lambda b, n: ("a", 100, 50))
    ap = proj.floors[0].aps[0]
    assert ap.model_id == "AP-505"
    r5 = next(r for r in ap.radios if r.band == "5")
    assert r5.width == 20 and rep.zero_power["5"] == ["AP"]


def test_roaming_below_pct_bounded_and_mesh_no_self_links():
    p = school_project(1)
    ctx = SimContext(p, fidelity="fast")
    # Very short diagonal segments (< step_m) must never exceed 100% below requirement
    res = simulate_walk(ctx, "f1", [(1, 1), (1.1, 1.1), (1.2, 1.1), (1.3, 1.2)], "phone_flagship",
                        {"11k": True, "11v": True, "11r": True}, min_rssi=0.0)
    assert res["below_requirement_pct"] <= 100.0
    p.floors[0].aps[0].mesh_role = "portal"
    p.floors[0].aps[1].mesh_role = "point"
    mesh = mesh_links(ctx, "5")
    assert all(lk["a_id"] != lk["b_id"] for lk in mesh["links"])
    assert len(mesh["links"]) == 1
