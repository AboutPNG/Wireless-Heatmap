"""Channel, spectrum and regulatory helpers (mirrored in frontend/src/engine/channels.ts)."""
from __future__ import annotations

import functools
import math

import numpy as np

from .library import load_library

PSC_6GHZ = [5 + 16 * k for k in range(15)]  # 6 GHz preferred scanning channels


def channel_center_mhz(band: str, ch: float) -> float:
    if band == "2.4":
        return 2484.0 if ch == 14 else 2407.0 + 5.0 * ch
    if band == "5":
        return 5000.0 + 5.0 * ch
    return 5950.0 + 5.0 * ch


def domain(domain_id: str) -> dict:
    lib = load_library()
    return lib["regulatory"].get(domain_id) or lib["regulatory"]["US"]


def domain_channels(domain_id: str, band: str, unii4: bool = False) -> list[int]:
    d = domain(domain_id)
    chans = list(d["channels"][band])
    if band == "5" and unii4:
        chans += d["channels"].get("5_unii4", [])
    return chans


def bonded_block(band: str, primary: int, width: int) -> tuple[list[int], float]:
    """Return (20 MHz member channels, center channel number) for a primary + width."""
    k = max(1, width // 20)
    if band == "2.4":
        if k == 1:
            return [primary], float(primary)
        sec = primary + 4 if primary <= 7 else primary - 4
        members = sorted([primary, sec])
        return members, (members[0] + members[1]) / 2
    if band == "5":
        base = 36 if primary < 149 else 149
        idx = (primary - base) // 4
        first = base + (idx // k) * k * 4
    else:
        idx = (primary - 1) // 4
        # 320-1 and 320-2 overlap. Encode each centre through a
        # canonical primary in the lower 160 MHz (last block also accepts the upper half).
        first = 1 + (min(idx // 8, 5) * 32 if width == 320 else (idx // k) * k * 4)
    members = [first + 4 * i for i in range(k)]
    return members, first + (k - 1) * 2.0


def block_valid(domain_id: str, band: str, primary: int, width: int, unii4: bool = False) -> bool:
    if width == 320 and band != "6":
        return False
    members, _ = bonded_block(band, primary, width)
    allowed = set(domain_channels(domain_id, band, unii4))
    return primary in members and all(m in allowed for m in members)


def is_dfs(domain_id: str, band: str, primary: int, width: int) -> bool:
    if band != "5":
        return False
    members, _ = bonded_block(band, primary, width)
    return any(m in domain(domain_id)["dfs"] for m in members)


def is_weather_radar(domain_id: str, band: str, primary: int, width: int) -> bool:
    if band != "5":
        return False
    members, _ = bonded_block(band, primary, width)
    return any(m in domain(domain_id)["weather_radar"] for m in members)


def radio_center_mhz(band: str, primary: int, width: int) -> float:
    _, center = bonded_block(band, primary, width)
    return channel_center_mhz(band, center)


def candidate_blocks(domain_id: str, band: str, width: int, allow_dfs: bool = True,
                     exclude_weather: bool = True, unii4: bool = False,
                     exclude: list[int] | None = None) -> list[int]:
    """Distinct bonded blocks available, returned as their preferred primary channel."""
    exclude = set(exclude or [])
    if width == 320 and band != "6":
        return []
    seen = set()
    out = []
    if band == "2.4":
        reg = load_library()["regulatory"]
        is_us = domain_id == "US" or domain_id not in reg
        if width == 20:
            return [c for c in ([1, 6, 11] if is_us else [1, 5, 9, 13]) if c not in exclude]
        cands = [3] if is_us else [3, 7]
        return [c for c in cands if not any(m in exclude for m in bonded_block("2.4", c, width)[0])]
    for ch in domain_channels(domain_id, band, unii4):
        members, center = bonded_block(band, ch, width)
        if center in seen:
            continue
        if not block_valid(domain_id, band, ch, width, unii4):
            continue
        if any(m in exclude for m in members):
            continue
        if not allow_dfs and is_dfs(domain_id, band, ch, width):
            continue
        if exclude_weather and is_weather_radar(domain_id, band, ch, width):
            continue
        seen.add(center)
        primary = members[0]
        if band == "6":
            psc = [m for m in members if m in PSC_6GHZ]
            if psc:
                primary = psc[0]
        out.append(primary)
    return out


def max_eirp_dbm(domain_id: str, band: str, primary: int, width: int) -> float:
    d = domain(domain_id)
    e = d["eirp_max_dbm"]
    if band == "2.4":
        return e["2.4"]
    if band == "6":
        return min(d["lpi_psd_dbm_mhz"] + 10 * math.log10(max(width, 20)), d["lpi_eirp_cap_dbm"])
    members, _ = bonded_block(band, primary, width)
    caps = []
    for ch in members:
        if ch >= 149:
            caps.append(e.get("5_unii3", 30.0))
        elif ch <= 48:
            caps.append(e["5_unii1"])
        elif ch >= 100 and "5_dfs_high" in e:
            caps.append(e["5_dfs_high"])
        else:
            caps.append(e["5_dfs"])
    return min(caps)


# --------------------------------------------------------------------------
# Spectral overlap using the 802.11 OFDM transmit spectral mask.
# --------------------------------------------------------------------------
def _mask_dbr(offset_mhz: np.ndarray, width: float) -> np.ndarray:
    a = np.abs(offset_mhz)
    xs = [0.0, width / 2 - 1, width / 2 + 1, width, 1.5 * width, 3 * width]
    ys = [0.0, 0.0, -20.0, -28.0, -40.0, -40.0]
    out = np.interp(a, xs, ys)
    out[a > 3 * width] = -200.0
    return out


@functools.lru_cache(maxsize=8192)
def overlap_factor(tx_center: float, tx_width: int, rx_center: float, rx_width: int) -> float:
    """Fraction of a transmitter's in-band power that lands in a receiver's channel.

    Normalised so that identical channels give 1.0.
    """
    if tx_width <= 0 or rx_width <= 0:
        return 0.0
    if abs(tx_center - rx_center) > 3 * tx_width + rx_width:
        return 0.0
    step = 0.25
    f = np.arange(rx_center - rx_width / 2 + step / 2, rx_center + rx_width / 2, step)
    p = 10 ** (_mask_dbr(f - tx_center, tx_width) / 10)
    f_in = np.arange(tx_center - tx_width / 2 + step / 2, tx_center + tx_width / 2, step)
    p_in = 10 ** (_mask_dbr(f_in - tx_center, tx_width) / 10)
    return float(min(1.0, p.sum() / p_in.sum()))


def noise_dbm(noise20: dict, band: str, width: int) -> float:
    return float(noise20.get(band, -95.0)) + 10 * math.log10(max(width, 20) / 20)
