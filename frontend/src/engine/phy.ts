// PHY abstraction (MCS, rates, PER/retry). Mirrors backend/app/rf/phy.py.
import { LIBRARY } from "./library";

const SNR_REQ = LIBRARY.mcs_snr_req_db;
const LINK_SIGMA_DB = 3.0;

export function normWidth(w: number) {
  for (const x of [20, 40, 80, 160, 320]) if (w <= x) return x;
  return 320;
}

/** Returns [mcs, rateMbps]; mcs = -1 means no link. */
export function selectMcs(sinr: number, width: number, nss: number, standard = "ax", margin = 0): [number, number] {
  const std = LIBRARY.standards[standard] ?? LIBRARY.standards.ax;
  const w = Math.min(normWidth(width), std.max_width);
  const s = sinr - margin;
  if (!Number.isFinite(s)) return [-1, 0];
  let mcs = -1;
  for (let i = 0; i <= std.max_mcs; i++) if (s >= SNR_REQ[i]) mcs = i;
  if (mcs < 0) return [-1, 0];
  return [mcs, (standard === "be" ? LIBRARY.eht_rates : LIBRARY.he_rates)[String(w)][mcs] * std.rate_scale * Math.max(1, nss)];
}

// erfc approximation (W. J. Cody rational approx, |err| < 1.2e-7)
export function erfc(x: number): number {
  const z = Math.abs(x);
  const t = 1 / (1 + 0.5 * z);
  const r = t * Math.exp(-z * z - 1.26551223 + t * (1.00002368 + t * (0.37409196 + t * (0.09678418 +
    t * (-0.18628806 + t * (0.27886807 + t * (-1.13520398 + t * (1.48851587 + t * (-0.82215223 + t * 0.17087277)))))))));
  return x >= 0 ? r : 2 - r;
}

export function linkPer(sinr: number, mcs: number) {
  if (mcs < 0) return 1;
  const margin = sinr - SNR_REQ[Math.min(mcs, SNR_REQ.length - 1)];
  return 0.5 * erfc((margin + 2) / (LINK_SIGMA_DB * Math.SQRT2));
}

export function retryProbability(per: number, cci: number, activeClients = 0) {
  const contenders = Math.min(30, Math.max(0, 2 * cci + 0.1 * activeClients));
  const pColl = 1 - 0.97 ** contenders;
  return 1 - (1 - per) * (1 - pColl);
}

export function packetLoss(retry: number, retryLimit = 7) {
  return retry ** (retryLimit + 1);
}
