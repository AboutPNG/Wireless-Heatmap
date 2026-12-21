"""Reusable synthetic projects for tests (and the frontend parity fixture)."""
from app.sim.model import AccessPoint, Floor, Opening, Project, Radio, Room, Wall, Zone


def school_floor(floor_id="f1", elevation=0.0, level=0, with_aps=True) -> Floor:
    walls = [
        # exterior shell 60 x 30 m
        Wall(points=[(0, 0), (60, 0), (60, 30), (0, 30), (0, 0)], material_id="brick"),
        # corridor walls (y=12, y=18) with door gaps
        Wall(points=[(0, 12), (9, 12)], material_id="concrete_block"),
        Wall(points=[(11, 12), (29, 12)], material_id="concrete_block"),
        Wall(points=[(31, 12), (49, 12)], material_id="concrete_block"),
        Wall(points=[(51, 12), (60, 12)], material_id="concrete_block"),
        Wall(points=[(0, 18), (9, 18)], material_id="drywall"),
        Wall(points=[(11, 18), (29, 18)], material_id="drywall"),
        Wall(points=[(31, 18), (49, 18)], material_id="drywall"),
        Wall(points=[(51, 18), (60, 18)], material_id="drywall"),
        # classroom dividers
        Wall(points=[(20, 0), (20, 12)], material_id="concrete_block"),
        Wall(points=[(40, 0), (40, 12)], material_id="concrete_block"),
        Wall(points=[(20, 18), (20, 30)], material_id="drywall"),
        Wall(points=[(40, 18), (40, 30)], material_id="drywall", layers=["drywall"]),
        # glass entry
        Wall(points=[(25, 30), (35, 30)], material_id="glass"),
    ]
    aps = []
    if with_aps:
        for i, (x, y) in enumerate([(10, 6), (30, 6), (50, 6), (10, 24), (30, 24), (50, 24)]):
            aps.append(AccessPoint(id=f"{floor_id}_ap{i+1}", name=f"AP-{level+1}0{i+1}", model_id="AP-635", x=x, y=y,
                                   radios=[Radio(slot=0, band="2.4", channel=[1, 6, 11][i % 3], width=20, tx_power_dbm=12),
                                           Radio(slot=1, band="5", channel=[36, 52, 100, 116, 149, 132][i], width=40, tx_power_dbm=18),
                                           Radio(slot=2, band="6", channel=[5, 37, 69, 101, 133, 165][i], width=80, tx_power_dbm=18)]))
    rooms = [
        Room(id=f"{floor_id}_rA", name="Classroom A", polygon=[(0, 0), (20, 0), (20, 12), (0, 12)], people=35,
             devices_per_person=2, client_mix={"laptop_ax211": 0.5, "phone_flagship": 0.5}, app_profile="video_conf", active_ratio=0.5),
        Room(id=f"{floor_id}_rB", name="Classroom B", polygon=[(20, 0), (40, 0), (40, 12), (20, 12)], people=30,
             devices_per_person=2, app_profile="web"),
    ]
    return Floor(id=floor_id, name=f"Level {level+1}", level=level, elevation_m=elevation, width_m=62, depth_m=32,
                 walls=walls, aps=aps, rooms=rooms,
                 openings=[Opening(polygon=[(24, 20), (36, 20), (36, 28), (24, 28)])] if level > 0 else [],
                 zones=[Zone(kind="coverage", polygon=[(0, 0), (60, 0), (60, 30), (0, 30)])])


def school_project(floors=1) -> Project:
    return Project(id="prj_test", name="Test School",
                   floors=[school_floor(f"f{i+1}", elevation=i * 4.0, level=i) for i in range(floors)])
