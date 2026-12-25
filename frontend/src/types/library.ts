import type { Band } from "./project";

export interface Pattern { hemisphere?: number[][]; h: number[]; v: number[]; synthetic: boolean; recipe?: string; meta?: any }

export interface RadioSlot {
  slot: number;
  bands: Band[];
  spatial_streams: Record<string, number>;
  widths: Record<string, number[]>;
}

export interface ApModel {
  vendor?: string;
  standard?: "be" | "ax";
  id: string;
  series: string;
  family: string;
  wifi: string;
  description: string;
  antenna_type: string;
  mounting: "ceiling" | "wall" | "pole";
  environment: "indoor" | "outdoor";
  radios: RadioSlot[];
  max_tx_dbm: Record<string, number>;
  gain_dbi: Record<string, number>;
  patterns: Record<string, Pattern>;
  pattern_recipe?: any;
  bands: Band[];
  max_data_rate_mbps: number;
  uplink: string;
  power_draw_w: number;
  verified: boolean;
  source: string;
  custom?: boolean;
  customized?: boolean;
}

export interface ClientProfile {
  id: string;
  name: string;
  category: string;
  mlo?: "str";
  standard: "be" | "ax" | "ac" | "n";
  bands: Band[];
  spatial_streams: number;
  max_width: number;
  tx_power_dbm: Record<string, number>;
  antenna_gain_dbi: number;
  noise_figure_db: number;
  roam_threshold_dbm: number;
  roam_delta_db: number;
  supports_11k: boolean;
  supports_11v: boolean;
  supports_11r: boolean;
  height_m: number;
  color: string;
}

export interface MetricDef {
  id: string;
  label: string;
  unit: string;
  kind: "step" | "continuous" | "categorical";
  stops: [number, string, string][];
}

export interface Library {
  version: string;
  bands: Record<string, { label: string; default_center_mhz: number }>;
  regulatory: Record<string, any>;
  eht_rates: Record<string, number[]>;
  he_rates: Record<string, number[]>;
  mcs_snr_req_db: number[];
  mcs_modulation: string[];
  standards: Record<string, { max_mcs: number; rate_scale: number; max_width: number }>;
  materials: import("./project").Material[];
  environments: Record<string, { name: string; n1: number; n2: number; breakpoint_m: number; itu: string }>;
  itu_p1238: { N: Record<string, Record<string, number>>; lf1: Record<string, number>; lf_add: number };
  design_profiles: Record<string, import("./project").Requirements & { name: string }>;
  app_profiles: Record<string, { name: string; mbps: number }>;
  metrics: MetricDef[];
  clients: ClientProfile[];
  ap_models: ApModel[];
  defaults: { tx_dbm: Record<string, number>; channel: Record<string, number>; width: Record<string, number> };
}
