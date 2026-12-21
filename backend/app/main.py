"""FastAPI application entry point.

Run (dev):  uvicorn app.main:app --reload --port 8000   (from backend/)
"""
from __future__ import annotations

import logging
import time
from contextlib import asynccontextmanager

from fastapi import Depends, FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from .api import integrations, library, projects, simulate
from .api.deps import require_api_key
from .config import settings
from .db.base import init_db
from .rf.library import load_library

log = logging.getLogger("wireless_planner")
logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")


@asynccontextmanager
async def _lifespan(_app: FastAPI):
    init_db()
    load_library()
    log.info("database: %s", settings.database_url.split("@")[-1])
    yield


app = FastAPI(
    title="Wireless Planner – Predictive Wi-Fi Design API",
    version="1.0.0",
    description="Predictive RF planning, simulation and reporting for HPE Aruba Networking 500/600 series "
                "access points. All coordinates are metres in floor-local space (origin top-left, +y down).",
    lifespan=_lifespan,
)
app.add_middleware(CORSMiddleware, allow_origins=settings.cors_origins, allow_methods=["*"], allow_headers=["*"],
                   expose_headers=["Content-Disposition"])
app.add_middleware(GZipMiddleware, minimum_size=2048)


@app.middleware("http")
async def timing(request: Request, call_next):
    t0 = time.perf_counter()
    response = await call_next(request)
    response.headers["Server-Timing"] = f"app;dur={(time.perf_counter() - t0) * 1000:.1f}"
    return response


@app.exception_handler(Exception)
async def unhandled(request: Request, exc: Exception):
    log.exception("unhandled error on %s %s", request.method, request.url.path)
    return JSONResponse(status_code=500, content={"detail": "internal server error"})


@app.get("/api/health", tags=["meta"])
def health():
    lib = load_library()
    return {"status": "ok", "library_version": lib["version"], "ap_models": len(lib["ap_models"]),
            "database": settings.database_url.split(":", 1)[0]}


_auth = [Depends(require_api_key)]
app.include_router(projects.router, dependencies=_auth)
app.include_router(library.router, dependencies=_auth)
app.include_router(simulate.router, dependencies=_auth)
app.include_router(integrations.router, dependencies=_auth)

# Serve the built frontend (single-page app) when present.
if settings.frontend_dist.exists():
    _dist_root = settings.frontend_dist.resolve()
    _assets_dir = _dist_root / "assets"
    if _assets_dir.is_dir():
        app.mount("/assets", StaticFiles(directory=_assets_dir), name="static")

    @app.get("/{path:path}", include_in_schema=False)
    def spa(path: str):
        if path:
            candidate = (_dist_root / path).resolve()
            if candidate.is_relative_to(_dist_root) and candidate.is_file():
                return FileResponse(candidate)
        return FileResponse(_dist_root / "index.html")
