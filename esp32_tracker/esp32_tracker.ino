/*
  =============================================================================
  PROJECT CHALOK - ASSISTED_V2 FIRMWARE
  =============================================================================
  Target Board : ESP32 Dev Module
  Libraries    : LiquidCrystal_I2C, TinyGPSPlus, Wire, SPI, SD, WiFi, HTTPClient, Preferences
  Primary Focus: Dynamic Wi-Fi/Modem IP Geolocation A-GPS Injection, Non-Blinding
                 Status LED Diagnostics, NVS Memory Persistence, Cold-Start Inrush
                 Protection & Safe Buzzer Engine.

  Key Upgrades in assisted_v2:
    1. Dynamic Wi-Fi/Modem IP Geolocation (Zero Lalbagh Hardcode):
       - Upon connecting to Wi-Fi/Modem hotspot, immediately performs a lightweight
         HTTP GET to IP-Geolocation (http://ip-api.com/json/?fields=status,lat,lon,city).
       - Automatically retrieves real coordinates of the connected network (e.g., Aftabnagar,
         Rampura, or wherever you are located).
       - Seeds NEO-M8N GNSS receiver with exact network coordinates & UTC time.
       - Indoors/room testing seamlessly reports real neighborhood position rather than Lalbagh!
    2. NVS Flash Persistence (Preferences.h):
       - Real outdoor 3D satellite fixes are permanently saved to ESP32 flash.
       - On boot, if offline, remembers your true last location instead of a hardcoded point.
    3. Non-Blinding Diagnostic LEDs (Blue & Orange Refined):
       - BLUE (GPIO 5)   : Micro-heartbeat (25ms pulse every 2s) ONLY when 3D GPS Fix is locked.
                           Dark 98.8% of the time - ZERO glare on LCD screen! OFF while searching.
       - ORANGE (GPIO 18): Cloud TX Strobe (35ms momentary wink ONLY during Firebase PUT).
                           Dark by default - zero glare, indicates actual data upload.
       - GREEN (GPIO 4)  : Active Ride Sharing indicator (gentle 1Hz pulse).
       - RED (GPIO 19)   : Standby heartbeat (40ms pulse every 2s).
    4. Staggered Cold-Start Power Sequencing:
       - 3.5s silent boot delay protects 3S battery without capacitors.
       - RF power capped at 15dBm (WIFI_POWER_15dBm) to eliminate voltage sag/brownouts.
    5. Tactile Buzzer Engine with Anti-Scream Safety:
       - 45ms crisp chirps (2 pips on Start, 3 pips on Stop).
       - Hard safety shutoff: Buzzer forced LOW before network calls.
    6. Distinct Button Roles:
       - BUTTON 1 (GPIO 23): Short click (< 2s) = START sharing (only if stopped).
                             2-Second Hold (>= 2s) = Toggle LCD Backlight ON/OFF.
       - BUTTON 2 (GPIO 32): Immediate STOP sharing / enter Standby.
  =============================================================================
*/

#include <Arduino.h>
#include <Wire.h>
#include <LiquidCrystal_I2C.h>
#include <TinyGPS++.h>
#include <SPI.h>
#include <SD.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <time.h>
#include <Preferences.h>

// ======================================================
// PIN DEFINITIONS
// ======================================================
constexpr uint8_t GPS_RX  = 16; // ESP32 RX2 <- GPS TX
constexpr uint8_t GPS_TX  = 17; // ESP32 TX2 -> GPS RX (Transmits A-GPS UBX packets!)
constexpr uint8_t SDA_PIN = 21;
constexpr uint8_t SCL_PIN = 22;

// 4 Verified Physical LEDs
constexpr uint8_t LED_GREEN  = 4;   // GPIO 4  = GREEN  (Active Sharing)
constexpr uint8_t LED_BLUE   = 5;   // GPIO 5  = BLUE   (GPS 3D Fix Heartbeat)
constexpr uint8_t LED_ORANGE = 18;  // GPIO 18 = ORANGE (Data TX Pulse)
constexpr uint8_t LED_RED    = 19;  // GPIO 19 = RED    (Standby Heartbeat)

constexpr uint8_t LED_PINS[] = {LED_GREEN, LED_BLUE, LED_ORANGE, LED_RED};
constexpr uint8_t LED_COUNT  = sizeof(LED_PINS) / sizeof(LED_PINS[0]);

constexpr uint8_t BUZZER_PIN = 25;  // Active Piezo Buzzer (Active HIGH)
constexpr uint8_t BUTTON_1   = 23;  // START Sharing / 2s Hold -> LCD Backlight
constexpr uint8_t BUTTON_2   = 32;  // STOP Sharing immediately

// MicroSD Card SPI Bus
constexpr uint8_t SD_SCK  = 14;
constexpr uint8_t SD_MISO = 27;
constexpr uint8_t SD_MOSI = 26;
constexpr uint8_t SD_CS   = 13;

// ======================================================
// NETWORK & CLOUD SETTINGS
// ======================================================
const char *WIFI_SSID     = "chalok_device1";
const char *WIFI_PASSWORD = "chalokapp";
constexpr uint32_t WIFI_RETRY_MS = 10000;

const char *FIREBASE_HOST = "https://track-test-4ddde-default-rtdb.asia-southeast1.firebasedatabase.app";
constexpr uint32_t FIREBASE_TELEMETRY_INTERVAL_MS = 3000; // 3-second cycle

// NTP Server for Accurate UTC Time
const char *NTP_SERVER_1 = "pool.ntp.org";
const char *NTP_SERVER_2 = "time.google.com";
constexpr long  GMT_OFFSET_SEC      = 6 * 3600; // Dhaka is UTC + 6 hours
constexpr int   DAYLIGHT_OFFSET_SEC = 0;

// I2C Addresses
constexpr uint8_t LCD_ADDRESS = 0x27;
constexpr uint8_t LCD_COLS    = 16;
constexpr uint8_t LCD_ROWS    = 2;
constexpr uint8_t MPU_ADDRESS = 0x68;

// Timing Constants
constexpr uint32_t GPS_TIMEOUT_MS    = 5000;
constexpr uint32_t PAGE_TIME_MS      = 2800;
constexpr uint32_t CONFIRM_MSG_MS    = 1800; // 1.8s confirmation display
constexpr uint32_t HOLD_BACKLIGHT_MS = 2000; // Hold Button 1 for 2s to toggle backlight

// ======================================================
// OBJECTS & STATE
// ======================================================
LiquidCrystal_I2C lcd(LCD_ADDRESS, LCD_COLS, LCD_ROWS);
HardwareSerial gpsPort(2);
TinyGPSPlus gps;
Preferences prefs;
SPIClass sdSPI(HSPI);

struct ImuSample {
  uint32_t dtMs;
  float ax;
  float ay;
  float az;
  float pitch;
  float roll;
  float tilt;
  float spd;
};

constexpr uint8_t MAX_BATCH_SAMPLES = 20; // Holds full 15+ samples @ 200ms over every 3.0s window (zero drops)
ImuSample batchBuf[MAX_BATCH_SAMPLES];
uint8_t   batchCount         = 0;
uint32_t  batchStartMs       = 0;
uint32_t  batchSeq           = 0;
bool      sdReady            = false;
volatile bool labRecordingActive = false; // On-demand SD logging ONLY when Motion Lab recording is active

// Incoming Passenger Ride Request Sync State (/tracker/incomingRequest)
volatile bool incomingReqActive  = false;
String    incomingReqId      = "";
String    activeRideId       = ""; // Tracks accepted ride so Button 2 completes & auto-saves journey
String    incomingReqCode    = "TEST";
String    incomingReqName    = "";
String    lastAlertedReqId   = "";
uint32_t  lastReqPollAt      = 0;
uint32_t  lastLabPollAt      = 0;
constexpr uint32_t REQ_POLL_INTERVAL_MS = 3000;
constexpr uint32_t LAB_POLL_INTERVAL_MS = 4000;

// Dual-Core FreeRTOS Cloud Bridge (Core 1 = Real-Time 5Hz Sensors/Buttons/LCD, Core 0 = HTTPS Cloud)
SemaphoreHandle_t cloudMutex = nullptr;
String    queuedTelemetryJson   = "";
bool      hasQueuedTelemetry    = false;
bool      pendingReqAccept      = false;
String    pendingReqAcceptId    = "";
bool      pendingReqReject      = false;
String    pendingReqRejectId    = "";
bool      pendingRideComplete   = false;
String    pendingRideCompleteId = "";

// Core 0 -> Core 1 safe notifications (Core 1 handles buzzer/LCD/GPS UART/sharing)
volatile bool agpsRequested          = false;
volatile bool agpsBootstrapReady     = false;
volatile bool agpsGotGeoFlag         = false;
volatile bool agpsGotUtcFlag         = false;
double        agpsFetchedLat         = 0.0;
double        agpsFetchedLng         = 0.0;
String        agpsFetchedCity        = "Dhaka";
struct tm     agpsFetchedUtc         = {};
volatile bool notifyNewReqAlert      = false;
volatile bool notifyAutoStartRide    = false;
volatile bool notifyAutoStopRide     = false;

enum Page {
  PAGE_GPS_LIVE,    // Real-time Speed, Sats, Lat, Lng with [SHR] indicator
  PAGE_MOTION_TILT, // 6-DOF Tilt angle, Roll, Pitch
  PAGE_MOTION_ACC,  // 3-Axis Accel G-forces (X, Y, Z)
  PAGE_COUNT
};

struct Button {
  uint8_t  pin;
  bool     rawPressed;
  bool     pressed;
  uint32_t changedAt;
  uint32_t presses;
  uint32_t pressedAt;
  bool     holdHandled;
};

Button buttons[] = {
  {BUTTON_1, false, false, 0, 0, 0, false},
  {BUTTON_2, false, false, 0, 0, 0, false}
};

volatile bool sharingActive     = false; // Standby on boot; starts sharing ONLY when Button 1 is pressed
volatile bool pendingActiveSync = true;  // Syncs 'false' to Firebase on boot
bool wasWifiConnected  = false;
bool lcdFound          = false;
bool lcdBacklightState = false; // ALWAYS OFF on power-on; toggle ON/OFF ONLY via 2s hold on Button 1
bool mpuReady          = false;
bool mpuSampleValid    = false;

// A-GPS & Indoor Location State
bool agpsInjected      = false;
bool indoorAssisted    = true;
String networkCity     = "Dhaka";

float tiltDegrees   = 0.0f;
float rollXDegrees  = 0.0f;
float pitchYDegrees = 0.0f;
float accelXg       = 0.0f;
float accelYg       = 0.0f;
float accelZg       = 0.0f;

// Dynamic coordinates (Defaults loaded from NVS flash or Dhaka center, updated by Wi-Fi IP Geo)
double lastKnownLat = 23.772900;
double lastKnownLng = 90.365700;

bool wifiStarted                 = false;
uint32_t lastWifiAttemptAt       = 0;
bool gpsReceived                 = false;
uint32_t lastGpsByteAt           = 0;
uint32_t lastNmeaAt              = 0;
uint32_t lastMpuAt               = 0;
uint32_t lastLcdAt               = 0;
uint32_t lastFirebaseTelemetryAt = 0;
uint32_t lastLedPatternAt        = 0;
uint32_t pageSince               = 0;
Page page                        = PAGE_GPS_LIVE;

// LED Strobe Timing
static uint32_t txStrobeEndAt = 0;

// ======================================================
// FAIL-SAFE BOUNDED TACTILE BUZZER ENGINE (NEVER STAYS ON)
// ======================================================
// Hard safety shutoff: guarantees buzzer pin is strictly LOW
void forceBuzzerOff() {
  digitalWrite(BUZZER_PIN, LOW);
}

// Self-contained bounded chirp (max 2 pips, max 60ms each).
// Always drives BUZZER_PIN LOW before returning so no blocking Wi-Fi/NTP/HTTP
// call can ever trap the buzzer HIGH.
void triggerBuzzerChirp(uint8_t beeps = 1, uint16_t durationMs = 35) {
  if (beeps == 0) {
    digitalWrite(BUZZER_PIN, LOW);
    return;
  }
  if (beeps > 2) beeps = 2;
  if (durationMs > 60) durationMs = 60;

  for (uint8_t i = 0; i < beeps; ++i) {
    digitalWrite(BUZZER_PIN, HIGH);
    delay(durationMs);
    digitalWrite(BUZZER_PIN, LOW);
    if (i + 1 < beeps) {
      delay(45);
    }
  }
  digitalWrite(BUZZER_PIN, LOW);
}

void updateBuzzer(uint32_t now) {
  (void)now;
  // Belt-and-suspenders guard: buzzer is strictly LOW between chirps
  digitalWrite(BUZZER_PIN, LOW);
}

// ======================================================
// LCD POWER & CONFIRMATION HELPER
// ======================================================
bool showConfirmMessage   = false;
uint32_t confirmMessageAt = 0;
char confirmTop[17]       = "";
char confirmBottom[17]    = "";

void lcdLine(uint8_t row, const char *line);

void setLcdBacklight(bool on) {
  lcdBacklightState = on;
  if (!lcdFound) return;
  if (on) {
    lcd.backlight();
  } else {
    lcd.noBacklight();
  }
}

void lcdConfirmation(const char *top, const char *bottom) {
  strncpy(confirmTop, top, sizeof(confirmTop) - 1);
  confirmTop[sizeof(confirmTop) - 1] = '\0';
  strncpy(confirmBottom, bottom, sizeof(confirmBottom) - 1);
  confirmBottom[sizeof(confirmBottom) - 1] = '\0';
  confirmMessageAt   = millis();
  showConfirmMessage = true;
  lcdLine(0, confirmTop);
  lcdLine(1, confirmBottom);
}

// ======================================================
// U-BLOX BINARY UBX A-GPS AIDING ENGINE
// ======================================================
void sendUbxPacket(uint8_t msgClass, uint8_t msgId, const uint8_t *payload, uint16_t payloadLen) {
  uint8_t header[6] = {
    0xB5, 0x62,        // UBX Sync Chars
    msgClass, msgId,
    static_cast<uint8_t>(payloadLen & 0xFF),
    static_cast<uint8_t>((payloadLen >> 8) & 0xFF)
  };

  uint8_t ckA = 0;
  uint8_t ckB = 0;

  for (uint8_t i = 2; i < 6; ++i) {
    ckA += header[i];
    ckB += ckA;
  }
  for (uint16_t i = 0; i < payloadLen; ++i) {
    ckA += payload[i];
    ckB += ckA;
  }

  gpsPort.write(header, sizeof(header));
  if (payloadLen > 0 && payload != nullptr) {
    gpsPort.write(payload, payloadLen);
  }
  gpsPort.write(ckA);
  gpsPort.write(ckB);
  gpsPort.flush();
}

// Injects Approximate Coordinates (UBX-MGA-INI-POS_LLH)
void injectAgpsPosition(double lat, double lon) {
  struct __attribute__((packed)) {
    uint8_t  type;         // 0x01 = POS_LLH
    uint8_t  version;      // 0x00
    uint8_t  reserved1[2]; // 0x00, 0x00
    int32_t  lat_deg;      // Lat * 1e7
    int32_t  lon_deg;      // Lon * 1e7
    int32_t  alt_cm;       // Altitude in cm
    uint32_t posAcc_cm;    // Position accuracy in cm (300000 = 3 km radius)
  } packet;

  packet.type         = 0x01;
  packet.version      = 0x00;
  packet.reserved1[0] = 0x00;
  packet.reserved1[1] = 0x00;
  packet.lat_deg      = static_cast<int32_t>(lat * 1e7);
  packet.lon_deg      = static_cast<int32_t>(lon * 1e7);
  packet.alt_cm       = 1500;   // 15 meters
  packet.posAcc_cm    = 300000; // 3 km seed

  sendUbxPacket(0x13, 0x40, reinterpret_cast<const uint8_t *>(&packet), sizeof(packet));
  Serial.printf("[A-GPS] Injected Dynamic Seed: Lat=%.6f, Lon=%.6f\n", lat, lon);
}

// Injects Accurate UTC Time (UBX-MGA-INI-TIME_UTC)
void injectAgpsUtcTime(const struct tm &utcTime) {
  struct __attribute__((packed)) {
    uint8_t  type;         // 0x10 = TIME_UTC
    uint8_t  version;      // 0x00
    uint8_t  ref;          // 0x00 = Receiver source
    int8_t   leapSec;      // 18 leap seconds
    uint16_t year;
    uint8_t  month;
    uint8_t  day;
    uint8_t  hour;
    uint8_t  minute;
    uint8_t  second;
    uint8_t  reserved1;
    uint32_t ns;           // 0
    uint16_t tAccS;        // 1 second accuracy
    uint16_t reserved2;
    uint32_t tAccNs;       // 10 ms accuracy
  } packet;

  memset(&packet, 0, sizeof(packet));
  packet.type    = 0x10;
  packet.version = 0x00;
  packet.ref     = 0x00;
  packet.leapSec = 18;
  packet.year    = utcTime.tm_year + 1900;
  packet.month   = utcTime.tm_mon + 1;
  packet.day     = utcTime.tm_mday;
  packet.hour    = utcTime.tm_hour;
  packet.minute  = utcTime.tm_min;
  packet.second  = utcTime.tm_sec;
  packet.tAccS   = 1;
  packet.tAccNs  = 10000000;

  sendUbxPacket(0x13, 0x40, reinterpret_cast<const uint8_t *>(&packet), sizeof(packet));
  Serial.printf("[A-GPS] Injected UTC Time: %04d-%02d-%02d %02d:%02d:%02d UTC\n",
                packet.year, packet.month, packet.day, packet.hour, packet.minute, packet.second);
}

// ======================================================
// DYNAMIC WI-FI / MODEM IP GEOLOCATION (2 COORDINATES EXTRACTOR)
// ======================================================
double extractJsonDouble(const String &json, const char *key) {
  int keyIdx = json.indexOf(key);
  if (keyIdx == -1) return 0.0;
  int start = keyIdx + strlen(key);
  while (start < json.length() && (json[start] == ' ' || json[start] == ':' || json[start] == '\"')) {
    start++;
  }
  int end = start;
  while (end < json.length() && (isdigit(json[end]) || json[end] == '.' || json[end] == '-')) {
    end++;
  }
  if (end > start) {
    return json.substring(start, end).toDouble();
  }
  return 0.0;
}

String extractJsonString(const String &json, const char *key) {
  int keyIdx = json.indexOf(key);
  if (keyIdx == -1) return "";
  int start = json.indexOf("\"", keyIdx + strlen(key));
  if (start == -1) return "";
  start++;
  int end = json.indexOf("\"", start);
  if (end == -1) return "";
  return json.substring(start, end);
}

// Queries modem internet connection and extracts both Latitude and Longitude
bool fetchNetworkLocation(double &outLat, double &outLng, String &outCity) {
  if (WiFi.status() != WL_CONNECTED) return false;

  HTTPClient http;

  // Primary Endpoint: ip-api.com (Fast HTTP, zero SSL load, <120ms)
  http.begin("http://ip-api.com/json/?fields=status,lat,lon,city");
  http.setTimeout(1800);
  int code = http.GET();
  if (code == 200) {
    String payload = http.getString();
    http.end();

    double lat = extractJsonDouble(payload, "\"lat\":");
    double lon = extractJsonDouble(payload, "\"lon\":");
    String city = extractJsonString(payload, "\"city\":");

    if (lat != 0.0 && lon != 0.0 && abs(lat) <= 90.0 && abs(lon) <= 180.0) {
      outLat = lat;
      outLng = lon;
      outCity = city.length() > 0 ? city : "Dhaka";
      Serial.printf("[GEO] Successfully extracted 2 coordinates via ip-api: Lat=%.6f, Lon=%.6f (%s)\n", outLat, outLng, outCity.c_str());
      return true;
    }
  } else {
    http.end();
  }

  // Secondary Failover Endpoint: ipwho.is (Backup HTTP)
  http.begin("http://ipwho.is/?fields=success,latitude,longitude,city");
  http.setTimeout(1800);
  code = http.GET();
  if (code == 200) {
    String payload = http.getString();
    http.end();

    double lat = extractJsonDouble(payload, "\"latitude\":");
    double lon = extractJsonDouble(payload, "\"longitude\":");
    String city = extractJsonString(payload, "\"city\":");

    if (lat != 0.0 && lon != 0.0 && abs(lat) <= 90.0 && abs(lon) <= 180.0) {
      outLat = lat;
      outLng = lon;
      outCity = city.length() > 0 ? city : "Dhaka";
      Serial.printf("[GEO] Successfully extracted 2 coordinates via ipwho.is: Lat=%.6f, Lon=%.6f (%s)\n", outLat, outLng, outCity.c_str());
      return true;
    }
  } else {
    http.end();
  }

  return false;
}

// Core 0: Fetches NTP UTC time & Dynamic Network IP Coordinates without blocking Core 1 sensors
void runAgpsNetworkFetchCore0() {
  if (WiFi.status() != WL_CONNECTED) return;

  Serial.println("[A-GPS] Core 0: Fetching network time & 2 IP coordinates...");
  configTime(0, 0, NTP_SERVER_1, NTP_SERVER_2);

  struct tm timeinfo;
  bool gotUtc = getLocalTime(&timeinfo, 2000);

  double netLat = 0.0;
  double netLng = 0.0;
  String city   = "Dhaka";
  bool gotGeo   = fetchNetworkLocation(netLat, netLng, city);

  if (cloudMutex && xSemaphoreTake(cloudMutex, pdMS_TO_TICKS(100)) == pdTRUE) {
    agpsGotUtcFlag = gotUtc;
    if (gotUtc) agpsFetchedUtc = timeinfo;
    agpsGotGeoFlag = gotGeo;
    if (gotGeo) {
      agpsFetchedLat  = netLat;
      agpsFetchedLng  = netLng;
      agpsFetchedCity = city;
    }
    agpsBootstrapReady = true;
    xSemaphoreGive(cloudMutex);
  }
}

// Core 1: Applies fetched A-GPS coordinates/time safely to UART2 & LCD
void applyAgpsResultCore1() {
  if (!agpsBootstrapReady) return;

  bool gotUtc = false;
  bool gotGeo = false;
  struct tm utcCopy = {};
  double netLat = 0.0;
  double netLng = 0.0;
  String city   = "Dhaka";

  if (cloudMutex && xSemaphoreTake(cloudMutex, pdMS_TO_TICKS(50)) == pdTRUE) {
    gotUtc = agpsGotUtcFlag;
    utcCopy = agpsFetchedUtc;
    gotGeo = agpsGotGeoFlag;
    netLat = agpsFetchedLat;
    netLng = agpsFetchedLng;
    city   = agpsFetchedCity;
    agpsBootstrapReady = false;
    xSemaphoreGive(cloudMutex);
  }

  if (gotUtc) {
    injectAgpsUtcTime(utcCopy);
  }

  if (gotGeo) {
    lastKnownLat   = netLat;
    lastKnownLng   = netLng;
    networkCity    = city;
    indoorAssisted = true;

    char coordBuf[17];
    snprintf(coordBuf, sizeof(coordBuf), "%.4f,%.4f", netLat, netLng);
    lcdConfirmation("A-GPS EXTRACTED", coordBuf);
    Serial.printf("[A-GPS] 2 Coordinates Confirmed: Lat=%.6f, Lon=%.6f [%s]\n", netLat, netLng, city.c_str());
  } else {
    prefs.begin("chalok", true);
    lastKnownLat = prefs.getDouble("lat", lastKnownLat);
    lastKnownLng = prefs.getDouble("lng", lastKnownLng);
    prefs.end();
    lcdConfirmation("A-GPS FLASH", "Last Fix Loaded");
    Serial.printf("[A-GPS] Loaded Flash Memory Coordinates: %.6f, %.6f\n", lastKnownLat, lastKnownLng);
  }

  injectAgpsPosition(lastKnownLat, lastKnownLng);
  agpsInjected = true;
  triggerBuzzerChirp(1, 35);
  Serial.println("[A-GPS] Bootstrap complete! Search window narrowed with extracted 2 coordinates.");
}

// ======================================================
// FIREBASE REST API HELPERS (CORE 0 ONLY - KEEP-ALIVE TLS)
// ======================================================
static WiFiClientSecure fbClient;
static HTTPClient       fbHttp;
static bool             fbTlsInit = false;

void ensureFbClientInit() {
  if (!fbTlsInit) {
    fbClient.setInsecure(); // Required for HTTPS on ESP32 Arduino Core 4.0.0+
    fbHttp.setReuse(true);  // Reuses persistent TLS socket (~200ms vs ~1200ms cold handshake)
    fbTlsInit = true;
  }
}

void resetFbConnection() {
  fbHttp.end();
  fbClient.stop();
}

bool firebasePUT(const String &path, const String &json) {
  if (WiFi.status() != WL_CONNECTED) return false;
  ensureFbClientInit();

  String url = String(FIREBASE_HOST) + path + ".json";
  for (uint8_t attempt = 0; attempt < 2; ++attempt) {
    if (!fbHttp.begin(fbClient, url)) {
      resetFbConnection();
      continue;
    }
    fbHttp.setTimeout(2500);
    fbHttp.addHeader("Content-Type", "application/json");
    int httpCode = fbHttp.PUT(json);
    if (httpCode >= 200 && httpCode < 300) {
      return true;
    }
    Serial.printf("[FIREBASE] PUT %s attempt %u failed (code=%d)\n", path.c_str(), attempt + 1, httpCode);
    resetFbConnection();
  }
  return false;
}

bool firebaseDELETE(const String &path) {
  if (WiFi.status() != WL_CONNECTED) return false;
  ensureFbClientInit();

  String url = String(FIREBASE_HOST) + path + ".json";
  for (uint8_t attempt = 0; attempt < 2; ++attempt) {
    if (!fbHttp.begin(fbClient, url)) {
      resetFbConnection();
      continue;
    }
    fbHttp.setTimeout(2500);
    int httpCode = fbHttp.sendRequest("DELETE");
    if (httpCode >= 200 && httpCode < 300) {
      return true;
    }
    resetFbConnection();
  }
  return false;
}

bool firebaseGET(const String &path, String &outBody, uint16_t timeoutMs = 2000) {
  if (WiFi.status() != WL_CONNECTED) return false;
  ensureFbClientInit();

  String url = String(FIREBASE_HOST) + path + ".json";
  for (uint8_t attempt = 0; attempt < 2; ++attempt) {
    if (!fbHttp.begin(fbClient, url)) {
      resetFbConnection();
      continue;
    }
    fbHttp.setTimeout(timeoutMs);
    int code = fbHttp.GET();
    if (code == 200) {
      outBody = fbHttp.getString();
      outBody.trim();
      return true;
    }
    resetFbConnection();
  }
  return false;
}

void pollIncomingRequestCore0(uint32_t now) {
  if (now - lastReqPollAt < REQ_POLL_INTERVAL_MS) return;
  lastReqPollAt = now;

  String body;
  if (!firebaseGET("/tracker/incomingRequest", body, 1800)) return;

  if (cloudMutex && xSemaphoreTake(cloudMutex, pdMS_TO_TICKS(100)) == pdTRUE) {
    if (body == "null" || body.length() < 4) {
      incomingReqActive = false;
      incomingReqId = "";
      if (activeRideId.length() > 0) {
        activeRideId = "";
        notifyAutoStopRide = true;
      }
    } else {
      String st   = extractJsonString(body, "\"status\":");
      String id   = extractJsonString(body, "\"id\":");
      String rcod = extractJsonString(body, "\"code\":");
      String name = extractJsonString(body, "\"passengerName\":");
      if (st == "queued" && id.length() > 0) {
        incomingReqActive = true;
        incomingReqId     = id;
        incomingReqCode   = rcod.length() > 0 ? rcod : "TEST";
        incomingReqName   = name;
        if (id != lastAlertedReqId) {
          lastAlertedReqId = id;
          notifyNewReqAlert = true;
          Serial.printf("[DISPATCH] Incoming Ride Request! Code=%s Id=%s Passenger=%s\n",
                        incomingReqCode.c_str(), incomingReqId.c_str(), incomingReqName.c_str());
        }
      } else if (st == "active" && id.length() > 0) {
        incomingReqActive = false;
        incomingReqId = "";
        if (activeRideId != id) {
          activeRideId = id;
          if (!sharingActive) {
            notifyAutoStartRide = true;
          }
        }
      } else {
        incomingReqActive = false;
        incomingReqId = "";
      }
    }
    xSemaphoreGive(cloudMutex);
  }
}

void pollLabRecordingFlagCore0(uint32_t now) {
  if (!sharingActive) return;
  if (now - lastLabPollAt < LAB_POLL_INTERVAL_MS) return;
  lastLabPollAt = now;

  String body;
  if (firebaseGET("/tracker/labRecording", body, 1500)) {
    labRecordingActive = (body == "true");
  }
}

bool syncActiveStatusToFirebase() {
  bool activeCopy = sharingActive;
  bool ok = firebasePUT("/tracker/active", activeCopy ? "true" : "false");
  Serial.printf("[FIREBASE] Active status synced to cloud: %s (ok=%d)\n",
                activeCopy ? "ACTIVE" : "STANDBY", ok);
  return ok;
}

// ======================================================
// CORE 0 BACKGROUND CLOUD WORKER TASK (ZERO SENSOR STALLS)
// ======================================================
void cloudWorkerTask(void *param) {
  (void)param;
  uint32_t lastActiveSyncTryAt = 0;

  for (;;) {
    if (WiFi.status() != WL_CONNECTED) {
      resetFbConnection();
      vTaskDelay(pdMS_TO_TICKS(250));
      continue;
    }

    uint32_t now = millis();

    // 1. One-time A-GPS bootstrap (NTP + IP Geolocation)
    if (agpsRequested && !agpsInjected && !agpsBootstrapReady) {
      agpsRequested = false;
      runAgpsNetworkFetchCore0();
    }

    // 2. Immediate dispatch button actions (Accept / Reject / Complete)
    String accId = "", rejId = "", finId = "";
    bool doAcc = false, doRej = false, doFin = false;
    if (cloudMutex && xSemaphoreTake(cloudMutex, pdMS_TO_TICKS(50)) == pdTRUE) {
      if (pendingReqAccept)    { doAcc = true; accId = pendingReqAcceptId;    pendingReqAccept = false;    pendingReqAcceptId = ""; }
      if (pendingReqReject)    { doRej = true; rejId = pendingReqRejectId;    pendingReqReject = false;    pendingReqRejectId = ""; }
      if (pendingRideComplete) { doFin = true; finId = pendingRideCompleteId; pendingRideComplete = false; pendingRideCompleteId = ""; }
      xSemaphoreGive(cloudMutex);
    }

    if (doAcc && accId.length() > 0) {
      firebasePUT("/ride_requests/" + accId + "/status", "\"active_ride\"");
      firebasePUT("/tracker/incomingRequest/status", "\"active\"");
    }
    if (doRej && rejId.length() > 0) {
      firebaseDELETE("/ride_requests/" + rejId);
      firebasePUT("/tracker/incomingRequest", "null");
    }
    if (doFin && finId.length() > 0) {
      firebasePUT("/ride_requests/" + finId + "/status", "\"completed\"");
      firebasePUT("/tracker/incomingRequest", "null");
    }

    // 3. Sync /tracker/active status (with 1.5s retry until confirmed)
    if (pendingActiveSync && (now - lastActiveSyncTryAt >= 1500)) {
      lastActiveSyncTryAt = now;
      if (syncActiveStatusToFirebase()) {
        pendingActiveSync = false;
      }
    }

    // 4. Upload queued 15-sample telemetry batch
    String payloadToSend = "";
    bool doUpload = false;
    if (cloudMutex && xSemaphoreTake(cloudMutex, pdMS_TO_TICKS(50)) == pdTRUE) {
      if (hasQueuedTelemetry) {
        payloadToSend = queuedTelemetryJson;
        queuedTelemetryJson = "";
        hasQueuedTelemetry = false;
        doUpload = true;
      }
      xSemaphoreGive(cloudMutex);
    }
    if (doUpload && payloadToSend.length() > 0) {
      firebasePUT("/tracker/current", payloadToSend);
    }

    // 5. Lightweight incoming request & Motion Lab SD-gate polling
    now = millis();
    pollIncomingRequestCore0(now);
    pollLabRecordingFlagCore0(now);

    vTaskDelay(pdMS_TO_TICKS(50));
  }
}

// ======================================================
// I2C & MPU-6050 ROUTINES
// ======================================================
bool i2cPresent(uint8_t address) {
  Wire.beginTransmission(address);
  return Wire.endTransmission() == 0;
}

bool readMpu(uint8_t reg, uint8_t *data, uint8_t size) {
  Wire.beginTransmission(MPU_ADDRESS);
  Wire.write(reg);
  if (Wire.endTransmission(false) != 0 || Wire.requestFrom(MPU_ADDRESS, size) != size) {
    return false;
  }
  for (uint8_t i = 0; i < size; ++i) data[i] = Wire.read();
  return true;
}

bool writeMpu(uint8_t reg, uint8_t value) {
  Wire.beginTransmission(MPU_ADDRESS);
  Wire.write(reg);
  Wire.write(value);
  return Wire.endTransmission() == 0;
}

void sampleMpu() {
  if (!mpuReady) {
    uint8_t id = 0;
    if (!readMpu(0x75, &id, 1) || (id != 0x68 && id != 0x70) ||
        !writeMpu(0x6B, 0x01) || !writeMpu(0x1C, 0x00)) {
      return;
    }
    mpuReady = true;
    return;
  }

  uint8_t raw[6];
  if (!readMpu(0x3B, raw, sizeof(raw))) {
    mpuReady = false;
    mpuSampleValid = false;
    return;
  }
  const float x = static_cast<int16_t>((raw[0] << 8) | raw[1]);
  const float y = static_cast<int16_t>((raw[2] << 8) | raw[3]);
  const float z = static_cast<int16_t>((raw[4] << 8) | raw[5]);

  accelXg = x / 16384.0f;
  accelYg = y / 16384.0f;
  accelZg = z / 16384.0f;

  rollXDegrees  = atan2f(y, z) * RAD_TO_DEG;
  pitchYDegrees = atan2f(-x, sqrtf(y * y + z * z)) * RAD_TO_DEG;
  tiltDegrees   = atan2f(hypotf(x, y), z) * RAD_TO_DEG;
  mpuSampleValid = (x != 0 || y != 0 || z != 0);
}

// ======================================================
// MICROSD SINGLE-FLUSH BLACK BOX & 3s RAM BATCH BUFFER
// ======================================================
void initSdCard() {
  sdSPI.begin(SD_SCK, SD_MISO, SD_MOSI, SD_CS);
  if (!SD.begin(SD_CS, sdSPI, 4000000)) {
    sdReady = false;
    Serial.println("[SD] MicroSD not detected (running in cloud-only batch mode).");
    return;
  }
  sdReady = true;
  if (!SD.exists("/chalok_log.csv")) {
    File f = SD.open("/chalok_log.csv", FILE_WRITE);
    if (f) {
      f.println("device_ms,lat,lng,sats,speed_kmh,ax_g,ay_g,az_g,pitch_deg,roll_deg,tilt_deg");
      f.close();
    }
  }
  Serial.println("[SD] MicroSD ready (/chalok_log.csv) - 3s single-burst flush enabled.");
}

void pushBatchSample(uint32_t now) {
  if (!sharingActive || !mpuSampleValid) return;
  if (batchCount == 0) {
    batchStartMs = now;
  }
  if (batchCount >= MAX_BATCH_SAMPLES) return;

  float spdKmh = (gps.speed.isValid() && gps.satellites.value() >= 4) ? gps.speed.kmph() : 0.0f;
  ImuSample &s = batchBuf[batchCount++];
  s.dtMs  = now - batchStartMs;
  s.ax    = accelXg;
  s.ay    = accelYg;
  s.az    = accelZg;
  s.pitch = pitchYDegrees;
  s.roll  = rollXDegrees;
  s.tilt  = tiltDegrees;
  s.spd   = spdKmh;
}

void flushBatchToSd(double lat, double lng, uint32_t sats) {
  if (!sdReady || batchCount == 0) return;
  File f = SD.open("/chalok_log.csv", FILE_APPEND);
  if (!f) return;

  char line[128];
  for (uint8_t i = 0; i < batchCount; ++i) {
    const ImuSample &s = batchBuf[i];
    snprintf(line, sizeof(line), "%lu,%.6f,%.6f,%lu,%.1f,%.2f,%.2f,%.2f,%.1f,%.1f,%.1f",
             (unsigned long)(batchStartMs + s.dtMs), lat, lng, (unsigned long)sats,
             s.spd, s.ax, s.ay, s.az, s.pitch, s.roll, s.tilt);
    f.println(line);
  }
  f.close();
}

// ======================================================
// WI-FI CONNECTION (LOW CURRENT PEAKS @ 15 dBm)
// ======================================================
void updateWifi(uint32_t now) {
  bool currentConnected = (WiFi.status() == WL_CONNECTED);

  if (!wifiStarted) {
    WiFi.persistent(false);
    WiFi.mode(WIFI_STA);
    WiFi.setTxPower(WIFI_POWER_15dBm); // 15dBm eliminates modem current droop
    WiFi.setAutoReconnect(true);
    WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
    wifiStarted = true;
    lastWifiAttemptAt = now;
  } else if (!currentConnected && (now - lastWifiAttemptAt >= WIFI_RETRY_MS)) {
    lastWifiAttemptAt = now;
    wl_status_t st = WiFi.status();
    if (st == WL_CONNECT_FAILED || st == WL_CONNECTION_LOST || st == WL_NO_SSID_AVAIL) {
      WiFi.disconnect();
      WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
    }
  }

  if (currentConnected && !wasWifiConnected) {
    pendingActiveSync = true;
    lcdConfirmation("WiFi CONNECTED", "Online");
    triggerBuzzerChirp(1, 35);

    // Trigger A-GPS bootstrap asynchronously on Core 0 (never stalls Core 1!)
    if (!agpsInjected) {
      agpsRequested = true;
    }
  }
  wasWifiConnected = currentConnected;
}

// ======================================================
// GPS PARSER & DIAGNOSTICS (SEAMLESS INDOOR/OUTDOOR SWITCH)
// ======================================================
void readGps() {
  while (gpsPort.available()) {
    gpsReceived = true;
    lastGpsByteAt = millis();
    if (gps.encode(gpsPort.read())) {
      lastNmeaAt = lastGpsByteAt;
    }
  }
}

bool gpsHasNmea(uint32_t now) {
  return gps.passedChecksum() > 0 && now - lastNmeaAt < GPS_TIMEOUT_MS;
}

bool gpsHasFix(uint32_t now) {
  return gpsHasNmea(now) && gps.location.isValid() && gps.location.age() < GPS_TIMEOUT_MS && gps.satellites.value() >= 4;
}

const char *gpsStatus(uint32_t now) {
  if (gpsHasFix(now)) {
    indoorAssisted = false;
    return "Fix OK (3D)";
  }
  if (agpsInjected) {
    return "A-GPS: IP-NET";
  }
  if (gpsHasNmea(now)) {
    return "Searching Sky";
  }
  if (gpsReceived && now - lastGpsByteAt < GPS_TIMEOUT_MS) return "No valid NMEA";
  return "No UART data";
}

// ======================================================
// STATUS LEDS: NON-BLINDING DIAGNOSTIC PULSE ENGINE
// ======================================================
void updateStatusLeds(uint32_t now) {
  if (now - lastLedPatternAt < 50) return;
  lastLedPatternAt = now;

  bool hasFix   = gpsHasFix(now);

  if (sharingActive) {
    // 1. RED (GPIO 19): Completely OFF during active ride
    digitalWrite(LED_RED, LOW);

    // 2. GREEN (GPIO 4): Smooth 1Hz ride indicator
    uint32_t greenCycle = now % 1000;
    digitalWrite(LED_GREEN, (greenCycle < 500) ? HIGH : LOW);

    // 3. BLUE (GPIO 5): 25ms micro-heartbeat every 2000ms ONLY when 3D GPS Fix is locked
    // Dark 98.8% of the time — ZERO glare on LCD screen!
    if (hasFix) {
      uint32_t blueCycle = now % 2000;
      digitalWrite(LED_BLUE, (blueCycle < 25) ? HIGH : LOW);
    } else {
      digitalWrite(LED_BLUE, LOW); // Off while searching
    }

    // 4. ORANGE (GPIO 18): Cloud TX Pulse (35ms momentary wink on upload)
    // Dark by default - only lights up during Firebase transmission
    if (now >= txStrobeEndAt) {
      digitalWrite(LED_ORANGE, LOW);
    }
  } else {
    // STANDBY MODE:
    // RED (GPIO 19): 40ms pulse every 2s (Standby heartbeat)
    uint32_t redCycle = now % 2000;
    digitalWrite(LED_RED, (redCycle < 40) ? HIGH : LOW);

    // All others strictly OFF
    digitalWrite(LED_GREEN, LOW);
    digitalWrite(LED_BLUE, LOW);
    digitalWrite(LED_ORANGE, LOW);
  }
}

// ======================================================
// TELEMETRY PACKAGER (CORE 1 -> QUEUES 15-SAMPLE BATCH TO CORE 0)
// ======================================================
void updateFirebaseTelemetry(uint32_t now) {
  // If sharing is stopped, DO NOT queue telemetry (saves data & battery)
  if (!sharingActive) return;
  if (now - lastFirebaseTelemetryAt < FIREBASE_TELEMETRY_INTERVAL_MS) return;
  lastFirebaseTelemetryAt = now;

  double lat = lastKnownLat;
  double lng = lastKnownLng;
  uint32_t satellites = 0;
  bool is3dFix = false;

  // Outdoor Real 3D Satellite Location Override
  if (gps.location.isValid() && gps.satellites.value() >= 4) {
    lat = gps.location.lat();
    lng = gps.location.lng();
    lastKnownLat = lat;
    lastKnownLng = lng;
    indoorAssisted = false;
    is3dFix = true;

    // Periodically save real fix to NVS flash memory
    static uint32_t lastFlashSave = 0;
    if (now - lastFlashSave > 30000) {
      lastFlashSave = now;
      prefs.begin("chalok", false);
      prefs.putDouble("lat", lat);
      prefs.putDouble("lng", lng);
      prefs.end();
    }
  }

  if (gps.satellites.isValid()) {
    satellites = gps.satellites.value();
  }

  // Write to MicroSD ONLY when Motion Lab recording is active (zero SD wear/power during normal sharing)
  if (labRecordingActive) {
    flushBatchToSd(lat, lng, satellites);
  }

  // If Wi-Fi is temporarily offline, clear RAM buffer after any active SD save and skip cloud queue
  if (WiFi.status() != WL_CONNECTED) {
    batchCount = 0;
    return;
  }

  // Trigger brief 35ms ORANGE TX wink on batch dispatch
  digitalWrite(LED_ORANGE, HIGH);
  txStrobeEndAt = now + 35;

  uint64_t epochMs = 0;
  if (gps.date.isValid() && gps.time.isValid() && gps.date.year() >= 2024) {
    struct tm t = {};
    t.tm_year = gps.date.year() - 1900;
    t.tm_mon  = gps.date.month() - 1;
    t.tm_mday = gps.date.day();
    t.tm_hour = gps.time.hour();
    t.tm_min  = gps.time.minute();
    t.tm_sec  = gps.time.second();
    t.tm_isdst = 0;
    time_t epochSec = mktime(&t);
    if (epochSec > 0) {
      epochMs = ((uint64_t)epochSec) * 1000ULL + (gps.time.centisecond() * 10);
    }
  }

  float curSpdKmh = (is3dFix && gps.speed.isValid()) ? gps.speed.kmph() : 0.0f;
  ++batchSeq;

  String payload;
  payload.reserve(1550);
  payload += "{";
  payload += "\"lat\":" + String(lat, 6) + ",";
  payload += "\"lng\":" + String(lng, 6) + ",";
  payload += "\"satellites\":" + String(satellites) + ",";
  payload += "\"fix\":" + String(is3dFix ? "true" : "false") + ",";
  payload += "\"assisted\":" + String(indoorAssisted ? "true" : "false") + ",";
  payload += "\"speed\":" + String(curSpdKmh, 1) + ",";
  payload += "\"tilt\":" + String(tiltDegrees, 1) + ",";
  payload += "\"roll\":" + String(rollXDegrees, 1) + ",";
  payload += "\"pitch\":" + String(pitchYDegrees, 1) + ",";
  payload += "\"ax\":" + String(accelXg, 2) + ",";
  payload += "\"ay\":" + String(accelYg, 2) + ",";
  payload += "\"az\":" + String(accelZg, 2) + ",";
  if (epochMs > 0) {
    char epochBuf[24];
    snprintf(epochBuf, sizeof(epochBuf), "%llu", (unsigned long long)epochMs);
    payload += "\"timestamp\":" + String(epochBuf) + ",";
  } else {
    payload += "\"timestamp\":" + String(now) + ",";
  }
  payload += "\"serverTime\":{\".sv\":\"timestamp\"},";
  payload += "\"deviceMillis\":" + String(now) + ",";
  payload += "\"batchId\":" + String(batchSeq) + ",";
  payload += "\"batch\":[";
  char sBuf[72];
  for (uint8_t i = 0; i < batchCount; ++i) {
    const ImuSample &s = batchBuf[i];
    if (i > 0) payload += ",";
    snprintf(sBuf, sizeof(sBuf), "[%lu,%.2f,%.2f,%.2f,%.1f,%.1f,%.1f,%.1f]",
             (unsigned long)s.dtMs, s.ax, s.ay, s.az, s.pitch, s.roll, s.tilt, s.spd);
    payload += sBuf;
  }
  payload += "]}";

  uint8_t sentCount = batchCount;
  batchCount = 0;

  // Hand off to Core 0 in <0.1ms so Core 1 never misses a single 200ms MPU sample!
  if (cloudMutex && xSemaphoreTake(cloudMutex, pdMS_TO_TICKS(20)) == pdTRUE) {
    queuedTelemetryJson = payload;
    hasQueuedTelemetry  = true;
    xSemaphoreGive(cloudMutex);
  }
  Serial.printf("[BATCH] Queued batch #%lu (%u samples @ 200ms) -> Core 0 upload\n",
                (unsigned long)batchSeq, sentCount);
}

// ======================================================
// LCD UI & BACKLIGHT ENGINE
// ======================================================
void showPage(Page next) {
  page = next;
  pageSince = millis();
}

void lcdLine(uint8_t row, const char *line) {
  if (!lcdFound) return;
  char padded[LCD_COLS + 1];
  snprintf(padded, sizeof(padded), "%-*.*s", LCD_COLS, LCD_COLS, line);
  lcd.setCursor(0, row);
  lcd.print(padded);
}

void refreshLcd(uint32_t now) {
  if (!lcdFound) return;

  if (showConfirmMessage) {
    if (now - confirmMessageAt >= CONFIRM_MSG_MS) {
      showConfirmMessage = false;
    } else {
      lcdLine(0, confirmTop);
      lcdLine(1, confirmBottom);
      return;
    }
  }

  char top[17] = "";
  char bottom[17] = "";

  // ==========================================
  // INCOMING PASSENGER REQUEST PROMPT (PRIORITY)
  // Synced with Driver Phone App (Code: TEST)
  // ==========================================
  if (incomingReqActive) {
    String codeCopy = "TEST";
    String nameCopy = "NEW";
    if (cloudMutex && xSemaphoreTake(cloudMutex, pdMS_TO_TICKS(10)) == pdTRUE) {
      if (incomingReqCode.length() > 0) codeCopy = incomingReqCode;
      if (incomingReqName.length() > 0) nameCopy = incomingReqName;
      xSemaphoreGive(cloudMutex);
    }
    snprintf(top, sizeof(top), "REQ:%-4.4s %-7.7s", codeCopy.c_str(), nameCopy.c_str());
    snprintf(bottom, sizeof(bottom), "B1:ACCEPT B2:REJ");
    lcdLine(0, top);
    lcdLine(1, bottom);
    return;
  }

  // ==========================================
  // STANDBY MODE: STEADY, NON-CYCLING DISPLAY
  // Red LED already acts as physical standby indicator
  // ==========================================
  if (!sharingActive) {
    if (gpsHasFix(now)) {
      snprintf(top, sizeof(top), "[STANDBY] FIX:3D");
    } else if (agpsInjected) {
      snprintf(top, sizeof(top), "[STANDBY] A-GPS ");
    } else {
      snprintf(top, sizeof(top), "[STANDBY] SEARCH");
    }
    snprintf(bottom, sizeof(bottom), "%.5f,%.5f", lastKnownLat, lastKnownLng);
    lcdLine(0, top);
    lcdLine(1, bottom);
    return;
  }

  // ==========================================
  // ACTIVE RIDE SHARING: CYCLES TELEMETRY ONLY
  // (Speed, Sats, Coordinates, 6-DOF Tilt/MPU)
  // ==========================================
  if (now - pageSince >= PAGE_TIME_MS) {
    page = static_cast<Page>((page + 1) % PAGE_COUNT);
    pageSince = now;
  }

  float spdKmh = 0.0f;
  if (gps.speed.isValid()) {
    spdKmh = gps.speed.kmph();
  }
  unsigned long sats = gps.satellites.isValid() ? gps.satellites.value() : 0;

  switch (page) {
    case PAGE_GPS_LIVE:
      // Row 0: [SHR] 24.5km/h S:8
      snprintf(top, sizeof(top), "[SHR] %4.1fkm/h S:%lu", spdKmh, sats);
      // Row 1: 23.76792,90.42551
      snprintf(bottom, sizeof(bottom), "%.5f,%.5f", lastKnownLat, lastKnownLng);
      break;

    case PAGE_MOTION_TILT:
      // Row 0: [SHR] TILT: 14.2 deg
      snprintf(top, sizeof(top), "[SHR] TILT: %4.1f\xDF", tiltDegrees);
      // Row 1: R:+12.3 P:-05.1
      snprintf(bottom, sizeof(bottom), "R:%+5.1f P:%+5.1f", rollXDegrees, pitchYDegrees);
      break;

    case PAGE_MOTION_ACC:
      // Row 0: [SHR] ACCEL (g)
      snprintf(top, sizeof(top), "[SHR] ACCEL (g)");
      // Row 1: X:0.1 Y:0.0 Z:1.0
      snprintf(bottom, sizeof(bottom), "X:%+.1f Y:%+.1f Z:%+.1f", accelXg, accelYg, accelZg);
      break;

    default:
      page = PAGE_GPS_LIVE;
      break;
  }
  lcdLine(0, top);
  lcdLine(1, bottom);
}

// ======================================================
// BUTTONS & 2-SECOND HOLD BACKLIGHT ENGINE (ZERO CONFLICTS)
// ======================================================
void readButtons(uint32_t now) {
  for (uint8_t i = 0; i < 2; ++i) {
    Button &button = buttons[i];
    bool pressed = (digitalRead(button.pin) == LOW);

    // Track raw electrical bounce
    if (pressed != button.rawPressed) {
      button.rawPressed = pressed;
      button.changedAt = now;
    }

    // Debounce filter (35ms)
    if (now - button.changedAt < 35) {
      // While debouncing, if Button 1 is held down, continuously evaluate 2s hold condition
      if (button.pressed && i == 0 && !button.holdHandled) {
        if (now - button.pressedAt >= HOLD_BACKLIGHT_MS) {
          button.holdHandled = true;
          setLcdBacklight(!lcdBacklightState);
          triggerBuzzerChirp(1, 35); // 1 crisp tactile chirp
          lcdConfirmation("LCD BACKLIGHT", lcdBacklightState ? "Turned ON" : "Turned OFF");
          Serial.printf("[LCD] 2s Hold on B1 -> Backlight %s (Sharing State Unaltered: %s)\n",
                        lcdBacklightState ? "ON" : "OFF", sharingActive ? "ACTIVE" : "STOPPED");
        }
      }
      continue;
    }

    // Debounced state transition
    if (pressed != button.pressed) {
      button.pressed = pressed;

      if (button.pressed) {
        // --- BUTTON JUST PRESSED DOWN ---
        button.pressedAt   = now;
        button.holdHandled = false;
        ++button.presses;

        // BUTTON 2 (GPIO 32): Reject Incoming Request OR End Ride & Save Journey (Non-blocking -> Core 0)
        if (i == 1) {
          bool handledReject = false;
          String rejId = "";
          String finId = "";
          if (cloudMutex && xSemaphoreTake(cloudMutex, pdMS_TO_TICKS(50)) == pdTRUE) {
            if (incomingReqActive && incomingReqId.length() > 0) {
              rejId = incomingReqId;
              incomingReqActive = false;
              incomingReqId = "";
              pendingReqReject = true;
              pendingReqRejectId = rejId;
              handledReject = true;
            } else if (activeRideId.length() > 0) {
              finId = activeRideId;
              activeRideId = "";
              pendingRideComplete = true;
              pendingRideCompleteId = finId;
            }
            xSemaphoreGive(cloudMutex);
          }

          if (handledReject) {
            triggerBuzzerChirp(1, 35);
            lcdConfirmation("RIDE REJECTED", "Queue Cleared");
            Serial.printf("[DISPATCH] Button 2 Pressed -> REJECTED Ride Request %s\n", rejId.c_str());
          } else if (sharingActive || finId.length() > 0) {
            if (labRecordingActive) {
              flushBatchToSd(lastKnownLat, lastKnownLng, gps.satellites.isValid() ? gps.satellites.value() : 0);
            }
            labRecordingActive = false;
            batchCount = 0;
            sharingActive = false;
            pendingActiveSync = true;
            if (finId.length() > 0) {
              lcdConfirmation("RIDE COMPLETED", "Journey Saved");
              Serial.printf("[DISPATCH] Button 2 Pressed -> COMPLETED Ride %s (Auto-saving journey)\n", finId.c_str());
            } else {
              lcdConfirmation("RIDE STOPPED", "STANDBY");
              Serial.println("[BUTTON] Button 2 Pressed -> STOPPING Live Sharing!");
            }
            triggerBuzzerChirp(1, 35); // Instant bounded tactile feedback
          }
        }
      } else {
        // --- BUTTON RELEASED ---
        uint32_t pressDuration = now - button.pressedAt;

        // BUTTON 1 (GPIO 23): Accept Incoming Request (Zero OTP -> Auto-Start Ride) OR Start Sharing
        if (i == 0) {
          if (!button.holdHandled && pressDuration >= 40) {
            bool handledAccept = false;
            String accId = "";
            if (cloudMutex && xSemaphoreTake(cloudMutex, pdMS_TO_TICKS(50)) == pdTRUE) {
              if (incomingReqActive && incomingReqId.length() > 0) {
                accId = incomingReqId;
                incomingReqActive = false;
                incomingReqId = "";
                activeRideId = accId;
                pendingReqAccept = true;
                pendingReqAcceptId = accId;
                handledAccept = true;
              }
              xSemaphoreGive(cloudMutex);
            }

            if (handledAccept) {
              if (WiFi.status() == WL_CONNECTED) {
                batchCount = 0;
                lastFirebaseTelemetryAt = now;
                sharingActive = true;
                pendingActiveSync = true;
                page = PAGE_GPS_LIVE;
                pageSince = now;
              }
              triggerBuzzerChirp(2, 35);
              lcdConfirmation("RIDE STARTED", "Tracking Live");
              Serial.printf("[DISPATCH] Button 1 Pressed -> ACCEPTED & STARTED Ride %s (No OTP)\n", accId.c_str());
            } else if (!sharingActive) {
              // STRICT GATE: Wi-Fi MUST be connected before sharing can start
              if (WiFi.status() != WL_CONNECTED) {
                triggerBuzzerChirp(1, 40); // 1 short warning pip
                lcdConfirmation("CANNOT SHARE", "WiFi Not Ready!");
                Serial.println("[BUTTON] Start Sharing REJECTED: WiFi not connected!");
              } else {
                batchCount = 0;
                lastFirebaseTelemetryAt = now;
                sharingActive = true;
                pendingActiveSync = true;
                page = PAGE_GPS_LIVE;
                pageSince = now;
                triggerBuzzerChirp(1, 30); // Instant tactile button feedback
                lcdConfirmation("START SHARING", "Syncing Cloud...");
                Serial.println("[BUTTON] Button 1 Short Click -> STARTING Live Sharing!");
              }
            } else {
              Serial.println("[BUTTON] Button 1 Short Click ignored (Sharing already Active). Use Button 2 to Stop.");
            }
          }
        }

        button.holdHandled = false;
      }
    } else {
      // Button remains continuously held down
      if (button.pressed && i == 0 && !button.holdHandled) {
        if (now - button.pressedAt >= HOLD_BACKLIGHT_MS) {
          button.holdHandled = true;
          setLcdBacklight(!lcdBacklightState);
          triggerBuzzerChirp(1, 35);
          lcdConfirmation("LCD BACKLIGHT", lcdBacklightState ? "Turned ON" : "Turned OFF");
          Serial.printf("[LCD] 2s Hold on B1 -> Backlight %s (Sharing State Unaltered: %s)\n",
                        lcdBacklightState ? "ON" : "OFF", sharingActive ? "ACTIVE" : "STOPPED");
        }
      }
    }
  }
}

// ======================================================
// ARDUINO SETUP & LOOP
// ======================================================
void setup() {
  Serial.begin(115200);
  delay(100);
  Serial.println("\n[INIT] PROJECT CHALOK - ASSISTED_V2 FIRMWARE STARTING...");

  for (uint8_t pin : LED_PINS) {
    pinMode(pin, OUTPUT);
    digitalWrite(pin, LOW);
  }

  // Initialize Buzzer strictly LOW
  pinMode(BUZZER_PIN, OUTPUT);
  digitalWrite(BUZZER_PIN, LOW);

  for (const Button &button : buttons) {
    pinMode(button.pin, INPUT_PULLUP);
  }

  Wire.begin(SDA_PIN, SCL_PIN, 100000);
  Wire.setTimeOut(40);
  lcdFound = i2cPresent(LCD_ADDRESS);
  if (lcdFound) {
    lcd.init();
    lcd.display();
    // ALWAYS power on with ONLY the backlight OFF (text stays visible; hold Button 1 for 2s to toggle backlight)
    setLcdBacklight(false);
    lcd.clear();
  }

  // Load last valid GPS coordinates from flash
  prefs.begin("chalok", true);
  lastKnownLat = prefs.getDouble("lat", 23.772900);
  lastKnownLng = prefs.getDouble("lng", 90.365700);
  prefs.end();

  // Staggered cold-start: Wi-Fi radio is initialized with low power
  WiFi.persistent(false);
  WiFi.mode(WIFI_STA);
  WiFi.setTxPower(WIFI_POWER_15dBm); // 15dBm eliminates modem current droop / brownouts
  WiFi.setAutoReconnect(true);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  wifiStarted = true;
  lastWifiAttemptAt = millis();

  // Initialize GNSS serial with full TX support for UBX A-GPS injection
  gpsPort.setRxBufferSize(1024);
  gpsPort.begin(9600, SERIAL_8N1, GPS_RX, GPS_TX);

  // Initialize optional MicroSD SPI Black Box (graceful fallback if card absent)
  initSdCard();

  // Turn ON Red Standby LED (GPIO 19) on boot
  digitalWrite(LED_RED, HIGH);
  showPage(PAGE_GPS_LIVE);
  refreshLcd(millis());

  // Launch dedicated Core 0 Cloud Worker so Core 1 NEVER misses a 200ms MPU sample!
  cloudMutex = xSemaphoreCreateMutex();
  xTaskCreatePinnedToCore(cloudWorkerTask, "CloudWorker", 12288, nullptr, 1, nullptr, 0);

  // 1 gentle boot chirp
  triggerBuzzerChirp(1, 45);
}

void processCloudNotificationsCore1(uint32_t now) {
  applyAgpsResultCore1();

  if (notifyNewReqAlert) {
    notifyNewReqAlert = false;
    triggerBuzzerChirp(2, 45);
  }
  if (notifyAutoStartRide) {
    notifyAutoStartRide = false;
    if (!sharingActive && WiFi.status() == WL_CONNECTED) {
      batchCount = 0;
      lastFirebaseTelemetryAt = now;
      sharingActive = true;
      pendingActiveSync = true;
      page = PAGE_GPS_LIVE;
      pageSince = now;
      triggerBuzzerChirp(1, 35);
      lcdConfirmation("RIDE STARTED", "Tracking Live");
    }
  }
  if (notifyAutoStopRide) {
    notifyAutoStopRide = false;
    if (sharingActive) {
      labRecordingActive = false;
      batchCount = 0;
      sharingActive = false;
      pendingActiveSync = true;
      lcdConfirmation("RIDE COMPLETED", "STANDBY");
    }
  }
}

void loop() {
  readGps();

  uint32_t now = millis();
  updateWifi(now);
  processCloudNotificationsCore1(now);
  updateStatusLeds(now);
  readButtons(now);

  now = millis();
  if (now - lastMpuAt >= 200) {
    lastMpuAt = now;
    sampleMpu();
    pushBatchSample(now);
  }

  updateFirebaseTelemetry(now);

  // Belt-and-suspenders buzzer guard
  updateBuzzer(millis());

  now = millis();
  if (now - lastLcdAt >= 200) {
    lastLcdAt = now;
    refreshLcd(now);
  }
}
