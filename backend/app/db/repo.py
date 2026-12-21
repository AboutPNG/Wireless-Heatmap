"""Project persistence with optimistic concurrency and spatial materialisation."""
from __future__ import annotations

import hashlib
import mimetypes
import os
import re
import tempfile
import uuid
from datetime import datetime, timezone

from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from ..config import settings
from ..sim.model import Project as ProjectDoc
from . import models as m


class VersionConflict(Exception):
    def __init__(self, current: int):
        super().__init__(f"version conflict, current version is {current}")
        self.current = current


def _line(points):
    return {"type": "LineString", "coordinates": [list(p) for p in points]}


def _poly(points):
    pts = [list(p) for p in points]
    if pts and pts[0] != pts[-1]:
        pts.append(pts[0])
    return {"type": "Polygon", "coordinates": [pts]}


def _materialise(db: Session, doc: ProjectDoc) -> None:
    pid = doc.id
    for tbl in (m.Building, m.Floor, m.Wall, m.Obstacle, m.Zone, m.Room, m.AccessPoint):
        db.execute(delete(tbl).where(tbl.project_id == pid))
    for b in doc.buildings:
        db.add(m.Building(id=b.id, project_id=pid, name=b.name, address=b.address))
    for f in doc.floors:
        db.add(m.Floor(id=f.id, project_id=pid, building_id=f.building_id, name=f.name, level=f.level,
                       elevation_m=f.elevation_m, floor_height_m=f.floor_height_m, scale_m_per_px=f.scale_m_per_px,
                       width_m=f.width_m, depth_m=f.depth_m, image_asset_id=f.image.asset_id if f.image else None,
                       outdoor=f.outdoor,
                       footprint=_poly([(0, 0), (f.width_m, 0), (f.width_m, f.depth_m), (0, f.depth_m)])))
        for w in f.walls:
            if len(w.points) >= 2:
                db.add(m.Wall(id=w.id, project_id=pid, floor_id=f.id, material_id=w.material_id, layers=w.layers,
                              bottom_m=w.bottom_m, top_m=w.top_m, geom=_line(w.points)))
        for o in f.obstacles:
            if len(o.polygon) >= 3:
                db.add(m.Obstacle(id=o.id, project_id=pid, floor_id=f.id, name=o.name, material_id=o.material_id,
                                  mode=o.mode, geom=_poly(o.polygon)))
        for z in f.zones:
            if len(z.polygon) >= 3:
                db.add(m.Zone(id=z.id, project_id=pid, floor_id=f.id, name=z.name, kind=z.kind, profile=z.profile,
                              geom=_poly(z.polygon)))
        for r in f.rooms:
            if len(r.polygon) >= 3:
                db.add(m.Room(id=r.id, project_id=pid, floor_id=f.id, name=r.name, people=r.people,
                              devices_per_person=r.devices_per_person, client_mix=r.client_mix,
                              app_profile=r.app_profile, active_ratio=r.active_ratio, geom=_poly(r.polygon)))
        for a in f.aps:
            db.add(m.AccessPoint(id=a.id, project_id=pid, floor_id=f.id, name=a.name, model_id=a.model_id,
                                 mount_height_m=a.mount_height_m, azimuth_deg=a.azimuth_deg, mounting=a.mounting,
                                 radios=[r.model_dump() for r in a.radios],
                                 geom={"type": "Point", "coordinates": [a.x, a.y]}))


def list_projects(db: Session) -> list[dict]:
    rows = db.execute(select(m.Project).where(m.Project.deleted_at.is_(None)).order_by(m.Project.updated_at.desc()))
    return [{"id": p.id, "name": p.name, "customer": p.customer, "version": p.version,
             "regulatory_domain": p.regulatory_domain, "design_profile": p.design_profile,
             "ap_count": p.ap_count, "floor_count": p.floor_count,
             "updated_at": p.updated_at.isoformat() if p.updated_at else None} for p in rows.scalars()]


def get_project(db: Session, project_id: str) -> ProjectDoc | None:
    row = db.get(m.Project, project_id)
    if row is None or row.deleted_at is not None:
        return None
    doc = ProjectDoc.model_validate(row.document)
    doc.version = row.version
    return doc


def save_project(db: Session, doc: ProjectDoc, expected_version: int | None = None, message: str = "") -> ProjectDoc:
    stmt = select(m.Project).where(m.Project.id == doc.id)
    if db.bind is not None and db.bind.dialect.name == "postgresql":
        stmt = stmt.with_for_update()
    row = db.execute(stmt).scalar_one_or_none()
    if row is not None and expected_version is not None and row.version != expected_version:
        raise VersionConflict(row.version)
    new_version = (row.version if row else 0) + 1
    doc.version = new_version
    payload = doc.model_dump(mode="json")
    ap_count = sum(len(f.aps) for f in doc.floors)
    if row is None:
        row = m.Project(id=doc.id, name=doc.name, customer=payload["customer"], document=payload,
                        regulatory_domain=doc.regulatory_domain, design_profile=doc.design_profile,
                        version=new_version, ap_count=ap_count, floor_count=len(doc.floors))
        db.add(row)
    else:
        row.name = doc.name
        row.customer = payload["customer"]
        row.document = payload
        row.version = new_version
        row.regulatory_domain = doc.regulatory_domain
        row.design_profile = doc.design_profile
        row.ap_count = ap_count
        row.floor_count = len(doc.floors)
        row.updated_at = datetime.now(timezone.utc)
    db.flush()
    db.add(m.ProjectRevision(project_id=doc.id, version=new_version, document=payload, message=message))
    _materialise(db, doc)
    db.commit()
    return doc


def delete_project(db: Session, project_id: str) -> bool:
    row = db.get(m.Project, project_id)
    if row is None:
        return False
    row.deleted_at = datetime.now(timezone.utc)
    db.commit()
    return True


def list_revisions(db: Session, project_id: str) -> list[dict]:
    rows = db.execute(select(m.ProjectRevision.version, m.ProjectRevision.message, m.ProjectRevision.created_at)
                      .where(m.ProjectRevision.project_id == project_id)
                      .order_by(m.ProjectRevision.version.desc()).limit(200))
    return [{"version": v, "message": msg, "created_at": c.isoformat() if c else None} for v, msg, c in rows]


def get_revision(db: Session, project_id: str, version: int) -> ProjectDoc | None:
    row = db.execute(select(m.ProjectRevision).where(m.ProjectRevision.project_id == project_id,
                                                     m.ProjectRevision.version == version)).scalar_one_or_none()
    return ProjectDoc.model_validate(row.document) if row else None


# ------------------------------------------------------------------ assets
def _safe_ext(raw: str) -> str:
    return re.sub(r"[^a-z0-9]", "", raw.lower())[:8] or "bin"


def store_asset(db: Session, data: bytes, filename: str, mime: str | None = None, project_id: str | None = None,
                width_px: int | None = None, height_px: int | None = None, meta: dict | None = None) -> m.Asset:
    sha = hashlib.sha256(data).hexdigest()
    asset_id = uuid.uuid4().hex
    ext = _safe_ext(filename.rsplit(".", 1)[-1] if "." in filename else "bin")
    path = settings.assets_dir / f"{sha}.{ext}"
    if not path.exists():
        fd, tmp_name = tempfile.mkstemp(dir=settings.assets_dir, prefix=".tmp_")
        try:
            with os.fdopen(fd, "wb") as f:
                f.write(data)
            os.replace(tmp_name, path)
        except Exception:
            if os.path.exists(tmp_name):
                os.unlink(tmp_name)
            raise
    mime = mime or mimetypes.guess_type(filename)[0] or "application/octet-stream"
    row = m.Asset(id=asset_id, project_id=project_id, filename=filename, mime=mime, size=len(data), sha256=sha,
                  width_px=width_px, height_px=height_px, meta=(meta or {}) | {"ext": ext})
    db.add(row)
    db.commit()
    return row


def asset_bytes(db: Session, asset_id: str) -> tuple[m.Asset, bytes] | None:
    row = db.get(m.Asset, asset_id)
    if row is None:
        return None
    ext = _safe_ext(str((row.meta or {}).get("ext", "bin")))
    path = settings.assets_dir / f"{row.sha256}.{ext}"
    if not path.exists():
        return None
    return row, path.read_bytes()
