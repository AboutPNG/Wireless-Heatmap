"""Expand the authoring catalog into shared/rf-library.json.

Run from the backend directory:  python -m scripts.build_library
"""
from __future__ import annotations

import json
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "backend"))

from app.library import catalog  # noqa: E402
from app.library.patterns import synthesize  # noqa: E402

LIBRARY_VERSION = "1.0.0"


def build() -> dict:
    models = []
    for m in catalog.AP_MODELS:
        model = dict(m)
        bands = sorted({b for r in m["radios"] for b in r["bands"]}, key=["2.4", "5", "6"].index)
        model["bands"] = bands
        model["patterns"] = {b: synthesize(m["pattern"], b) for b in bands}
        model["pattern_recipe"] = m["pattern"]
        del model["pattern"]
        models.append(model)
    return {
        "version": LIBRARY_VERSION,
        "bands": catalog.BANDS,
        "regulatory": catalog.REGULATORY,
        "he_rates": {str(k): v for k, v in catalog.HE_RATES.items()},
        "mcs_snr_req_db": catalog.MCS_SNR_REQ_DB,
        "mcs_modulation": catalog.MCS_MODULATION,
        "standards": catalog.STANDARDS,
        "materials": catalog.MATERIALS,
        "environments": catalog.ENVIRONMENTS,
        "itu_p1238": catalog.ITU_P1238,
        "design_profiles": catalog.DESIGN_PROFILES,
        "rssi_scale": catalog.RSSI_SCALE,
        "app_profiles": catalog.APP_PROFILES,
        "metrics": catalog.METRIC_DEFS,
        "clients": catalog.CLIENTS,
        "ap_models": models,
        "defaults": {
            "tx_dbm": catalog.DEFAULT_TX_DBM,
            "channel": catalog.DEFAULT_CHANNEL,
            "width": catalog.DEFAULT_WIDTH,
        },
    }


def main() -> None:
    out = ROOT / "shared" / "rf-library.json"
    out.parent.mkdir(parents=True, exist_ok=True)
    data = build()
    out.write_text(json.dumps(data, separators=(",", ":")))
    print(f"wrote {out} ({out.stat().st_size // 1024} KiB, {len(data['ap_models'])} AP models)")


if __name__ == "__main__":
    main()
