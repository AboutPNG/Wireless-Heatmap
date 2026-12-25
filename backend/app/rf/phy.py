"""PHY abstraction: MCS selection, PHY rate, packet error and retry models."""
from __future__ import annotations

import numpy as np
from scipy.special import erfc

from .library import load_library


def _tables():
    lib = load_library()
    rates = {int(k): np.asarray(v) for k, v in lib["he_rates"].items()}
    return rates, np.asarray(lib["mcs_snr_req_db"], dtype=np.float64), lib["standards"]


RATES, SNR_REQ, STANDARDS = _tables()
EHT_RATES = {int(k): np.asarray(v) for k, v in load_library()["eht_rates"].items()}
LINK_SIGMA_DB = 3.0  # short-term fading spread used by the PER model


def negotiate(eht: bool, standard: str) -> str:
    return "ax" if standard == "be" and not eht else standard


def norm_width(width: int) -> int:
    for w in (20, 40, 80, 160, 320):
        if width <= w:
            return w
    return 320


def select_mcs(sinr_db, width: int, nss: int, standard: str = "ax", margin_db: float = 0.0):
    """Vectorised MCS selection.

    Returns ``(mcs, rate_mbps)`` arrays; mcs = -1 means no link.
    """
    std = STANDARDS.get(standard, STANDARDS["ax"])
    width = min(norm_width(width), std["max_width"])
    max_mcs = std["max_mcs"]
    sinr = np.asarray(sinr_db, dtype=np.float64) - margin_db
    req = SNR_REQ[: max_mcs + 1]
    mcs = np.searchsorted(req, sinr, side="right") - 1
    mcs = np.where(np.isfinite(sinr), mcs, -1)
    table = (EHT_RATES if standard == "be" else RATES)[width] * std["rate_scale"]
    rate = np.where(mcs >= 0, table[np.clip(mcs, 0, max_mcs)] * max(1, nss), 0.0)
    return mcs.astype(np.int16), rate


def link_per(sinr_db, mcs):
    """Packet error probability at the selected MCS given SINR margin."""
    sinr = np.asarray(sinr_db, dtype=np.float64)
    m = np.asarray(mcs)
    req = SNR_REQ[np.clip(m, 0, len(SNR_REQ) - 1)]
    margin = sinr - req
    per = 0.5 * erfc((margin + 2.0) / (LINK_SIGMA_DB * np.sqrt(2.0)))
    return np.where(m >= 0, per, 1.0)


def retry_probability(per, cci_count, active_clients=0.0):
    """Combine link errors with contention collisions (heuristic Bianchi-style)."""
    contenders = np.clip(2.0 * np.asarray(cci_count, dtype=np.float64) + 0.1 * np.asarray(active_clients), 0, 30)
    p_coll = 1.0 - 0.97 ** contenders
    return 1.0 - (1.0 - np.asarray(per)) * (1.0 - p_coll)


def packet_loss(retry, retry_limit: int = 7):
    return np.asarray(retry) ** (retry_limit + 1)
