import base64
import io
import os
import tempfile

import numpy as np
import pytest

_tmp = tempfile.mkdtemp(prefix="arubaplan-test-")
os.environ["ARUBAPLAN_DATA_DIR"] = _tmp
os.environ["DATABASE_URL"] = f"sqlite:///{_tmp}/test.db"
os.environ["ARUBAPLAN_OPT_TIME_LIMIT"] = "8"

from fastapi.testclient import TestClient  # noqa: E402

from app.main import app  # noqa: E402
from fixtures import demo_project  # noqa: E402


@pytest.fixture(scope="module")
def client():
    with TestClient(app) as c:
        yield c


@pytest.fixture(scope="module")
def doc():
    return demo_project(2).model_dump(mode="json")


def test_health_and_library(client):
    assert client.get("/api/health").json()["ap_models"] == 30
    lib = client.get("/api/library").json()
    assert {"materials", "ap_models", "metrics", "clients", "design_profiles"} <= set(lib)


def test_project_crud_and_conflict(client, doc):
    r = client.post("/api/projects", json=doc)
    assert r.status_code == 201
    pid, v = r.json()["id"], r.json()["version"]
    got = client.get(f"/api/projects/{pid}").json()
    got["name"] = "Renamed"
    assert client.put(f"/api/projects/{pid}?expected_version={v}", json=got).json()["version"] == v + 1
    assert client.put(f"/api/projects/{pid}?expected_version={v}", json=got).status_code == 409
    assert len(client.get(f"/api/projects/{pid}/revisions").json()) == 2
    exp = client.get(f"/api/projects/{pid}/export")
    assert exp.status_code == 200
    imp = client.post("/api/projects/import", files={"file": ("x.wlanplan", exp.content)})
    assert imp.status_code == 201 and imp.json()["id"] != pid


def test_heatmap_point_clients(client, doc):
    r = client.post("/api/simulate/heatmap", json={"project": doc, "floor_id": "f1", "band": "5",
                                                    "metrics": ["rssi", "capacity"], "fidelity": "fast",
                                                    "include_capacity": True})
    assert r.status_code == 200, r.text
    body = r.json()
    arr = np.frombuffer(base64.b64decode(body["grids"]["rssi"]), dtype="<f4")
    assert arr.size == body["nx"] * body["ny"]
    pt = client.post("/api/simulate/point", json={"project": doc, "floor_id": "f1", "x": 12, "y": 7}).json()
    assert pt["bands"]["5"]["rssi"] > -60
    cl = client.post("/api/simulate/clients", json={"project": doc, "floor_id": "f1", "include_rows": False,
                                                    "generate": {"count": 2000}}).json()
    assert cl["summary"]["count"] == 2000


def test_optimizers(client, doc):
    ch = client.post("/api/optimize/channels", json={"project": doc, "band": "5"}).json()
    assert len(ch["assignments"]) == 12 and ch["cost_after"] <= ch["cost_before"]
    pw = client.post("/api/optimize/power", json={"project": doc, "band": "5"}).json()
    assert pw["coverage_pct"] >= 95
    pl = client.post("/api/optimize/placement", json={"project": doc, "floor_id": "f1", "mode": "coverage",
                                                       "keep_existing": False}).json()
    assert pl["predicted_coverage_pct"] >= 95 and 1 <= pl["ap_count"] <= 8
    ro = client.post("/api/simulate/roaming", json={"project": doc, "floor_id": "f1",
                                                    "points": [[2, 15], [58, 15]]}).json()
    assert "effectiveness" in ro
    an = client.post("/api/analysis", json={"project": doc}).json()
    assert an["kpis"]["ap_count"] == 12


def test_reports(client, doc):
    small = dict(doc)
    for fmt, magic in (("pdf", b"%PDF"), ("docx", b"PK"), ("xlsx", b"PK")):
        r = client.post(f"/api/reports/{fmt}", json={"project": small, "options": {"bands": ["5"], "metrics": ["rssi"],
                                                                                   "fidelity": "fast"}})
        assert r.status_code == 200, r.text[:300]
        assert r.content[:4].startswith(magic)
    png = client.post("/api/render/heatmap.png", json={"project": doc, "floor_id": "f1", "metric": "cci"})
    assert png.content[:4] == b"\x89PNG"


def test_floorplan_formats(client):
    from PIL import Image, ImageDraw

    img = Image.new("RGB", (800, 400), "white")
    d = ImageDraw.Draw(img)
    d.rectangle([20, 20, 780, 380], outline="black", width=8)
    d.line([(400, 20), (400, 380)], fill="black", width=6)
    buf = io.BytesIO()
    img.save(buf, "PNG")
    r = client.post("/api/floorplans/import", files={"file": ("plan.png", buf.getvalue())}).json()
    walls = client.post(f"/api/floorplans/{r['asset_id']}/detect-walls", json={"m_per_px": 0.05}).json()
    assert walls["count"] >= 4
    enh = client.post(f"/api/floorplans/{r['asset_id']}/enhance", json={"threshold": True})
    assert enh.status_code == 201
    tif = io.BytesIO()
    img.save(tif, "TIFF")
    assert client.post("/api/floorplans/import", files={"file": ("p.tiff", tif.getvalue())}).status_code == 201
    from reportlab.pdfgen import canvas
    pdf = io.BytesIO()
    c = canvas.Canvas(pdf)
    c.line(50, 50, 500, 50)
    c.save()
    rp = client.post("/api/floorplans/import", files={"file": ("p.pdf", pdf.getvalue())})
    assert rp.status_code == 201 and rp.json()["pages"] == 1
    import ezdxf
    doc = ezdxf.new()
    doc.header["$INSUNITS"] = 6
    msp = doc.modelspace()
    doc.layers.add("A-WALL")
    msp.add_lwpolyline([(0, 0), (30, 0), (30, 20), (0, 20)], close=True, dxfattribs={"layer": "A-WALL"})
    msp.add_line((15, 0), (15, 20), dxfattribs={"layer": "A-WALL"})
    s = io.StringIO()
    doc.write(s)
    rd = client.post("/api/floorplans/import", files={"file": ("p.dxf", s.getvalue().encode())}).json()
    assert rd["units"] == "meters" and len(rd["walls"]) == 5
    assert abs(rd["scale_m_per_px"] * (rd["width_px"] - 40) - 30) < 0.1


def test_antenna_pattern_parse(client):
    lines = ["NAME test", "GAIN 6 dBi", "HORIZONTAL 360"] + [f"{a} {abs(a - 180) / 18:.2f}" for a in range(360)]
    lines += ["VERTICAL 360"] + [f"{a} {min(20, abs(((a + 180) % 360) - 180) / 4):.2f}" for a in range(360)]
    r = client.post("/api/library/antenna-pattern/parse", files={"file": ("p.msi", "\n".join(lines).encode())})
    body = r.json()
    assert r.status_code == 200 and body["meta"]["gain_dbi"] == 6 and len(body["v"]) == 181


def test_multifloor_and_mesh(client, doc):
    bl = client.post("/api/simulate/multifloor", json={"project": doc, "band": "5"}).json()
    assert len(bl) == 2 and bl[0]["other_floor_radios"] == 6
    d = dict(doc)
    d["floors"] = [dict(f) for f in doc["floors"]]
    d["floors"][0]["aps"] = [dict(a) for a in doc["floors"][0]["aps"]]
    d["floors"][0]["aps"][0]["mesh_role"] = "portal"
    d["floors"][0]["aps"][1]["mesh_role"] = "point"
    d["floors"][0]["aps"][2]["mesh_role"] = "point"
    mesh = client.post("/api/simulate/mesh", json={"project": d, "band": "5"}).json()
    assert mesh["portals"] == ["AP-101"] and len(mesh["links"]) == 3
    assert mesh["paths"]["AP-103"]["hops"] >= 1


def test_spatial_tables_materialised(client, doc):
    from sqlalchemy import select
    from app.db import models as m
    from app.db.base import SessionLocal
    r = client.post("/api/projects", json=doc).json()
    with SessionLocal() as db:
        aps = db.execute(select(m.AccessPoint).where(m.AccessPoint.project_id == r["id"])).scalars().all()
        walls = db.execute(select(m.Wall).where(m.Wall.project_id == r["id"])).scalars().all()
    assert len(aps) == 12 and aps[0].geom["type"] == "Point"
    assert walls and walls[0].geom["type"] == "LineString"


def test_aruba_central_endpoint(client):
    from test_aruba_central import make_export
    r = client.post("/api/import/aruba-central", files={"file": ("Campus.zip", make_export())},
                    data={"material_mode": "central"})
    assert r.status_code == 201, r.text
    body = r.json()
    assert body["report"]["aps"] == 2 and body["report"]["walls"] == 4
    pid = body["project"]["id"]
    stored = client.get(f"/api/projects/{pid}").json()
    asset = stored["floors"][0]["image"]["asset_id"]
    assert client.get(f"/api/assets/{asset}").content[:4] == b"\x89PNG"
    assert client.post("/api/import/aruba-central", files={"file": ("x.json", b"{}")}).status_code == 422


def test_invalid_placement_and_grid_are_recoverable(client, doc):
    req = {"project": doc, "floor_id": "f1"}
    assert client.post("/api/optimize/placement", json=req | {"model_id": "missing"}).status_code == 422
    for res in (0, -1, 0.0001):
        assert client.post("/api/simulate/heatmap", json=req | {"resolution_m": res}).status_code == 422
    r = client.post("/api/simulate/heatmap", json=req | {"resolution_m": 1, "band": "6", "include_capacity": True,
                                                         "metrics": ["utilization"], "fidelity": "fast"})
    assert r.status_code == 200
    grid = np.frombuffer(base64.b64decode(r.json()["grids"]["utilization"]), dtype="<f4")
    assert grid.size == 62 * 32 and grid.max() > grid.min()


def test_calibration_and_eht_api_bounds(client, doc):
    req = {"project": doc, "band": "5", "floor_id": doc["floors"][0]["id"]}
    assert client.post("/api/simulate/calibrate", json=req).status_code == 422
    assert client.post("/api/optimize/channels", json={"project": doc, "band": "5", "width": 320}).status_code == 422
    r = client.post("/api/simulate/heatmap", json=req | {"metrics": ["mlo_phy"], "resolution_m": 2})
    assert r.status_code == 200
    assert np.max(np.frombuffer(base64.b64decode(r.json()["grids"]["mlo_phy"]), dtype="<f4")) == 0
