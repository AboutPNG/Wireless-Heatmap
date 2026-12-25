// TypeScript mirror of backend/app/sim/model.py (the project document).
// All geometry is metres in floor-local coordinates: origin top-left, +y down.

export type Band = "2.4" | "5" | "6";
export const BANDS: Band[] = ["2.4", "5", "6"];
export type Pt = [number, number];

export interface Material {
  id: string;
  name: string;
  kind: "wall" | "door" | "window" | "floor" | "zone";
  per_meter: boolean;
  loss_db: Record<string, number>;
  reflection_loss_db: number;
  color: string;
  builtin?: boolean;
}

export interface Wall {
  id: string;
  points: Pt[];
  material_id: string;
  layers: string[];
  bottom_m: number;
  top_m: number | null;
  arc?: { cx: number; cy: number; r: number; a0: number; a1: number } | null;
}

export interface Obstacle {
  id: string;
  name: string;
  polygon: Pt[];
  material_id: string;
  mode: "edges" | "volume";
  bottom_m: number;
  top_m: number | null;
}

export interface Opening { id: string; name: string; polygon: Pt[] }

export interface Zone {
  id: string;
  name: string;
  kind: "coverage" | "exclusion" | "no_ap";
  polygon: Pt[];
  profile: string | null;
}

export interface Room {
  id: string;
  name: string;
  polygon: Pt[];
  people: number;
  devices_per_person: number;
  client_mix: Record<string, number>;
  app_profile: string;
  active_ratio: number;
  profile: string | null;
}

export interface Radio {
  slot: number;
  band: Band;
  enabled: boolean;
  channel: number;
  width: number;
  tx_power_dbm: number;
  mode: "access" | "monitor";
}

export interface AccessPoint {
  id: string;
  name: string;
  model_id: string;
  x: number;
  y: number;
  mount_height_m: number;
  azimuth_deg: number;
  downtilt_deg: number;
  mounting: "ceiling" | "wall" | "pole";
  radios: Radio[];
  locked: boolean;
  mesh_role: "none" | "portal" | "point";
  notes: string;
}

export interface VirtualClient { id: string; type_id: string; x: number; y: number }

export interface RoamPath {
  id: string;
  name: string;
  points: Pt[];
  client_type_id: string;
  speed_mps: number;
}

export interface FloorImage { asset_id: string | null; width_px: number; height_px: number; mime: string }

export interface Reading { ap_id: string; slot: number; band: Band; x: number; y: number; rssi: number }
export interface Calibration {
  offset_db: number; slope_db: number; count: number; floor_id: string;
  before_db: number; validation_db: number;
}

export interface Floor {
  readings?: Reading[];
  id: string;
  building_id: string;
  name: string;
  level: number;
  elevation_m: number;
  floor_height_m: number;
  slab_material_id: string;
  image: FloorImage | null;
  scale_m_per_px: number;
  width_m: number;
  depth_m: number;
  offset_x_m: number;
  offset_y_m: number;
  outdoor: boolean;
  geo: { lat: number; lon: number; zoom: number } | null;
  walls: Wall[];
  obstacles: Obstacle[];
  openings: Opening[];
  zones: Zone[];
  rooms: Room[];
  aps: AccessPoint[];
  clients: VirtualClient[];
  paths: RoamPath[];
}

export interface Building { id: string; name: string; address: string }

export interface Customer { name: string; contact: string; email: string; site: string; notes: string }

export interface PropagationSettings {
  calibration?: Partial<Record<Band, Calibration>>;
  reference_phy?: "be" | "ax";
  model: "hybrid" | "log_distance" | "cost231" | "itu";
  environment: string;
  n1: number | null;
  n2: number | null;
  breakpoint_m: number | null;
  reflections: boolean;
  diffraction: boolean;
  max_reflectors: number;
  max_corners: number;
  reflector_max_loss_db: number;
  angle_dependent_wall_loss: boolean;
  rx_height_m: number;
  grid_resolution_m: number;
  max_range_m: number;
  fade_margin_db: number;
  interference_duty: number;
  cca_threshold_dbm: number;
  floor_bleed_floors: number;
  noise_floor_20mhz: Record<string, number>;
  mac_efficiency: number;
}

export interface WlanSettings {
  ssid_count: number;
  security: "open" | "psk" | "sae" | "enterprise";
  dot11k: boolean;
  dot11r: boolean;
  dot11v: boolean;
  okc: boolean;
  radius_rtt_ms: number;
  network_steer_threshold_dbm: number;
}

export interface Requirements {
  min_rssi: number;
  min_snr: number;
  secondary_rssi: number | null;
  max_cci: number;
  min_rate_mbps: number;
  coverage_goal_pct: number;
  name?: string;
}

export interface Project {
  id: string;
  name: string;
  version: number;
  customer: Customer;
  regulatory_domain: "US" | "ETSI";
  units: Units;
  design_profile: string;
  requirements_override: Requirements | null;
  settings: PropagationSettings;
  wlan: WlanSettings;
  materials: Material[];
  ap_overrides: Record<string, any>;
  client_overrides: Record<string, any>;
  buildings: Building[];
  floors: Floor[];
}

export type Units = "ft" | "in" | "m" | "cm";
