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
    trun = title_p.add_run("PROJECT CHALOK (চালক) — DATA COLLECTION & FEASIBILITY REPORT")
    trun.font.size = Pt(16.5)
    trun.font.bold = True
    trun.font.color.rgb = COLOR_PRIMARY

    sub_p = doc.add_paragraph()
    sub_p.paragraph_format.space_after = Pt(10)
    srun = sub_p.add_run("Functional & Non-Functional Requirements (FR/NFR) for Raw Telemetry Collection, Hardware Thermal Feasibility, and Future Driving Evaluation")
    srun.font.size = Pt(10.5)
    srun.font.italic = True
    srun.font.color.rgb = COLOR_MUTED

    # Metadata Box
    meta_runs = [
        ("Target Vehicle: ", True, False, COLOR_DARK),
        ("Electric 3-Wheeled Auto-Rickshaws (EasyBikes / Mishuk in Bangladesh)\n", False, False, COLOR_DARK),
        ("Current Project Stage: ", True, False, COLOR_DARK),
        ("Phase 1 — Raw Data Collection, Field Recording & Hardware Feasibility\n", False, False, COLOR_DARK),
        ("Future Dynamic Feature: ", True, False, COLOR_DARK),
        ("Poor Driving Indicator / Meter (Unsettled; boundaries to be determined after data collection)", False, False, COLOR_DARK)
    ]
    add_callout(doc, meta_runs, border_color="4F46E5", bg_color="EEF2FF", title="PROJECT SCOPE & STAGE CLARIFICATION")

    # ==========================================
    # 1. PROJECT CONTEXT & CURRENT REALITY
    # ==========================================
    add_h1("1. Project Context & Current Reality")
    p = doc.add_paragraph()
    p.add_run(
        "Project Chalok is an IoT tracking and telemetry platform engineered specifically for electric 3-wheeled auto-rickshaws in Bangladesh."
    )

    add_h2("What Is Currently Decided & Implemented:")
    add_bullet("Target Vehicle: ", "Electric 3-wheelers (delta chassis: 1 front wheel, 2 rear wheels with rear passenger battery pack).")
    add_bullet("Hardware Stack: ", "ESP32 microcontroller, u-blox NEO-M8N GPS, MPU-6050 6-DoF accelerometer/gyroscope, MicroSD card SPI module, 16x2 I2C LCD, 4 physical diagnostic LEDs, and tactile buttons.")
    add_bullet("Current Software Features: ", "Live GPS tracking, ride sharing toggle (Active/Standby), LCD instrument display, and a web-based Kinematic Motion Lab & Data Logger.")

    add_h2("What Is NOT Decided Yet (The Poor Driving Meter Is Unsettled):")
    add_bullet("No Fixed Thresholds: ", "We have NOT finalized or locked in any specific numerical values for hard braking, potholes, sharp turns, or speed bumps.")
    add_bullet("No Hardcoded Formulas: ", "None of the mathematical weights, penalty points, or scoring equations are fixed.")
    add_bullet("Current Purpose: ", "We are strictly in the raw data recording and collection phase. The entire 'Poor Driving Indicator / Meter' is a completely dynamic placeholder that will be defined and configured only after we collect and analyze enough real-world auto-rickshaw runs on Dhaka roads.")

    # ==========================================
    # 2. REAL-WORLD ENGINEERING PROBLEMS RAISED
    # ==========================================
    add_h1("2. Real-World Engineering Problems Raised")
    p = doc.add_paragraph()
    p.add_run(
        "Before defining software requirements, the system must solve several critical physical and network constraints:\n\n"
        "1. Fast Road Events vs. 3-Second Transmission Gap:\n"
        "• Road shocks (potholes, brick road edges) take 50 ms to 150 ms.\n"
        "• Emergency braking takes 1.0 to 2.0 seconds.\n"
        "• If the ESP32 only sends a single instantaneous snapshot to the cloud every 3 seconds, any sudden event occurring between second 1 and second 2 is completely missed.\n\n"
        "2. Modem Overheating & Temperature Rise:\n"
        "• If the ESP32 tries to stream raw readings continuously over Wi-Fi/Cellular at 10 Hz (every 100ms), the radio transmitter operates at a 100% duty cycle.\n"
        "• Continuous RF transmission generates intense heat, driving PCB temperatures past 65°C–75°C, causing thermal throttling or hardware lockups.\n\n"
        "3. Power Loss & Battery Drain:\n"
        "• An active Wi-Fi/cellular radio draws 180–250 mA during transmission bursts.\n"
        "• Leaving the radio continuously active drains battery reserves rapidly.\n\n"
        "4. Server Request Flooding & Cloud Costs:\n"
        "• Streaming raw sensor data continuously over HTTP/WebSockets to Firebase creates thousands of requests per minute per vehicle, rapidly exhausting database bandwidth, hitting connection limits, and causing packet drops.\n\n"
        "5. Signal Drops in Urban Dead Zones:\n"
        "• Auto-rickshaws frequently pass under flyovers, bridges, or dense alleyways where cellular/Wi-Fi signal drops. Real-time points sent only over the cloud during these moments are permanently lost."
    )

    # ==========================================
    # 3. FEASIBLE HARDWARE STRATEGY
    # ==========================================
    add_h1("3. The Feasible Hardware Strategy: Local SD + Paced Cloud")
    strat_runs = [
        ("1. Instant Local MicroSD Storage (High-Speed / Low Power):\n", True, False, COLOR_PRIMARY),
        ("The ESP32 writes raw sensor readings directly to the MicroSD card at high frequency (every 100ms). "
         "Writing to an SD card takes under 2 ms and draws under 10 mA. "
         "It produces zero RF heat, consumes almost no battery, and captures 100% of micro-bumps with millisecond timestamps.\n\n", False, False, COLOR_DARK),
        ("2. Paced Cloud Updates (Every 3.0 Seconds):\n", True, False, COLOR_PRIMARY),
        ("The ESP32 sends a lightweight update to the cloud only once every 3.0 seconds. "
         "This keeps the radio duty cycle at only ~3%, allowing the modem to stay cool, saving over 80% battery power, and preventing cloud request flooding.\n\n", False, False, COLOR_DARK),
        ("3. Windowed Peak Tracking:\n", True, False, COLOR_PRIMARY),
        ("During the 3-second gap, the ESP32 internally tracks the highest bump shock and hardest brake that occurred. "
         "When the 3-second cloud packet is sent, it includes these peak values so the cloud map still knows an event happened.", False, False, COLOR_DARK)
    ]
    add_callout(doc, strat_runs, border_color="10B981", bg_color="ECFDF5", title="FEASIBLE ARCHITECTURE HIGHLIGHT")

    # ==========================================
    # 4. FUNCTIONAL REQUIREMENTS (FR)
    # ==========================================
    add_h1("4. Simple Functional Requirements (FR)")

    add_h2("Settled Requirements (Current Data Collection & Lab System)")
    add_bullet("FR-1: Raw Sensor & GNSS Data Acquisition — ", "The ESP32 shall continuously read 6-DoF inertial motion (Ax, Ay, Az acceleration, tilt, roll, pitch) from the MPU-6050 and location/speed from the u-blox NEO-M8N GPS. Axis directions remain uncommitted; the software shall allow mapping vehicle motions to physical sensor axes based on device placement.")
    add_bullet("FR-2: High-Speed MicroSD Raw Logging — ", "Whenever live tracking is active, the ESP32 automatically appends raw time-series sensor samples directly into a CSV file (/chalok_log.csv) on the MicroSD card. If no SD card is inserted, the tracker continues operating in cloud mode without crashing.")
    add_bullet("FR-3: Paced Cloud Transmission (3.0s Interval) — ", "To prevent modem overheating and server overload, the tracker transmits live telemetry to Firebase once every 3.0 seconds, including current coordinates, speed, and the peak sensor values observed during that 3-second interval.")
    add_bullet("FR-4: Admin Kinematic Motion Lab (Initial Testing View) — ", "The Admin web application shall provide an interactive testing tab where admins can trigger labeled test runs (e.g. 'Speed Breaker Run', 'Hard Brake Run') while driving an auto-rickshaw, displaying live values for real-time observation.")
    add_bullet("FR-5: Raw Dataset Export — ", "Admins can download recorded test runs as standard CSV files with a single click for offline study in Excel or Python.")

    add_h2("Unsettled / Dynamic Requirements (Future Poor Driving Indicator)")
    add_bullet("FR-6: Dynamic & Unsettled Poor Driving Evaluation — ", "The Poor Driving Indicator / Meter is NOT hardcoded. All threshold numbers, equation formulas, and penalty weights remain fully dynamic placeholders. Admins will have full freedom to choose which parameters count (e.g., toggle hard brakes, speed bumps, sharp turns, or overspeeding ON or OFF) and set their trigger values only after reviewing the raw collected datasets.")

    # ==========================================
    # 5. NON-FUNCTIONAL REQUIREMENTS (NFR)
    # ==========================================
    add_h1("5. Simple Non-Functional Requirements (NFR) — Feasibility")
    add_bullet("NFR-1: Thermal Safety (No Modem Overheating) — ", "The Wi-Fi/cellular radio duty cycle shall not exceed 5% during continuous tracking. Microcontroller and modem temperature rise shall remain below +5°C over ambient during 4 hours of continuous operation, eliminating thermal throttling.")
    add_bullet("NFR-2: Power & Battery Conservation — ", "The on-vehicle tracker hardware shall maintain a low average current draw (≤ 45 mA average) to prevent draining the vehicle's battery.")
    add_bullet("NFR-3: Server Request Throttling — ", "Cloud update requests shall be strictly limited to 1 request per vehicle every 3.0 seconds, preventing Firebase connection limits or database quota exhaustion.")
    add_bullet("NFR-4: Zero Data Loss on the Edge (Black Box Storage) — ", "MicroSD card logging shall capture high-speed events locally regardless of cellular network status, ensuring zero data loss during dead zones (underpasses, flyovers).")
    add_bullet("NFR-5: Non-Blocking Firmware Stability — ", "MicroSD writing and network communication must run asynchronously on non-blocking timers (millis()), ensuring the ESP32 never hangs, freezes, or triggers hardware watchdog reboots.")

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
