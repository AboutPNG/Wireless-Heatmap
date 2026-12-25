# RF engine & algorithms

Two implementations of the same model, kept in lock-step:

| | Python (`backend/app/rf`, `backend/app/sim`, `backend/app/optimize`) | TypeScript (`frontend/src/engine`) |
|---|---|---|
| Role | Authoritative engine: API, optimisers, reports | Interactive engine: live heatmaps in Web Workers |
| Style | NumPy-vectorised over grid points | Typed arrays, per-point loops, per-radio grid cache |
| Parity | `backend/scripts/make_parity_fixture.py` writes reference RSSI for 45 radio/model/fidelity cases × 70 points | `src/engine/parity.test.ts` must match within **0.05 dB** (currently passes for all four models, all bands, multi-floor, obstacles, reflections and diffraction) |

All geometry is metres, floor-local, origin top-left, +y down. A floor's world position adds `offset_x_m/offset_y_m`; height is `elevation_m + height above floor`.

## 1. Received power

For a radio *r* and receiver point *p* (reference receiver, 0 dBi, height `rx_height_m`, default 1.0 m):

```
P(p) = Ptx_eff + G_ap(az, el) − L_dist(d3) − L_walls − L_volumes − L_floors      (direct path)
```

* **Ptx_eff** = min(configured Tx, model max conducted, regulatory EIRP cap − peak gain).
  EIRP caps: US 2.4 GHz 36 dBm; 5 GHz UNII-1/3 36 dBm, DFS 30 dBm; 6 GHz LPI = min(5 dBm/MHz + 10·log10(BW), 30). ETSI: 20 / 23 / 30 dBm; 6 GHz LPI 10 dBm/MHz capped at 23 dBm.
* **Antenna gain** uses bilinear interpolation of sampled hemisphere loss where available. See [antenna data and survey correction](RF_VALIDATION.md). The fallback is `G = G_peak − min(H[az] + V[el], 40)` with separable 360-sample azimuth and 181-sample elevation attenuation patterns (linear interpolation). `az` is measured clockwise from the AP's azimuth; `el` = atan2(z_rx − z_ap, d2) + downtilt (−90 = nadir).
* **Distance term** (d3 clamped ≥ 1 m, f = centre frequency of the bonded block):
  * `hybrid`, `log_distance` — dual-slope: `FSPL(1 m) + 10·n1·log10(d)` up to the breakpoint, then `+ 10·n2·log10(d/bp)`. Environment presets (office, education, healthcare, open office, high density, residential, outdoor, free space) set n1/n2/bp; walls are explicit so exponents describe clutter only.
  * `cost231` — COST-231 multi-wall model: free space + Σ walls + non-linear floor term.
  * `itu` — ITU-R P.1238: `20·log10 f + N·log10 d + Lf(n) − 28`, walls not traced (site-general).
* **Walls**: every wall segment crossed by the 2-D projection of the ray whose height range contains the ray height at the crossing (`z(t) = z_ap + t·(z_rx − z_ap)`) adds its per-band loss (sum of all layers for multi-layer walls). Partial-height walls (cubicles, half walls) therefore only attenuate rays passing through them. With *angle-dependent loss* on, loss is scaled by `0.5 + 0.5·min(1/max(cos θ, 0.2), 3)` (interface + path-length-in-material), i.e. up to 2× at grazing incidence.
* **Obstacles**: polygons in `edges` mode attenuate at each crossed edge (elevator shafts, server rooms). `volume` mode (shelving, crowds) applies dB/m × length of the ray inside the polygon (exact interval computation from sorted edge crossings).
* **Floors**: each slab crossed between source and receiver floors adds its material loss unless the ray crosses the slab plane inside an *opening* polygon (atrium / stairwell). n crossings combine with the COST-231 non-linear rule `mean(L) · n^((n+2)/(n+1) − 0.46)` (sum for `log_distance`, `Lf(n)` for ITU).

### Ray-tracing approximation (`hybrid`, full fidelity, same floor)

* **Diffraction (dominant path)** — corners are the unique wall/obstacle end points. For points whose direct path has ≥ 6 dB of wall loss, candidate paths AP → corner → point use corners visible from the AP (≤ 3 dB obstruction), nearest `max_corners` first. Loss = distance term over the unfolded length + walls on the second leg + `min(6 + 0.18·α, 25)` dB, α = turning angle. `P_dom = max(P_direct, P_diffracted)`.
* **Reflections (image method)** — the `max_reflectors` best reflectors (score = reflection loss + 20·log10(distance + 1), materials with reflection loss ≤ 10 dB) mirror the AP; valid first-order paths add `Ptx + G − L_dist(unfolded) − reflection loss − walls on both legs`.
* **Multipath**: `P = 10·log10(10^(P_dom/10) + Σ 10^(P_refl/10))` (incoherent power sum).
* **Fidelity**: `fast` = direct path only (used while dragging and inside the optimisers); `full` = hybrid. During a drag only the moving AP is recomputed; every other radio reuses its cached full-fidelity grid.

## 2. Per-point metrics (per band)

Given all radios within `floor_bleed_floors` floors:

| Metric | Definition |
|---|---|
| RSSI | strongest radio (serving) |
| Noise floor | `noise20[band] + 10·log10(width/20)` of the serving channel (defaults −92/−95/−95 dBm) |
| SNR | RSSI − noise floor |
| SINR | RSSI − 10·log10(N + duty · Σ_j P_j · overlap_j→serving) |
| Channel overlap | fraction of a transmitter's in-band power falling in the receiver channel, integrating the 802.11 OFDM spectral mask (0 dBr to ±(BW/2−1), −20 dBr at BW/2+1, −28 at BW, −40 at 1.5·BW) |
| CCI | count of other radios with the same primary channel heard ≥ CCA (−82 dBm) |
| ACI | radios with partial spectral overlap (different primary) whose overlapped power ≥ CCA |
| MCS / PHY rate | Select the highest allowed MCS at the predicted SINR. EHT supports MCS 12 and 13 and up to 320 MHz. [Rate assumptions and STR behaviour](RF_VALIDATION.md) |
| Secondary / roaming overlap | second-strongest distinct AP |
| Coverage count | APs ≥ target RSSI (≥ 4 flagged as over-coverage) |
| Requirement failures | bit flags: RSSI, SNR, secondary, CCI, data rate vs the design profile |
| Sticky-client zone | second-best AP between the client roam trigger (−75) and target − 3 dB while the best AP meets the target and is ≥ 10 dB stronger |
| Floor bleed | strongest radio on another floor |
| Retry probability | `1 − (1 − PER)(1 − P_coll)`, PER = ½·erfc((SINR − SNR_req + 2)/(3√2)), `P_coll = 1 − 0.97^(2·CCI + 0.1·active clients)` |
| Packet loss | retry^(retry limit + 1) |

Design profiles: General Data −67 dBm / 20 dB, Voice −65 dBm / 20 dB with −67 dBm secondary, Video −62 dBm / 25 dB, High Density −60 dBm / 25 dB with −67 dBm secondary. All thresholds are editable per project.

## 3. Capacity planning

For each room: clients = people × devices/person, split by the client mix and spread uniformly over the room's grid cells. Per cell and client type:

1. **Band steering** (ClientMatch-like): 6 GHz if supported and ≥ −70 dBm, else 5 GHz if ≥ −75 dBm, else 2.4 GHz, else the strongest supported band.
2. **Link**: serving radio's SINR adjusted for client antenna gain and noise figure; width = min(radio, client); streams = min(radio, client); client PHY standard.
3. **Airtime** per radio = Σ active clients × demand / (PHY × MAC efficiency) + beacon overhead (3 %/SSID at 2.4 GHz, 0.5 %/SSID at 5/6 GHz).
4. **Contention**: utilisation of radio *i* adds the airtime of every co-channel radio *j* weighted by the fraction of *i*'s cell where *j* is heard above CCA.
5. Outputs: per-radio clients, utilisation, delivered throughput (demand × min(1, 1/U)), experience (< 50 % Excellent, < 70 % Good, < 85 % Fair, else Poor); per-room served %, average PHY, grade. Capacity heatmaps: utilisation of the serving radio, clients on the serving radio, available throughput `PHY × eff × (1 − U)`, retries with load.

## 4. Simulated clients

Each virtual client (laptop AX211, phone, tablet, 1×1 IoT, VoWLAN handset, Wi-Fi 5 laptop, custom) is evaluated at its location with its own radio: band choice, serving AP, RSSI/SNR/SINR including antenna gain & noise figure, MCS and PHY rate, retry and loss, roaming candidates (within 10 dB of best and ≥ −80 dBm), uplink RSSI at the AP (`RSSI − Ptx_AP + Ptx_client`) and AP/client power imbalance. The Wi-Fi 7 STR profile supports a separate dual-link estimate. The [12,000-client test](stress/README.md) evaluates clients and capacity by floor.

## 5. Roaming analyser

The client walks a polyline sampled every 0.5 m with exact (non-gridded) RSSI from every supported-band radio:

* client-driven roam when the current AP < roam trigger and a candidate ≥ current + roam delta;
* 802.11v / ClientMatch steering when the current AP < the network steer threshold and a candidate is ≥ 10 dB better;
* scan time: 802.11k neighbour-report channels × 20 ms (DFS 110 ms) versus a full scan;
* hand-off: re-association 5 ms + authentication — open 2 ms, PSK/SAE 12 ms (8 ms with FT), 802.1X with 802.11r 10 ms, OKC 25 ms, full EAP 4 × RADIUS RTT + 80 ms.

Each path is simulated with no fast-roaming features, each feature alone and all features; *effectiveness* is the % improvement in scan time (11k), hand-off time (11r) and sticky distance below requirement (11v). Ping-pong roams (A→B→A within 5 m) are flagged; "voice ready" means every hand-off ≤ 50 ms and < 5 % of the path below requirement.

## 6. Automatic AP placement

**Area to cover**: the union of *include* (coverage) zones when any are drawn; otherwise the *building footprint* – raster cells (0.5 m, coarser on very large plans) with a wall on all four sides, which drops the empty margins and notches of a floor plan – plus rooms. *Exclude* zones are always removed. *No-AP* zones never receive APs and, by default, are also removed from the coverage target (option: still require coverage there, e.g. stairwells). The same footprint is used for heatmap dimming and coverage statistics in both engines.

1. Candidate sites: lattice inside the area to cover (spacing 2.5–3 m, enlarged on big floors) plus room centroids; excluded inside exclusion/no-AP zones and obstacles and within 0.4 m of walls.
2. Signal matrix `R[c, g]` for every candidate and evaluation point (fast fidelity, threaded).
3. **AP count optimisation** solved with HiGHS (`scipy.optimize.milp`):
   `min Σ cost_c x_c` s.t. `Σ_c A[g,c] x_c ≥ k_g y_g`, `Σ w_g y_g ≥ goal · Σ w_g`, binary x, y, where `A = R ≥ target`, k = 1 (2 for voice / high density). Evaluation points with identical coverage signatures are merged (weights `w_g`), shrinking the model by 1–2 orders of magnitude. Room centroids get a small cost discount in capacity / HD modes. A greedy solution is computed first. HiGHS uses a 3% relative gap tolerance and runs only if there is room for improvement and the merged matrix has at most one million entries. A smaller ILP solution must meet the coverage goal to replace the greedy result. Candidate and receiver sampling, time limits and local refinement mean the final plan has no global minimum guarantee.
4. **Local search**: drop redundant APs, then move APs to neighbouring candidates while the objective `coverage − 0.15 · oversaturation + 0.05 · secondary` improves.
5. Voice checks that each dual-covered point also has a primary above the target. It adds sites to address primary gaps. Capacity and high-density modes add sites near busy rooms, re-planning channels and checking airtime (60% capacity, 50% HD) for up to 12 iterations within the search budget.
6. Channels are assigned to the result automatically.

Modes: Coverage (18 dBm), Capacity (15 dBm), High Density (12 dBm, −60 dBm, k = 2), Voice (15 dBm, −65 dBm primary, −67 dBm secondary with k = 2).

## 7. Channel planning

1. **Interference graph** over all access radios of a band on all floors: `W[i, j]` = area (m²) where *i* serves and *j* is heard ≥ CCA, plus the reverse.
2. **Candidate blocks** per width for the regulatory domain: 2.4 GHz 1/6/11 (1/5/9/13 for ETSI); 5 GHz with DFS on/off, weather-radar 120–128 excluded by default, optional UNII-4; 6 GHz primaries on preferred scanning channels (PSC). Each radio's width is capped at its model's maximum.
3. **Assignment**: DSATUR-style greedy (heaviest radios first) then simulated annealing and a greedy polish minimising `Σ W[i,j] · overlap(block_i, block_j) + DFS penalty` (overlap = spectral overlap, halved for different primaries because secondary-channel CCA is −62 dBm). The DFS penalty is small normally and large in voice designs, so DFS is only used when it lowers contention.
4. **Auto width**: each width is scored `Σ gain(W) · (1 − 0.7 · contention_i)` with gain 1/2/4/8/16 × 0.85^log2(W/20) (SNR loss per doubling); the best score wins (high density is limited to ≤ 40 MHz).
5. **2.4 GHz radio reduction**: when average co-channel APs exceed 1, radios with the least unique coverage are disabled greedily while ≥ 95 % of every floor keeps −70 dBm.
6. Output: assignments with before/after, per-radio contention %, remaining CCI/ACI conflicts, DFS count.

## 8. Transmit power planning

RSSI scales 1:1 with Tx power, so radio grids are computed once and powers are offsets. Radios are stepped down 1 dB at a time (highest first) while every floor keeps the coverage goal and, for voice/HD, the secondary-coverage goal. Optionally 2.4 GHz is set 6 dB below 5 GHz.

## 9. Multi-floor and mesh

* **Bleed-through** per floor: % area where other-floor APs exceed the target and the CCA threshold, % area whose best server is on another floor, and the worst offending radios.
* **Mesh**: AP-to-AP link budgets (both antenna gains, receiver at mounting height), MCS/PHY per link, and widest-bottleneck path from each mesh point to a portal (throughput ÷ hop count for single-radio backhaul).

## 10. Known limitations

* Sampled chamber data cover selected models, angles and frequencies. See [pattern provenance](RF_VALIDATION.md) before applying a model to an installation.
* Reflections are first-order and diffraction is single-corner; there is no full 3-D ray launching.
* Wall auto-detection finds axis-aligned straight walls; diagonal and curved walls must be traced.
* Predictions must be validated with a post-installation survey; the reports state this.
