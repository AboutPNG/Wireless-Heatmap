# Arktic engineering audit

Reviewed the placement, simulation, map editing, rendering and project reload paths from revision `b43dcfc`. The findings below describe the changes in 1.1.0-rc.1. The implementation retains Python, NumPy, SciPy and TypeScript. The main failures involved job ownership, memory use and assumptions about the active floor.

## Findings addressed

| Priority | Failure or cost | Change and regression check |
|---|---|---|
| High | A radio on another floor could carry the most traffic. Looking up its AP on the edited floor could stop capacity placement. | Match room load to the exact radio key. Preserve neighbouring channels and locked APs. Exercise the adjacent-floor case and run placement twice with locked APs. |
| High | Overlapping calculations, hung workers or an incomplete batch could leave the live view waiting or missing radio data. | Queue one floor at a time, cancel stale batches, retire failed workers and expose retry. Tests simulate crashes, timeouts, missing grids, cancellation and cache eviction. |
| High | Large plans could exhaust memory with fine rasters, per-radio grids or a dense solver matrix. | Bound the live grid and cache, adapt the footprint raster, reject excessive heatmap API grids and fall back to greedy placement with local search on large problems. Test both small plans and campus dimensions. |
| High | Reloading a project could discard the requested project ID. Losing WebGL could leave the map blank. | Preserve the initial URL parameters, release retired renderers and switch 2D to a fresh software canvas when necessary. Exercise reload and forced WebGL loss in Chromium. |
| Medium | Duplicate candidate sites and multiple radios on one locked AP could overstate redundancy. Two weak signals could satisfy voice overlap without a strong primary. | Deduplicate sites, count distinct APs and evaluate the primary threshold separately. Test a room centre on the candidate lattice and two weak signals. |
| Medium | Channel planning calculated unrelated metrics and repeatedly scanned disconnected radios. | Build the graph from RSSI, serving indices and clear-channel thresholds. Score affected neighbours and keep fixed assignments. |
| Medium | Every drag could copy an entire project and launch redundant full simulations. The dashboard retained full results across floors. | Copy just the edited floor, throttle previews, recompute fully on release and retain summaries on the dashboard. Test drag, undo, floor switching and dashboard navigation. |
| Medium | A custom API grid could differ from the one used for capacity. Protected plans could fail to load in image elements. | Use the requested spacing across bands. Load plan assets via the configured API client headers and decode the image locally. |

## Local verification

The Python suite passed 45 tests on SQLite. The browser engine and editor suite passed 67 tests. TypeScript checks and the production build passed. The Python test client emitted a deprecation warning for its HTTP transport. The npm dependency audit reported no known vulnerabilities at the time of the run.

The Chromium test in [smoke.mjs](../frontend/tools/smoke.mjs) used a disposable copy of **Project demo**. It exercised manual placement, dragging, undo, duplication, an infeasible request and retry, three successive applications, switching floors and bands, 3D floor isolation and sampling, dashboard navigation, 2D software fallback and reload.

| Mode | Model | APs on edited floor | Estimated 5 GHz coverage | Server elapsed |
|---|---|---:|---:|---:|
| Coverage | U7-Pro | 5 | 99.0% | 1.83 s |
| Capacity | CW9164I | 6 | 98.4% | 3.78 s |
| High density | EAP650 | 15 | 98.9% | 3.76 s |

These are observations from one quick-search run. Each mode uses its own criteria. The figures do not compare vendor performance or establish a runtime guarantee.

## Remaining limits and operational checks

- **RF fidelity.** Check the regional radio limits, mounting and floor scale. See the [1.2 RF changes](RF_VALIDATION.md) for measured plot coverage, Wi-Fi 7 scope and survey validation. The [stress test](stress/README.md) covers repeated placements and live heatmaps in larger deployments.
- **Search quality.** Placement samples 5 GHz using fast propagation. The full heatmap can differ. Inspect coverage, capacity and overlap on every required band. The six-second quick search can select different AP counts than a longer run. Signal calculations and final channel selection add time. Cancellation is cooperative, so a running solver or channel pass may finish.
- **Scale.** Coarser adaptive grids can miss small coverage holes. Browser aggregation runs on the main thread. Large reports, many floor textures and concurrent optimisation requests still need workload testing and server resource limits.
- **Deployment.** Local verification used SQLite and Chromium with software WebGL2. Check PostgreSQL/PostGIS, other browsers and hardware GPUs before a wider rollout. The 3D viewer requires WebGL2. The default API key is unset and allowed origins default to a wildcard. Keep local instances on loopback. Review access controls, TLS, CORS and backups before sharing a server. This review did not include a full security assessment.
