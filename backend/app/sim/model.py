"""Project document model (the design file).

All geometry is in **meters, floor-local coordinates** with the origin at the
top-left of the floor plan image and +y pointing down (image convention).
Building-level alignment between floors is done with ``offset_x_m/offset_y_m``.
The TypeScript mirror lives in ``frontend/src/types/project.ts``.
"""
from __future__ import annotations

import uuid
from typing import Literal, Optional

from pydantic import BaseModel, ConfigDict, Field

Band = Literal["2.4", "5", "6"]
Point = tuple[float, float]


def new_id(prefix: str = "") -> str:
    return f"{prefix}{uuid.uuid4().hex[:12]}"


class _Base(BaseModel):
    model_config = ConfigDict(extra="ignore", populate_by_name=True)


class Material(_Base):
    id: str
    name: str
    kind: Literal["wall", "door", "window", "floor", "zone"] = "wall"
    per_meter: bool = False
    loss_db: dict[str, float]
    reflection_loss_db: float = 10.0
    color: str = "#888888"
    builtin: bool = False


class Wall(_Base):
    id: str = Field(default_factory=lambda: new_id("w_"))
    points: list[Point]
    material_id: str = "drywall"
    layers: list[str] = Field(default_factory=list, description="Extra material layers (multi-layer wall)")
    bottom_m: float = 0.0
    top_m: Optional[float] = None
    arc: Optional[dict] = None


class Obstacle(_Base):
    id: str = Field(default_factory=lambda: new_id("o_"))
    name: str = "Obstacle"
    polygon: list[Point]
    material_id: str = "concrete_block"
    mode: Literal["edges", "volume"] = "edges"
    bottom_m: float = 0.0
    top_m: Optional[float] = None


class Opening(_Base):
    id: str = Field(default_factory=lambda: new_id("op_"))
    name: str = "Atrium"
    polygon: list[Point]


class Zone(_Base):
    id: str = Field(default_factory=lambda: new_id("z_"))
    name: str = "Zone"
    kind: Literal["coverage", "exclusion", "no_ap"] = "coverage"
    polygon: list[Point]
    profile: Optional[str] = None


class Room(_Base):
    id: str = Field(default_factory=lambda: new_id("r_"))
    name: str = "Room"
    polygon: list[Point]
    people: int = 0
    devices_per_person: float = 1.0
    client_mix: dict[str, float] = Field(default_factory=lambda: {"laptop_ax211": 0.5, "phone_flagship": 0.5})
    app_profile: str = "web"
    active_ratio: float = 0.5
    profile: Optional[str] = None


class Radio(_Base):
    slot: int = 0
    band: Band = "5"
    enabled: bool = True
    channel: int = 36
    width: int = 20
    tx_power_dbm: float = 18.0
    mode: Literal["access", "monitor"] = "access"


class AccessPoint(_Base):
    id: str = Field(default_factory=lambda: new_id("ap_"))
    name: str = "AP"
    model_id: str = "AP-635"
    x: float
    y: float
    mount_height_m: float = 3.0
    azimuth_deg: float = 0.0
    downtilt_deg: float = 0.0
    mounting: Literal["ceiling", "wall", "pole"] = "ceiling"
    radios: list[Radio] = Field(default_factory=list)
    locked: bool = False
    mesh_role: Literal["none", "portal", "point"] = "none"
    notes: str = ""


class VirtualClient(_Base):
    id: str = Field(default_factory=lambda: new_id("c_"))
    type_id: str = "laptop_ax211"
    x: float
    y: float


class RoamPath(_Base):
    id: str = Field(default_factory=lambda: new_id("p_"))
    name: str = "Walk path"
    points: list[Point]
    client_type_id: str = "phone_flagship"
    speed_mps: float = 1.2


class FloorImage(_Base):
    asset_id: Optional[str] = None
    width_px: int = 1000
    height_px: int = 600
    mime: str = "image/png"


class GeoRef(_Base):
    lat: float
    lon: float
    zoom: int = 18


class Reading(_Base):
    ap_id: str
    band: Band
    slot: int
    x: float = Field(ge=0, allow_inf_nan=False)
    y: float = Field(ge=0, allow_inf_nan=False)
    rssi: float = Field(ge=-120, le=-1, allow_inf_nan=False)


class Calibration(_Base):
    offset_db: float = Field(ge=-15, le=15, allow_inf_nan=False)
    slope_db: float = Field(ge=-10, le=10, allow_inf_nan=False)
    count: int = Field(ge=3)
    floor_id: str
    before_db: float = Field(ge=0, allow_inf_nan=False)
    validation_db: float = Field(ge=0, allow_inf_nan=False)


class Floor(_Base):
    readings: list[Reading] = Field(default_factory=list, max_length=3000)
    id: str = Field(default_factory=lambda: new_id("f_"))
    building_id: str = "b_main"
    name: str = "Floor 1"
    level: int = 0
    elevation_m: float = 0.0
    floor_height_m: float = 3.5
    slab_material_id: str = "concrete_slab"
    image: Optional[FloorImage] = None
    scale_m_per_px: float = 0.05
    width_m: float = Field(50.0, gt=0, allow_inf_nan=False)
    depth_m: float = Field(30.0, gt=0, allow_inf_nan=False)
    offset_x_m: float = 0.0
    offset_y_m: float = 0.0
    outdoor: bool = False
    geo: Optional[GeoRef] = None
    walls: list[Wall] = Field(default_factory=list)
    obstacles: list[Obstacle] = Field(default_factory=list)
    openings: list[Opening] = Field(default_factory=list)
    zones: list[Zone] = Field(default_factory=list)
    rooms: list[Room] = Field(default_factory=list)
    aps: list[AccessPoint] = Field(default_factory=list)
    clients: list[VirtualClient] = Field(default_factory=list)
    paths: list[RoamPath] = Field(default_factory=list)


class Building(_Base):
    id: str = Field(default_factory=lambda: new_id("b_"))
    name: str = "Main Building"
    address: str = ""


class Customer(_Base):
    name: str = ""
    contact: str = ""
    email: str = ""
    site: str = ""
    notes: str = ""


class PropagationSettings(_Base):
    calibration: dict[Band, Calibration] = Field(default_factory=dict)
    reference_phy: Literal["be", "ax"] = "be"
    model: Literal["hybrid", "log_distance", "cost231", "itu"] = "hybrid"
    environment: str = "office"
    n1: Optional[float] = None
    n2: Optional[float] = None
    breakpoint_m: Optional[float] = Field(default=None, gt=0)
    reflections: bool = True
    diffraction: bool = True
    max_reflectors: int = 6
    max_corners: int = 12
    reflector_max_loss_db: float = 10.0
    angle_dependent_wall_loss: bool = True
    rx_height_m: float = 1.0
    grid_resolution_m: float = Field(0.5, gt=0, allow_inf_nan=False)
    max_range_m: float = 120.0
    fade_margin_db: float = 0.0
    interference_duty: float = 0.3
    cca_threshold_dbm: float = -82.0
    floor_bleed_floors: int = 2
    noise_floor_20mhz: dict[str, float] = Field(default_factory=lambda: {"2.4": -92.0, "5": -95.0, "6": -95.0})
    mac_efficiency: float = 0.65


class WlanSettings(_Base):
    ssid_count: int = 4
    security: Literal["open", "psk", "sae", "enterprise"] = "enterprise"
    dot11k: bool = True
    dot11r: bool = True
    dot11v: bool = True
    okc: bool = True
    radius_rtt_ms: float = 40.0
    network_steer_threshold_dbm: float = -65.0


class Requirements(_Base):
    min_rssi: float = -67
    min_snr: float = 20
    secondary_rssi: Optional[float] = None
    max_cci: int = 2
    min_rate_mbps: float = 24
    coverage_goal_pct: float = 95


class Project(_Base):
    id: str = Field(default_factory=lambda: new_id("prj_"))
    name: str = "Untitled design"
    version: int = 0
    customer: Customer = Field(default_factory=Customer)
    regulatory_domain: Literal["US", "ETSI"] = "US"
    units: Literal["ft", "in", "m", "cm"] = "ft"
    design_profile: str = "data"
    requirements_override: Optional[Requirements] = None
    settings: PropagationSettings = Field(default_factory=PropagationSettings)
    wlan: WlanSettings = Field(default_factory=WlanSettings)
    materials: list[Material] = Field(default_factory=list, description="Custom / overridden materials")
    ap_overrides: dict[str, dict] = Field(default_factory=dict)
    client_overrides: dict[str, dict] = Field(default_factory=dict)
    buildings: list[Building] = Field(default_factory=lambda: [Building(id="b_main")])
    floors: list[Floor] = Field(default_factory=list)

    def floor(self, floor_id: str) -> Floor:
        for f in self.floors:
            if f.id == floor_id:
                return f
        raise KeyError(f"floor {floor_id} not found")
