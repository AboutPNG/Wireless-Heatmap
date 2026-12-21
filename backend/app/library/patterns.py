"""Antenna pattern synthesis and vendor pattern-file parsing.

Pattern convention (shared with the TypeScript engine):

* ``h`` – 360 samples, attenuation in dB (>= 0) relative to peak, index = azimuth
  in degrees measured clockwise in the floor plane from the AP's boresight
  (``ap.azimuth_deg``).
* ``v`` – 181 samples, attenuation in dB (>= 0) relative to peak, index =
  elevation + 90 where elevation -90 = straight down (nadir), 0 = horizon,
  +90 = straight up.  The pattern is expressed for the AP's intended mounting.

Gain toward a direction = peak_gain - min(h[az] + v[el], 40).
"""
from __future__ import annotations

import bisect
import math
import re

MAX_ATT_DB = 40.0


def _clamp(x: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, x))


def _round(values):
    return [round(float(v), 2) for v in values]


def synthesize(recipe: dict, band: str) -> dict:
    kind = recipe["type"]
    hi_band = band in ("5", "6")
    h = [0.0] * 360
    v = [0.0] * 181

    if kind == "downtilt_omni":
        ripple = recipe.get("ripple_db", 1.5) + (0.5 if hi_band else 0.0)
        peak = recipe.get("peak_elev_deg", -30)
        bw = max(float(recipe.get("beamwidth_deg", 90)), 1e-3)
        for a in range(360):
            h[a] = ripple * (1 - math.cos(math.radians(4 * a))) / 2
        for i in range(181):
            el = i - 90
            att = min(12.0 * ((el - peak) / bw) ** 2, 18.0)
            if el > 0:  # back side of a ceiling-mounted AP
                att += 8.0 * math.sin(math.radians(el))
            v[i] = _clamp(att, 0.0, 25.0)
    elif kind == "wallplate":
        fbw = max(float(recipe.get("front_beamwidth_deg", 150)), 1e-3)
        fb = recipe.get("front_to_back_db", 10)
        peak = recipe.get("peak_elev_deg", -10)
        bw = max(float(recipe.get("beamwidth_deg", 80)), 1e-3)
        for a in range(360):
            ang = a if a <= 180 else 360 - a
            h[a] = _clamp(3.0 * (ang / (fbw / 2)) ** 2, 0.0, fb)
        for i in range(181):
            el = i - 90
            v[i] = _clamp(12.0 * ((el - peak) / bw) ** 2, 0.0, 20.0)
    elif kind == "dipole":
        bw = max(float(recipe.get("beamwidth_deg", 60)), 1e-3)
        sla = recipe.get("sidelobe_db", 15)
        for i in range(181):
            el = i - 90
            v[i] = min(12.0 * (el / bw) ** 2, sla)
    elif kind == "outdoor_omni":
        bw = max(float(recipe.get("beamwidth_deg", 28)) * (0.9 if hi_band else 1.0), 1e-3)
        sla = recipe.get("sidelobe_db", 18)
        for a in range(360):
            h[a] = 0.8 * (1 - math.cos(math.radians(3 * a))) / 2
        for i in range(181):
            el = i - 90
            v[i] = min(12.0 * ((el + 2) / bw) ** 2, sla)
    else:
        raise ValueError(f"unknown pattern type {kind}")
    return {"h": _round(h), "v": _round(v), "synthetic": True, "recipe": kind}


def parse_planet_msi(text: str) -> dict:
    """Parse a Planet/MSI (.msi/.pln) antenna pattern file.

    Format (whitespace separated)::

        NAME ...
        FREQUENCY 5500
        GAIN 5.7 dBi
        HORIZONTAL 360
        0 0.0
        1 0.1
        ...
        VERTICAL 360
        0 0.0
        ...

    In MSI files vertical angles run 0..359 where 0 = horizon, 90 = straight down,
    270 = straight up (values are attenuation in dB).  Returns arrays in this
    application's convention plus header metadata.
    """
    lines = [ln.strip() for ln in text.splitlines() if ln.strip()]
    meta: dict = {}
    h_raw: dict[int, float] = {}
    v_raw: dict[int, float] = {}
    section = None
    for ln in lines:
        up = ln.upper()
        m = re.match(r"^(HORIZONTAL|VERTICAL)\s+(\d+)", up)
        if m:
            section = m.group(1)
            continue
        if section and ln[0] in ("#", ";"):
            continue
        parts = ln.split()
        if section and len(parts) >= 2:
            try:
                ang = int(round(float(parts[0]))) % 360
                raw_val = float(parts[1])
                if not math.isfinite(raw_val):
                    raise ValueError(f"non-finite pattern value: {parts[1]}")
            except ValueError:
                section = None
            else:
                (h_raw if section == "HORIZONTAL" else v_raw)[ang] = raw_val
                continue
        key = parts[0].upper()
        rest = " ".join(parts[1:])
        if key == "GAIN":
            nums = re.findall(r"-?\d+(?:\.\d+)?", rest)
            if not nums:
                raise ValueError(f"invalid GAIN line: {ln}")
            g = float(nums[0])
            if "DBD" in rest.upper():
                g += 2.15
            meta["gain_dbi"] = g
        elif key == "FREQUENCY":
            nums = re.findall(r"\d+(?:\.\d+)?", rest)
            if not nums:
                raise ValueError(f"invalid FREQUENCY line: {ln}")
            meta["frequency_mhz"] = float(nums[0])
        elif key in ("NAME", "MAKE", "TILT", "POLARIZATION", "COMMENT"):
            meta[key.lower()] = rest
    if not h_raw or not v_raw:
        raise ValueError("pattern file must contain HORIZONTAL and VERTICAL sections")

    # Convert signed dBi or negative attenuation values into >= 0 relative attenuation
    def _normalise_vals(raw: dict[int, float]) -> dict[int, float]:
        if all(val <= 0 for val in raw.values()) and any(val < 0 for val in raw.values()):
            peak = max(raw.values())
            return {k: peak - val for k, val in raw.items()}
        return {k: abs(val) for k, val in raw.items()}

    h_raw = _normalise_vals(h_raw)
    v_raw = _normalise_vals(v_raw)

    def _interp(raw: dict[int, float], n: int) -> list[float]:
        keys = sorted(raw)
        klen = len(keys)
        out = []
        for a in range(n):
            if a in raw:
                out.append(raw[a])
                continue
            pos = bisect.bisect_left(keys, a)
            lo = keys[pos - 1] if pos > 0 else keys[-1]
            hi = keys[pos] if pos < klen else keys[0]
            if lo == hi:
                out.append(raw[lo])
            else:
                span = (hi - lo) % 360 or 360
                f = ((a - lo) % 360) / span
                out.append(raw[lo] * (1 - f) + raw[hi] * f)
        return out

    h = _interp(h_raw, 360)
    v360 = _interp(v_raw, 360)
    # MSI vertical: 0 = horizon, 90 = down, 270 = up  →  our elevation el (-90..90)
    v = []
    for i in range(181):
        el = i - 90
        msi_angle = (-el) % 360
        v.append(v360[msi_angle])
    base_h = min(h)
    base_v = min(v)
    return {
        "h": _round([x - base_h for x in h]),
        "v": _round([x - base_v for x in v]),
        "synthetic": False,
        "meta": meta,
    }
