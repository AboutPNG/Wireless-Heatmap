"""Report generation: PDF (ReportLab), Word (python-docx) and Excel (openpyxl).

All three formats are produced from one ``ReportData`` structure so their
content stays consistent.
"""
from __future__ import annotations

import io
from collections import Counter
from dataclasses import dataclass, field
from datetime import date
from xml.sax.saxutils import escape as xml_escape

from ..rf import channels as chn
from ..sim.analysis import analyze_project, ap_inventory
from ..sim.multifloor import bleed_through
from ..sim.roaming import roaming_analysis
from ..sim.simulation import SimContext
from .render import metric_def, render_heatmap, render_legend

BAND_LABEL = {"2.4": "2.4 GHz", "5": "5 GHz", "6": "6 GHz"}
DEFAULT_METRICS = ["rssi", "snr", "data_rate", "cci", "capacity"]


@dataclass
class Figure:
    title: str
    png: bytes
    legend: bytes
    stats: dict
    floor: str
    band: str
    metric: str


@dataclass
class ReportData:
    project: object
    options: dict
    analysis: dict
    inventory: list
    figures: list[Figure] = field(default_factory=list)
    roaming: list = field(default_factory=list)
    bleed: list = field(default_factory=list)
    channel_tables: dict = field(default_factory=dict)


def build_report_data(project, options: dict, floor_images: dict[str, bytes]) -> ReportData:
    ctx = SimContext(project, fidelity=options.get("fidelity", "full"))
    res = options.get("resolution_m") or max(project.settings.grid_resolution_m, 0.5)
    bands = [b for b in options.get("bands", ["5", "6", "2.4"])]
    metrics = DEFAULT_METRICS if options.get("metrics") is None else options["metrics"]
    analysis = analyze_project(ctx, bands=tuple(bands), res=res)
    data = ReportData(project, options, analysis, ap_inventory(ctx))
    legend_cache: dict[str, bytes] = {}

    def _legend(mtr: str) -> bytes:
        if mtr not in legend_cache:
            legend_cache[mtr] = render_legend(mtr)
        return legend_cache[mtr]

    for f in ctx.scene.floors_sorted:
        for b in bands:
            sim = ctx.floor_sim(f.id, b, res)
            if not sim.sources:
                continue
            stats = sim.stats()
            for mtr in metrics:
                png = render_heatmap(sim, mtr, floor_images.get(f.id), materials=ctx.lib.materials)
                data.figures.append(Figure(f"{f.name} — {BAND_LABEL[b]} — {metric_def(mtr)['label']}", png,
                                           _legend(mtr), stats, f.name, b, mtr))
            if options.get("include_requirements", True):
                png = render_heatmap(sim, "requirements", floor_images.get(f.id), materials=ctx.lib.materials)
                data.figures.append(Figure(f"{f.name} — {BAND_LABEL[b]} — Requirement failures", png,
                                           _legend("requirements"), stats, f.name, b, "requirements"))
        if options.get("include_roaming", True):
            for p in f.paths:
                if len(p.points) >= 2:
                    r = roaming_analysis(ctx, f.id, p.points, p.client_type_id)
                    if "error" not in r:
                        data.roaming.append({"floor": f.name, "path": p.name, "client": p.client_type_id, **r})
    if len(project.floors) > 1:
        data.bleed = bleed_through(ctx, "5")
    for b in bands:
        rows = []
        for f in ctx.scene.floors_sorted:
            for ap in f.aps:
                for r in ap.radios:
                    if r.band == b:
                        rows.append([f.name, ap.name, ap.model_id, r.channel, r.width,
                                     "Yes" if chn.is_dfs(project.regulatory_domain, b, r.channel, r.width) else "No",
                                     r.tx_power_dbm, "On" if r.enabled else "Off"])
        if rows:
            data.channel_tables[b] = rows
    return data


# ---------------------------------------------------------------------- shared tables
def kpi_rows(a: dict) -> list[list[str]]:
    k = a["kpis"]
    return [
        ["Coverage score (requirements met)", f"{k['coverage_score']} %"],
        ["Coverage at target RSSI", f"{k['coverage_pct']} %"],
        ["Capacity score", f"{k['capacity_score']} / 100"],
        ["Access points", str(k["ap_count"])],
        ["Uncovered area", f"{k['uncovered_pct']} %"],
        ["Average RSSI", f"{k['avg_rssi']} dBm"],
        ["Average SNR", f"{k['avg_snr']} dB"],
        ["Avg. available throughput", f"{k['avg_capacity_mbps']} Mbps"],
        ["Predicted aggregate throughput", f"{k['predicted_throughput_mbps']} Mbps"],
        ["Planned clients", str(k["clients"])],
        ["Design area", f"{k['area_m2']} m²"],
        ["Design band", BAND_LABEL.get(a["design_band"], a["design_band"])],
    ]


def requirement_rows(req: dict) -> list[list[str]]:
    return [["Minimum primary RSSI", f"{req['min_rssi']} dBm"], ["Minimum SNR", f"{req['min_snr']} dB"],
            ["Secondary coverage", f"{req['secondary_rssi']} dBm" if req.get("secondary_rssi") is not None else "—"],
            ["Max co-channel APs", str(req.get("max_cci"))], ["Minimum data rate", f"{req.get('min_rate_mbps')} Mbps"],
            ["Coverage goal", f"{req.get('coverage_goal_pct')} % of area"]]


def assumptions_rows(project) -> list[list[str]]:
    s = project.settings
    calibration = [f"{b} GHz {fit.offset_db:+.1f} dB at 10 m, {fit.slope_db:+.1f} dB/decade ({fit.count} points)"
                   for b, fit in s.calibration.items()]
    return [["RF calibration", ", ".join(calibration) or "None"],
            ["Reference PHY", f"802.11{s.reference_phy}, 2 streams"],
            ["Propagation model", s.model], ["Environment", s.environment],
            ["Reflections / diffraction", f"{'on' if s.reflections else 'off'} / {'on' if s.diffraction else 'off'}"],
            ["Client height", f"{s.rx_height_m} m"], ["Grid resolution", f"{s.grid_resolution_m} m"],
            ["Noise floor (20 MHz)", ", ".join(f"{b}: {v} dBm" for b, v in s.noise_floor_20mhz.items())],
            ["CCA threshold", f"{s.cca_threshold_dbm} dBm"], ["Regulatory domain", project.regulatory_domain],
            ["SSIDs", str(project.wlan.ssid_count)], ["Security", project.wlan.security],
            ["802.11k / r / v", f"{project.wlan.dot11k} / {project.wlan.dot11r} / {project.wlan.dot11v}"]]


def inventory_rows(inv: list) -> list[list]:
    out = []
    for a in inv:
        radios = "; ".join(f"{r['band']}G ch{r['channel']}/{r['width']} {r['tx_power_dbm']}dBm"
                           + ("" if r["enabled"] else " (off)") for r in a["radios"])
        out.append([a["name"], a["model_id"], a["floor"], f"{a['x_m']:.1f}, {a['y_m']:.1f}", a["mount_height_m"], radios])
    return out


def bom_rows(inv: list) -> list[list]:
    c = Counter(a["model_id"] for a in inv)
    return [[mid, n] for mid, n in sorted(c.items())]


METHODOLOGY = (
    "Predictions use a hybrid indoor propagation model: dual-slope log-distance path loss for clutter, explicit "
    "per-band material attenuation for every traced wall (with incidence-angle dependence and partial-height walls), "
    "COST-231 non-linear floor loss with atrium openings, first-order specular reflections (image method) and corner "
    "diffraction (dominant-path model), combined as an incoherent power sum. AP antenna gain is applied from 3-D "
    "patterns. Data rates follow 802.11ax MCS thresholds derived from the standard's minimum receiver sensitivity. "
    "Predictive designs must be validated with a post-installation survey; construction details not captured in the "
    "drawings (ducting, furniture, people, low-E coatings) can change results materially.")


# ---------------------------------------------------------------------- PDF
def to_pdf(d: ReportData) -> bytes:
    from reportlab.lib import colors
    from reportlab.lib.pagesizes import A4, landscape
    from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
    from reportlab.lib.units import mm
    from reportlab.platypus import (Image, KeepTogether, PageBreak, Paragraph, SimpleDocTemplate, Spacer, Table,
                                    TableStyle)

    p = d.project
    buf = io.BytesIO()
    page = landscape(A4)
    doc = SimpleDocTemplate(buf, pagesize=page, leftMargin=14 * mm, rightMargin=14 * mm, topMargin=16 * mm,
                            bottomMargin=14 * mm, title=f"{p.name} – Arktic Design Report",
                            author=d.options.get("author", ""))
    ss = getSampleStyleSheet()
    h1, h2, body = ss["Heading1"], ss["Heading2"], ss["BodyText"]
    small = ParagraphStyle("small", parent=body, fontSize=8, leading=10)
    title = ParagraphStyle("title", parent=h1, fontSize=26, leading=32, spaceAfter=12, textColor=colors.HexColor("#1261be"))
    accent = colors.HexColor("#1f2937")

    def table(rows, header=None, widths=None, font=8):
        data = ([header] if header else []) + [[Paragraph(xml_escape(str(c)), small) for c in r] for r in rows]
        t = Table(data, colWidths=widths, repeatRows=1 if header else 0)
        style = [("GRID", (0, 0), (-1, -1), 0.25, colors.HexColor("#cbd5e1")),
                 ("FONTSIZE", (0, 0), (-1, -1), font), ("VALIGN", (0, 0), (-1, -1), "TOP"),
                 ("ROWBACKGROUNDS", (0, 1 if header else 0), (-1, -1), [colors.white, colors.HexColor("#f8fafc")])]
        if header:
            style += [("BACKGROUND", (0, 0), (-1, 0), accent), ("TEXTCOLOR", (0, 0), (-1, 0), colors.white)]
        t.setStyle(TableStyle(style))
        return t

    def footer(canvas, doc_):
        canvas.saveState()
        canvas.setFont("Helvetica", 8)
        canvas.setFillColor(colors.grey)
        canvas.drawString(14 * mm, 8 * mm, f"{p.name} — Predictive Wi-Fi design — {date.today().isoformat()}")
        canvas.drawRightString(page[0] - 14 * mm, 8 * mm, f"Page {doc_.page}")
        canvas.restoreState()

    a = d.analysis
    esc = xml_escape
    story = [Spacer(1, 30 * mm), Paragraph("Arktic | Predictive Wi-Fi Design", title),
             Paragraph(f"<b>{esc(p.name)}</b>", h2),
             Paragraph(f"Customer: {esc(p.customer.name or '—')} &nbsp;&nbsp; Site: {esc(p.customer.site or '—')}", body),
             Paragraph(f"Design profile: {esc(str(a['requirements'].get('name', p.design_profile)))} &nbsp;&nbsp; "
                       f"Regulatory domain: {esc(p.regulatory_domain)} &nbsp;&nbsp; Date: {date.today().isoformat()}", body),
             Paragraph(f"Prepared by: {esc(str(d.options.get('author') or '—'))}", body),
             Spacer(1, 10 * mm), table(kpi_rows(a), ["Key metric", "Value"], [90 * mm, 50 * mm]), PageBreak()]

    story += [Paragraph("1. Executive summary", h1)]
    k = a["kpis"]
    story.append(Paragraph(
        f"The design uses <b>{k['ap_count']}</b> access points across {len(p.floors)} floor(s) "
        f"({esc(', '.join(f'{n}× {m}' for m, n in a['models'].items()) or 'none')}). "
        f"{k['coverage_score']}% of the design area meets every requirement of the "
        f"<b>{esc(str(a['requirements'].get('name', p.design_profile)))}</b> profile on the {BAND_LABEL[a['design_band']]} band; "
        f"the capacity score is {k['capacity_score']}/100. The review produced "
        f"{k['findings'].get('high', 0)} high, {k['findings'].get('medium', 0)} medium and "
        f"{k['findings'].get('low', 0)} low priority findings.", body))
    top = [r for r in a["recommendations"] if r["severity"] == "high"][:8]
    if top:
        story += [Spacer(1, 4 * mm), Paragraph("Priority actions", h2),
                  table([[r["title"], r["detail"]] for r in top], ["Finding", "Recommendation"], [80 * mm, 180 * mm])]

    story += [PageBreak(), Paragraph("2. Customer &amp; building information", h1),
              table([["Customer", p.customer.name], ["Contact", p.customer.contact], ["Email", p.customer.email],
                     ["Site", p.customer.site], ["Notes", p.customer.notes]], None, [50 * mm, 200 * mm]),
              Spacer(1, 5 * mm)]
    frows = []
    for f in sorted(p.floors, key=lambda f: f.elevation_m):
        b = next((bb.name for bb in p.buildings if bb.id == f.building_id), f.building_id)
        frows.append([b, f.name, f"{f.elevation_m} m", f"{f.width_m:.1f} × {f.depth_m:.1f} m", len(f.walls), len(f.aps),
                      len(f.rooms)])
    story.append(table(frows, ["Building", "Floor", "Elevation", "Extent", "Walls", "APs", "Rooms"]))
    story += [Spacer(1, 5 * mm), Paragraph("Design requirements", h2),
              table(requirement_rows(a["requirements"]), ["Requirement", "Value"], [80 * mm, 60 * mm]),
              Spacer(1, 4 * mm), Paragraph("Modelling assumptions", h2),
              table(assumptions_rows(p), ["Parameter", "Value"], [80 * mm, 150 * mm])]

    story += [PageBreak(), Paragraph("3. Access point inventory", h1),
              table(bom_rows(d.inventory), ["Model", "Quantity"], [60 * mm, 30 * mm]), Spacer(1, 4 * mm),
              table(inventory_rows(d.inventory), ["Name", "Model", "Floor", "Position (m)", "Height (m)", "Radios"],
                    [28 * mm, 22 * mm, 30 * mm, 28 * mm, 20 * mm, 140 * mm])]

    story += [PageBreak()]
    from PIL import Image as PILImage

    max_w = page[0] - 28 * mm
    max_h = page[1] - 82 * mm  # leaves room for section heading, title, legend and caption
    for k, fig in enumerate(d.figures):
        with PILImage.open(io.BytesIO(fig.png)) as im:
            iw, ih = im.width, im.height
        scale = min(max_w / max(iw, 1), max_h / max(ih, 1))
        st = fig.stats
        caption = (f"Coverage at target: {st.get('coverage_pct')}% · requirements met: {st.get('requirements_pct')}% · "
                   f"avg RSSI {st.get('avg_rssi')} dBm · avg SNR {st.get('avg_snr')} dB · "
                   f"avg co-channel APs {st.get('avg_cci')}")
        head = [Paragraph("4. Predictive heatmaps", h1)] if k == 0 else []
        story.append(KeepTogether(head + [Paragraph(esc(fig.title), h2),
                                   Image(io.BytesIO(fig.png), width=iw * scale, height=ih * scale),
                                   Image(io.BytesIO(fig.legend), width=max_w * 0.8, height=max_w * 0.8 * 44 / 900),
                                   Paragraph(caption, small)]))
        story.append(PageBreak())
    if not d.figures:
        story += [Paragraph("4. Predictive heatmaps", h1), Paragraph("No heatmaps selected.", body), PageBreak()]

    story += [Paragraph("5. Coverage statistics", h1)]
    rows = []
    for fl in a["floors"]:
        for b, st in fl["bands"].items():
            rows.append([fl["floor"], BAND_LABEL[b], st.get("coverage_pct"), st.get("requirements_pct"),
                         st.get("avg_rssi"), st.get("p5_rssi"), st.get("avg_snr"), st.get("avg_data_rate"),
                         st.get("avg_cci"), st.get("secondary_pct"), st.get("overcoverage_pct")])
    story.append(table(rows, ["Floor", "Band", "Cov. %", "Req. met %", "Avg RSSI", "5th pct RSSI", "Avg SNR",
                              "Avg rate Mbps", "Avg CCI", "2nd AP %", "≥4 APs %"]))

    cap = a["capacity"]
    story += [PageBreak(), Paragraph("6. Capacity analysis", h1)]
    if cap["rooms"]:
        story.append(table([[r["name"], r["clients"], r.get("active_clients", ""), r.get("app_profile", ""),
                             r.get("served_pct", ""), r.get("avg_phy_mbps", ""), r.get("grade", "")]
                            for r in cap["rooms"]],
                           ["Room", "Clients", "Active", "Application", "Served %", "Avg PHY Mbps", "Experience"]))
        story.append(Spacer(1, 4 * mm))
    loaded = [r for r in cap["radios"] if r["clients"] > 0] or cap["radios"]
    story.append(table([[r["ap_name"], BAND_LABEL[r["band"]], r["channel"], r["clients"], r["active"],
                         r["demand_mbps"], r["utilization_pct"], r["throughput_mbps"], r["grade"]] for r in loaded[:80]],
                       ["AP", "Band", "Channel", "Clients", "Active", "Demand Mbps", "Utilisation %", "Delivered Mbps",
                        "Experience"]))

    story += [PageBreak(), Paragraph("7. Channel plan", h1)]
    for b, rows in d.channel_tables.items():
        dist = Counter((r[3], r[4]) for r in rows)
        story += [Paragraph(BAND_LABEL[b], h2),
                  Paragraph("Channel reuse: " + ", ".join(f"ch {c}/{w} MHz × {n}" for (c, w), n in sorted(dist.items())), small),
                  table(rows, ["Floor", "AP", "Model", "Channel", "Width", "DFS", "Tx dBm", "State"]), Spacer(1, 4 * mm)]

    if d.roaming:
        story += [PageBreak(), Paragraph("8. Roaming analysis", h1)]
        for r in d.roaming:
            rec = r["recommended"]
            story += [Paragraph(esc(f"{r['floor']} — {r['path']} ({r['client']})"), h2),
                      Paragraph(f"Length {rec['length_m']} m · {rec['roam_count']} roams · ping-pong "
                                f"{rec['ping_pong_count']} · avg hand-off {rec['avg_handoff_ms']} ms · below requirement "
                                f"{rec['below_requirement_pct']}% · voice-ready: {'yes' if rec['voice_ready'] else 'no'}", body),
                      table([[k, v["metric"], v["baseline"], v["with"], f"{v['improvement_pct']} %"]
                             for k, v in r["effectiveness"].items()],
                            ["Feature", "Metric", "Without", "With", "Improvement"])]
    if d.bleed:
        story += [PageBreak(), Paragraph("9. Multi-floor bleed-through (5 GHz)", h1),
                  table([[b["floor"], b["other_floor_radios"], b.get("bleed_above_requirement_pct"),
                          b.get("bleed_above_cca_pct"), b.get("served_by_other_floor_pct"),
                          ", ".join(f"{k} ({v}%)" for k, v in list(b.get("top_offenders", {}).items())[:4])]
                         for b in d.bleed],
                        ["Floor", "Other-floor radios", "≥ target %", "≥ CCA %", "Served cross-floor %", "Top offenders"])]
    story += [PageBreak(), Paragraph("10. Recommendations", h1),
              table([[r["severity"].upper(), r["category"], r["title"], r["detail"]] for r in a["recommendations"]],
                    ["Severity", "Category", "Finding", "Recommendation"], [20 * mm, 22 * mm, 70 * mm, 150 * mm])
              if a["recommendations"] else Paragraph("No findings.", body)]
    story += [PageBreak(), Paragraph("Appendix — Methodology", h1), Paragraph(METHODOLOGY, body)]
    unverified = sorted({a_["model_id"] for a_ in d.inventory if not a_["verified_model"]})
    if unverified:
        story.append(Paragraph(f"<b>Note:</b> RF parameters for {esc(', '.join(unverified))} could not be verified against a "
                               f"public datasheet and must be confirmed.", body))
    doc.build(story, onFirstPage=footer, onLaterPages=footer)
    return buf.getvalue()


# ---------------------------------------------------------------------- Word
def to_docx(d: ReportData) -> bytes:
    from docx import Document
    from docx.enum.section import WD_ORIENT
    from docx.shared import Inches, Pt, RGBColor

    p = d.project
    a = d.analysis
    doc = Document()
    sec = doc.sections[0]
    sec.orientation = WD_ORIENT.LANDSCAPE
    sec.page_width, sec.page_height = sec.page_height, sec.page_width
    for m_ in ("left_margin", "right_margin", "top_margin", "bottom_margin"):
        setattr(sec, m_, Inches(0.6))
    style = doc.styles["Normal"]
    style.font.size = Pt(9.5)

    def table(rows, header=None):
        cols = len(header or rows[0]) if (header or rows) else 1
        t = doc.add_table(rows=0, cols=cols)
        t.style = "Light Grid Accent 1"
        if header:
            cells = t.add_row().cells
            for i, h in enumerate(header):
                cells[i].text = str(h)
                for r_ in cells[i].paragraphs[0].runs:
                    r_.bold = True
        for row in rows:
            cells = t.add_row().cells
            for i, v in enumerate(row):
                cells[i].text = "" if v is None else str(v)
        doc.add_paragraph()

    t = doc.add_heading("Arktic | Predictive Wi-Fi Design", 0)
    t.runs[0].font.color.rgb = RGBColor(0xFF, 0x6A, 0x00)
    doc.add_paragraph(f"{p.name}\nCustomer: {p.customer.name or '—'}   Site: {p.customer.site or '—'}\n"
                      f"Design profile: {a['requirements'].get('name', p.design_profile)}   Domain: {p.regulatory_domain}"
                      f"   Date: {date.today().isoformat()}")
    table(kpi_rows(a), ["Key metric", "Value"])
    doc.add_heading("1. Executive summary", 1)
    k = a["kpis"]
    doc.add_paragraph(f"{k['ap_count']} access points; {k['coverage_score']}% of the area meets all requirements on the "
                      f"{BAND_LABEL[a['design_band']]} band; capacity score {k['capacity_score']}/100.")
    doc.add_heading("2. Customer & building information", 1)
    table([["Customer", p.customer.name], ["Contact", p.customer.contact], ["Email", p.customer.email],
           ["Site", p.customer.site]])
    table([[f.name, f.elevation_m, f"{f.width_m:.1f} × {f.depth_m:.1f} m", len(f.aps)] for f in p.floors],
          ["Floor", "Elevation (m)", "Extent", "APs"])
    doc.add_heading("Design requirements", 2)
    table(requirement_rows(a["requirements"]), ["Requirement", "Value"])
    doc.add_heading("Modelling assumptions", 2)
    table(assumptions_rows(p), ["Parameter", "Value"])
    doc.add_heading("3. Access point inventory", 1)
    table(bom_rows(d.inventory), ["Model", "Quantity"])
    table(inventory_rows(d.inventory), ["Name", "Model", "Floor", "Position (m)", "Height (m)", "Radios"])
    from PIL import Image as PILImage

    doc.add_heading("4. Predictive heatmaps", 1)
    for fig in d.figures:
        doc.add_heading(fig.title, 2)
        with PILImage.open(io.BytesIO(fig.png)) as im:
            iw, ih = im.width, im.height
        scale = min(9.2 / max(iw, 1), 5.6 / max(ih, 1))
        doc.add_picture(io.BytesIO(fig.png), width=Inches(iw * scale), height=Inches(ih * scale))
        doc.add_picture(io.BytesIO(fig.legend), width=Inches(7))
        st = fig.stats
        doc.add_paragraph(f"Coverage {st.get('coverage_pct')}% · requirements met {st.get('requirements_pct')}% · "
                          f"avg RSSI {st.get('avg_rssi')} dBm · avg SNR {st.get('avg_snr')} dB")
    doc.add_heading("5. Capacity analysis", 1)
    cap = a["capacity"]
    if cap["rooms"]:
        table([[r["name"], r["clients"], r.get("served_pct", ""), r.get("avg_phy_mbps", ""), r.get("grade", "")]
               for r in cap["rooms"]], ["Room", "Clients", "Served %", "Avg PHY Mbps", "Experience"])
    table([[r["ap_name"], r["band"], r["channel"], r["clients"], r["utilization_pct"], r["grade"]]
           for r in cap["radios"] if r["clients"] > 0][:80] or [["—"] * 6],
          ["AP", "Band", "Channel", "Clients", "Utilisation %", "Experience"])
    doc.add_heading("6. Channel plan", 1)
    for b, rows in d.channel_tables.items():
        doc.add_heading(BAND_LABEL[b], 2)
        table(rows, ["Floor", "AP", "Model", "Channel", "Width", "DFS", "Tx dBm", "State"])
    if d.roaming:
        doc.add_heading("7. Roaming analysis", 1)
        for r in d.roaming:
            doc.add_heading(f"{r['floor']} — {r['path']}", 2)
            table([[k_, v["metric"], v["baseline"], v["with"], f"{v['improvement_pct']} %"]
                   for k_, v in r["effectiveness"].items()], ["Feature", "Metric", "Without", "With", "Improvement"])
    doc.add_heading("8. Recommendations", 1)
    table([[r["severity"].upper(), r["title"], r["detail"]] for r in a["recommendations"]] or [["—", "No findings", ""]],
          ["Severity", "Finding", "Recommendation"])
    doc.add_heading("Appendix — Methodology", 1)
    doc.add_paragraph(METHODOLOGY)
    buf = io.BytesIO()
    doc.save(buf)
    return buf.getvalue()


# ---------------------------------------------------------------------- Excel
def to_xlsx(d: ReportData) -> bytes:
    from openpyxl import Workbook
    from openpyxl.styles import Alignment, Font, PatternFill
    from openpyxl.utils import get_column_letter

    wb = Workbook()
    hdr_fill = PatternFill("solid", fgColor="1F2937")
    hdr_font = Font(color="FFFFFF", bold=True)

    def _cell(v):
        if isinstance(v, (list, dict)):
            v = str(v)
        if isinstance(v, str) and v[:1] in ("=", "+", "-", "@", "\t", "\r"):
            return "'" + v
        return v

    def sheet(title, header, rows, first=False):
        ws = wb.active if first else wb.create_sheet()
        ws.title = title[:31]
        ws.append(header)
        for c in ws[1]:
            c.fill, c.font = hdr_fill, hdr_font
        for r in rows:
            ws.append([_cell(v) for v in r])
        for i, h in enumerate(header, 1):
            width = max([len(str(h))] + [len(str(r[i - 1])) for r in rows if i - 1 < len(r)] + [8])
            ws.column_dimensions[get_column_letter(i)].width = min(60, width + 2)
        ws.freeze_panes = "A2"
        ws.auto_filter.ref = ws.dimensions
        return ws

    a = d.analysis
    sheet("Summary", ["Metric", "Value"], [["Prepared with", "Arktic"]] + kpi_rows(a) + [["", ""]] + requirement_rows(a["requirements"]), first=True)
    sheet("BOM", ["Model", "Quantity"], bom_rows(d.inventory))
    rows = []
    for ap in d.inventory:
        for r in ap["radios"]:
            rows.append([ap["name"], ap["model_id"], ap["floor"], ap["x_m"], ap["y_m"], ap["mount_height_m"],
                         ap["mounting"], r["slot"], r["band"], r["enabled"], r["channel"], r["width"], r["dfs"],
                         r["tx_power_dbm"], r["eirp_dbm"]])
    sheet("AP Inventory", ["AP", "Model", "Floor", "X (m)", "Y (m)", "Height (m)", "Mounting", "Radio slot", "Band",
                           "Enabled", "Channel", "Width", "DFS", "Tx (dBm)", "EIRP (dBm)"], rows)
    cov = []
    for fl in a["floors"]:
        for b, st in fl["bands"].items():
            cov.append([fl["floor"], b, st.get("area_m2"), st.get("coverage_pct"), st.get("requirements_pct"),
                        st.get("avg_rssi"), st.get("p5_rssi"), st.get("avg_snr"), st.get("avg_data_rate"),
                        st.get("avg_capacity"), st.get("avg_cci"), st.get("secondary_pct"), st.get("overcoverage_pct"),
                        st.get("avg_utilization"), st.get("avg_retries")])
    sheet("Coverage", ["Floor", "Band", "Area m²", "Coverage %", "Requirements met %", "Avg RSSI", "5th pct RSSI",
                       "Avg SNR", "Avg rate Mbps", "Avg capacity Mbps", "Avg CCI", "Secondary %", "≥4 APs %",
                       "Avg utilisation %", "Avg retries %"], cov)
    cap = a["capacity"]
    sheet("Capacity - Radios", ["AP", "Band", "Channel", "Width", "Clients", "Active", "Demand Mbps", "Own airtime %",
                                "Utilisation %", "Delivered Mbps", "Satisfaction %", "Experience"],
          [[r["ap_name"], r["band"], r["channel"], r["width"], r["clients"], r["active"], r["demand_mbps"],
            r["own_airtime_pct"], r["utilization_pct"], r["throughput_mbps"], r["satisfaction_pct"], r["grade"]]
           for r in cap["radios"]])
    sheet("Capacity - Rooms", ["Room", "Clients", "Active", "Application", "Demand/client Mbps", "Served %",
                               "Avg PHY Mbps", "Area m²", "Experience"],
          [[r["name"], r["clients"], r.get("active_clients"), r.get("app_profile"), r.get("demand_mbps_per_client"),
            r.get("served_pct"), r.get("avg_phy_mbps"), r.get("area_m2"), r.get("grade")] for r in cap["rooms"]])
    ws = sheet("Recommendations", ["Severity", "Category", "Finding", "Recommendation", "Floor", "X", "Y"],
               [[r["severity"], r["category"], r["title"], r["detail"], r["floor_id"], r["x"], r["y"]]
                for r in a["recommendations"]])
    for row in ws.iter_rows(min_row=2, min_col=4, max_col=4):
        for c in row:
            c.alignment = Alignment(wrap_text=True, vertical="top")
    if d.roaming:
        sheet("Roaming", ["Floor", "Path", "Client", "Length m", "Roams", "Ping-pong", "Avg hand-off ms",
                          "Below req. %", "Voice ready"],
              [[r["floor"], r["path"], r["client"], r["recommended"]["length_m"], r["recommended"]["roam_count"],
                r["recommended"]["ping_pong_count"], r["recommended"]["avg_handoff_ms"],
                r["recommended"]["below_requirement_pct"], r["recommended"]["voice_ready"]] for r in d.roaming])
    mats = {}
    for f in d.project.floors:
        for w in f.walls:
            mats[w.material_id] = mats.get(w.material_id, 0) + 1
    sheet("Materials", ["Material", "Wall segments"], [[k, v] for k, v in sorted(mats.items())])
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()
