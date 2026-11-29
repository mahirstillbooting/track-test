import os
import sys
import docx
from docx.shared import Inches, Pt, RGBColor
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.enum.table import WD_TABLE_ALIGNMENT, WD_ALIGN_VERTICAL
from docx.oxml import OxmlElement, parse_xml
from docx.oxml.ns import nsdecls, qn

def set_cell_background(cell, fill_hex):
    tcPr = cell._tc.get_or_add_tcPr()
    shd = parse_xml(f'<w:shd {nsdecls("w")} w:fill="{fill_hex}"/>')
    tcPr.append(shd)

def set_cell_margins(cell, top=100, bottom=100, left=150, right=150):
    tcPr = cell._tc.get_or_add_tcPr()
    tcMar = parse_xml(
        f'<w:tcMar {nsdecls("w")}>'
        f'<w:top w:w="{top}" w:type="dxa"/>'
        f'<w:bottom w:w="{bottom}" w:type="dxa"/>'
        f'<w:left w:w="{left}" w:type="dxa"/>'
        f'<w:right w:w="{right}" w:type="dxa"/>'
        f'</w:tcMar>'
    )
    tcPr.append(tcMar)

def set_cell_border(cell, **kwargs):
    tcPr = cell._tc.get_or_add_tcPr()
    tcBorders = parse_xml(f'<w:tcBorders {nsdecls("w")}/>')
    for edge in ('top', 'left', 'bottom', 'right'):
        edge_data = kwargs.get(edge)
        if edge_data:
            tag = f'<w:{edge} {nsdecls("w")} w:val="{edge_data.get("val", "single")}" w:sz="{edge_data.get("sz", "4")}" w:space="0" w:color="{edge_data.get("color", "CCCCCC")}"/>'
        else:
            tag = f'<w:{edge} {nsdecls("w")} w:val="none"/>'
        tcBorders.append(parse_xml(tag))
    tcPr.append(tcBorders)

def add_callout(doc, text_runs, border_color="4F46E5", bg_color="EEF2FF", title=None):
    table = doc.add_table(rows=1, cols=1)
    table.alignment = WD_TABLE_ALIGNMENT.CENTER
    cell = table.rows[0].cells[0]
    set_cell_background(cell, bg_color)
    set_cell_margins(cell, top=120, bottom=120, left=180, right=180)
    set_cell_border(cell, left={'val': 'single', 'sz': '24', 'color': border_color},
                          top={'val': 'single', 'sz': '4', 'color': 'CBD5E1'},
                          bottom={'val': 'single', 'sz': '4', 'color': 'CBD5E1'},
                          right={'val': 'single', 'sz': '4', 'color': 'CBD5E1'})
    p = cell.paragraphs[0]
    p.paragraph_format.space_before = Pt(0)
    p.paragraph_format.space_after = Pt(2)
    p.paragraph_format.line_spacing = 1.15
    if title:
        trun = p.add_run(title + "\n")
        trun.font.bold = True
        trun.font.size = Pt(11)
        trun.font.color.rgb = RGBColor(30, 41, 59)
    for text, bold, italic, color in text_runs:
        r = p.add_run(text)
        r.font.bold = bold
        r.font.italic = italic
        r.font.size = Pt(10.5)
        if color:
            r.font.color.rgb = color
    doc.add_paragraph().paragraph_format.space_after = Pt(4)

def format_table_header(row, col_widths, headers, bg_hex="4F46E5"):
    for idx, (cell, text, width) in enumerate(zip(row.cells, headers, col_widths)):
        cell.width = width
        set_cell_background(cell, bg_hex)
        set_cell_margins(cell, top=100, bottom=100, left=120, right=120)
        set_cell_border(cell, top={'val': 'single', 'sz': '6', 'color': 'CBD5E1'},
                              bottom={'val': 'single', 'sz': '12', 'color': '4F46E5'},
                              left={'val': 'single', 'sz': '4', 'color': 'CBD5E1'},
                              right={'val': 'single', 'sz': '4', 'color': 'CBD5E1'})
        p = cell.paragraphs[0]
        p.paragraph_format.space_before = Pt(0)
        p.paragraph_format.space_after = Pt(0)
        run = p.add_run(text)
        run.font.bold = True
        run.font.size = Pt(10)
        run.font.color.rgb = RGBColor(255, 255, 255)

def format_table_data_row(row, col_widths, values, is_alt=False):
    bg_hex = "F8FAFC" if is_alt else "FFFFFF"
    for idx, (cell, text, width) in enumerate(zip(row.cells, values, col_widths)):
        cell.width = width
        set_cell_background(cell, bg_hex)
        set_cell_margins(cell, top=80, bottom=80, left=120, right=120)
        set_cell_border(cell, top={'val': 'single', 'sz': '4', 'color': 'E2E8F0'},
                              bottom={'val': 'single', 'sz': '4', 'color': 'E2E8F0'},
                              left={'val': 'single', 'sz': '4', 'color': 'E2E8F0'},
                              right={'val': 'single', 'sz': '4', 'color': 'E2E8F0'})
        p = cell.paragraphs[0]
        p.paragraph_format.space_before = Pt(0)
        p.paragraph_format.space_after = Pt(0)
        p.paragraph_format.line_spacing = 1.15
        run = p.add_run(text)
        run.font.size = Pt(9.5)
        run.font.color.rgb = RGBColor(30, 41, 59)

def build_docx():
    doc = docx.Document()
    
    # Page setup - 1 inch margins
    for section in doc.sections:
        section.top_margin = Inches(1.0)
        section.bottom_margin = Inches(1.0)
        section.left_margin = Inches(1.0)
        section.right_margin = Inches(1.0)

    # Color definitions
    COLOR_PRIMARY = RGBColor(79, 70, 229)    # #4F46E5 Indigo
    COLOR_DARK = RGBColor(30, 41, 59)        # #1E293B Slate 800
    COLOR_MUTED = RGBColor(100, 116, 139)    # #64748B Slate 500
    COLOR_AMBER = RGBColor(217, 119, 6)      # #D97706 Amber
    COLOR_GREEN = RGBColor(16, 185, 129)     # #10B981 Emerald
    COLOR_RED = RGBColor(225, 29, 72)        # #E11D48 Rose

    # Base Normal Style
    normal_style = doc.styles['Normal']
    normal_style.font.name = 'Calibri'
    normal_style.font.size = Pt(11)
    normal_style.font.color.rgb = COLOR_DARK
    normal_style.paragraph_format.line_spacing = 1.15
    normal_style.paragraph_format.space_after = Pt(6)

    def add_h1(text):
        p = doc.add_paragraph()
        p.paragraph_format.space_before = Pt(14)
        p.paragraph_format.space_after = Pt(4)
        p.paragraph_format.keep_with_next = True
        run = p.add_run(text)
        run.font.bold = True
        run.font.size = Pt(14.5)
        run.font.color.rgb = COLOR_PRIMARY
        return p

    def add_h2(text):
        p = doc.add_paragraph()
        p.paragraph_format.space_before = Pt(10)
        p.paragraph_format.space_after = Pt(3)
        p.paragraph_format.keep_with_next = True
        run = p.add_run(text)
        run.font.bold = True
        run.font.size = Pt(12.5)
        run.font.color.rgb = COLOR_DARK
        return p

    def add_bullet(lead_bold, rest_text):
        p = doc.add_paragraph(style='List Bullet')
        p.paragraph_format.space_before = Pt(1)
        p.paragraph_format.space_after = Pt(3)
        p.paragraph_format.line_spacing = 1.15
        r1 = p.add_run(lead_bold)
        r1.font.bold = True
        r1.font.color.rgb = COLOR_DARK
        r2 = p.add_run(rest_text)
        r2.font.color.rgb = COLOR_DARK
        return p

    # ==========================================
    # TITLE & SUBTITLE
    # ==========================================
    title_p = doc.add_paragraph()
    title_p.paragraph_format.space_before = Pt(0)
    title_p.paragraph_format.space_after = Pt(3)
    trun = title_p.add_run("PROJECT CHALOK (চালক) — DATA COLLECTION & DRIVING METER SPECIFICATION")
    trun.font.size = Pt(17)
    trun.font.bold = True
    trun.font.color.rgb = COLOR_PRIMARY

    sub_p = doc.add_paragraph()
    sub_p.paragraph_format.space_after = Pt(10)
    srun = sub_p.add_run("Functional & Non-Functional Requirements, Dual-Rate MicroSD Edge Architecture, and Dynamic Admin-Configurable Driving Meter")
    srun.font.size = Pt(11)
    srun.font.italic = True
    srun.font.color.rgb = COLOR_MUTED

    # Metadata Callout Box
    meta_runs = [
        ("Document Type: ", True, False, COLOR_DARK),
        ("Functional & Non-Functional Requirements (FR / NFR) & Data Science Guide\n", False, False, COLOR_DARK),
        ("Target Audience: ", True, False, COLOR_DARK),
        ("Engineering Team, Academic Evaluators, Thesis Review Committee\n", False, False, COLOR_DARK),
        ("Current Lifecycle: ", True, False, COLOR_DARK),
        ("Phase 1 (Empirical Telemetry Collection & Calibration) → Phase 2 (Automated Reckless Driving Evaluation)", False, False, COLOR_DARK)
    ]
    add_callout(doc, meta_runs, border_color="4F46E5", bg_color="EEF2FF", title="PROJECT DOCUMENT METADATA")

    # ==========================================
    # 1. EXECUTIVE SUMMARY
    # ==========================================
    add_h1("1. Executive Summary")
    p = doc.add_paragraph()
    p.add_run(
        "Project Chalok incorporates a 6-DOF (Degree of Freedom) inertial measurement system (MPU-6050 accelerometer/gyroscope) "
        "coupled with high-precision GNSS tracking (u-blox NEO-M8N), exclusively engineered for Bangladeshi Electric 3-Wheeled Auto-Rickshaws (EasyBikes / Mishuk). "
        "Because electric 3-wheelers feature a delta chassis geometry (1 front wheel, 2 rear wheels with heavy 48V battery packs under the passenger bench), "
        "they are uniquely vulnerable to lateral rollover during sharp steering, nose-dip forward during mechanical drum braking, and intense leaf-spring shock. "
        "Before setting rigid, automated algorithmic boundaries for driver evaluation, the platform operates in an Empirical Testing & Calibration Phase "
        "using the Admin Kinematic Motion Lab & Data Logger. All detection thresholds, axis orientations, and scoring rules remain completely uncommitted "
        "until calibrated against real-world test runs."
    )

    # ==========================================
    # 1.1 DUAL-RATE TELEMETRY & THERMAL ARCHITECTURE
    # ==========================================
    add_h1("1.1 Dual-Rate Telemetry & Thermal Architecture: The MicroSD Black Box Solution")
    
    add_h2("The Core Problem: The 3-Second Cloud Transmission Blind Spot")
    p = doc.add_paragraph()
    p.add_run(
        "In vehicular dynamics, critical safety events transpire in fractions of a second:\n"
        "• Pothole Impacts: Last between 50 ms and 150 ms.\n"
        "• Speed Breaker Crests: Transpire over 400 ms to 900 ms.\n"
        "• Hard Emergency Braking: Reaches maximum deceleration spike within 600 ms to 1200 ms.\n\n"
        "If the ESP32 transmitter only broadcasts an instantaneous snapshot to Firebase once every 3.0 seconds, any harsh event "
        "occurring between t = 0.5s and t = 2.5s is completely flattened or missed entirely by the cloud listener."
    )

    add_h2("The Hardware Dilemma: Why 10 Hz Cloud Streaming Overheats Modems")
    p = doc.add_paragraph()
    p.add_run(
        "Attempting to solve the blind spot by streaming over Wi-Fi/Cellular at 10 Hz (every 100ms) introduces fatal hardware failure modes:\n"
        "1. Severe Modem Thermal Rise: The Wi-Fi radio power amplifier operates at a 100% duty cycle, dissipating continuous RF heat "
        "and elevating PCB temperatures past 65°C–75°C, triggering hardware thermal throttling.\n"
        "2. Excessive Current Draw: Continuous RF transmission consumes 180–260 mA continuously, rapidly depleting vehicle battery reserves.\n"
        "3. Socket Congestion: High-frequency HTTP request overhead clogs cellular network buffers, causing FreeRTOS task watchdog crashes."
    )

    add_h2("The Engineering Solution: Dual-Rate Hybrid Architecture")
    arch_runs = [
        ("1. High-Speed Local Edge Black Box (MicroSD @ 10 Hz / 100ms):\n", True, False, COLOR_PRIMARY),
        ("The ESP32 logs full 6-DoF sensor samples directly to an on-board MicroSD card over SPI into /chalok_log.csv. "
         "Each write takes < 2 ms, draws < 10 mA (negligible power), generates zero RF heat, and preserves 100% of micro-spikes for academic ML training.\n\n", False, False, COLOR_DARK),
        ("2. Sliding-Window Peak Cloud Transmission (Paced @ 3.0s):\n", True, False, COLOR_PRIMARY),
        ("During the 3-second gap, the ESP32 continuously tracks the peak values: peakDecelG (maximum braking force), peakBumpG (maximum vertical shock), "
         "and maxTiltDeg (deepest lean angle). Every 3.0 seconds, the radio transmits current position PLUS the 3-second peak event summary. "
         "The cloud dashboard catches every incident without high-frequency radio heat!\n\n", False, False, COLOR_DARK),
        ("3. Dead-Zone Fault Tolerance:\n", True, False, COLOR_PRIMARY),
        ("When crossing an underpass or cell dead zone, cloud transmission pauses gracefully. The MicroSD black box continues recording uninterrupted.", False, False, COLOR_DARK)
    ]
    add_callout(doc, arch_runs, border_color="10B981", bg_color="ECFDF5", title="HYBRID DUAL-RATE ARCHITECTURE HIGHLIGHT")

    # ==========================================
    # 2. FUNCTIONAL REQUIREMENTS (FR)
    # ==========================================
    add_h1("2. Functional Requirements (FR) — Plain English")

    add_h2("Phase 1: Configurable Data Collection & Calibration (Current Phase)")
    add_bullet("FR-1: Configurable Event Surveillance & Dynamic Axis Mapping — ", "The Admin portal provides independent ON/OFF toggles and sensitivity sliders for all monitored maneuvers. Because hardware mounting orientation varies across vehicles (e.g. flat under a seat, on a vertical frame), the system does NOT assume fixed directional axes. Admins configure which physical sensor axis (X, Y, or Z) maps to forward/backward surge, lateral sway/turn, or vertical heave/bump.")
    add_bullet("FR-2: Dynamic, Uncommitted Threshold Calibration — ", "All numerical thresholds (e.g. -0.35g, 22.0°, 45 km/h) are provisional placeholders for initial testing and are NOT fixed or hardcoded. Admins can configure, calibrate, and save trigger thresholds in the cloud configuration based on empirical vehicle test results.")
    add_bullet("FR-3: Live Kinematic Sensor HUD — ", "The Admin view shall render a real-time, low-latency telemetry HUD displaying Ax, Ay, Az, Pitch, Roll, and GPS speed, flashing visual color alerts (Amber → Red) whenever a configured threshold is breached.")
    add_bullet("FR-4: Labeled Session Recording & Tabular History — ", "Admins can record individual maneuver runs (e.g. 'Speed Breaker Run #4'). Stored runs are paginated, sortable (Latest/Oldest), and filterable.")
    add_bullet("FR-5: Open CSV Dataset Export — ", "The system provides 1-click export of single runs or the entire dataset as standard RFC 4180 CSV files containing timestamp_ms, relative_time_s, ax_g, ay_g, az_g, tilt_deg, roll_deg, pitch_deg, speed_kmh, latitude, longitude, event_label.")
    add_bullet("FR-6: MicroSD High-Frequency Edge Black Box Logging — ", "The ESP32 tracker automatically mounts and streams 10 Hz time-series data to an on-board MicroSD card (/chalok_log.csv) whenever sharing is active. If the SD card is absent, firmware falls back gracefully to cloud-only mode.")
    add_bullet("FR-7: 3-Second Windowed Peak Synthesis — ", "During the 3.0s cloud interval, the ESP32 maintains internal sliding registers tracking peak braking deceleration, peak vertical shock, and max tilt. These peaks are embedded in the 3s cloud payload, guaranteeing that the web app detects sub-interval spikes.")

    add_bullet("FR-8: Auto-Rickshaw Kinematic Data Analysis Engine — ", "Automated statistical analysis routines isolate 15–40 Hz e-rickshaw motor/chain rattle from genuine vehicle dynamics (0.5–3.0 Hz), compute 95th percentile anomaly boundaries, and enforce low-speed road bump immunity (≤ 15 km/h).")

    add_h2("Phase 2: Finalized Poor Driving Acknowledgement Meter (Activated Post-Data Collection)")
    add_bullet("FR-9: Finalized Poor Driving Acknowledgement Meter (100-Point Model) — ", "Only after sufficient empirical data collection (≥ 50 labeled auto-rickshaw runs) and analysis validation are complete shall the final scoring weights and equations be formally acknowledged and locked into production.")
    add_bullet("FR-10: Safety Tier Classification — ", "The meter translates the score into 4 intuitive tiers tailored to 3-wheeler stability: 90–100 Smooth & Safe (Green), 75–89 Moderate (Blue), 50–74 Aggressive / Tip Risk (Amber), and Below 50 Reckless Alert / Severe Rollover Hazard (Red/Flashing).")
    add_bullet("FR-11: Event Geotagging & Route Replay — ", "When a driving violation occurs, its GPS coordinates, peak sensor readings, and speed are pinned as interactive violation flags along the route on the Leaflet map.")

    # ==========================================
    # 3. NON-FUNCTIONAL REQUIREMENTS (NFR)
    # ==========================================
    add_h1("3. Non-Functional Requirements (NFR)")
    add_bullet("NFR-1: Kinematic Sampling & Stream Latency — ", "Inertial telemetry shall update at 5–10 Hz (production) and up to 20 Hz (lab). End-to-end web HUD stream delay from hardware to browser must remain below 600 ms over 4G/Wi-Fi.")
    add_bullet("NFR-2: Anti-Stall Non-Blocking Operation — ", "Sensor sampling, SD logging, and cloud transmission must never block FreeRTOS Core 0 Wi-Fi or Core 1 loop. HTTP timeouts are strictly clamped to 1500 ms to eliminate Watchdog Timer (WDT) panics.")
    add_bullet("NFR-3: Data Storage & Storage Optimization — ", "Browser localStorage/IndexedDB shall support at least 100 recorded runs (~50,000 samples) without UI degradation. CSV exports must compress numbers to 4 decimal places.")
    add_bullet("NFR-4: Device Orientation Invariance — ", "Dynamic vector magnitude ||A|| = sqrt(Ax² + Ay² + Az²) and calibrated inclination algorithms shall compensate for slight mounting tilt angles on vehicle chassis.")
    add_bullet("NFR-5: Noise Cancellation & Road Adaptability — ", "Software Exponential Moving Average (EMA) filtering (alpha = 0.25) or 5 Hz low-pass filter shall isolate vehicle chassis dynamics (0.5–3 Hz) from high-frequency engine hum (> 15 Hz).")
    add_bullet("NFR-6: Modem Thermal Dissipation & Radio Duty Cycle — ", "Wi-Fi radio transmission duty cycle shall not exceed 5% during active tracking. Microcontroller ambient temperature rise shall remain under +5°C above ambient during continuous 4-hour operation.")
    add_bullet("NFR-7: MicroSD Non-blocking Write Reliability — ", "SPI bus communication to the MicroSD card must complete in under 3 ms per row append. Sudden power removal must not corrupt historical logs; file buffers shall flush every 2000 ms.")

    # ==========================================
    # 4. HOW TO ANALYZE YOUR DATA
    # ==========================================
    add_h1("4. How to Analyze Your Data After Collection")
    p = doc.add_paragraph()
    p.add_run(
        "Once you have gathered 50 to 150+ sample runs across varied road conditions and drivers, follow this structured analysis pipeline:\n\n"
        "Step 1: Baseline Normalization & Noise Removal\n"
        "• Static Gravity Compensation: When parked flat, Earth gravity exerts ~1.0g on the vertical axis. Your analysis script must subtract this offset so rest state equals 0.0g.\n"
        "• Engine Vibration Filtering: Apply an Exponential Moving Average (EMA, alpha=0.25) to eliminate mechanical engine rattle.\n\n"
        "Step 2: Feature Engineering (What to Calculate per Event)\n"
        "1. Peak Amplitude (g_max): Maximum instantaneous deviation from equilibrium.\n"
        "2. Event Duration (delta_t): Potholes resolve in 50–150 ms; speed humps take 400–900 ms; emergency stops last 1.5–3.0 s.\n"
        "3. Jerk (J = da/dt): Rate of acceleration change. Reckless lane weaves exhibit high jerk; smooth steering yields low jerk.\n"
        "4. Energy / RMS: Root Mean Square acceleration across the event window: A_RMS = sqrt((1/N) * sum(A_i²)).\n\n"
        "Step 3: Statistical Percentile Thresholding\n"
        "Plot frequency histograms for calm driving versus aggressive maneuver test runs:\n"
        "• 0–85th Percentile: Normal everyday cruising.\n"
        "• 85th–95th Percentile: Aggressive / Warning boundary.\n"
        "• Above 95th Percentile: Severe / Reckless penalty threshold."
    )

    add_h2("Event Disambiguation Matrix (Distinguishing Maneuvers on Local Roads)")
    
    axis_runs = [
        ("Directional Axes Are Not Hardcoded:\n", True, False, COLOR_PRIMARY),
        ("The axes listed below are illustrative conventions. The true physical direction of axes depends on how the tracker box is physically positioned on the vehicle frame (under seat, flat, or vertical bulkhead). All directional mappings are fully configurable by administrators in the application.", False, False, COLOR_DARK)
    ]
    add_callout(doc, axis_runs, border_color="4F46E5", bg_color="EEF2FF", title="DIRECTIONAL AXIS MAPPING NOTE")

    # Table: Disambiguation Matrix
    dis_table = doc.add_table(rows=5, cols=5)
    dis_table.alignment = WD_TABLE_ALIGNMENT.CENTER
    col_w = [Inches(1.2), Inches(1.3), Inches(1.3), Inches(1.3), Inches(1.3)]
    
    headers = ["Feature", "Hard Brake", "Speed Breaker", "Pothole / Dip", "Steep Turn / Swerve"]
    format_table_header(dis_table.rows[0], col_w, headers, bg_hex="4F46E5")
    
    data_rows = [
        ["Vehicle Motion", "Longitudinal Surge", "Vertical Heave + Pitch", "Sharp Vertical Jolt", "Lateral Sway + Tilt"],
        ["Speed Change", "Rapid Drop (Δv > 15 km/h)", "Moderate Drop (Δv < 8 km/h)", "Minimal / Unaltered", "Maintained or Accelerating"],
        ["Duration", "Long (1.5 – 3.0 s)", "Medium (0.6 – 1.5 s)", "Ultra-short (0.05 – 0.2 s)", "Medium (1.0 – 2.5 s)"],
        ["Chassis Signature", "Front nose drops down", "Nose up, crest, then down", "Sharp downward drop", "Centripetal lean / roll"]
    ]
    for idx, row_vals in enumerate(data_rows):
        format_table_data_row(dis_table.rows[idx+1], col_w, row_vals, is_alt=(idx % 2 == 1))
    
    doc.add_paragraph().paragraph_format.space_after = Pt(6)

    # ==========================================
    # 5. POOR DRIVING METER ALGORITHM
    # ==========================================
    add_h1("5. Poor Driving Meter: 100% Admin-Configurable Scoring Engine")
    
    config_runs = [
        ("Fully Configurable Architecture:\n", True, False, COLOR_PRIMARY),
        ("The parameters that decide driving poorness are NOT hardcoded or fixed. Administrators retain complete control over: "
         "(1) Which parameters affect the score (e.g. toggle Hard Brakes, Speed Breakers, Steep Turns, Overspeeding ON/OFF); "
         "(2) Penalty Weights & Point Deductions; "
         "(3) Trigger Thresholds calibrated per vehicle type (Electric Rickshaws, Motorcycles, Vans); and "
         "(4) Axis Orientation mapping.", False, False, COLOR_DARK)
    ]
    add_callout(doc, config_runs, border_color="4F46E5", bg_color="EEF2FF", title="ADMIN-CONFIGURABLE SCORING NOTICE")

    p = doc.add_paragraph()
    p.add_run(
        "The customizable Reckless Driving Index (RDI) computes an objective, transparent safety score from 0 to 100:\n\n"
        "Trip Safety Score = 100 - SUM( Weight_type * Severity_factor * Speed_multiplier ) + Recovery_bonus"
    )

    add_h2("Customizable Penalty Weights Template (Admin Configurable)")
    pen_table = doc.add_table(rows=6, cols=5)
    pen_table.alignment = WD_TABLE_ALIGNMENT.CENTER
    col_w_pen = [Inches(1.6), Inches(1.7), Inches(1.0), Inches(1.5), Inches(1.2)]
    pen_headers = ["Parameter", "Configurable Threshold", "Penalty", "Multiplier Condition", "Status Toggle"]
    format_table_header(pen_table.rows[0], col_w_pen, pen_headers, bg_hex="1E293B")

    pen_data = [
        ["Hard Braking", "Deceleration > 0.40g", "-4 pts", "× 1.5 if speed > 40 km/h", "Active / Off"],
        ["Severe Hard Braking", "Deceleration > 0.65g", "-8 pts", "Emergency lockup penalty", "Active / Off"],
        ["Steep Turn / Swerve", "Tilt > 25.0° or Lat > 0.40g", "-6 pts", "× 2.0 if speed > 35 km/h", "Active / Off"],
        ["Speed Breaker Shock", "Vertical > 0.60g while speeding", "-3 pts", "Ignored if speed < 15 km/h", "Active / Off"],
        ["Overspeeding", "Per 10s continuous block over limit", "-2 pts", "Escalates with Δv_overspeed", "Active / Off"]
    ]
    for idx, row_vals in enumerate(pen_data):
        format_table_data_row(pen_table.rows[idx+1], col_w_pen, row_vals, is_alt=(idx % 2 == 1))

    doc.add_paragraph().paragraph_format.space_after = Pt(6)

    pothole_runs = [
        ("Local Road Pothole Immunity Rule:\n", True, False, COLOR_AMBER),
        ("In developing and municipal road contexts, potholes and uneven asphalt are unavoidable. "
         "Never penalize a driver for vertical g-spikes if vehicle speed is under 20 km/h. "
         "Vertical impacts at low speeds are automatically tagged as 'Road Surface Defect' rather than 'Poor Driving'. "
         "This critical safeguard protects conscientious drivers from unfair penalties caused by municipal infrastructure flaws.", False, False, COLOR_DARK)
    ]
    add_callout(doc, pothole_runs, border_color="D97706", bg_color="FEF3C7", title="CRITICAL LOCAL ROAD CALIBRATION SAFEGUARD")

    # ==========================================
    # 6. INITIAL ADMIN PAGE WORKFLOW
    # ==========================================
    add_h1("6. Initial Admin Page Workflow")
    p = doc.add_paragraph()
    p.add_run(
        "The Admin Kinematic Lab page operates with the following user journey:\n"
        "1. Driver & Vehicle Profile Selector: Admin selects an active vehicle profile (e.g. Driver #04 - EasyBike A).\n"
        "2. Dynamic Configuration Drawer: Fully configurable toggles and sliders for Hard Brakes, Speed Breakers, Steep Turns, and Overspeeding, plus Axis Mapping dropdowns (Surge, Sway, Heave → X, Y, Z).\n"
        "3. Dual-View Calibration Stage: The left panel provides physical maneuver instructions and session recording controls; the right panel renders low-latency live telemetry HUD gauges.\n"
        "4. Live Incident Stream: Real-time ticker logs breach events with exact timestamps, peak g-forces, and GPS coordinates.\n"
        "5. Unified Action Bar: 1-click Export CSV to extract test datasets, and Save Profile Config to store calibrated thresholds in the cloud database (/tracker/config)."
    )

    output_path = r"E:\track-test\chalok_data_collection_fr_nfr_report.docx"
    try:
        doc.save(output_path)
        print(f"SUCCESS: Document created at {output_path}")
    except PermissionError:
        alt_path = r"E:\track-test\chalok_data_collection_fr_nfr_report_updated.docx"
        doc.save(alt_path)
        print(f"NOTICE: Main file was locked by Word. Saved updated copy to {alt_path}")

if __name__ == "__main__":
    build_docx()
