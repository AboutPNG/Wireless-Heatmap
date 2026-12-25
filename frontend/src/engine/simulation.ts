// Floor/band simulation metrics, capacity and client analysis.
// Mirrors backend/app/sim/{simulation,capacity,clients}.py.
import type { Band, Floor, Project, Requirements } from "../types/project";
import type { ClientProfile } from "../types/library";
import * as chn from "./channels";
import * as phy from "./phy";
import { type Grid, type PropagationEngine, type RadioSource, type Scene, pointInPolygon } from "./propagation";

export const METRIC_IDS = [
  "mlo_phy", "rssi", "snr", "sinr", "noise", "data_rate", "mcs", "cci", "aci", "coverage_count", "secondary", "channel",
  "serving", "requirements", "sticky", "floor_bleed", "utilization", "client_density", "capacity", "retries", "packet_loss",
] as const;
export type MetricId = (typeof METRIC_IDS)[number];

const FOOTPRINT_RES = 0.5;

/** Cells (FOOTPRINT_RES) enclosed by walls on all four sides. Mirrors building_footprint() in backend/app/sim/simulation.py. */
export function buildingFootprint(floor: Floor): { raster: Uint8Array; nx: number; ny: number; res: number } | null {
  const r = Math.max(FOOTPRINT_RES, Math.sqrt(floor.width_m * floor.depth_m / 2000000),
    floor.width_m / 8192, floor.depth_m / 8192);
  const nx = Math.max(1, Math.ceil(floor.width_m / r));
  const ny = Math.max(1, Math.ceil(floor.depth_m / r));
  const segs: [number[], number[]][] = [];
  for (const w of floor.walls) for (let i = 0; i < w.points.length - 1; i++) segs.push([w.points[i], w.points[i + 1]]);
  for (const o of floor.obstacles) {
    if (o.mode !== "edges" || o.polygon.length < 3) continue;
    const n = o.polygon.length;
    for (let i = 0; i < n; i++) segs.push([o.polygon[i], o.polygon[(i + 1) % n]]);
  }
  if (!segs.length) return null;
  const wall = new Uint8Array(nx * ny);
  for (const [a, b] of segs) {
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const k = Math.max(2, Math.ceil(len / (r / 2)) + 1);
    for (let i = 0; i < k; i++) {
      const t = i / (k - 1);
      // clamp: walls drawn exactly on (or slightly beyond) the plan edge still close the building
      const ix = Math.min(nx - 1, Math.max(0, Math.floor((a[0] + t * (b[0] - a[0])) / r)));
      const iy = Math.min(ny - 1, Math.max(0, Math.floor((a[1] + t * (b[1] - a[1])) / r)));
      wall[iy * nx + ix] = 1;
    }
  }
  const raster = new Uint8Array(nx * ny);
  raster.fill(1);
  for (let y = 0; y < ny; y++) {
    let l = 0, rr = 0;
    const row = y * nx;
    for (let x = 0; x < nx; x++) { l |= wall[row + x]; if (!l) raster[row + x] = 0; }
    for (let x = nx - 1; x >= 0; x--) { rr |= wall[row + x]; if (!rr) raster[row + x] = 0; }
  }
  for (let x = 0; x < nx; x++) {
    let u = 0, dd = 0;
    for (let y = 0; y < ny; y++) { u |= wall[y * nx + x]; if (!u) raster[y * nx + x] = 0; }
    for (let y = ny - 1; y >= 0; y--) { dd |= wall[y * nx + x]; if (!dd) raster[y * nx + x] = 0; }
  }
  return { raster, nx, ny, res: r };
}

/**
 * Points that must meet the design requirement: coverage ("include") zones if any are drawn,
 * otherwise the building footprint plus rooms; exclusion zones (and No-AP zones when asked) removed.
 */
export function coverageMask(floor: Floor, px: ArrayLike<number>, py: ArrayLike<number>, excludeNoAp = false): Uint8Array {
  const n = px.length;
  const mask = new Uint8Array(n);
  const cov = floor.zones.filter((z) => z.kind === "coverage" && z.polygon.length >= 3);
  if (cov.length) {
    for (let i = 0; i < n; i++) for (const z of cov) if (pointInPolygon(px[i], py[i], z.polygon)) { mask[i] = 1; break; }
  } else {
    const fp = buildingFootprint(floor);
    if (!fp) mask.fill(1);
    else for (let i = 0; i < n; i++) {
      const ix = Math.floor(px[i] / fp.res), iy = Math.floor(py[i] / fp.res);
      mask[i] = ix >= 0 && ix < fp.nx && iy >= 0 && iy < fp.ny ? fp.raster[iy * fp.nx + ix] : 0;
    }
    const rooms = floor.rooms.filter((r) => r.polygon.length >= 3);
    if (rooms.length) for (let i = 0; i < n; i++) if (!mask[i] && rooms.some((r) => pointInPolygon(px[i], py[i], r.polygon))) mask[i] = 1;
  }
  for (const z of floor.zones) {
    if (z.polygon.length < 3 || !(z.kind === "exclusion" || (excludeNoAp && z.kind === "no_ap"))) continue;
    for (let i = 0; i < n; i++) if (mask[i] && pointInPolygon(px[i], py[i], z.polygon)) mask[i] = 0;
  }
  return mask;
}

export function overheadFraction(band: string, ssidCount: number) {
  return Math.min(0.6, (band === "2.4" ? 0.03 : 0.005) * Math.max(1, ssidCount));
}

export interface FloorStats {
  band: Band; area_m2: number; ap_radios: number; coverage_pct: number; snr_ok_pct: number; requirements_pct: number;
  uncovered_pct: number; avg_rssi: number; avg_snr: number; p5_rssi: number; avg_data_rate: number; avg_capacity: number;
  avg_cci: number; max_cci: number; secondary_pct: number; overcoverage_pct: number; avg_utilization: number;
  avg_retries: number; sticky_pct: number; failures: Record<string, number>;
  rssi_histogram: { from: number; to: number; pct: number }[];
}

export class FloorSim {
  floor: Floor;
  floorIndex: number;
  band: Band;
  grid: Grid;
  sources: RadioSource[];
  P: Float32Array[];
  mask: Uint8Array;
  req: Requirements;
  best: Int32Array;
  metrics: Record<MetricId, Float32Array>;
  overlap: Float64Array; // K*K, [j*K+i] = overlap of j into i
  samePrimary: Uint8Array;
  private per: Float32Array;
  project: Project;

  constructor(scene: Scene, project: Project, floorId: string, band: Band, grid: Grid, sources: RadioSource[],
              P: Float32Array[], req: Requirements) {
    this.project = project;
    this.floor = scene.floorById(floorId);
    this.floorIndex = scene.floorIndex.get(floorId)!;
    this.band = band;
    this.grid = grid;
    this.sources = sources;
    this.P = P;
    this.req = req;
    this.mask = coverageMask(this.floor, grid.px, grid.py);
    const N = grid.px.length;
    const K = sources.length;
    const m = {} as Record<MetricId, Float32Array>;
    for (const id of METRIC_IDS) m[id] = new Float32Array(N);
    this.metrics = m;
    this.best = new Int32Array(N);
    this.per = new Float32Array(N);
    this.overlap = new Float64Array(K * K);
    this.samePrimary = new Uint8Array(K * K);
    const s = project.settings;
    const noise20 = s.noise_floor_20mhz;
    if (K === 0) {
      const nf = chn.noiseDbm(noise20, band, 20);
      for (let i = 0; i < N; i++) {
        m.rssi[i] = -120; m.noise[i] = nf; m.snr[i] = -120 - nf; m.sinr[i] = m.snr[i];
        m.data_rate[i] = 0; m.mcs[i] = -1; m.secondary[i] = -120; m.floor_bleed[i] = -120;
        m.sticky[i] = 0; m.utilization[i] = 0; m.client_density[i] = 0; m.capacity[i] = 0;
        m.retries[i] = 100; m.packet_loss[i] = 100; m.coverage_count[i] = 0; m.cci[i] = 0; m.aci[i] = 0;
        m.requirements[i] = this.mask[i]; m.channel[i] = NaN; m.serving[i] = NaN;
      }
      return;
    }
    for (let j = 0; j < K; j++) for (let i = 0; i < K; i++) {
      const a = sources[j], b = sources[i];
      this.overlap[j * K + i] = chn.overlapFactor(a.centerMhz, a.width, b.centerMhz, b.width);
      this.samePrimary[j * K + i] = a.channel === b.channel ? 1 : 0;
    }
    const noiseByRadio = sources.map((r) => chn.noiseDbm(noise20, band, r.width));
    const minRssi = req.min_rssi;
    const cca = s.cca_threshold_dbm;
    const duty = s.interference_duty;
    // distinct-AP grouping for second-best / coverage count
    const apIdx = new Map<string, number>();
    const radioAp = sources.map((r) => {
      if (!apIdx.has(r.apId)) apIdx.set(r.apId, apIdx.size);
      return apIdx.get(r.apId)!;
    });
    const nAp = apIdx.size;
    const perAp = new Float64Array(nAp);
    const otherFloor = sources.map((r) => r.floorIndex !== this.floorIndex);
    const secRef = req.secondary_rssi;
    const overhead = overheadFraction(band, project.wlan.ssid_count);
    for (let p = 0; p < N; p++) {
      let b = 0, bv = -Infinity;
      for (let k = 0; k < K; k++) { const v = P[k][p]; if (v > bv) { bv = v; b = k; } }
      this.best[p] = b;
      const rssi = bv;
      const nfl = noiseByRadio[b];
      let interf = 0, cci = 0, aci = 0, bleed = -120, bleedSet = false;
      perAp.fill(-300);
      for (let k = 0; k < K; k++) {
        const v = P[k][p];
        const a = radioAp[k];
        if (v > perAp[a]) perAp[a] = v;
        if (otherFloor[k] && (!bleedSet || v > bleed)) { bleed = v; bleedSet = true; }
        if (k === b) continue;
        const og = this.overlap[k * K + b];
        interf += lin(v) * og;
        const sp = this.samePrimary[k * K + b] === 1 || og > 0.5;
        if (v >= cca && sp) cci++;
        if (!sp && og > 0.01 && v + 10 * Math.log10(Math.max(og, 1e-12)) >= cca) aci++;
      }
      interf *= duty;
      const noiseTotal = dbv(lin(nfl) + interf);
      const snr = rssi - nfl;
      const sinr = rssi - noiseTotal;
      let first = -Infinity, second = -Infinity, cov = 0;
      for (let a = 0; a < nAp; a++) {
        const v = perAp[a];
        if (v >= minRssi) cov++;
        if (v > first) { second = first; first = v; } else if (v > second) second = v;
      }
      if (nAp < 2) second = -120;
      const src = sources[b];
      const nss = Math.min(src.ss, 2);
      const [mcs, rate] = phy.selectMcs(sinr - s.fade_margin_db, src.width, nss, src.eht && s.reference_phy !== "ax" ? "be" : "ax");
      let fail = 0;
      if (this.mask[p]) {
        if (rssi < minRssi) fail |= 1;
        if (snr < req.min_snr) fail |= 2;
        if (secRef !== null && secRef !== undefined && second < secRef) fail |= 4;
        if (cci > (req.max_cci ?? 99)) fail |= 8;
        if (rate < (req.min_rate_mbps ?? 0)) fail |= 16;
      }
      const sticky = second >= -75 && second < minRssi - 3 && rssi >= minRssi && rssi - second >= 10 ? 1 : 0;
      const per = phy.linkPer(sinr, mcs);
      const retry = phy.retryProbability(per, cci, 0);
      this.per[p] = per;
      m.rssi[p] = rssi; m.snr[p] = snr; m.sinr[p] = sinr; m.noise[p] = noiseTotal; m.data_rate[p] = rate;
      m.mcs[p] = mcs; m.cci[p] = cci; m.aci[p] = aci; m.coverage_count[p] = cov; m.secondary[p] = second;
      m.channel[p] = src.channel; m.serving[p] = b; m.requirements[p] = fail; m.sticky[p] = sticky;
      m.floor_bleed[p] = bleedSet ? bleed : -120;
      m.utilization[p] = overhead * 100; m.client_density[p] = 0;
      m.capacity[p] = rate * s.mac_efficiency * (1 - overhead);
      m.retries[p] = retry * 100; m.packet_loss[p] = phy.packetLoss(retry) * 100;
    }
  }

  applyCapacity(utilByRadio: Float64Array, clientsByRadio: Float64Array, activeByRadio: Float64Array) {
    const m = this.metrics;
    const eff = this.project.settings.mac_efficiency;
    for (let p = 0; p < this.best.length; p++) {
      const b = this.best[p];
      const u = Math.min(Math.max(utilByRadio[b], 0), 1.5);
      m.utilization[p] = u * 100;
      m.client_density[p] = clientsByRadio[b];
      m.capacity[p] = m.data_rate[p] * eff * Math.max(0.02, 1 - Math.min(u, 1));
      const retry = phy.retryProbability(this.per[p], m.cci[p], activeByRadio[b]);
      m.retries[p] = retry * 100;
      m.packet_loss[p] = phy.packetLoss(retry) * 100;
    }
  }

  stats(): FloorStats | null {
    const m = this.metrics;
    const idx: number[] = [];
    for (let i = 0; i < this.mask.length; i++) if (this.mask[i]) idx.push(i);
    const n = idx.length;
    if (!n) return null;
    const req = this.req;
    let cov = 0, snrOk = 0, reqOk = 0, sumR = 0, sumS = 0, sumRate = 0, sumCap = 0, sumCci = 0, maxCci = 0;
    let sec = 0, over = 0, sumU = 0, sumRet = 0, sticky = 0;
    const fails = { rssi: 0, snr: 0, secondary: 0, cci: 0, rate: 0 };
    const rs: number[] = new Array(n);
    const secRef = req.secondary_rssi ?? req.min_rssi;
    idx.forEach((i, k) => {
      const r = m.rssi[i];
      rs[k] = r;
      if (r >= req.min_rssi) cov++;
      if (m.snr[i] >= req.min_snr) snrOk++;
      const f = m.requirements[i];
      if (f === 0) reqOk++;
      if (f & 1) fails.rssi++; if (f & 2) fails.snr++; if (f & 4) fails.secondary++; if (f & 8) fails.cci++; if (f & 16) fails.rate++;
      sumR += r; sumS += m.snr[i]; sumRate += m.data_rate[i]; sumCap += m.capacity[i]; sumCci += m.cci[i];
      maxCci = Math.max(maxCci, m.cci[i]);
      if (m.secondary[i] >= secRef) sec++;
      if (m.coverage_count[i] >= 4) over++;
      sumU += m.utilization[i]; sumRet += m.retries[i]; sticky += m.sticky[i];
    });
    rs.sort((a, b) => a - b);
    const pct = (x: number) => Math.round((x / n) * 10000) / 100;
    const r1 = (x: number) => Math.round(x * 10) / 10;
    const edges = [-120, -80, -75, -70, -67, -65, -62, -60, -50, 0];
    const hist = edges.slice(0, -1).map((from, k) => ({ from, to: edges[k + 1], pct: 0 }));
    for (const r of rs) {
      for (let k = 0; k < hist.length; k++) {
        const inBin = k === hist.length - 1 ? r >= hist[k].from && r <= hist[k].to : r >= hist[k].from && r < hist[k].to;
        if (inBin) { hist[k].pct++; break; }
      }
    }
    hist.forEach((h) => (h.pct = pct(h.pct)));
    const pIdx = 0.05 * (n - 1);
    const pLo = Math.floor(pIdx), pHi = Math.ceil(pIdx);
    const p5 = rs[pLo] + (rs[pHi] - rs[pLo]) * (pIdx - pLo);
    return {
      band: this.band, area_m2: r1(n * this.grid.res ** 2),
      ap_radios: this.sources.filter((s) => s.floorIndex === this.floorIndex).length,
      coverage_pct: pct(cov), snr_ok_pct: pct(snrOk), requirements_pct: pct(reqOk), uncovered_pct: pct(n - cov),
      avg_rssi: r1(sumR / n), avg_snr: r1(sumS / n), p5_rssi: r1(p5),
      avg_data_rate: r1(sumRate / n), avg_capacity: r1(sumCap / n), avg_cci: Math.round((sumCci / n) * 100) / 100,
      max_cci: maxCci, secondary_pct: pct(sec), overcoverage_pct: pct(over), avg_utilization: r1(sumU / n),
      avg_retries: r1(sumRet / n), sticky_pct: pct(sticky),
      failures: { rssi: pct(fails.rssi), snr: pct(fails.snr), secondary: pct(fails.secondary), cci: pct(fails.cci), rate: pct(fails.rate) },
      rssi_histogram: hist,
    };
  }

  cellIndex(x: number, y: number) {
    const g = this.grid;
    const ix = Math.min(g.nx - 1, Math.max(0, Math.floor(x / g.res)));
    const iy = Math.min(g.ny - 1, Math.max(0, Math.floor(y / g.res)));
    return iy * g.nx + ix;
  }
}

const lin = (d: number) => 10 ** (d / 10);
const dbv = (x: number) => 10 * Math.log10(Math.max(x, 1e-30));

// ------------------------------------------------------------------ capacity
const BAND_PREF: Band[] = ["6", "5", "2.4"];
const BAND_MIN: Record<string, number> = { "6": -70, "5": -75, "2.4": -82 };

export function chooseBand(client: ClientProfile, rssiByBand: Partial<Record<Band, number>>): Band | null {
  for (const b of BAND_PREF) {
    const v = rssiByBand[b];
    if (client.bands.includes(b) && v !== undefined && v >= BAND_MIN[b]) return b;
  }
  let best: Band | null = null, bv = -Infinity;
  for (const b of client.bands) {
    const v = rssiByBand[b];
    if (v !== undefined && v > bv) { bv = v; best = b; }
  }
  return best;
}

export function clientRate(sim: FloorSim, client: ClientProfile, p: number, fade: number) {
  const b = sim.best[p];
  const src = sim.sources[b];
  const nfDelta = (client.noise_figure_db ?? 7) - 7;
  const sinr = sim.metrics.sinr[p] + (client.antenna_gain_dbi ?? 0) - nfDelta;
  const width = Math.min(src.width, client.max_width ?? 160);
  const nss = Math.min(src.ss, client.spatial_streams ?? 1);
  const [mcs, rate] = phy.selectMcs(sinr - fade, width, nss, client.standard === "be" && !src.eht ? "ax" : client.standard);
  return { b, src, sinr, mcs, rate };
}

export function grade(u: number) {
  return u < 0.5 ? "Excellent" : u < 0.7 ? "Good" : u < 0.85 ? "Fair" : "Poor";
}

export interface RadioLoad {
  key: string; apId: string; apName: string; band: Band; channel: number; width: number; clients: number; active: number;
  airtime: number; demand_mbps: number; utilization_pct: number; throughput_mbps: number; grade: string; avg_phy_mbps: number;
  other_floor?: boolean;
}
export interface RoomLoad {
  id: string; name: string; clients: number; active_clients: number; served_pct: number; avg_phy_mbps: number;
  demand_mbps_per_client: number; grade: string; radios: { apName: string; band: Band; clients: number }[];
}
export interface CapacityResult {
  radios: RadioLoad[];
  rooms: RoomLoad[];
  summary: { clients: number; max_utilization_pct: number; avg_utilization_pct: number; overloaded: string[]; grade: string };
}

export function runCapacity(project: Project, floorId: string, sims: Partial<Record<Band, FloorSim>>,
                            lib: { client(id: string): ClientProfile; raw: any }): CapacityResult {
  const s = project.settings;
  const floor = project.floors.find((f) => f.id === floorId)!;
  const apps = lib.raw.app_profiles;
  const active = (Object.entries(sims) as [Band, FloorSim][]).filter(([, sm]) => sm.sources.length > 0);
  const radioId = (src: RadioSource) => `${src.apId}:${src.slot}`;
  const rows = new Map<string, RadioLoad & { rateSum: number; rateWeight: number }>();
  const ensure = (src: RadioSource, b: Band) => {
    const rid = radioId(src);
    let r = rows.get(rid);
    if (!r) {
      r = { key: rid, apId: src.apId, apName: src.apName, band: b, channel: src.channel, width: src.width, clients: 0,
        active: 0, airtime: 0, demand_mbps: 0, utilization_pct: 0, throughput_mbps: 0, grade: "", avg_phy_mbps: 0,
        rateSum: 0, rateWeight: 0, other_floor: src.floorId !== floorId };
      rows.set(rid, r);
    }
    return r;
  };
  for (const [b, sm] of active) for (const src of sm.sources) if (src.floorId === floorId) ensure(src, b);
  const rooms: RoomLoad[] = [];
  if (!active.length) return { radios: [], rooms: [], summary: { clients: 0, max_utilization_pct: 0, avg_utilization_pct: 0, overloaded: [], grade: "n/a" } };
  const grid = active[0][1].grid;
  const rb: Partial<Record<Band, number>> = {};
  for (const room of floor.rooms) {
    if (room.polygon.length < 3) continue;
    const idx: number[] = [];
    for (let i = 0; i < grid.px.length; i++) if (pointInPolygon(grid.px[i], grid.py[i], room.polygon)) idx.push(i);
    const total = room.people * room.devices_per_person;
    const demand = (apps[room.app_profile] ?? apps.web).mbps;
    const used = new Map<string, number>();
    let served = 0, rateAcc = 0;
    if (idx.length && total > 0) {
      const mix = Object.keys(room.client_mix ?? {}).length ? room.client_mix : { laptop_ax211: 1 };
      const mixTotal = Object.values(mix).reduce((a, v) => a + v, 0) || 1;
      for (const [cid, frac] of Object.entries(mix)) {
        const client = lib.client(cid);
        const perPoint = (total * frac) / mixTotal / idx.length;
        const act = perPoint * room.active_ratio;
        for (const p of idx) {
          for (const b of BAND_PREF) delete rb[b];
          for (const [b, sm] of active) rb[b] = sm.metrics.rssi[p];
          const b = chooseBand(client, rb);
          if (!b) continue;
          const sm = sims[b]!;
          const { src, rate } = clientRate(sm, client, p, s.fade_margin_db);
          const row = ensure(src, b);
          row.clients += perPoint;
          row.active += act;
          row.demand_mbps += act * demand;
          if (rate > 0) {
            row.airtime += (act * demand) / (rate * s.mac_efficiency);
            served += perPoint;
            rateAcc += perPoint * rate;
          }
          row.rateSum += perPoint * rate;
          row.rateWeight += perPoint;
          used.set(row.key, (used.get(row.key) ?? 0) + perPoint);
        }
      }
    }
    rooms.push({ id: room.id, name: room.name, clients: total, active_clients: total * room.active_ratio,
      served_pct: total ? (served / total) * 100 : 0, avg_phy_mbps: served ? rateAcc / served : 0,
      demand_mbps_per_client: demand, grade: "n/a",
      radios: [...used.entries()].sort((a, b) => b[1] - a[1]).map(([k, v]) => ({ apName: rows.get(k)!.apName, band: rows.get(k)!.band, clients: v })) });
    (rooms[rooms.length - 1] as any)._keys = [...used.keys()];
  }
  // utilisation with co-channel contention
  const util = new Map<string, number>();
  for (const r of rows.values()) util.set(r.key, r.airtime + overheadFraction(r.band, project.wlan.ssid_count));
  const own = new Map(util);
  for (const [, sm] of active) {
    const K = sm.sources.length;
    if (K < 2) continue;
    const cca = s.cca_threshold_dbm;
    const servedCount = new Float64Array(K);
    const heard = new Float64Array(K * K);
    for (let p = 0; p < sm.best.length; p++) {
      const i = sm.best[p];
      servedCount[i]++;
      for (let j = 0; j < K; j++) if (sm.P[j][p] >= cca) heard[i * K + j]++;
    }
    sm.sources.forEach((si, i) => {
      const ri = radioId(si);
      if (!servedCount[i] || !util.has(ri)) return;
      sm.sources.forEach((sj, j) => {
        const rj = radioId(sj);
        if (j === i || !own.has(rj)) return;
        if (sm.samePrimary[j * K + i] || sm.overlap[j * K + i] > 0.5) {
          util.set(ri, util.get(ri)! + rows.get(rj)!.airtime * (heard[i * K + j] / servedCount[i]));
        }
      });
    });
  }
  const radios: RadioLoad[] = [];
  for (const r of rows.values()) {
    const u = util.get(r.key)!;
    const { rateSum, rateWeight, ...rest } = r;
    radios.push({ ...rest, utilization_pct: Math.min(u, 1.5) * 100, throughput_mbps: r.demand_mbps * (u <= 1 ? 1 : 1 / u),
      grade: grade(u), avg_phy_mbps: rateWeight > 0 ? rateSum / rateWeight : 0 });
  }
  const byKey = new Map(radios.map((r) => [r.key, r]));
  for (const room of rooms) {
    const keys: string[] = (room as any)._keys ?? [];
    delete (room as any)._keys;
    const worst = keys.map((k) => byKey.get(k)).filter(Boolean).sort((a, b) => b!.utilization_pct - a!.utilization_pct)[0];
    room.grade = worst ? worst.grade : "n/a";
  }
  for (const [b, sm] of active) {
    const K = sm.sources.length;
    const u = new Float64Array(K), c = new Float64Array(K), a = new Float64Array(K);
    sm.sources.forEach((src, k) => {
      const rid = radioId(src);
      u[k] = util.get(rid) ?? overheadFraction(b, project.wlan.ssid_count);
      c[k] = rows.get(rid)?.clients ?? 0;
      a[k] = rows.get(rid)?.active ?? 0;
    });
    sm.applyCapacity(u, c, a);
  }
  const utils = radios.map((r) => r.utilization_pct);
  const worst = Math.max(0, ...utils);
  return {
    radios: radios.sort((a, b) => a.apName.localeCompare(b.apName) || a.band.localeCompare(b.band)),
    rooms,
    summary: {
      clients: rooms.reduce((a, r) => a + r.clients, 0),
      max_utilization_pct: worst,
      avg_utilization_pct: utils.length ? utils.reduce((a, v) => a + v, 0) / utils.length : 0,
      overloaded: radios.filter((r) => r.utilization_pct >= 85).map((r) => `${r.apName} ${r.band} GHz`),
      grade: grade(worst / 100),
    },
  };
}

// ------------------------------------------------------------------ clients
export interface ClientResult {
  id: string; type_id: string; x: number; y: number; band: Band | null; ap: string; rssi: number; snr: number; sinr: number;
  mcs: number; phy_mbps: number; retry_pct: number; loss_pct: number; uplink_rssi: number; imbalance_db: number;
  roam_candidates: number; ok: boolean;
}

export function simulateClients(project: Project, sims: Partial<Record<Band, FloorSim>>,
                                clients: { id: string; type_id: string; x: number; y: number }[],
                                lib: { client(id: string): ClientProfile }, req: Requirements): ClientResult[] {
  const active = (Object.entries(sims) as [Band, FloorSim][]).filter(([, sm]) => sm.sources.length > 0);
  if (!active.length) return [];
  const g = active[0][1];
  return clients.map((c) => {
    const client = lib.client(c.type_id);
    const p = g.cellIndex(c.x, c.y);
    const rb: Partial<Record<Band, number>> = {};
    for (const [b, sm] of active) rb[b] = sm.metrics.rssi[p];
    const b = chooseBand(client, rb);
    if (!b) return { ...c, band: null, ap: "", rssi: -120, snr: 0, sinr: 0, mcs: -1, phy_mbps: 0, retry_pct: 100, loss_pct: 100,
      uplink_rssi: -120, imbalance_db: 0, roam_candidates: 0, ok: false };
    const sm = sims[b]!;
    const gain = client.antenna_gain_dbi ?? 0;
    const nfDelta = (client.noise_figure_db ?? 7) - 7;
    const { src, sinr, mcs, rate } = clientRate(sm, client, p, project.settings.fade_margin_db);
    const rssi = sm.metrics.rssi[p] + gain;
    const snr = sm.metrics.snr[p] + gain - nfDelta;
    const retry = phy.retryProbability(phy.linkPer(sinr, mcs), sm.metrics.cci[p], sm.metrics.client_density[p] * 0.5);
    let cands = 0;
    for (let k = 0; k < sm.sources.length; k++) {
      const v = sm.P[k][p];
      if (v + gain >= -80 && v >= rssi - gain - 10) cands++;
    }
    const tx = client.tx_power_dbm[b] ?? 15;
    return { ...c, band: b, ap: src.apName, rssi, snr, sinr, mcs, phy_mbps: rate, retry_pct: retry * 100,
      loss_pct: phy.packetLoss(retry) * 100, uplink_rssi: rssi - src.txDbm + tx, imbalance_db: src.txDbm - tx,
      roam_candidates: Math.max(0, cands - 1), ok: rssi >= req.min_rssi && snr >= req.min_snr };
  });
}

// ------------------------------------------------------------------ point inspector (exact)
export interface PointBand {
  standard: string;
  band: Band; supported: boolean; serving: RadioSource; rssi: number; noise: number; snr: number; sinr: number; mcs: number;
  modulation: string; phy_mbps: number; nss: number; width: number; cci: number; retry_pct: number; loss_pct: number;
  uplink_rssi: number; candidates: { src: RadioSource; rssi: number; delta: number }[];
  meets: { rssi: boolean; snr: boolean };
}

export function inspectPoint(engine: PropagationEngine, project: Project, floorId: string, x: number, y: number,
                             client: ClientProfile, req: Requirements, modulations: string[]): PointBand[] {
  const s = project.settings;
  const out: PointBand[] = [];
  const gain = client.antenna_gain_dbi ?? 0;
  const nfDelta = (client.noise_figure_db ?? 7) - 7;
  for (const band of ["2.4", "5", "6"] as Band[]) {
    const srcs = engine.relevantSources(floorId, band);
    if (!srcs.length) continue;
    const p = srcs.map((src) => engine.pointRssi(src, floorId, x, y));
    let b = 0;
    p.forEach((v, k) => { if (v > p[b]) b = k; });
    const srv = srcs[b];
    const nf = chn.noiseDbm(s.noise_floor_20mhz, band, srv.width);
    let interf = 0;
    srcs.forEach((o, j) => { if (j !== b) interf += lin(p[j]) * chn.overlapFactor(o.centerMhz, o.width, srv.centerMhz, srv.width); });
    interf *= s.interference_duty;
    const rssi = p[b] + gain;
    const snr = rssi - nf - nfDelta;
    const sinr = rssi - dbv(lin(nf) + interf) - nfDelta;
    const standard = client.standard === "be" && !srv.eht ? "ax" : client.standard;
    const width = Math.min(srv.width, client.max_width, standard === "be" ? 320 : standard === "n" ? 40 : 160);
    const nss = Math.min(srv.ss, client.spatial_streams);
    const [mcs, rate] = phy.selectMcs(sinr - s.fade_margin_db, width, nss, standard);
    const cci = srcs.filter((o, j) => j !== b && o.channel === srv.channel && p[j] >= s.cca_threshold_dbm).length;
    const retry = phy.retryProbability(phy.linkPer(sinr, mcs), cci);
    const order = p.map((v, k) => [v, k]).sort((a, bb) => bb[0] - a[0]);
    out.push({
      band, standard, supported: client.bands.includes(band), serving: srv, rssi, noise: nf, snr, sinr, mcs,
      modulation: mcs >= 0 ? modulations[mcs] : "no link", phy_mbps: rate, nss, width, cci, retry_pct: retry * 100,
      loss_pct: phy.packetLoss(retry) * 100, uplink_rssi: p[b] - srv.txDbm + (client.tx_power_dbm[band] ?? 15) + gain,
      candidates: order.filter(([, k]) => k !== b).slice(0, 7).filter(([v]) => v + gain >= -80).map(([v, k]) => ({ src: srcs[k], rssi: v + gain, delta: v - p[b] })),
      meets: { rssi: rssi >= req.min_rssi, snr: snr >= req.min_snr },
    });
  }
  return out;
}
