# Project Chalok: Kinematic Telemetry Data Collection & Driver Behavior Analysis Specification

> **Document Type:** Functional & Non-Functional Requirements (FR / NFR) & Data Science Guide  
> **Target Audience:** Engineering Team, Academic Supervisors, Project Evaluators  
> **Current Lifecycle Stage:** Phase 1 (Empirical Telemetry Collection & Calibration) $\rightarrow$ Phase 2 (Automated Reckless Driving Evaluation)

---

## 1. Executive Summary

Project Chalok incorporates a 6-DOF (Degree of Freedom) inertial measurement system (MPU-6050 accelerometer/gyroscope) coupled with high-precision GNSS tracking (u-blox NEO-M8N). 

Before setting rigid, automated algorithmic boundaries for driver evaluation, the platform uses an **Admin Kinematic Motion Lab & Data Logger**. This tool allows administrators to configure active event filters, collect field telemetry, calibrate sensitivity thresholds, and export labeled time-series CSVs. 

Once sufficient empirical data is collected, the system transitions to a composite **Poor Driving Meter (Reckless Driving Index - RDI)** that scores driver behavior in real-time.

```mermaid
flowchart LR
    A["ESP32 Tracker\n(MPU-6050 + NEO-M8N)"] -->|"MQTT / Firebase\n(10-20 Hz Kinematics)"| B["Admin Kinematic Lab\n(Configurable Toggles)"]
    B -->|"Field CSV Export"| C["Data Analysis &\nThreshold Calibration"]
    C -->|"Empirical Boundaries"| D["Poor Driving Meter\n(100 - Penalties)"]
    D -->|"Safety Score & Badges"| E["Rider & Admin App"]
```

---

## 2. Functional Requirements (FR) — Plain English

### Phase 1: Configurable Data Collection & Calibration (Current Phase)

* **FR-1: Configurable Event Surveillance**
  * The Admin portal shall provide individual ON/OFF toggles and sensitivity sliders for the 4 primary kinematic maneuvers:
    1. **Hard Braking** (Longitudinal deceleration)
    2. **Speed Breakers & Road Anomalies** (Vertical heave & pitch oscillation)
    3. **Steep / Reckless Turning** (Lateral roll & centripetal tilt)
    4. **Overspeeding** (GPS velocity vs. road class threshold)
  * If a monitor is toggled OFF, the system shall ignore trigger events for that class while continuing raw sensor logging.

* **FR-2: Dynamic Threshold Adjustment**
  * Admins shall be able to modify detection thresholds directly from the UI without flashing firmware:
    * *Braking Threshold:* Default `-0.35g` (Adjustable `-0.15g` to `-0.80g`).
    * *Bump Impulse Threshold:* Default `+0.45g` vertical delta (Adjustable `+0.20g` to `+1.00g`).
    * *Tilt / Turn Threshold:* Default `22.0°` (Adjustable `10.0°` to `45.0°`).
    * *Speed Limit:* Default `45.0 km/h` (Adjustable `20.0 km/h` to `80.0 km/h`).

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

---

### Phase 2: Poor Driving Meter / Reckless Driving Index (Production Phase)

* **FR-6: Real-time Trip Safety Scoring (100-Point Model)**
  * Every trip starts with an initial score of `100.0`.
  * Minor, moderate, and severe violations deduct points according to a weighted penalty rubric.
  * Trips maintaining safe driving over sustained periods earn slow score recovery (+1 point per 5 minutes of clean driving, up to 100).

* **FR-7: Safety Tier Classification**
  * The meter translates the score into 4 intuitive categories:
    * **90 – 100:** *Smooth & Safe* (Green)
    * **75 – 89:** *Moderate / Acceptable* (Blue)
    * **50 – 74:** *Aggressive Driving* (Orange / Amber)
    * **Below 50:** *Reckless Driving Alert* (Red / Flashing)

* **FR-8: Event Geotagging & Trip Replay**
  * When a violation triggers, its exact GPS location, peak sensor values, and snapshot speed shall be pinned as interactive markers along the journey route on the map.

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

---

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

| Feature | Hard Brake | Speed Breaker | Pothole / Rough Patch | Steep Turn / Swerve |
| :--- | :--- | :--- | :--- | :--- |
| **Primary Axis** | Longitudinal ($A_z$) | Vertical ($A_x$) + Pitch ($\theta$) | Vertical ($A_x$) Spike | Lateral ($A_y$) + Roll ($\phi$) |
| **Speed Change** | Rapid Drop ($\Delta v > 15\text{ km/h}$) | Moderate Drop ($\Delta v < 8\text{ km/h}$) | Minimal / None | Maintained or Accelerating |
| **Duration** | Long ($1.5 - 3.0\text{ s}$) | Medium ($0.6 - 1.5\text{ s}$) | Ultra-short ($0.05 - 0.2\text{ s}$) | Medium ($1.0 - 2.5\text{ s}$) |
| **Pitch Pattern** | Nose drops down | Nose up, crest, nose down | Sharp downward dip | Neutral pitch, heavy roll |

---

## 5. Poor Driving Meter: Algorithmic Architecture

The **Reckless Driving Index (RDI)** provides an objective, transparent score:

$$\text{Trip Safety Score} = 100 - \sum_{i=1}^{k} \left( W_{\text{type}} \times S_{\text{severity}} \times M_{\text{speed}} \right) + R_{\text{recovery}}$$

### Penalty Weights Table

| Violation Event | Severity Factor ($S$) | Weight ($W$) | Multiplier Condition ($M$) |
| :--- | :--- | :--- | :--- |
| **Hard Braking** | Deceleration $> 0.4g$ | $4$ points | $\times 1.5$ if speed $> 40\text{ km/h}$ |
| **Severe Hard Braking**| Deceleration $> 0.65g$ | $8$ points | Emergency stop penalty |
| **Steep Turn / Swerve**| Tilt $> 25^\circ$ or Lat $> 0.4g$ | $6$ points | $\times 2.0$ if speed $> 35\text{ km/h}$ |
| **Speed Breaker Shock**| Vertical $> 0.6g$ while speeding | $3$ points | Ignored if speed $< 15\text{ km/h}$ |
| **Overspeeding** | Per 10-sec block over limit | $2$ points | Increases with $\Delta v_{\text{overspeed}}$ |

> [!TIP]
> **Protecting Against Local Road Flaws (Pothole Immunity):**
> On rough roads, a pothole produces huge vertical $g$-spikes. To avoid penalizing a good driver who simply hit an unavoidable road defect, **only penalize vertical spikes if the driver entered the bump while overspeeding**. If the vehicle was moving below $15\text{ km/h}$, the bump is classified as **"Road Defect"** rather than **"Poor Driving"**.

---

## 6. Initial Admin Page Workflow

1. **Driver & Vehicle Selector:** Admin selects a driver profile (e.g., `Driver #04 - Bike A`).
2. **Configuration Drawer:** A panel with 4 switches:
   - `[x] Monitor Hard Brakes` $\rightarrow$ Slider `[-0.35g]`
   - `[x] Monitor Speed Breakers` $\rightarrow$ Slider `[+0.45g]`
   - `[x] Monitor Steep Turns` $\rightarrow$ Slider `[22°]`
   - `[x] Monitor Overspeeding` $\rightarrow$ Slider `[45 km/h]`
3. **Dual-View Stage:**
   - **Left:** Calibration & Trigger Guide (shows test steps & "Start Record" button).
   - **Right:** Real-time Telemetry Gauges with dynamic threshold marker lines.
4. **Live Incident Log:** An auto-scrolling event ticker showing timestamped breaches as they occur.
5. **Batch Action Bar:** One-click `Export CSV` and `Sync Config to Tracker`.
