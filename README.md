# Arktic

Design Wi-Fi networks with **30 AP profiles** from Aruba, Cisco Catalyst, TP-Link Omada and Ubiquiti UniFi. Import floor plans, trace walls and rooms, compare proposed placements, and inspect live 2.4, 5 and 6 GHz heatmaps. Review capacity, roaming and interference across floors, then export the design and reports.

Select **Open demo tower** to explore a 12-storey mixed-vendor office, then switch between Design, 3D and Dashboard. Try the Wi-Fi 7 multi-link PHY map or use Survey to calibrate predictions against your own readings. Read the [RF modelling notes](docs/RF_VALIDATION.md) and [stress test report with screenshots](docs/stress/README.md).

See the [engineering audit](docs/AUDIT.md) for reliability fixes, regression coverage and remaining limits. The [AP library](docs/AP_LIBRARY.md) lists sources and simulation assumptions.

**Stack:** React 19 + TypeScript + WebGL2 + Three.js + D3 (Vite) · Python 3.13 + FastAPI + NumPy + SciPy (HiGHS) · PostgreSQL + PostGIS (SQLite for local development).

## Screenshots

These screenshots show **Project demo**, a two-floor design with 16 access points.

### Predictive 5 GHz RSSI Heatmap & Coverage Analysis
![Project demo showing the 5 GHz RSSI heatmap and coverage analysis](docs/screenshots/design-5ghz.png)

### Serving Channels & Capacity Planning
![Design view showing 5 GHz serving channels and per-room/radio capacity analysis](docs/screenshots/serving-channels-capacity.png)

### Multi-floor 3D view
![Two floors showing 5 GHz predictions, APs, openings and walls](docs/screenshots/building-3d.png)

### Project Dashboard
![Dashboard showing KPIs, coverage by floor, RSSI distribution, airtime utilisation and channel reuse](docs/screenshots/dashboard.png)

### AP Library & Polar Antenna Patterns
![AP Library showing UniFi U7-Pro specifications and horizontal/vertical polar antenna patterns](docs/screenshots/ap-library.png)

## Quick start

### From a release download (Python only, no Node.js needed)
The bundle includes the built web UI. Use the version in your archive name when extracting it.
```bash
tar -xzf arktic-1.2.0-rc.1-bundle.tar.gz && cd arktic-1.2.0-rc.1
```
```bash
python3 -m venv backend/.venv && backend/.venv/bin/pip install -r backend/requirements.txt
```
```bash
backend/.venv/bin/uvicorn app.main:app --app-dir backend --port 8000
```
Open http://127.0.0.1:8000. Projects are stored in `data/` (SQLite) next to the code.

### Docker (PostGIS + app)
```bash
docker compose up --build
```
Then open http://127.0.0.1:8000. Copy `.env.example` to `.env` first and set `POSTGRES_PASSWORD` (and optionally `ARUBAPLAN_API_KEY`).

### Local development (no Docker, SQLite)
```bash
cd backend && python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
```
```bash
cd backend && .venv/bin/uvicorn app.main:app --reload --port 8000
```
```bash
cd frontend && npm install && npm run dev
```
Open http://127.0.0.1:5173 and select **Open demo** under **Project demo** for a ready-made two-storey, 16-AP high-density design.

`npm run build` produces `frontend/dist`, which the backend serves at `/` (single port in production).

### Design workflow

1. Import a plan and set its scale against a known distance. Draw walls, rooms and coverage zones. **Finish**, **Undo point** and **Cancel** control the current drawing.
2. Search **AP Library** by model or vendor and start placement from the selected model. Click an AP in the floor list to find it. Use **F** for fit, **G** for the grid, **Z** for focus, **Space** to pan and **Ctrl/Cmd+D** to duplicate a selection.
3. In **Auto-place**, select a mode and review the 5 GHz estimate. Quick search uses a six-second optimisation budget plus RF and channel calculations. Clear the checkbox to use the server budget. Check which APs will be replaced before applying. **Ctrl/Cmd+Z** undoes the change.
4. Compare the full heatmap with the targets for each band. In **3D**, select a floor label to isolate it and hover over the floor to sample the selected metric.

### Tests
```bash
cd backend && .venv/bin/python -m pytest -q
```
```bash
cd frontend && npm test && npm run typecheck
```
The frontend suite includes the **engine parity test**: the TypeScript propagation engine must reproduce the Python engine to within 0.05 dB on 3 150 reference values (all four models, three bands, multi-floor paths, obstacles, reflections and diffraction).

For the Chromium workflow, run both development servers with a disposable backend data directory (`ARUBAPLAN_DATA_DIR`, with `DATABASE_URL` unset). The test creates and edits a copy of **Project demo**.

```bash
cd frontend && npx playwright install chromium && npm run test:browser
```

## Feature map

| Area | What is implemented |
|---|---|
| **Floor plans** | Drag-and-drop PNG / JPG / WEBP / PDF (page select, DPI) / TIFF (multi-page) / SVG (browser-rasterised) / CAD DXF (layers, `$INSUNITS` auto-scale, walls from wall layers); multiple floors and buildings; image enhancement and cleanup; wall auto-detection; two-point scale calibration (ft, in, m, cm) that rescales all geometry; rulers, grid, live distances, measure tool; floor offsets for alignment; campus / outdoor maps from XYZ tiles with Web-Mercator scale |
| **Materials** | 17 built-in materials with per-band loss and reflection loss (spec values at 5 GHz); editable and custom materials; single, multi-layer, partial-height and curved (3-point arc) walls; solid polygon obstacles; dB/m attenuation volumes (shelving, crowds); atrium / stairwell slab openings |
| **AP library** | 30 profiles across four vendors with radios (incl. switchable 5/6 GHz slots), spatial streams, widths, max conducted power, peak gain per band, azimuth + elevation patterns, mounting, data source and verification flag; editable per project; vendor `.msi` / `.pln` pattern import; polar plots |
| **Wi-Fi 7** | 802.11be MCS 0–13, 320 MHz on compatible 6 GHz radios, simultaneous 5 + 6 GHz PHY potential for a dual-radio client |
| **Survey** | Record RSSI on the map or import a CSV, compare errors at held-out locations and apply or reset a per-band correction |
| **Propagation** | Hybrid engine: dual-slope log-distance, COST-231 multi-wall, ITU-R P.1238; per-band material loss with incidence-angle dependence; COST-231 non-linear floor loss; first-order reflections (image method); corner diffraction; incoherent multipath sum; 3-D antenna gain; regulatory EIRP caps incl. 6 GHz LPI PSD |
| **Heatmaps** | RSSI (gradient or thresholds), SNR, SINR, noise + interference, PHY rate, MCS, available throughput, channel utilisation, retries, packet loss, client density, roaming overlap, APs above target, CCI, ACI, serving channel / AP, requirement failures, sticky-client zones, floor bleed-through; contours, opacity, smoothing |
| **Design targets** | Data −67, Voice −65 / 20 dB SNR / −67 secondary, Video −62, High Density −60, all editable; warning overlays and per-requirement failure statistics |
| **Clients** | Student laptop (AX211), flagship phone, tablet, 1×1 IoT, VoWLAN handset, Wi-Fi 5 laptop, custom; editable radios; exact point analysis (RSSI, SNR, SINR, MCS, PHY, roaming candidates, retries, loss, uplink); 10 000+ virtual clients |
| **Capacity** | Rooms with people × devices, client mix and application profile; band steering; airtime, utilisation incl. co-channel contention, delivered throughput, AP load, UX grade; capacity heatmaps update live |
| **Auto-placement** | Coverage, Capacity, High Density and Voice modes; time-limited AP count optimisation (HiGHS) with merged evaluation points, greedy fallback, local-search refinement against over-saturation, capacity top-up, locked-AP support, automatic channels |
| **RF planning** | Channel planner (interference graph from cell overlap, 1/6/11, DFS-aware 5 GHz with weather-radar exclusion and UNII-4, 6 GHz PSC primaries, automatic width, simulated annealing), 2.4 GHz radio-disable advice, CCI / ACI / overlap detection; transmit power planning with 2.4 ≈ 5 − 6 dB balancing |
| **Roaming** | Walk paths, client roam logic, 802.11k / r / v effectiveness, hand-off times, ping-pong and sticky detection, roam events on the map, RSSI-along-path chart |
| **3-D / multi-floor** | Vertical propagation through slabs and atriums, bleed-through analysis, Three.js stacked floors with isolation, hover sampling and adjustable spacing |
| **Outdoor / mesh** | Map tiles, AP-675 and U6-Mesh outdoor profiles, mesh roles, AP-to-AP link budgets and best path to a portal |
| **Aruba Central import** | Floor-plan exports (.zip): floors, plan images with exact scale, walls with Central's material attenuation (or mapped to built-ins), APs with model, position, height, channels, widths and power; floors aligned from Central's geo anchors; import report flags static channels, 0 dBm radios and misaligned floors |
| **Reports** | PDF, Word, Excel, PNG heatmaps, `.wlanplan` project export / import |
| **Dashboard** | Coverage score, capacity score, AP count, uncovered %, average RSSI / SNR, predicted throughput, per-floor table, RSSI distribution, airtime and channel-reuse charts, room UX |
| **Platform** | Versioned projects with revision history and optimistic locking, PostGIS spatial tables, asset store, API-key auth, autosave with offline fallback, undo / redo, Web Worker pool, per-radio caching |

## Documentation

* [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): components, data flow, data model, UI wireframes, performance
* [docs/RF_ENGINE.md](docs/RF_ENGINE.md): propagation model and every algorithm (metrics, capacity, clients, roaming, placement ILP, channel and power planning)
* [docs/API.md](docs/API.md) and [docs/openapi.json](docs/openapi.json): REST API (Swagger UI at `/docs`)
* [docs/AP_LIBRARY.md](docs/AP_LIBRARY.md): AP models with data provenance, materials, client profiles
* [db/schema.sql](db/schema.sql): PostgreSQL / PostGIS DDL with example spatial queries

## Configuration

Environment variables keep the internal `ARUBAPLAN_` prefix (and the database/user `arubaplan`) so existing deployments and data volumes keep working.

| Variable | Default | Meaning |
|---|---|---|
| `DATABASE_URL` | `sqlite:///data/arubaplan.db` | e.g. `postgresql+psycopg://user:pw@host/db` (PostGIS required) |
| `ARUBAPLAN_DATA_DIR` | `./data` | Asset store and SQLite file |
| `ARUBAPLAN_API_KEY` | unset | Require `X-API-Key` on every request |
| `ARUBAPLAN_CORS` | `*` | Comma-separated allowed origins |
| `ARUBAPLAN_OPT_TIME_LIMIT` | `25` | Optimiser time budget (s) |
| `ARUBAPLAN_SIM_THREADS` | CPUs − 1, min 1, max 8 | Backend simulation threads |
| `ARUBAPLAN_MAX_UPLOAD_MB` | `64` | Upload limit |

## Status and limitations

* **Tests:** backend tests cover RF physics invariants, channel math, every optimiser, persistence (version conflicts, revisions, spatial tables), all floor-plan formats, the Aruba Central importer and all report formats. Frontend tests cover snapping and a parity suite that holds the browser engine to the Python engine (RSSI within 0.05 dB, identical coverage masks). CI runs both suites, the type-check, the production build and the Docker build. The automated tests run on SQLite; the Docker stack runs on PostgreSQL/PostGIS.
* **Rendering:** WebGL2 is used when available, with an automatic Canvas2D fallback (e.g. VMs without GPU acceleration); the 3-D view needs WebGL2. `frontend/tools/glcheck.html` and `frontend/tools/3dcheck.html` are diagnostics for headless browsers.
* **AP data:** gains are from datasheets where found; maximum powers are nominal. AP-603, AP-605 and AP-617 include unverified assumptions. 19 UniFi model and band combinations use digitised chamber plots. Other patterns are parametric unless replaced by imported data. MLO predicts potential link rates. Capacity and airtime use one serving band per client.
* **Model scope:** first-order reflections and single-corner diffraction, not full 3-D ray launching; wall auto-detection handles straight horizontal and vertical walls; there is no single-sign-on or multi-tenant authorisation beyond an API key.
* Predictive results must be validated with an on-site survey.

## Building a release

```bash
scripts/package_release.sh
```
This writes `release/arktic-<version>-src.tar.gz`, `release/arktic-<version>-bundle.tar.gz` (adds a fresh frontend build) and `SHA256SUMS`. Only an allow-list of project paths is packaged, so local data (`data/`), `.env` files, editor settings and dependencies are never included. The build fails if it finds absolute home-directory paths or e-mail addresses.

## License

MIT, see [LICENSE](LICENSE).

## Trademarks and data sources

HPE, Aruba and Aruba Central are trademarks of Hewlett Packard Enterprise. This project is independent and not affiliated with or endorsed by HPE. Access point specifications come from public datasheets (see [docs/AP_LIBRARY.md](docs/AP_LIBRARY.md)) and must be verified before use. Campus maps use whichever XYZ tile service you configure; the default is OpenStreetMap (© OpenStreetMap contributors), whose tile usage policy applies.
