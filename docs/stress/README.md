# Arktic multi-floor stress test

In Arktic, choose **Open demo tower** for a copy of the [12-floor example](../../frontend/public/northstar.wlanplan). The larger test doubles the floor count. These are synthetic projects with 24 APs per floor across six models, 16 rooms per floor, an atrium, a 1 m simulation grid and adjacent-floor propagation. Each floor is 104 × 62 m. The room demand column represents configured device demand.

| Chromium run | APs | Active radios | Room demand | Open | 3D at 6 GHz | 3D at 5 GHz | Dashboard | Reload |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| [12 floors](stress.json) | 288 | 720 | 11,376 | 2.07 s | 5.69 s | 5.58 s | 3.01 s | 1.38 s |
| [24 floors](24/stress.json) | 576 | 1,440 | 22,752 | 2.36 s | 12.33 s | 9.95 s | 15.05 s | 1.39 s |

Both browser runs completed six rapid floor changes, 6 GHz and multi-link heatmap selection, 3D rendering on two bands, floor isolation, dashboard analysis, two placement previews, apply, undo, save and reload. The runner recorded no page exceptions or HTTP errors. Browser measurements cover one local run per size with Chromium 161, SwiftShader WebGL2, SQLite and the production frontend. Timings vary with system load. These tests cover one designer using a large project. They do not establish server concurrency or predict site coverage accuracy.

## Placement and client simulation

The [backend baseline](clients-baseline.json) ran capacity and 1,000 virtual clients per floor for 12,000 evaluations in 126.65 seconds across all 12 floors, excluding placements. The seeded client mix was 60% Wi-Fi 7 laptop, 30% AX211 and 10% Wi-Fi 5 laptop. This separate run checked client counts, MCS and PHY rates.

The baseline then placed APs on Level 06. Limiting placement work to the propagation range reduced the reported solver and RF time on this fixture. The U7-Pro run went from 16.61 s to 5.52 s and the EAP773 from 15.27 s to 5.93 s. Both proposed five APs before and after the change, with 98.1% and 98.5% predicted coverage respectively. These single-run comparisons use the backend's elapsed time. Browser wall times including the request are recorded separately under `times_ms`.

## Captures

| View | 12 floors | 24 floors |
|---|---|---|
| 6 GHz floor plan | [Level 06](tower-2d.png) | [Level 12](24/tower-2d.png) |
| 6 GHz building | [All 12 levels](tower-3d.png) | [All 24 levels](24/tower-3d.png) |
| 5 GHz isolated 3D | [Level 06](tower-level.png) | [Level 12](24/tower-level.png) |

Further captures include [dual-link PHY potential](tower-mlo.png), the [dashboard](tower-dashboard.png) and a [placement preview](tower-placement.png).

## Reproduction

From the repository root with backend dependencies and frontend packages installed, build and start a separate instance. Use a disposable database because the runner imports and edits projects.

```sh
(cd frontend && npm run build && npx playwright install chromium)
unset DATABASE_URL
export ARUBAPLAN_DATA_DIR="$(mktemp -d)"
backend/.venv/bin/uvicorn app.main:app --app-dir backend --host 127.0.0.1 --port 8012
```

In another terminal at the repository root run the following commands. Set `CHROMIUM_PATH` if using a custom Chromium executable.

```sh
work="$(mktemp -d)"
for floors in 12 24; do
  backend/.venv/bin/python backend/scripts/stress_tower.py "$work/$floors.wlanplan" --floors "$floors"
  node frontend/tools/stress.mjs "$work/$floors.wlanplan" "$work/$floors"
done
backend/.venv/bin/python backend/scripts/stress_clients.py "$work/12.wlanplan" "$work/clients.json"
echo "$work"
```

The client script runs the current placement code. The stored baseline preserves the original timings for comparison.
