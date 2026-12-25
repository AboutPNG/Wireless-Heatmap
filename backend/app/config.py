"""Application configuration (environment-driven)."""
from __future__ import annotations

import os
import pathlib

_ROOT = pathlib.Path(__file__).resolve().parents[2]


class Settings:
    def __init__(self) -> None:
        self.root = _ROOT
        self.shared_dir = os.environ.get("ARUBAPLAN_SHARED_DIR", str(_ROOT / "shared"))
        self.data_dir = pathlib.Path(os.environ.get("ARUBAPLAN_DATA_DIR", str(_ROOT / "data")))
        self.database_url = os.environ.get("DATABASE_URL", f"sqlite:///{self.data_dir / 'arubaplan.db'}")
        self.api_key = os.environ.get("ARUBAPLAN_API_KEY") or None
        self.cors_origins = [o for o in os.environ.get("ARUBAPLAN_CORS", "*").split(",") if o]
        self.frontend_dist = pathlib.Path(os.environ.get("ARUBAPLAN_FRONTEND_DIST", str(_ROOT / "frontend" / "dist")))
        self.max_upload_mb = int(os.environ.get("ARUBAPLAN_MAX_UPLOAD_MB", "64"))
        self.optimizer_time_limit_s = float(os.environ.get("ARUBAPLAN_OPT_TIME_LIMIT", "25"))
        self.workers = int(os.environ.get("ARUBAPLAN_SIM_THREADS", str(min(8, max(1, (os.cpu_count() or 2) - 1)))))

    @property
    def assets_dir(self) -> pathlib.Path:
        p = self.data_dir / "assets"
        p.mkdir(parents=True, exist_ok=True)
        return p


settings = Settings()
