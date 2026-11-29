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

    # Styles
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
        run.font.size = Pt(12)
        run.font.color.rgb = COLOR_DARK
        return p

    def add_h3(text):
        p = doc.add_paragraph()
        p.paragraph_format.space_before = Pt(7)
        p.paragraph_format.space_after = Pt(2)
        p.paragraph_format.keep_with_next = True
        run = p.add_run(text)
        run.font.bold = True
        run.font.size = Pt(11)
        run.font.color.rgb = COLOR_PRIMARY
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
    trun = title_p.add_run("PROJECT CHALOK (চালক) — DATA COLLECTION, ML MODEL TRAINING & POOR DRIVING METER SUBSYSTEM")
    trun.font.size = Pt(15.5)
    trun.font.bold = True
    trun.font.color.rgb = COLOR_PRIMARY

    sub_p = doc.add_paragraph()
    sub_p.paragraph_format.space_after = Pt(8)
    srun = sub_p.add_run("Subsystem Functional & Non-Functional Requirements (FR/NFR) Specification and Machine Learning Training Manual")
    srun.font.size = Pt(11)
    srun.font.italic = True
    srun.font.color.rgb = COLOR_MUTED

    # Metadata Box
    meta_runs = [
        ("Document Type: ", True, False, COLOR_DARK),
        ("Subsystem Requirements Specification (FR & NFR) and Machine Learning Training Manual\n", False, False, COLOR_DARK),
        ("Subsystem Scope: ", True, False, COLOR_DARK),
        ("Kinematic Telemetry, Hardware Thermal Feasibility, Edge MicroSD Logging, Signal Preprocessing, ML Model Training, and Admin-Configurable Poor Driving Meter\n", False, False, COLOR_DARK),
        ("Target Vehicle: ", True, False, COLOR_DARK),
        ("Electric 3-Wheeled Auto-Rickshaws (EasyBikes / Mishuk in Bangladesh)\n", False, False, COLOR_DARK),
        ("Current Lifecycle Stage: ", True, False, COLOR_DARK),
        ("Phase 1 (Raw Data Collection & Hardware Feasibility) → Phase 2 (Offline Model Training & Driving Meter Finalization)", False, False, COLOR_DARK)
    ]
    add_callout(doc, meta_runs, border_color="4F46E5", bg_color="EEF2FF", title="PROJECT SCOPE & SUBSYSTEM CLARIFICATION")

    # ==========================================
    # 1. SUBSYSTEM SCOPE & CURRENT REALITY
    # ==========================================
    add_h1("1. Subsystem Scope & Current Project Reality")
    p = doc.add_paragraph()
    p.add_run(
        "Clarification: This document specifies the Data Collection, Telemetry Processing, Machine Learning Model Training, and Poor Driving Meter Web Page Subsystem. "
        "It is not the general software requirements specification for the entire Chalok consumer platform (such as passenger bookings, driver fares, and map routing), "
        "but the dedicated technical engineering specification for vehicle motion intelligence."
    )

    add_h2("1.1 What Is Currently Settled (Phase 1 Reality):")
    add_bullet("Target Vehicle: ", "Electric 3-wheeled auto-rickshaws (delta chassis: 1 front steerable wheel, 2 rear drive wheels with heavy 48V lead-acid battery packs under the passenger bench).")
    add_bullet("Hardware Stack: ", "ESP32 dual-core microcontroller, u-blox NEO-M8N GNSS module, MPU-6050 6-DoF accelerometer/gyroscope, MicroSD card SPI logging module, 16x2 I2C LCD, 4 physical diagnostic LEDs, and tactile control buttons.")
    add_bullet("Current Operational Features: ", "Live GPS location streaming, active/standby ride tracking toggle, physical LED diagnostics, LCD telemetry display, and the web-based Kinematic Motion Lab & Data Logger.")

    add_h2("1.2 What Is Currently Unsettled & Dynamic (Future ML / Driving Meter):")
    add_bullet("Thresholds Are Not Fixed: ", "No hardcoded numerical limits exist for potholes, braking limits, speed breaker heights, or tilt angles.")
    add_bullet("Axis Mappings Are Not Fixed: ", "Forward/backward surge, lateral sway, and vertical heave depend on physical mounting and remain software-configurable.")
    add_bullet("Poor Driving Meter Is Uncommitted: ", "The scoring formulas, penalty point weights, and classification boundaries are dynamic placeholders. They will be finalized only after collecting and training models on real-world raw datasets.")

    # ==========================================
    # 2. REAL-WORLD ENGINEERING PROBLEMS RAISED
    # ==========================================
    add_h1("2. Real-World Engineering Problems Raised")
    p = doc.add_paragraph()
    p.add_run(
        "Before designing the software pipeline, the subsystem must solve five critical hardware, thermal, and network bottlenecks:\n\n"
        "1. Fast Road Events vs. 3-Second Cloud Delay:\n"
        "• Road shocks (potholes, brick road edges) resolve in 50 ms to 150 ms.\n"
        "• Emergency braking peaks in 600 ms to 1200 ms.\n"
        "• If the ESP32 only takes an instantaneous snapshot every 3.0 seconds, critical spikes occurring between second 1 and second 2 are completely missed by cloud listeners.\n\n"
        "2. Modem Overheating & Thermal Throttling:\n"
        "• Streaming raw sensor data over Wi-Fi/Cellular at 10 Hz runs the radio power amplifier at a 100% duty cycle.\n"
        "• Continuous RF transmission generates intense heat, driving chip temperatures past 65°C–75°C and causing thermal lockups.\n\n"
        "3. Power Loss & Battery Drain:\n"
        "• An active Wi-Fi/cellular radio draws 180–250 mA during transmission bursts.\n"
        "• Leaving the radio continuously active drains battery reserves rapidly.\n\n"
        "4. Server Request Flooding & Cloud Costs:\n"
        "• Streaming raw data continuously over HTTP/WebSockets creates thousands of writes per minute per vehicle, rapidly exhausting Firebase bandwidth and connection limits.\n\n"
        "5. Signal Drops in Urban Dead Zones:\n"
        "• When passing under flyovers, bridges, or dense alleyways, cloud connectivity drops. Packets sent only over the cloud during those moments are permanently lost."
    )

    # ==========================================
    # 3. FEASIBLE HARDWARE STRATEGY
    # ==========================================
    add_h1("3. The Feasible Hardware Strategy: Dual-Rate Hybrid Architecture")
    strat_runs = [
        ("1. Instant Local MicroSD Storage (10 Hz / every 100ms):\n", True, False, COLOR_PRIMARY),
        ("Appends raw 6-DoF acceleration (Ax, Ay, Az), inclination (Roll, Pitch, Tilt), and GPS coordinates directly into /chalok_log.csv over SPI. "
         "Write latency is under 2 ms, current draw is under 10 mA, and it generates zero RF heat, preserving 100% of micro-spikes for offline machine learning.\n\n", False, False, COLOR_DARK),
        ("2. Paced Cloud Telemetry (Every 3.0 Seconds):\n", True, False, COLOR_PRIMARY),
        ("Sends a lightweight JSON heartbeat to Firebase once every 3.0 seconds, dropping radio duty cycle to ~3%, keeping modems cool, saving over 80% battery power, and preventing server flooding.\n\n", False, False, COLOR_DARK),
        ("3. 3-Second Sliding-Window Peak Synthesis:\n", True, False, COLOR_PRIMARY),
        ("During the 3-second gap, the ESP32 internally tracks the highest bump shock and hardest brake that occurred. The 3-second cloud broadcast includes these peak values so live map observers still receive incident alerts.\n\n", False, False, COLOR_DARK),
        ("4. Dead-Zone Fault Tolerance:\n", True, False, COLOR_PRIMARY),
        ("In underpasses where cellular drops, cloud transmission pauses gracefully while the MicroSD black box continues recording uninterrupted.", False, False, COLOR_DARK)
    ]
    add_callout(doc, strat_runs, border_color="10B981", bg_color="ECFDF5", title="FEASIBLE DUAL-RATE ARCHITECTURE")

    # ==========================================
    # 4. FUNCTIONAL REQUIREMENTS (FR)
    # ==========================================
    add_h1("4. Subsystem Functional Requirements (FR)")

    add_h2("Phase 1: Settled Requirements (Data Collection & Field Recording)")
    add_bullet("FR-1: Raw Sensor & GNSS Data Acquisition — ", "The ESP32 shall read 6-DoF inertial motion (Ax, Ay, Az, tilt, roll, pitch) from the MPU-6050 and location/speed from the u-blox NEO-M8N GPS. Axis directions remain uncommitted; the software shall allow mapping vehicle motions (forward/backward surge, lateral sway, vertical heave) to physical sensor axes based on device installation.")
    add_bullet("FR-2: High-Speed MicroSD Raw Logging — ", "Whenever live tracking is active, the ESP32 shall automatically append raw time-series sensor samples directly into /chalok_log.csv on the MicroSD card. If no SD card is inserted, the tracker shall continue operating in cloud mode without crashing.")
    add_bullet("FR-3: Paced Cloud Transmission (3.0s Interval) — ", "To prevent modem overheating and server overload, the tracker shall transmit live telemetry to Firebase once every 3.0 seconds, carrying coordinates, speed, and 3-second peak event summaries.")
    add_bullet("FR-4: Admin Kinematic Motion Lab (Initial Testing View) — ", "The Admin web application shall provide an interactive testing tab where admins can trigger labeled test runs (e.g., 'Speed Breaker Run', 'Hard Brake Run') while driving an auto-rickshaw. The page displays live sensor values so admins can visually observe raw physical readings during field tests.")
    add_bullet("FR-5: Raw Dataset Export — ", "Admins shall be able to download recorded test runs as standard RFC 4180 CSV files with a single click for offline study in Excel or Python.")

    add_h2("Phase 2: Future Requirements (Data Analysis, Model Training & Driving Meter)")
    add_bullet("FR-6: Signal Preprocessing & Motor Noise Rejection Engine — ", "The analysis pipeline shall isolate 15–40 Hz e-rickshaw motor cogging, chain slap, and differential gear noise from true 0.8–7.0 Hz vehicle suspension heaves using digital low-pass filtering. The engine shall extract dynamic Earth-referenced gravity vectors to eliminate mounting tilt bias.")
    add_bullet("FR-7: Kinematic Feature Extraction Pipeline — ", "The system shall process continuous raw logs over a sliding time window W = 1.0 s (50% overlap), extracting mathematical features including vertical jerk (da/dt), windowed RMS energy, peak-to-peak amplitude, and centripetal lateral acceleration.")
    add_bullet("FR-8: Supervised Machine Learning Classifier Training — ", "The system shall utilize labeled test datasets collected from the Motion Lab to train lightweight supervised classifiers (e.g., Decision Trees, Random Forests, or TinyML models) to categorize events into: Normal Cruising, Hard Braking / Panic Deceleration, Severe Pothole Impact, Dangerous 3-Wheeler Rollover Turn, and Low-Speed Road Anomaly Crawl (Infrastructure defect, zero driver penalty).")
    add_bullet("FR-9: 100% Admin-Configurable Poor Driving Meter Web Page — ", "The Poor Driving Meter web interface shall dynamically consume model predictions or calibrated threshold rules. Admins shall have full freedom to choose which parameters affect driving poorness (toggle braking, bumps, turns, or speeding ON/OFF), assign custom penalty weights (-2, -5, -10 points), define safety score tiers (Smooth, Moderate, Aggressive, Reckless), and save custom vehicle configuration profiles directly to cloud settings.")

    # ==========================================
    # 5. NON-FUNCTIONAL REQUIREMENTS (NFR)
    # ==========================================
    add_h1("5. Subsystem Non-Functional Requirements (NFR) — Feasibility")
    add_bullet("NFR-1: Thermal Safety (No Modem Overheating) — ", "Wi-Fi/cellular radio duty cycle shall not exceed 5% during continuous tracking. Microcontroller and modem temperature rise shall remain below +5°C over ambient during 4 hours of continuous operation, eliminating thermal throttling.")
    add_bullet("NFR-2: Power & Battery Conservation — ", "The on-vehicle tracker hardware shall maintain a low average current draw (≤ 45 mA average) to prevent draining the vehicle battery.")
    add_bullet("NFR-3: Server Request Throttling — ", "Cloud update requests shall be strictly limited to 1 request per vehicle every 3.0 seconds, preventing Firebase connection limits or database quota exhaustion.")
    add_bullet("NFR-4: Zero Data Loss on the Edge (Black Box Storage) — ", "MicroSD card logging shall capture high-speed events locally regardless of cellular network status, ensuring zero data loss during dead zones (underpasses, flyovers).")
    add_bullet("NFR-5: Non-Blocking Firmware Stability — ", "MicroSD writing and network communication must run asynchronously on non-blocking timers (millis()), ensuring the ESP32 never hangs, freezes, or triggers hardware watchdog reboots.")
    add_bullet("NFR-6: ML Inference Efficiency (Edge / Cloud Feasibility) — ", "Trained classification models running on cloud workers or edge devices shall execute feature extraction and prediction within < 25 ms per 1-second window.")

    # ==========================================
    # 6. DATA ANALYSIS & MODEL TRAINING MANUAL
    # ==========================================
    add_h1("6. Data Analysis & Model Training Manual: What to Do Later")
    p = doc.add_paragraph()
    p.add_run(
        "Once sufficient raw field runs have been gathered via the Motion Lab, follow this structured methodology adapted from the project feasibility studies:\n\n"
        "Workflow: Raw MicroSD Logs (/chalok_log.csv @ 10 Hz) → 1. Signal Preprocessing (Gravity EMA + 7Hz Low-Pass) → "
        "2. Sliding Window Segmentation (W = 1.0s, 50% Overlap) → 3. Feature Extraction (10 Core Metrics) → "
        "4. Supervised ML Training (Decision Tree / Random Forest) → 5. Evaluated Rules Fed into Admin Poor Driving Meter."
    )

    add_h2("6.1 Step 1: Signal Preprocessing Pipeline")
    p = doc.add_paragraph()
    p.add_run(
        "Raw MEMS data from an electric auto-rickshaw cannot be fed directly into an ML model. It requires two cleaning steps:\n\n"
        "A. Gravity Vector Extraction (Orientation Invariance):\n"
        "Because the device may be installed on the rickshaw at an angle, static 1.0g gravity bleeds into horizontal axes. "
        "Extract the dynamic gravity vector g_est using an Exponential Moving Average (EMA, α = 0.98):\n"
        "• g_est[t] = α · g_est[t-1] + (1 - α) · a_raw[t]\n"
        "• g_hat = g_est / ||g_est||\n"
        "• a_vertical[t] = (a_raw[t] · g_hat) - 1.0g\n"
        "Result: a_vertical measures pure vertical road bump/drop forces regardless of device mounting tilt!\n\n"
        "B. Motor Rattle Separation (7.0 Hz Low-Pass Filter):\n"
        "Electric rickshaws exhibit continuous mechanical vibration between 15 Hz and 40 Hz from motor cogging and chain slap. "
        "Conversely, real chassis heave and suspension motion occur at 0.8 Hz to 7.0 Hz. "
        "Apply a 2nd-order digital Butterworth low-pass filter with cutoff frequency fc = 7.0 Hz to eliminate mechanical rattle while leaving bump impulses intact."
    )

    add_h2("6.2 Step 2: Kinematic Feature Engineering Manual")
    p = doc.add_paragraph()
    p.add_run("From each 1.0-second window (W = 1.0 s, 50% overlap), extract these 10 core features:")

    # Table of 10 features
    features_data = [
        ("Peak-to-Peak Vert (Δa_z)", "max(a_vert) - min(a_vert)", "Total vertical shock excursion", "High for speed bumps and potholes (> 1.5g)"),
        ("Vertical Jerk (J_vert)", "max(|Δa_vert / Δt|)", "Rate of vertical acceleration change", "Extremely high for potholes (> 18g/s); moderate for bumps"),
        ("Windowed RMS (RMS_z)", "sqrt((1/N) * sum(a_vert^2))", "Total vertical vibration energy", "Identifies continuous rough/broken brick road crawling"),
        ("Pitch Angular Peak (ω_pitch)", "max(|g_pitch|)", "Pitching rotation velocity (°/s)", "Highest for speed bumps as front wheel climbs hump"),
        ("Zero Crossing Rate (ZCR_z)", "Sign changes of a_vert / N", "Oscillation frequency", "Distinguishes gravel rattle (high ZCR) from single bump"),
        ("Minimum Vert Accel (a_z,min)", "min(a_vert)", "Depth of initial freefall drop", "Negative dip (< -0.5g) indicates wheel entering pothole void"),
        ("Longitudinal Decel (a_long)", "Mean negative surge over 300 ms", "Sustained braking force", "Identifies hard panic braking (< -0.40g)"),
        ("Centripetal Lat (a_lat)", "max(|a_lat|)", "Lateral cornering acceleration", "Identifies dangerous turns risking 3-wheel rollover (> 0.35g)"),
        ("GNSS Speed (V_mean)", "Mean v_gps over window", "Vehicle ground velocity", "Essential gate: Decouples crawling from reckless overspeeding"),
        ("Heave-Pitch Correlation", "corr(a_vert, g_pitch)", "Upward heave with backward pitch", "Distinct signature of ascending an asphalt speed breaker")
    ]

    tbl = doc.add_table(rows=len(features_data) + 1, cols=4)
    tbl.alignment = WD_TABLE_ALIGNMENT.CENTER
    col_widths = [Inches(1.8), Inches(1.8), Inches(1.6), Inches(1.8)]

    # Headers
    headers = ["Feature Name", "Mathematical Formula", "Physical Significance", "Target Anomaly Sensitivity"]
    hdr_row = tbl.rows[0]
    for i, h_text in enumerate(headers):
        cell = hdr_row.cells[i]
        cell.width = col_widths[i]
        set_cell_background(cell, "4F46E5")
        set_cell_margins(cell, top=100, bottom=100, left=120, right=120)
        set_cell_border(cell, top={'val':'single', 'sz':'4', 'color':'4F46E5'},
                              bottom={'val':'single', 'sz':'12', 'color':'3730A3'},
                              left={'val':'none'}, right={'val':'none'})
        p = cell.paragraphs[0]
        p.paragraph_format.space_before = Pt(0)
        p.paragraph_format.space_after = Pt(0)
        r = p.add_run(h_text)
        r.font.bold = True
        r.font.size = Pt(9.5)
        r.font.color.rgb = RGBColor(255, 255, 255)

    # Data Rows
    for r_idx, (f_name, f_math, f_phys, f_target) in enumerate(features_data):
        row = tbl.rows[r_idx + 1]
        bg_col = "F8FAFC" if r_idx % 2 == 1 else "FFFFFF"
        for c_idx, val in enumerate([f_name, f_math, f_phys, f_target]):
            cell = row.cells[c_idx]
            cell.width = col_widths[c_idx]
            set_cell_background(cell, bg_col)
            set_cell_margins(cell, top=80, bottom=80, left=100, right=100)
            set_cell_border(cell, top={'val':'single', 'sz':'4', 'color':'E2E8F0'},
                                  bottom={'val':'single', 'sz':'4', 'color':'E2E8F0'},
                                  left={'val':'none'}, right={'val':'none'})
            p = cell.paragraphs[0]
            p.paragraph_format.space_before = Pt(0)
            p.paragraph_format.space_after = Pt(0)
            r = p.add_run(val)
            r.font.size = Pt(8.5)
            r.font.color.rgb = COLOR_DARK
            if c_idx == 0:
                r.font.bold = True

    doc.add_paragraph().paragraph_format.space_after = Pt(6)

    add_h2("6.3 Step 3: Machine Learning Model Training Guide")
    p = doc.add_paragraph()
    p.add_run(
        "Once the labeled CSV runs are converted into feature vectors, train supervised machine learning models:\n\n"
        "A. Model Selection: Interpretable & Edge-Executable\n"
        "1. Decision Trees (CART) & Random Forests: High interpretability, non-linear feature handling, and easy conversion into nested if-else rules that can run directly inside the admin browser or on an ESP32.\n"
        "2. Support Vector Machines (SVM with RBF Kernel): Excellent decision boundaries for distinguishing potholes vs. speed bumps in high-dimensional feature space (J_vert vs. ω_pitch).\n"
        "3. Gradient Boosting (XGBoost / LightGBM): Ideal benchmark for maximum classification accuracy during offline academic evaluation.\n\n"
        "B. Training Workflow\n"
        "1. Train/Test Split: Partition runs into 70% training, 15% validation, and 15% holdout test set (split by distinct road runs to prevent data leakage).\n"
        "2. K-Fold Cross Validation: Use 5-fold cross-validation across diverse drivers.\n"
        "3. Evaluation Metrics: Evaluate Confusion Matrix, Precision, Recall, and F1-Score. Prioritize high precision on 'Reckless Driving' so drivers are never falsely penalized for normal driving."
    )

    add_h2("6.4 Step 4: Real-World Ambiguity & Edge-Case Rules")
    p = doc.add_paragraph()
    p.add_run(
        "To ensure academic and practical defensibility, the model must incorporate four real-world disambiguation rules:\n\n"
        "1. Traffic Nudges vs. Road Bumps:\n"
        "• In tight Dhaka jams, rickshaws nudge bumper-to-bumper at creeping speeds (< 4 km/h).\n"
        "• Differentiation: Collisions produce pure horizontal shock (A_long or A_lat) with zero vertical displacement (a_vert ≈ 0) and zero pitch. Road obstacles always produce vertical heave.\n\n"
        "2. Passenger Boarding & Weight Shifting:\n"
        "• Passengers boarding or shifting weight cause frame tilt.\n"
        "• Differentiation: Passenger motion occurs at very low frequency (< 0.5 Hz), low jerk (< 2.0g/s), and almost exclusively when speed is near zero (v_gps < 3 km/h). Anomaly detection is gated to v_gps ≥ 6 km/h.\n\n"
        "3. Tire Pressure Variations (Soft vs. Overinflated Tires):\n"
        "• Underinflated tires act as shock absorbers; hard tires transmit sharp spikes.\n"
        "• Mitigation: Models track a running baseline of RMS_z over the previous 60 seconds and evaluate anomalies relative to the baseline (Relative Excursion Ratio).\n\n"
        "4. Defensive Emergency Braking vs. Reckless Braking:\n"
        "• If a pedestrian steps out and a driver brakes hard to avoid a crash, it is defensive driving, not reckless driving.\n"
        "• Mitigation: Emergency braking without preceding overspeeding incurs zero demerit penalties."
    )

    add_h2("6.5 Step 5: Transition into the Admin Poor Driving Meter")
    p = doc.add_paragraph()
    p.add_run(
        "Once models are validated and boundaries are proven:\n"
        "1. The extracted feature rules or model weights are exported as a JSON configuration profile.\n"
        "2. The Poor Driving Meter Web Page loads this profile into the Admin portal.\n"
        "3. The Admin can inspect individual driver scores, adjust sensitivity sliders, toggle penalty types ON/OFF, and observe trip safety ratings updated in real time."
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
