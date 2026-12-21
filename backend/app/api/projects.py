"""Project CRUD, revisions, import/export and asset storage."""
from __future__ import annotations

import io
import json
import re
import zipfile

from fastapi import APIRouter, File, Form, HTTPException, Query, Response, UploadFile
from sqlalchemy.orm import Session

from ..db import repo
from ..sim.model import Building, Floor, Project, new_id
from .deps import DB, read_upload_limited

router = APIRouter(prefix="/api", tags=["projects"])

_MAX_ZIP_ENTRIES = 500
_MAX_ZIP_TOTAL_BYTES = 256 * 1024 * 1024
_MAX_ZIP_ENTRY_BYTES = 64 * 1024 * 1024


def _read_zip_entry(z: zipfile.ZipFile, name: str, limit: int = _MAX_ZIP_ENTRY_BYTES) -> bytes:
    with z.open(name) as f:
        chunks: list[bytes] = []
        total = 0
        while True:
            chunk = f.read(1024 * 1024)
            if not chunk:
                break
            total += len(chunk)
            if total > limit:
                raise HTTPException(413, f"archive entry '{name}' exceeds size limit")
            chunks.append(chunk)
        return b"".join(chunks)


@router.get("/projects")
def list_projects(db: Session = DB):
    return repo.list_projects(db)


@router.post("/projects", status_code=201)
def create_project(project: Project | None = None, db: Session = DB):
    doc = project or Project()
    if not doc.id or repo.get_project(db, doc.id) is not None:
        doc.id = new_id("prj_")
    if not doc.buildings:
        doc.buildings = [Building(name="Main Building")]
    if not doc.floors:
        doc.floors = [Floor(name="Floor 1", building_id=doc.buildings[0].id)]
    return repo.save_project(db, doc, message="created").model_dump(mode="json")


@router.get("/projects/{project_id}")
def get_project(project_id: str, db: Session = DB):
    p = repo.get_project(db, project_id)
    if p is None:
        raise HTTPException(404, "project not found")
    return p.model_dump(mode="json")


@router.put("/projects/{project_id}")
def save_project(project_id: str, project: Project, expected_version: int | None = Query(None),
                 message: str = Query(""), db: Session = DB):
    if project.id != project_id:
        raise HTTPException(400, "project id mismatch")
    try:
        saved = repo.save_project(db, project, expected_version, message)
    except repo.VersionConflict as e:
        raise HTTPException(409, {"message": "project was modified by someone else", "current_version": e.current})
    return {"id": saved.id, "version": saved.version}


@router.delete("/projects/{project_id}", status_code=204)
def delete_project(project_id: str, db: Session = DB):
    if not repo.delete_project(db, project_id):
        raise HTTPException(404, "project not found")
    return Response(status_code=204)


@router.get("/projects/{project_id}/revisions")
def revisions(project_id: str, db: Session = DB):
    return repo.list_revisions(db, project_id)


@router.get("/projects/{project_id}/revisions/{version}")
def revision(project_id: str, version: int, db: Session = DB):
    doc = repo.get_revision(db, project_id, version)
    if doc is None:
        raise HTTPException(404, "revision not found")
    return doc.model_dump(mode="json")


@router.post("/projects/{project_id}/restore/{version}")
def restore(project_id: str, version: int, db: Session = DB):
    doc = repo.get_revision(db, project_id, version)
    if doc is None:
        raise HTTPException(404, "revision not found")
    saved = repo.save_project(db, doc, None, f"restored v{version}")
    return {"id": saved.id, "version": saved.version}


@router.post("/projects/{project_id}/duplicate", status_code=201)
def duplicate(project_id: str, db: Session = DB):
    doc = repo.get_project(db, project_id)
    if doc is None:
        raise HTTPException(404, "project not found")
    doc.id = new_id("prj_")
    doc.version = 0
    doc.name = f"{doc.name} (copy)"
    return repo.save_project(db, doc, message=f"duplicated from {project_id}").model_dump(mode="json")


@router.get("/projects/{project_id}/export")
def export_project(project_id: str, db: Session = DB):
    doc = repo.get_project(db, project_id)
    if doc is None:
        raise HTTPException(404, "project not found")
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("project.json", json.dumps(doc.model_dump(mode="json"), indent=1))
        for f in doc.floors:
            if f.image and f.image.asset_id:
                got = repo.asset_bytes(db, f.image.asset_id)
                if got:
                    row, data = got
                    ext = re.sub(r"[^a-z0-9]", "", str((row.meta or {}).get("ext", "png")).lower()) or "png"
                    z.writestr(f"assets/{f.image.asset_id}.{ext}", data)
    safe = "".join(c for c in doc.name if c.isalnum() or c in " -_").strip() or "project"
    return Response(buf.getvalue(), media_type="application/zip",
                    headers={"Content-Disposition": f'attachment; filename="{safe}.wlanplan"'})


@router.post("/projects/import", status_code=201)
async def import_project(file: UploadFile = File(...), db: Session = DB):
    data = await read_upload_limited(file)
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as z:
            names = z.namelist()
            if len(names) > _MAX_ZIP_ENTRIES:
                raise HTTPException(413, "archive contains too many entries")
            if "project.json" not in names:
                raise ValueError("missing project.json")
            doc = Project.model_validate_json(_read_zip_entry(z, "project.json"))
            asset_blobs: list[tuple[str, str, bytes]] = []
            total = 0
            for name in names:
                if not name.startswith("assets/") or name.endswith("/"):
                    continue
                rel = name.split("/", 1)[1]
                if not rel or "/" in rel or ".." in rel:
                    continue
                blob = _read_zip_entry(z, name)
                total += len(blob)
                if total > _MAX_ZIP_TOTAL_BYTES:
                    raise HTTPException(413, "archive exceeds uncompressed size limit")
                old = rel.rsplit(".", 1)[0]
                asset_blobs.append((old, rel, blob))
    except HTTPException:
        raise
    except Exception as e:  # noqa: BLE001
        raise HTTPException(400, f"not a valid .wlanplan file: {e}")
    if not doc.id or repo.get_project(db, doc.id) is not None:
        doc.id = new_id("prj_")
    doc.version = 0
    remap = {}
    for old, rel, blob in asset_blobs:
        row = repo.store_asset(db, blob, rel, project_id=doc.id)
        remap[old] = row.id
    for f in doc.floors:
        if f.image and f.image.asset_id in remap:
            f.image.asset_id = remap[f.image.asset_id]
    return repo.save_project(db, doc, message="imported").model_dump(mode="json")


@router.post("/assets", status_code=201)
async def upload_asset(file: UploadFile = File(...), project_id: str | None = Form(None), db: Session = DB):
    data = await read_upload_limited(file)
    row = repo.store_asset(db, data, file.filename or "upload.bin", file.content_type, project_id)
    return {"id": row.id, "mime": row.mime, "size": row.size}


@router.get("/assets/{asset_id}")
def get_asset(asset_id: str, db: Session = DB):
    got = repo.asset_bytes(db, asset_id)
    if got is None:
        raise HTTPException(404, "asset not found")
    row, data = got
    return Response(data, media_type=row.mime, headers={"Cache-Control": "public, max-age=31536000, immutable"})
