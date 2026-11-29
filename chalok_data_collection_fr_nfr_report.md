# Project Chalok: Data Collection, ML Model Training & Poor Driving Meter Subsystem (FR & NFR Report)

> **Document Type:** Subsystem Requirements Specification (FR & NFR) and Machine Learning Training Manual  
> **Subsystem Scope:** Kinematic Telemetry, Hardware Thermal Feasibility, Edge MicroSD Logging, Signal Preprocessing, ML Model Training, and Admin-Configurable Poor Driving Meter  
> **Target Vehicle:** Electric 3-Wheeled Auto-Rickshaws (EasyBikes / Mishuk in Bangladesh)  
> **Current Lifecycle Stage:** Phase 1 (Raw Data Collection & Hardware Feasibility) $\rightarrow$ Phase 2 (Offline Model Training & Driving Meter Finalization)

---

## 1. Subsystem Scope & Current Project Reality

> [!NOTE]
> **Subsystem Scope Clarification:** This document specifies the **Data Collection, Telemetry Processing, Machine Learning Model Training, and Poor Driving Meter Web Page Subsystem**. It is not the entire general software requirements specification for the Chalok mobile passenger platform (such as fares, rider booking, and map routing), but the dedicated technical specification for vehicle motion intelligence.

### 1.1 What Is Currently Settled (Phase 1 Reality):
* **Target Vehicle:** Electric 3-wheeled auto-rickshaws (delta chassis: 1 front wheel, 2 rear wheels with rear 48V lead-acid battery packs).
* **Hardware Architecture:** ESP32 microcontroller, u-blox NEO-M8N GNSS, MPU-6050 6-DoF accelerometer/gyroscope, MicroSD card SPI logging module, 16x2 I2C LCD, 4 physical diagnostic LEDs, and tactile buttons.
* **Current Operational Features:** Live GPS location streaming, active/standby ride tracking toggle, physical LED diagnostics, LCD telemetry display, and the web-based **Kinematic Motion Lab & Data Logger**.

### 1.2 What Is Currently Unsettled & Dynamic (Future ML / Driving Meter):
* **Thresholds Are Not Fixed:** No hardcoded numerical values exist for potholes, braking limits, or tilt angles.
* **Axis Mappings Are Not Fixed:** Forward/backward surge, lateral sway, and vertical heave depend on physical mounting and remain software-configurable.
* **Poor Driving Meter Is Uncommitted:** The scoring formulas, penalty point weights, and classification boundaries are dynamic placeholders. They will be finalized **only after collecting and training models on real-world raw datasets**.

---

## 2. Real-World Engineering Problems Raised

Before designing the software pipeline, the subsystem must solve five critical hardware, thermal, and network bottlenecks:

```mermaid
flowchart TD
    subgraph Problems ["Real-World Engineering Bottlenecks"]
        P1["1. High-Frequency Micro-Events\n(Potholes & brakes resolve in 50ms - 1.5s)"]
        P2["2. Modem Heat & Temp Rise\n(10 Hz continuous RF transmission overheats chip > 65°C)"]
        P3["3. Battery Drain & Power Loss\n(100% radio on-time rapidly exhausts vehicle battery)"]
        P4["4. Server Overload & Flooding\n(10-20 req/s per vehicle exhausts Firebase RTDB quotas)"]
        P5["5. Cellular Urban Dead Zones\n(Signal drops in underpasses cause permanent data loss)"]
    end

    subgraph Solution ["Feasible Dual-Rate Strategy"]
        S1["Local MicroSD Edge Black Box\n• High speed: 10 Hz (every 100ms)\n• Latency: < 2 ms | Current: < 10 mA\n• Thermal: Zero RF heat\n• 100% time-series data retention"]
        S2["Paced Cloud Telemetry\n• Broadcast Interval: 3.0 Seconds\n• Radio Duty Cycle: ~3% (Cool Modem)\n• Prevents server flooding & saves battery\n• Carries 3s windowed peak anomalies"]
    end

    Problems --> Solution
```

### Problem 1: Fast Road Events vs. 3-Second Cloud Delay
Road defects (potholes, brick road edges) take **$50\text{–}150\text{ ms}$**. Hard emergency braking peaks in **$600\text{–}1200\text{ ms}$**. If the ESP32 only takes an instantaneous snapshot every 3.0 seconds, critical spikes occurring between second 1 and second 2 are completely missed by cloud listeners.

### Problem 2: Modem Overheating & Thermal Throttling
Streaming raw sensor data over Wi-Fi/Cellular at 10 Hz runs the radio power amplifier at a **100% duty cycle**, driving chip temperatures past **$65^\circ\text{C} - 75^\circ\text{C}$** and causing thermal lockups.

### Problem 3: Power Loss & Battery Drain
An active cellular/Wi-Fi radio draws **$180\text{–}250\text{ mA}$** during transmission bursts. Leaving the radio continuously active drains battery reserves rapidly.

### Problem 4: Server Request Flooding & Cloud Costs
Streaming raw data continuously over HTTP/WebSockets creates thousands of writes per minute per vehicle, rapidly exhausting Firebase bandwidth and connection limits.

### Problem 5: Signal Drops in Urban Dead Zones
When passing under flyovers, bridges, or dense alleyways, cloud connectivity drops. Packets sent only over the cloud during those moments are permanently lost.

---

## 3. The Feasible Hardware Strategy: Dual-Rate Hybrid Architecture

To overcome all five bottlenecks simultaneously, the hardware operates on two decoupled timing tracks:

1. **Instant Local MicroSD Storage (10 Hz / every 100ms):**
   * Appends raw 6-DoF acceleration ($A_x, A_y, A_z$), inclination (Roll, Pitch, Tilt), and GPS coordinates directly into `/chalok_log.csv` over SPI.
   * Write latency is **under $2\text{ ms}$**, current draw is **under $10\text{ mA}$**, and it generates **zero RF heat**, preserving 100% of micro-spikes for offline machine learning.
2. **Paced Cloud Telemetry (Every 3.0 Seconds):**
   * Sends a lightweight JSON heartbeat to Firebase once every 3.0 seconds, dropping radio duty cycle to **$\sim 3\%$**, keeping modems cool, saving over 80% battery power, and preventing server flooding.
3. **3-Second Sliding-Window Peak Synthesis:**
   * During the 3-second gap, the ESP32 internally tracks the highest bump shock and hardest brake that occurred. The 3-second cloud broadcast includes these peak values so live map observers still receive incident alerts.
4. **Dead-Zone Fault Tolerance:**
   * In underpasses where cellular drops, cloud transmission pauses gracefully while the MicroSD black box continues recording uninterrupted.

---

## 4. Subsystem Functional Requirements (FR)

### Phase 1: Settled Requirements (Data Collection & Field Recording)

* **FR-1: Raw Sensor & GNSS Data Acquisition**
  * The ESP32 shall read 6-DoF inertial motion ($A_x, A_y, A_z$, tilt, roll, pitch) from the MPU-6050 and location/speed from the u-blox NEO-M8N GPS.
  * Axis directions remain uncommitted; the software shall allow mapping vehicle motions (forward/backward surge, lateral sway, vertical heave) to physical sensor axes based on device installation.

* **FR-2: High-Speed MicroSD Raw Logging**
  * Whenever live tracking is active, the ESP32 shall automatically append raw time-series sensor samples directly into `/chalok_log.csv` on the MicroSD card.
  * If no SD card is inserted, the tracker shall continue operating in cloud mode without crashing.

* **FR-3: Paced Cloud Transmission (3.0s Interval)**
  * To prevent modem overheating and server overload, the tracker shall transmit live telemetry to Firebase once every 3.0 seconds, carrying coordinates, speed, and 3-second peak event summaries.

* **FR-4: Admin Kinematic Motion Lab (Initial Testing View)**
  * The Admin web application shall provide an interactive testing tab where admins can trigger labeled test runs (e.g., "Speed Breaker Run", "Hard Brake Run") while driving an auto-rickshaw.
  * The page shall display live sensor values so admins can visually observe raw physical readings during field tests.

* **FR-5: Raw Dataset Export**
  * Admins shall be able to download recorded test runs as standard RFC 4180 CSV files with a single click for offline study in Excel or Python.

---

### Phase 2: Future Requirements (Data Analysis, Model Training & Driving Meter)

* **FR-6: Signal Preprocessing & Motor Noise Rejection Engine**
  * The analysis pipeline shall isolate $15\text{–}40\text{ Hz}$ e-rickshaw motor cogging, chain slap, and differential gear noise from true $0.8\text{–}7.0\text{ Hz}$ vehicle suspension heaves using digital low-pass filtering.
  * The engine shall extract dynamic Earth-referenced gravity vectors to eliminate mounting tilt bias.

* **FR-7: Kinematic Feature Extraction Pipeline**
  * The system shall process continuous raw logs over a sliding time window $W = 1.0\text{ s}$ (50% overlap), extracting mathematical features including vertical jerk ($da/dt$), windowed RMS energy, peak-to-peak amplitude, and centripetal lateral acceleration.

* **FR-8: Supervised Machine Learning Classifier Training**
  * The system shall utilize labeled test datasets collected from the Motion Lab to train lightweight supervised classifiers (e.g., Decision Trees, Random Forests, or TinyML models) to categorize events into:
    1. *Normal Cruising*
    2. *Hard Braking / Panic Deceleration*
    3. *Severe Pothole Impact*
    4. *Dangerous 3-Wheeler Rollover Turn*
    5. *Low-Speed Road Anomaly Crawl* (Infrastructure defect, zero driver penalty)

* **FR-9: 100% Admin-Configurable Poor Driving Meter Web Page**
  * The Poor Driving Meter web interface shall dynamically consume model predictions or calibrated threshold rules.
  * Admins shall have full freedom to:
    1. Choose which parameters affect driving poorness (toggle braking, bumps, turns, or speeding ON/OFF).
    2. Assign custom penalty weights (-2, -5, -10 points).
    3. Define safety score tiers (Smooth, Moderate, Aggressive, Reckless).
    4. Save custom vehicle configuration profiles directly to cloud settings.

---

## 5. Subsystem Non-Functional Requirements (NFR) — Feasibility

* **NFR-1: Thermal Safety (No Modem Overheating)**
  * Wi-Fi/cellular radio duty cycle shall not exceed $5\%$ during continuous tracking.
  * Microcontroller and modem temperature rise shall remain below $+5^\circ\text{C}$ over ambient during 4 hours of continuous operation, eliminating thermal throttling.

* **NFR-2: Power & Battery Conservation**
  * The on-vehicle tracker hardware shall maintain a low average current draw ($\le 45\text{ mA}$ average) to prevent draining the vehicle battery.

* **NFR-3: Server Request Throttling**
  * Cloud update requests shall be strictly limited to 1 request per vehicle every 3.0 seconds, preventing Firebase connection limits or database quota exhaustion.

* **NFR-4: Zero Data Loss on the Edge (Black Box Storage)**
  * MicroSD card logging shall capture high-speed events locally regardless of cellular network status, ensuring zero data loss during dead zones (underpasses, flyovers).

* **NFR-5: Non-Blocking Firmware Stability**
  * MicroSD writing and network communication must run asynchronously on non-blocking timers (`millis()`), ensuring the ESP32 never hangs, freezes, or triggers hardware watchdog reboots.

* **NFR-6: ML Inference Efficiency (Edge / Cloud Feasibility)**
  * Trained classification models running on cloud workers or edge devices shall execute feature extraction and prediction within $< 25\text{ ms}$ per 1-second window.

---

## 6. Data Analysis & Model Training Manual: What to Do Later

Once sufficient raw field runs have been gathered via the Motion Lab, follow this structured methodology adapted from the project feasibility studies:

```mermaid
flowchart LR
    A["Raw MicroSD Logs\n(/chalok_log.csv @ 10 Hz)"] --> B["1. Signal Preprocessing\n(Gravity EMA + 7Hz Low-Pass)"]
    B --> C["2. Sliding Window Segmentation\n(W = 1.0s, 50% Overlap)"]
    C --> D["3. Feature Extraction\n(Jerk, RMS, Tilt, Centripetal)"]
    D --> E["4. Supervised ML Training\n(Decision Tree / Random Forest)"]
    E --> F["5. Evaluated Model Rules\n→ Fed into Admin Driving Meter"]
```

### 6.1 Step 1: Signal Preprocessing Pipeline

Raw MEMS data from an electric auto-rickshaw cannot be fed directly into an ML model. It requires two cleaning steps:

#### A. Gravity Vector Extraction (Orientation Invariance)
Because the device may be installed on the rickshaw at an angle, static $1.0g$ gravity bleeds into horizontal axes. Extract the dynamic gravity vector $\vec{g}_{\text{est}}$ using an Exponential Moving Average (EMA, $\alpha = 0.98$):
$$\vec{g}_{\text{est}}[t] = \alpha \vec{g}_{\text{est}}[t-1] + (1 - \alpha) \vec{a}_{\text{raw}}[t]$$
$$\hat{g} = \frac{\vec{g}_{\text{est}}}{||\vec{g}_{\text{est}}||}$$
$$a_{\text{vertical}}[t] = (\vec{a}_{\text{raw}}[t] \cdot \hat{g}) - 1.0g$$
*Result:* $a_{\text{vertical}}$ measures pure vertical road bump/drop forces regardless of device mounting tilt!

#### B. Motor Rattle Separation (7.0 Hz Low-Pass Filter)
Electric rickshaws exhibit continuous mechanical vibration between **$15\text{ Hz}$ and $40\text{ Hz}$** from motor cogging and chain slap. Conversely, real chassis heave and suspension motion occur at **$0.8\text{ Hz}$ to $7.0\text{ Hz}$**.
Apply a 2nd-order digital Butterworth low-pass filter with cutoff frequency $f_c = 7.0\text{ Hz}$ to eliminate mechanical rattle while leaving bump impulses intact.

---

### 6.2 Step 2: Kinematic Feature Engineering Manual

From each 1.0-second window ($W = 1.0\text{ s}$, 50% overlap), extract these 10 core features:

| Feature Name | Mathematical Formula | Physical Significance | Target Anomaly Sensitivity |
| :--- | :--- | :--- | :--- |
| **Peak-to-Peak Vert ($\Delta a_z$)** | $\max(a_{\text{vert}}) - \min(a_{\text{vert}})$ | Total vertical shock excursion | High for speed bumps and potholes ($>1.5g$) |
| **Vertical Jerk ($J_{\text{vert}}$)** | $\max(|\Delta a_{\text{vert}} / \Delta t|)$ | Rate of vertical acceleration change | Extremely high for potholes ($>18g/\text{s}$); moderate for bumps |
| **Windowed RMS ($RMS_z$)** | $\sqrt{\frac{1}{N} \sum a_{\text{vert}}^2}$ | Total vertical vibration energy | Identifies continuous rough/broken brick road crawling |
| **Pitch Angular Peak ($\omega_{\text{pitch}}$)** | $\max(|g_{\text{pitch}}|)$ | Pitching rotation velocity ($^\circ/\text{s}$) | Highest for speed bumps as front wheel climbs hump |
| **Zero Crossing Rate ($ZCR_z$)** | Sign changes of $a_{\text{vert}} / N$ | Oscillation frequency | Distinguishes gravel rattle (high ZCR) from single bump |
| **Minimum Vert Accel ($a_{z,\min}$)** | $\min(a_{\text{vert}})$ | Depth of initial freefall drop | Negative dip ($<-0.5g$) indicates wheel entering pothole void |
| **Longitudinal Decel ($a_{\text{long}}$)** | Mean negative surge over $300\text{ ms}$ | Sustained braking force | Identifies hard panic braking ($<-0.40g$) |
| **Centripetal Lat ($a_{\text{lat}}$)** | $\max(|a_{\text{lat}}|)$ | Lateral cornering acceleration | Identifies dangerous turns risking 3-wheel rollover ($>0.35g$) |
| **GNSS Speed ($V_{\text{mean}}$)** | Mean $v_{\text{gps}}$ over window | Vehicle ground velocity | Essential gate: Decouples crawling from reckless overspeeding |
| **Heave-Pitch Correlation** | $\text{corr}(a_{\text{vert}}, g_{\text{pitch}})$ | Upward heave with backward pitch | Distinct signature of ascending an asphalt speed breaker |

---

### 6.3 Step 3: Machine Learning Model Training Guide

Once the labeled CSV runs are converted into feature vectors, train supervised machine learning models:

#### A. Model Selection: Interpretable & Edge-Executable
1. **Decision Trees (CART) & Random Forests:**
   * **Why Recommended:** High interpretability, non-linear feature handling, and easy conversion into nested `if-else` rules that can run directly inside the admin browser or on an ESP32.
2. **Support Vector Machines (SVM with RBF Kernel):**
   * Excellent decision boundaries for distinguishing potholes vs. speed bumps in high-dimensional feature space ($J_{\text{vert}}$ vs. $\omega_{\text{pitch}}$).
3. **Gradient Boosting (XGBoost / LightGBM):**
   * Ideal benchmark for maximum classification accuracy during offline academic evaluation.

#### B. Training Workflow
1. **Train/Test Split:** Partition runs into 70% training, 15% validation, and 15% holdout test set (split by distinct road runs to prevent data leakage).
2. **K-Fold Cross Validation:** Use 5-fold cross-validation across diverse drivers.
3. **Evaluation Metrics:**
   * Evaluate **Confusion Matrix**, **Precision**, **Recall**, and **F1-Score**.
   * Prioritize high precision on "Reckless Driving" so drivers are never falsely penalized for normal driving.

---

### 6.4 Step 4: Real-World Ambiguity & Edge-Case Rules

To ensure academic and practical defensibility, the model must incorporate four real-world disambiguation rules:

1. **Traffic Nudges vs. Road Bumps:**
   * In tight Dhaka jams, rickshaws nudge bumper-to-bumper at creeping speeds ($<4\text{ km/h}$).
   * *Differentiation:* Collisions produce pure horizontal shock ($A_{\text{long}}$ or $A_{\text{lat}}$) with zero vertical displacement ($a_{\text{vert}} \approx 0$) and zero pitch. Road obstacles always produce vertical heave.
2. **Passenger Boarding & Weight Shifting:**
   * Passengers boarding or shifting weight cause frame tilt.
   * *Differentiation:* Passenger motion occurs at very low frequency ($<0.5\text{ Hz}$), low jerk ($<2.0g/\text{s}$), and almost exclusively when speed is near zero ($v_{\text{gps}} < 3\text{ km/h}$). Anomaly detection is gated to $v_{\text{gps}} \ge 6\text{ km/h}$.
3. **Tire Pressure Variations (Soft vs. Overinflated Tires):**
   * Underinflated tires act as shock absorbers; hard tires transmit sharp spikes.
   * *Mitigation:* Models track a running baseline of $RMS_z$ over the previous 60 seconds and evaluate anomalies relative to the baseline (Relative Excursion Ratio).
4. **Defensive Emergency Braking vs. Reckless Braking:**
   * If a pedestrian steps out and a driver brakes hard to avoid a crash, it is defensive driving, not reckless driving.
   * *Mitigation:* Emergency braking without preceding overspeeding incurs zero demerit penalties.

---

### 6.5 Step 5: Transition into the Admin Poor Driving Meter

Once models are validated and boundaries are proven:
1. The extracted feature rules or model weights are exported as a JSON configuration profile.
2. The **Poor Driving Meter Web Page** loads this profile into the Admin portal.
3. The Admin can inspect individual driver scores, adjust sensitivity sliders, toggle penalty types ON/OFF, and observe trip safety ratings updated in real time.
