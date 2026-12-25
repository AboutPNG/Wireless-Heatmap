# REST API

Base URL `/api`. Interactive docs: **`/docs`** (Swagger UI) and **`/redoc`** on a running server; the full machine-readable spec is in [`openapi.json`](openapi.json).

* **Auth** — if `ARUBAPLAN_API_KEY` is set, protected API routes require the header `X-API-Key: <key>` (401 otherwise).
* **Coordinates** — metres, floor-local, origin = top-left of the floor plan, +y down.
* **Project reference** — every simulation / optimisation / report endpoint accepts **either** an inline document `"project": {…}` (simulate unsaved edits) **or** `"project_id": "prj_…"` (stored project).
* **Errors** — `{"detail": "…"}` with 4xx/5xx; 409 on version conflicts carries `{"detail": {"message", "current_version"}}`.

## Projects

| Method | Path | Description |
|---|---|---|
| GET | `/projects` | List live projects (id, name, customer, version, AP/floor counts, updated_at) |
| POST | `/projects` | Create (body: optional project document; a floor is added if none) → document |
| GET | `/projects/{id}` | Full project document |
| PUT | `/projects/{id}?expected_version=N&message=…` | Save → `{id, version}`; **409** if the stored version ≠ N |
| DELETE | `/projects/{id}` | Soft delete (204) |
| GET | `/projects/{id}/revisions` | Revision history (version, message, created_at) |
| GET | `/projects/{id}/revisions/{v}` | Document at revision v |
| POST | `/projects/{id}/restore/{v}` | Save revision v as the new head |
| POST | `/projects/{id}/duplicate` | Copy with a new id |
| GET | `/projects/{id}/export` | `.wlanplan` (zip: `project.json` + floor plan assets) |
| POST | `/projects/import` | multipart `file` = `.wlanplan` → new project |
| POST | `/assets` | multipart `file`, optional `project_id` → `{id, mime, size}` |
| GET | `/assets/{id}` | Asset bytes (immutable cache headers) |

## Library

| Method | Path | Description |
|---|---|---|
| GET | `/library` | Full RF library (AP models with patterns, materials, clients, design profiles, app profiles, metric colour scales, regulatory data, MCS tables) merged with organisation customisations |
| GET | `/library/ap-models` | Models without pattern arrays |
| GET/PUT/DELETE | `/library/ap-models/{id}` | Read / override (partial body for built-ins) or create (full body for custom models; patterns synthesised from `pattern_recipe` when absent) / reset |
| PUT | `/library/materials/{id}` | Organisation material |
| POST | `/library/antenna-pattern/parse` | multipart Planet/MSI `.msi`/`.pln` → `{h[360], v[181], meta{gain_dbi, frequency_mhz, …}}` (attenuation dB, this app's convention) |

## Floor plans

| Method | Path | Body | Result |
|---|---|---|---|
| POST | `/floorplans/import` | multipart `file` (PNG, JPG, WEBP, PDF, TIFF, DXF), `page`, `dpi`, `layers`, `wall_layers`, `project_id` | `{asset_id, width_px, height_px, pages}`; PDF adds `hint_m_per_px`; DXF adds `layers`, `units`, `scale_m_per_px` (from `$INSUNITS`), `walls[]` (metres) |
| POST | `/floorplans/{asset_id}/enhance` | `{grayscale, contrast, denoise, remove_color, threshold, remove_small_px}` | `{asset_id}` of the cleaned image |
| POST | `/floorplans/{asset_id}/detect-walls` | `{m_per_px, min_length_m=1, max_thickness_m=0.6}` | `{walls:[{points, thickness_m, material_id, orientation}], count}` |

SVG is rasterised in the browser and uploaded as PNG.

## Imports from other tools

| Method | Path | Body | Result |
|---|---|---|---|
| POST | `/import/aruba-central` | multipart `file` = HPE Aruba Networking Central floor-plan export (`.zip` with `floorplans.json` + `images/`, or the JSON alone); form fields `project_name`, `material_mode` (`central` keeps Central's flat dB per wall type as project materials · `library` maps to built-in frequency-dependent materials), `zero_power` (`default` · `disabled` for radios exported with 0 dBm), `align_floors` (true), `floor_height_m`, `regulatory_domain` | Creates and saves a project → `{project, report{floors[], walls, aps, materials[], alignment, channels{}, grid_resolution_m, warnings[]}}` |

What is carried over: every floor (ordered bottom → top from its name), plan image and exact scale (`dimensions` width/length in metres or feet), all wall segments with their Central wall type, coverage areas, geo anchors (used to align floors with each other), every AP's name, model, position, mounting height and per-radio band / channel / width / transmit power. Central's origin is bottom-left with +y up; coordinates are flipped to this app's top-left / +y-down frame. Unknown AP models fall back to the closest library model and are reported.

## Simulation

```http
POST /api/simulate/heatmap
{"project_id": "prj_…", "floor_id": "f_…", "band": "5",
 "metrics": ["rssi", "snr", "cci", "capacity"], "resolution_m": 0.5, "fidelity": "full", "include_capacity": true}
```
→ `{nx, ny, resolution_m, grids: {metric: base64 little-endian float32 (ny × nx, row-major, origin top-left)}, stats, radios[]}`

Use a finite, positive grid spacing in metres. The heatmap endpoint rejects grids over 1,000,000 cells or 12,000,000 cell-radio pairs with HTTP 422. Capacity counts radios across all three bands. Increase the spacing to reduce the number of cells.

Metrics: `rssi snr sinr noise data_rate mlo_phy mcs cci aci coverage_count secondary channel serving requirements sticky floor_bleed utilization client_density capacity retries packet_loss`.

| Path | Body (besides project ref) | Result |
|---|---|---|
| `/simulate/calibrate` | `floor_id, band` and survey data in `floor.readings[]` with `ap_id, slot, x, y, band, rssi` | Preview only. Returns `fit{offset_db,slope_db,count,floor_id,before_db,validation_db}, folds, locations, training_db`. Save `fit` under `settings.calibration[band]` to apply. See [survey steps](RF_VALIDATION.md). |
| `/simulate/point` | `floor_id, x, y, client_type` | Per band: serving radio, RSSI, noise, SNR, SINR, MCS/modulation, PHY rate, CCI, retry %, loss %, uplink RSSI, roaming candidates, pass/fail and a separate `mlo` estimate for compatible links |
| `/simulate/clients` | `floor_id` and `clients[{id,type_id,x,y}]` **or** `generate{count ≤ 50 000, mix{}, seed, region}`; `include_rows` | Per-client results + summary (requirement %, band split, per-radio load, power-imbalance %) |
| `/simulate/capacity` | `floor_id` | Per-radio clients / airtime / utilisation / delivered throughput / grade; per-room served % / PHY / grade; summary |
| `/simulate/roaming` | `floor_id, points[[x,y]…], client_type` | Runs baseline / 11k / 11v / 11r / all: samples, events, hand-off times, ping-pong, sticky distance, effectiveness table |
| `/simulate/multifloor` | `band` | Per-floor bleed-through statistics and top offenders |
| `/simulate/mesh` | `band` | AP-to-AP link budgets and best path from each mesh point to a portal |
| `/analysis` | `bands[], floor_ids?, resolution_m?, fidelity` | Dashboard KPIs, per-floor stats, capacity, prioritised recommendations |

## Optimisation

| Path | Body | Result |
|---|---|---|
| `/optimize/placement` | `floor_id, mode (coverage│capacity│high_density│voice), model_id, target_rssi?, coverage_goal_pct?, mount_height_m, keep_existing, assign_channels, cover_no_ap_zones, 0 < time_limit_s ≤ 120` | `new_aps[]` (full AP objects with radios/channels), `ap_count`, `predicted_coverage_pct`, `oversaturated_pct`, `solver`, `capacity_notes[]`, timings |
| `/optimize/channels` | `band, allow_dfs, exclude_weather, unii4, width (auto│20│40│80│160│320), exclude[], avoid_dfs_for_voice` | `assignments[]` (channel, width, previous, DFS, contention %), `cost_before/after`, `widths_evaluated[]`, `conflicts[]`, 2.4 GHz `disable_recommendations[]` |
| `/optimize/power` | `band, min_dbm?, max_dbm?` | `changes[]` (tx, previous, EIRP), coverage/secondary after, average APs above target before/after, `balanced_24[]` |

Placement uses a fast 5 GHz estimate. The server returns a proposal with `kept_aps` (IDs of retained locked APs) and `new_aps`. The client applies the proposal only after review. By default `keep_existing` retains locked APs on the target floor. Other floors stay untouched. `cover_no_ap_zones` includes those areas in the coverage goal while still prohibiting mounts there.

The time limit applies to the search. Signal matrix construction and final channel assignment take additional time. A disconnected client signals cancellation at the next checkpoint. Infeasible requests with no viable APs return HTTP 422. A partial solution can fall short of the requested coverage percentage, so check `predicted_coverage_pct` before applying.

## Reports

| Path | Body | Result |
|---|---|---|
| POST `/reports/pdf` · `/reports/docx` · `/reports/xlsx` | `options{bands[], metrics[], author, include_roaming, include_requirements, fidelity, resolution_m}` | File download (`Content-Disposition`) |
| POST `/render/heatmap.png` | `floor_id, band, metric, width_px` | PNG heatmap (plan + heatmap + walls + APs + scale bar) |

PDF / Word contents: cover with KPIs, executive summary, customer & building information, requirements and modelling assumptions, AP inventory and BOM, heatmaps with legends and statistics per floor/band/metric, requirement-failure maps, coverage statistics, capacity (rooms and radios), channel plan, roaming analysis, multi-floor bleed-through, recommendations, methodology and unverified-model notice. Excel: Summary, BOM, AP Inventory (one row per radio), Coverage, Capacity – Radios, Capacity – Rooms, Recommendations, Roaming, Materials.

## Example (curl)

```bash
# create a project from a document, then run a 5 GHz channel plan against the stored copy
curl -s -X POST localhost:8000/api/projects -H 'Content-Type: application/json' -d @project.json | jq .id
curl -s -X POST localhost:8000/api/optimize/channels -H 'Content-Type: application/json' \
     -d '{"project_id":"prj_123","band":"5","allow_dfs":true}' | jq '.assignments[] | {ap_name, channel, width}'
curl -s -X POST localhost:8000/api/reports/pdf -H 'Content-Type: application/json' \
     -d '{"project_id":"prj_123","options":{"bands":["5","6"]}}' -o report.pdf
```
