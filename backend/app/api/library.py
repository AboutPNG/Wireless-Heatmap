"""AP / material / client library endpoints and floor plan processing."""
from __future__ import annotations

import copy

from fastapi import APIRouter, Body, File, Form, HTTPException, Response, UploadFile
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..db import models as m
from ..db import repo
from ..floorplan import importers, processing
from ..library.patterns import parse_planet_msi, synthesize
from ..rf.library import load_library
from .deps import DB, read_upload_limited

router = APIRouter(prefix="/api", tags=["library"])


def merged_library(db: Session) -> dict:
    lib = copy.deepcopy(load_library())
    rows = db.execute(select(m.ApModel)).scalars().all()
    models = {x["id"]: x for x in lib["ap_models"]}
    for r in rows:
        data = dict(r.data)
        if r.is_override and r.id in models:
            base = models[r.id]
            base.update(data)
            base["customized"] = True
        else:
            data["custom"] = True
            models[r.id] = data
    lib["ap_models"] = list(models.values())
    mats = {x["id"]: x for x in lib["materials"]}
    for r in db.execute(select(m.MaterialRow)).scalars().all():
        mats[r.id] = r.data
    lib["materials"] = list(mats.values())
    return lib


@router.get("/library")
def get_library(db: Session = DB):
    return merged_library(db)


@router.get("/library/ap-models")
def list_models(db: Session = DB):
    return [{k: v for k, v in mm.items() if k != "patterns"} for mm in merged_library(db)["ap_models"]]


@router.get("/library/ap-models/{model_id}")
def get_model(model_id: str, db: Session = DB):
    for mm in merged_library(db)["ap_models"]:
        if mm["id"] == model_id:
            return mm
    raise HTTPException(404, "model not found")


@router.put("/library/ap-models/{model_id}")
def put_model(model_id: str, data: dict = Body(...), db: Session = DB):
    """Override a built-in model's parameters (partial) or create a custom model (full)."""
    builtin = {x["id"] for x in load_library()["ap_models"]}
    is_override = model_id in builtin
    if not is_override:
        for key in ("radios", "gain_dbi", "max_tx_dbm"):
            if key not in data:
                raise HTTPException(422, f"custom models need '{key}'")
        if "patterns" not in data:
            recipe = data.get("pattern_recipe", {"type": "downtilt_omni", "peak_elev_deg": -30, "beamwidth_deg": 90})
            if not isinstance(data["radios"], list) or not all(isinstance(r, dict) and isinstance(r.get("bands"), list) for r in data["radios"]):
                raise HTTPException(422, "'radios' must be a list of objects with a 'bands' list")
            bands = sorted({b for r in data["radios"] for b in r["bands"]})
            data["patterns"] = {b: synthesize(recipe, b) for b in bands}
            data["bands"] = bands
        data["id"] = model_id
    row = db.get(m.ApModel, (model_id, "default"))
    if row is None:
        db.add(m.ApModel(id=model_id, org_id="default", data=data, is_override=is_override))
    else:
        row.data = data
        row.is_override = is_override
    db.commit()
    return get_model(model_id, db)


@router.delete("/library/ap-models/{model_id}", status_code=204)
def reset_model(model_id: str, db: Session = DB):
    row = db.get(m.ApModel, (model_id, "default"))
    if row:
        db.delete(row)
        db.commit()
    return Response(status_code=204)


@router.put("/library/materials/{material_id}")
def put_material(material_id: str, data: dict = Body(...), db: Session = DB):
    data["id"] = material_id
    row = db.get(m.MaterialRow, (material_id, "default"))
    if row is None:
        db.add(m.MaterialRow(id=material_id, org_id="default", data=data))
    else:
        row.data = data
    db.commit()
    return data


@router.post("/library/antenna-pattern/parse")
async def parse_pattern(file: UploadFile = File(...)):
    text = (await read_upload_limited(file, 4 * 1024 * 1024)).decode("latin-1")
    try:
        return parse_planet_msi(text)
    except ValueError as e:
        raise HTTPException(422, str(e))


# ----------------------------------------------------------------- floor plans
@router.post("/floorplans/import", status_code=201)
async def import_floorplan(file: UploadFile = File(...), page: int = Form(0), dpi: int = Form(150),
                           layers: str = Form(""), wall_layers: str = Form(""), project_id: str | None = Form(None),
                           db: Session = DB):
    data = await read_upload_limited(file)
    dpi = max(36, min(600, dpi))
    try:
        res = importers.import_any(file.filename or "plan.png", data, page=page, dpi=dpi,
                                   layers=[x for x in layers.split(",") if x] or None,
                                   wall_layers=[x for x in wall_layers.split(",") if x] or None)
    except ValueError as e:
        raise HTTPException(422, str(e))
    except Exception as e:  # noqa: BLE001 - parsers raise many types
        raise HTTPException(422, f"could not read floor plan: {e}")
    png = res.pop("png")
    row = repo.store_asset(db, png, (file.filename or "plan") + ".png", "image/png", project_id, res["width_px"],
                           res["height_px"], meta={"source": file.filename})
    return {"asset_id": row.id, **res}


@router.post("/floorplans/{asset_id}/enhance", status_code=201)
def enhance_floorplan(asset_id: str, options: dict = Body(default={}), db: Session = DB):
    got = repo.asset_bytes(db, asset_id)
    if got is None:
        raise HTTPException(404, "asset not found")
    row, data = got
    allowed = {"grayscale", "contrast", "denoise", "remove_color", "threshold", "remove_small_px"}
    try:
        png = processing.enhance(data, **{k: v for k, v in options.items() if k in allowed})
    except (TypeError, ValueError) as e:
        raise HTTPException(422, f"invalid enhance options: {e}")
    new = repo.store_asset(db, png, "enhanced.png", "image/png", row.project_id, row.width_px, row.height_px,
                           meta={"derived_from": asset_id})
    return {"asset_id": new.id}


@router.post("/floorplans/{asset_id}/detect-walls")
def detect_walls(asset_id: str, m_per_px: float = Body(..., embed=True), min_length_m: float = Body(1.0, embed=True),
                 max_thickness_m: float = Body(0.6, embed=True), db: Session = DB):
    got = repo.asset_bytes(db, asset_id)
    if got is None:
        raise HTTPException(404, "asset not found")
    try:
        return processing.detect_walls(got[1], m_per_px, min_length_m, max_thickness_m)
    except ValueError as e:
        raise HTTPException(422, str(e))
