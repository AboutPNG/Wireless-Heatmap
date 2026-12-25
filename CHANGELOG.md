# Changelog

## 1.2.0-rc.1

- Introduced Arktic branding across the editor, home page, reports, API and release archives. Existing projects and environment variable names remain compatible.
- Added Wi-Fi 7 link rates, 320 MHz planning and a simultaneous 5 + 6 GHz PHY estimate.
- Integrated 19 digitised UniFi chamber patterns and a survey tool with CSV import and validation by location.
- Added the Northstar Tower demo and [repeatable stress tests](docs/stress/README.md). Limited placement computation to floors within the configured bleed range.

## 1.1.0-rc.1

- Added 17 Cisco, TP-Link and Ubiquiti planning profiles with linked specifications.
- Redesigned the floor editor, AP library and multi-floor 3D inspection.
- Added proposal previews, cancellation, retry and a shorter default search in the editor.
- Fixed cross-floor placement failures, repeated worker jobs, stale heatmaps and project reload.
- Bounded large live grids and reduced channel planning and dashboard memory use.

## 1.0.0

First public release.

- Browser-based predictive Wi-Fi planner for HPE Aruba Networking 500 / 600 series access points (13 models).
- Floor plan import: PNG, JPG, WEBP, PDF, TIFF, SVG, DXF (auto-scale and walls from wall layers); scale calibration; cleanup and wall auto-detection; multiple floors and buildings; campus maps from XYZ tiles.
- HPE Aruba Networking Central floor-plan export import (floors, images, walls with Central's materials, APs with channels and power; floors aligned from geo anchors).
- Wall and area drawing with snapping (corners, midpoints, intersections, edges, alignment, 45°), point insertion and removal, and connected-corner editing.
- Hybrid RF engine (log-distance / COST-231 / ITU-R P.1238, material attenuation, floors and atriums, reflections, diffraction) implemented in Python and TypeScript with a parity test.
- 2.4 / 5 / 6 GHz heatmaps (RSSI, SNR, SINR, data rate, capacity, utilisation, retries, CCI/ACI, roaming overlap, requirement failures, sticky clients, floor bleed) rendered with WebGL2 (Canvas2D fallback).
- Client simulation (10 000+ clients), capacity planning, roaming analysis with 802.11k/r/v effectiveness, multi-floor bleed-through, mesh link budgets, 3-D view.
- Automatic AP placement (greedy + exact ILP + local search) inside the building footprint, channel planning (DFS/PSC aware) and transmit-power planning.
- PDF, Word, Excel and PNG reports; versioned projects with revisions on PostgreSQL/PostGIS (SQLite for local use); Docker Compose deployment.
