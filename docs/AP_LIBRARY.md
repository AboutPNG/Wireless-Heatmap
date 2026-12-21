# Aruba AP model library

Generated from `shared/rf-library.json` (authoring source: `backend/app/library/catalog.py`; rebuild with `python -m scripts.build_library` in `backend/`).

Peak antenna gains come from HPE Aruba Networking datasheets or copies of them where available (see *Source*). **Maximum conducted power values are nominal** (per-chain power aggregated across chains) and must be confirmed for the deployment's regulatory domain. Models marked **unverified** had no public datasheet when the library was built (AP-603 and AP-617). They are modelled on their closest series sibling, and the UI, design review and reports all flag them.

Every parameter can be edited per project (AP Library tab → saved in `project.ap_overrides`) or per organisation (`PUT /api/library/ap-models/{id}`), and vendor antenna pattern files (`.msi`/`.pln`) can be imported to replace the synthetic patterns.

| Model | Series | Wi-Fi | Antenna | Radios (slot: bands, streams, widths) | Peak gain dBi (2.4/5/6) | Max conducted dBm (2.4/5/6) | Verified | Source |
|---|---|---|---|---|---|---|---|---|
| **AP-503** | 500 Series Campus | Wi-Fi 6 (802.11ax) | Integrated down-tilt omni (ceiling) | 0: 2.4 GHz, 2.4:2×2 ≤20 MHz<br>1: 5 GHz, 5:2×2 ≤80 MHz | 1.7/4.8/– | 21/21/– | yes | HPE product specifications (peak gain 1.7/4.8 dBi); tx power nominal |
| **AP-504** | 500 Series Campus | Wi-Fi 6 (802.11ax) | External (RP-SMA) – dipole assumed (ceiling) | 0: 2.4 GHz, 2.4:2×2 ≤40 MHz<br>1: 5 GHz, 5:2×2 ≤80 MHz | 4.0/5.0/– | 21/21/– | yes | AP-504/505 shared spec table; antenna gain depends on selected external antenna |
| **AP-505** | 500 Series Campus | Wi-Fi 6 (802.11ax) | Integrated down-tilt omni (ceiling) | 0: 2.4 GHz, 2.4:2×2 ≤40 MHz<br>1: 5 GHz, 5:2×2 ≤80 MHz | 4.9/5.7/– | 21/21/– | yes | HPE Aruba Networking AP-505 datasheet (peak gain 4.9/5.7 dBi) |
| **AP-505H** | 500H Series Hospitality | Wi-Fi 6 (802.11ax) | Integrated semi-directional (wall plate) (wall) | 0: 2.4 GHz, 2.4:2×2 ≤40 MHz<br>1: 5 GHz, 5:2×2 ≤80 MHz | 5.0/5.4/– | 21/21/– | yes | 500H series datasheet (peak gain 5.0/5.4 dBi; another copy lists 5.2/5.4) |
| **AP-515** | 510 Series Campus | Wi-Fi 6 (802.11ax) | Integrated down-tilt omni (ceiling) | 0: 2.4 GHz, 2.4:2×2 ≤40 MHz<br>1: 5 GHz, 5:4×4 ≤160 MHz | 3.8/4.6/– | 21/24/– | yes | AP-515 datasheet (effective per-antenna peak gain 3.8/4.6 dBi) |
| **AP-518** | 518 Hardened | Wi-Fi 6 (802.11ax) | External (RP-SMA) – dipole assumed (ceiling) | 0: 2.4 GHz, 2.4:2×2 ≤40 MHz<br>1: 5 GHz, 5:4×4 ≤160 MHz | 4.0/5.0/– | 21/24/– | yes | AP-518 datasheet (4x RP-SMA 5 GHz, 2x 2.4 GHz); gain depends on external antenna |
| **AP-603** | 600 Series (unverified) | Wi-Fi 6E (802.11ax) | Integrated down-tilt omni (assumed) (ceiling) | 0: 5/2.4 GHz, 5:2×2 ≤80 MHz, 2.4:2×2 ≤40 MHz<br>1: 6/5 GHz, 6:2×2 ≤160 MHz, 5:2×2 ≤80 MHz | 3.0/4.5/4.5 | 20/20/20 | **unverified** | No datasheet found; values cloned from AP-615 class |
| **AP-605** | 600H/600R Series | Wi-Fi 6E (802.11ax) | Integrated semi-directional (wall/desk) (wall) | 0: 5/2.4 GHz, 5:2×2 ≤80 MHz, 2.4:2×2 ≤40 MHz<br>1: 6/5 GHz, 6:2×2 ≤160 MHz, 5:2×2 ≤80 MHz | 3.5/4.5/4.5 | 21/21/21 | **unverified** | AP-605H/605R datasheets (dual radio tri-band 2x2, 3.6 Gbps); antenna gain not published in sources reviewed – assumed |
| **AP-615** | 610 Series Campus | Wi-Fi 6E (802.11ax) | Integrated down-tilt omni (ceiling) | 0: 5/2.4 GHz, 5:2×2 ≤80 MHz, 2.4:2×2 ≤40 MHz<br>1: 6/5 GHz, 6:2×2 ≤160 MHz, 5:2×2 ≤80 MHz | 2.8/4.5/4.5 | 21/21/21 | yes | AP-615 datasheet (peak gain 2.8/4.5/4.5 dBi, 3.6 Gbps) |
| **AP-617** | 610 Series (unverified) | Wi-Fi 6E (802.11ax) | Integrated down-tilt omni (assumed) (ceiling) | 0: 5/2.4 GHz, 5:2×2 ≤80 MHz, 2.4:2×2 ≤40 MHz<br>1: 6/5 GHz, 6:2×2 ≤160 MHz, 5:2×2 ≤80 MHz | 2.8/4.5/4.5 | 21/21/21 | **unverified** | No datasheet found; cloned from AP-615 |
| **AP-635** | 630 Series Campus | Wi-Fi 6E (802.11ax) | Integrated down-tilt omni (ceiling) | 0: 2.4 GHz, 2.4:2×2 ≤40 MHz<br>1: 5 GHz, 5:2×2 ≤80 MHz<br>2: 6 GHz, 6:2×2 ≤160 MHz | 4.6/7.0/6.3 | 21/21/21 | yes | AP-635 datasheet (peak gain 4.6/7.0/6.3 dBi, 3.9 Gbps) |
| **AP-655** | 650 Series Campus | Wi-Fi 6E (802.11ax) | Integrated down-tilt omni (ceiling) | 0: 2.4 GHz, 2.4:4×4 ≤40 MHz<br>1: 5 GHz, 5:4×4 ≤80 MHz<br>2: 6 GHz, 6:4×4 ≤160 MHz | 4.8/5.3/5.4 | 24/24/24 | yes | 650 Series datasheet (peak gain 4.8/5.3/5.4 dBi, +24 dBm per radio, 7.8 Gbps) |
| **AP-675** | 670 Series Outdoor | Wi-Fi 6E (802.11ax) | Integrated omni (outdoor) (pole) | 0: 2.4 GHz, 2.4:2×2 ≤40 MHz<br>1: 5 GHz, 5:2×2 ≤80 MHz<br>2: 6 GHz, 6:2×2 ≤160 MHz | 3.8/5.7/5.9 | 24/24/24 | yes | AP-675 datasheet (omni 3.8/5.7/5.9 dBi); tx power nominal |

## Antenna pattern classes

| Class | Used by | Shape |
|---|---|---|
| `downtilt_omni` | AP-503/505/515/603/615/617/635/655 | Near-omni azimuth (±1.5–2 dB 4-lobe ripple); elevation peak 30° below the horizon, ~5 dB down at nadir, strong back-lobe attenuation above the ceiling |
| `wallplate` | AP-505H, AP-605 | Front hemisphere with up to 10 dB front-to-back ratio, elevation peak 10° below the horizon |
| `dipole` | AP-504, AP-518 (external RP-SMA antennas) | Omni azimuth, elevation peak at the horizon (60° beamwidth, 15 dB sidelobe floor) – change the gain to match the antennas actually fitted |
| `outdoor_omni` | AP-675 | Omni azimuth, narrow elevation beam (≈ 28°) for pole mounting |

## Construction materials

| Material | Kind | Loss 2.4 / 5 / 6 GHz (dB) | Reflection loss (dB) |
|---|---|---|---|
| Drywall | wall | 2.0 / 3 / 3.5 | 12 |
| Glass | window | 1.5 / 2 / 2.0 | 7 |
| Brick | wall | 6.0 / 8 / 9.0 | 8 |
| Concrete Block | wall | 9.0 / 12 / 13.5 | 7 |
| Reinforced Concrete | wall | 13.5 / 18 / 20.0 | 5 |
| Metal Stud Wall | wall | 4.5 / 6 / 6.5 | 4 |
| Elevator Shaft | wall | 15.0 / 20 / 22.5 | 2 |
| Server Room Wall | wall | 19.0 / 25 / 28.0 | 3 |
| Metal Door | door | 6.0 / 8 / 9.0 | 1 |
| Fire Door | door | 4.5 / 6 / 6.5 | 4 |
| Wood Door | door | 2.0 / 3 / 3.5 | 10 |
| Low-E / Tinted Glass | window | 20 / 25 / 28 | 3 |
| Cubicle Partition | wall | 1.0 / 1.5 / 1.5 | 15 |
| Concrete Floor Slab | floor | 15 / 20 / 22 | 5 |
| Wood-Frame Floor | floor | 8 / 10 / 11 | 10 |
| Shelving / Racking (per m) | zone | 0.5 / 0.7 / 0.8 per m | 20 |
| Dense Crowd (per m) | zone | 0.3 / 0.5 / 0.6 per m | 30 |

The 5 GHz column holds the planning values from the specification (drywall 3, glass 2, brick 8, concrete block 12, reinforced concrete 18, metal stud 6, elevator shaft 20, server room 25, metal door 8, fire door 6 dB). 2.4 GHz uses ≈ 0.75× and 6 GHz ≈ 1.12× unless measured values were supplied.

## Client device profiles

| Client | Std | Bands | SS | Max width | Tx (dBm) | Ant. gain | NF | Roam trigger / Δ | 11k/v/r |
|---|---|---|---|---|---|---|---|---|---|
| Student Laptop (Intel AX211) | ax | 2.4/5/6 | 2 | 160 | 2.4:18, 5:17, 6:15 | 0.0 | 6.0 | -73 / 8 dB | ✓/✓/✓ |
| Mobile Device (iPhone 16 Pro class) | ax | 2.4/5/6 | 2 | 160 | 2.4:16, 5:15, 6:13 | -2.0 | 7.0 | -70 / 8 dB | ✓/✓/✓ |
| Tablet (iPad Pro class) | ax | 2.4/5/6 | 2 | 160 | 2.4:17, 5:16, 6:14 | -1.0 | 6.5 | -70 / 8 dB | ✓/✓/✓ |
| IoT Device (1x1 2.4 GHz) | n | 2.4 | 1 | 20 | 2.4:14 | -3.0 | 9.0 | -80 / 10 dB | –/–/– |
| VoWLAN Handset (1x1, 2.4/5 GHz) | ac | 2.4/5 | 1 | 20 | 2.4:15, 5:14 | -2.0 | 7.0 | -67 / 6 dB | ✓/✓/✓ |
| Legacy Laptop (Wi-Fi 5, 2x2) | ac | 2.4/5 | 2 | 80 | 2.4:17, 5:16 | 0.0 | 7.0 | -75 / 10 dB | ✓/–/– |
| Custom Client | ax | 2.4/5/6 | 2 | 80 | 2.4:15, 5:15, 6:15 | 0.0 | 7.0 | -72 / 8 dB | ✓/✓/✓ |
