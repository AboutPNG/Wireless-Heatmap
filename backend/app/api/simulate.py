"""Simulation, optimisation and reporting endpoints.

Every endpoint accepts either an inline project document (so unsaved edits can
be simulated) or a ``project_id`` of a stored project.
"""
from __future__ import annotations

import asyncio
import base64
from threading import Event
from typing import Literal, Optional

import numpy as np
from fastapi import APIRouter, HTTPException, Request, Response
from starlette.concurrency import run_in_threadpool
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from ..db import repo
from ..optimize.channel_plan import plan_channels
from ..optimize.placement import PlacementCancelled, auto_place
from ..optimize.power_plan import plan_power
from ..reports import builder
from ..reports.render import render_heatmap
from ..sim.analysis import analyze_project
from ..sim.capacity import run_capacity
from ..sim.calibration import fit_survey
from ..sim.clients import generate_clients, inspect_point, simulate_clients
from ..sim.multifloor import bleed_through, mesh_links
from ..sim.roaming import roaming_analysis
from ..sim.simulation import METRICS, SimContext, radio_summary
from .deps import DB, NumpyJSONResponse, ProjectRef, check_floor, resolve_project

router = APIRouter(prefix="/api", tags=["simulation"], default_response_class=NumpyJSONResponse)
Band = Literal["2.4", "5", "6"]


class HeatmapReq(ProjectRef):
    floor_id: str
    band: Band = "5"
    metrics: list[str] = Field(default_factory=lambda: ["rssi"])
    resolution_m: Optional[float] = Field(None, gt=0, allow_inf_nan=False)
    fidelity: Literal["fast", "full"] = "full"
    include_capacity: bool = False


@router.post("/simulate/heatmap")
def heatmap(req: HeatmapReq, db: Session = DB):
    p = resolve_project(req, db)
    check_floor(p, req.floor_id)
    bad = [m for m in req.metrics if m not in METRICS]
    if bad:
        raise HTTPException(422, f"unknown metrics {bad}; valid: {METRICS}")
    ctx = SimContext(p, fidelity=req.fidelity)
    floor = p.floor(req.floor_id)
    res = req.resolution_m or p.settings.grid_resolution_m
    cells = np.ceil(floor.width_m / res) * np.ceil(floor.depth_m / res)
    radios = ctx.engine.relevant_sources(req.floor_id, None if req.include_capacity or "mlo_phy" in req.metrics else req.band)
    if cells > 1_000_000 or cells * len(radios) > 12_000_000:
        raise HTTPException(422, "Grid too large. Increase the resolution in metres per cell.")
    sim = ctx.floor_sim(req.floor_id, req.band, res)
    if req.include_capacity:
        run_capacity(ctx, req.floor_id, {b: ctx.floor_sim(req.floor_id, b, res) for b in ("2.4", "5", "6")})
    g = sim.grid
    return {
        "floor_id": req.floor_id, "band": req.band, "nx": g.nx, "ny": g.ny, "resolution_m": g.res,
        "grids": {m: base64.b64encode(np.ascontiguousarray(sim.metric_grid(m), dtype="<f4").tobytes()).decode()
                  for m in req.metrics},
        "encoding": "base64 little-endian float32, row-major (ny × nx), origin top-left",
        "stats": sim.stats(),
        "radios": [radio_summary(s) for s in sim.sources],
    }


class CalibrationReq(ProjectRef):
    floor_id: str
    band: Band


@router.post("/simulate/calibrate")
def calibrate(req: CalibrationReq, db: Session = DB):
    p = resolve_project(req, db)
    check_floor(p, req.floor_id)
    try:
        return fit_survey(p, req.floor_id, req.band)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


class PointReq(ProjectRef):
    floor_id: str
    x: float
    y: float
    client_type: str = "laptop_ax211"


@router.post("/simulate/point")
def point(req: PointReq, db: Session = DB):
    p = resolve_project(req, db)
    check_floor(p, req.floor_id)
    return inspect_point(SimContext(p), req.floor_id, req.x, req.y, req.client_type)


class GenerateSpec(BaseModel):
    count: int = Field(100, ge=1, le=50000)
    mix: dict[str, float] = Field(default_factory=lambda: {"laptop_ax211": 0.5, "phone_flagship": 0.4, "iot_1x1": 0.1})
    seed: int = 7
    region: Literal["rooms", "coverage"] = "rooms"


class ClientsReq(ProjectRef):
    floor_id: str
    clients: Optional[list[dict]] = None
    generate: Optional[GenerateSpec] = None
    include_rows: bool = True


@router.post("/simulate/clients")
def clients(req: ClientsReq, db: Session = DB):
    p = resolve_project(req, db)
    floor = check_floor(p, req.floor_id)
    if req.clients is not None:
        cl = req.clients
    elif req.generate is not None:
        cl = generate_clients(floor, req.generate.count, req.generate.mix, req.generate.seed, req.generate.region)
    else:
        cl = [c.model_dump() for c in floor.clients]
    ctx = SimContext(p, fidelity="fast")
    run_capacity(ctx, req.floor_id)
    out = simulate_clients(ctx, req.floor_id, cl)
    if not req.include_rows:
        out.pop("clients", None)
    return out


class FloorReq(ProjectRef):
    floor_id: str


@router.post("/simulate/capacity")
def capacity(req: FloorReq, db: Session = DB):
    p = resolve_project(req, db)
    check_floor(p, req.floor_id)
    return run_capacity(SimContext(p), req.floor_id)


class RoamReq(ProjectRef):
    floor_id: str
    points: list[tuple[float, float]] = Field(min_length=2)
    client_type: str = "phone_flagship"


@router.post("/simulate/roaming")
def roaming(req: RoamReq, db: Session = DB):
    p = resolve_project(req, db)
    check_floor(p, req.floor_id)
    return roaming_analysis(SimContext(p), req.floor_id, req.points, req.client_type)


class BandReq(ProjectRef):
    band: Band = "5"


@router.post("/simulate/multifloor")
def multifloor(req: BandReq, db: Session = DB):
    return bleed_through(SimContext(resolve_project(req, db), fidelity="fast"), req.band)


@router.post("/simulate/mesh")
def mesh(req: BandReq, db: Session = DB):
    return mesh_links(SimContext(resolve_project(req, db), fidelity="fast"), req.band)


class AnalysisReq(ProjectRef):
    bands: list[Band] = Field(default_factory=lambda: ["2.4", "5", "6"])
    floor_ids: Optional[list[str]] = None
    resolution_m: Optional[float] = None
    fidelity: Literal["fast", "full"] = "fast"


@router.post("/analysis")
def analysis(req: AnalysisReq, db: Session = DB):
    p = resolve_project(req, db)
    ctx = SimContext(p, fidelity=req.fidelity)
    res = req.resolution_m or max(1.0, p.settings.grid_resolution_m)
    return analyze_project(ctx, req.floor_ids, tuple(req.bands), res)


# ------------------------------------------------------------------ optimise
class PlacementReq(ProjectRef):
    floor_id: str
    mode: Literal["coverage", "capacity", "high_density", "voice"] = "coverage"
    model_id: str = "AP-635"
    target_rssi: Optional[float] = None
    coverage_goal_pct: Optional[float] = Field(None, gt=0, le=100)
    mount_height_m: float = Field(3.0, gt=0, allow_inf_nan=False)
    keep_existing: bool = True
    assign_channels: bool = True
    time_limit_s: Optional[float] = Field(None, gt=0, le=120)
    cover_no_ap_zones: bool = False


@router.post("/optimize/placement")
async def placement(req: PlacementReq, request: Request, db: Session = DB):
    p = await run_in_threadpool(resolve_project, req, db)
    check_floor(p, req.floor_id)
    stopped = Event()

    async def watch_disconnect():
        while not stopped.is_set():
            await asyncio.sleep(0.25)
            if await request.is_disconnected():
                stopped.set()

    monitor = asyncio.create_task(watch_disconnect())
    try:
        res = await run_in_threadpool(
            auto_place, p, req.floor_id, req.mode, req.model_id, req.target_rssi, req.coverage_goal_pct,
            req.mount_height_m, req.keep_existing, time_limit_s=req.time_limit_s,
            assign_channels=req.assign_channels, cover_no_ap_zones=req.cover_no_ap_zones, stopped=stopped)
    except PlacementCancelled:
        raise HTTPException(499, "placement cancelled") from None
    finally:
        stopped.set()
        monitor.cancel()
        await asyncio.gather(monitor, return_exceptions=True)
    if "error" in res:
        raise HTTPException(422, res["error"])
    return res


class ChannelReq(ProjectRef):
    band: Band = "5"
    allow_dfs: bool = True
    exclude_weather: bool = True
    unii4: bool = False
    width: int | Literal["auto"] = "auto"
    exclude: list[int] = Field(default_factory=list)
    avoid_dfs_for_voice: bool = True


@router.post("/optimize/channels")
def channels(req: ChannelReq, db: Session = DB):
    p = resolve_project(req, db)
    if req.width not in ("auto", 20, 40, 80, 160, 320) or (req.width == 320 and req.band != "6"):
        raise HTTPException(422, "Invalid channel width for this band")
    return plan_channels(p, req.band, req.allow_dfs, req.exclude_weather, req.unii4, req.width, req.exclude,
                         req.avoid_dfs_for_voice)


class PowerReq(ProjectRef):
    band: Band = "5"
    min_dbm: Optional[float] = None
    max_dbm: Optional[float] = None


@router.post("/optimize/power")
def power(req: PowerReq, db: Session = DB):
    return plan_power(resolve_project(req, db), req.band, min_dbm=req.min_dbm, max_dbm=req.max_dbm)


# ------------------------------------------------------------------ reports
class ReportReq(ProjectRef):
    options: dict = Field(default_factory=dict)


def _floor_images(p, db) -> dict[str, bytes]:
    out = {}
    for f in p.floors:
        if f.image and f.image.asset_id:
            got = repo.asset_bytes(db, f.image.asset_id)
            if got:
                out[f.id] = got[1]
    return out


MIME = {"pdf": "application/pdf",
        "docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"}


@router.post("/reports/{fmt}", response_class=Response)
def report(fmt: Literal["pdf", "docx", "xlsx"], req: ReportReq, db: Session = DB):
    p = resolve_project(req, db)
    opts = dict(req.options)
    if fmt == "xlsx":
        opts.setdefault("metrics", [])
        opts["include_requirements"] = False
    data = builder.build_report_data(p, opts, _floor_images(p, db) if fmt != "xlsx" else {})
    body = {"pdf": builder.to_pdf, "docx": builder.to_docx, "xlsx": builder.to_xlsx}[fmt](data)
    safe = "".join(c for c in p.name if c.isalnum() or c in " -_").strip() or "report"
    return Response(body, media_type=MIME[fmt], headers={"Content-Disposition": f'attachment; filename="{safe}.{fmt}"'})


class PngReq(ProjectRef):
    floor_id: str
    band: Band = "5"
    metric: str = "rssi"
    width_px: int = Field(1800, ge=400, le=6000)


@router.post("/render/heatmap.png", response_class=Response)
def heatmap_png(req: PngReq, db: Session = DB):
    p = resolve_project(req, db)
    check_floor(p, req.floor_id)
    if req.metric not in METRICS:
        raise HTTPException(422, "unknown metric")
    ctx = SimContext(p)
    sim = ctx.floor_sim(req.floor_id, req.band)
    if req.metric in ("utilization", "client_density", "capacity", "retries", "packet_loss"):
        run_capacity(ctx, req.floor_id)
    try:
        png = render_heatmap(sim, req.metric, _floor_images(p, db).get(req.floor_id), max_w=req.width_px,
                             materials=ctx.lib.materials)
    except ValueError as e:
        raise HTTPException(422, str(e))
    return Response(png, media_type="image/png")
