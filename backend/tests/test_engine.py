import math

import numpy as np
import pytest

from app.rf import channels as chn
from app.rf import phy
from app.rf.library import ResolvedLibrary, load_library
from app.sim.model import AccessPoint, Floor, Project, Radio, Wall
from app.sim.simulation import SimContext
from fixtures import school_project


def one_ap_project(walls=(), model="AP-635", tx=18.0, env="free_space", model_name="cost231", height=3.0):
    f = Floor(id="f", width_m=80, depth_m=40, walls=list(walls),
              aps=[AccessPoint(id="a", name="A", model_id=model, x=10, y=20, mount_height_m=height,
                               radios=[Radio(slot=1, band="5", channel=36, width=20, tx_power_dbm=tx)])])
    p = Project(floors=[f])
    p.settings.environment = env
    p.settings.model = model_name
    p.settings.reflections = False
    p.settings.diffraction = False
    p.settings.angle_dependent_wall_loss = False
    return p


def rssi_at(p, x, y, band="5"):
    ctx = SimContext(p)
    src = ctx.scene.radio_sources(band)[0]
    return ctx.engine.point_rssi(src, "f", x, y), src


def test_library_has_all_requested_models():
    ids = {m["id"] for m in load_library()["ap_models"]}
    for mid in ["AP-503", "AP-504", "AP-505", "AP-505H", "AP-515", "AP-518", "AP-603", "AP-605", "AP-615",
                "AP-617", "AP-635", "AP-655", "AP-675"]:
        assert mid in ids
    for m in load_library()["ap_models"]:
        for b, pat in m["patterns"].items():
            assert len(pat["h"]) == 360 and len(pat["v"]) == 181
            assert min(pat["h"]) >= 0 and min(pat["v"]) >= 0


def test_free_space_matches_friis():
    p = one_ap_project()
    r, src = rssi_at(p, 30, 20)
    d3 = math.sqrt(20 ** 2 + 2 ** 2)
    fspl = 20 * math.log10(d3) + 20 * math.log10(src.center_mhz) - 27.55
    eng = SimContext(p).engine
    g = eng.antenna_gain(src, np.array([20.0]), np.array([0.0]), -2.0, np.array([20.0]))[0]
    assert r == pytest.approx(src.tx_dbm + g - fspl, abs=0.01)


def test_wall_attenuation_is_additive_per_band():
    base, _ = rssi_at(one_ap_project(), 30, 20)
    walled, _ = rssi_at(one_ap_project([Wall(points=[(20, 0), (20, 40)], material_id="concrete_block")]), 30, 20)
    assert base - walled == pytest.approx(12.0, abs=0.01)
    multi, _ = rssi_at(one_ap_project([Wall(points=[(20, 0), (20, 40)], material_id="drywall", layers=["drywall"])]), 30, 20)
    assert base - multi == pytest.approx(6.0, abs=0.01)


def test_partial_height_wall_ignored_above_top():
    base, _ = rssi_at(one_ap_project(), 30, 20)
    low = one_ap_project([Wall(points=[(20, 0), (20, 40)], material_id="concrete_block", top_m=0.5)])
    r, _ = rssi_at(low, 30, 20)
    assert r == pytest.approx(base, abs=0.01)


def test_eirp_capped_for_6ghz_lpi():
    p = one_ap_project()
    p.floors[0].aps[0].radios = [Radio(slot=2, band="6", channel=5, width=20, tx_power_dbm=24)]
    src = SimContext(p).scene.radio_sources("6")[0]
    assert src.eirp_dbm == pytest.approx(5 + 10 * math.log10(20), abs=1e-6)  # 5 dBm/MHz * 20 MHz


def test_hybrid_reflection_and_diffraction_add_power_behind_wall():
    walls = [Wall(points=[(20, 0), (20, 18)], material_id="reinforced_concrete"),
             Wall(points=[(20, 22), (20, 40)], material_id="reinforced_concrete")]
    p = one_ap_project(walls, model_name="hybrid", env="office")
    fast, _ = rssi_at(p, 30, 10)
    p.settings.diffraction = True
    p.settings.reflections = True
    full, _ = rssi_at(p, 30, 10)
    assert full > fast + 1.0


def test_floor_loss_and_atrium_opening():
    from fixtures import school_project as sp
    p = sp(2)
    ctx = SimContext(p)
    src = next(s for s in ctx.scene.radio_sources("5") if s.ap_id == "f2_ap5")
    blocked = ctx.engine.point_rssi(src, "f1", 31, 6)
    through_atrium = ctx.engine.point_rssi(src, "f1", 30, 24)
    assert through_atrium - blocked > 10


def test_channel_blocks_and_overlap():
    assert chn.bonded_block("5", 100, 80) == ([100, 104, 108, 112], 106.0)
    assert chn.bonded_block("6", 37, 160)[1] == 47.0
    assert chn.overlap_factor(5180, 20, 5180, 20) == pytest.approx(1.0)
    assert chn.overlap_factor(2412, 20, 2437, 20) < 0.01  # ch1 vs ch6
    assert chn.overlap_factor(2412, 20, 2422, 20) > 0.3   # ch1 vs ch3
    blocks = chn.candidate_blocks("US", "5", 80, allow_dfs=True, exclude_weather=True)
    assert 116 not in blocks and 36 in blocks and 149 in blocks
    assert chn.candidate_blocks("US", "6", 80)[0] in chn.PSC_6GHZ
    assert chn.max_eirp_dbm("US", "5", 100, 20) == 30.0


def test_mcs_selection_monotonic():
    mcs, rate = phy.select_mcs(np.array([3, 10, 25, 40]), 80, 2)
    assert list(mcs) == [-1, 2, 7, 11]
    assert rate[-1] == pytest.approx(1201.0)


def test_floor_simulation_stats_and_capacity():
    p = school_project(1)
    ctx = SimContext(p)
    from app.sim.capacity import run_capacity
    cap = run_capacity(ctx, "f1")
    assert cap["summary"]["clients"] == 130
    st = ctx.floor_sim("f1", "5").stats()
    assert st["coverage_pct"] > 90
    assert ctx.floor_sim("f1", "6").metrics["client_density"].max() > 0


def test_resolved_library_overrides():
    p = Project(ap_overrides={"AP-505": {"gain_dbi": {"5": 9.9}}})
    lib = ResolvedLibrary(p)
    assert lib.gain_dbi("AP-505", "5") == 9.9
    assert lib.gain_dbi("AP-505", "2.4") == 4.9


def l_shaped_floor():
    # L-shaped building inside a 40 x 30 m plan: the top-right 20 x 15 m notch is outside
    from app.sim.model import Zone
    shell = [(0, 0), (20, 0), (20, 15), (40, 15), (40, 30), (0, 30), (0, 0)]
    f = Floor(id="L", width_m=40, depth_m=30, walls=[Wall(points=shell, material_id="brick"),
                                                      Wall(points=[(10, 0), (10, 30)], material_id="drywall")])
    f.zones = [Zone(kind="no_ap", polygon=[(0, 20), (8, 20), (8, 30), (0, 30)])]
    return f


def test_coverage_mask_uses_building_footprint_not_bounding_box():
    from app.rf.propagation import make_grid
    from app.sim.simulation import coverage_mask
    f = l_shaped_floor()
    g = make_grid(f, 1.0)
    m = coverage_mask(f, g)
    area = m.sum()
    assert 870 <= area <= 930                      # L footprint 20×15 + 40×15 = 900 m² of the 1200 m² plan
    inside_notch = (g.px > 21) & (g.py < 14)
    assert not m[inside_notch].any()
    noap = (g.px < 8) & (g.py > 20)
    assert m[noap].all()                          # No-AP zones still count by default…
    assert not coverage_mask(f, g, exclude_no_ap=True)[noap].any()  # …unless excluded


def test_placement_stays_inside_building_and_out_of_no_ap_zones():
    from app.optimize.placement import auto_place
    from app.rf.geometry import points_in_polygon
    f = l_shaped_floor()
    p = Project(floors=[f])
    r = auto_place(p, "L", mode="coverage", model_id="AP-635", keep_existing=False, assign_channels=False, time_limit_s=5)
    assert 1 <= r["ap_count"] <= 4 and r["predicted_coverage_pct"] >= 95
    for a in r["new_aps"]:
        assert not (a["x"] > 20 and a["y"] < 15), a          # not in the notch outside the building
        assert not points_in_polygon(np.array([a["x"]]), np.array([a["y"]]), f.zones[0].polygon)[0]
