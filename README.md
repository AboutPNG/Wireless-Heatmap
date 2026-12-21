# Wireless Planner - predictive Wi-Fi design for HPE Aruba Networking 500 & 600 series

A browser-based predictive RF planning, WLAN simulation and reporting platform built around Aruba Wi-Fi 6 / 6E access points (AP-503, 504, 505, 505H, 515, 518, 603, 605, 615, 617, 635, 655, 675). Engineers import floor plans, trace construction materials, place APs by hand or automatically, and get live 2.4 / 5 / 6 GHz heatmaps, client-experience and capacity predictions, channel and power plans, roaming analysis, multi-floor bleed-through and professional PDF / Word / Excel reports.

**Stack:** React 19 + TypeScript + WebGL2 + Three.js + D3 (Vite) · Python 3.13 + FastAPI + NumPy + SciPy (HiGHS) · PostgreSQL + PostGIS (SQLite for local development).

## Screenshots

*Captured from the built-in two-storey, 16-AP demo school design (`Open demo school`).*

### Predictive 5 GHz RSSI Heatmap & Coverage Analysis
![Design view showing 5 GHz RSSI heatmap and Coverage analysis for the demo school](docs/screenshots/design-5ghz.png)

### Serving Channels & Capacity Planning
![Design view showing 5 GHz serving channels and per-room/radio capacity analysis](docs/screenshots/serving-channels-capacity.png)

### Project Dashboard
![Dashboard showing KPIs, coverage by floor, RSSI distribution, airtime utilisation and channel reuse](docs/screenshots/dashboard.png)

### Aruba AP Library & Polar Antenna Patterns
![AP Library showing AP-635 specifications and horizontal/vertical polar antenna patterns](docs/screenshots/ap-library.png)

## Quick start

### From a release download (Python only, no Node.js needed)
Download `wireless-planner-<version>-bundle.tar.gz` from the GitHub release. It includes the prebuilt web UI. Extract it, install the backend, and start it:
```bash
tar -xzf wireless-planner-1.0.0-bundle.tar.gz && cd wireless-planner-1.0.0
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
Open http://127.0.0.1:5173 and click **Open demo school** for a ready-made two-storey, 16-AP high-density design.

`npm run build` produces `frontend/dist`, which the backend serves at `/` (single port in production).

### Tests
```bash
cd backend && .venv/bin/python -m pytest -q
```
```bash
cd frontend && npm test && npm run typecheck
```
The frontend suite includes the **engine parity test**: the TypeScript propagation engine must reproduce the Python engine to within 0.05 dB on 3 150 reference values (all four models, three bands, multi-floor paths, obstacles, reflections and diffraction).

## Feature map

| Area | What is implemented |
|---|---|
| **Floor plans** | Drag-and-drop PNG / JPG / WEBP / PDF (page select, DPI) / TIFF (multi-page) / SVG (browser-rasterised) / CAD DXF (layers, `$INSUNITS` auto-scale, walls from wall layers); multiple floors and buildings; image enhancement and cleanup; wall auto-detection; two-point scale calibration (ft, in, m, cm) that rescales all geometry; rulers, grid, live distances, measure tool; floor offsets for alignment; campus / outdoor maps from XYZ tiles with Web-Mercator scale |
| **Materials** | 17 built-in materials with per-band loss and reflection loss (spec values at 5 GHz); editable and custom materials; single, multi-layer, partial-height and curved (3-point arc) walls; solid polygon obstacles; dB/m attenuation volumes (shelving, crowds); atrium / stairwell slab openings |
| **AP library** | 13 Aruba models: radios (incl. switchable 5/6 GHz slots), spatial streams, widths, max conducted power, peak gain per band, azimuth + elevation patterns, mounting, data source and verification flag; editable per project; vendor `.msi` / `.pln` pattern import; polar plots |
| **Propagation** | Hybrid engine: dual-slope log-distance, COST-231 multi-wall, ITU-R P.1238; per-band material loss with incidence-angle dependence; COST-231 non-linear floor loss; first-order reflections (image method); corner diffraction; incoherent multipath sum; 3-D antenna gain; regulatory EIRP caps incl. 6 GHz LPI PSD |
| **Heatmaps** | RSSI (spec colour scale), SNR, SINR, noise + interference, PHY rate, MCS, available throughput, channel utilisation, retries, packet loss, client density, roaming overlap, APs above target, CCI, ACI, serving channel / AP, requirement failures, sticky-client zones, floor bleed-through; contours, opacity, smoothing |
| **Design targets** | Data −67, Voice −65 / 20 dB SNR / −67 secondary, Video −62, High Density −60, all editable; warning overlays and per-requirement failure statistics |
| **Clients** | Student laptop (AX211), flagship phone, tablet, 1×1 IoT, VoWLAN handset, Wi-Fi 5 laptop, custom; editable radios; exact point analysis (RSSI, SNR, SINR, MCS, PHY, roaming candidates, retries, loss, uplink); 10 000+ virtual clients |
| **Capacity** | Rooms with people × devices, client mix and application profile; band steering; airtime, utilisation incl. co-channel contention, delivered throughput, AP load, UX grade; capacity heatmaps update live |
| **Auto-placement** | Coverage, Capacity, High Density and Voice modes; exact minimum-AP-count ILP (HiGHS) with merged evaluation points, greedy fallback, local-search refinement against over-saturation, capacity top-up, locked-AP support, automatic channels |
| **RF planning** | Channel planner (interference graph from cell overlap, 1/6/11, DFS-aware 5 GHz with weather-radar exclusion and UNII-4, 6 GHz PSC primaries, automatic width, simulated annealing), 2.4 GHz radio-disable advice, CCI / ACI / overlap detection; transmit power planning with 2.4 ≈ 5 − 6 dB balancing |
| **Roaming** | Walk paths, client roam logic, 802.11k / r / v effectiveness, hand-off times, ping-pong and sticky detection, roam events on the map, RSSI-along-path chart |
| **3-D / multi-floor** | Vertical propagation through slabs and atriums, bleed-through analysis, Three.js stacked-floor view |
| **Outdoor / mesh** | Map tiles, AP-675 outdoor model, mesh roles, AP-to-AP link budgets and best path to a portal |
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
| `ARUBAPLAN_SIM_THREADS` | CPUs − 1 | Backend simulation threads |
| `ARUBAPLAN_MAX_UPLOAD_MB` | `64` | Upload limit |

## Status and limitations

* **Tests:** backend tests cover RF physics invariants, channel math, every optimiser, persistence (version conflicts, revisions, spatial tables), all floor-plan formats, the Aruba Central importer and all report formats. Frontend tests cover snapping and a parity suite that holds the browser engine to the Python engine (RSSI within 0.05 dB, identical coverage masks). CI runs both suites, the type-check, the production build and the Docker build. The automated tests run on SQLite; the Docker stack runs on PostgreSQL/PostGIS.
* **Rendering:** WebGL2 is used when available, with an automatic Canvas2D fallback (e.g. VMs without GPU acceleration); the 3-D view needs WebGL. `frontend/tools/glcheck.html` and `frontend/tools/3dcheck.html` are diagnostics for headless browsers.
* **AP data:** gains are from datasheets where found; maximum powers are nominal. AP-603 and AP-617 have no public datasheet and are flagged *unverified* everywhere. Antenna patterns are parametric; import vendor pattern files for exact results.
* **Model scope:** first-order reflections and single-corner diffraction, not full 3-D ray launching; wall auto-detection handles straight horizontal and vertical walls; there is no single-sign-on or multi-tenant authorisation beyond an API key.
* Predictive results must be validated with an on-site survey.

## Building a release

```bash
scripts/package_release.sh
```
This writes `release/wireless-planner-<version>-src.tar.gz`, `release/wireless-planner-<version>-bundle.tar.gz` (adds a fresh frontend build) and `SHA256SUMS`. Only an allow-list of project paths is packaged, so local data (`data/`), `.env` files, editor settings and dependencies are never included. The build fails if it finds absolute home-directory paths or e-mail addresses.

## License

MIT, see [LICENSE](LICENSE).

## Trademarks and data sources

HPE, Aruba and Aruba Central are trademarks of Hewlett Packard Enterprise. This project is independent and not affiliated with or endorsed by HPE. Access point specifications come from public datasheets (see [docs/AP_LIBRARY.md](docs/AP_LIBRARY.md)) and must be verified before use. Campus maps use whichever XYZ tile service you configure; the default is OpenStreetMap (© OpenStreetMap contributors), whose tile usage policy applies.
