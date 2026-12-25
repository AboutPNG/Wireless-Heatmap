"""Build an importable, deterministic mixed-vendor office tower for load testing."""
import argparse
import pathlib
import sys
from zipfile import ZipFile, ZIP_DEFLATED

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
from app.sim.model import (AccessPoint, Floor, Project, Wall, Room, Obstacle, Zone, Opening)
from app.rf.library import ResolvedLibrary
from app.optimize.placement import default_radios


def rect(x, y, w, h):
    return [(x, y), (x+w, y), (x+w, y+h), (x, y+h)]


def tower(levels=12):
    lib = ResolvedLibrary()
    p = Project(id="prj_arktic_tower", name="Northstar Tower", units="m")
    p.buildings[0].name = "Northstar Tower"
    p.settings.grid_resolution_m = 1
    p.settings.floor_bleed_floors = 1
    p.settings.max_range_m = 75
    for n in range(1, levels+1):
        fid = f"level_{n:02d}"
        f = Floor(id=fid, name=f"Level {n:02d}", level=n, elevation_m=(n-1)*4,
                  floor_height_m=4, width_m=104, depth_m=62)
        p.floors.append(f)

        def wall(pts, mat="drywall"):
            f.walls.append(Wall(id=f"{fid}_w{len(f.walls)}", points=pts, material_id=mat))

        def room(name, x, y, w, h, people):
            f.rooms.append(Room(id=f"{fid}_r{len(f.rooms)}", name=name, polygon=rect(x, y, w, h),
                                people=people, devices_per_person=2, active_ratio=0.55,
                                client_mix={"wifi7_str": 0.55, "laptop_ax211": 0.3, "phone_flagship": 0.15}))

        boundary = rect(2, 2, 100, 58)
        wall(boundary+[boundary[0]], "low_e_glass")
        f.zones.append(Zone(id=f"{fid}_z0",kind="coverage", polygon=boundary))
        # Perimeter suites, two corridors, interior studios and service cores.
        names = ["Design", "Training", "Studio", "Engineering", "Research", "Workshop",
                 "Library", "Support", "Operations", "Sales", "Finance", "Product"]
        for row, y in enumerate([2, 44]):
            edge = 18 if row == 0 else 44
            for i in range(6):
                x = 2 + 100*i/6
                if i:
                    wall([(x, y), (x, y+16)], "concrete_block" if i == 3 else "drywall")
                wall([(x, edge), (x+7, edge)], "glass")
                wall([(x+9, edge), (x+100/6, edge)], "glass")
                if (i+row+n)%3 == 0:
                    wall([(x+8, y+16*row), (x+8, y+8), (x+4, y+8)])
                room(names[(i+6*row+n)%12], x, y, 100/6, 16, 20+5*((i+n)%4))
        for i, x in enumerate([2, 22, 62, 82]):
            wall([(x, 23), (x+20, 23), (x+20, 39), (x, 39), (x, 23)], "concrete_block" if i%3 == 0 else "drywall")
            wall([(x+10, 23), (x+10, 29)], "glass")
            room(["Café", "Client lab", "Meeting hub", "Lounge"][i], x, 23, 20, 16, 36)
        for i, x in enumerate([43, 56]):
            f.obstacles.append(Obstacle(id=f"{fid}_ob{i}", name="Lift shaft", polygon=rect(x, 26, 5, 10),
                                        material_id="reinforced_concrete"))
            f.zones.append(Zone(id=f"{fid}_z{i+1}",kind="exclusion",polygon=rect(x, 26, 5, 10)))
        if n > 1:
            f.openings.append(Opening(id=f"{fid}_open",polygon=rect(49, 24, 6, 14)))
            f.zones.append(Zone(id=f"{fid}_atrium",kind="exclusion",polygon=rect(49, 24, 6, 14)))
        for j,y in enumerate([10, 26, 36, 52]):
            for i in range(6):
                k = 6*j+i
                x = [11, 27, 42, 62, 77, 93][i] if j in (0,3) else [8, 21, 35, 69, 83, 96][i]
                model = ("U7-Pro", "CW9164I", "EAP773", "U7-Pro-Max", "AP-635", "U7-Pro-XG")[(k+n+j)%6]
                radios = default_radios(lib, model, {"2.4": 6, "5": 13, "6": 15})
                for r in radios:
                    if r.band == "2.4":
                        r.channel = [1, 6, 11][(k+n+j)%3]
                        r.enabled = (n+i+j)%2 == 0
                    elif r.band == "5":
                        r.channel = [36,44,52,60,100,108,132,140,149,157][(i+3*j+n)%10]
                        r.width = 40
                    else:
                        r.width = 320 if model.startswith("U7") and j == 0 else 80
                        r.channel = 5 + (32*((i+2*n)%6) if r.width == 320 else 16*((k+3*n)%14))
                f.aps.append(AccessPoint(id=f"{fid}_ap{k}",name=f"{n:02d}–{k+1:02d}",model_id=model,
                                         x=x+0.6*((n+k)%3-1), y=y+0.8*((n+i)%3-1),radios=radios))
    return p


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("output")
    parser.add_argument("--floors",type=int,default=12)
    args=parser.parse_args()
    p=tower(args.floors)
    with ZipFile(args.output,"w",ZIP_DEFLATED) as z:
        z.writestr("project.json",p.model_dump_json())
    print(len(p.floors),"floors",sum(len(f.aps) for f in p.floors),"APs",
          sum(r.enabled for f in p.floors for a in f.aps for r in a.radios),"active radios",
          sum(r.people*r.devices_per_person for f in p.floors for r in f.rooms),"modelled devices")
