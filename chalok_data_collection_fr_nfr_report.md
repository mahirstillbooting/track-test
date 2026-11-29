# Project Chalok: Data Collection & Feasibility Requirements Report (FR & NFR)

> **Target Vehicle:** Electric 3-Wheeled Auto-Rickshaws (EasyBikes / Mishuk in Bangladesh)  
> **Current Project Stage:** Phase 1 — Raw Data Collection, Field Recording & Hardware Feasibility  
> **Future Dynamic Feature:** Poor Driving Indicator / Meter (Unsettled; boundaries to be determined after data collection)

---

## 1. Project Context & Current Reality

Project Chalok is an IoT tracking and telemetry system built specifically for **electric 3-wheeled auto-rickshaws** operating in Bangladesh. 

### What Is Currently Decided & Implemented:
* **Target Vehicle:** Electric 3-wheelers (delta chassis: 1 front wheel, 2 rear wheels with rear battery weight).
* **Hardware Stack:** ESP32 microcontroller, u-blox NEO-M8N GPS, MPU-6050 6-DoF accelerometer/gyroscope, MicroSD card module (SPI), 16x2 I2C LCD, 4 physical diagnostic LEDs, and tactile push buttons.
* **Current Software Features:** Live GPS location tracking, ride sharing toggle (Active/Standby), LCD instrument display, and a web-based **Kinematic Motion Lab & Data Logger**.

### What Is NOT Decided Yet (The Poor Driving Meter is Unsettled):
* **No Fixed Thresholds:** We have **NOT** finalized or locked in any specific numerical values for hard braking, potholes, sharp turns, or speed bumps.
* **No Hardcoded Formulas:** None of the mathematical weights, penalty points, or equations are fixed.
* **Current Purpose:** We are strictly in the **raw data recording and collection phase**. The entire "Poor Driving Indicator / Meter" is a completely dynamic placeholder that will be defined and configured only after we collect and analyze enough real-world auto-rickshaw runs on Dhaka roads.

---

## 2. Real-World Engineering Problems Raised

Before designing the software requirements, the system must resolve several major physical and network constraints:

```mermaid
flowchart TD
    subgraph Problems ["Real-World Engineering Challenges"]
        P1["1. High-Frequency Events\n(Bumps & brakes occur in 100ms - 1s)"]
        P2["2. Modem Heat & Temp Rise\n(Continuous radio TX overheats ESP32/modem)"]
        P3["3. Battery Drain & Power Loss\n(100% radio on-time drains vehicle battery)"]
        P4["4. Cloud Server Overload\n(Flooding Firebase with 10-20 req/s exhausts quotas)"]
        P5["5. Cellular Dead Zones\n(Signal drops in underpasses lose live points)"]
    end

    subgraph Solution ["Feasible Hardware Architecture"]
        S1["Local MicroSD Card Logging\n• High speed: 10 Hz (every 100ms)\n• Power: < 10 mA (Negligible)\n• Heat: Zero thermal rise\n• Captures 100% of micro-spikes"]
        S2["Paced Cloud Telemetry\n• Interval: 3.0 Seconds\n• Radio Duty Cycle: ~3%\n• Keeps modem completely cool\n• Prevents server request flooding"]
    end

    Problems --> Solution
```

### Problem 1: Fast Road Events vs. 3-Second Transmission Gap
* Road shocks (potholes, brick road edges) take **$50\text{–}150\text{ ms}$**. 
* Emergency braking takes **$1.0\text{–}2.0\text{ seconds}$**.
* If the ESP32 only sends a single instantaneous snapshot to the cloud every 3 seconds, any sudden event that occurs between second 1 and second 2 is completely missed.

### Problem 2: Modem Overheating & Temperature Rise
* If the ESP32 tries to send every micro-reading over Wi-Fi/Cellular continuously at 10 Hz (every 100ms), the radio transmitter runs at a **100% duty cycle**.
* Continuous RF transmission generates intense heat, driving PCB temperatures past **$65^\circ\text{C} - 75^\circ\text{C}$** and causing thermal throttling or hardware lockups.

### Problem 3: Power Loss & Battery Drain
* An active Wi-Fi/cellular radio draws **$180\text{–}250\text{ mA}$** during transmission bursts.
* Leaving the radio continuously active drains battery reserves rapidly.

### Problem 4: Server Request Flooding & Cloud Costs
* Streaming raw sensor data continuously over HTTP/WebSockets to Firebase creates **thousands of requests per minute per vehicle**, rapidly exhausting database bandwidth, hitting connection limits, and causing network packet drops.

### Problem 5: Signal Drops in Urban Dead Zones
* Auto-rickshaws frequently pass under flyovers, bridges, or dense alleyways where cellular/Wi-Fi signal drops. Real-time points sent only over the cloud during these moments are permanently lost.

---

## 3. The Feasible Hardware Strategy: Local SD + Paced Cloud

To solve the heat, power, server, and data-loss problems simultaneously:

1. **Instant Local MicroSD Storage (High-Speed / Low Power):**
   * The ESP32 writes raw sensor readings directly to the MicroSD card at high frequency (every 100ms).
   * Writing to an SD card takes **under $2\text{ ms}$** and draws **under $10\text{ mA}$**.
   * It produces **zero RF heat**, consumes almost no battery, and captures 100% of micro-bumps with millisecond timestamps.
2. **Paced Cloud Updates (Every 3.0 Seconds):**
   * The ESP32 sends a lightweight update to the cloud only once every 3.0 seconds.
   * This keeps the radio duty cycle at only **$\sim 3\%$**, allowing the modem to stay cool, saving over 80% battery power, and preventing cloud request flooding.
3. **Windowed Peak Tracking:**
   * During the 3-second gap, the ESP32 internally remembers the highest bump shock and hardest brake that occurred. When the 3-second cloud packet is sent, it includes these peak values so the cloud map still knows an event happened.

---

## 4. Simple Functional Requirements (FR)

### Settled Requirements (Current Data Collection & Lab System)

* **FR-1: Raw Sensor & GNSS Data Acquisition**
  * The ESP32 shall continuously read 6-DoF inertial motion ($A_x, A_y, A_z$ acceleration, tilt, roll, pitch) from the MPU-6050 and location/speed from the u-blox NEO-M8N GPS.
  * Axis directions remain uncommitted; the software shall allow mapping vehicle motions (forward/backward, turns, bumps) to physical sensor axes based on how the device is installed.

* **FR-2: High-Speed MicroSD Raw Logging**
  * Whenever live tracking is active, the ESP32 shall automatically append raw time-series sensor samples directly into a CSV file (`/chalok_log.csv`) on the MicroSD card.
  * If no SD card is inserted, the tracker shall continue operating in cloud mode without crashing.

* **FR-3: Paced Cloud Transmission (3.0s Interval)**
  * To prevent modem overheating and server overload, the tracker shall transmit live telemetry to Firebase once every 3.0 seconds.
  * The transmission shall include current coordinates, speed, and the peak sensor values observed during that 3-second interval.

* **FR-4: Admin Kinematic Motion Lab (Initial Testing View)**
  * The Admin web application shall provide an interactive testing tab where admins can trigger labeled test runs (e.g., "Speed Breaker Run", "Hard Brake Run") while driving an auto-rickshaw.
  * The page shall display live sensor values so admins can visually observe raw physical readings during field tests.

* **FR-5: Raw Dataset Export**
  * Admins shall be able to download recorded test runs as standard CSV files with a single click for offline study in Excel or Python.

---

### Unsettled / Dynamic Requirements (Future Poor Driving Indicator)

* **FR-6: Dynamic & Unsettled Poor Driving Evaluation**
  * The Poor Driving Indicator / Meter is **NOT hardcoded**. All threshold numbers, equation formulas, and penalty weights remain fully dynamic placeholders.
  * Admins will have full freedom to choose which parameters count (e.g., toggle hard brakes, speed bumps, sharp turns, or overspeeding ON or OFF) and set their trigger values **only after reviewing the raw collected datasets**.
  * The entire Poor Driving page and evaluation logic shall remain completely configurable.

---

## 5. Simple Non-Functional Requirements (NFR) — Feasibility

* **NFR-1: Thermal Safety (No Modem Overheating)**
  * The Wi-Fi/cellular radio duty cycle shall not exceed $5\%$ during continuous tracking.
  * The microcontroller and modem operating temperature rise shall remain below $+5^\circ\text{C}$ over ambient during 4 hours of continuous operation, eliminating thermal throttling.

* **NFR-2: Power & Battery Conservation**
  * The on-vehicle tracker hardware shall maintain a low average current draw ($\le 45\text{ mA}$ average) to prevent draining the vehicle's battery.

* **NFR-3: Server Request Throttling**
  * Cloud update requests shall be strictly limited to 1 request per vehicle every 3.0 seconds, preventing Firebase connection limits or database quota exhaustion.

* **NFR-4: Zero Data Loss on the Edge (Black Box Storage)**
  * The MicroSD card logging shall capture high-speed events locally regardless of cellular network status, ensuring zero data loss during dead zones (underpasses, flyovers).

* **NFR-5: Non-Blocking Firmware Stability**
  * MicroSD writing and network communication must run asynchronously on non-blocking timers (`millis()`), ensuring the ESP32 never hangs, freezes, or triggers hardware watchdog reboots.
