# Project Chalok: Kinematic Telemetry Data Collection & Driver Behavior Analysis Specification

> **Document Type:** Functional & Non-Functional Requirements (FR / NFR) & Data Science Guide  
> **Target Audience:** Engineering Team, Academic Supervisors, Project Evaluators  
> **Current Lifecycle Stage:** Phase 1 (Empirical Telemetry Collection & Calibration) $\rightarrow$ Phase 2 (Automated Reckless Driving Evaluation)

---

## 1. Executive Summary

Project Chalok incorporates a 6-DOF (Degree of Freedom) inertial measurement system (MPU-6050 accelerometer/gyroscope) coupled with high-precision GNSS tracking (u-blox NEO-M8N), **exclusively engineered for Bangladeshi Electric 3-Wheeled Auto-Rickshaws (EasyBikes / Mishuk)**. 

Because electric 3-wheelers feature a delta chassis geometry (1 front wheel, 2 rear wheels with heavy 48V lead-acid batteries under the passenger seat), they are uniquely vulnerable to **lateral rollover during sharp turns**, severe **nose-dip forward during mechanical braking**, and intense **leaf-spring shock on rough city streets**. Moreover, their electric drive systems introduce continuous mechanical rattle (15–40 Hz motor cogging and chain slap) that must not be confused with actual road hazards.

Before setting rigid, automated algorithmic boundaries for driver reprimand, the platform operates in an **Empirical Testing & Calibration Phase** using the **Admin Kinematic Motion Lab & Data Logger**. This tool allows administrators to configure active event filters, gather high-fidelity field telemetry across Dhaka road conditions, calibrate sensitivity thresholds, and export labeled time-series CSVs. 

**Only once sufficient empirical data is collected and analyzed will the platform finalize and lock in the Poor Driving Acknowledgement Meter (Reckless Driving Index - RDI)**.

```mermaid
flowchart TD
    subgraph EdgeDevice ["ESP32 On-Rickshaw Unit"]
        Sensors["MPU-6050 + NEO-M8N\n(10 Hz Sampling / 100ms)"] --> Buffer["Windowed Peak Aggregator\n(Tracks Max Brake, Bump, Tilt)"]
        Sensors -->|"Instant SPI Write\n(< 2ms latency, < 10mA)"| MicroSD[("MicroSD Black Box\n(/chalok_log.csv @ 10 Hz)")]
        Buffer -->|"Every 3.0s Cloud Pulse\n(~3% Radio Duty Cycle)"| ModemTX["Wi-Fi / Modem Radio\n(Zero Overheating / Low Power)"]
    end
    
    ModemTX -->|"Paced Telemetry Payload\n+ 3s Window Peaks"| CloudRTDB["Firebase Realtime Database"]
    CloudRTDB -->|"Live Stream"| AdminLab["Admin Kinematic Lab &\nAuto-Rickshaw Test Bed"]
    MicroSD -->|"Full-Fidelity Offline CSV"| PythonAnalysis["3-Wheeler Data Analysis Engine\n(Motor Filter, 95th Percentile)"]
    PythonAnalysis -->|"Calibrated Thresholds"| FinalMeter["Finalized Poor Driving\nAcknowledgement Meter"]
```

---

## 1.1 Dual-Rate Telemetry & Thermal Architecture: The MicroSD Black Box Solution

### The Core Problem: The 3-Second Cloud Transmission Blind Spot
In vehicular telemetry, kinematic events occur rapidly:
* **Pothole Impacts:** Last $50\text{–}150\text{ ms}$.
* **Speed Breaker Crests:** Last $400\text{–}900\text{ ms}$.
* **Hard Emergency Braking:** Reaches peak deceleration within $600\text{–}1200\text{ ms}$.

If the ESP32 only transmits a snapshot to Firebase every 3.0 seconds, **any harsh maneuver occurring between $t = 0.5\text{s}$ and $t = 2.5\text{s}$ will be completely missed or severely flattened by the cloud stream.**

However, attempting to transmit over Wi-Fi/Cellular at 10 Hz (every 100ms) introduces fatal hardware flaws:
1. **Severe Modem Overheating:** The Wi-Fi RF power amplifier runs at 100% duty cycle, dissipating continuous heat and driving PCB temperatures past $65\text{–}75^\circ\text{C}$.
2. **Extreme Battery Drain:** Continuous RF transmission consumes $180\text{–}260\text{ mA}$, depleting vehicle battery reserves within hours.
3. **Network Congestion & Packet Stalls:** Rapid HTTP requests saturate cellular modems, causing FreeRTOS task watchdog panics.

### The Engineering Solution: Dual-Rate Hybrid Architecture

```
┌────────────────────────────────────────────────────────────────────────┐
│                        ESP32 HYBRID TELEMATRICS                        │
│                                                                        │
│   [High-Speed MPU-6050 & GPS]                                          │
│              │                                                         │
│              ├──▶ [10 Hz SPI MicroSD Write]                            │
│              │    • Power: < 10 mA (Negligible)                        │
│              │    • Latency: < 2 ms (Non-blocking)                     │
│              │    • Zero Heat: Cool storage                            │
│              │    • 100% Time-Series Fidelity (True Black Box)         │
│              │                                                         │
│              └──▶ [Sliding-Window Peak Aggregator]                     │
│                   • Tracks Peak Decel, Max Bump & Lean Tilt            │
│                   • Pushes every 3.0 seconds to Cloud                  │
│                   • Radio Duty Cycle: ~3% (Cool Modem / 80% Power Cut) │
└────────────────────────────────────────────────────────────────────────┘
```

1. **Local Edge Black Box (MicroSD @ 10 Hz / 100ms):**
   * Instantaneously appends raw 6-DoF acceleration ($A_x, A_y, A_z$), inclination (Roll, Pitch, Tilt), and GPS coordinates to `/chalok_log.csv`.
   * SPI write consumes $< 10\text{ mA}$ for under $2\text{ ms}$, generating zero RF heat and zero battery strain.
   * Provides unbreakable ground-truth data for academic thesis evaluation and ML model training.
2. **Windowed Peak Cloud Telemetry (Paced @ 3.0s):**
   * The ESP32 continuously evaluates sensor samples during the 3-second gap, recording:
     * `peakDecelG`: Maximum negative braking force detected within the 3s window.
     * `peakBumpG`: Maximum vertical spike detected within the 3s window.
     * `maxTiltDeg`: Deepest cornering lean angle detected within the 3s window.
   * Every 3.0 seconds, the Wi-Fi radio wakes up, transmits the current position **plus the 3-second peak event summary**, and immediately idles.
   * **Result:** The live cloud dashboard detects every single hard brake and speed bump without needing high-frequency radio transmissions.
3. **Dead-Zone Immunity (Tunnel / Signal Loss Tolerance):**
   * When driving through an underpass or cellular dead zone, cloud transmission pauses gracefully. The MicroSD card continues recording 100% of telemetry uninterrupted.

---

## 2. Functional Requirements (FR) — Plain English

### Phase 1: Configurable Data Collection & Calibration (Current Phase)

* **FR-1: Configurable Event Surveillance & Dynamic Axis Mapping**
  * The Admin portal shall provide individual ON/OFF toggles and sensitivity sliders for all monitored maneuvers:
    1. **Hard Braking / Deceleration**
    2. **Speed Breakers & Road Anomalies**
    3. **Steep / Reckless Turning & Cornering**
    4. **Overspeeding**
  * **Uncommitted Axis Mapping:** Because hardware mounting orientation varies (e.g., horizontal under a seat, vertical on a frame), the system shall NOT assume fixed directional axes. Admins can configure which physical sensor axis ($X, Y, \text{or } Z$) maps to vehicle surge (forward/backward), sway (lateral turn), or heave (vertical bump).
  * If a monitor is toggled OFF, the system shall ignore trigger events for that class while continuing raw sensor logging.

* **FR-2: Dynamic, Uncommitted Threshold Calibration**
  * **Thresholds Are Not Fixed:** All numerical thresholds (e.g., $-0.35g, 22^\circ, 45\text{ km/h}$) are provisional placeholders for initial testing and shall NOT be hardcoded.
  * Admins shall have full freedom through the UI to configure, calibrate, and save trigger thresholds in the cloud configuration based on empirical test results:
    * *Braking Threshold Slider:* Adjustable range (e.g., $-0.10g$ to $-0.90g$).
    * *Bump Impulse Threshold Slider:* Adjustable range (e.g., $+0.15g$ to $+1.20g$).
    * *Tilt / Turn Threshold Slider:* Adjustable range (e.g., $10.0^\circ$ to $50.0^\circ$).
    * *Speed Limit Slider:* Adjustable range (e.g., $15\text{ km/h}$ to $90\text{ km/h}$).

* **FR-3: Live Kinematic Sensor HUD**
  * The Admin view shall display a real-time, low-latency telemetry panel showing:
    * 3-Axis Accelerometer ($A_x$ Heave, $A_y$ Sway, $A_z$ Surge) in $g$-units.
    * 2-Axis Inclination (Pitch $\theta$ and Roll $\phi$) in degrees ($^\circ$).
    * Computed GPS ground speed in km/h.
  * Real-time visual gauges shall flash warning colors (Amber $\rightarrow$ Red) whenever a configured threshold is breached.

* **FR-4: Labeled Session Recording & Tabular History**
  * Admins can trigger session recordings for specific maneuvers (e.g., "Speed Breaker Test Run #4").
  * Each session shall store timestamped samples with automatic peak identification.
  * Sessions shall be queryable, sortable (Latest / Oldest), filterable, and paginated.

* **FR-5: Open CSV Dataset Export**
  * The system shall allow single-click export of either an individual test run or the entire dataset as standard RFC 4180 CSV files containing:
    `timestamp_ms, relative_time_s, ax_g, ay_g, az_g, tilt_deg, roll_deg, pitch_deg, speed_kmh, latitude, longitude, event_label`.

* **FR-6: MicroSD High-Frequency Edge Black Box Logging**
  * The ESP32 tracker shall automatically mount and log to an on-board MicroSD card whenever live ride sharing is activated.
  * Every sensor read ($5\text{–}10\text{ Hz}$) shall append directly to a persistent CSV file (`/chalok_log.csv`) on the SD card, recording millisecond-level telemetry without downsampling.
  * If the MicroSD card is absent or unmounted, the firmware shall gracefully continue cloud transmission without stalling or throwing unhandled exceptions.

* **FR-7: 3-Second Windowed Peak Synthesis**
  * During the 3.0-second cloud broadcast interval, the ESP32 shall maintain sliding peak registers tracking:
    1. Maximum negative longitudinal acceleration ($A_{z,\min}$ braking peak).
    2. Maximum vertical shock deviation ($|A_x - 1.0g|$ bump peak).
    3. Maximum lean/tilt angle ($\text{Tilt}_{\max}$).
  * These peak values shall be transmitted within the 3.0-second Firebase telemetry payload, ensuring that the cloud dashboard captures high-g events even if they resolved between transmission intervals.

* **FR-8: Auto-Rickshaw Kinematic Data Analysis Engine (Pre-Meter Calibration)**
  * The system shall provide automated statistical analysis routines across collected 3-wheeler field runs:
    1. **Motor Rattle vs. Chassis Dynamics Filter:** Rejects continuous 15–40 Hz mechanical noise from electric rickshaw chain slap and differential gears, extracting pure vehicle body motion (0.5–3.0 Hz).
    2. **95th Percentile Anomaly Detection:** Calculates baseline mathematical distributions from calm runs; values above the 95th percentile establish the candidate thresholds for reckless driving.
    3. **Speed-Conditioned False Positive Prevention:** Implements local infrastructure rules:
       - Low-speed crawl through rough roads ($\le 15\text{ km/h}$) isolates broken brick/pothole vibration as infrastructure defects rather than reckless driving.
       - Creeping bumper-to-bumper nudges in tight traffic jams ($< 4\text{ km/h}$) are filtered out from collision/braking alerts.

---

### Phase 2: Finalized Poor Driving Acknowledgement Meter (Activated Post-Data Collection)

* **FR-9: Finalized Poor Driving Acknowledgement Meter (100-Point Model)**
  * **Transition Gate:** Only after sufficient empirical data collection ($\ge 50$ labeled rickshaw runs across varying road segments) and analysis validation are complete shall the final scoring weights and equations be formally acknowledged and locked into production.
  * Every trip evaluates in real-time from a starting baseline of `100.0`.
  * The system applies the empirically derived penalty weights for confirmed Hard Braking, Dangerous 3-Wheeler Rollover Tilt, and Overspeeding.
  * Sustained smooth driving grants gradual point recovery (+1 pt per 5 minutes of clean driving, up to 100).

* **FR-10: Safety Tier Classification**
  * The meter translates the score into 4 intuitive categories tailored to 3-wheeler stability:
    * **90 – 100:** *Smooth & Safe* (Green)
    * **75 – 89:** *Moderate / Acceptable* (Blue)
    * **50 – 74:** *Aggressive Driving / Tip Risk* (Orange / Amber)
    * **Below 50:** *Reckless Driving Alert / Severe Rollover Hazard* (Red / Flashing)

* **FR-11: Event Geotagging & Route Replay**
  * When a driving violation triggers, its exact GPS location, peak sensor values, and snapshot speed shall be pinned as interactive markers along the journey route on the map.

---

## 3. Non-Functional Requirements (NFR)

* **NFR-1: Kinematic Sampling & Stream Latency**
  * Inertial telemetry shall update at a minimum of $5\text{ Hz}$ (production) and up to $10\text{–}20\text{ Hz}$ (lab mode).
  * Web HUD stream delay from hardware to browser shall not exceed $600\text{ ms}$ over 4G/Wi-Fi.

* **NFR-2: Anti-Stall Non-Blocking Operation**
  * Sensor reading, logging, and cloud transmission must never block the microcontroller's FreeRTOS Core 0 Wi-Fi stack or Core 1 loop.
  * HTTP / WebSocket timeouts are capped at $1500\text{ ms}$ to prevent watchdog timer (WDT) crashes.

* **NFR-3: Data Storage & Storage Optimization**
  * Local browser caching (`localStorage` / `IndexedDB`) shall retain at least 100 test runs (~50,000 data rows) without UI sluggishness.
  * Exported CSV files must compress timestamps and decimals to 4 decimal places to minimize bandwidth.

* **NFR-4: Device Orientation Invariance**
  * Dynamic vector magnitude $||A|| = \sqrt{A_x^2 + A_y^2 + A_z^2}$ and calibrated roll/pitch algorithms shall account for slight mounting tilt offsets on vehicle chassis.

* **NFR-5: Noise Cancellation & Local Road Adaptability**
  * The system must distinguish between engine high-frequency vibration ($>15\text{ Hz}$) and human driving maneuvers ($0.5\text{–}3\text{ Hz}$) via a software low-pass filter (EMA - Exponential Moving Average).

* **NFR-6: Modem Thermal Dissipation & Radio Duty Cycle**
  * Wi-Fi / cellular radio duty cycle shall remain below $5\%$ during continuous ride tracking.
  * PCB ambient operating temperature rise shall not exceed $+5^\circ\text{C}$ over ambient during continuous 4-hour operation, eliminating thermal throttling.

* **NFR-7: MicroSD Non-blocking Write Reliability**
  * SPI bus communication to the MicroSD card must execute in under $3\text{ ms}$ per row append.
  * Sudden vehicle power loss must not corrupt pre-existing historical CSV logs; file buffers shall flush periodically every $2000\text{ ms}$.

## 4. How to Analyze Your Data After Collection

Once you have recorded 50 to 200+ runs across varied road conditions, follow this systematic methodology:

```mermaid
flowchart TD
    S1["1. Data Cleaning & Normalization\n(Subtract gravity 1g, low-pass filter)"] --> S2["2. Feature Extraction\n(Peak g, Duration, Jerk da/dt, RMS)"]
    S2 --> S3["3. Distribution Analysis\n(Histograms & 95th Percentile)"]
    S3 --> S4["4. Separating Road Artifacts\n(Potholes vs Brakes vs Swerves)"]
    S4 --> S5["5. Finalizing Thresholds &\nML Model Formulation"]
```

### Step 1: Baseline Normalization & Filtering
* **Static Gravity Removal:** When parked flat, the vertical axis reads $\approx +1.0g$ due to Earth's gravity. Your analysis script must subtract this baseline so steady state rests at $0.0g$.
* **Vibration Filter:** Apply an Exponential Moving Average (EMA) with $\alpha = 0.25$ or a $5\text{ Hz}$ Butterworth filter to remove engine hum.

### Step 2: Feature Engineering (What to Calculate per Event)
For each recorded window, calculate:
1. **Peak Amplitude ($g_{max}$):** Maximum instantaneous deviation.
2. **Event Duration ($\Delta t$):** A pothole lasts $80\text{–}200\text{ ms}$, whereas a speed bump lasts $400\text{–}1200\text{ ms}$, and a hard brake lasts $1.5\text{–}3.5\text{ seconds}$.
3. **Jerk ($J = \frac{da}{dt}$):** Rate of change in acceleration. Reckless swerves have high jerk; smooth lane changes have low jerk.
4. **Energy / RMS:** Root Mean Square acceleration across the event window:
   $$A_{RMS} = \sqrt{\frac{1}{N} \sum_{i=1}^{N} A_i^2}$$

### Step 3: Statistical Percentile Thresholding
* Plot histograms for normal driving versus test maneuver runs.
* Use **95th and 99th percentiles**:
  * Values within the 0–85th percentile = Normal driving.
  * 85th–95th percentile = Aggressive driving (Warning).
  * Above 95th percentile = Reckless / Hard event (Penalty).

### Step 4: Disambiguation Matrix (Distinguishing Events on Local Roads)

> [!NOTE]
> **Directional Axes are Not Locked:** The axes listed below (e.g., $A_z$ longitudinal, $A_x$ vertical, $A_y$ lateral) are illustrative conventions. The true relationship between vehicle movement (forward, reverse, tilt, bump) and sensor coordinates depends on physical device mounting on the chassis and is fully configurable by administrators in the software.

| Feature | Hard Brake | Speed Breaker | Pothole / Rough Patch | Steep Turn / Swerve |
| :--- | :--- | :--- | :--- | :--- |
| **Vehicle Motion** | Rapid Longitudinal Surge | Vertical Heave + Pitch Wave | Sharp Vertical Jolt | Lateral Sway + Centripetal Tilt |
| **Speed Change** | Rapid Drop ($\Delta v > 15\text{ km/h}$) | Moderate Drop ($\Delta v < 8\text{ km/h}$) | Minimal / None | Maintained or Accelerating |
| **Duration** | Long ($1.5 - 3.0\text{ s}$) | Medium ($0.6 - 1.5\text{ s}$) | Ultra-short ($0.05 - 0.2\text{ s}$) | Medium ($1.0 - 2.5\text{ s}$) |
| **Chassis Pattern** | Front nose drops down | Front up, crest, then down | Instantaneous dip | Centripetal lean / roll |

---

## 5. Poor Driving Meter: 100% Admin-Configurable Scoring Engine

> [!IMPORTANT]
> **Fully Configurable Architecture:** The parameters that decide driving poorness are **NOT hardcoded or fixed**. 
> Administrators retain complete control over:
> 1. **Which parameters affect the score** (e.g., toggle Hard Braking ON/OFF, Speed Breakers ON/OFF, Steep Turns ON/OFF, Overspeeding ON/OFF, or add new metrics).
> 2. **Penalty Weights & Deductions** (how many points each violation subtracts).
> 3. **Threshold Values** (calibrated per vehicle type such as Electric Rickshaws, Motorcycles, or Cargo Vans).
> 4. **Axis Mapping** (configuring which sensor axis corresponds to vehicle surge, sway, or heave).

The customizable **Reckless Driving Index (RDI)** template calculates an objective safety score from 0 to 100:

$$\text{Trip Safety Score} = 100 - \sum_{i=1}^{k} \left( W_{\text{type}} \times S_{\text{severity}} \times M_{\text{speed}} \right) + R_{\text{recovery}}$$

### Customizable Penalty Weights Template (Admin Configurable)

| Monitored Parameter | Admin Configurable Threshold | Configurable Penalty ($W$) | Multiplier Condition ($M$) | Status Toggle |
| :--- | :--- | :--- | :--- | :--- |
| **Hard Braking** | Deceleration $> 0.40g$ (Adjustable) | $-4$ points (Adjustable) | $\times 1.5$ if speed $> 40\text{ km/h}$ | `[Active / Inactive]` |
| **Severe Hard Braking**| Deceleration $> 0.65g$ (Adjustable) | $-8$ points (Adjustable) | Emergency lockup penalty | `[Active / Inactive]` |
| **Steep Turn / Swerve**| Tilt $> 25^\circ$ or Lat $> 0.40g$ (Adjustable) | $-6$ points (Adjustable) | $\times 2.0$ if speed $> 35\text{ km/h}$ | `[Active / Inactive]` |
| **Speed Breaker Shock**| Vertical $> 0.60g$ while speeding | $-3$ points (Adjustable) | Ignored if speed $< 15\text{ km/h}$ | `[Active / Inactive]` |
| **Overspeeding** | Per 10-sec block over limit | $-2$ points (Adjustable) | Increases with $\Delta v_{\text{overspeed}}$ | `[Active / Inactive]` |

> [!TIP]
> **Protecting Against Local Road Flaws (Pothole Immunity):**
> On rough roads, a pothole produces huge vertical $g$-spikes. To avoid penalizing a good driver who simply hit an unavoidable road defect, **only penalize vertical spikes if the driver entered the bump while overspeeding**. If the vehicle was moving below $15\text{ km/h}$, the bump is classified as **"Road Defect"** rather than **"Poor Driving"**.

---

## 6. Initial Admin Page Workflow

1. **Driver & Vehicle Profile Selector:** Admin selects an active vehicle profile (e.g., `Driver #04 - EasyBike A`).
2. **Dynamic Configuration Drawer:** A fully configurable control board:
   - `[x] Monitor Hard Brakes` $\rightarrow$ Sensitivity Slider & Penalty Weight
   - `[x] Monitor Speed Breakers` $\rightarrow$ Sensitivity Slider & Penalty Weight
   - `[x] Monitor Steep Turns` $\rightarrow$ Sensitivity Slider & Penalty Weight
   - `[x] Monitor Overspeeding` $\rightarrow$ Speed Limit Slider & Penalty Weight
   - `Axis Orientation Config` $\rightarrow$ Map Surge (Forward/Back), Sway (Turn), Heave (Bump) to $X, Y, \text{or } Z$
3. **Dual-View Stage:**
   - **Left:** Calibration & Trigger Guide (shows test steps & "Start Record" button).
   - **Right:** Real-time Telemetry Gauges with dynamic threshold marker lines.
4. **Live Incident Log:** An auto-scrolling event ticker showing timestamped breaches as they occur.
5. **Batch Action Bar:** One-click `Export CSV` to extract test datasets, and `Save Profile Config` to store calibrated thresholds in the cloud database (`/tracker/config`).
