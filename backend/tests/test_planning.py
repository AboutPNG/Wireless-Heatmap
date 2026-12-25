"""Regressions for placement, library sync and large floor plans."""
import numpy as np
import pytest

from app.optimize import placement
from app.rf.library import ResolvedLibrary, load_library
from app.sim.model import Floor, Project, Room
from scripts.build_library import build


def test_manufacturer_profiles_round_trip():
    lib = ResolvedLibrary()
    assert load_library() == build()
    profiles = [m for m in lib.ap_models.values() if m["vendor"] != "Aruba"]
    assert len(profiles) == 17
    assert {m["vendor"] for m in profiles} == {"Cisco", "TP-Link", "Ubiquiti"}
    for m in profiles:
        assert m["source"].startswith("https://")
        radios = placement.default_radios(lib, m["id"], {"5": 40})
        assert [r.band for r in radios] == m["bands"]
        for r in radios:
            assert r.width in m["radios"][r.slot]["widths"][r.band]
            assert r.tx_power_dbm <= m["max_tx_dbm"][r.band]
            assert len(m["patterns"][r.band]["h"]) == 360


def test_duplicate_lattice_centre_does_not_count_as_two_sites():
    room = Room(polygon=[(0, 0), (3, 0), (3, 3), (0, 3)])
    f = Floor(width_m=3, depth_m=3, rooms=[room])
    x, y, room_site = placement._candidates(f, lambda x, y: np.ones(x.size, dtype=bool), 3)
    assert list(zip(x, y, room_site)) == [(1.5, 1.5, True)]


def test_hot_radio_can_be_on_another_floor(monkeypatch):
    project = Project(floors=[Floor(id="here", width_m=12, depth_m=9, rooms=[
        Room(id="room", polygon=[(0, 0), (6, 0), (6, 6), (0, 6)])])])
    def capacity(*_):
        return {"radios": [{"ap_id": "upstairs", "ap_name": "Other floor", "band": "5",
                            "key": "upstairs:1", "utilization_pct": 95, "other_floor": True}],
                "rooms": [{"id": "room", "clients": 20, "radios": [{"key": "upstairs:1"}]}]}
    monkeypatch.setattr("app.sim.capacity.run_capacity", capacity)
    monkeypatch.setattr(placement, "apply_channel_plan", lambda *a, **kw: {})
    res = placement.auto_place(project, "here", mode="capacity", model_id="U7-Pro", max_aps=3)
    assert res["capacity_notes"] and res["ap_count"] == 3
    assert not project.floors[0].aps


def test_voice_needs_a_strong_primary(monkeypatch):
    project = Project(floors=[Floor(id="test", width_m=9, depth_m=6)])
    def signal(ctx, model, band, floor, cx, cy, tx, height, grid, idx, stopped):
        return np.full((len(cx), len(idx)), -66.0, dtype=np.float32)
    monkeypatch.setattr(placement, "_signal_matrix", signal)
    res = placement.auto_place(project, "test", mode="voice", model_id="CW9162I", assign_channels=False)
    assert res["predicted_coverage_pct"] == 0 and res["target_rssi"] == -65


@pytest.mark.parametrize("model", ["U7-Pro", "EAP650", "CW9166I"])
def test_repeat_placement_keeps_locked_radio(model):
    from fixtures import demo_project
    project = demo_project()
    floor = project.floors[0]
    floor.aps[0].locked = True
    snap = project.model_dump()
    for _ in range(2):
        res = placement.auto_place(project, floor.id, model_id=model, time_limit_s=0.3)
        assert res["kept_aps"] == [floor.aps[0].id]
        assert all(ap["model_id"] == model for ap in res["new_aps"])
        assert res["predicted_coverage_pct"] >= 95
        assert project.model_dump() == snap


def test_retired_placement_stops_before_solver(monkeypatch):
    from threading import Event
    stopped = Event()
    def retire(*args):
        stopped.set()
        return None
    monkeypatch.setattr(placement, "_signal_matrix", retire)
    p = Project(floors=[Floor(id="test")])
    with pytest.raises(placement.PlacementCancelled):
        placement.auto_place(p, "test", stopped=stopped)
