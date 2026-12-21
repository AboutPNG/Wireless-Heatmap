import type { Units } from "../types/project";

export const UNIT_M: Record<Units, number> = { m: 1, cm: 0.01, ft: 0.3048, in: 0.0254 };
export const UNIT_LABEL: Record<Units, string> = { m: "m", cm: "cm", ft: "ft", in: "in" };

export const toUnits = (m: number, u: Units) => m / UNIT_M[u];
export const fromUnits = (v: number, u: Units) => v * UNIT_M[u];

export function fmtLen(m: number, u: Units, digits?: number): string {
  const v = toUnits(m, u);
  const d = digits ?? (u === "cm" || u === "in" ? 0 : Math.abs(v) < 10 ? 2 : 1);
  return `${v.toFixed(d)} ${UNIT_LABEL[u]}`;
}

export function fmtArea(m2: number, u: Units): string {
  if (u === "ft" || u === "in") return `${(m2 / 0.09290304).toFixed(0)} ft²`;
  return `${m2.toFixed(0)} m²`;
}

/** "Nice" ruler step in metres for the given pixels-per-metre and units. */
export function niceStep(pxPerM: number, u: Units, targetPx = 80): number {
  if (!(pxPerM > 0 && Number.isFinite(pxPerM))) return 1;
  const unitM = UNIT_M[u === "in" ? "ft" : u === "cm" ? "m" : u];
  const raw = targetPx / pxPerM / unitM;
  const p = 10 ** Math.floor(Math.log10(raw));
  const n = raw / p;
  const k = n < 1.5 ? 1 : n < 3.5 ? 2 : n < 7.5 ? 5 : 10;
  return k * p * unitM;
}
