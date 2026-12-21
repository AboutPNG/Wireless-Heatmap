"""Third-party design imports."""
from __future__ import annotations

import io
from dataclasses import asdict

from fastapi import APIRouter, File, Form, HTTPException, UploadFile
from PIL import Image
from sqlalchemy.orm import Session

from ..db import repo
from ..floorplan.importers import MAX_PIXELS
from ..integrations import aruba_central
from .deps import DB, read_upload_limited

router = APIRouter(prefix="/api/import", tags=["import"])


@router.post("/aruba-central", status_code=201)
async def import_aruba_central(file: UploadFile = File(..., description="Central floor-plan export (.zip, or floorplans.json)"),
                               project_name: str = Form(""),
                               material_mode: str = Form("central", description="central = keep Central's flat dB values; "
                                                                               "library = map to frequency-dependent built-ins"),
                               zero_power: str = Form("default", description="radios exported with 0 dBm: default power or disabled"),
                               floor_height_m: float | None = Form(None),
                               regulatory_domain: str = Form("US"),
                               align_floors: bool = Form(True),
                               db: Session = DB):
    data = await read_upload_limited(file)
    if material_mode not in ("central", "library") or zero_power not in ("default", "disabled"):
        raise HTTPException(422, "material_mode must be central|library and zero_power default|disabled")
    try:
        doc, images = aruba_central.parse_export(data, file.filename or "export.zip")
    except (ValueError, KeyError) as e:
        raise HTTPException(422, str(e))
    except Exception as e:  # noqa: BLE001 - corrupt zip / json
        raise HTTPException(422, f"could not read export: {e}")

    def store_image(blob: bytes, name: str):
        with Image.open(io.BytesIO(blob)) as img:
            w, h = img.size
            if w * h > MAX_PIXELS:
                raise ValueError(f"image '{name}' exceeds maximum pixel limit")
            if img.format != "PNG":
                buf = io.BytesIO()
                img.save(buf, "PNG")
                blob = buf.getvalue()
        row = repo.store_asset(db, blob, name if name.lower().endswith(".png") else name + ".png", "image/png", None, w, h,
                               meta={"source": "aruba-central"})
        return row.id, w, h

    try:
        project, report = aruba_central.build_project(
            doc, images, store_image, project_name=project_name or None, material_mode=material_mode,
            zero_power=zero_power, floor_height_m=floor_height_m, regulatory_domain=regulatory_domain,
            align_floors=align_floors)
    except ValueError as e:
        raise HTTPException(422, str(e))
    saved = repo.save_project(db, project, message=f"imported from Aruba Central ({file.filename})")
    return {"project": saved.model_dump(mode="json"), "report": asdict(report)}
