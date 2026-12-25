# Access point library

Generated from `shared/rf-library.json` (authoring source: `backend/app/library/catalog.py`; rebuild with `python -m scripts.build_library` in `backend/`).

## Aruba

Peak antenna gains come from HPE Aruba Networking datasheets or copies of them where available (see *Source*). **Maximum conducted power values are nominal** (per-chain power aggregated across chains) and must be confirmed for the deployment's regulatory domain. AP-603 and AP-617 use sibling profiles. AP-605 uses estimated gains. All three are marked **unverified**.

Every parameter can be edited per project (AP Library tab → saved in `project.ap_overrides`) or per organisation (`PUT /api/library/ap-models/{id}`), and vendor antenna pattern files (`.msi`/`.pln`) can be imported to replace the default patterns.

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

## Cisco Catalyst, TP-Link Omada and Ubiquiti UniFi

Each model links to its manufacturer specifications. Values below follow the order of the bands shown. Power is a nominal planning input. Check the exact hardware revision, country, channel, power supply and mounting before deployment. The U6-Mesh profile assumes pole mounting outdoors. Other profiles in this table assume ceiling mounting indoors.

**Wi-Fi 7** models enable EHT rates for compatible clients. The U7-Lite has two bands. The other Wi-Fi 7 models below support 320 MHz on 6 GHz. See [rates, multi-link estimates and measured pattern coverage](RF_VALIDATION.md).

| Manufacturer | Model and source | Hardware | Bands (GHz) | Peak gain (dBi) | Nominal max Tx (dBm) |
|---|---|---|---|---|---|
| Cisco Catalyst | [CW9162I](https://www.cisco.com/c/en/us/products/collateral/wireless/catalyst-9100ax-access-points/cat-9162-series-access-points-ds.html) | Wi-Fi 6E | 2.4 / 5 / 6 | 4 / 5 / 5 | 20 / 20 / 20 |
| Cisco Catalyst | [CW9164I](https://www.cisco.com/c/en/us/products/collateral/wireless/catalyst-9164-series-access-points/catalyst-9164-series-access-points-ds.html) | Wi-Fi 6E | 2.4 / 5 / 6 | 3 / 5 / 4 | 23 / 23 / 23 |
| Cisco Catalyst | [CW9166I](https://www.cisco.com/c/en/us/products/collateral/wireless/catalyst-9166-series-access-points/catalyst-9166-series-access-points-ds.html) | Wi-Fi 6E | 2.4 / 5 / 6 | 3 / 5 / 4 | 23 / 23 / 23 |
| TP-Link Omada | [EAP610](https://www.omadanetworks.com/us/business-networking/omada-wifi-ceiling-mount/eap610/) | Wi-Fi 6 | 2.4 / 5 | 4 / 5 | 25 / 25 |
| TP-Link Omada | [EAP650](https://www.omadanetworks.com/us/business-networking/omada-wifi-ceiling-mount/eap650/) | Wi-Fi 6 | 2.4 / 5 | 4 / 5 | 26 / 25 |
| TP-Link Omada | [EAP653](https://www.omadanetworks.com/us/business-networking/omada-wifi-ceiling-mount/eap653/) | Wi-Fi 6 | 2.4 / 5 | 4 / 5 | 25 / 25 |
| TP-Link Omada | [EAP670](https://www.omadanetworks.com/us/business-networking/omada-wifi-ceiling-mount/eap670/) | Wi-Fi 6 | 2.4 / 5 | 4 / 5.5 | 25 / 28 |
| TP-Link Omada | [EAP773](https://www.omadanetworks.com/us/business-networking/omada-wifi-ceiling-mount/eap773/) | Wi-Fi 7 | 2.4 / 5 / 6 | 4 / 5 / 5 | 25 / 25 / 23 |
| TP-Link Omada | [EAP783](https://www.omadanetworks.com/us/business-networking/omada-wifi-ceiling-mount/eap783/) | Wi-Fi 7 | 2.4 / 5 / 6 | 4 / 5.5 / 5 | 28 / 28 / 28 |
| Ubiquiti UniFi | [U6-Plus](https://techspecs.ui.com/unifi/wifi/u6-plus) | Wi-Fi 6 | 2.4 / 5 | 3 / 5.4 | 26 / 26 |
| Ubiquiti UniFi | [U6-Pro](https://techspecs.ui.com/unifi/wifi/u6-pro) | Wi-Fi 6 | 2.4 / 5 | 4 / 6 | 22 / 26 |
| Ubiquiti UniFi | [U6-Mesh](https://techspecs.ui.com/unifi/wifi/u6-mesh) | Wi-Fi 6 | 2.4 / 5 | 3 / 5 | 22 / 26 |
| Ubiquiti UniFi | [U6-Enterprise](https://techspecs.ui.com/unifi/wifi/u6-enterprise) | Wi-Fi 6E | 2.4 / 5 / 6 | 3.2 / 5.3 / 6 | 22 / 26 / 26 |
| Ubiquiti UniFi | [U7-Lite](https://techspecs.ui.com/unifi/wifi/u7-lite) | Wi-Fi 7 | 2.4 / 5 | 4 / 5 | 23 / 24 |
| Ubiquiti UniFi | [U7-Pro](https://techspecs.ui.com/unifi/wifi/u7-pro) | Wi-Fi 7 | 2.4 / 5 / 6 | 4 / 6 / 5.8 | 23 / 26 / 23 |
| Ubiquiti UniFi | [U7-Pro-Max](https://techspecs.ui.com/unifi/wifi/u7-pro-max) | Wi-Fi 7 | 2.4 / 5 / 6 | 4 / 6 / 5.9 | 23 / 29 / 23 |
| Ubiquiti UniFi | [U7-Pro-XG](https://techspecs.ui.com/unifi/wifi/u7-pro-xg) | Wi-Fi 7 | 2.4 / 5 / 6 | 4 / 5 / 6 | 23 / 26 / 24 |

## Antenna pattern classes

These are the fallbacks. [Sampled hemisphere data](RF_VALIDATION.md) take priority on supported UniFi models. A project pattern import takes priority over both.

| Class | Used by | Shape |
|---|---|---|
| `downtilt_omni` | AP-503/505/515/603/615/617/635/655 and new indoor profiles | Near-omni azimuth (±1.5–2 dB 4-lobe ripple); elevation peak 30° below the horizon, ~5 dB down at nadir, strong back-lobe attenuation above the ceiling |
| `wallplate` | AP-505H, AP-605 | Front hemisphere with up to 10 dB front-to-back ratio, elevation peak 10° below the horizon |
| `dipole` | AP-504, AP-518 (external RP-SMA antennas) | Omni azimuth, elevation peak at the horizon (60° beamwidth, 15 dB sidelobe floor) – change the gain to match the antennas actually fitted |
| `outdoor_omni` | AP-675, U6-Mesh | Omni azimuth, narrow elevation beam (≈ 28°) for pole mounting |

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
| Wi-Fi 7 laptop (STR) | be | 2.4/5/6 | 2 | 320 | 2.4:18, 5:17, 6:15 | 0.0 | 7.0 | -73 / 8 dB | ✓/✓/✓ |
| Student Laptop (Intel AX211) | ax | 2.4/5/6 | 2 | 160 | 2.4:18, 5:17, 6:15 | 0.0 | 6.0 | -73 / 8 dB | ✓/✓/✓ |
| Mobile Device (iPhone 16 Pro class) | ax | 2.4/5/6 | 2 | 160 | 2.4:16, 5:15, 6:13 | -2.0 | 7.0 | -70 / 8 dB | ✓/✓/✓ |
| Tablet (iPad Pro class) | ax | 2.4/5/6 | 2 | 160 | 2.4:17, 5:16, 6:14 | -1.0 | 6.5 | -70 / 8 dB | ✓/✓/✓ |
| IoT Device (1x1 2.4 GHz) | n | 2.4 | 1 | 20 | 2.4:14 | -3.0 | 9.0 | -80 / 10 dB | –/–/– |
| VoWLAN Handset (1x1, 2.4/5 GHz) | ac | 2.4/5 | 1 | 20 | 2.4:15, 5:14 | -2.0 | 7.0 | -67 / 6 dB | ✓/✓/✓ |
| Legacy Laptop (Wi-Fi 5, 2x2) | ac | 2.4/5 | 2 | 80 | 2.4:17, 5:16 | 0.0 | 7.0 | -75 / 10 dB | ✓/–/– |
| Custom Client | ax | 2.4/5/6 | 2 | 80 | 2.4:15, 5:15, 6:15 | 0.0 | 7.0 | -72 / 8 dB | ✓/✓/✓ |
