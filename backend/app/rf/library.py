"""Runtime access to the shared RF library with per-project overrides."""
from __future__ import annotations

import copy
import functools
import json
import pathlib

import numpy as np

from ..config import settings

_LIB_PATH = pathlib.Path(settings.shared_dir) / "rf-library.json"


@functools.lru_cache(maxsize=1)
def load_library() -> dict:
    return json.loads(_LIB_PATH.read_text())


def _deep_merge(base: dict, override: dict) -> dict:
    out = copy.deepcopy(base)
    for k, v in (override or {}).items():
        if isinstance(v, dict) and isinstance(out.get(k), dict) and not ("h" in v and "v" in v):
            out[k] = _deep_merge(out[k], v)
        else:
            out[k] = copy.deepcopy(v)
    return out


class ResolvedLibrary:
    """Library view for one project: built-ins merged with the project's overrides."""

    def __init__(self, project=None, extra_models: list[dict] | None = None):
        lib = load_library()
        self.raw = lib
        self.materials: dict[str, dict] = {m["id"]: m for m in lib["materials"]}
        self.ap_models: dict[str, dict] = {m["id"]: m for m in lib["ap_models"]}
        self.clients: dict[str, dict] = {c["id"]: c for c in lib["clients"]}
        for m in extra_models or []:
            self.ap_models[m["id"]] = m
        if project is not None:
            for m in project.materials:
                self.materials[m.id] = m.model_dump()
            for mid, ov in project.ap_overrides.items():
                if mid in self.ap_models:
                    self.ap_models[mid] = _deep_merge(self.ap_models[mid], ov)
                elif "radios" in ov:  # fully custom model
                    self.ap_models[mid] = ov
            for cid, ov in project.client_overrides.items():
                base = self.clients.get(cid, self.clients["custom"])
                self.clients[cid] = _deep_merge(base, ov) | {"id": cid}
        self._angular: dict[tuple[str, str], np.ndarray | None] = {}
        self._pattern_cache: dict[tuple[str, str], tuple[np.ndarray, np.ndarray]] = {}

    # -- helpers -----------------------------------------------------------
    def material(self, mid: str) -> dict:
        return self.materials.get(mid) or self.materials["drywall"]

    def material_loss(self, mid: str, band: str) -> float:
        return float(self.material(mid)["loss_db"].get(band, 0.0))

    def model(self, model_id: str) -> dict:
        if model_id not in self.ap_models:
            raise KeyError(f"unknown AP model {model_id}")
        return self.ap_models[model_id]

    def client(self, cid: str) -> dict:
        return self.clients.get(cid) or self.clients["custom"]

    def hemisphere(self, model_id: str, band: str):
        key = (model_id, band)
        if key not in self._angular:
            values = self.model(model_id).get("patterns", {}).get(band, {}).get("hemisphere")
            self._angular[key] = np.asarray(values, dtype=float) if values is not None else None
        return self._angular[key]

    def pattern(self, model_id: str, band: str) -> tuple[np.ndarray, np.ndarray]:
        key = (model_id, band)
        if key not in self._pattern_cache:
            pats = self.model(model_id).get("patterns", {})
            p = pats.get(band) or next(iter(pats.values()), {"h": [0.0] * 360, "v": [0.0] * 181})
            self._pattern_cache[key] = (np.asarray(p["h"], dtype=np.float64), np.asarray(p["v"], dtype=np.float64))
        return self._pattern_cache[key]

    def gain_dbi(self, model_id: str, band: str) -> float:
        return float(self.model(model_id)["gain_dbi"].get(band, 0.0))

    def radio_ss(self, model_id: str, slot: int, band: str) -> int:
        for r in self.model(model_id)["radios"]:
            if r["slot"] == slot:
                return int(r["spatial_streams"].get(band, 2))
        return 2

    def max_tx(self, model_id: str, band: str) -> float:
        return float(self.model(model_id)["max_tx_dbm"].get(band, 20.0))

    def env(self, env_id: str) -> dict:
        return self.raw["environments"].get(env_id) or self.raw["environments"]["office"]

    def requirements(self, project) -> dict:
        prof = dict(self.raw["design_profiles"].get(project.design_profile, self.raw["design_profiles"]["data"]))
        if project.requirements_override is not None:
            prof.update(project.requirements_override.model_dump(exclude_none=False))
        return prof
