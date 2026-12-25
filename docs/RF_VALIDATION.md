# RF modelling and field validation in Arktic

## Wi-Fi 7

The 802.11be planner covers the UniFi U7-Lite, U7-Pro, U7-Pro-Max and U7-Pro-XG and the Omada EAP773 and EAP783. Use the AP inspector to select a width within the model and band limits. The U7-Lite has no 6 GHz radio. The reference heatmap assumes two spatial streams and supports an HE comparison in Settings. The point inspector can use the Wi-Fi 7 STR laptop profile. Legacy APs and clients constrain the negotiated link.

- **PHY rates** use 234, 468, 980, 1,960 or 3,920 data subcarriers for 20 through 320 MHz, a 12.8 µs symbol and a 0.8 µs guard interval. MCS 12 and 13 use 4096-QAM at coding rates 3/4 and 5/6. A two-stream 320 MHz link at MCS 13 predicts about 5.76 Gbps PHY. The 38 and 41 dB SINR thresholds are planning assumptions. Device sensitivity and implementation vary. See the [H3C Wi-Fi 7 technical white paper](https://www.h3c.com/en/Support/Resource_Center/EN/Home/Public/00-Public/Technical_Documents/Technology_Literature/Technology_White_Papers/Wi_Fi_7_Technology_WP-13338/?CHID=904549).
- **320 MHz** uses both [6 GHz channel families](https://arubanetworking.hpe.com/techdocs/aos/wifi-design-deploy/generations/wifi7/feature-benefit/). Centres are 31, 63, 95, 127, 159 and 191 where the regional channel list allows the full block. To resolve overlapping channel choices, Arktic assigns a primary in the lower 160 MHz of each block to its centre. The last block also accepts the upper half. Verify the configured regulatory domain and equipment limits for the installation.
- **Multi-link potential** sums the 5 and 6 GHz PHY rates where the same Wi-Fi 7 AP wins both bands and both links work. Zero indicates this pairing is unavailable. This assumes simultaneous transmit and receive (STR) capability and both links enabled. [Cisco's throughput guidance](https://www.cisco.com/c/en/us/support/docs/wireless-mobility/wireless-lan-wlan/212892-802-11ac-wireless-throughput-testing-and.html) explains practical constraints. Capacity and virtual clients use one serving band per client. The model omits packet scheduling, EMLSR, puncturing and multi-RU allocation.

## Measured antenna data

The source for the 19 sampled responses is [Ubiquiti's chamber measurement plots](https://help.ui.com/hc/en-us/articles/115005212927-AP-Antenna-Radiation-Patterns). The [plot manifest](../backend/app/library/plot_sources.json) links each model and band to its source. These are approximations digitised from colour charts. The simulated antenna files on the vendor page were excluded.

| Models | Sampled bands |
| --- | --- |
| U6-Plus, U6-Pro, U6-Mesh, U6-Enterprise, U7-Lite | 2.4 and 5 GHz |
| U7-Pro, U7-Pro-Max, U7-Pro-XG | 2.4, 5 and 6 GHz |

The [sampler](../backend/scripts/sample_patterns.py) uses the colour scale from each 642 × 513 plot, masks axes and grid lines, and takes the median of the nearest 21 valid pixels every 5° in azimuth and angle from nadir. Neighbouring samples estimate the centre and horizon. Each [table](../backend/app/library/hemispheres.json) stores attenuation relative to its 99th-percentile gain. One frequency represents each band. Run the sampler against a directory of original plots named by manifest key plus `.png`, then rebuild the shared library from `backend` with `python -m scripts.build_library`.

The browser and backend interpolate between angular samples and scale to the profile peak gain. Above the measured hemisphere the response blends into a modelled back lobe over 15°. Other model and band combinations use parametric patterns. Importing a Planet/MSI file in AP Library replaces the pattern for the selected band. Check orientation, mounting surface and cable loss on site.

## Survey workflow

1. Confirm scale, floor heights, wall materials, AP position, orientation, transmit power and channel. Match the receiver height to the survey. Select the floor, band and **Survey**.
2. Click a map location, choose the transmitting radio and enter measured RSSI in dBm. Alternatively use **Import CSV** for the current floor and band. Export a sample first to check the radio ID and slot. Coordinates are metres from the top left with y increasing downward. An unambiguous AP name also works.
3. Sample at least three distinct locations. Spread measurements across distances and obstructions. Compare the original and held-out root mean square error (RMSE) with **Preview calibration**. Lower is better. Investigate inconsistent inputs if validation error rises.
4. **Apply to project** replaces the correction for that band on every floor. Validate again in other rooms and on other floors. Reset or refit after changes to the building, APs or radio settings.

Example CSV using illustrative values for an AP named AP-101 on slot 1

```csv
ap_id,slot,x_m,y_m,rssi_dbm
AP-101,1,3,4,-46
AP-101,1,10,12,-55
AP-101,1,17,3,-62
```

Repeat readings at the same location and radio are combined by median. The fit compares up to 1,000 pairs to uncalibrated predictions. With at least six pairs spanning half a decade of distance it fits a Huber-weighted slope and offset. Otherwise it uses the median residual. The correction added after multipath combination is `offset_db + slope_db × log10(max(distance_m, 1) / 10)` using 3D distance. The slope is limited to ±10 dB per decade and the offset and resulting correction to ±15 dB. Up to five validation folds group all observations from one location together.

The [browser regression](../frontend/tools/smoke.mjs) uses nine synthetic readings shifted by −4 dB. It checks fitting, applying, reloading and resetting. This controlled test establishes the workflow. Site accuracy requires independent field measurements.

![Calibration preview using controlled data](screenshots/survey.png)
