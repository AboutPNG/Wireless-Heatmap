// Metric colour scales shared with the backend report renderer (definitions live in rf-library.json).
import { LIBRARY } from "../engine/library";
import type { MetricDef } from "../types/library";

export const METRICS: MetricDef[] = LIBRARY.metrics;
// Presentation only. Preserve the API metric IDs and report thresholds.
const gradient: MetricDef = {
  id: "rssi-gradient", label: "Signal strength (RSSI)", unit: "dBm", kind: "continuous",
  stops: [[-90, "#be354b", "−90"], [-75, "#f97539", "−75"], [-67, "#ffe575", "−67"],
    [-60, "#aadb53", "−60"], [-50, "#2cc287", "−50"], [-40, "#00a9bb", "−40"],
    [-30, "#2461be", "−30"], [-20, "#372689", "−20+"]],
};
export const colorScale = (metric: string, continuous: boolean) =>
  continuous && metric === "rssi" ? gradient.id : metric;
export const metricDef = (id: string) => id === gradient.id ? gradient : METRICS.find(m => m.id === id) ?? METRICS[0];

export function hexToRgba(hex: string): [number, number, number, number] {
  let h = hex.replace("#", "");
  if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16), h.length >= 8 ? parseInt(h.slice(6, 8), 16) : 255];
}

interface CompiledStops { kind: MetricDef["kind"]; th: number[]; col: [number, number, number, number][] }
const compiledCache = new Map<string, CompiledStops>();
function getCompiled(md: MetricDef): CompiledStops {
  let c = compiledCache.get(md.id);
  if (!c) {
    const stops = [...md.stops].sort((a, b) => a[0] - b[0]);
    c = { kind: md.kind, th: stops.map((s) => s[0]), col: stops.map((s) => hexToRgba(s[1])) };
    compiledCache.set(md.id, c);
  }
  return c;
}

export function categoricalColor(v: number): [number, number, number, number] {
  if (!Number.isFinite(v) || v < 0) return [0, 0, 0, 0];
  const hue = ((Math.imul(Math.round(v), 2654435761) >>> 0) % 360) / 360;
  const s = 0.65, val = 0.9;
  const i = Math.floor(hue * 6), f = hue * 6 - i;
  const p = val * (1 - s), q = val * (1 - f * s), t = val * (1 - (1 - f) * s);
  const [r, g, b] = [[val, t, p], [q, val, p], [p, val, t], [p, q, val], [t, p, val], [val, p, q]][i % 6];
  return [r * 255, g * 255, b * 255, 255];
}

export function colorFor(md: MetricDef, v: number): [number, number, number, number] {
  if (md.kind === "categorical") return categoricalColor(v);
  if (!Number.isFinite(v)) return [0, 0, 0, 0];
  const { th, col } = getCompiled(md);
  if (!th.length || v < th[0]) return [0, 0, 0, 0];
  if (md.kind === "step") {
    let c = col[0];
    for (let i = 0; i < th.length; i++) if (v >= th[i]) c = col[i];
    return c;
  }
  for (let i = 0; i < th.length - 1; i++) {
    if (v < th[i + 1]) {
      const t = (v - th[i]) / (th[i + 1] - th[i]);
      const a = col[i], b = col[i + 1];
      return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t, a[3] + (b[3] - a[3]) * t];
    }
  }
  return col[col.length - 1];
}

/** Build an RGBA image of a metric grid (used by 3D view, PNG export and the 2D fallback renderer). */
export function colorizeGrid(values: Float32Array, nx: number, ny: number, metric: string, alpha = 1): ImageData {
  const md = metricDef(metric);
  const img = new ImageData(nx, ny);
  for (let i = 0; i < nx * ny; i++) {
    const c = colorFor(md, values[i]);
    img.data[i * 4] = c[0];
    img.data[i * 4 + 1] = c[1];
    img.data[i * 4 + 2] = c[2];
    img.data[i * 4 + 3] = c[3] * alpha;
  }
  return img;
}

export function formatValue(metric: string, v: number): string {
  if (!Number.isFinite(v)) return "—";
  const md = metricDef(metric);
  if (["rssi", "secondary", "floor_bleed", "noise"].includes(metric)) return `${v.toFixed(1)} dBm`;
  if (["snr", "sinr"].includes(metric)) return `${v.toFixed(1)} dB`;
  if (["data_rate", "capacity"].includes(metric)) return `${v.toFixed(0)} Mbps`;
  if (["utilization", "retries", "packet_loss"].includes(metric)) return `${v.toFixed(metric === "packet_loss" ? 2 : 0)} %`;
  if (metric === "requirements") return v === 0 ? "meets all" : failureText(v);
  if (metric === "sticky") return v ? "sticky risk" : "ok";
  return `${Math.round(v * 10) / 10}${md.unit ? " " + md.unit : ""}`;
}

export function failureText(bits: number) {
  const out: string[] = [];
  if (bits & 1) out.push("RSSI");
  if (bits & 2) out.push("SNR");
  if (bits & 4) out.push("secondary");
  if (bits & 8) out.push("CCI");
  if (bits & 16) out.push("data rate");
  return out.length ? "fails " + out.join(", ") : "meets all";
}
