// Constructors for new project entities with sensible Aruba defaults.
import { LIBRARY, ResolvedLibrary } from "../engine/library";
import * as chn from "../engine/channels";
import type { AccessPoint, Band, Floor, Project, Radio } from "../types/project";

export const uid = (p = "") => p + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

export function newFloor(partial: Partial<Floor> = {}): Floor {
  return {
    id: uid("f_"), building_id: "b_main", name: "Floor 1", level: 0, elevation_m: 0, floor_height_m: 3.5,
    slab_material_id: "concrete_slab", image: null, scale_m_per_px: 0.05, width_m: 50, depth_m: 30, offset_x_m: 0,
    offset_y_m: 0, outdoor: false, geo: null, walls: [], obstacles: [], openings: [], zones: [], rooms: [], aps: [],
    clients: [], paths: [], ...partial,
  };
}

export function newProject(name = "Untitled design"): Project {
  return {
    id: uid("prj_"), name, version: 0,
    customer: { name: "", contact: "", email: "", site: "", notes: "" },
    regulatory_domain: "US", units: "ft", design_profile: "data", requirements_override: null,
    settings: {
      model: "hybrid", environment: "office", n1: null, n2: null, breakpoint_m: null, reflections: true, diffraction: true,
      max_reflectors: 6, max_corners: 12, reflector_max_loss_db: 10, angle_dependent_wall_loss: true, rx_height_m: 1.0,
      grid_resolution_m: 0.5, max_range_m: 120, fade_margin_db: 0, interference_duty: 0.3, cca_threshold_dbm: -82,
      floor_bleed_floors: 2, noise_floor_20mhz: { "2.4": -92, "5": -95, "6": -95 }, mac_efficiency: 0.65,
    },
    wlan: { ssid_count: 4, security: "enterprise", dot11k: true, dot11r: true, dot11v: true, okc: true, radius_rtt_ms: 40,
      network_steer_threshold_dbm: -65 },
    materials: [], ap_overrides: {}, client_overrides: {},
    buildings: [{ id: "b_main", name: "Main Building", address: "" }],
    floors: [newFloor()],
  };
}

export function defaultRadios(lib: ResolvedLibrary, modelId: string, domain = "US"): Radio[] {
  const m = lib.model(modelId);
  const d = LIBRARY.defaults;
  return m.radios.map((r) => {
    const band = r.bands[0] as Band;
    const width = Math.min(d.width[band], Math.max(...(r.widths[band] ?? [20])));
    let channel = d.channel[band];
    if (!chn.blockValid(domain, band, channel, width, true) && band !== "2.4") channel = chn.validPrimaries(domain, band, width)[0] ?? channel;
    return { slot: r.slot, band, enabled: true, channel, width, tx_power_dbm: Math.min(d.tx_dbm[band], m.max_tx_dbm[band] ?? 20), mode: "access" };
  });
}

export function newAp(lib: ResolvedLibrary, modelId: string, x: number, y: number, name: string, domain = "US"): AccessPoint {
  const m = lib.model(modelId);
  return {
    id: uid("ap_"), name, model_id: modelId, x, y, mount_height_m: m.environment === "outdoor" ? 6 : 3,
    azimuth_deg: 0, downtilt_deg: 0, mounting: m.mounting, radios: defaultRadios(lib, modelId, domain), locked: false,
    mesh_role: "none", notes: "",
  };
}

export function nextApName(project: Project, floor: Floor): string {
  const idx = [...project.floors].sort((a, b) => a.elevation_m - b.elevation_m).findIndex((f) => f.id === floor.id);
  const used = new Set(project.floors.flatMap((f) => f.aps.map((a) => a.name)));
  for (let n = 1; ; n++) {
    const name = `AP-${idx + 1}${String(n).padStart(2, "0")}`;
    if (!used.has(name)) return name;
  }
}

/** Demo project used for first-run and tests: a two-storey school wing. */
export function demoProject(): Project {
  const p = newProject("Demo — Example High School");
  p.customer = { name: "Example School District", contact: "IT Services", email: "", site: "Main Building", notes: "Fictional sample project" };
  p.design_profile = "high_density";
  p.settings.environment = "education";
  const lib = new ResolvedLibrary(p);
  const mkFloor = (level: number): Floor => {
    const f = newFloor({ id: `f_demo${level}`, name: `Level ${level + 1}`, level, elevation_m: level * 4, width_m: 64, depth_m: 34 });
    const W = (pts: [number, number][], material_id: string) => ({ id: uid("w_"), points: pts, material_id, layers: [], bottom_m: 0, top_m: null });
    f.walls.push(W([[2, 2], [62, 2], [62, 32], [2, 32], [2, 2]], "brick"));
    for (const x of [17, 32, 47]) { f.walls.push(W([[x, 2], [x, 14]], "concrete_block")); f.walls.push(W([[x, 20], [x, 32]], "drywall")); }
    for (const [a, b] of [[2, 8], [10, 23], [25, 38], [40, 53], [55, 62]]) {
      f.walls.push(W([[a, 14], [b, 14]], "concrete_block"));
      f.walls.push(W([[a, 20], [b, 20]], "drywall"));
    }
    f.walls.push(W([[8, 14], [10, 14]], "wood_door"));
    f.walls.push(W([[28, 32], [36, 32]], "glass"));
    f.obstacles.push({ id: uid("o_"), name: "Elevator", polygon: [[48, 15], [52, 15], [52, 19], [48, 19]], material_id: "elevator_shaft", mode: "edges", bottom_m: 0, top_m: null });
    const rooms = [["Classroom 101", 2, 2, 17, 14], ["Classroom 102", 17, 2, 32, 14], ["Science Lab", 32, 2, 47, 14],
      ["Classroom 104", 47, 2, 62, 14], ["Library", 2, 20, 32, 32], ["Classroom 105", 32, 20, 47, 32], ["Staff Room", 47, 20, 62, 32]] as const;
    for (const [name, x0, y0, x1, y1] of rooms) {
      f.rooms.push({ id: uid("r_"), name: name.replace("10", String(level + 1) + "0"), polygon: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]],
        people: name.startsWith("Staff") ? 10 : name === "Library" ? 60 : 32, devices_per_person: name.startsWith("Staff") ? 2 : 2,
        client_mix: { laptop_ax211: 0.5, phone_flagship: 0.35, tablet_pro: 0.1, iot_1x1: 0.05 },
        app_profile: name === "Library" ? "web" : "video_conf", active_ratio: 0.5, profile: null });
    }
    f.zones.push({ id: uid("z_"), name: "Building", kind: "coverage", polygon: [[2, 2], [62, 2], [62, 32], [2, 32]], profile: null });
    if (level > 0) f.openings.push({ id: uid("op_"), name: "Atrium", polygon: [[20, 24], [28, 24], [28, 30], [20, 30]] });
    const pos: [number, number][] = [[9.5, 8], [24.5, 8], [39.5, 8], [54.5, 8], [10, 26], [24, 26], [39.5, 26], [54.5, 26]];
    // Starting channel plan (re-optimise with RF plan): 1/6/11, non-overlapping 40 MHz blocks, 6 GHz PSC primaries.
    const ch24 = [1, 6, 11, 1, 11, 1, 6, 11], ch5 = [36, 52, 100, 149, 132, 157, 44, 108], ch6 = [5, 37, 69, 101, 133, 165, 197, 229];
    pos.forEach(([x, y], i) => {
      const ap = newAp(lib, "AP-635", x, y, `AP-${level + 1}${String(i + 1).padStart(2, "0")}`);
      const k = (i + level * 3) % 8;
      for (const r of ap.radios) r.channel = r.band === "2.4" ? ch24[k] : r.band === "5" ? ch5[k] : ch6[k];
      f.aps.push(ap);
    });
    f.paths.push({ id: uid("p_"), name: "Corridor walk", points: [[3, 17], [61, 17]], client_type_id: "phone_flagship", speed_mps: 1.2 });
    return f;
  };
  p.floors = [mkFloor(0), mkFloor(1)];
  return p;
}
