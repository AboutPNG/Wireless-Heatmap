// Channel, spectrum and regulatory helpers. Mirrors backend/app/rf/channels.py.
import { LIBRARY } from "./library";

export const PSC_6GHZ = Array.from({ length: 15 }, (_, k) => 5 + 16 * k);

export function channelCenterMhz(band: string, ch: number): number {
  if (band === "2.4") return ch === 14 ? 2484 : 2407 + 5 * ch;
  if (band === "5") return 5000 + 5 * ch;
  return 5950 + 5 * ch;
}

export function domain(id: string) {
  return LIBRARY.regulatory[id] ?? LIBRARY.regulatory.US;
}

export function domainChannels(domainId: string, band: string, unii4 = false): number[] {
  const d = domain(domainId);
  const chans = [...d.channels[band]];
  if (band === "5" && unii4) chans.push(...(d.channels["5_unii4"] ?? []));
  return chans;
}

export function bondedBlock(band: string, primary: number, width: number): [number[], number] {
  const k = Math.max(1, Math.floor(width / 20));
  if (band === "2.4") {
    if (k === 1) return [[primary], primary];
    const sec = primary <= 7 ? primary + 4 : primary - 4;
    const m = [primary, sec].sort((a, b) => a - b);
    return [m, (m[0] + m[1]) / 2];
  }
  let first: number;
  if (band === "5") {
    const base = primary < 149 ? 36 : 149;
    const idx = Math.floor((primary - base) / 4);
    first = base + Math.floor(idx / k) * k * 4;
  } else {
    const idx = Math.floor((primary - 1) / 4);
    // Match the six canonical 320-1 / 320-2 centres used by the planner.
    first = 1 + (width === 320 ? Math.min(Math.floor(idx / 8), 5) * 32 : Math.floor(idx / k) * k * 4);
  }
  const members = Array.from({ length: k }, (_, i) => first + 4 * i);
  return [members, first + (k - 1) * 2];
}

export function blockValid(domainId: string, band: string, primary: number, width: number, unii4 = false) {
  const [members] = bondedBlock(band, primary, width);
  if (width === 320 && band !== "6") return false;
  const allowed = new Set(domainChannels(domainId, band, unii4));
  return members.includes(primary) && members.every((m) => allowed.has(m));
}

export function isDfs(domainId: string, band: string, primary: number, width: number) {
  if (band !== "5") return false;
  const [members] = bondedBlock(band, primary, width);
  const dfs: number[] = domain(domainId).dfs;
  return members.some((m) => dfs.includes(m));
}

export function radioCenterMhz(band: string, primary: number, width: number) {
  return channelCenterMhz(band, bondedBlock(band, primary, width)[1]);
}

export function validPrimaries(domainId: string, band: string, width: number): number[] {
  if (band === "2.4") return domainChannels(domainId, band);
  return domainChannels(domainId, band, true).filter((c) => blockValid(domainId, band, c, width, true));
}

export function maxEirpDbm(domainId: string, band: string, primary: number, width: number): number {
  const d = domain(domainId);
  const e = d.eirp_max_dbm;
  if (band === "2.4") return e["2.4"];
  if (band === "6") return Math.min(d.lpi_psd_dbm_mhz + 10 * Math.log10(Math.max(width, 20)), d.lpi_eirp_cap_dbm);
  const [members] = bondedBlock(band, primary, width);
  let cap = Infinity;
  for (const ch of members) {
    if (ch >= 149) cap = Math.min(cap, e["5_unii3"] ?? 30);
    else if (ch <= 48) cap = Math.min(cap, e["5_unii1"]);
    else if (ch >= 100 && e["5_dfs_high"] !== undefined) cap = Math.min(cap, e["5_dfs_high"]);
    else cap = Math.min(cap, e["5_dfs"]);
  }
  return Number.isFinite(cap) ? cap : e["5_dfs"];
}

function interp(x: number, xs: number[], ys: number[]) {
  if (x <= xs[0]) return ys[0];
  for (let i = 1; i < xs.length; i++) {
    if (x <= xs[i]) {
      const t = (x - xs[i - 1]) / (xs[i] - xs[i - 1] || 1);
      return ys[i - 1] + t * (ys[i] - ys[i - 1]);
    }
  }
  return ys[ys.length - 1];
}

function maskDbr(offset: number, width: number) {
  const a = Math.abs(offset);
  if (a > 3 * width) return -200;
  return interp(a, [0, width / 2 - 1, width / 2 + 1, width, 1.5 * width, 3 * width], [0, 0, -20, -28, -40, -40]);
}

const ovlCache = new Map<string, number>();
/** Fraction of a transmitter's in-band power landing in a receiver channel (1.0 = co-channel). */
export function overlapFactor(txC: number, txW: number, rxC: number, rxW: number): number {
  if (txW <= 0 || rxW <= 0) return 0;
  if (Math.abs(txC - rxC) > 3 * txW + rxW) return 0;
  const key = `${txC}|${txW}|${rxC}|${rxW}`;
  const hit = ovlCache.get(key);
  if (hit !== undefined) return hit;
  const step = 0.25;
  let p = 0;
  for (let f = rxC - rxW / 2 + step / 2; f < rxC + rxW / 2; f += step) p += 10 ** (maskDbr(f - txC, txW) / 10);
  let pin = 0;
  for (let f = txC - txW / 2 + step / 2; f < txC + txW / 2; f += step) pin += 10 ** (maskDbr(f - txC, txW) / 10);
  const v = Math.min(1, p / pin);
  ovlCache.set(key, v);
  return v;
}

export function noiseDbm(noise20: Record<string, number>, band: string, width: number) {
  return (noise20[band] ?? -95) + 10 * Math.log10(Math.max(width, 20) / 20);
}
