# Architecture

```mermaid
flowchart LR
  subgraph Browser
    UI[React 19 + TypeScript UI<br/>zustand store, undo/redo, autosave]
    W[Web Worker pool<br/>TS propagation engine]
    GL[WebGL2 heatmap renderer<br/>R32F grid + colour-map shader<br/>Canvas2D fallback]
    T3[Three.js 3-D view]
    UI -- radio grid jobs --> W
    W -- Float32 grids (transferable) --> UI
    UI --> GL
    UI --> T3
  end
  subgraph Server["FastAPI (Python 3.13)"]
    API[REST API /api/*]
    ENG[NumPy propagation engine]
    OPT[Optimisers<br/>HiGHS ILP placement · channel SA · TPC]
    SIM[Capacity · clients · roaming · multi-floor · mesh · review]
    REP[Reports<br/>ReportLab PDF · python-docx · openpyxl · Pillow heatmaps]
    FP[Floor plans<br/>pypdfium2 · Pillow TIFF · ezdxf DXF · wall detection]
    API --> ENG & OPT & SIM & REP & FP
  end
  DB[(PostgreSQL + PostGIS<br/>JSONB revisions + spatial tables)]
  FS[(Asset store<br/>sha256-addressed files)]
  LIB[/shared/rf-library.json<br/>AP models · patterns · materials · clients · metrics/]
  UI -- JSON / multipart --> API
  API --> DB
  API --> FS
  LIB --> UI
  LIB --> ENG
```

## Why two engines

Interactive design needs heatmaps that update while an AP is dragged; a network round trip per mouse move cannot do that. The browser therefore runs the propagation model itself in a pool of Web Workers (`navigator.hardwareConcurrency − 1`, max 6), caching one Float32 grid per radio keyed by the radio's parameters and a hash of the relevant floors' geometry. Moving an AP recomputes only that AP's radios (fast fidelity during the drag, full fidelity on release); editing walls invalidates grids affected by the changed geometry. Aggregation into metrics runs on the main thread.

The editor, dashboard and 3D view share a queue with one active floor and at most one batch per worker. Each caller cancels work on navigation or a superseding edit. The driver throttles drag previews. Workers that fail or exceed 60 seconds are retired and replaced on demand. An incomplete response fails the calculation so the user can retry.

The browser cache evicts least-recently-used entries above 96 MiB or 2,500 grids. An active calculation retains its input grids until aggregation completes. Live views increase grid spacing when necessary to stay within 180,000 cells, 6 million radio samples and 4,096 cells per axis. These limits cover propagation inputs only. Textures, decoded plans and computed metrics also use memory.

Heavy, batch or headless work (optimisers, reports, API clients, CI checks of designs) runs in the Python engine. Both engines load the same `shared/rf-library.json` and implement the same formulas; a Python-generated fixture with 3 150 reference values gates the TypeScript engine in CI (`npm test`), at 0.05 dB tolerance.

## Rendering

* **Floor plan + heatmap**: WebGL2. The metric grid is uploaded as an `R32F` texture and colour-mapped in the fragment shader (step, continuous and categorical scales, up to 12 stops, manual bilinear interpolation, threshold contour lines via `fwidth`, dimmed outside the coverage area). Changing metric or opacity never recomputes the simulation. A Canvas2D path is used automatically when WebGL2 is unavailable (e.g. VMs without GPU acceleration).
* **Vector overlay**: Canvas2D for walls (material colour, dashed if partial height), rooms, zones, openings, obstacles, APs (with channel/power labels and azimuth arrows for directional models), ghosted APs on adjacent floors, clients (10 000+ as 3 px squares), walk paths, roam events, rulers, grid, scale bar, measurement and drawing previews.
* **3-D**: Three.js scene with each floor as a textured plane (plan + heatmap, atrium cut-outs), instanced walls and AP markers, extruded obstacles, orbit controls and adjustable floor spacing. Geometry appears first, then each floor receives the selected band’s heatmap. The renderer draws on changes and releases GPU resources on teardown.

## Persistence

* The design is one JSON document (`backend/app/sim/model.py`, mirrored in `frontend/src/types/project.ts`). Saving writes a new immutable row in `project_revisions` and bumps `projects.version`; the client sends `expected_version` and gets **409** if someone else saved first.
* On every save the document's spatial entities are materialised into PostGIS tables (`floors`, `walls`, `obstacles`, `zones`, `rooms`, `access_points`) so they can be queried with SQL (see `db/schema.sql` for example queries).
* Locally the same code runs on SQLite: geometry is stored as GeoJSON text and the `ST_*` functions used in the SQL are registered as identity functions.
* Assets (floor plans, generated files) are stored once per SHA-256 under `ARUBAPLAN_DATA_DIR/assets` and referenced by id.
* The browser keeps a copy of the open project in `localStorage`, so work survives a backend outage ("Offline" badge) and is pushed on the next successful save.

## Data model (project document)

```
Project
├─ customer {name, contact, email, site, notes}
├─ regulatory_domain (US | ETSI), units (ft | in | m | cm), design_profile, requirements_override
├─ settings  (propagation model, environment, exponents, reflections/diffraction, grid, noise, CCA, …)
├─ wlan      (SSIDs, security, 802.11k/r/v, OKC, RADIUS RTT, steering threshold)
├─ materials[]          custom / overridden materials (per-band loss, reflection loss)
├─ ap_overrides{}       per-model parameter overrides incl. imported antenna patterns
├─ client_overrides{}   per-client-type radio overrides
├─ buildings[]
└─ floors[]  {building_id, level, elevation_m, floor_height_m, slab_material_id,
              image{asset_id, px size}, scale_m_per_px, width_m, depth_m, offset_x/y_m, outdoor, geo}
    ├─ walls[]      {points[], material_id, layers[], bottom_m, top_m, arc?}
    ├─ obstacles[]  {polygon[], material_id, mode: edges|volume, bottom_m, top_m}
    ├─ openings[]   {polygon[]}                     atrium / stairwell (no slab loss)
    ├─ zones[]      {polygon[], kind: coverage|exclusion|no_ap}
    ├─ rooms[]      {polygon[], people, devices_per_person, client_mix{}, app_profile, active_ratio}
    ├─ aps[]        {model_id, x, y, mount_height_m, azimuth_deg, downtilt_deg, mounting, locked, mesh_role,
    │                radios[] {slot, band, channel (primary), width, tx_power_dbm, enabled, mode}}
    ├─ clients[]    {type_id, x, y}
    └─ paths[]      {points[], client_type_id}
```

## Backend layout

```
backend/app
├─ main.py              FastAPI app, middleware, SPA hosting
├─ config.py            env configuration
├─ api/                 deps (auth, JSON), projects, library+floorplans, simulate+optimise+reports
├─ library/             catalog.py (authoring source), patterns.py (synthesis, MSI parser)
├─ rf/                  library.py, channels.py, phy.py, geometry.py, propagation.py
├─ sim/                 model.py, simulation.py, capacity.py, clients.py, roaming.py, multifloor.py, analysis.py
├─ optimize/            placement.py, channel_plan.py, power_plan.py
├─ floorplan/           importers.py, processing.py
├─ reports/             render.py, builder.py
└─ db/                  base.py (engine, PostGIS type), models.py, repo.py
```

## Frontend layout

```
frontend/src
├─ engine/     library, channels, phy, propagation, simulation, worker, engineClient, parity.test
├─ render/     HeatmapGL (WebGL2 + fallback), colormap
├─ store/      editor (document, tools, selection, history), sim (live results driver)
├─ components/ TopBar, Toolbar, FloorPanel, MapCanvas, RightPanel, Inspector, Legend,
│              Dashboard, LibraryView, View3D, ProjectsHome, charts/, dialogs/
└─ lib/        api, factory (defaults + demo), geometry, units
```

## UI wireframes

```
┌──────────────────────────────────────────────────────────────────────────────────────────────┐
│ ● Arktic [Project name…] Saved │ Design Dashboard 3D AP-Library │ 2.4 5 6 GHz │ Metric ▾ │ Profile ▾ │
│ ↶ ↷  Import plan  Auto-place  RF plan  Settings  [Report]                                932 ms │
├──────┬───────────────┬───────────────────────────────────────────────────┬───────────────────────┤
│ ⬚ ✋ │ BUILDINGS     │ 0   10   20   30 (ft ruler)                     + │ Properties│Coverage│…│
│ 📏 ↔ │ Main Building │ ┌────────────────────────────────────────┐   − │ ACCESS POINT  Delete  │
│ ▬ ◠ │  Floor 3      │ │ heatmap (WebGL2) + plan                 │   ⤢ │ Name / Model          │
│ ▩ ▢ │ ▸Level 2      │ │   ◉AP-201 36/40   ◉AP-202 52/40         │     │ Height Azimuth Tilt   │
│ ⬡ ◌ │  Level 1      │ │   ── walls (material colours)           │     │ Radios: band ch width │
│ ◉ •  │ + Campus map  │ │   ▢ rooms · ⬡ zones · ⤳ paths           │     │   Tx  → EIRP / caps   │
│ ⤳ ⌖ │ FLOOR PROPS   │ └────────────────────────────────────────┘     │ Coverage stats,       │
│ tool │ elev, height, │ x 12.3 y 4.5 ft · RSSI −58 dBm · AP-201 ch36      │ Point analysis,       │
│ opts │ slab, scale…  │                              ┌ Legend ────────┐ │ Capacity, Clients,    │
│      │ LAYERS ☑ …    │                              │ ■ ≥−60 ■ ≥−67 …│ │ Roaming, Review       │
└──────┴───────────────┴──────────────────────────────┴────────────────┴─┴───────────────────────┘

Dashboard:  [Coverage score][Capacity score][AP count][Uncovered %][Avg RSSI][Avg SNR][Predicted throughput]
            [Coverage by floor table] [RSSI distribution] [Airtime per radio] [Channel reuse] [Rooms]

AP Library: model list (500 / 600 series, unverified badges) │ specs table (editable gain / power),
            radios, provenance, polar azimuth + elevation plots, import .msi pattern, reset
```

## Performance notes

* Engine cost is O(points × walls) per radio for the direct path; reflections/diffraction add O(points × walls) per reflector/corner but only where needed (diffraction only behind ≥ 6 dB of walls).
* Grid resolution is configurable (default 0.5 m). **Project demo** (2 floors, 16 APs × 3 radios, 64 × 34 m) computes all bands for a floor in about 1 s cold on 8 CPU threads; drags recompute one AP in about 0.25 s. A 135 × 83 m floor with 39 dual-band APs takes about 10 s cold.
* For very large sites (10+ floors, 500+ APs) the per-floor cost is bounded by `floor_bleed_floors` (radios beyond ±N floors are ignored) and `max_range_m`; the dashboard and 3-D view compute floors on demand; the optimiser caps candidates (≤ ~900) and evaluation points (≤ ~6 000) per floor.
