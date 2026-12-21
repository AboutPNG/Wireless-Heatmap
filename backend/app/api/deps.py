from __future__ import annotations

import hmac
import json
import math
from typing import Any, Optional

import numpy as np
from fastapi import Depends, Header, HTTPException, UploadFile
from fastapi.responses import JSONResponse
from pydantic import BaseModel
from sqlalchemy.orm import Session

from ..config import settings
from ..db import repo
from ..db.base import get_session
from ..sim.model import Project


def _np_default(o):
    if isinstance(o, np.integer):
        return int(o)
    if isinstance(o, np.floating):
        v = float(o)
        return None if math.isnan(v) or math.isinf(v) else v
    if isinstance(o, np.ndarray):
        return o.tolist()
    if isinstance(o, np.bool_):
        return bool(o)
    raise TypeError(f"not JSON serialisable: {type(o)}")


def _clean(o):
    if isinstance(o, float) and (math.isnan(o) or math.isinf(o)):
        return None
    if isinstance(o, dict):
        return {k: _clean(v) for k, v in o.items()}
    if isinstance(o, (list, tuple)):
        return [_clean(v) for v in o]
    return o


class NumpyJSONResponse(JSONResponse):
    def render(self, content: Any) -> bytes:
        return json.dumps(_clean(content), default=_np_default, ensure_ascii=False, separators=(",", ":")).encode()


def require_api_key(x_api_key: Optional[str] = Header(default=None)):
    if settings.api_key and not (x_api_key and hmac.compare_digest(x_api_key, settings.api_key)):
        raise HTTPException(status_code=401, detail="invalid or missing X-API-Key")


async def read_upload_limited(file: UploadFile, max_bytes: int | None = None) -> bytes:
    limit = max_bytes if max_bytes is not None else settings.max_upload_mb * 1024 * 1024
    chunks: list[bytes] = []
    total = 0
    while True:
        chunk = await file.read(1024 * 1024)
        if not chunk:
            break
        total += len(chunk)
        if total > limit:
            raise HTTPException(413, f"file exceeds {max(1, limit // (1024 * 1024))} MB")
        chunks.append(chunk)
    return b"".join(chunks)


class ProjectRef(BaseModel):
    """Either an inline project document (unsaved edits) or a stored project id."""
    project: Optional[Project] = None
    project_id: Optional[str] = None


def resolve_project(ref: ProjectRef, db: Session) -> Project:
    if ref.project is not None:
        return ref.project
    if ref.project_id:
        p = repo.get_project(db, ref.project_id)
        if p is None:
            raise HTTPException(404, "project not found")
        return p
    raise HTTPException(422, "provide 'project' or 'project_id'")


def check_floor(project: Project, floor_id: str):
    try:
        return project.floor(floor_id)
    except KeyError:
        raise HTTPException(404, f"floor {floor_id} not found")


DB = Depends(get_session)
