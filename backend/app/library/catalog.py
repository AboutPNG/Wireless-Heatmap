"""Source catalog for the built-in RF library.

This module is the *authoring* source.  ``scripts/build_library.py`` expands it
(combining sampled and parametric antenna patterns) into ``shared/rf-library.json`` which is the
single runtime source of truth for both the Python engine and the TypeScript
engine in the browser.

Data provenance
---------------
Antenna peak gains were taken from HPE Aruba Networking datasheets (or reseller
copies of them) where available; see ``source`` on each model.  Maximum conducted
transmit powers are nominal per-chain values aggregated across chains and MUST be
checked against the current datasheet for the deployment's regulatory domain.
Models flagged ``verified: False`` had no public datasheet at build time and are
modelled on their closest series sibling.

Where sampled chamber plots are unavailable, parametric patterns reproduce the
documented shape class (down-tilt omni, wall-plate semi-directional, dipole,
outdoor omni).  Vendor pattern files (Planet/MSI ``.msi``/``.pln``) can be imported
per model through the API to replace them.
"""
from __future__ import annotations

BANDS = {
    "2.4": {"label": "2.4 GHz", "default_center_mhz": 2437},
    "5": {"label": "5 GHz", "default_center_mhz": 5500},
    "6": {"label": "6 GHz", "default_center_mhz": 6475},
}

# ---------------------------------------------------------------------------
# Regulatory domains (simplified to what predictive design needs).
# eirp_max_dbm: per band (or per channel group for 5 GHz); 6 GHz LPI uses a PSD
# limit (dBm/MHz) plus an absolute cap.
# ---------------------------------------------------------------------------
REGULATORY = {
    "US": {
        "name": "United States (FCC)",
        "channels": {
            "2.4": list(range(1, 12)),
            "5": [36, 40, 44, 48, 52, 56, 60, 64, 100, 104, 108, 112, 116, 120, 124, 128,
                  132, 136, 140, 144, 149, 153, 157, 161, 165],
            "5_unii4": [169, 173, 177],
            "6": list(range(1, 234, 4)),
        },
        "dfs": [52, 56, 60, 64, 100, 104, 108, 112, 116, 120, 124, 128, 132, 136, 140, 144],
        "weather_radar": [120, 124, 128],
        "eirp_max_dbm": {"2.4": 36.0, "5_unii1": 36.0, "5_dfs": 30.0, "5_unii3": 36.0},
        "lpi_psd_dbm_mhz": 5.0,
        "lpi_eirp_cap_dbm": 30.0,
    },
    "ETSI": {
        "name": "Europe (ETSI)",
        "channels": {
            "2.4": list(range(1, 14)),
            "5": [36, 40, 44, 48, 52, 56, 60, 64, 100, 104, 108, 112, 116, 120, 124, 128,
                  132, 136, 140],
            "5_unii4": [],
            "6": list(range(1, 94, 4)),
        },
        "dfs": [52, 56, 60, 64, 100, 104, 108, 112, 116, 120, 124, 128, 132, 136, 140],
        "weather_radar": [120, 124, 128],
        "eirp_max_dbm": {"2.4": 20.0, "5_unii1": 23.0, "5_dfs": 23.0, "5_dfs_high": 30.0, "5_unii3": 23.0},
        "lpi_psd_dbm_mhz": 10.0,
        "lpi_eirp_cap_dbm": 23.0,
    },
}

# ---------------------------------------------------------------------------
# 802.11ax (HE) PHY rates, 0.8 us GI, Mbps per spatial stream.
# Required SNR derived from the 802.11ax minimum receiver sensitivity table:
# SNR_req = Sens_min + 86 dB (noise -101 dBm/20 MHz + 10 dB NF + 5 dB impl. margin).
# ---------------------------------------------------------------------------
HE_RATES = {
    20: [8.6, 17.2, 25.8, 34.4, 51.6, 68.8, 77.4, 86.0, 103.2, 114.7, 129.0, 143.4],
    40: [17.2, 34.4, 51.6, 68.8, 103.2, 137.6, 154.9, 172.1, 206.5, 229.4, 258.1, 286.8],
    80: [36.0, 72.1, 108.1, 144.1, 216.2, 288.2, 324.3, 360.3, 432.4, 480.4, 540.4, 600.5],
    160: [72.1, 144.1, 216.2, 288.2, 432.4, 576.5, 648.5, 720.6, 864.7, 960.8, 1080.9, 1201.0],
}
# Full-band EHT, 0.8 us GI. Coded bits per subcarrier include the coding rate.
EHT_RATES = {
    w: [round(nsd * b / 13.6, 1) for b in (0.5, 1, 1.5, 2, 3, 4, 4.5, 5, 6, 20/3, 7.5, 25/3, 9, 10)]
    for w, nsd in ((20, 234), (40, 468), (80, 980), (160, 1960), (320, 3920))
}
# The two 4096-QAM thresholds are engineering assumptions, not receiver specs.
MCS_SNR_REQ_DB = [4, 7, 9, 12, 16, 20, 21, 22, 27, 29, 32, 34, 38, 41]
MCS_MODULATION = ["BPSK 1/2", "QPSK 1/2", "QPSK 3/4", "16-QAM 1/2", "16-QAM 3/4", "64-QAM 2/3",
                  "64-QAM 3/4", "64-QAM 5/6", "256-QAM 3/4", "256-QAM 5/6", "1024-QAM 3/4",
                  "1024-QAM 5/6", "4096-QAM 3/4", "4096-QAM 5/6"]
# Standard-specific limits applied on top of the HE table (rates scaled for
# legacy OFDM symbol duration / GI differences).
STANDARDS = {
    "be": {"max_mcs": 13, "rate_scale": 1.0, "max_width": 320},
    "ax": {"max_mcs": 11, "rate_scale": 1.0, "max_width": 160},
    "ac": {"max_mcs": 9, "rate_scale": 0.9, "max_width": 160},
    "n": {"max_mcs": 7, "rate_scale": 0.84, "max_width": 40},
}

# ---------------------------------------------------------------------------
# Construction materials.  ``loss_db`` per band; "5" holds the planning-table value.
# ---------------------------------------------------------------------------
def _m(mid, name, typical, refl, kind="wall", color="#888888", per_meter=False, l24=None, l6=None):
    return {
        "id": mid,
        "name": name,
        "kind": kind,
        "per_meter": per_meter,
        "loss_db": {
            "2.4": l24 if l24 is not None else round(typical * 0.75 * 2) / 2,
            "5": typical,
            "6": l6 if l6 is not None else round(typical * 1.12 * 2) / 2,
        },
        "reflection_loss_db": refl,
        "color": color,
        "builtin": True,
    }


MATERIALS = [
    _m("drywall", "Drywall", 3, 12, color="#9aa5b1"),
    _m("glass", "Glass", 2, 7, kind="window", color="#5ec8f2"),
    _m("brick", "Brick", 8, 8, color="#c0603a"),
    _m("concrete_block", "Concrete Block", 12, 7, color="#8d8d8d"),
    _m("reinforced_concrete", "Reinforced Concrete", 18, 5, color="#5b5b5b"),
    _m("metal_stud", "Metal Stud Wall", 6, 4, color="#7c8fa6"),
    _m("elevator_shaft", "Elevator Shaft", 20, 2, color="#3d3d5c"),
    _m("server_room", "Server Room Wall", 25, 3, color="#2f3b52"),
    _m("metal_door", "Metal Door", 8, 1, kind="door", color="#b0b8c4"),
    _m("fire_door", "Fire Door", 6, 4, kind="door", color="#d9534f"),
    _m("wood_door", "Wood Door", 3, 10, kind="door", color="#a9744f"),
    _m("low_e_glass", "Low-E / Tinted Glass", 25, 3, kind="window", color="#2a9d8f", l24=20, l6=28),
    _m("cubicle", "Cubicle Partition", 1.5, 15, color="#c9b37e", l24=1.0, l6=1.5),
    _m("concrete_slab", "Concrete Floor Slab", 20, 5, kind="floor", color="#666666", l24=15, l6=22),
    _m("wood_floor", "Wood-Frame Floor", 10, 10, kind="floor", color="#b08d57", l24=8, l6=11),
    _m("shelving", "Shelving / Racking (per m)", 0.7, 20, kind="zone", per_meter=True, color="#e9c46a", l24=0.5, l6=0.8),
    _m("crowd", "Dense Crowd (per m)", 0.5, 30, kind="zone", per_meter=True, color="#f4a261", l24=0.3, l6=0.6),
]

# ---------------------------------------------------------------------------
# Propagation environments (dual-slope log-distance; walls are modelled
# explicitly so the exponents represent clutter only).
# ---------------------------------------------------------------------------
ENVIRONMENTS = {
    "free_space": {"name": "Free space (no clutter)", "n1": 2.0, "n2": 2.0, "breakpoint_m": 1000.0, "itu": "office"},
    "open_office": {"name": "Open office / warehouse", "n1": 2.0, "n2": 2.6, "breakpoint_m": 10.0, "itu": "commercial"},
    "office": {"name": "Office / enterprise", "n1": 2.0, "n2": 3.0, "breakpoint_m": 8.0, "itu": "office"},
    "education": {"name": "Education / classrooms", "n1": 2.0, "n2": 3.0, "breakpoint_m": 8.0, "itu": "office"},
    "healthcare": {"name": "Healthcare", "n1": 2.0, "n2": 3.2, "breakpoint_m": 6.0, "itu": "office"},
    "high_density": {"name": "Auditorium / stadium (people)", "n1": 2.1, "n2": 3.3, "breakpoint_m": 6.0, "itu": "commercial"},
    "residential": {"name": "Residential / dorm", "n1": 2.0, "n2": 2.8, "breakpoint_m": 8.0, "itu": "residential"},
    "outdoor": {"name": "Outdoor campus (LOS)", "n1": 2.0, "n2": 2.5, "breakpoint_m": 60.0, "itu": "commercial"},
}

# ITU-R P.1238 approximations: distance power-loss coefficient N and floor
# penetration Lf(n) = lf1 + lf_add * (n - 1).
ITU_P1238 = {
    "N": {
        "2.4": {"residential": 28, "office": 30, "commercial": 22},
        "5": {"residential": 28, "office": 31, "commercial": 24},
        "6": {"residential": 28, "office": 31, "commercial": 24},
    },
    "lf1": {"2.4": 14, "5": 16, "6": 17},
    "lf_add": 4,
}

# ---------------------------------------------------------------------------
# Design requirement profiles.
# ---------------------------------------------------------------------------
DESIGN_PROFILES = {
    "data": {"name": "General Data", "min_rssi": -67, "min_snr": 20, "secondary_rssi": None,
             "max_cci": 2, "min_rate_mbps": 24, "coverage_goal_pct": 95},
    "voice": {"name": "Voice", "min_rssi": -65, "min_snr": 20, "secondary_rssi": -67,
              "max_cci": 1, "min_rate_mbps": 24, "coverage_goal_pct": 98},
    "video": {"name": "Video", "min_rssi": -62, "min_snr": 25, "secondary_rssi": -70,
              "max_cci": 1, "min_rate_mbps": 54, "coverage_goal_pct": 97},
    "high_density": {"name": "High Density", "min_rssi": -60, "min_snr": 25, "secondary_rssi": -67,
                     "max_cci": 1, "min_rate_mbps": 100, "coverage_goal_pct": 98},
}

RSSI_SCALE = [
    {"min": -60, "color": "#1a9850", "label": "Excellent (≥ -60)"},
    {"min": -67, "color": "#91cf60", "label": "Good (≥ -67)"},
    {"min": -70, "color": "#fee08b", "label": "Fair (≥ -70)"},
    {"min": -75, "color": "#fc8d59", "label": "Poor (≥ -75)"},
    {"min": -999, "color": "#d73027", "label": "Very poor (< -75)"},
]

# ---------------------------------------------------------------------------
# Application demand profiles (per active client).
# ---------------------------------------------------------------------------
APP_PROFILES = {
    "web": {"name": "Web / email / LMS", "mbps": 2.0},
    "video_conf": {"name": "Video conferencing (1080p)", "mbps": 3.8},
    "hd_stream": {"name": "HD video streaming", "mbps": 5.0},
    "uhd_stream": {"name": "4K streaming", "mbps": 16.0},
    "voice": {"name": "Voice (VoWLAN)", "mbps": 0.2},
    "online_testing": {"name": "Online testing", "mbps": 1.0},
    "medical_imaging": {"name": "Medical imaging / PACS", "mbps": 20.0},
    "iot": {"name": "IoT telemetry", "mbps": 0.05},
}

# ---------------------------------------------------------------------------
# Client device profiles.
# ---------------------------------------------------------------------------
CLIENTS = [
    {"id": "laptop_ax211", "name": "Student Laptop (Intel AX211)", "category": "laptop", "standard": "ax",
     "bands": ["2.4", "5", "6"], "spatial_streams": 2, "max_width": 160,
     "tx_power_dbm": {"2.4": 18, "5": 17, "6": 15}, "antenna_gain_dbi": 0.0, "noise_figure_db": 6.0,
     "roam_threshold_dbm": -73, "roam_delta_db": 8, "supports_11k": True, "supports_11v": True,
     "supports_11r": True, "height_m": 0.9, "color": "#4e79a7"},
    {"id": "wifi7_str", "name": "Wi-Fi 7 laptop (2×2 STR, 320 MHz)", "category": "laptop", "standard": "be",
     "bands": ["2.4", "5", "6"], "spatial_streams": 2, "max_width": 320, "mlo": "str",
     "tx_power_dbm": {"2.4": 18, "5": 17, "6": 15}, "antenna_gain_dbi": 0.0, "noise_figure_db": 7.0,
     "roam_threshold_dbm": -73, "roam_delta_db": 8, "supports_11k": True, "supports_11v": True,
     "supports_11r": True, "height_m": 1, "color": "#753abc"},
    {"id": "phone_flagship", "name": "Mobile Device (iPhone 16 Pro class)", "category": "phone", "standard": "ax",
     "bands": ["2.4", "5", "6"], "spatial_streams": 2, "max_width": 160,
     "tx_power_dbm": {"2.4": 16, "5": 15, "6": 13}, "antenna_gain_dbi": -2.0, "noise_figure_db": 7.0,
     "roam_threshold_dbm": -70, "roam_delta_db": 8, "supports_11k": True, "supports_11v": True,
     "supports_11r": True, "height_m": 1.2, "color": "#f28e2b"},
    {"id": "tablet_pro", "name": "Tablet (iPad Pro class)", "category": "tablet", "standard": "ax",
     "bands": ["2.4", "5", "6"], "spatial_streams": 2, "max_width": 160,
     "tx_power_dbm": {"2.4": 17, "5": 16, "6": 14}, "antenna_gain_dbi": -1.0, "noise_figure_db": 6.5,
     "roam_threshold_dbm": -70, "roam_delta_db": 8, "supports_11k": True, "supports_11v": True,
     "supports_11r": True, "height_m": 1.0, "color": "#59a14f"},
    {"id": "iot_1x1", "name": "IoT Device (1x1 2.4 GHz)", "category": "iot", "standard": "n",
     "bands": ["2.4"], "spatial_streams": 1, "max_width": 20,
     "tx_power_dbm": {"2.4": 14}, "antenna_gain_dbi": -3.0, "noise_figure_db": 9.0,
     "roam_threshold_dbm": -80, "roam_delta_db": 10, "supports_11k": False, "supports_11v": False,
     "supports_11r": False, "height_m": 1.5, "color": "#b07aa1"},
    {"id": "voice_handset", "name": "VoWLAN Handset (1x1, 2.4/5 GHz)", "category": "voice", "standard": "ac",
     "bands": ["2.4", "5"], "spatial_streams": 1, "max_width": 20,
     "tx_power_dbm": {"2.4": 15, "5": 14}, "antenna_gain_dbi": -2.0, "noise_figure_db": 7.0,
     "roam_threshold_dbm": -67, "roam_delta_db": 6, "supports_11k": True, "supports_11v": True,
     "supports_11r": True, "height_m": 1.3, "color": "#e15759"},
    {"id": "legacy_ac_laptop", "name": "Legacy Laptop (Wi-Fi 5, 2x2)", "category": "laptop", "standard": "ac",
     "bands": ["2.4", "5"], "spatial_streams": 2, "max_width": 80,
     "tx_power_dbm": {"2.4": 17, "5": 16}, "antenna_gain_dbi": 0.0, "noise_figure_db": 7.0,
     "roam_threshold_dbm": -75, "roam_delta_db": 10, "supports_11k": True, "supports_11v": False,
     "supports_11r": False, "height_m": 0.9, "color": "#76b7b2"},
    {"id": "custom", "name": "Custom Client", "category": "custom", "standard": "ax",
     "bands": ["2.4", "5", "6"], "spatial_streams": 2, "max_width": 80,
     "tx_power_dbm": {"2.4": 15, "5": 15, "6": 15}, "antenna_gain_dbi": 0.0, "noise_figure_db": 7.0,
     "roam_threshold_dbm": -72, "roam_delta_db": 8, "supports_11k": True, "supports_11v": True,
     "supports_11r": True, "height_m": 1.0, "color": "#9c755f"},
]

# ---------------------------------------------------------------------------
# Aruba access points.
#   radios[].bands     : bands the radio slot can operate in (first = default)
#   radios[].widths    : supported channel widths (MHz) per band
#   max_tx_dbm         : max aggregate conducted power per band (all chains)
#   gain_dbi           : peak antenna gain per band
#   pattern            : synthetic pattern recipe (see patterns.py)
# ---------------------------------------------------------------------------
_W24 = [20, 40]
_W5_80 = [20, 40, 80]
_W5_160 = [20, 40, 80, 160]
_W6 = [20, 40, 80, 160]

CEILING = {"type": "downtilt_omni", "peak_elev_deg": -30, "beamwidth_deg": 90, "ripple_db": 1.5}
WALLPLATE = {"type": "wallplate", "front_beamwidth_deg": 150, "front_to_back_db": 10, "peak_elev_deg": -10,
             "beamwidth_deg": 80}
DIPOLE = {"type": "dipole", "beamwidth_deg": 60, "sidelobe_db": 15}
OUTDOOR_OMNI = {"type": "outdoor_omni", "beamwidth_deg": 28, "sidelobe_db": 18}

_DS_505 = "HPE Aruba Networking AP-505 datasheet (peak gain 4.9/5.7 dBi)"


def _radio(slot, bands, ss, widths):
    return {"slot": slot, "bands": bands, "spatial_streams": ss, "widths": widths}


AP_MODELS = [
    # ------------------------------ 500 series (Wi-Fi 6) ----------------------
    {"id": "AP-503", "series": "500", "family": "500 Series Campus", "wifi": "Wi-Fi 6 (802.11ax)",
     "description": "Entry dual-radio 2x2 Wi-Fi 6 campus AP, integrated down-tilt omni antennas.",
     "antenna_type": "Integrated down-tilt omni", "mounting": "ceiling", "environment": "indoor",
     "radios": [_radio(0, ["2.4"], {"2.4": 2}, {"2.4": [20]}), _radio(1, ["5"], {"5": 2}, {"5": _W5_80})],
     "max_tx_dbm": {"2.4": 21, "5": 21}, "gain_dbi": {"2.4": 1.7, "5": 4.8}, "pattern": CEILING,
     "max_data_rate_mbps": 1487, "uplink": "1x 1GbE", "power_draw_w": 11.0, "verified": True,
     "source": "HPE product specifications (peak gain 1.7/4.8 dBi); tx power nominal"},
    {"id": "AP-504", "series": "500", "family": "500 Series Campus", "wifi": "Wi-Fi 6 (802.11ax)",
     "description": "Dual-radio 2x2 Wi-Fi 6, RP-SMA connectors for external antennas (gain set by antenna).",
     "antenna_type": "External (RP-SMA) – dipole assumed", "mounting": "ceiling", "environment": "indoor",
     "radios": [_radio(0, ["2.4"], {"2.4": 2}, {"2.4": _W24}), _radio(1, ["5"], {"5": 2}, {"5": _W5_80})],
     "max_tx_dbm": {"2.4": 21, "5": 21}, "gain_dbi": {"2.4": 4.0, "5": 5.0}, "pattern": DIPOLE,
     "max_data_rate_mbps": 1774, "uplink": "1x 1GbE", "power_draw_w": 13.0, "verified": True,
     "source": "AP-504/505 shared spec table; antenna gain depends on selected external antenna"},
    {"id": "AP-505", "series": "500", "family": "500 Series Campus", "wifi": "Wi-Fi 6 (802.11ax)",
     "description": "Dual-radio 2x2 Wi-Fi 6 campus AP, integrated down-tilt omni antennas.",
     "antenna_type": "Integrated down-tilt omni", "mounting": "ceiling", "environment": "indoor",
     "radios": [_radio(0, ["2.4"], {"2.4": 2}, {"2.4": _W24}), _radio(1, ["5"], {"5": 2}, {"5": _W5_80})],
     "max_tx_dbm": {"2.4": 21, "5": 21}, "gain_dbi": {"2.4": 4.9, "5": 5.7}, "pattern": CEILING,
     "max_data_rate_mbps": 1774, "uplink": "1x 1GbE", "power_draw_w": 13.0, "verified": True,
     "source": _DS_505},
    {"id": "AP-505H", "series": "500", "family": "500H Series Hospitality", "wifi": "Wi-Fi 6 (802.11ax)",
     "description": "Wall-plate hospitality AP, 2x2 Wi-Fi 6, semi-directional antennas, 4x downlink ports.",
     "antenna_type": "Integrated semi-directional (wall plate)", "mounting": "wall", "environment": "indoor",
     "radios": [_radio(0, ["2.4"], {"2.4": 2}, {"2.4": _W24}), _radio(1, ["5"], {"5": 2}, {"5": _W5_80})],
     "max_tx_dbm": {"2.4": 21, "5": 21}, "gain_dbi": {"2.4": 5.0, "5": 5.4}, "pattern": WALLPLATE,
     "max_data_rate_mbps": 1774, "uplink": "1x 1GbE (+4 downlink)", "power_draw_w": 16.0, "verified": True,
     "source": "500H series datasheet (peak gain 5.0/5.4 dBi; another copy lists 5.2/5.4)"},
    {"id": "AP-515", "series": "500", "family": "510 Series Campus", "wifi": "Wi-Fi 6 (802.11ax)",
     "description": "Dual-radio Wi-Fi 6: 4x4 MU-MIMO 5 GHz + 2x2 2.4 GHz, integrated down-tilt omni.",
     "antenna_type": "Integrated down-tilt omni", "mounting": "ceiling", "environment": "indoor",
     "radios": [_radio(0, ["2.4"], {"2.4": 2}, {"2.4": _W24}), _radio(1, ["5"], {"5": 4}, {"5": _W5_160})],
     "max_tx_dbm": {"2.4": 21, "5": 24}, "gain_dbi": {"2.4": 3.8, "5": 4.6}, "pattern": CEILING,
     "max_data_rate_mbps": 5378, "uplink": "1x 2.5GbE + 1x 1GbE", "power_draw_w": 20.0, "verified": True,
     "source": "AP-515 datasheet (effective per-antenna peak gain 3.8/4.6 dBi)"},
    {"id": "AP-518", "series": "500", "family": "518 Hardened", "wifi": "Wi-Fi 6 (802.11ax)",
     "description": "Hardened 4x4/2x2 Wi-Fi 6 AP with RP-SMA connectors for external antennas (harsh/industrial).",
     "antenna_type": "External (RP-SMA) – dipole assumed", "mounting": "ceiling", "environment": "indoor",
     "radios": [_radio(0, ["2.4"], {"2.4": 2}, {"2.4": _W24}), _radio(1, ["5"], {"5": 4}, {"5": _W5_160})],
     "max_tx_dbm": {"2.4": 21, "5": 24}, "gain_dbi": {"2.4": 4.0, "5": 5.0}, "pattern": DIPOLE,
     "max_data_rate_mbps": 5378, "uplink": "1x 2.5GbE", "power_draw_w": 22.0, "verified": True,
     "source": "AP-518 datasheet (4x RP-SMA 5 GHz, 2x 2.4 GHz); gain depends on external antenna"},
    # ------------------------------ 600 series (Wi-Fi 6E) ---------------------
    {"id": "AP-603", "series": "600", "family": "600 Series (unverified)", "wifi": "Wi-Fi 6E (802.11ax)",
     "description": "Modelled as an entry dual-radio tri-band 2x2 Wi-Fi 6E AP. No public datasheet was found "
                    "– verify every parameter before use.",
     "antenna_type": "Integrated down-tilt omni (assumed)", "mounting": "ceiling", "environment": "indoor",
     "radios": [_radio(0, ["5", "2.4"], {"2.4": 2, "5": 2}, {"2.4": _W24, "5": _W5_80}),
                _radio(1, ["6", "5"], {"5": 2, "6": 2}, {"5": _W5_80, "6": _W6})],
     "max_tx_dbm": {"2.4": 20, "5": 20, "6": 20}, "gain_dbi": {"2.4": 3.0, "5": 4.5, "6": 4.5}, "pattern": CEILING,
     "max_data_rate_mbps": 3603, "uplink": "1x 2.5GbE", "power_draw_w": 15.0, "verified": False,
     "source": "No datasheet found; values cloned from AP-615 class"},
    {"id": "AP-605", "series": "600", "family": "600H/600R Series", "wifi": "Wi-Fi 6E (802.11ax)",
     "description": "Dual-radio tri-band 2x2 Wi-Fi 6E (605H hospitality / 605R remote variants).",
     "antenna_type": "Integrated semi-directional (wall/desk)", "mounting": "wall", "environment": "indoor",
     "radios": [_radio(0, ["5", "2.4"], {"2.4": 2, "5": 2}, {"2.4": _W24, "5": _W5_80}),
                _radio(1, ["6", "5"], {"5": 2, "6": 2}, {"5": _W5_80, "6": _W6})],
     "max_tx_dbm": {"2.4": 21, "5": 21, "6": 21}, "gain_dbi": {"2.4": 3.5, "5": 4.5, "6": 4.5}, "pattern": WALLPLATE,
     "max_data_rate_mbps": 3603, "uplink": "1x 2.5GbE (+4 downlink on H)", "power_draw_w": 18.0, "verified": False,
     "source": "AP-605H/605R datasheets (dual radio tri-band 2x2, 3.6 Gbps); antenna gain not published in "
               "sources reviewed – assumed"},
    {"id": "AP-615", "series": "600", "family": "610 Series Campus", "wifi": "Wi-Fi 6E (802.11ax)",
     "description": "Compact dual-radio tri-band 2x2 Wi-Fi 6E campus AP with IoT radio.",
     "antenna_type": "Integrated down-tilt omni", "mounting": "ceiling", "environment": "indoor",
     "radios": [_radio(0, ["5", "2.4"], {"2.4": 2, "5": 2}, {"2.4": _W24, "5": _W5_80}),
                _radio(1, ["6", "5"], {"5": 2, "6": 2}, {"5": _W5_80, "6": _W6})],
     "max_tx_dbm": {"2.4": 21, "5": 21, "6": 21}, "gain_dbi": {"2.4": 2.8, "5": 4.5, "6": 4.5}, "pattern": CEILING,
     "max_data_rate_mbps": 3603, "uplink": "1x 2.5GbE", "power_draw_w": 15.5, "verified": True,
     "source": "AP-615 datasheet (peak gain 2.8/4.5/4.5 dBi, 3.6 Gbps)"},
    {"id": "AP-617", "series": "600", "family": "610 Series (unverified)", "wifi": "Wi-Fi 6E (802.11ax)",
     "description": "No public datasheet found for AP-617 – modelled on AP-615. Verify every parameter.",
     "antenna_type": "Integrated down-tilt omni (assumed)", "mounting": "ceiling", "environment": "indoor",
     "radios": [_radio(0, ["5", "2.4"], {"2.4": 2, "5": 2}, {"2.4": _W24, "5": _W5_80}),
                _radio(1, ["6", "5"], {"5": 2, "6": 2}, {"5": _W5_80, "6": _W6})],
     "max_tx_dbm": {"2.4": 21, "5": 21, "6": 21}, "gain_dbi": {"2.4": 2.8, "5": 4.5, "6": 4.5}, "pattern": CEILING,
     "max_data_rate_mbps": 3603, "uplink": "1x 2.5GbE", "power_draw_w": 15.5, "verified": False,
     "source": "No datasheet found; cloned from AP-615"},
    {"id": "AP-635", "series": "600", "family": "630 Series Campus", "wifi": "Wi-Fi 6E (802.11ax)",
     "description": "Tri-radio 2x2 Wi-Fi 6E (2.4 + 5 + 6 GHz simultaneously), ultra tri-band filtering.",
     "antenna_type": "Integrated down-tilt omni", "mounting": "ceiling", "environment": "indoor",
     "radios": [_radio(0, ["2.4"], {"2.4": 2}, {"2.4": _W24}), _radio(1, ["5"], {"5": 2}, {"5": _W5_80}),
                _radio(2, ["6"], {"6": 2}, {"6": _W6})],
     "max_tx_dbm": {"2.4": 21, "5": 21, "6": 21}, "gain_dbi": {"2.4": 4.6, "5": 7.0, "6": 6.3}, "pattern": CEILING,
     "max_data_rate_mbps": 3900, "uplink": "2x 2.5GbE (SmartRate)", "power_draw_w": 21.0, "verified": True,
     "source": "AP-635 datasheet (peak gain 4.6/7.0/6.3 dBi, 3.9 Gbps)"},
    {"id": "AP-655", "series": "600", "family": "650 Series Campus", "wifi": "Wi-Fi 6E (802.11ax)",
     "description": "Tri-radio 4x4 Wi-Fi 6E flagship (2.4 + 5 + 6 GHz), ultra tri-band filtering.",
     "antenna_type": "Integrated down-tilt omni", "mounting": "ceiling", "environment": "indoor",
     "radios": [_radio(0, ["2.4"], {"2.4": 4}, {"2.4": _W24}), _radio(1, ["5"], {"5": 4}, {"5": _W5_80}),
                _radio(2, ["6"], {"6": 4}, {"6": _W6})],
     "max_tx_dbm": {"2.4": 24, "5": 24, "6": 24}, "gain_dbi": {"2.4": 4.8, "5": 5.3, "6": 5.4}, "pattern": CEILING,
     "max_data_rate_mbps": 7800, "uplink": "2x 5GbE (SmartRate)", "power_draw_w": 31.0, "verified": True,
     "source": "650 Series datasheet (peak gain 4.8/5.3/5.4 dBi, +24 dBm per radio, 7.8 Gbps)"},
    {"id": "AP-675", "series": "600", "family": "670 Series Outdoor", "wifi": "Wi-Fi 6E (802.11ax)",
     "description": "Outdoor tri-radio 2x2 Wi-Fi 6E AP, integrated omni antennas, IP67. 6 GHz outdoor "
                    "operation requires Standard Power (AFC).",
     "antenna_type": "Integrated omni (outdoor)", "mounting": "pole", "environment": "outdoor",
     "radios": [_radio(0, ["2.4"], {"2.4": 2}, {"2.4": _W24}), _radio(1, ["5"], {"5": 2}, {"5": _W5_80}),
                _radio(2, ["6"], {"6": 2}, {"6": _W6})],
     "max_tx_dbm": {"2.4": 24, "5": 24, "6": 24}, "gain_dbi": {"2.4": 3.8, "5": 5.7, "6": 5.9},
     "pattern": OUTDOOR_OMNI,
     "max_data_rate_mbps": 3900, "uplink": "1x 2.5GbE + 1x 1GbE", "power_draw_w": 30.0, "verified": True,
     "source": "AP-675 datasheet (omni 3.8/5.7/5.9 dBi); tx power nominal"},
]

# Fixed-band profiles in 2.4 / 5 / 6 GHz order. Keep supported planner
# widths separate from the advertised aggregate PHY rate (especially EHT).
for _model in AP_MODELS:
    _model["vendor"] = "Aruba"


def _profile(vendor, model, generation, streams, gains, powers, rate, uplink, watts,
             *, width5=160, outdoor=False):
    if vendor == "Ubiquiti":
        series = "UniFi"
        url = "https://techspecs.ui.com/unifi/wifi/" + model.lower()
    elif vendor == "Cisco":
        series = "Catalyst"
        n = model[2:6]
        path = "catalyst-9100ax-access-points/cat-9162" if n == "9162" else f"catalyst-{n}-series-access-points/catalyst-{n}"
        url = f"https://www.cisco.com/c/en/us/products/collateral/wireless/{path}-series-access-points-ds.html"
    else:
        series = "Omada"
        url = f"https://www.omadanetworks.com/us/business-networking/omada-wifi-ceiling-mount/{model.lower()}/"
    bands = ("2.4", "5", "6")[:len(streams)]
    widths = ([20] if vendor == "Cisco" else _W24, [w for w in _W5_160 if w <= width5], _W6 + ([320] if generation == "7" else []))
    note = "802.11be EHT · 4096-QAM" + (" · 320 MHz on 6 GHz" if len(bands) == 3 else "") if generation == "7" else "802.11ax planning profile."
    if vendor == "TP-Link":
        note += " US power limits are nominal per-band maxima. Check sub-band and hardware revision."
    return {
        "id": model, "standard": "be" if generation == "7" else "ax", "vendor": vendor, "series": series, "family": f"{vendor} {series}",
        "wifi": f"Wi-Fi {generation}", "description": note, "antenna_type": "Integrated omni",
        "environment": "outdoor" if outdoor else "indoor", "mounting": "pole" if outdoor else "ceiling",
        "radios": [_radio(i, [b], {b: streams[i]}, {b: widths[i]}) for i, b in enumerate(bands)],
        "max_tx_dbm": dict(zip(bands, powers, strict=True)), "gain_dbi": dict(zip(bands, gains, strict=True)),
        "pattern": OUTDOOR_OMNI if outdoor else CEILING, "max_data_rate_mbps": rate,
        "uplink": uplink, "power_draw_w": watts, "verified": True, "source": url,
    }


AP_MODELS.extend([
    _profile("Cisco", "CW9162I", "6E", (2, 2, 2), (4, 5, 5), (20, 20, 20), 3900, "2.5 GbE", 25.5, width5=80),
    _profile("Cisco", "CW9164I", "6E", (2, 4, 4), (3, 5, 4), (23, 23, 23), 7490, "2.5 GbE", 30, width5=80),
    _profile("Cisco", "CW9166I", "6E", (4, 4, 4), (3, 5, 4), (23, 23, 23), 7780, "5 GbE", 30.5, width5=80),
    _profile("TP-Link", "EAP610", "6", (2, 2), (4, 5), (25, 25), 1775, "1 GbE", 11, width5=80),
    _profile("TP-Link", "EAP650", "6", (2, 2), (4, 5), (26, 25), 2976, "1 GbE", 15.5),
    _profile("TP-Link", "EAP653", "6", (2, 2), (4, 5), (25, 25), 2976, "1 GbE", 15.5),
    _profile("TP-Link", "EAP670", "6", (2, 4), (4, 5.5), (25, 28), 5378, "2.5 GbE", 22.3),
    _profile("TP-Link", "EAP773", "7", (2, 2, 2), (4, 5, 5), (25, 25, 23), 10777, "10 GbE", 25.4),
    _profile("TP-Link", "EAP783", "7", (4, 4, 4), (4, 5.5, 5), (28, 28, 28), 21536, "2× 10 GbE", 39),
    _profile("Ubiquiti", "U6-Plus", "6", (2, 2), (3, 5.4), (26, 26), 2974, "1 GbE", 9),
    _profile("Ubiquiti", "U6-Pro", "6", (2, 4), (4, 6), (22, 26), 5374, "1 GbE", 13),
    _profile("Ubiquiti", "U6-Mesh", "6", (2, 4), (3, 5), (22, 26), 5374, "1 GbE", 13, outdoor=True),
    _profile("Ubiquiti", "U6-Enterprise", "6E", (2, 4, 4), (3.2, 5.3, 6), (22, 26, 26), 10174, "2.5 GbE", 22),
    _profile("Ubiquiti", "U7-Lite", "7", (2, 2), (4, 5), (23, 24), 4988, "2.5 GbE", 13),
    _profile("Ubiquiti", "U7-Pro", "7", (2, 2, 2), (4, 6, 5.8), (23, 26, 23), 10788, "2.5 GbE", 21),
    _profile("Ubiquiti", "U7-Pro-Max", "7", (2, 4, 2), (4, 6, 5.9), (23, 29, 23), 15088, "2.5 GbE", 25),
    _profile("Ubiquiti", "U7-Pro-XG", "7", (2, 2, 2), (4, 5, 6), (23, 26, 24), 10788, "10 GbE", 22),
])

DEFAULT_TX_DBM = {"2.4": 12.0, "5": 18.0, "6": 18.0}
DEFAULT_CHANNEL = {"2.4": 1, "5": 36, "6": 5}
DEFAULT_WIDTH = {"2.4": 20, "5": 40, "6": 80}

# ---------------------------------------------------------------------------
# Heatmap metric definitions (shared by UI legends, the WebGL shader and the
# report renderer).  kind "step": colour of the largest threshold <= value,
# transparent below the lowest stop.  kind "continuous": linear interpolation,
# transparent below the first stop.  kind "categorical": colour by value hash.
# ---------------------------------------------------------------------------
_RSSI_STOPS = [[-90, "#d73027", "Very poor (< -75)"], [-75, "#fc8d59", "Poor (-75 to -70)"],
               [-70, "#fee08b", "Fair (-70 to -67)"], [-67, "#91cf60", "Good (-67 to -60)"],
               [-60, "#1a9850", "Excellent (≥ -60)"]]
_SNR_STOPS = [[5, "#d73027", "< 15 dB"], [15, "#fc8d59", "15–20 dB"], [20, "#fee08b", "20–25 dB"],
              [25, "#91cf60", "25–30 dB"], [30, "#1a9850", "30–40 dB"], [40, "#006837", "≥ 40 dB"]]
METRIC_DEFS = [
    {"id": "rssi", "label": "Signal strength (RSSI)", "unit": "dBm", "kind": "step", "stops": _RSSI_STOPS},
    {"id": "snr", "label": "Signal-to-noise ratio", "unit": "dB", "kind": "step", "stops": _SNR_STOPS},
    {"id": "sinr", "label": "SINR (incl. interference)", "unit": "dB", "kind": "step", "stops": _SNR_STOPS},
    {"id": "data_rate", "label": "PHY data rate", "unit": "Mbps", "kind": "continuous",
     "stops": [[1, "#d73027", "1"], [50, "#fc8d59", "50"], [150, "#fee08b", "150"], [400, "#91cf60", "400"],
               [800, "#1a9850", "800"], [1500, "#00441b", "1500"], [3000, "#126ba5", "3000"], [5700, "#43298a", "5700+"]]},
    {"id": "mlo_phy", "label": "Wi-Fi 7 · STR pair (5 + 6 GHz)", "unit": "Mbps", "kind": "continuous",
     "stops": [[0, "#c5cedb", "No pair"], [1, "#de793e", "1"], [600, "#f7cc50", "600"], [1200, "#70cf78", "1200"],
               [2500, "#0ba899", "2500"], [4000, "#1471af", "4000"], [6000, "#482879", "6000+"]]},
    {"id": "mcs", "label": "MCS index", "unit": "", "kind": "step",
     "stops": [[0, "#d73027", "0–1 (BPSK/QPSK)"], [2, "#fc8d59", "2–3"], [4, "#fee08b", "4–5 (16/64-QAM)"],
               [6, "#91cf60", "6–7 (64-QAM)"], [8, "#1a9850", "8–9 (256-QAM)"], [10, "#00441b", "10–11 (1024-QAM)"], [12, "#512ba4", "12–13 (4096-QAM)"]]},
    {"id": "capacity", "label": "Available throughput", "unit": "Mbps", "kind": "continuous",
     "stops": [[1, "#d73027", "1"], [25, "#fc8d59", "25"], [75, "#fee08b", "75"], [200, "#91cf60", "200"],
               [500, "#1a9850", "500+"]]},
    {"id": "utilization", "label": "Channel utilisation", "unit": "%", "kind": "step",
     "stops": [[0, "#1a9850", "< 50 %"], [50, "#fee08b", "50–70 %"], [70, "#fc8d59", "70–85 %"],
               [85, "#d73027", "≥ 85 %"]]},
    {"id": "retries", "label": "Retry probability", "unit": "%", "kind": "step",
     "stops": [[0, "#1a9850", "< 10 %"], [10, "#91cf60", "10–20 %"], [20, "#fee08b", "20–30 %"],
               [30, "#fc8d59", "30–40 %"], [40, "#d73027", "≥ 40 %"]]},
    {"id": "packet_loss", "label": "Packet loss (after retries)", "unit": "%", "kind": "step",
     "stops": [[0, "#1a9850", "< 0.1 %"], [0.1, "#fee08b", "0.1–1 %"], [1, "#fc8d59", "1–5 %"], [5, "#d73027", "≥ 5 %"]]},
    {"id": "noise", "label": "Noise + interference", "unit": "dBm", "kind": "continuous",
     "stops": [[-100, "#313695", "-100"], [-92, "#74add1", "-92"], [-85, "#fee090", "-85"], [-75, "#f46d43", "-75"],
               [-65, "#a50026", "-65"]]},
    {"id": "client_density", "label": "Clients on serving radio", "unit": "clients", "kind": "continuous",
     "stops": [[0, "#f7fbff", "0"], [15, "#9ecae1", "15"], [40, "#4292c6", "40"], [80, "#08519c", "80"],
               [150, "#08306b", "150+"]]},
    {"id": "secondary", "label": "Roaming overlap (2nd AP)", "unit": "dBm", "kind": "step", "stops": _RSSI_STOPS},
    {"id": "coverage_count", "label": "APs above target", "unit": "APs", "kind": "step",
     "stops": [[0, "#d73027", "0"], [1, "#fee08b", "1"], [2, "#91cf60", "2"], [3, "#1a9850", "3"],
               [4, "#762a83", "4+ (over-coverage)"]]},
    {"id": "cci", "label": "Co-channel interference", "unit": "APs", "kind": "step",
     "stops": [[0, "#1a9850", "None"], [1, "#fee08b", "1 AP"], [2, "#fc8d59", "2 APs"], [3, "#d73027", "3+ APs"]]},
    {"id": "aci", "label": "Adjacent-channel interference", "unit": "APs", "kind": "step",
     "stops": [[0, "#1a9850", "None"], [1, "#fee08b", "1 AP"], [2, "#fc8d59", "2 APs"], [3, "#d73027", "3+ APs"]]},
    {"id": "channel", "label": "Serving channel", "unit": "", "kind": "categorical", "stops": []},
    {"id": "serving", "label": "Serving AP", "unit": "", "kind": "categorical", "stops": []},
    {"id": "requirements", "label": "Requirement failures", "unit": "", "kind": "step",
     "stops": [[0, "#1a985066", "Meets all"], [1, "#d73027", "Fails ≥ 1 requirement"]]},
    {"id": "sticky", "label": "Sticky-client zones", "unit": "", "kind": "step",
     "stops": [[1, "#e7298a", "Sticky risk"]]},
    {"id": "floor_bleed", "label": "Floor bleed-through", "unit": "dBm", "kind": "step", "stops": _RSSI_STOPS},
]
