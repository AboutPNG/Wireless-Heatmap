"""EHT, pattern overrides and survey calibration."""
import math

import numpy as np
import pytest

from app.optimize.channel_plan import plan_channels
from app.optimize.placement import default_radios
from app.rf import channels, phy
from app.rf.library import ResolvedLibrary
from app.sim.calibration import fit_survey
from app.sim.clients import inspect_point, simulate_clients
from app.sim.model import AccessPoint, Calibration, Floor, Project, Reading
from app.sim.simulation import SimContext


def example():
    radios = default_radios(ResolvedLibrary(), "U7-Pro", {"6": 21, "5": 18})
    radios[1].width, radios[2].width = 160, 320
    ap = AccessPoint(id="ap", x=5, y=5, model_id="U7-Pro", radios=radios)
    return Project(floors=[Floor(id="f", width_m=22, depth_m=16, aps=[ap])])


def test_eht_table_and_legacy_fallback():
    mcs, rate = phy.select_mcs([2, 36, 38, 41], 320, 2, "be")
    assert mcs.tolist() == [-1, 11, 12, 13]
    assert rate[-1] == pytest.approx(5764.8)
    assert phy.select_mcs(50, 320, 2, "ax")[1] == 2402
    assert np.all(np.isfinite(phy.link_per([38, 41], [12, 13])))


def test_channel_families_and_assignment():
    blocks = channels.candidate_blocks("US", "6", 320)
    assert [channels.bonded_block("6", c, 320)[1] for c in blocks] == [31, 63, 95, 127, 159, 191]
    assert channels.candidate_blocks("ETSI", "6", 320) == [5, 37]
    assert not channels.block_valid("US", "5", 36, 320)
    assert not channels.block_valid("US", "6", 233, 320)
    assert len(channels.candidate_blocks("US", "6", 320, exclude=[37])) == 4
    res = plan_channels(example(), "6", width=320, iterations=5)
    assert res["assignments"][0]["width"] == 320


def test_negotiated_eht_and_same_ap_only():
    p = example()
    ctx = SimContext(p)
    result = inspect_point(ctx, "f", 5, 5, "wifi7_str")
    assert result["bands"]["6"]["mcs"] == 13
    assert result["mlo"]["phy_mbps"] == 8647.2
    assert ctx.floor_sim("f", "6").metric_grid("mlo_phy").max() == pytest.approx(8647.2)
    legacy = inspect_point(ctx, "f", 5, 5, "laptop_ax211")
    assert "mlo" not in legacy and legacy["bands"]["6"]["width"] == 160
    rows = simulate_clients(ctx, "f", [dict(id="c", x=5, y=5, type_id="wifi7_str")])
    assert rows["clients"][0]["mcs"] == 13
    p.settings.reference_phy = "ax"
    assert SimContext(p).floor_sim("f", "6").metrics["mcs"].max() == 11
    p.settings.reference_phy = "be"
    ap = p.floors[0].aps[0]
    peer = ap.model_copy(deep=True)
    peer.id = "other"
    ap.radios[2].enabled = peer.radios[1].enabled = False
    p.floors[0].aps.append(peer)
    ctx = SimContext(p)
    assert "mlo" not in inspect_point(ctx, "f", 5, 5, "wifi7_str")
    assert ctx.floor_sim("f", "5").metric_grid("mlo_phy").max() == 0
    peer.model_id = "AP-635"
    peer.radios[2].width = 160
    assert inspect_point(SimContext(p), "f", 5, 5, "wifi7_str")["bands"]["6"]["standard"] == "ax"


def test_hemisphere_matches_browser_and_override_replaces_it():
    p = example()
    ctx = SimContext(p)
    tables = [pattern["hemisphere"] for m in ctx.lib.ap_models.values()
              for pattern in m["patterns"].values() if "hemisphere" in pattern]
    assert len(tables) == 19
    assert all(np.shape(t) == (19,72) and np.min(t) == 0 and np.max(t) < 40 for t in tables)
    src = ctx.engine.relevant_sources("f", "6")[0]
    assert ctx.engine.point_rssi(src, "f", 15, 10) == pytest.approx(-45.804515, abs=0.001)
    p.ap_overrides["U7-Pro"] = {"patterns":{"6":{"h":[0]*360,"v":[0]*181,"synthetic":False}}}
    assert ResolvedLibrary(p).hemisphere("U7-Pro", "6") is None


def test_survey_fit_recovers_distance_effect_without_compounding():
    p = example()
    f = p.floors[0]
    ctx = SimContext(p)
    src = ctx.engine.relevant_sources("f", "6")[0]
    for x in [5, 6, 7, 8, 9, 11, 13, 15, 18, 21]:
        d = math.hypot(x-5, 2)
        rssi = ctx.engine.point_rssi(src, "f", x, 5)-4-3*math.log10(d/10)
        f.readings.append(Reading(ap_id="ap", slot=2, x=x, y=5, band="6", rssi=rssi))
    result = fit_survey(p, "f", "6")
    fit = Calibration(**result["fit"])
    assert fit.slope_db == -3 and fit.offset_db == -4
    assert fit.validation_db < fit.before_db
    p.settings.calibration["6"] = fit
    assert fit_survey(p, "f", "6") == result
    new = SimContext(p)
    assert new.engine.point_rssi(src, "f", 5, 5) == pytest.approx(f.readings[0].rssi)
    assert np.allclose(new.floor_sim("f", "5").P, ctx.floor_sim("f", "5").P)
    f.readings = [f.readings[0]]*5
    with pytest.raises(ValueError):
        fit_survey(p, "f", "6")
