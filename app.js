// =============================================================================
// CHALOK LIVE GPS TRACKER - GOOGLE MATERIAL DARK OBSIDIAN ENGINE
// =============================================================================

// 1. Firebase RTDB Configuration
const firebaseConfig = window.firebaseConfig || {
  apiKey: "AIzaSyBc8wZeR65Mxwax0WV-7VmxLKz_tFDUsGE",
  authDomain: "track-test-4ddde.firebaseapp.com",
  databaseURL: "https://track-test-4ddde-default-rtdb.asia-southeast1.firebasedatabase.app",
  projectId: "track-test-4ddde",
  storageBucket: "track-test-4ddde.firebasestorage.app",
  messagingSenderId: "111986334538",
  appId: "1:111986334538:web:e146f1a84595f7603cbfb3",
  measurementId: "G-WPSZZ4H6H1"
};

// Initialize Firebase
firebase.initializeApp(firebaseConfig);
const db = firebase.database();

// =============================================================================
// GLOBAL STATE
// =============================================================================
let map = null;
let modalMap = null;
let modalBaseLayers = null;
let activeMapThemeName = 'Detailed Streets';
try {
  const savedTheme = localStorage.getItem('chalok_map_theme');
  if (savedTheme) activeMapThemeName = savedTheme;
} catch (e) {}
let trackerMarker = null;
let accuracyBubble = null;
let activeRecordingPolyline = null;
let modalPolyline = null;
let modalCasing = null;
let modalStartMarker = null;
let modalEndMarker = null;

let currentMode = 'rider'; // 'rider' | 'passenger' | 'admin'
let isSharingActive = false;
let firebaseActiveFlag = false;
let livePacketBypassActive = false;
let serverTimeOffsetMs = 0;
let hasServerTimeOffset = false;
let lastFreshTelemetryWallMs = 0;
let activeGraceUntilMs = 0;
let explicitStopLockUntilMs = 0;
let latestTrackerSnapshot = null;
let hasHandledInitialPacket = false;
let lastSeenPacketSig = null;
const TRACKER_HEARTBEAT_TIMEOUT_MS = 20000; // 20s tolerance for 4G/TLS retries & browser throttling -> auto STANDBY if device powers off
try {
  lastSeenPacketSig = localStorage.getItem('chalok_last_seen_sig') || null;
} catch (e) {}
let hasReceivedFirstFix = false;

// Movement & Speed State
let lastCoords = { lat: null, lng: null };
let latestTrackerMeta = { sats: 0, assisted: true, fix: false };
let lastSpeedCalcCoords = { lat: null, lng: null, time: null };
let currentSpeedKmh = 0.0;
let animationFrameId = null;

// Telemetry & Last Active Device Record Clock
// "The purpose of the record is when was the last active data we received from the device and not the current one. The last means the very last moment before the device went standby"
let lastActiveWallTime = null;
let lastActiveDeviceTs = null;

try {
  const cached = localStorage.getItem('chalok_last_active_record');
  if (cached) {
    const parsed = JSON.parse(cached);
    lastActiveWallTime = parsed.wallTime || null;
    lastActiveDeviceTs = parsed.deviceTs || null;
  }
} catch (e) {}

// Admin Journey Recording State
let isRecordingTrip = false;
let tripSession = {
  startTime: null,
  timerInterval: null,
  points: [],
  totalDistMeters: 0,
  lastRecordedCoord: null,
  lastRecordedTime: null,
  anomalyRejectedCount: 0,
  unverifiedPoints: 0
};

// =============================================================================
// DHAKA GOVERNMENT E-RICKSHAW FARE STRUCTURE (DEC 23, 2026 DEFAULT + ADMIN CONFIG)
// =============================================================================
const DEFAULT_FARE_CONFIG = {
  minFare: 20,                        // Tk 20 minimum fare for short trips
  minCutoffKm: 0.5,                   // Default 0.5 km cutoff (Admin configurable up to 1.0 km)
  firstKmFare: 30,                    // Tk 30 for first kilometre
  extraKmRate: 15,                    // Tk 15 for each additional km (2 km = Tk 45, 3 km = Tk 60)
  billingMode: 'proportional_rounded',// 'proportional_rounded' | 'step_with_grace'
  graceMeters: 100,                   // 100 m buffer past each km boundary in step_with_grace mode
  roundingStepTk: 1
};

let fareConfig = { ...DEFAULT_FARE_CONFIG };
try {
  const savedFareCfg = localStorage.getItem('chalok_fare_config');
  if (savedFareCfg) {
    fareConfig = normalizeFareConfig(JSON.parse(savedFareCfg));
  }
} catch (e) {}

function normalizeFareConfig(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const minFare = Math.max(5, Math.min(500, Math.round(Number(src.minFare) || DEFAULT_FARE_CONFIG.minFare)));
  const minCutoffKm = Math.max(0.1, Math.min(1.0, parseFloat(src.minCutoffKm) || DEFAULT_FARE_CONFIG.minCutoffKm));
  const firstKmFare = Math.max(minFare, Math.min(500, Math.round(Number(src.firstKmFare) || DEFAULT_FARE_CONFIG.firstKmFare)));
  const extraKmRate = Math.max(1, Math.min(200, Math.round(Number(src.extraKmRate) || DEFAULT_FARE_CONFIG.extraKmRate)));
  const billingMode = (src.billingMode === 'step_with_grace') ? 'step_with_grace' : 'proportional_rounded';
  const graceMeters = Math.max(0, Math.min(500, Math.round(src.graceMeters !== undefined ? Number(src.graceMeters) : DEFAULT_FARE_CONFIG.graceMeters)));
  const roundingStepTk = Math.max(1, Math.min(10, Math.round(Number(src.roundingStepTk) || 1)));
  return { minFare, minCutoffKm, firstKmFare, extraKmRate, billingMode, graceMeters, roundingStepTk };
}

function calculateGovernmentFare(distanceKm, cfg = fareConfig) {
  const c = normalizeFareConfig(cfg);
  const d = Math.max(0, Number(distanceKm) || 0);
  if (d <= c.minCutoffKm + 1e-9) return c.minFare;
  if (d <= 1.0 + 1e-9) return c.firstKmFare;

  const extraKm = d - 1.0;
  if (c.billingMode === 'step_with_grace') {
    const graceKm = c.graceMeters / 1000.0;
    const fullSlabs = Math.floor(extraKm + 1e-9);
    const remainder = Math.max(0, extraKm - fullSlabs);
    const billedExtraSlabs = fullSlabs + (remainder > graceKm ? 1 : 0);
    return Math.round(c.firstKmFare + billedExtraSlabs * c.extraKmRate);
  }

  // Default: Proportional per-meter billing rounded to nearest Tk 1 (fair at 2.001 km -> Tk 45)
  const rawFare = c.firstKmFare + extraKm * c.extraKmRate;
  return Math.round(rawFare / c.roundingStepTk) * c.roundingStepTk;
}

function formatFareRuleSummary(cfg = fareConfig) {
  const c = normalizeFareConfig(cfg);
  const modeTag = c.billingMode === 'step_with_grace' ? `Step +${c.graceMeters}m grace` : 'Pro-rata';
  return `Min ৳${c.minFare} (≤${c.minCutoffKm} km) · 1st km ৳${c.firstKmFare} · +৳${c.extraKmRate}/km (${modeTag})`;
}

// Trips History Cache & Pagination / Search / Sort State
let tripsHistoryCache = {};
try {
  const cachedTrips = localStorage.getItem('chalok_trips_cache');
  if (cachedTrips) {
    tripsHistoryCache = JSON.parse(cachedTrips) || {};
  }
} catch (e) {}
let tripsCurrentPage = 1;
let tripsPerPage = 5;
let tripsSearchQuery = '';
let tripsSortOrder = 'latest'; // 'latest' or 'oldest'
let tripsDebounceTimer = null;

// =============================================================================
// LEAFLET MAP INITIALIZATION (High-Detail Texture Layers Retained)
// =============================================================================
let isAutoCenteringEnabled = true;

function initMainMap() {
  // Check if we have last tested coordinates saved in localStorage to avoid sticking to Lalbagh
  let defaultLat = 23.7684; // Default to East West University / Aftabnagar area
  let defaultLng = 90.4265;
  try {
    const cached = localStorage.getItem('chalok_last_known_coords');
    if (cached) {
      const p = JSON.parse(cached);
      if (p.lat && p.lng && !isNaN(p.lat) && !isNaN(p.lng)) {
        defaultLat = p.lat;
        defaultLng = p.lng;
      }
    }
  } catch (e) {}

  map = L.map('map', {
    zoomControl: false,
    attributionControl: true
  }).setView([defaultLat, defaultLng], 16);

  // Position zoom controls nicely
  L.control.zoom({ position: 'bottomleft' }).addTo(map);

  // High-Detail Base Layers (Existing 3 Themes + Custom Obsidian Dark Theme)
  const detailedStreets = L.tileLayer('https://mt{s}.google.com/vt/lyrs=m&x={x}&y={y}&z={z}', {
    maxZoom: 20,
    subdomains: '0123',
    attribution: '&copy; Google Maps'
  });

  const osmHumanitarian = L.tileLayer('https://{s}.tile.openstreetmap.fr/hot/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; OpenStreetMap'
  });

  const satelliteHybrid = L.tileLayer('https://mt{s}.google.com/vt/lyrs=y&x={x}&y={y}&z={z}', {
    maxZoom: 20,
    subdomains: '0123',
    attribution: '&copy; Google Satellite'
  });

  const obsidianDark = L.tileLayer('https://mt{s}.google.com/vt/lyrs=m&x={x}&y={y}&z={z}', {
    maxZoom: 20,
    subdomains: '0123',
    className: 'chalok-obsidian-tiles',
    attribution: '&copy; Google Maps (Obsidian Dark)'
  });

  const baseMaps = {
    "Detailed Streets": detailedStreets,
    "OSM Humanitarian": osmHumanitarian,
    "Satellite Hybrid": satelliteHybrid,
    "Obsidian Dark": obsidianDark
  };

  const initialLayer = baseMaps[activeMapThemeName] || detailedStreets;
  activeMapThemeName = baseMaps[activeMapThemeName] ? activeMapThemeName : "Detailed Streets";
  initialLayer.addTo(map);
  const mapEl = document.getElementById('map');
  if (mapEl) mapEl.classList.toggle('theme-obsidian-dark', activeMapThemeName === 'Obsidian Dark');

  L.control.layers(baseMaps, null, { position: 'topright' }).addTo(map);

  map.on('baselayerchange', (e) => {
    activeMapThemeName = e.name;
    if (mapEl) mapEl.classList.toggle('theme-obsidian-dark', e.name === 'Obsidian Dark');
    try {
      localStorage.setItem('chalok_map_theme', e.name);
    } catch (err) {}
    syncModalMapTheme(e.name);
  });

  // Custom DivIcon for Vehicle Marker using Lucide Map-Pin SVG
  const trackerIcon = L.divIcon({
    className: 'custom-tracker-pin-marker',
    html: `
      <div class="pin-pulse-halo"></div>
      <div class="pin-container">
        <svg xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-map-pin chalok-pin-svg">
          <path d="M20 10c0 4.993-5.539 10.193-7.399 11.799a1 1 0 0 1-1.202 0C9.539 20.193 4 14.993 4 10a8 8 0 0 1 16 0"/>
          <circle cx="12" cy="10" r="3"/>
        </svg>
      </div>
    `,
    iconSize: [32, 40],
    iconAnchor: [16, 36],
    popupAnchor: [0, -36]
  });

  // Initial minimal accuracy bubble for approximate standby/A-GPS vicinity
  accuracyBubble = L.circle([defaultLat, defaultLng], {
    radius: 180,
    color: '#00e5ff',
    weight: 1.5,
    opacity: 0.65,
    fillColor: '#00e5ff',
    fillOpacity: 0.08,
    dashArray: '5, 8',
    className: 'chalok-accuracy-bubble'
  }).addTo(map);
  accuracyBubble.bindTooltip("Device approximate vicinity (~180m area)", {
    direction: 'top',
    offset: [0, -10],
    className: 'bubble-clean-tooltip'
  });

  trackerMarker = L.marker([defaultLat, defaultLng], { icon: trackerIcon }).addTo(map);
  trackerMarker.bindPopup('<b>CHALOK Vehicle</b><br>Standby position');

  // Recenter button listener with active state toggle
  const btnRecenter = document.getElementById('btnRecenter');
  if (btnRecenter) {
    btnRecenter.classList.add('active'); // active by default on load
    btnRecenter.addEventListener('click', () => {
      isAutoCenteringEnabled = true;
      btnRecenter.classList.add('active');
      if (lastCoords.lat !== null && lastCoords.lng !== null) {
        map.flyTo([lastCoords.lat, lastCoords.lng], 17, { duration: 0.8 });
      }
    });
  }

  // Detect when user manually explores the map (drag, pinch, zoom, scroll) -> pause auto-follow
  const pauseAutoFollow = () => {
    isAutoCenteringEnabled = false;
    if (btnRecenter) btnRecenter.classList.remove('active');
  };

  map.on('dragstart', pauseAutoFollow);
  map.on('zoomstart', pauseAutoFollow);

  // Multiple staged size invalidations to ensure full rendering on phones
  setTimeout(ensureMapRender, 100);
  setTimeout(ensureMapRender, 300);
  setTimeout(ensureMapRender, 800);
}

function ensureMapRender() {
  if (map) {
    map.invalidateSize();
    if (isAutoCenteringEnabled && lastCoords.lat !== null && lastCoords.lng !== null) {
      map.panTo([lastCoords.lat, lastCoords.lng], { animate: false });
    }
  }
}
window.ensureMapRender = ensureMapRender;

// Presentation-only helpers delegating to ui-motion.js (graceful fallback if unavailable)
function isMobileUI() {
  return window.innerWidth <= 767;
}

function uiNotify(msg, variant = '') {
  if (window.ChalokUI && typeof window.ChalokUI.notify === 'function') {
    window.ChalokUI.notify(msg, variant);
  }
}

function uiConfirm(opts) {
  if (window.ChalokUI && typeof window.ChalokUI.confirm === 'function') {
    return window.ChalokUI.confirm(opts);
  }
  return Promise.resolve(false);
}

function uiPrompt(opts) {
  if (window.ChalokUI && typeof window.ChalokUI.prompt === 'function') {
    return window.ChalokUI.prompt(opts);
  }
  return Promise.resolve(null);
}

function uiSetCounter(el, text) {
  if (!el) return;
  if (window.ChalokUI && typeof window.ChalokUI.updateCounterText === 'function') {
    window.ChalokUI.updateCounterText(el, text);
  } else {
    el.textContent = text;
  }
}

function syncModalMapTheme(themeName) {
  if (!modalMap || !modalBaseLayers) return;
  const targetLayer = modalBaseLayers[themeName] || modalBaseLayers["Detailed Streets"];
  Object.values(modalBaseLayers).forEach((layer) => {
    if (modalMap.hasLayer(layer) && layer !== targetLayer) {
      modalMap.removeLayer(layer);
    }
  });
  if (!modalMap.hasLayer(targetLayer)) {
    targetLayer.addTo(modalMap);
  }
  const modalEl = document.getElementById('modalMap');
  if (modalEl) modalEl.classList.toggle('theme-obsidian-dark', themeName === 'Obsidian Dark');
}

// Modal Map Initialization (Created lazily)
function getModalMap() {
  if (!modalMap) {
    modalMap = L.map('modalMap', {
      zoomControl: true,
      attributionControl: false
    }).setView([23.7186, 90.3837], 15);

    modalBaseLayers = {
      "Detailed Streets": L.tileLayer('https://mt{s}.google.com/vt/lyrs=m&x={x}&y={y}&z={z}', {
        maxZoom: 20,
        subdomains: '0123'
      }),
      "OSM Humanitarian": L.tileLayer('https://{s}.tile.openstreetmap.fr/hot/{z}/{x}/{y}.png', {
        maxZoom: 19
      }),
      "Satellite Hybrid": L.tileLayer('https://mt{s}.google.com/vt/lyrs=y&x={x}&y={y}&z={z}', {
        maxZoom: 20,
        subdomains: '0123'
      }),
      "Obsidian Dark": L.tileLayer('https://mt{s}.google.com/vt/lyrs=m&x={x}&y={y}&z={z}', {
        maxZoom: 20,
        subdomains: '0123',
        className: 'chalok-obsidian-tiles'
      })
    };

    const initialModalLayer = modalBaseLayers[activeMapThemeName] || modalBaseLayers["Detailed Streets"];
    initialModalLayer.addTo(modalMap);
    const modalEl = document.getElementById('modalMap');
    if (modalEl) modalEl.classList.toggle('theme-obsidian-dark', activeMapThemeName === 'Obsidian Dark');

    L.control.layers(modalBaseLayers, null, { position: 'topright' }).addTo(modalMap);
    modalMap.on('baselayerchange', (e) => {
      if (modalEl) modalEl.classList.toggle('theme-obsidian-dark', e.name === 'Obsidian Dark');
    });
  } else {
    syncModalMapTheme(activeMapThemeName);
  }
  return modalMap;
}

// =============================================================================
// HAVERSINE DISTANCE & SPEED CALCULATION
// =============================================================================
function calcDistanceMeters(lat1, lon1, lat2, lon2) {
  const R = 6371000; // Earth radius in meters
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLon = (lon2 - lon1) * Math.PI / 180;
  const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
            Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
            Math.sin(dLon / 2) * Math.sin(dLon / 2);
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

// Compute speed smoothly from coordinate movement
function updateCalculatedSpeed(newLat, newLng) {
  const now = performance.now();

  if (lastSpeedCalcCoords.lat === null || lastSpeedCalcCoords.time === null) {
    lastSpeedCalcCoords = { lat: newLat, lng: newLng, time: now };
    currentSpeedKmh = 0.0;
    renderSpeedUI(0.0);
    return;
  }

  const distMeters = calcDistanceMeters(
    lastSpeedCalcCoords.lat,
    lastSpeedCalcCoords.lng,
    newLat,
    newLng
  );
  const dtSec = (now - lastSpeedCalcCoords.time) / 1000;

  // Stationarity filter: movement under 2.5 meters in 3 seconds is drift / jitter
  if (distMeters < 2.5) {
    currentSpeedKmh = 0.0;
    renderSpeedUI(0.0);
    return;
  }

  if (dtSec >= 1.0) {
    const rawSpeed = (distMeters / dtSec) * 3.6; // m/s to km/h
    
    // Discard unrealistic GPS multi-path teleport jumps (>130 km/h)
    if (rawSpeed < 130) {
      // Exponential moving average filter (40% new, 60% current)
      currentSpeedKmh = (currentSpeedKmh * 0.6) + (rawSpeed * 0.4);
    }
    
    lastSpeedCalcCoords = { lat: newLat, lng: newLng, time: now };
    renderSpeedUI(currentSpeedKmh);
  }
}

function renderSpeedUI(speed) {
  const formatted = speed > 0.4 ? speed.toFixed(1) : '0.0';
  document.getElementById('speedVal').textContent = formatted;
  document.getElementById('telemSpeed').textContent = `${formatted} km/h`;

  const speedStatusEl = document.getElementById('speedStatus');
  if (speedStatusEl) {
    speedStatusEl.classList.remove('brta-overspeed');
    if (speed < 0.8) {
      speedStatusEl.textContent = 'Stationary';
    } else if (speed <= 15.0) {
      speedStatusEl.textContent = 'Safe (<=15 Zone OK)';
    } else if (speed <= 25.0) {
      speedStatusEl.textContent = 'BRTA City OK (<=25)';
    } else {
      speedStatusEl.textContent = 'BRTA OVERSPEED (>25)';
      speedStatusEl.classList.add('brta-overspeed');
    }
  }

  const liveTripSpeedEl = document.getElementById('liveTripSpeed');
  if (liveTripSpeedEl) {
    liveTripSpeedEl.innerHTML = `${formatted} <small>km/h</small>`;
  }
}

// =============================================================================
// KINEMATIC POSITION FILTER & MULTIPATH ANTI-BOUNCE ENGINE
// =============================================================================
// Filters urban canyon GPS reflections (satellite bouncing from building walls)
// without street-snapping, preserving off-road, field, and terrace paths.
let filteredPos = { lat: null, lng: null };
let lastFilterPacketTime = null;
let lastMarkerPacketTime = null;

function applyKinematicFilter(rawLat, rawLng, sats = 0) {
  const now = performance.now();

  // First reading: initialize filter directly
  if (filteredPos.lat === null || filteredPos.lng === null) {
    filteredPos = { lat: rawLat, lng: rawLng };
    lastFilterPacketTime = now;
    return { lat: rawLat, lng: rawLng };
  }

  const dtSec = lastFilterPacketTime ? Math.max((now - lastFilterPacketTime) / 1000, 0.5) : 3.0;
  lastFilterPacketTime = now;

  const rawDistMeters = calcDistanceMeters(filteredPos.lat, filteredPos.lng, rawLat, rawLng);
  const rawSpeedKmh = (rawDistMeters / dtSec) * 3.6;

  // 1. Stationary Deadband Suppression:
  // When testing on hand or stopping at a terrace/hostel gate, GPS multipath jitter
  // causes 2-4 meter random squiggles into building walls. Clamp to stationary.
  if (rawDistMeters < 2.0) {
    return { lat: filteredPos.lat, lng: filteredPos.lng };
  }

  // 2. Outlier Teleport Jump Rejection (Multipath Wall Reflection):
  // When walking or e-rickshaw riding, sudden jumps > 35m in 3s (> 42 km/h) are reflections
  if (rawSpeedKmh > 55.0) {
    // Heavily damp the teleport jump by clamping max displacement
    const maxAllowedDist = 12.0 * dtSec; // max ~43 km/h
    const ratio = maxAllowedDist / rawDistMeters;
    rawLat = filteredPos.lat + (rawLat - filteredPos.lat) * ratio;
    rawLng = filteredPos.lng + (rawLng - filteredPos.lng) * ratio;
  }

  // 3. Adaptive Exponential Smoothing (EMA):
  // If satellite count is low (poor PDOP / heavy urban canyon), smooth more aggressively.
  // If moving briskly with high satellite count, follow more responsively.
  let alpha = 0.55;
  if (sats >= 8 && rawSpeedKmh > 8.0) {
    alpha = 0.75; // Confident movement: follow responsive trajectory
  } else if (rawSpeedKmh < 4.0 || sats < 5) {
    alpha = 0.38; // Walking / multipath canyon: heavier smoothing against lateral wall bounces
  }

  filteredPos.lat = filteredPos.lat + alpha * (rawLat - filteredPos.lat);
  filteredPos.lng = filteredPos.lng + alpha * (rawLng - filteredPos.lng);

  return { lat: filteredPos.lat, lng: filteredPos.lng };
}

// Chaikin's Corner-Cutting Spline Smoothing Algorithm
// Turns jagged polygonal GPS line segments into smooth organic trajectories
function chaikinSmooth(points, iterations = 1) {
  if (!points || points.length <= 2) return points;
  let smoothed = points;
  for (let it = 0; it < iterations; it++) {
    const next = [];
    next.push(smoothed[0]); // Preserve start point exactly
    for (let i = 0; i < smoothed.length - 1; i++) {
      const p0 = smoothed[i];
      const p1 = smoothed[i + 1];
      // Q = 0.75 * p0 + 0.25 * p1
      const q = [0.75 * p0[0] + 0.25 * p1[0], 0.75 * p0[1] + 0.25 * p1[1]];
      // R = 0.25 * p0 + 0.75 * p1
      const r = [0.25 * p0[0] + 0.75 * p1[0], 0.25 * p0[1] + 0.75 * p1[1]];
      next.push(q);
      next.push(r);
    }
    next.push(smoothed[smoothed.length - 1]); // Preserve end point exactly
    smoothed = next;
  }
  return smoothed;
}

// =============================================================================
// CONTINUOUS FLUID MARKER ANIMATION (ZERO STUTTER ENGINE)
// =============================================================================
function animateMarker(newLat, newLng) {
  if (lastCoords.lat === null || lastCoords.lng === null) {
    lastCoords = { lat: newLat, lng: newLng };
    trackerMarker.setLatLng([newLat, newLng]);
    if (accuracyBubble) accuracyBubble.setLatLng([newLat, newLng]);
    return;
  }

  const dist = calcDistanceMeters(lastCoords.lat, lastCoords.lng, newLat, newLng);
  if (dist < 0.8) return; // Microscopic threshold

  const now = performance.now();
  let packetInterval = 3000;
  if (lastMarkerPacketTime !== null) {
    const dt = now - lastMarkerPacketTime;
    if (dt >= 800 && dt <= 8000) {
      packetInterval = dt;
    }
  }
  lastMarkerPacketTime = now;

  // Fluid duration matches the actual telemetry cycle (e.g. 2600ms for 3s gap)
  // Completely eliminates the 800ms jump + 2.2s dead freeze stutter!
  const duration = Math.min(Math.max(packetInterval * 0.90, 1000), 4500);

  const startLat = lastCoords.lat;
  const startLng = lastCoords.lng;
  const startTime = performance.now();

  if (animationFrameId) cancelAnimationFrame(animationFrameId);

  function step(time) {
    const progress = Math.min((time - startTime) / duration, 1);
    // Smooth cubic ease-out
    const ease = 1 - Math.pow(1 - progress, 3);

    const curLat = startLat + (newLat - startLat) * ease;
    const curLng = startLng + (newLng - startLng) * ease;

    trackerMarker.setLatLng([curLat, curLng]);
    if (accuracyBubble) accuracyBubble.setLatLng([curLat, curLng]);

    if (progress < 1) {
      animationFrameId = requestAnimationFrame(step);
    } else {
      lastCoords = { lat: newLat, lng: newLng };
    }
  }

  animationFrameId = requestAnimationFrame(step);
}

// =============================================================================
// APPROXIMATE ACCURACY BUBBLE (A-GPS & UNLOCKED VICINITY ENGINE)
// =============================================================================
function updateAccuracyBubble(lat, lng, sats, isAssisted) {
  const is3dLocked = (sats >= 4 && !isAssisted);

  if (is3dLocked) {
    // 3D Satellite Fix locked: pinpoint accurate down to street meters, remove approximate bubble
    if (accuracyBubble && map) {
      map.removeLayer(accuracyBubble);
      accuracyBubble = null;
    }
  } else {
    // GPS NOT locked (Modem/Wi-Fi A-GPS seed or searching): show minimal clean vicinity bubble
    if (!accuracyBubble && map) {
      accuracyBubble = L.circle([lat, lng], {
        radius: 180, // Approximate radius (~180 meters)
        color: '#00e5ff',
        weight: 1.5,
        opacity: 0.65,
        fillColor: '#00e5ff',
        fillOpacity: 0.08,
        dashArray: '5, 8',
        className: 'chalok-accuracy-bubble'
      }).addTo(map);

      accuracyBubble.bindTooltip("Device approximate vicinity (~180m area)", {
        direction: 'top',
        offset: [0, -10],
        className: 'bubble-clean-tooltip'
      });
    } else if (accuracyBubble) {
      accuracyBubble.setLatLng([lat, lng]);
    }
  }
}

// =============================================================================
// DEVICE RECORDED TIMESTAMP & AGE TICKER (1-Second Engine)
// =============================================================================
function updateLastRecordedDisplay() {
  const pillText = document.getElementById('lastRecordedText');
  const telemText = document.getElementById('telemLastRec');
  const statusDetail = document.getElementById('mapStatusDetail');

  if (!lastActiveWallTime) {
    const fallbackFull = isSharingActive ? 'Streaming live...' : 'Waiting for device...';
    if (pillText) pillText.textContent = isMobileUI() ? (isSharingActive ? 'now' : 'waiting') : fallbackFull;
    if (telemText) telemText.textContent = fallbackFull;
    if (statusDetail) statusDetail.textContent = fallbackFull;
    return;
  }

  const elapsedSec = Math.max(0, Math.floor((Date.now() - lastActiveWallTime) / 1000));
  let relativeAgeStr = '';
  let compactAgeStr = '';

  if (elapsedSec < 5) {
    relativeAgeStr = 'Just now';
    compactAgeStr = 'now';
  } else if (elapsedSec < 60) {
    relativeAgeStr = `${elapsedSec}s ago`;
    compactAgeStr = `${elapsedSec}s ago`;
  } else if (elapsedSec < 3600) {
    const m = Math.floor(elapsedSec / 60);
    relativeAgeStr = `${m}m ago`;
    compactAgeStr = `${m}m ago`;
  } else if (elapsedSec < 86400) {
    const h = Math.floor(elapsedSec / 3600);
    relativeAgeStr = `>${h}h ago`;
    compactAgeStr = `${h}h ago`;
  } else {
    const d = Math.floor(elapsedSec / 86400);
    relativeAgeStr = `${d}d ago`;
    compactAgeStr = `${d}d ago`;
  }

  // Determine actual recorded clock time
  let clockTimeStr = '';
  if (lastActiveDeviceTs && lastActiveDeviceTs > 1577836800000) {
    // GPS Real-world UTC epoch
    const d = new Date(lastActiveDeviceTs);
    clockTimeStr = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  } else {
    // Wall time receipt of device packet
    const d = new Date(lastActiveWallTime);
    clockTimeStr = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }

  if (isSharingActive) {
    const fullDisplay = `Live: ${clockTimeStr} (${relativeAgeStr})`;
    if (pillText) {
      if (isMobileUI()) {
        pillText.textContent = compactAgeStr;
      } else {
        pillText.innerHTML = `<span class="rec-prefix live">Live:</span> ${clockTimeStr} (${relativeAgeStr})`;
      }
    }
    if (telemText) telemText.textContent = isMobileUI() ? `${clockTimeStr} · ${compactAgeStr}` : fullDisplay;
    if (statusDetail) statusDetail.textContent = fullDisplay;
  } else {
    const fullDisplay = `Last Active: ${clockTimeStr} (${relativeAgeStr} • Standby)`;
    if (pillText) {
      if (isMobileUI()) {
        pillText.textContent = compactAgeStr;
      } else {
        pillText.innerHTML = `<span class="rec-prefix standby">Last Active:</span> ${clockTimeStr} (${relativeAgeStr} • Standby)`;
      }
    }
    if (telemText) telemText.textContent = isMobileUI() ? `${clockTimeStr} · ${compactAgeStr}` : fullDisplay;
    if (statusDetail) statusDetail.textContent = `Last active ${clockTimeStr} (${relativeAgeStr})`;
  }
}

function isPacketServerTimeFresh(data, nowWall) {
  if (!data) return false;
  const estServerNow = nowWall + serverTimeOffsetMs;
  if (typeof data.serverTime === 'number' && data.serverTime > 1577836800000) {
    const ageMs = estServerNow - data.serverTime;
    return ageMs >= -15000 && ageMs <= TRACKER_HEARTBEAT_TIMEOUT_MS;
  }
  if (typeof data.timestamp === 'number' && data.timestamp > 1577836800000) {
    const ageMs = estServerNow - data.timestamp;
    return ageMs >= -15000 && ageMs <= Math.max(TRACKER_HEARTBEAT_TIMEOUT_MS, 25000);
  }
  return false;
}

function applyEffectiveSharingState() {
  const now = Date.now();
  const heartbeatFresh = (lastFreshTelemetryWallMs > 0) && ((now - lastFreshTelemetryWallMs) <= TRACKER_HEARTBEAT_TIMEOUT_MS);
  if (!heartbeatFresh) {
    livePacketBypassActive = false;
  }
  const inStartGrace = (now <= activeGraceUntilMs);
  const effectiveActive = Boolean(
    (firebaseActiveFlag && (heartbeatFresh || inStartGrace)) ||
    (livePacketBypassActive && heartbeatFresh && now > explicitStopLockUntilMs)
  );

  const stateChanged = (effectiveActive !== isSharingActive);
  const rideJustEnded = (isSharingActive === true && !effectiveActive);
  isSharingActive = effectiveActive;

  // Always keep Floating Ride Pill in sync
  const sharingPill = document.getElementById('rideSharingBadge');
  const sharingLabel = document.getElementById('rideSharingLabel');
  if (sharingPill && sharingLabel) {
    if (isSharingActive) {
      sharingPill.className = 'sharing-pill active';
      sharingLabel.textContent = isMobileUI() ? 'Live' : 'SHARING ACTIVE';
    } else {
      sharingPill.className = 'sharing-pill stopped';
      sharingLabel.textContent = isMobileUI() ? 'Standby' : 'STANDBY';
    }
  }

  // Sync Motion Lab mobile inline link text
  const kinMobLink = document.getElementById('kinMobileLinkState');
  if (kinMobLink) {
    kinMobLink.textContent = isSharingActive ? 'Live' : 'Standby';
    kinMobLink.classList.toggle('live', isSharingActive);
  }

  if (stateChanged) {
    if (rideJustEnded) {
      handleRideEnded();
    }
    updateAdminRecordingUI();
    updateLastRecordedDisplay();
    if (typeof updateKinematicsStandbyStatus === 'function') {
      updateKinematicsStandbyStatus();
    }
  }
}

setInterval(() => {
  applyEffectiveSharingState();
  updateLastRecordedDisplay();
}, 1000);

// Prevent false STANDBY when mobile browser or background tab resumes after timer throttling
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && (firebaseActiveFlag || isSharingActive)) {
    activeGraceUntilMs = Math.max(activeGraceUntilMs, Date.now() + 7000);
    applyEffectiveSharingState();
  }
});

// =============================================================================
// FIREBASE REALTIME LISTENERS
// =============================================================================
function setupFirebaseListeners() {
  // 0. Firebase Server Clock Offset (keeps liveness checks accurate even if phone clock drifts)
  db.ref('.info/serverTimeOffset').on('value', (snap) => {
    serverTimeOffsetMs = Number(snap.val()) || 0;
    hasServerTimeOffset = true;

    // Immediately re-evaluate any initial packet that arrived before the clock offset synced
    if (latestTrackerSnapshot) {
      const nowWall = Date.now();
      const { data } = latestTrackerSnapshot;
      if (isPacketServerTimeFresh(data, nowWall)) {
        lastFreshTelemetryWallMs = nowWall;
        activeGraceUntilMs = 0;
        if (nowWall > explicitStopLockUntilMs && firebaseActiveFlag) {
          livePacketBypassActive = true;
        }
      } else if (!lastFreshTelemetryWallMs && firebaseActiveFlag) {
        if (typeof data.serverTime === 'number' && data.serverTime > 1577836800000) {
          lastActiveWallTime = data.serverTime - serverTimeOffsetMs;
          lastActiveDeviceTs = data.timestamp || data.serverTime;
        }
        activeGraceUntilMs = 0;
      }
      applyEffectiveSharingState();
      updateLastRecordedDisplay();
    }
  });

  // A. Connection Status
  db.ref('.info/connected').on('value', (snap) => {
    const badge = document.getElementById('connectionBadge');
    const label = document.getElementById('connectionText');
    const mobBanner = document.getElementById('mobileConnBanner');
    if (snap.val() === true) {
      badge.className = 'status-pill connected';
      label.textContent = 'Live Connected';
      if (mobBanner) {
        mobBanner.classList.add('hidden');
        mobBanner.classList.remove('offline');
      }
      // Grant brief reconnect grace if device was active so network resume doesn't falsely flip to STANDBY
      if (firebaseActiveFlag || isSharingActive) {
        activeGraceUntilMs = Math.max(activeGraceUntilMs, Date.now() + 7000);
        applyEffectiveSharingState();
      }
    } else {
      badge.className = 'status-pill disconnected';
      label.textContent = 'Offline';
      if (mobBanner) {
        mobBanner.textContent = 'Offline';
        mobBanner.classList.remove('hidden');
        mobBanner.classList.add('offline');
      }
    }
  });

  // B. Tracker Sharing Status (tracker/active) — gated by 20s live heartbeat watchdog
  let prevFirebaseActiveFlag = null;
  db.ref('tracker/active').on('value', (snap) => {
    const newFlag = (snap.val() === true);
    const turnedOnLive = (prevFirebaseActiveFlag === false && newFlag === true);
    const initialActiveLoad = (prevFirebaseActiveFlag === null && newFlag === true);
    prevFirebaseActiveFlag = newFlag;
    firebaseActiveFlag = newFlag;

    if (turnedOnLive) {
      // Driver just pressed Button 1: clear stop lock and grant 12s grace for first 3s batch (incl. 4G TLS handshake)
      explicitStopLockUntilMs = 0;
      activeGraceUntilMs = Date.now() + 12000;
    } else if (initialActiveLoad) {
      explicitStopLockUntilMs = 0;
      const nowWall = Date.now();
      if (latestTrackerSnapshot && hasServerTimeOffset && isPacketServerTimeFresh(latestTrackerSnapshot.data, nowWall)) {
        lastFreshTelemetryWallMs = nowWall;
        activeGraceUntilMs = 0;
      } else if (!hasServerTimeOffset || !hasHandledInitialPacket) {
        // Brief 5s window while initial snapshot & serverTimeOffset finish syncing
        activeGraceUntilMs = Math.max(activeGraceUntilMs, nowWall + 5000);
      }
    } else if (!newFlag) {
      // Explicit stop via Button 2 -> immediate STANDBY (lock out any 1 racing in-flight packet for 4.5s)
      livePacketBypassActive = false;
      activeGraceUntilMs = 0;
      lastFreshTelemetryWallMs = 0;
      explicitStopLockUntilMs = Date.now() + 4500;
    }

    applyEffectiveSharingState();
    updateAdminRecordingUI();
    updateLastRecordedDisplay();
    if (typeof updateKinematicsStandbyStatus === 'function') {
      updateKinematicsStandbyStatus();
    }
  });

  // C. Live Telemetry & GPS Coordinates (tracker/current)
  db.ref('tracker/current').on('value', (snap) => {
    const data = snap.val();
    if (!data) return;

    const nowWall = Date.now();
    const pktSig = `${data.serverTime || ''}_${data.deviceMillis || ''}_${data.batchId || ''}_${data.timestamp || ''}`;
    latestTrackerSnapshot = { data, arrivalWallMs: nowWall, pktSig };

    // 1. Live changing packet while page is open is direct proof ESP32 is transmitting right now (immune to clock skew)
    const isLivePacketChange = hasHandledInitialPacket && (pktSig !== lastSeenPacketSig);
    const unlockedLiveChange = isLivePacketChange && (nowWall > explicitStopLockUntilMs);

    // 2. Server-timestamp freshness check (resolves active vs. powered-off instantly even on first page load)
    const serverTimeFresh = hasServerTimeOffset ? isPacketServerTimeFresh(data, nowWall) : false;

    let packetIsFresh = unlockedLiveChange || serverTimeFresh;

    if (!packetIsFresh && !hasHandledInitialPacket) {
      if (!hasServerTimeOffset && firebaseActiveFlag) {
        // Wait briefly for .info/serverTimeOffset to arrive and evaluate exact age
        activeGraceUntilMs = Math.max(activeGraceUntilMs, nowWall + 5000);
      } else if (!(typeof data.serverTime === 'number' && data.serverTime > 1577836800000) && firebaseActiveFlag && pktSig !== lastSeenPacketSig) {
        // Legacy firmware without serverTime: wait up to 8s for a second live packet before declaring STANDBY
        activeGraceUntilMs = Math.max(activeGraceUntilMs, nowWall + 8000);
      }
    }

    hasHandledInitialPacket = true;
    if (pktSig !== lastSeenPacketSig) {
      lastSeenPacketSig = pktSig;
      try {
        localStorage.setItem('chalok_last_seen_sig', pktSig);
      } catch (e) {}
    }

    if (packetIsFresh) {
      lastFreshTelemetryWallMs = nowWall;
      activeGraceUntilMs = 0;
      if (unlockedLiveChange) {
        // ESP32 only sends /tracker/current when sharingActive == true; keep UI live even if /tracker/active lagged
        livePacketBypassActive = true;
      }
    } else if (hasServerTimeOffset && typeof data.serverTime === 'number' && data.serverTime > 1577836800000) {
      // Preserve true historical Last Active time from Firebase server timestamp when powered off
      lastActiveWallTime = data.serverTime - serverTimeOffsetMs;
      lastActiveDeviceTs = data.timestamp || data.serverTime;
    }

    applyEffectiveSharingState();

    // Only update "last active data" when a genuinely fresh active packet arrived
    if (isSharingActive && packetIsFresh) {
      lastActiveWallTime = (typeof data.serverTime === 'number' && data.serverTime > 1577836800000)
        ? (data.serverTime - serverTimeOffsetMs)
        : nowWall;
      lastActiveDeviceTs = data.timestamp || data.serverTime || null;
      try {
        localStorage.setItem('chalok_last_active_record', JSON.stringify({
          wallTime: lastActiveWallTime,
          deviceTs: lastActiveDeviceTs
        }));
      } catch (e) {}
      updateLastRecordedDisplay();
    }

    const lat = parseFloat(data.lat);
    const lng = parseFloat(data.lng);
    const sats = data.satellites || 0;

    // Acceleration X, Y, Z (in g)
    const ax = data.ax !== undefined ? parseFloat(data.ax) : 0.0;
    const ay = data.ay !== undefined ? parseFloat(data.ay) : 0.0;
    const az = data.az !== undefined ? parseFloat(data.az) : 0.0;

    // Angles: Tilt, Roll, Pitch
    const tilt = data.tilt !== undefined ? parseFloat(data.tilt) : 0.0;
    const roll = data.roll !== undefined ? parseFloat(data.roll) : 0.0;
    const pitch = data.pitch !== undefined ? parseFloat(data.pitch) : 0.0;

    // Update Telemetry & UI Cards
    document.getElementById('satsVal').textContent = sats;
    document.getElementById('gpsFixStatus').textContent = isMobileUI()
      ? (sats >= 4 ? '3D Fix' : (data.assisted ? 'A-GPS' : 'Searching'))
      : (sats >= 4 ? '3D GPS Fix' : (data.assisted ? 'A-GPS (Wi-Fi Seed)' : 'Searching Sky'));
    document.getElementById('tiltVal').textContent = tilt.toFixed(1);
    document.getElementById('tiltSubtext').textContent = `Roll: ${roll.toFixed(1)}° | Pitch: ${pitch.toFixed(1)}°`;
    const mobAttEl = document.getElementById('mobileAttitudeVal');
    if (mobAttEl) mobAttEl.textContent = `Roll ${roll.toFixed(1)}° · Pitch ${pitch.toFixed(1)}°`;

    // MPU chips on Ride Card
    document.getElementById('accelX').textContent = (ax >= 0 ? '+' : '') + ax.toFixed(2) + ' g';
    document.getElementById('accelY').textContent = (ay >= 0 ? '+' : '') + ay.toFixed(2) + ' g';
    document.getElementById('accelZ').textContent = (az >= 0 ? '+' : '') + az.toFixed(2) + ' g';

    // Telemetry View Page Elements
    document.getElementById('telemTilt').textContent = `${tilt.toFixed(1)}°`;
    document.getElementById('telemRoll').textContent = `${roll.toFixed(1)}°`;
    document.getElementById('telemPitch').textContent = `${pitch.toFixed(1)}°`;
    document.getElementById('telemSats').textContent = `${sats} satellites`;
    document.getElementById('telemAxVal').textContent = `${(ax >= 0 ? '+' : '') + ax.toFixed(2)} g`;
    document.getElementById('telemAyVal').textContent = `${(ay >= 0 ? '+' : '') + ay.toFixed(2)} g`;
    document.getElementById('telemAzVal').textContent = `${(az >= 0 ? '+' : '') + az.toFixed(2)} g`;

    // Fill bars for G-force (normalized between -2g and +2g => 0% to 100%)
    const pctX = Math.min(Math.max(((ax + 2) / 4) * 100, 5), 95);
    const pctY = Math.min(Math.max(((ay + 2) / 4) * 100, 5), 95);
    const pctZ = Math.min(Math.max(((az + 2) / 4) * 100, 5), 95);
    document.getElementById('barAx').style.width = `${pctX}%`;
    document.getElementById('barAy').style.width = `${pctY}%`;
    document.getElementById('barAz').style.width = `${pctZ}%`;

    // Prefer native GPS Doppler speed when 3D fix is locked and hardware sends it
    if (data.fix === true && data.speed !== undefined && !isNaN(parseFloat(data.speed))) {
      currentSpeedKmh = Math.max(0.0, parseFloat(data.speed));
      renderSpeedUI(currentSpeedKmh);
    }

    // Stream live to Kinematics Motion Lab HUD & Data Logger (with 3s real-sample batch support)
    if (typeof updateKinematicsTelemetry === 'function') {
      updateKinematicsTelemetry({
        ax, ay, az, tilt, roll, pitch,
        speed: currentSpeedKmh,
        timestamp: data.timestamp || Date.now(),
        deviceMillis: data.deviceMillis || 0,
        batchId: data.batchId !== undefined ? data.batchId : null,
        batch: Array.isArray(data.batch) ? data.batch : null
      });
    }

    // Coordinates
    if (!isNaN(lat) && !isNaN(lng)) {
      latestTrackerMeta = {
        sats: sats,
        assisted: Boolean(data.assisted),
        fix: data.fix === true
      };
      // Pass through Kinematic Filter (cancels multipath wall bounces)
      const smoothed = applyKinematicFilter(lat, lng, sats);
      const sLat = smoothed.lat;
      const sLng = smoothed.lng;

      document.getElementById('telemLat').textContent = sLat.toFixed(6);
      document.getElementById('telemLng').textContent = sLng.toFixed(6);

      const latEl = document.getElementById('coordLatVal');
      const lngEl = document.getElementById('coordLngVal');
      if (latEl) latEl.textContent = sLat.toFixed(6) + '°';
      if (lngEl) lngEl.textContent = sLng.toFixed(6) + '°';

      const pill = document.getElementById('coordsSourcePill');
      if (pill) {
        if (data.assisted) {
          pill.textContent = 'A-GPS (Wi-Fi)';
          pill.classList.add('pill-agps');
        } else {
          pill.textContent = sats >= 4 ? '3D FIX' : 'GPS';
          pill.classList.remove('pill-agps');
        }
      }

      // Animate Marker Smoothly (Continuous non-stuttering interpolation)
      animateMarker(sLat, sLng);

      // Update approximate accuracy bubble until live 3D satellite lock is acquired
      updateAccuracyBubble(sLat, sLng, sats, data.assisted);

      // Save to localStorage so future page visits immediately open at the real location
      try {
        localStorage.setItem('chalok_last_known_coords', JSON.stringify({ lat: sLat, lng: sLng }));
      } catch (e) {}

      // Intelligent Reactive Map Centering:
      // Smoothly follows target ONLY when auto-centering is active; manual zoom/pan leaves view free
      if (map) {
        if (!hasReceivedFirstFix) {
          map.flyTo([sLat, sLng], 17, { duration: 0.6 });
          hasReceivedFirstFix = true;
          isAutoCenteringEnabled = true;
          const btnRecenter = document.getElementById('btnRecenter');
          if (btnRecenter) btnRecenter.classList.add('active');
        } else if (isAutoCenteringEnabled) {
          map.panTo([sLat, sLng], { animate: true, duration: 0.6 });
        }
      }

      // Calculate speed dynamically from coordinates movement
      updateCalculatedSpeed(sLat, sLng);

      // If Admin has started recording journey, append point with 5-layer GPS anomaly protection
      if (isRecordingTrip) {
        handleTripPointRecording(sLat, sLng, latestTrackerMeta);
      }

      // If a Passenger-Driver paired ride is active, auto-record its route & fare too
      if (typeof handleActiveRidePoint === 'function') {
        handleActiveRidePoint(sLat, sLng, latestTrackerMeta);
      }

      // Keep Passenger proximity anti-spam bar updated live
      if (typeof updatePassengerProximityUI === 'function') {
        updatePassengerProximityUI();
      }
    }
  });

  // D. Trips History Listener (history/)
  db.ref('history').on('value', (snap) => {
    tripsHistoryCache = snap.val() || {};
    try {
      localStorage.setItem('chalok_trips_cache', JSON.stringify(tripsHistoryCache));
    } catch (e) {}
    renderTripsList(tripsHistoryCache);
  });
}

// =============================================================================
// ADMIN JOURNEY RECORDING WORKFLOW
// =============================================================================
function handleRideEnded() {
  // If an admin trip recording session was active when the ride ended:
  if (isRecordingTrip) {
    clearInterval(tripSession.timerInterval);
    const ptsCount = tripSession.points.length;
    
    // Auto-save the completed ride if sufficient points were collected
    if (ptsCount >= 2) {
      const durationSeconds = Math.max(1, Math.floor((Date.now() - tripSession.startTime) / 1000));
      const distanceKm = parseFloat((tripSession.totalDistMeters / 1000).toFixed(2));
      const now = new Date();
      const dateFormatted = now.toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
        year: 'numeric'
      });
      const timeFormatted = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

      const titleInput = document.getElementById('tripTitleInput');
      const customTitle = (titleInput ? titleInput.value.trim() : '');

      const estimatedFare = calculateGovernmentFare(distanceKm, fareConfig);
      const fareConfidence = (tripSession.anomalyRejectedCount >= 3 || tripSession.unverifiedPoints > Math.max(2, ptsCount * 0.25))
        ? 'ESTIMATED'
        : 'VERIFIED';

      const tripRecord = {
        title: customTitle,
        savedAt: firebase.database.ServerValue.TIMESTAMP,
        formattedDate: `${dateFormatted}, ${timeFormatted}`,
        distanceKm: distanceKm,
        estimatedFare: estimatedFare,
        fareConfidence: fareConfidence,
        anomalyRejectedCount: tripSession.anomalyRejectedCount || 0,
        fareBillingMode: fareConfig.billingMode,
        durationSeconds: durationSeconds,
        durationFormatted: formatDuration(durationSeconds),
        pointsCount: ptsCount,
        startCoords: tripSession.points[0] || { lat: 0, lng: 0 },
        endCoords: tripSession.points[ptsCount - 1] || { lat: 0, lng: 0 },
        points: tripSession.points
      };

      // Reset recording state immediately so active recorder never lingers
      clearActiveTripBackup();
      isRecordingTrip = false;
      tripSession.points = [];
      tripSession.totalDistMeters = 0;
      tripSession.lastRecordedCoord = null;
      tripSession.lastRecordedTime = null;
      tripSession.anomalyRejectedCount = 0;
      tripSession.unverifiedPoints = 0;
      if (titleInput) titleInput.value = '';
      if (activeRecordingPolyline && map) {
        map.removeLayer(activeRecordingPolyline);
        activeRecordingPolyline = null;
      }
      const timerEl = document.getElementById('recordingTimer');
      if (timerEl) timerEl.textContent = "00:00:00";

      db.ref('history').push(tripRecord).then(() => {
        reloadJourneysPage();
      }).catch(err => {
        console.error("Auto-save on ride end failed:", err);
        reloadJourneysPage();
      });
    } else {
      // Discard incomplete session
      clearActiveTripBackup();
      isRecordingTrip = false;
      tripSession.points = [];
      tripSession.totalDistMeters = 0;
      tripSession.lastRecordedCoord = null;
      tripSession.lastRecordedTime = null;
      tripSession.anomalyRejectedCount = 0;
      tripSession.unverifiedPoints = 0;
      const titleInput = document.getElementById('tripTitleInput');
      if (titleInput) titleInput.value = '';
      if (activeRecordingPolyline && map) {
        map.removeLayer(activeRecordingPolyline);
        activeRecordingPolyline = null;
      }
      const timerEl = document.getElementById('recordingTimer');
      if (timerEl) timerEl.textContent = "00:00:00";
    }
  }

  // Ensure recording UI is cleared and journeys page reloaded
  updateAdminRecordingUI();
  reloadJourneysPage();
}

function updateAdminRecordingUI() {
  const adminRecordingBar = document.getElementById('adminRecordingBar');
  const warningBox = document.getElementById('adminSharingWarning');
  const readyBox = document.getElementById('adminReadyBox');
  const recordingBox = document.getElementById('adminRecordingBox');

  if (!adminRecordingBar) return;

  // Only visible when currentMode === 'admin'
  if (currentMode !== 'admin') {
    adminRecordingBar.classList.add('hidden');
    return;
  }
  adminRecordingBar.classList.remove('hidden');

  // Validation: When device is NOT sharing (ride ended or in standby), NEVER show active recorder
  if (!isSharingActive) {
    if (warningBox) warningBox.classList.remove('hidden');
    if (readyBox) readyBox.classList.add('hidden');
    if (recordingBox) recordingBox.classList.add('hidden');
  } else {
    if (warningBox) warningBox.classList.add('hidden');
    if (isRecordingTrip) {
      if (readyBox) readyBox.classList.add('hidden');
      if (recordingBox) recordingBox.classList.remove('hidden');
    } else {
      if (readyBox) readyBox.classList.remove('hidden');
      if (recordingBox) recordingBox.classList.add('hidden');
    }
  }
}

function persistActiveTripBackup() {
  try {
    if (isRecordingTrip && tripSession.points && tripSession.points.length > 0) {
      localStorage.setItem('chalok_active_trip_backup', JSON.stringify({
        startTime: tripSession.startTime,
        totalDistMeters: tripSession.totalDistMeters,
        points: tripSession.points,
        lastCoord: tripSession.lastRecordedCoord
      }));
    }
  } catch (e) {}
}

function clearActiveTripBackup() {
  try {
    localStorage.removeItem('chalok_active_trip_backup');
  } catch (e) {}
}

function updateGpsGuardNote(text, degraded = false) {
  const el = document.getElementById('liveTripGpsGuardNote');
  if (!el) return;
  el.textContent = text;
  el.classList.toggle('degraded', degraded);
}

function handleTripPointRecording(lat, lng, meta = {}) {
  const now = Date.now();
  const is3dFix = (meta.fix === true || (meta.sats || 0) >= 4) && !meta.assisted;

  if (!tripSession.lastRecordedCoord) {
    tripSession.lastRecordedCoord = { lat, lng };
    tripSession.lastRecordedTime = now;
    tripSession.points.push({ lat, lng, timestamp: now, speed: currentSpeedKmh, fix3d: is3dFix });
    const fareEl = document.getElementById('liveTripFare');
    if (fareEl) fareEl.textContent = `৳${calculateGovernmentFare(0, fareConfig)}`;
    updateActivePolyline();
    persistActiveTripBackup();
    return;
  }

  // Layer 1 (3D Satellite Fix Gate): Never add indoor A-GPS / Wi-Fi IP drift to billable fare distance
  if (!is3dFix) {
    tripSession.unverifiedPoints = (tripSession.unverifiedPoints || 0) + 1;
    updateGpsGuardNote(`GPS Guard: No 3D Lock (A-GPS/Low Sat) — meter paused (${tripSession.anomalyRejectedCount} jumps blocked)`, true);
    return;
  }

  const distMeters = calcDistanceMeters(
    tripSession.lastRecordedCoord.lat,
    tripSession.lastRecordedCoord.lng,
    lat,
    lng
  );
  const dtSec = Math.max(0.5, (now - (tripSession.lastRecordedTime || (now - 3000))) / 1000);
  const impliedSpeedKmh = (distMeters / dtSec) * 3.6;

  // Layer 2 (Stationary Jitter Deadband): Suppress micro-drift when rickshaw is parked
  if (currentSpeedKmh < 1.5 && distMeters < 3.0) {
    return;
  }

  // Layer 3 (Physical Velocity / Multipath Teleport Clamp): Reject impossible e-rickshaw spikes (>45 km/h or >120 m jump)
  if (impliedSpeedKmh > 45.0 || distMeters > 120.0) {
    tripSession.anomalyRejectedCount = (tripSession.anomalyRejectedCount || 0) + 1;
    updateGpsGuardNote(`GPS Guard: Blocked ${tripSession.anomalyRejectedCount} multipath jump(s) (>${impliedSpeedKmh.toFixed(0)} km/h)`, true);
    return;
  }

  // Record point if moved >= 1.6 meters (captures sharp road turns while ignoring stationary knots)
  if (distMeters >= 1.6) {
    tripSession.totalDistMeters += distMeters;
    tripSession.lastRecordedCoord = { lat, lng };
    tripSession.lastRecordedTime = now;
    tripSession.points.push({ lat, lng, timestamp: now, speed: currentSpeedKmh, fix3d: true });

    // Update Live Stats & Live Government Fare Meter
    const distKmVal = tripSession.totalDistMeters / 1000;
    const distKm = distKmVal.toFixed(2);
    const liveFare = calculateGovernmentFare(distKmVal, fareConfig);
    document.getElementById('liveTripDist').innerHTML = `${distKm} <small>km</small>`;
    const fareEl = document.getElementById('liveTripFare');
    if (fareEl) uiSetCounter(fareEl, `৳${liveFare}`);
    document.getElementById('liveTripPoints').innerHTML = `${tripSession.points.length} <small>pts</small>`;
    updateGpsGuardNote(
      tripSession.anomalyRejectedCount > 0
        ? `GPS Guard: 3D Verified (${tripSession.anomalyRejectedCount} spike(s) filtered)`
        : 'GPS Guard: 3D Fix Verified (spike clamp active)',
      false
    );

    updateActivePolyline();
    persistActiveTripBackup();
  }
}

function updateActivePolyline() {
  const rawLatLngs = tripSession.points.map(p => [p.lat, p.lng]);
  // Apply Chaikin corner-cutting spline smoothing to eliminate jagged building edges
  const smoothedLatLngs = chaikinSmooth(rawLatLngs, 1);
  if (!activeRecordingPolyline) {
    activeRecordingPolyline = L.polyline(smoothedLatLngs, {
      color: '#5e35b1', // Dark purple for high contrast route plotting
      weight: 5,
      opacity: 0.95,
      lineCap: 'round',
      lineJoin: 'round'
    }).addTo(map);
  } else {
    activeRecordingPolyline.setLatLngs(smoothedLatLngs);
  }
}

function setupAdminRecordingControls() {
  const btnStart = document.getElementById('btnStartRecording');
  const btnEnd = document.getElementById('btnEndRecording');
  const btnCancel = document.getElementById('btnCancelRecording');
  const timerEl = document.getElementById('recordingTimer');

  // Mobile Lock-Screen & Reload Recovery
  try {
    const rawBackup = localStorage.getItem('chalok_active_trip_backup');
    if (rawBackup) {
      const backup = JSON.parse(rawBackup);
      if (backup && backup.startTime && (Date.now() - backup.startTime) < 4 * 3600 * 1000 && backup.points && backup.points.length > 0) {
        tripSession.startTime = backup.startTime;
        tripSession.totalDistMeters = backup.totalDistMeters || 0;
        tripSession.points = backup.points || [];
        tripSession.lastRecordedCoord = backup.lastCoord || null;
        isRecordingTrip = true;

        clearInterval(tripSession.timerInterval);
        tripSession.timerInterval = setInterval(() => {
          const elapsedSec = Math.floor((Date.now() - tripSession.startTime) / 1000);
          const hrs = String(Math.floor(elapsedSec / 3600)).padStart(2, '0');
          const mins = String(Math.floor((elapsedSec % 3600) / 60)).padStart(2, '0');
          const secs = String(elapsedSec % 60).padStart(2, '0');
          if (timerEl) uiSetCounter(timerEl, `${hrs}:${mins}:${secs}`);
        }, 1000);

        updateAdminRecordingUI();
        const distKm = (tripSession.totalDistMeters / 1000).toFixed(2);
        const distEl = document.getElementById('liveTripDist');
        const ptsEl = document.getElementById('liveTripPoints');
        if (distEl) distEl.innerHTML = `${distKm} <small>km</small>`;
        if (ptsEl) ptsEl.innerHTML = `${tripSession.points.length} <small>pts</small>`;
        if (map) updateActivePolyline();
        console.log(`[MOBILE RECOVERY] Resumed active journey session with ${tripSession.points.length} points.`);
      } else {
        clearActiveTripBackup();
      }
    }
  } catch (e) {
    console.warn("Could not restore trip backup:", e);
  }

  // Start Trip Recording
  btnStart.addEventListener('click', () => {
    if (!isSharingActive) {
      uiNotify('Device stopped. Press Button 1 on the tracker.', 'error');
      return;
    }

    isRecordingTrip = true;
    tripSession.startTime = Date.now();
    tripSession.points = [];
    tripSession.totalDistMeters = 0;
    tripSession.lastRecordedCoord = null;
    tripSession.lastRecordedTime = Date.now();
    tripSession.anomalyRejectedCount = 0;
    tripSession.unverifiedPoints = 0;

    const liveFareEl = document.getElementById('liveTripFare');
    if (liveFareEl) liveFareEl.textContent = `৳${calculateGovernmentFare(0, fareConfig)}`;
    const liveDistEl = document.getElementById('liveTripDist');
    if (liveDistEl) liveDistEl.innerHTML = `0.00 <small>km</small>`;
    updateGpsGuardNote('GPS Guard: Active (3D fix + 45 km/h spike clamp)', false);

    const titleInput = document.getElementById('tripTitleInput');
    if (titleInput) titleInput.value = '';

    if (activeRecordingPolyline) {
      map.removeLayer(activeRecordingPolyline);
      activeRecordingPolyline = null;
    }

    // Add current location if available
    if (lastCoords.lat !== null && lastCoords.lng !== null) {
      tripSession.lastRecordedCoord = { lat: lastCoords.lat, lng: lastCoords.lng };
      tripSession.points.push({
        lat: lastCoords.lat,
        lng: lastCoords.lng,
        timestamp: Date.now(),
        speed: currentSpeedKmh
      });
      updateActivePolyline();
    }

    persistActiveTripBackup();

    // Start Running Timer
    clearInterval(tripSession.timerInterval);
    tripSession.timerInterval = setInterval(() => {
      const elapsedSec = Math.floor((Date.now() - tripSession.startTime) / 1000);
      const hrs = String(Math.floor(elapsedSec / 3600)).padStart(2, '0');
      const mins = String(Math.floor((elapsedSec % 3600) / 60)).padStart(2, '0');
      const secs = String(elapsedSec % 60).padStart(2, '0');
      if (timerEl) uiSetCounter(timerEl, `${hrs}:${mins}:${secs}`);
    }, 1000);

    updateAdminRecordingUI();
  });

  // End & Save Journey (async + double-tap guarded + accessible confirm sheet)
  let savingTripBusy = false;
  btnEnd.addEventListener('click', async () => {
    if (savingTripBusy) return;
    if (tripSession.points.length < 2) {
      const confirmSave = await uiConfirm({
        title: 'Save short trip?',
        message: 'The trip has very few recorded points. Do you still want to save it?',
        confirmText: 'Save trip'
      });
      if (!confirmSave) return;
    }

    savingTripBusy = true;
    btnEnd.disabled = true;

    const durationSeconds = Math.max(1, Math.floor((Date.now() - tripSession.startTime) / 1000));
    const distanceKm = parseFloat((tripSession.totalDistMeters / 1000).toFixed(2));
    const now = new Date();

    const dateFormatted = now.toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric'
    });
    const timeFormatted = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

    const titleInput = document.getElementById('tripTitleInput');
    const customTitle = (titleInput ? titleInput.value.trim() : '');

    const estimatedFare = calculateGovernmentFare(distanceKm, fareConfig);
    const fareConfidence = (tripSession.anomalyRejectedCount >= 3 || tripSession.unverifiedPoints > Math.max(2, tripSession.points.length * 0.25))
      ? 'ESTIMATED'
      : 'VERIFIED';

    const tripRecord = {
      title: customTitle,
      savedAt: firebase.database.ServerValue.TIMESTAMP,
      formattedDate: `${dateFormatted}, ${timeFormatted}`,
      distanceKm: distanceKm,
      estimatedFare: estimatedFare,
      fareConfidence: fareConfidence,
      anomalyRejectedCount: tripSession.anomalyRejectedCount || 0,
      fareBillingMode: fareConfig.billingMode,
      durationSeconds: durationSeconds,
      durationFormatted: formatDuration(durationSeconds),
      pointsCount: tripSession.points.length,
      startCoords: tripSession.points[0] || { lat: 0, lng: 0 },
      endCoords: tripSession.points[tripSession.points.length - 1] || { lat: 0, lng: 0 },
      points: tripSession.points
    };

    try {
      await db.ref('history').push(tripRecord);
      clearInterval(tripSession.timerInterval);
      clearActiveTripBackup();
      isRecordingTrip = false;
      tripSession.points = [];
      tripSession.totalDistMeters = 0;
      tripSession.lastRecordedCoord = null;
      tripSession.lastRecordedTime = null;
      tripSession.anomalyRejectedCount = 0;
      tripSession.unverifiedPoints = 0;
      if (titleInput) titleInput.value = '';
      if (activeRecordingPolyline && map) {
        map.removeLayer(activeRecordingPolyline);
        activeRecordingPolyline = null;
      }
      if (timerEl) timerEl.textContent = "00:00:00";
      updateAdminRecordingUI();
      uiNotify('Saved', 'success');
      await reloadJourneysPage();
      switchView('viewTrips');
    } catch (err) {
      console.error("Error saving trip:", err);
      uiNotify('Failed to save trip: ' + err.message, 'error');
    } finally {
      savingTripBusy = false;
      btnEnd.disabled = false;
    }
  });

  // Cancel & Discard (async + accessible confirm sheet)
  let discardingTripBusy = false;
  btnCancel.addEventListener('click', async () => {
    if (discardingTripBusy) return;
    discardingTripBusy = true;
    try {
      const ok = await uiConfirm({
        title: 'Discard trip?',
        message: 'Discard this trip recording session? Recorded points will not be saved.',
        confirmText: 'Discard trip',
        danger: true
      });
      if (!ok) return;
      clearInterval(tripSession.timerInterval);
      clearActiveTripBackup();
      isRecordingTrip = false;
      tripSession.points = [];
      tripSession.totalDistMeters = 0;
      tripSession.lastRecordedCoord = null;
      tripSession.lastRecordedTime = null;
      tripSession.anomalyRejectedCount = 0;
      tripSession.unverifiedPoints = 0;
      const titleInput = document.getElementById('tripTitleInput');
      if (titleInput) titleInput.value = '';
      if (activeRecordingPolyline && map) {
        map.removeLayer(activeRecordingPolyline);
        activeRecordingPolyline = null;
      }
      if (timerEl) timerEl.textContent = "00:00:00";
      updateAdminRecordingUI();
      reloadJourneysPage();
      uiNotify('Trip discarded');
    } finally {
      discardingTripBusy = false;
    }
  });
}

function formatDuration(totalSeconds) {
  const m = Math.floor(totalSeconds / 60);
  const s = totalSeconds % 60;
  if (m === 0) return `${s}s`;
  return `${m}m ${s}s`;
}

// =============================================================================
// TRIP HISTORY RENDERING & CLEAR HISTORY TOOL
// =============================================================================
function reloadJourneysPage() {
  return db.ref('history').once('value').then(snap => {
    tripsHistoryCache = snap.val() || {};
    try {
      localStorage.setItem('chalok_trips_cache', JSON.stringify(tripsHistoryCache));
    } catch (e) {}
    renderTripsList(tripsHistoryCache);
    return tripsHistoryCache;
  }).catch(err => {
    console.warn("Reload journeys failed, using offline cache:", err);
    try {
      const cached = localStorage.getItem('chalok_trips_cache');
      if (cached) tripsHistoryCache = JSON.parse(cached) || {};
    } catch (e) {}
    renderTripsList(tripsHistoryCache);
    return tripsHistoryCache;
  });
}

// Helper to extract purely user-defined custom title (ignoring legacy auto-generated timestamp strings)
function getCustomTripTitle(trip, tripNum) {
  if (!trip || !trip.title) return '';
  const t = String(trip.title).trim();
  if (/^(Trip|Ride) on \w+ \d+, \d+/i.test(t) || /^Journey #\d+/i.test(t)) {
    return '';
  }
  return t;
}

let knownTripKeys = new Set();
let hasRenderedTripsOnce = false;
let activeModalTripKey = null;
let tripActionBusy = false;

async function editJourneyTitle(key, trip, tripNum) {
  if (tripActionBusy) return;
  tripActionBusy = true;
  try {
    const current = getCustomTripTitle(trip, tripNum);
    const newTitle = await uiPrompt({
      title: 'Edit journey title',
      label: `Journey #${tripNum} title`,
      defaultValue: current,
      placeholder: 'e.g. Office Route, Test Run',
      confirmText: 'Save title'
    });
    if (newTitle === null) return;
    const trimmed = newTitle.trim();
    if (trimmed) {
      await db.ref('history/' + key + '/title').set(trimmed);
      if (activeModalTripKey === key) {
        const tEl = document.getElementById('modalTripTitle');
        if (tEl) tEl.textContent = trimmed;
      }
      uiNotify('Saved', 'success');
    } else {
      await db.ref('history/' + key + '/title').remove();
      if (activeModalTripKey === key) {
        const tEl = document.getElementById('modalTripTitle');
        if (tEl) tEl.textContent = `Journey #${tripNum}`;
      }
      uiNotify('Saved', 'success');
    }
  } catch (err) {
    uiNotify('Failed to update title: ' + err.message, 'error');
  } finally {
    tripActionBusy = false;
  }
}

async function deleteJourneyRecord(key) {
  if (tripActionBusy) return;
  tripActionBusy = true;
  try {
    const confirmed = await uiConfirm({
      title: 'Delete journey?',
      message: 'This recorded journey will be permanently deleted from the database.',
      confirmText: 'Delete journey',
      danger: true
    });
    if (!confirmed) return;

    await db.ref('history/' + key).remove();
    const remainingKeys = Object.keys(tripsHistoryCache || {}).filter(k => k !== key);
    const maxPages = Math.max(1, Math.ceil(remainingKeys.length / tripsPerPage));
    if (tripsCurrentPage > maxPages) {
      tripsCurrentPage = maxPages;
    }
    if (activeModalTripKey === key) {
      const modal = document.getElementById('tripModal');
      if (modal) modal.classList.add('hidden');
      activeModalTripKey = null;
      if (window.ChalokUI) window.ChalokUI.unlockBodyScrollIfNoneOpen();
    }
    uiNotify('Deleted', 'success');
  } catch (err) {
    uiNotify('Failed to delete journey: ' + err.message, 'error');
  } finally {
    tripActionBusy = false;
  }
}

function renderTripsList(historyData) {
  const container = document.getElementById('tripsList');
  const paginationBar = document.getElementById('tripsPaginationBar');
  const paginationInfo = document.getElementById('tripsPaginationInfo');
  const btnPrev = document.getElementById('btnTripsPrevPage');
  const btnNext = document.getElementById('btnTripsNextPage');

  if (!container) return;
  container.innerHTML = '';

  // 1. Build chronological numbering so each journey has a stable, permanent number
  const chronologicalKeys = Object.keys(historyData || {}).sort((a, b) => {
    const tA = historyData[a].savedAt || historyData[a].startTime || 0;
    const tB = historyData[b].savedAt || historyData[b].startTime || 0;
    return tA - tB;
  });

  const tripNumbers = {};
  chronologicalKeys.forEach((k, idx) => {
    tripNumbers[k] = idx + 1;
  });

  // 2. Sort order: Latest First (default) or Oldest First
  let allKeys = chronologicalKeys.slice();
  if (tripsSortOrder === 'latest') {
    allKeys.reverse();
  }

  // 3. Search Filter: in-memory debounced search by #number, title, address, date (zero network load)
  if (tripsSearchQuery) {
    const q = tripsSearchQuery.toLowerCase().trim();
    allKeys = allKeys.filter(key => {
      const trip = historyData[key];
      const num = String(tripNumbers[key] || '');
      const customTitle = getCustomTripTitle(trip, tripNumbers[key]);
      const title = (customTitle || '').toLowerCase();
      const origin = (trip.originName || '').toLowerCase();
      const dest = (trip.destinationName || '').toLowerCase();
      const date = (trip.formattedDate || '').toLowerCase();
      const dist = String(trip.distanceKm !== undefined ? trip.distanceKm : (trip.totalDistanceKm || ''));
      return (
        num === q ||
        ('#' + num) === q ||
        ('journey #' + num).includes(q) ||
        ('journey ' + num).includes(q) ||
        title.includes(q) ||
        origin.includes(q) ||
        dest.includes(q) ||
        date.includes(q) ||
        dist.includes(q)
      );
    });
  }

  const shouldShowActiveCard = isRecordingTrip && isSharingActive && !tripsSearchQuery;

  // Empty state: database empty
  if (chronologicalKeys.length === 0 && !shouldShowActiveCard) {
    if (paginationBar) paginationBar.style.display = 'none';
    hasRenderedTripsOnce = true;
    knownTripKeys = new Set();
    container.innerHTML = `
      <div class="empty-trips-state">
        <i class="ph ph-path" style="font-size: 40px;" aria-hidden="true"></i>
        <h4>No journeys yet</h4>
        <p>No journeys yet. Recorded trips appear here.</p>
      </div>
    `;
    return;
  }

  // Empty state: search returned 0 matches
  if (allKeys.length === 0 && tripsSearchQuery) {
    if (paginationBar) paginationBar.style.display = 'none';
    container.innerHTML = `
      <div class="empty-trips-state">
        <i class="ph ph-magnifying-glass" style="font-size: 40px;" aria-hidden="true"></i>
        <h4>No journeys found</h4>
        <p>No journeys matched "<b>${escapeHtml(tripsSearchQuery)}</b>".</p>
      </div>
    `;
    return;
  }

  // Active Journey Section (ONLY when currently recording AND ride is actively sharing, displayed on page 1)
  if (shouldShowActiveCard && tripsCurrentPage === 1) {
    const activeHeader = document.createElement('div');
    activeHeader.className = 'trips-section-title';
    activeHeader.textContent = 'Active Journey Recording';
    container.appendChild(activeHeader);

    const curDistKm = (tripSession.totalDistMeters / 1000).toFixed(2);
    const activeCard = document.createElement('div');
    activeCard.className = 'uber-trip-card active-live-trip';
    activeCard.innerHTML = `
      <div class="trip-card-main">
        <div class="trip-route-timeline">
          <div class="timeline-point">
            <span class="point-dot start"></span>
            <div class="point-text-block">
              <span class="point-address">${tripSession.points[0] ? `${tripSession.points[0].lat.toFixed(4)}, ${tripSession.points[0].lng.toFixed(4)}` : 'Live Fleet Position'}</span>
              <span class="point-role-caption">Pickup point</span>
            </div>
          </div>
          <div class="timeline-point">
            <span class="point-dot end live-pulse"></span>
            <div class="point-text-block">
              <span class="point-address">Vehicle Broadcasting</span>
              <span class="point-role-caption">Recording in progress</span>
            </div>
          </div>
        </div>
        <div class="trip-right-col">
          <div class="trip-metric-item">
            <span class="m-caption">Status</span>
            <span class="m-val accent-val">RECORDING</span>
          </div>
          <div class="trip-metric-item">
            <span class="m-caption">Distance</span>
            <span class="m-val dist-val">${curDistKm} km</span>
          </div>
        </div>
      </div>
    `;
    container.appendChild(activeCard);
  }

  // Pagination calculation for filtered journeys
  const totalTrips = allKeys.length;
  const totalPages = Math.max(1, Math.ceil(totalTrips / tripsPerPage));
  if (tripsCurrentPage > totalPages) tripsCurrentPage = totalPages;
  if (tripsCurrentPage < 1) tripsCurrentPage = 1;

  const startIndex = (tripsCurrentPage - 1) * tripsPerPage;
  const pageKeys = allKeys.slice(startIndex, startIndex + tripsPerPage);

  if (pageKeys.length > 0) {
    const pastHeader = document.createElement('div');
    pastHeader.className = 'trips-section-title';
    pastHeader.textContent = tripsSearchQuery ? `Search Results (${totalTrips})` : 'Recorded Journeys';
    container.appendChild(pastHeader);

    pageKeys.forEach(key => {
      const trip = historyData[key];
      const tripNum = tripNumbers[key] || 1;
      const customTitle = getCustomTripTitle(trip, tripNum);
      const displayTitle = customTitle || `Journey #${tripNum}`;
      const titleTooltip = customTitle ? customTitle : `Journey #${tripNum} (Click pencil to add custom title)`;
      const dist = trip.distanceKm !== undefined ? trip.distanceKm : (trip.totalDistanceKm || 0.0);
      const duration = trip.durationFormatted || (trip.durationSeconds ? formatDuration(trip.durationSeconds) : '--');
      const ptsCount = trip.pointsCount || (trip.points ? Object.keys(trip.points).length : 0);

      const startLat = trip.startCoords?.lat ? trip.startCoords.lat.toFixed(4) : '--';
      const startLng = trip.startCoords?.lng ? trip.startCoords.lng.toFixed(4) : '--';
      const endLat = trip.endCoords?.lat ? trip.endCoords.lat.toFixed(4) : '--';
      const endLng = trip.endCoords?.lng ? trip.endCoords.lng.toFixed(4) : '--';

      // Pretty address names matching Uber UI
      let originName = `${startLat}, ${startLng}`;
      let destName = `${endLat}, ${endLng}`;
      if (trip.title && trip.title.toLowerCase().includes('lalbagh')) {
        originName = 'Lalbagh Fort, Old Dhaka';
        destName = 'New Market, Mirpur Rd';
      } else if (trip.originName) {
        originName = trip.originName;
        destName = trip.destinationName || destName;
      }

      const fareNum = trip.estimatedFare !== undefined ? trip.estimatedFare : calculateGovernmentFare(dist, fareConfig);
      const isEstimatedFare = trip.fareConfidence === 'ESTIMATED';
      const shortDateStr = (trip.formattedDate || '').replace(/,\s*\d{4}/, '');
      const isNewTripRow = hasRenderedTripsOnce && !knownTripKeys.has(key);

      const card = document.createElement('div');
      card.className = 'uber-trip-card';
      card.innerHTML = `
        <!-- Mobile Divider Row (Section 7) -->
        <div class="mobile-journey-row mobile-only">
          <div class="mobile-journey-main">
            <div class="mj-line1">
              <span class="mj-title">${escapeHtml(displayTitle)}</span>
              <span class="mj-fare">৳${fareNum}${isEstimatedFare ? '<span class="mj-est">est</span>' : ''}</span>
            </div>
            <div class="mj-line2">
              <span class="mj-route">${escapeHtml(originName)} → ${escapeHtml(destName)}</span>
              <span class="mj-dist">${Number(dist).toFixed(2)} km</span>
            </div>
            <div class="mj-meta">${escapeHtml(shortDateStr ? `${shortDateStr} · ${duration}` : duration)}</div>
          </div>
          <button type="button" class="mj-overflow-btn" aria-label="Options for ${escapeHtml(displayTitle)}">
            <i class="ph ph-dots-three-vertical" aria-hidden="true"></i>
          </button>
        </div>

        <div class="trip-title-header-row">
          <span class="trip-number-badge">#${tripNum}</span>
          <span class="trip-named-title ${customTitle ? '' : 'no-custom-title'}" title="${escapeHtml(titleTooltip)}">${escapeHtml(displayTitle)}</span>
          <button class="btn-edit-trip-title" data-key="${key}" aria-label="Edit journey title" title="${customTitle ? 'Edit journey title' : 'Add custom title'}">
            <i class="ph ph-pencil-simple" aria-hidden="true"></i>
          </button>
        </div>

        <div class="trip-card-main">
          <div class="trip-route-timeline">
            <div class="timeline-point">
              <span class="point-dot start"></span>
              <div class="point-text-block">
                <span class="point-address">${escapeHtml(originName)}</span>
                <span class="point-role-caption">Pickup point</span>
              </div>
            </div>
            <div class="timeline-point">
              <span class="point-dot end"></span>
              <div class="point-text-block">
                <span class="point-address">${escapeHtml(destName)}</span>
                <span class="point-role-caption">Destination</span>
              </div>
            </div>
          </div>

          <div class="trip-right-col">
            <div class="trip-metric-item">
              <span class="m-caption">Payment ${isEstimatedFare ? '<span class="trip-confidence-tag" title="GPS degraded during part of trip">EST</span>' : ''}</span>
              <span class="m-val fare-val">৳${fareNum}</span>
            </div>
            <div class="trip-metric-item">
              <span class="m-caption">Distance</span>
              <span class="m-val dist-val">${Number(dist).toFixed(2)} km</span>
            </div>
          </div>
        </div>

        <div class="trip-card-footer">
          <div class="trip-meta-tags">
            <span>Duration: <b>${escapeHtml(duration)}</b></span>
            <span>Points: <b>${ptsCount}</b></span>
            <span class="trip-date">${escapeHtml(trip.formattedDate || '')}</span>
          </div>
          <div class="trip-footer-actions">
            <button class="btn-view-route" data-key="${key}" title="View journey map route">
              <i class="ph ph-map-trifold" aria-hidden="true"></i>
              <span>View Route</span>
            </button>
            <button class="btn-delete-trip" data-key="${key}" aria-label="Delete journey" title="Delete this journey record">
              <i class="ph ph-trash" aria-hidden="true"></i>
            </button>
          </div>
        </div>
      `;

      // Tap mobile row opens Trip Details modal
      card.addEventListener('click', (e) => {
        if (!isMobileUI()) return;
        if (e.target.closest('button')) return;
        openTripModal(key, trip, tripNum);
      });

      const btnRowOverflow = card.querySelector('.mj-overflow-btn');
      if (btnRowOverflow) {
        btnRowOverflow.addEventListener('click', (e) => {
          e.stopPropagation();
          if (window.ChalokUI) {
            window.ChalokUI.openMenuSheet(displayTitle, [
              {
                label: 'Edit title',
                icon: 'pencil-simple',
                onSelect: () => editJourneyTitle(key, trip, tripNum)
              },
              {
                label: 'Delete journey',
                icon: 'trash',
                danger: true,
                onSelect: () => deleteJourneyRecord(key)
              }
            ]);
          }
        });
      }

      card.querySelector('.btn-view-route').addEventListener('click', () => {
        openTripModal(key, trip, tripNum);
      });

      const btnEdit = card.querySelector('.btn-edit-trip-title');
      if (btnEdit) {
        btnEdit.addEventListener('click', (e) => {
          e.stopPropagation();
          editJourneyTitle(key, trip, tripNum);
        });
      }

      const btnDelete = card.querySelector('.btn-delete-trip');
      if (btnDelete) {
        btnDelete.addEventListener('click', (e) => {
          e.stopPropagation();
          deleteJourneyRecord(key);
        });
      }

      container.appendChild(card);
      if (isNewTripRow && window.ChalokUI) {
        window.ChalokUI.animateNewListRow(card);
      }
    });
  }

  knownTripKeys = new Set(chronologicalKeys);
  hasRenderedTripsOnce = true;

  // Update Pagination Controls
  if (paginationBar) {
    if (totalTrips > tripsPerPage) {
      paginationBar.style.display = 'flex';
      if (paginationInfo) {
        paginationInfo.textContent = isMobileUI()
          ? `${tripsCurrentPage} / ${totalPages}`
          : `Page ${tripsCurrentPage} of ${totalPages} (${totalTrips} journeys)`;
      }
      if (btnPrev) btnPrev.disabled = (tripsCurrentPage <= 1);
      if (btnNext) btnNext.disabled = (tripsCurrentPage >= totalPages);
    } else {
      paginationBar.style.display = 'none';
    }
  }
}

// Clear History Button (async + double-tap guarded + accessible confirm sheet)
function setupClearHistoryButton() {
  let clearHistoryBusy = false;
  document.getElementById('btnClearAllHistory').addEventListener('click', async () => {
    if (clearHistoryBusy) return;
    clearHistoryBusy = true;
    try {
      const confirmed = await uiConfirm({
        title: 'Clear journey history?',
        message: 'Permanently delete all recorded journeys from the database?',
        confirmText: 'Clear history',
        danger: true
      });
      if (!confirmed) return;

      await db.ref('history').remove();
      tripsCurrentPage = 1;
      uiNotify('Deleted', 'success');
    } catch (err) {
      uiNotify('Failed to clear history: ' + err.message, 'error');
    } finally {
      clearHistoryBusy = false;
    }
  });
}

function setupTripsPaginationControls() {
  const btnPrev = document.getElementById('btnTripsPrevPage');
  const btnNext = document.getElementById('btnTripsNextPage');

  if (btnPrev) {
    btnPrev.addEventListener('click', () => {
      if (tripsCurrentPage > 1) {
        tripsCurrentPage--;
        renderTripsList(tripsHistoryCache);
        const view = document.getElementById('viewTrips');
        if (view) view.scrollTop = 0;
      }
    });
  }

  if (btnNext) {
    btnNext.addEventListener('click', () => {
      const allKeys = Object.keys(tripsHistoryCache || {});
      const totalPages = Math.ceil(allKeys.length / tripsPerPage);
      if (tripsCurrentPage < totalPages) {
        tripsCurrentPage++;
        renderTripsList(tripsHistoryCache);
        const view = document.getElementById('viewTrips');
        if (view) view.scrollTop = 0;
      }
    });
  }
}

function setupTripsToolbar() {
  const searchInput = document.getElementById('tripsSearchInput');
  const btnClear = document.getElementById('btnTripsClearSearch');
  const btnSort = document.getElementById('btnTripsSortToggle');
  const sortLabel = document.getElementById('tripsSortLabel');

  if (searchInput) {
    searchInput.addEventListener('input', (e) => {
      const val = e.target.value;
      if (btnClear) btnClear.classList.toggle('hidden', val.length === 0);

      // Debounce 250ms: prevents unnecessary DOM churn and reduces client/server load
      clearTimeout(tripsDebounceTimer);
      tripsDebounceTimer = setTimeout(() => {
        tripsSearchQuery = val.trim().toLowerCase();
        tripsCurrentPage = 1;
        renderTripsList(tripsHistoryCache);
      }, 250);
    });
  }

  if (btnClear) {
    btnClear.addEventListener('click', () => {
      if (searchInput) searchInput.value = '';
      btnClear.classList.add('hidden');
      tripsSearchQuery = '';
      tripsCurrentPage = 1;
      renderTripsList(tripsHistoryCache);
    });
  }

  if (btnSort) {
    btnSort.addEventListener('click', () => {
      tripsSortOrder = (tripsSortOrder === 'latest') ? 'oldest' : 'latest';
      if (sortLabel) {
        sortLabel.textContent = (tripsSortOrder === 'latest') ? 'Latest' : 'Oldest';
      }
      tripsCurrentPage = 1;
      renderTripsList(tripsHistoryCache);
    });
  }
}

// =============================================================================
// FOCUSED TRIP MODAL (Fraction Rectangle Bounding Box Viewer - Uber Details)
// =============================================================================
function openTripModal(tripKey, trip, tripNum = 1) {
  const modal = document.getElementById('tripModal');
  activeModalTripKey = tripKey;
  modal.classList.remove('hidden');
  if (window.ChalokUI) window.ChalokUI.lockBodyScroll();

  const btnEditModal = document.getElementById('btnModalEditTrip');
  const btnDelModal = document.getElementById('btnModalDeleteTrip');
  if (btnEditModal) btnEditModal.onclick = () => editJourneyTitle(tripKey, trip, tripNum);
  if (btnDelModal) btnDelModal.onclick = () => deleteJourneyRecord(tripKey);

  const customTitle = getCustomTripTitle(trip);
  const distKm = Number(trip.distanceKm || 0);
  const computedFare = trip.estimatedFare !== undefined ? trip.estimatedFare : calculateGovernmentFare(distKm, fareConfig);
  document.getElementById('modalTripTitle').textContent = customTitle || 'Recorded Journey';
  document.getElementById('modalDistance').textContent = `${distKm.toFixed(2)} km`;
  const modalFareEl = document.getElementById('modalFareVal');
  if (modalFareEl) modalFareEl.textContent = `৳${computedFare}${trip.fareConfidence === 'ESTIMATED' ? ' (Est.)' : ''}`;
  document.getElementById('modalDuration').textContent = trip.durationFormatted || (trip.durationSeconds ? formatDuration(trip.durationSeconds) : '--');
  document.getElementById('modalPointsCount').textContent = `${trip.pointsCount || (trip.points ? Object.keys(trip.points).length : 0)} pts`;

  // Calculate Average Speed
  let avgSpeed = 0.0;
  if (trip.distanceKm && trip.durationSeconds && trip.durationSeconds > 0) {
    avgSpeed = (trip.distanceKm / (trip.durationSeconds / 3600)).toFixed(1);
  }
  document.getElementById('modalAvgSpeed').textContent = `${avgSpeed} km/h`;

  // Resolve origin and destination labels
  let originName = 'Trip Origin';
  let destName = 'Trip Destination';
  if (trip.title && trip.title.toLowerCase().includes('lalbagh')) {
    originName = 'Lalbagh Fort, Old Dhaka';
    destName = 'New Market, Mirpur Rd';
  } else if (trip.originName) {
    originName = trip.originName;
    destName = trip.destinationName || destName;
  } else if (trip.startCoords) {
    originName = `${trip.startCoords.lat.toFixed(4)}, ${trip.startCoords.lng.toFixed(4)}`;
    destName = trip.endCoords ? `${trip.endCoords.lat.toFixed(4)}, ${trip.endCoords.lng.toFixed(4)}` : 'Trip Destination';
  }

  const originEl = document.getElementById('modalOriginText');
  const destEl = document.getElementById('modalDestText');
  if (originEl) originEl.textContent = originName;
  if (destEl) destEl.textContent = destName;

  const m = getModalMap();
  setTimeout(() => {
    m.invalidateSize();

    // Clean up previous layers
    if (modalCasing) m.removeLayer(modalCasing);
    if (modalPolyline) m.removeLayer(modalPolyline);
    if (modalStartMarker) m.removeLayer(modalStartMarker);
    if (modalEndMarker) m.removeLayer(modalEndMarker);

    // Extract coordinate array
    const rawPoints = [];
    const val = trip.points;
    if (Array.isArray(val)) {
      val.forEach(p => { if (p) rawPoints.push(p); });
    } else if (typeof val === 'object' && val !== null) {
      Object.keys(val).forEach(k => { if (val[k]) rawPoints.push(val[k]); });
    }

    const coords = rawPoints
      .filter(p => !isNaN(parseFloat(p.lat)) && !isNaN(parseFloat(p.lng)))
      .map(p => [parseFloat(p.lat), parseFloat(p.lng)]);

    if (coords.length > 0) {
      // Apply Chaikin corner-cutting spline smoothing to historical replay paths
      const smoothedCoords = chaikinSmooth(coords, 1);

      // Google Maps style clean minimal route plot
      // Outer casing for high contrast against street map tiles
      modalCasing = L.polyline(smoothedCoords, {
        color: 'rgba(20, 10, 35, 0.85)',
        weight: 8,
        opacity: 0.85,
        lineCap: 'round',
        lineJoin: 'round'
      }).addTo(m);

      // Core route polyline in dark purple #5e35b1
      modalPolyline = L.polyline(smoothedCoords, {
        color: '#5e35b1',
        weight: 5,
        opacity: 1.0,
        lineCap: 'round',
        lineJoin: 'round'
      }).addTo(m);

      // Start pin (dark purple circle)
      modalStartMarker = L.circleMarker(smoothedCoords[0], {
        radius: 7,
        color: '#ffffff',
        fillColor: '#5e35b1',
        fillOpacity: 1,
        weight: 3
      }).addTo(m).bindPopup(`<b>Pickup:</b> ${originName}`);

      // End pin (sparkle coral circle)
      modalEndMarker = L.circleMarker(smoothedCoords[smoothedCoords.length - 1], {
        radius: 7,
        color: '#ffffff',
        fillColor: '#d96570',
        fillOpacity: 1,
        weight: 3
      }).addTo(m).bindPopup(`<b>Destination:</b> ${destName}`);

      // Strictly fit to the fraction rectangle bounding box covered by the device!
      const isMobile = window.innerWidth < 768;
      m.fitBounds(modalPolyline.getBounds(), {
        padding: isMobile ? [20, 20] : [45, 45],
        maxZoom: 18
      });

      // Extra staged invalidation for mobile devices
      setTimeout(() => {
        m.invalidateSize();
      }, 400);
    }
  }, 200);
}

function setupTripModalClose() {
  const modal = document.getElementById('tripModal');
  const btnClose = document.getElementById('btnCloseModal');
  const btnDismiss = document.getElementById('btnDismissModal');
  const backdrop = modal.querySelector('.modal-backdrop');

  const closeTripModal = () => {
    modal.classList.add('hidden');
    activeModalTripKey = null;
    if (window.ChalokUI) window.ChalokUI.unlockBodyScrollIfNoneOpen();
  };

  if (btnClose) btnClose.addEventListener('click', closeTripModal);
  if (btnDismiss) btnDismiss.addEventListener('click', closeTripModal);
  if (backdrop) backdrop.addEventListener('click', closeTripModal);
}

// =============================================================================
// NAVIGATION & VIEW SWITCHING (DESKTOP & MOBILE ADAPTIVE)
// =============================================================================
function switchView(targetViewId) {
  document.querySelectorAll('.view-panel').forEach(panel => {
    panel.classList.remove('active-view');
  });

  const targetPanel = document.getElementById(targetViewId);
  if (targetPanel) {
    targetPanel.classList.add('active-view');
  }

  // Update both desktop nav tabs and mobile bottom nav tabs
  document.querySelectorAll('.desktop-nav-btn, .mobile-nav-item').forEach(btn => {
    btn.classList.toggle('active', btn.getAttribute('data-view') === targetViewId);
  });

  // Re-render Leaflet when switching to Ride Map
  if (targetViewId === 'viewRide' && map) {
    setTimeout(ensureMapRender, 50);
    setTimeout(ensureMapRender, 200);
  }

  // Reload journeys list fresh when switching to Trips History
  if (targetViewId === 'viewTrips') {
    reloadJourneysPage();
  }
}

function setupNavigation() {
  document.querySelectorAll('.desktop-nav-btn, .mobile-nav-item').forEach(btn => {
    btn.addEventListener('click', () => {
      const viewId = btn.getAttribute('data-view');
      switchView(viewId);
    });
  });

  // Handle window resizing and mobile orientation changes
  let lastMobileState = isMobileUI();
  window.addEventListener('resize', () => {
    ensureMapRender();
    const nowMobile = isMobileUI();
    if (nowMobile !== lastMobileState) {
      lastMobileState = nowMobile;
      applyEffectiveSharingState();
      updateLastRecordedDisplay();
      populateFareConfigInputs(fareConfig);
      renderTripsList(tripsHistoryCache);
      if (typeof updateKinematicsStandbyStatus === 'function') updateKinematicsStandbyStatus();
      if (typeof renderKinematicsRuns === 'function') renderKinematicsRuns();
    }
  });
  window.addEventListener('orientationchange', () => {
    setTimeout(ensureMapRender, 200);
  });
}

// =============================================================================
// RIDER VS ADMIN MODE SWITCHER (TACTILE MICRO-ANIMATIONS)
// =============================================================================
let modeToastTimeout = null;

function showModeSwitchToast(mode) {
  const toast = document.getElementById('modeSwitchToast');
  const iconWrap = document.getElementById('modeToastIcon');
  const textEl = document.getElementById('modeToastText');
  if (!toast || !iconWrap || !textEl) return;

  if (modeToastTimeout) clearTimeout(modeToastTimeout);

  toast.classList.remove('hidden', 'dismissing');

  if (mode === 'admin') {
    toast.classList.add('admin-active');
    iconWrap.innerHTML = `<i class="ph ph-shield-check" aria-hidden="true"></i>`;
    textEl.textContent = isMobileUI() ? 'Admin mode' : 'Admin Mode Active (Journey Controls)';
  } else if (mode === 'passenger') {
    toast.classList.remove('admin-active');
    iconWrap.innerHTML = `<i class="ph ph-user" aria-hidden="true"></i>`;
    textEl.textContent = isMobileUI() ? 'Passenger mode' : 'Passenger Profile Active (Code & Proximity)';
  } else {
    toast.classList.remove('admin-active');
    iconWrap.innerHTML = `<i class="ph ph-steering-wheel" aria-hidden="true"></i>`;
    textEl.textContent = isMobileUI() ? 'Rider mode' : 'Rider / Driver Mode Active (Queue & Telemetry)';
  }

  modeToastTimeout = setTimeout(() => {
    toast.classList.add('dismissing');
    setTimeout(() => {
      toast.classList.add('hidden');
      toast.classList.remove('dismissing');
    }, 350);
  }, 2200);
}

function setAppMode(mode, triggeredByUser = false) {
  currentMode = mode;
  const btnRider = document.getElementById('btnRiderMode');
  const btnPassenger = document.getElementById('btnPassengerMode');
  const btnAdmin = document.getElementById('btnAdminMode');

  if (btnRider) {
    btnRider.classList.toggle('active', mode === 'rider');
    btnRider.setAttribute('aria-selected', String(mode === 'rider'));
  }
  if (btnPassenger) {
    btnPassenger.classList.toggle('active', mode === 'passenger');
    btnPassenger.setAttribute('aria-selected', String(mode === 'passenger'));
  }
  if (btnAdmin) {
    btnAdmin.classList.toggle('active', mode === 'admin');
    btnAdmin.setAttribute('aria-selected', String(mode === 'admin'));
  }

  const passengerPanel = document.getElementById('passengerRidePanel');
  const driverPanel = document.getElementById('driverDispatchPanel');
  const fareConfigPanel = document.getElementById('adminFareConfigPanel');
  if (passengerPanel) passengerPanel.classList.toggle('hidden', mode !== 'passenger');
  if (driverPanel) driverPanel.classList.toggle('hidden', mode !== 'rider');
  if (fareConfigPanel) fareConfigPanel.classList.toggle('hidden', mode !== 'admin');

  updateAdminRecordingUI();
  if (window.ChalokUI) {
    window.ChalokUI.syncRoleThumb(triggeredByUser);
    window.ChalokUI.applyAdminMobileTab('trip', false);
  }
  if (mode === 'passenger' && typeof requestPassengerLocation === 'function') {
    requestPassengerLocation();
  }
  if (typeof renderRideDispatchPanels === 'function') {
    renderRideDispatchPanels();
  }

  if (triggeredByUser) {
    showModeSwitchToast(mode);
  }
}

function setupModeSwitcher() {
  const btnRider = document.getElementById('btnRiderMode');
  const btnPassenger = document.getElementById('btnPassengerMode');
  const btnAdmin = document.getElementById('btnAdminMode');

  if (btnRider) {
    btnRider.addEventListener('click', () => setAppMode('rider', true));
  }

  if (btnPassenger) {
    btnPassenger.addEventListener('click', () => setAppMode('passenger', true));
  }

  if (btnAdmin) {
    btnAdmin.addEventListener('click', () => setAppMode('admin', true));
  }

  setAppMode(currentMode, false);
}

// =============================================================================
// PASSENGER STREET-HAIL PAIRING (CODE 'TEST' + 50m ANTI-SPAM + ZERO OTP + AUTO-SAVE)
// =============================================================================
const VALID_TEST_VEHICLE_CODE = 'TEST';
const STRICT_PROXIMITY_METERS = 50; // Passenger must stand within 50 m of rickshaw to prevent spam
let rideRequestsMap = {};
let localPassengerRequestId = null;
let dismissedPopupReqIds = new Set();
let lastChimedReqId = null;
let activePopupReqId = null;
let savedRideIds = new Set();

let passengerGeo = {
  lat: null,
  lng: null,
  accuracy: null,
  updatedAt: null,
  status: 'idle', // 'idle' | 'locating' | 'ready' | 'error'
  errorMsg: ''
};

let activeRideSession = {
  reqId: null,
  reqMeta: null,
  startTime: null,
  timerInterval: null,
  points: [],
  totalDistMeters: 0,
  lastCoord: null,
  lastTime: null,
  anomalyRejectedCount: 0,
  unverifiedPoints: 0,
  polyline: null
};

try {
  localPassengerRequestId = localStorage.getItem('chalok_passenger_req_id') || null;
} catch (e) {}

function saveLocalPassengerRequestId(reqId) {
  localPassengerRequestId = reqId;
  try {
    if (reqId) localStorage.setItem('chalok_passenger_req_id', reqId);
    else localStorage.removeItem('chalok_passenger_req_id');
  } catch (e) {}
}

function playDriverNotificationBeep() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const beep = (startAt, freq) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, startAt);
      gain.gain.setValueAtTime(0.08, startAt);
      gain.gain.exponentialRampToValueAtTime(0.001, startAt + 0.14);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(startAt);
      osc.stop(startAt + 0.15);
    };
    beep(ctx.currentTime, 880);
    beep(ctx.currentTime + 0.18, 1175);
  } catch (e) {}
}

function formatDistanceHuman(meters) {
  if (meters === null || meters === undefined || isNaN(meters)) return '--';
  if (meters < 1000) return `${Math.round(meters)} m`;
  return `${(meters / 1000).toFixed(2)} km`;
}

function requestPassengerLocation() {
  if (!navigator.geolocation) {
    passengerGeo.status = 'error';
    passengerGeo.errorMsg = 'Phone browser does not support GPS location.';
    updatePassengerProximityUI();
    return;
  }
  passengerGeo.status = 'locating';
  updatePassengerProximityUI();

  navigator.geolocation.getCurrentPosition(
    (pos) => {
      passengerGeo.lat = pos.coords.latitude;
      passengerGeo.lng = pos.coords.longitude;
      passengerGeo.accuracy = Math.round(pos.coords.accuracy || 0);
      passengerGeo.updatedAt = Date.now();
      passengerGeo.status = 'ready';
      passengerGeo.errorMsg = '';
      updatePassengerProximityUI();
    },
    (err) => {
      passengerGeo.status = 'error';
      passengerGeo.errorMsg = err && err.code === 1
        ? 'Location permission denied. Allow GPS on your phone to verify you are near the rickshaw.'
        : 'Could not read phone GPS. Tap Locate Me outdoors or allow location access.';
      updatePassengerProximityUI();
    },
    { enableHighAccuracy: true, timeout: 8000, maximumAge: 5000 }
  );
}

function evaluatePassengerProximity() {
  const trackerIs3d = (latestTrackerMeta.fix === true || (latestTrackerMeta.sats || 0) >= 4) && !latestTrackerMeta.assisted;
  const hasTracker = (lastCoords.lat !== null && lastCoords.lng !== null);
  const hasPax = (passengerGeo.lat !== null && passengerGeo.lng !== null);
  const bypassChk = document.getElementById('chkIndoorAgpsBypass');
  const indoorBypassAllowed = !trackerIs3d && Boolean(bypassChk && bypassChk.checked);

  if (!hasTracker) {
    return {
      allowed: indoorBypassAllowed,
      trackerIs3d,
      distMeters: null,
      stateCls: 'warn',
      title: 'Waiting for Rickshaw Location',
      detail: 'Tracker coordinates not received yet. Ensure tracker is connected to Wi-Fi.',
      showIndoorBypass: !trackerIs3d
    };
  }

  if (!hasPax) {
    return {
      allowed: indoorBypassAllowed,
      trackerIs3d,
      distMeters: null,
      stateCls: passengerGeo.status === 'error' ? 'blocked' : 'checking',
      title: passengerGeo.status === 'locating' ? 'Locating your phone GPS...' : 'Phone GPS Required (Anti-Spam)',
      detail: passengerGeo.errorMsg || `Tap "Locate Me" to verify you are standing within ${STRICT_PROXIMITY_METERS} m of the rickshaw.`,
      showIndoorBypass: !trackerIs3d
    };
  }

  const distMeters = calcDistanceMeters(passengerGeo.lat, passengerGeo.lng, lastCoords.lat, lastCoords.lng);
  const distStr = formatDistanceHuman(distMeters);

  if (distMeters <= STRICT_PROXIMITY_METERS) {
    return {
      allowed: true,
      trackerIs3d,
      distMeters,
      stateCls: 'ok',
      title: `Nearby Verified (${distStr} from rickshaw)`,
      detail: `Within ${STRICT_PROXIMITY_METERS} m anti-spam radius (Phone GPS ±${passengerGeo.accuracy || 10} m). Ready to send request.`,
      showIndoorBypass: false
    };
  }

  if (trackerIs3d) {
    return {
      allowed: false,
      trackerIs3d: true,
      distMeters,
      stateCls: 'blocked',
      title: `Blocked (Anti-Spam): ${distStr} away`,
      detail: `Rickshaw has 3D GPS lock. You must stand within ${STRICT_PROXIMITY_METERS} m of the puller to send a ride request.`,
      showIndoorBypass: false
    };
  }

  // Indoors: Tracker is on coarse Wi-Fi/4G IP A-GPS (~3 km offset)
  return {
    allowed: indoorBypassAllowed,
    trackerIs3d: false,
    distMeters,
    stateCls: indoorBypassAllowed ? 'ok' : 'warn',
    title: indoorBypassAllowed
      ? `Indoor A-GPS Test Mode Active (${distStr} IP offset)`
      : `Tracker on Indoor A-GPS (${distStr} IP offset)`,
    detail: indoorBypassAllowed
      ? 'Indoor test override enabled because tracker has no 3D sky lock yet. Outdoor 3D rides strictly enforce 50 m.'
      : `Tracker is indoors using 4G IP A-GPS. Step outdoors for 3D lock or check Indoor A-GPS Test Mode to test indoors.`,
    showIndoorBypass: true
  };
}

function updatePassengerProximityUI() {
  const box = document.getElementById('paxProximityBox');
  const statusEl = document.getElementById('paxProximityStatus');
  const metaEl = document.getElementById('paxProximityMeta');
  const bypassRow = document.getElementById('paxIndoorBypassRow');
  const bypassChk = document.getElementById('chkIndoorAgpsBypass');
  if (!box) return;

  const res = evaluatePassengerProximity();
  box.className = `proximity-guard-box ${res.stateCls}`;
  if (statusEl) statusEl.textContent = res.title;
  if (metaEl) metaEl.textContent = res.detail;
  if (bypassRow) {
    bypassRow.classList.toggle('hidden', !res.showIndoorBypass);
    if (!res.showIndoorBypass && bypassChk && res.trackerIs3d) {
      bypassChk.checked = false;
    }
  }
}

function syncTrackerIncomingRequest(reqObj, statusOverride = null) {
  if (!reqObj) {
    db.ref('tracker/incomingRequest').set(null).catch(() => {});
    return;
  }
  db.ref('tracker/incomingRequest').set({
    id: reqObj.id,
    code: reqObj.vehicleCode || VALID_TEST_VEHICLE_CODE,
    passengerName: reqObj.passengerName || 'Passenger',
    pickup: reqObj.pickup || 'Live Location',
    destination: reqObj.destination || 'Open Destination',
    status: statusOverride || reqObj.status || 'queued',
    createdAt: reqObj.createdAt || Date.now()
  }).catch(() => {});
}

// --- ACTIVE PASSENGER-DRIVER RIDE AUTO-RECORDING & AUTO-SAVE ---
function formatMmSs(totalSec) {
  const s = Math.max(0, Math.floor(totalSec));
  const mins = String(Math.floor(s / 60)).padStart(2, '0');
  const secs = String(s % 60).padStart(2, '0');
  return `${mins}:${secs}`;
}

function updateActiveRideStatsUI() {
  if (!activeRideSession.reqId) return;
  const distKmVal = activeRideSession.totalDistMeters / 1000;
  const distText = `${distKmVal.toFixed(2)} km`;
  const fareText = `৳${calculateGovernmentFare(distKmVal, fareConfig)}`;
  const elapsedSec = Math.max(0, Math.floor((Date.now() - (activeRideSession.startTime || Date.now())) / 1000));
  const durText = formatMmSs(elapsedSec);

  const paxDist = document.getElementById('paxActiveRideDist');
  const paxDur = document.getElementById('paxActiveRideDur');
  const paxFare = document.getElementById('paxActiveRideFare');
  const drvDist = document.getElementById('drvActiveRideDist');
  const drvDur = document.getElementById('drvActiveRideDur');
  const drvFare = document.getElementById('drvActiveFare');

  if (paxDist) paxDist.textContent = distText;
  if (paxDur) uiSetCounter(paxDur, durText);
  if (paxFare) uiSetCounter(paxFare, fareText);
  if (drvDist) drvDist.textContent = distText;
  if (drvDur) uiSetCounter(drvDur, durText);
  if (drvFare) uiSetCounter(drvFare, fareText);
}

function startActiveRideTracking(req) {
  if (!req || !req.id) return;
  if (activeRideSession.reqId === req.id) return;

  stopActiveRideSessionCleanup();
  activeRideSession.reqId = req.id;
  activeRideSession.reqMeta = { ...req };
  activeRideSession.startTime = req.acceptedAt || Date.now();
  activeRideSession.points = [];
  activeRideSession.totalDistMeters = 0;
  activeRideSession.lastCoord = null;
  activeRideSession.lastTime = Date.now();
  activeRideSession.anomalyRejectedCount = 0;
  activeRideSession.unverifiedPoints = 0;

  if (lastCoords.lat !== null && lastCoords.lng !== null) {
    activeRideSession.lastCoord = { lat: lastCoords.lat, lng: lastCoords.lng };
    activeRideSession.points.push({
      lat: lastCoords.lat,
      lng: lastCoords.lng,
      timestamp: Date.now(),
      speed: currentSpeedKmh,
      fix3d: (latestTrackerMeta.fix || latestTrackerMeta.sats >= 4) && !latestTrackerMeta.assisted
    });
  }

  activeRideSession.timerInterval = setInterval(updateActiveRideStatsUI, 1000);
  updateActiveRideStatsUI();
}

function handleActiveRidePoint(lat, lng, meta = {}) {
  if (!activeRideSession.reqId) return;
  const now = Date.now();
  const is3dFix = (meta.fix === true || (meta.sats || 0) >= 4) && !meta.assisted;

  if (!activeRideSession.lastCoord) {
    activeRideSession.lastCoord = { lat, lng };
    activeRideSession.lastTime = now;
    activeRideSession.points.push({ lat, lng, timestamp: now, speed: currentSpeedKmh, fix3d: is3dFix });
    updateActiveRideStatsUI();
    return;
  }

  // Same 5-layer GPS anomaly guard so billable distance is protected
  if (!is3dFix) {
    activeRideSession.unverifiedPoints++;
    return;
  }

  const distMeters = calcDistanceMeters(activeRideSession.lastCoord.lat, activeRideSession.lastCoord.lng, lat, lng);
  const dtSec = Math.max(0.5, (now - (activeRideSession.lastTime || (now - 3000))) / 1000);
  const impliedKmh = (distMeters / dtSec) * 3.6;

  if (currentSpeedKmh < 1.5 && distMeters < 3.0) return;
  if (impliedKmh > 45.0 || distMeters > 120.0) {
    activeRideSession.anomalyRejectedCount++;
    return;
  }

  if (distMeters >= 1.6) {
    activeRideSession.totalDistMeters += distMeters;
    activeRideSession.lastCoord = { lat, lng };
    activeRideSession.lastTime = now;
    activeRideSession.points.push({ lat, lng, timestamp: now, speed: currentSpeedKmh, fix3d: true });

    if (map && !isRecordingTrip) {
      const latLngs = chaikinSmooth(activeRideSession.points.map(p => [p.lat, p.lng]), 1);
      if (!activeRideSession.polyline) {
        activeRideSession.polyline = L.polyline(latLngs, {
          color: '#10b981',
          weight: 5,
          opacity: 0.92,
          lineCap: 'round',
          lineJoin: 'round'
        }).addTo(map);
      } else {
        activeRideSession.polyline.setLatLngs(latLngs);
      }
    }
    updateActiveRideStatsUI();
  }
}

function stopActiveRideSessionCleanup() {
  if (activeRideSession.timerInterval) {
    clearInterval(activeRideSession.timerInterval);
    activeRideSession.timerInterval = null;
  }
  if (activeRideSession.polyline && map) {
    map.removeLayer(activeRideSession.polyline);
    activeRideSession.polyline = null;
  }
  activeRideSession.reqId = null;
  activeRideSession.reqMeta = null;
  activeRideSession.startTime = null;
  activeRideSession.points = [];
  activeRideSession.totalDistMeters = 0;
  activeRideSession.lastCoord = null;
  activeRideSession.lastTime = null;
  activeRideSession.anomalyRejectedCount = 0;
  activeRideSession.unverifiedPoints = 0;
}

function finalizeAndSaveActiveRide(req, removeRequest = true) {
  if (!req || !req.id) return Promise.resolve();
  if (savedRideIds.has(req.id)) {
    stopActiveRideSessionCleanup();
    return Promise.resolve();
  }
  savedRideIds.add(req.id);

  const isSameSession = (activeRideSession.reqId === req.id);
  const startTime = (isSameSession && activeRideSession.startTime) ? activeRideSession.startTime : (req.acceptedAt || req.createdAt || Date.now());
  const durationSeconds = Math.max(1, Math.floor((Date.now() - startTime) / 1000));
  const distMeters = isSameSession ? activeRideSession.totalDistMeters : 0;
  const distanceKm = parseFloat((distMeters / 1000).toFixed(2));
  const points = (isSameSession && activeRideSession.points.length > 0)
    ? activeRideSession.points.slice()
    : (lastCoords.lat !== null && lastCoords.lng !== null
      ? [{ lat: lastCoords.lat, lng: lastCoords.lng, timestamp: Date.now(), speed: currentSpeedKmh }]
      : []);

  const estimatedFare = calculateGovernmentFare(distanceKm, fareConfig);
  const anomalies = isSameSession ? (activeRideSession.anomalyRejectedCount || 0) : 0;
  const unverified = isSameSession ? (activeRideSession.unverifiedPoints || 0) : 0;
  const fareConfidence = (anomalies >= 3 || (points.length > 0 && unverified > Math.max(2, points.length * 0.25)))
    ? 'ESTIMATED'
    : 'VERIFIED';

  const now = new Date();
  const dateFormatted = now.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  const timeFormatted = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

  const paxName = req.passengerName || 'Passenger';
  const vCode = req.vehicleCode || VALID_TEST_VEHICLE_CODE;
  const tripRecord = {
    title: `Ride: ${paxName} (${vCode})`,
    vehicleCode: vCode,
    passengerName: paxName,
    originName: req.pickup || 'Street Pickup',
    destinationName: req.destination || 'Open Destination',
    savedAt: firebase.database.ServerValue.TIMESTAMP,
    formattedDate: `${dateFormatted}, ${timeFormatted}`,
    distanceKm: distanceKm,
    estimatedFare: estimatedFare,
    fareConfidence: fareConfidence,
    anomalyRejectedCount: anomalies,
    fareBillingMode: fareConfig.billingMode,
    durationSeconds: durationSeconds,
    durationFormatted: formatDuration(durationSeconds),
    pointsCount: points.length,
    startCoords: points[0] || { lat: lastCoords.lat || 0, lng: lastCoords.lng || 0 },
    endCoords: points[points.length - 1] || { lat: lastCoords.lat || 0, lng: lastCoords.lng || 0 },
    points: points
  };

  stopActiveRideSessionCleanup();

  // Deterministic key history/ride_{req.id} prevents duplicate cards across 2 open phones
  return db.ref('history/ride_' + req.id).set(tripRecord).then(() => {
    if (removeRequest) {
      db.ref('ride_requests/' + req.id).remove().catch(() => {});
      syncTrackerIncomingRequest(null);
    }
    if (localPassengerRequestId === req.id) {
      saveLocalPassengerRequestId(null);
    }
    reloadJourneysPage();
  }).catch(err => {
    console.error('Failed to auto-save ride journey:', err);
  });
}

let knownQueueReqIds = new Set();
let hasRenderedQueueOnce = false;

function renderRideDispatchPanels() {
  const allReqs = Object.keys(rideRequestsMap || {})
    .map(k => ({ ...rideRequestsMap[k], id: k }))
    .filter(r => r && r.status)
    .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));

  // If ESP32 Button 2 marked an active ride 'completed', auto-save & clear immediately
  const completedReq = allReqs.find(r => r.status === 'completed') || null;
  if (completedReq) {
    finalizeAndSaveActiveRide(completedReq, true);
  }

  const queuedReqs = allReqs.filter(r => r.status === 'queued');
  const activeRideReq = allReqs.find(r => r.status === 'active_ride' || r.status === 'otp_confirmed' || r.status === 'accepted_pending_otp') || null;
  const activeFareSummary = formatFareRuleSummary(fareConfig);

  if (activeRideReq) {
    startActiveRideTracking(activeRideReq);
  } else if (activeRideSession.reqId) {
    stopActiveRideSessionCleanup();
  }

  // Update Passenger Fare Policy Label & Proximity Box
  const paxPolicyEl = document.getElementById('paxFarePolicyText');
  if (paxPolicyEl) paxPolicyEl.textContent = `Dhaka Govt Fare: ${activeFareSummary}`;
  const paxCompactEl = document.getElementById('paxFareCompactLabel');
  if (paxCompactEl) paxCompactEl.textContent = `Fare from ৳${fareConfig.minFare}`;
  updatePassengerProximityUI();

  // --- A. PASSENGER PANEL ---
  const paxForm = document.getElementById('passengerRequestForm');
  const paxQueuedBox = document.getElementById('passengerQueuedBox');
  const paxActiveBox = document.getElementById('passengerActiveRideBox');
  const paxBadge = document.getElementById('passengerQueueBadge');

  let myReq = localPassengerRequestId ? allReqs.find(r => r.id === localPassengerRequestId && r.status !== 'completed') : null;
  if (!myReq && localPassengerRequestId) {
    saveLocalPassengerRequestId(null);
  }
  if (!myReq && allReqs.length > 0) {
    myReq = activeRideReq || queuedReqs[queuedReqs.length - 1] || null;
  }

  if (paxForm && paxQueuedBox && paxActiveBox) {
    paxForm.classList.add('hidden');
    paxQueuedBox.classList.add('hidden');
    paxActiveBox.classList.add('hidden');

    if (!myReq) {
      paxForm.classList.remove('hidden');
      if (paxBadge) paxBadge.textContent = 'Ready';
      if (window.ChalokUI) window.ChalokUI.updatePassengerStepper('request');
    } else if (myReq.status === 'queued') {
      paxQueuedBox.classList.remove('hidden');
      const pos = queuedReqs.findIndex(r => r.id === myReq.id) + 1;
      if (paxBadge) paxBadge.textContent = `Sent (#${pos})`;
      if (window.ChalokUI) window.ChalokUI.updatePassengerStepper('waiting');
      const posEl = document.getElementById('paxQueuePositionText');
      const detEl = document.getElementById('paxQueuedDetails');
      if (posEl) posEl.textContent = `Code: ${myReq.vehicleCode || 'TEST'} · Queue #${pos}`;
      if (detEl) {
        detEl.textContent = `${myReq.passengerName} | ${myReq.pickup} -> ${myReq.destination}. Ask driver to press Button 1 on ESP32 (or Accept on app). No OTP needed.`;
      }
    } else {
      paxActiveBox.classList.remove('hidden');
      if (paxBadge) paxBadge.textContent = 'On Ride';
      if (window.ChalokUI) window.ChalokUI.updatePassengerStepper('riding');
      const infoEl = document.getElementById('paxActiveRideInfo');
      if (infoEl) {
        infoEl.textContent = `Driver accepted (${myReq.vehicleCode || 'TEST'}). ${myReq.pickup} -> ${myReq.destination}. Route & Dhaka Govt fare auto-save to Journeys on completion.`;
      }
      updateActiveRideStatsUI();
    }
  }

  // --- B. DRIVER / RIDER PANEL & AUTO-POPUP MODAL ---
  const drvPanel = document.getElementById('driverDispatchPanel');
  const drvCountBadge = document.getElementById('driverQueueCountBadge');
  const drvActiveBox = document.getElementById('driverActiveRideBox');
  const drvQueueList = document.getElementById('driverQueueList');

  if (drvPanel) {
    drvPanel.classList.toggle('is-queue-empty', queuedReqs.length === 0);
  }
  if (drvCountBadge) {
    drvCountBadge.textContent = `${queuedReqs.length} Queued`;
    drvCountBadge.classList.toggle('is-empty', queuedReqs.length === 0);
  }

  if (drvActiveBox) {
    if (activeRideReq) {
      drvActiveBox.classList.remove('hidden');
      drvActiveBox.setAttribute('data-req-id', activeRideReq.id);
      const metaEl = document.getElementById('drvActiveMeta');
      if (metaEl) {
        metaEl.textContent = `${activeRideReq.passengerName} (${activeRideReq.vehicleCode || 'TEST'}) | ${activeRideReq.pickup} -> ${activeRideReq.destination}`;
      }
      updateActiveRideStatsUI();
    } else {
      drvActiveBox.classList.add('hidden');
      drvActiveBox.removeAttribute('data-req-id');
    }
  }

  if (drvQueueList) {
    if (queuedReqs.length === 0) {
      if (activeRideReq) {
        drvQueueList.innerHTML = `<div class="dispatch-empty-note desktop-only-copy">Ride active &amp; auto-recording. Press Button 2 on ESP32 or tap Complete to save journey.</div>`;
      } else {
        drvQueueList.innerHTML = `<div class="dispatch-empty-note"><div class="rider-empty-title">No requests</div><div class="rider-empty-sub">Riders use code test</div></div>`;
      }
    } else {
      const driverBusy = Boolean(activeRideReq);
      drvQueueList.innerHTML = queuedReqs.map((req, idx) => `
        <div class="queue-req-card" data-req-id="${escapeHtml(req.id)}">
          <div class="queue-req-top">
            <span class="queue-req-name">#${idx + 1} ${escapeHtml(req.passengerName || 'Passenger')}</span>
            <span class="queue-req-fare">Code: ${escapeHtml(req.vehicleCode || 'TEST')}</span>
          </div>
          <div class="queue-req-route">
            Pickup: ${escapeHtml(req.pickup || 'Live Location')}<br>
            Dest: ${escapeHtml(req.destination || 'Open Destination')}<br>
            Proximity: ${escapeHtml(req.proximityLabel || 'Nearby Verified')}
          </div>
          <div class="queue-req-actions">
            <button class="btn-gm-primary" ${driverBusy ? 'disabled title="Finish current active ride first"' : ''} onclick="acceptQueuedRide('${req.id}')">Accept & Start Ride</button>
            <button class="btn-gm-ghost" onclick="declineQueuedRide('${req.id}')">Reject</button>
          </div>
        </div>
      `).join('');

      if (hasRenderedQueueOnce && window.ChalokUI) {
        queuedReqs.forEach((req) => {
          if (!knownQueueReqIds.has(req.id)) {
            const el = drvQueueList.querySelector(`.queue-req-card[data-req-id="${CSS.escape ? CSS.escape(req.id) : req.id}"]`);
            if (el) window.ChalokUI.animateNewListRow(el);
          }
        });
      }
    }
    knownQueueReqIds = new Set(queuedReqs.map(r => r.id));
    hasRenderedQueueOnce = true;
  }

  // --- C. AUTO-OPEN DRIVER INCOMING REQUEST POPUP MODAL ---
  const popupModal = document.getElementById('driverIncomingReqModal');
  if (popupModal) {
    const driverBusy = Boolean(activeRideReq);
    const topQueued = queuedReqs.length > 0 ? queuedReqs[0] : null;
    const shouldShowPopup = (
      currentMode === 'rider' &&
      !driverBusy &&
      topQueued &&
      !dismissedPopupReqIds.has(topQueued.id)
    );

    if (shouldShowPopup) {
      activePopupReqId = topQueued.id;
      const titleEl = document.getElementById('drvPopupTitle');
      const codeEl = document.getElementById('drvPopupCodePill');
      const paxEl = document.getElementById('drvPopupPassenger');
      const pickEl = document.getElementById('drvPopupPickup');
      const destEl = document.getElementById('drvPopupDest');
      const proxEl = document.getElementById('drvPopupProximity');
      const fareEl = document.getElementById('drvPopupFareRule');

      if (titleEl) titleEl.textContent = `New Ride Request (${topQueued.vehicleCode || 'TEST'})`;
      if (codeEl) codeEl.textContent = `Code: ${topQueued.vehicleCode || 'TEST'}`;
      if (paxEl) paxEl.textContent = topQueued.passengerName || 'Passenger';
      if (pickEl) pickEl.textContent = topQueued.pickup || 'Live Location';
      if (destEl) destEl.textContent = topQueued.destination || 'Open Destination';
      if (proxEl) proxEl.textContent = topQueued.proximityLabel || 'Verified Nearby';
      if (fareEl) fareEl.textContent = topQueued.fareRuleSummary || activeFareSummary;

      popupModal.classList.remove('hidden');
      if (window.ChalokUI) window.ChalokUI.lockBodyScroll();
      if (lastChimedReqId !== topQueued.id) {
        lastChimedReqId = topQueued.id;
        playDriverNotificationBeep();
      }
    } else {
      activePopupReqId = null;
      popupModal.classList.add('hidden');
      if (window.ChalokUI) window.ChalokUI.unlockBodyScrollIfNoneOpen();
    }
  }
}

function acceptQueuedRide(reqId) {
  const allReqs = Object.values(rideRequestsMap || {});
  const busy = allReqs.some(r => r && (r.status === 'active_ride' || r.status === 'otp_confirmed'));
  if (busy) {
    uiNotify('A ride is already active. Complete it first.', 'error');
    return;
  }
  const reqObj = rideRequestsMap[reqId];
  db.ref('ride_requests/' + reqId).update({
    status: 'active_ride',
    acceptedAt: Date.now()
  }).then(() => {
    if (reqObj) syncTrackerIncomingRequest({ ...reqObj, id: reqId }, 'active');
    uiNotify('Ride started', 'success');
  }).catch(err => uiNotify('Failed to accept ride: ' + err.message, 'error'));
}

function declineQueuedRide(reqId) {
  db.ref('ride_requests/' + reqId).remove().then(() => {
    const remainingQueued = Object.keys(rideRequestsMap || {})
      .filter(k => k !== reqId && rideRequestsMap[k] && rideRequestsMap[k].status === 'queued')
      .map(k => ({ ...rideRequestsMap[k], id: k }))
      .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
    syncTrackerIncomingRequest(remainingQueued[0] || null);
    uiNotify('Request rejected');
  }).catch(err => uiNotify('Failed to reject ride: ' + err.message, 'error'));
}

window.acceptQueuedRide = acceptQueuedRide;
window.declineQueuedRide = declineQueuedRide;

function setupRideDispatchFlow() {
  // Real-time Firebase queue listener
  db.ref('ride_requests').on('value', (snap) => {
    rideRequestsMap = snap.val() || {};
    renderRideDispatchPanels();
  });

  // Passenger Proximity Refresh & Indoor Bypass Checkbox
  const btnRefreshPaxGps = document.getElementById('btnRefreshPaxGps');
  const chkIndoorBypass = document.getElementById('chkIndoorAgpsBypass');
  if (btnRefreshPaxGps) btnRefreshPaxGps.addEventListener('click', requestPassengerLocation);
  if (chkIndoorBypass) chkIndoorBypass.addEventListener('change', updatePassengerProximityUI);

  // Driver Popup Modal buttons
  const btnPopupAccept = document.getElementById('btnPopupAcceptRide');
  const btnPopupReject = document.getElementById('btnPopupRejectRide');
  const btnClosePopup = document.getElementById('btnCloseDriverReqModal');
  const popupBackdrop = document.getElementById('driverReqModalBackdrop');

  const dismissDriverPopup = () => {
    if (activePopupReqId) dismissedPopupReqIds.add(activePopupReqId);
    const modal = document.getElementById('driverIncomingReqModal');
    if (modal) modal.classList.add('hidden');
    if (window.ChalokUI) window.ChalokUI.unlockBodyScrollIfNoneOpen();
  };

  if (btnPopupAccept) {
    btnPopupAccept.addEventListener('click', () => {
      if (activePopupReqId) acceptQueuedRide(activePopupReqId);
    });
  }
  if (btnPopupReject) {
    btnPopupReject.addEventListener('click', () => {
      if (activePopupReqId) declineQueuedRide(activePopupReqId);
    });
  }
  if (btnClosePopup) btnClosePopup.addEventListener('click', dismissDriverPopup);
  if (popupBackdrop) popupBackdrop.addEventListener('click', dismissDriverPopup);

  // Passenger: Send new ride request using code 'test' + 50m anti-spam proximity gate (NO OTP)
  const btnSendReq = document.getElementById('btnPassengerSendRequest');
  const codeInputEl = document.getElementById('paxVehicleCodeInput');
  const codeErrEl = document.getElementById('paxCodeError');
  if (codeInputEl) {
    codeInputEl.addEventListener('input', () => {
      if (codeErrEl) codeErrEl.classList.add('hidden');
    });
  }

  if (btnSendReq) {
    btnSendReq.addEventListener('click', () => {
      const nameEl = document.getElementById('paxNameInput');
      const pickupEl = document.getElementById('paxPickupInput');
      const destEl = document.getElementById('paxDestInput');

      const enteredCode = ((codeInputEl && codeInputEl.value) || '').trim().toUpperCase();
      if (enteredCode !== VALID_TEST_VEHICLE_CODE) {
        if (codeErrEl) {
          codeErrEl.textContent = 'Enter valid rickshaw code "test" to send a request.';
          codeErrEl.classList.remove('hidden');
        }
        if (codeInputEl) codeInputEl.focus();
        return;
      }

      // Enforce Close-Proximity Anti-Spam Gate
      const prox = evaluatePassengerProximity();
      if (!prox.allowed) {
        if (codeErrEl) {
          codeErrEl.textContent = prox.trackerIs3d
            ? `Anti-Spam Blocked: You are ${formatDistanceHuman(prox.distMeters)} away. Move within ${STRICT_PROXIMITY_METERS} m of the rickshaw.`
            : prox.detail;
          codeErrEl.classList.remove('hidden');
        }
        if (passengerGeo.lat === null) requestPassengerLocation();
        return;
      }
      if (codeErrEl) codeErrEl.classList.add('hidden');

      const passengerName = (nameEl && nameEl.value.trim()) || 'Test Passenger';
      const defaultPickup = (lastCoords.lat && lastCoords.lng)
        ? `${lastCoords.lat.toFixed(4)}, ${lastCoords.lng.toFixed(4)}`
        : 'Current Street Stop';
      const pickup = (pickupEl && pickupEl.value.trim()) || defaultPickup;
      const destination = (destEl && destEl.value.trim()) || 'Open Destination';
      const proximityLabel = prox.distMeters !== null
        ? (prox.distMeters <= STRICT_PROXIMITY_METERS
            ? `${Math.round(prox.distMeters)} m (Verified Nearby)`
            : `Indoor A-GPS Test (${formatDistanceHuman(prox.distMeters)} IP offset)`)
        : 'Indoor A-GPS Test';

      const newRef = db.ref('ride_requests').push();
      const reqPayload = {
        vehicleCode: VALID_TEST_VEHICLE_CODE,
        passengerName,
        fare: fareConfig.minFare,
        fareRuleSummary: formatFareRuleSummary(fareConfig),
        pickup,
        destination,
        proximityLabel,
        passengerLat: passengerGeo.lat,
        passengerLng: passengerGeo.lng,
        status: 'queued',
        createdAt: Date.now()
      };

      saveLocalPassengerRequestId(newRef.key);
      newRef.set(reqPayload).then(() => {
        // Simultaneously alert the ESP32 physical tracker
        syncTrackerIncomingRequest({ ...reqPayload, id: newRef.key }, 'queued');
        uiNotify('Request sent', 'success');
      }).catch(err => uiNotify('Could not send ride request: ' + err.message, 'error'));
    });
  }

  // Passenger: Cancel queued request
  const btnPaxCancel = document.getElementById('btnPassengerCancelReq');
  if (btnPaxCancel) {
    btnPaxCancel.addEventListener('click', () => {
      const allKeys = Object.keys(rideRequestsMap || {});
      const targetId = (localPassengerRequestId && rideRequestsMap[localPassengerRequestId])
        ? localPassengerRequestId
        : allKeys[allKeys.length - 1];
      if (!targetId) return;
      db.ref('ride_requests/' + targetId).remove().then(() => {
        saveLocalPassengerRequestId(null);
        syncTrackerIncomingRequest(null);
        uiNotify('Request cancelled');
      }).catch(err => uiNotify('Could not cancel request: ' + err.message, 'error'));
    });
  }

  // Passenger: End & Save active ride to Journeys
  const btnPaxEnd = document.getElementById('btnPassengerEndRide');
  if (btnPaxEnd) {
    btnPaxEnd.addEventListener('click', () => {
      const allReqs = Object.keys(rideRequestsMap || {}).map(k => ({ ...rideRequestsMap[k], id: k }));
      const activeReq = allReqs.find(r => r.status === 'active_ride' || r.status === 'otp_confirmed');
      if (!activeReq) return;
      finalizeAndSaveActiveRide(activeReq, true).then(() => switchView('viewTrips'));
    });
  }

  // Driver: Complete & Save active ride to Journeys
  const btnComplete = document.getElementById('btnDriverCompleteRide');
  if (btnComplete) {
    btnComplete.addEventListener('click', () => {
      const drvActiveBox = document.getElementById('driverActiveRideBox');
      const reqId = drvActiveBox ? drvActiveBox.getAttribute('data-req-id') : null;
      const req = reqId && rideRequestsMap[reqId] ? { ...rideRequestsMap[reqId], id: reqId } : null;
      if (!req) return;
      finalizeAndSaveActiveRide(req, true).then(() => switchView('viewTrips'));
    });
  }
}

// =============================================================================
// ADMIN CONFIGURABLE FARE STRUCTURE ENGINE (SYNCED VIA /settings/fareConfig)
// =============================================================================
function readFareInputsDraft() {
  const minEl = document.getElementById('cfgFareMin');
  const cutEl = document.getElementById('cfgFareMinCutoff');
  const firstEl = document.getElementById('cfgFareFirstKm');
  const extraEl = document.getElementById('cfgFareExtraKm');
  const modeEl = document.getElementById('cfgFareBillingMode');
  const graceEl = document.getElementById('cfgFareGraceMeters');
  return normalizeFareConfig({
    minFare: minEl ? minEl.value : fareConfig.minFare,
    minCutoffKm: cutEl ? cutEl.value : fareConfig.minCutoffKm,
    firstKmFare: firstEl ? firstEl.value : fareConfig.firstKmFare,
    extraKmRate: extraEl ? extraEl.value : fareConfig.extraKmRate,
    billingMode: modeEl ? modeEl.value : fareConfig.billingMode,
    graceMeters: graceEl ? graceEl.value : fareConfig.graceMeters
  });
}

function renderFareConfigPreview(cfg = fareConfig) {
  const strip = document.getElementById('cfgFarePreviewStrip');
  const graceEl = document.getElementById('cfgFareGraceMeters');
  if (graceEl) {
    graceEl.disabled = (cfg.billingMode !== 'step_with_grace');
    graceEl.style.opacity = (cfg.billingMode !== 'step_with_grace') ? '0.45' : '1';
  }
  if (!strip) return;
  const sampleDists = [0.4, 1.0, 2.0, 2.001, 2.5, 3.0];
  strip.innerHTML = sampleDists.map(d => {
    const label = d === 2.001 ? '2.001 km' : `${d.toFixed(1)} km`;
    const price = calculateGovernmentFare(d, cfg);
    return `<span class="fare-preview-chip">${label}: <strong>৳${price}</strong></span>`;
  }).join('');
}

function populateFareConfigInputs(cfg) {
  const minEl = document.getElementById('cfgFareMin');
  const cutEl = document.getElementById('cfgFareMinCutoff');
  const firstEl = document.getElementById('cfgFareFirstKm');
  const extraEl = document.getElementById('cfgFareExtraKm');
  const modeEl = document.getElementById('cfgFareBillingMode');
  const graceEl = document.getElementById('cfgFareGraceMeters');
  const pill = document.getElementById('fareConfigStatusPill');

  if (minEl) minEl.value = cfg.minFare;
  if (cutEl) cutEl.value = cfg.minCutoffKm;
  if (firstEl) firstEl.value = cfg.firstKmFare;
  if (extraEl) extraEl.value = cfg.extraKmRate;
  if (modeEl) modeEl.value = cfg.billingMode;
  if (graceEl) graceEl.value = cfg.graceMeters;

  const isDefault = (
    cfg.minFare === DEFAULT_FARE_CONFIG.minFare &&
    cfg.minCutoffKm === DEFAULT_FARE_CONFIG.minCutoffKm &&
    cfg.firstKmFare === DEFAULT_FARE_CONFIG.firstKmFare &&
    cfg.extraKmRate === DEFAULT_FARE_CONFIG.extraKmRate &&
    cfg.billingMode === DEFAULT_FARE_CONFIG.billingMode &&
    cfg.graceMeters === DEFAULT_FARE_CONFIG.graceMeters
  );
  if (pill) {
    pill.classList.toggle('is-default', isDefault);
    pill.textContent = isDefault
      ? 'Dec 2026 Default'
      : (isMobileUI() ? 'Edited' : 'Custom Admin Rate');
  }
  renderFareConfigPreview(cfg);
}

function setupAdminFareConfig() {
  populateFareConfigInputs(fareConfig);

  db.ref('settings/fareConfig').on('value', (snap) => {
    const val = snap.val();
    fareConfig = val ? normalizeFareConfig(val) : { ...DEFAULT_FARE_CONFIG };
    try {
      localStorage.setItem('chalok_fare_config', JSON.stringify(fareConfig));
    } catch (e) {}
    populateFareConfigInputs(fareConfig);
    renderRideDispatchPanels();
    renderTripsList(tripsHistoryCache);
    if (isRecordingTrip) {
      const liveFareEl = document.getElementById('liveTripFare');
      if (liveFareEl) liveFareEl.textContent = `৳${calculateGovernmentFare(tripSession.totalDistMeters / 1000, fareConfig)}`;
    }
  });

  const inputIds = ['cfgFareMin', 'cfgFareMinCutoff', 'cfgFareFirstKm', 'cfgFareExtraKm', 'cfgFareBillingMode', 'cfgFareGraceMeters'];
  inputIds.forEach(id => {
    const el = document.getElementById(id);
    if (el) {
      el.addEventListener('input', () => renderFareConfigPreview(readFareInputsDraft()));
      el.addEventListener('change', () => renderFareConfigPreview(readFareInputsDraft()));
    }
  });

  const btnSave = document.getElementById('btnSaveFareConfig');
  const btnReset = document.getElementById('btnResetFareConfig');

  let fareSaveBusy = false;
  if (btnSave) {
    btnSave.addEventListener('click', async () => {
      if (fareSaveBusy) return;
      fareSaveBusy = true;
      btnSave.disabled = true;
      const prevCfg = { ...fareConfig };
      const draft = readFareInputsDraft();
      try {
        await db.ref('settings/fareConfig').set({
          ...draft,
          updatedAt: Date.now()
        });
        fareConfig = draft;
        try {
          localStorage.setItem('chalok_fare_config', JSON.stringify(draft));
        } catch (e) {}
        populateFareConfigInputs(fareConfig);
        uiNotify('Saved', 'success');
      } catch (err) {
        fareConfig = prevCfg;
        uiNotify('Could not save fare config: ' + err.message, 'error');
      } finally {
        fareSaveBusy = false;
        btnSave.disabled = false;
      }
    });
  }

  let fareResetBusy = false;
  if (btnReset) {
    btnReset.addEventListener('click', async () => {
      if (fareResetBusy) return;
      fareResetBusy = true;
      btnReset.disabled = true;
      const prevCfg = { ...fareConfig };
      const def = { ...DEFAULT_FARE_CONFIG };
      try {
        await db.ref('settings/fareConfig').set({
          ...def,
          updatedAt: Date.now()
        });
        fareConfig = def;
        populateFareConfigInputs(def);
        try {
          localStorage.setItem('chalok_fare_config', JSON.stringify(def));
        } catch (e) {}
        uiNotify('Saved', 'success');
      } catch (err) {
        fareConfig = prevCfg;
        uiNotify('Could not reset fare config: ' + err.message, 'error');
      } finally {
        fareResetBusy = false;
        btnReset.disabled = false;
      }
    });
  }
}

// =============================================================================
// KINEMATIC MOTION LAB & 6-DOF TELEMETRY LOGGER ENGINE
// =============================================================================

function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

const KINEMATIC_MANEUVERS = {
  speed_breaker: {
    key: 'speed_breaker',
    name: 'Speed Breaker',
    title: 'Speed Breaker Detection Lab',
    tag: 'VERTICAL PITCH TRANSIENT (+PITCH → CREST → -PITCH)',
    desc: 'Simulate driving over an elevated speed breaker or road hump. Move device forward while tilting the front wheel upward, leveling briefly at the peak, then pitching down as rear clears.',
    guideSteps: [
      { step: '1. Approach:', desc: 'Level forward motion (Pitch ~0°)' },
      { step: '2. Climb:', desc: 'Nose pitches upward (+15° to +35°)' },
      { step: '3. Crest & Descend:', desc: 'Level crest (~0°), then pitch down (-15° to -30°)' }
    ],
    primaryMetric: 'Pitch (°)',
    getPeakMetric: (samples) => {
      if (!samples || samples.length === 0) return 'Peak: 0.0°';
      let maxPitch = -Infinity, minPitch = Infinity;
      samples.forEach(s => {
        if (s.pitch > maxPitch) maxPitch = s.pitch;
        if (s.pitch < minPitch) minPitch = s.pitch;
      });
      return `Peak: ${maxPitch > -Infinity ? (maxPitch >= 0 ? '+' : '') + maxPitch.toFixed(1) : '0.0'}° / Min: ${minPitch < Infinity ? (minPitch >= 0 ? '+' : '') + minPitch.toFixed(1) : '0.0'}°`;
    },
    classifySample: (sample) => {
      if (sample.pitch >= 12.0) return { text: 'FRONT_RISE', cls: 'tag-pitch-up' };
      if (sample.pitch <= -12.0) return { text: 'REAR_DESCENT', cls: 'tag-pitch-down' };
      if (Math.abs(sample.pitch) < 6.0 && (Math.abs(sample.ax - 1.0) > 0.18 || Math.abs(sample.az) > 0.12)) {
        return { text: 'CREST_LEVEL', cls: 'tag-steady' };
      }
      return { text: 'APPROACH_LEVEL', cls: 'tag-steady' };
    }
  },
  pothole: {
    key: 'pothole',
    name: 'Pothole / Dip',
    title: 'Pothole & Road Cavity Detection Lab',
    tag: 'VERTICAL ACCELERATION TRANSIENT (DROP → REBOUND SHOCK)',
    desc: 'Simulate hitting a road depression or pothole: sudden vertical acceleration plunge (Ax drops towards 0g) followed by sharp rebound upward impact shock (> 1.35g).',
    guideSteps: [
      { step: '1. Steady Ride:', desc: 'Normal 1.0g vertical baseline' },
      { step: '2. Cavity Drop:', desc: 'Sudden plunge downwards (Ax drops towards 0g)' },
      { step: '3. Rebound Shock:', desc: 'Sharp upward impact rebound (Ax spikes > 1.35g)' }
    ],
    primaryMetric: 'Ax Impact (g)',
    getPeakMetric: (samples) => {
      if (!samples || samples.length === 0) return 'Peak: 0.00g';
      let maxAx = -Infinity, minAx = Infinity;
      samples.forEach(s => {
        if (s.ax > maxAx) maxAx = s.ax;
        if (s.ax < minAx) minAx = s.ax;
      });
      return `Rebound: +${maxAx > -Infinity ? maxAx.toFixed(2) : '0.00'}g / Drop: ${minAx < Infinity ? minAx.toFixed(2) : '0.00'}g`;
    },
    classifySample: (sample) => {
      if (sample.ax <= 0.70) return { text: 'CAVITY_PLUNGE', cls: 'tag-pitch-down' };
      if (sample.ax >= 1.35) return { text: 'REBOUND_SHOCK', cls: 'tag-heave' };
      return { text: 'ROAD_BASELINE', cls: 'tag-steady' };
    }
  },
  forward: {
    key: 'forward',
    name: 'Forward Move',
    title: 'Forward Linear Acceleration Lab',
    tag: 'LONGITUDINAL TRANSLATION (+AZ SURGE)',
    desc: 'Move device straight ahead along its longitudinal axis to calibrate forward acceleration (Az) thresholds and identify cruising velocity.',
    guideSteps: [
      { step: '1. Neutral Rest:', desc: 'Stationary baseline (Az ~ 0.0g)' },
      { step: '2. Forward Surge:', desc: 'Smooth thrust forward along heading (+Az > 0.18g)' },
      { step: '3. Cruise / Coast:', desc: 'Constant velocity coasting' }
    ],
    primaryMetric: 'Az Thrust (g)',
    getPeakMetric: (samples) => {
      if (!samples || samples.length === 0) return 'Peak: 0.00g';
      let maxAz = -Infinity;
      samples.forEach(s => { if (s.az > maxAz) maxAz = s.az; });
      return `Max Thrust: +${maxAz > -Infinity ? maxAz.toFixed(2) : '0.00'}g`;
    },
    classifySample: (sample) => {
      if (sample.az >= 0.20) return { text: 'FORWARD_SURGE', cls: 'tag-speed' };
      if (sample.az <= -0.15) return { text: 'COAST_DECEL', cls: 'tag-pitch-down' };
      return { text: 'STEADY_CRUISE', cls: 'tag-steady' };
    }
  },
  backward: {
    key: 'backward',
    name: 'Backward Move',
    title: 'Backward / Reverse Movement Lab',
    tag: 'REVERSE TRANSLATION (-AZ PULL)',
    desc: 'Move device straight backward along its longitudinal axis to calibrate reverse motion indicators and negative longitudinal acceleration.',
    guideSteps: [
      { step: '1. Neutral Rest:', desc: 'Stationary baseline (Az ~ 0.0g)' },
      { step: '2. Reverse Pull:', desc: 'Smooth pull backwards (-Az < -0.18g)' },
      { step: '3. Stop Halt:', desc: 'Stop motion and bring to rest' }
    ],
    primaryMetric: 'Az Reverse (g)',
    getPeakMetric: (samples) => {
      if (!samples || samples.length === 0) return 'Peak: 0.00g';
      let minAz = Infinity;
      samples.forEach(s => { if (s.az < minAz) minAz = s.az; });
      return `Min Az: ${minAz < Infinity ? minAz.toFixed(2) : '0.00'}g`;
    },
    classifySample: (sample) => {
      if (sample.az <= -0.18) return { text: 'REVERSE_PULL', cls: 'tag-lateral' };
      if (sample.az >= 0.18) return { text: 'BRAKE_HALT', cls: 'tag-brake' };
      return { text: 'NEUTRAL_REST', cls: 'tag-steady' };
    }
  },
  right_turn: {
    key: 'right_turn',
    name: 'Right Turn',
    title: 'Right Turn & Banking Lab',
    tag: 'LATERAL CENTRIPETAL & ROLL (+ROLL, +AY)',
    desc: 'Move forward while rotating and banking clockwise to the right. Calibrate centripetal lateral g-force (+Ay) and positive lean angle (+Roll).',
    guideSteps: [
      { step: '1. Turn Entry:', desc: 'Straight approach (Roll ~0°, Ay ~0.0g)' },
      { step: '2. Right Apex:', desc: 'Clockwise bank to right (+Roll > 12°, +Ay > 0.20g)' },
      { step: '3. Exit / Upright:', desc: 'Return upright to straight path' }
    ],
    primaryMetric: 'Peak Bank (+Roll)',
    getPeakMetric: (samples) => {
      if (!samples || samples.length === 0) return 'Peak: 0.0°';
      let maxRoll = -Infinity, maxAy = -Infinity;
      samples.forEach(s => {
        if (s.roll > maxRoll) maxRoll = s.roll;
        if (s.ay > maxAy) maxAy = s.ay;
      });
      return `Roll: +${maxRoll > -Infinity ? maxRoll.toFixed(1) : '0.0'}° / Ay: +${maxAy > -Infinity ? maxAy.toFixed(2) : '0.00'}g`;
    },
    classifySample: (sample) => {
      if (sample.roll >= 12.0 || sample.ay >= 0.22) return { text: 'RIGHT_BANK_APEX', cls: 'tag-lateral' };
      if (sample.roll > 4.0 || sample.ay > 0.08) return { text: 'RIGHT_ENTRY', cls: 'tag-lateral' };
      return { text: 'STRAIGHT_PATH', cls: 'tag-steady' };
    }
  },
  left_turn: {
    key: 'left_turn',
    name: 'Left Turn',
    title: 'Left Turn & Banking Lab',
    tag: 'COUNTER LATERAL & ROLL (-ROLL, -AY)',
    desc: 'Move forward while rotating and banking counter-clockwise to the left. Calibrate negative lateral acceleration (-Ay) and negative lean angle (-Roll).',
    guideSteps: [
      { step: '1. Turn Entry:', desc: 'Straight approach (Roll ~0°, Ay ~0.0g)' },
      { step: '2. Left Apex:', desc: 'Counter-clockwise bank to left (-Roll < -12°, -Ay < -0.20g)' },
      { step: '3. Exit / Upright:', desc: 'Return upright to straight path' }
    ],
    primaryMetric: 'Peak Bank (-Roll)',
    getPeakMetric: (samples) => {
      if (!samples || samples.length === 0) return 'Peak: 0.0°';
      let minRoll = Infinity, minAy = Infinity;
      samples.forEach(s => {
        if (s.roll < minRoll) minRoll = s.roll;
        if (s.ay < minAy) minAy = s.ay;
      });
      return `Roll: ${minRoll < Infinity ? minRoll.toFixed(1) : '0.0'}° / Ay: ${minAy < Infinity ? minAy.toFixed(2) : '0.00'}g`;
    },
    classifySample: (sample) => {
      if (sample.roll <= -12.0 || sample.ay <= -0.22) return { text: 'LEFT_BANK_APEX', cls: 'tag-lateral' };
      if (sample.roll < -4.0 || sample.ay < -0.08) return { text: 'LEFT_ENTRY', cls: 'tag-lateral' };
      return { text: 'STRAIGHT_PATH', cls: 'tag-steady' };
    }
  },
  hard_brake: {
    key: 'hard_brake',
    name: 'Hard Braking',
    title: 'Hard Braking / Emergency Stop Lab',
    tag: 'RAPID LONGITUDINAL DECELERATION (-AZ SPIKE)',
    desc: 'Simulate an abrupt stop from motion: rapid longitudinal deceleration spike (-Az < -0.35g) coupled with nose pitch forward dip.',
    guideSteps: [
      { step: '1. Fast In-Motion:', desc: 'Forward movement at test speed' },
      { step: '2. Abrupt Halt:', desc: 'Sharp braking stop (-Az spike < -0.35g)' },
      { step: '3. Standstill:', desc: '0 km/h stationary halt' }
    ],
    primaryMetric: 'Max Decel (-Az)',
    getPeakMetric: (samples) => {
      if (!samples || samples.length === 0) return 'Peak: 0.00g';
      let minAz = Infinity;
      samples.forEach(s => { if (s.az < minAz) minAz = s.az; });
      return `Peak Decel: ${minAz < Infinity ? minAz.toFixed(2) : '0.00'}g`;
    },
    classifySample: (sample) => {
      if (sample.az <= -0.35) return { text: 'HARSH_DECEL_SPIKE', cls: 'tag-brake' };
      if (sample.speed <= 0.8 && sample.az > -0.15) return { text: 'FULL_STANDSTILL', cls: 'tag-steady' };
      return { text: 'TRANSIT_MOTION', cls: 'tag-steady' };
    }
  },
  overspeeding: {
    key: 'overspeeding',
    name: 'Overspeeding',
    title: 'Overspeeding Velocity Lab',
    tag: 'VELOCITY SURGE & SPEED THRESHOLD',
    desc: 'Calibrate walking baseline (3-5 km/h) versus running sprint (> 10 km/h) to establish reliable velocity surge alerts and speed limits.',
    guideSteps: [
      { step: '1. Walk Baseline:', desc: 'Walk steady pace (3 to 5 km/h)' },
      { step: '2. Velocity Surge:', desc: 'Run / sprint to exceed 10+ km/h' },
      { step: '3. Decel Recovery:', desc: 'Slow down to walking pace' }
    ],
    primaryMetric: 'Peak Speed (km/h)',
    getPeakMetric: (samples) => {
      if (!samples || samples.length === 0) return 'Peak: 0.0 km/h';
      let maxSpd = -Infinity;
      samples.forEach(s => { if (s.speed > maxSpd) maxSpd = s.speed; });
      return `Peak Speed: ${maxSpd > -Infinity ? maxSpd.toFixed(1) : '0.0'} km/h`;
    },
    classifySample: (sample) => {
      if (sample.speed >= 14.0) return { text: 'SEVERE_OVERSPEED', cls: 'tag-brake' };
      if (sample.speed >= 8.0) return { text: 'OVERSPEED_SURGE', cls: 'tag-speed' };
      if (sample.speed >= 2.5) return { text: 'WALK_BASELINE', cls: 'tag-steady' };
      return { text: 'IDLE_STATIC', cls: 'tag-steady' };
    }
  }
};

const KIN_BATCH_CYCLE_MS = 3000;
const KIN_STOP_TAIL_GRACE_MS = 3800; // Max wait past the 3s multiple for the final in-flight ESP32 batch

let currentManeuverKey = 'speed_breaker';
let kinRecordingManeuverKey = 'speed_breaker';
let isKinRecording = false;
let isKinStopPending = false;
let kinRecordStartTime = 0;
let kinStopRequestedAtMs = 0;
let kinStopTargetElapsedMs = 0;
let kinStopTailBatchReceived = false;
let kinStopHardDeadlineMs = 0;
let kinLastBatchArrivalMs = 0;
let kinRecordTimerInterval = null;
let kinSamplingInterval = null;
let kinCurrentRunSamples = [];
let kinRunsHistory = [];
const DEFAULT_KIN_RUN_COUNTERS = { forward: 16, backward: 7 };
let kinRunCounters = { ...DEFAULT_KIN_RUN_COUNTERS };
let kinRunsFilter = 'current'; // 'current' or 'all'
let kinRunsSortOrder = 'latest'; // 'latest' or 'oldest'
let kinCurrentPage = 1;
const kinRunsPerPage = 6;
let activeModalRunId = null;
let kinLastStreamTime = 0;

let latestTelemSnapshot = {
  ax: 0.0,
  ay: 0.0,
  az: 0.0,
  tilt: 0.0,
  roll: 0.0,
  pitch: 0.0,
  speed: 0.0,
  timestamp: Date.now()
};

function mergeKinRunCounters(incoming) {
  const merged = { ...DEFAULT_KIN_RUN_COUNTERS, ...kinRunCounters };
  if (incoming && typeof incoming === 'object') {
    Object.keys(incoming).forEach(k => {
      const v = parseInt(incoming[k], 10);
      if (!isNaN(v) && v > (merged[k] || 0)) {
        merged[k] = v;
      }
    });
  }
  kinRunCounters = merged;
}

function saveKinRunCountersToStorage() {
  try {
    localStorage.setItem('chalok_kin_counters', JSON.stringify(kinRunCounters));
  } catch (e) {}
}

function allocateNextKinematicRunNumber(maneuverKey) {
  const sameRuns = kinRunsHistory.filter(r => r && r.maneuver === maneuverKey);
  let maxFromHistory = sameRuns.length;
  sameRuns.forEach(r => {
    if (typeof r.runNumber === 'number' && r.runNumber > maxFromHistory) {
      maxFromHistory = r.runNumber;
    }
  });
  const baseMax = Math.max(
    DEFAULT_KIN_RUN_COUNTERS[maneuverKey] || 0,
    kinRunCounters[maneuverKey] || 0,
    maxFromHistory
  );
  const nextNum = baseMax + 1;
  kinRunCounters[maneuverKey] = nextNum;
  saveKinRunCountersToStorage();
  db.ref('kinematics_meta/counters/' + maneuverKey).set(nextNum).catch(() => {});
  return nextNum;
}

function loadKinematicsRunsFromStorage() {
  try {
    const raw = localStorage.getItem('chalok_kinematics_runs');
    if (raw) {
      kinRunsHistory = JSON.parse(raw) || [];
    }
    const rawCounters = localStorage.getItem('chalok_kin_counters');
    if (rawCounters) {
      mergeKinRunCounters(JSON.parse(rawCounters));
    }
  } catch (e) {
    console.warn("Could not load stored kinematics runs:", e);
    kinRunsHistory = [];
  }
}

function saveKinematicsRunsToStorage() {
  try {
    localStorage.setItem('chalok_kinematics_runs', JSON.stringify(kinRunsHistory));
  } catch (e) {
    console.warn("Could not save kinematics runs:", e);
  }
}

// Bi-directional Cloud Sync: Ensures test runs & permanent run counters are stored on Firebase Cloud
let hasMigratedLocalKinRuns = false;
function syncKinematicsWithFirebase() {
  db.ref('kinematics_meta/counters').on('value', (snap) => {
    const cloudCounters = snap.val();
    mergeKinRunCounters(cloudCounters);
    saveKinRunCountersToStorage();
    // Seed cloud counter baseline if any maneuver counter is lower than our known baseline
    Object.keys(kinRunCounters).forEach(k => {
      const cloudVal = cloudCounters && typeof cloudCounters[k] === 'number' ? cloudCounters[k] : 0;
      if (kinRunCounters[k] > cloudVal) {
        db.ref('kinematics_meta/counters/' + k).set(kinRunCounters[k]).catch(() => {});
      }
    });
  });

  db.ref('kinematics_runs').on('value', (snap) => {
    const cloudData = snap.val();
    const runMap = new Map();

    if (cloudData) {
      Object.keys(cloudData).forEach(k => {
        const r = cloudData[k];
        if (r && r.id) runMap.set(r.id, r);
      });
    }

    // One-time migration on first load: push any pre-existing local-only runs up to cloud even if cloud started empty
    if (!hasMigratedLocalKinRuns) {
      hasMigratedLocalKinRuns = true;
      kinRunsHistory.forEach(r => {
        if (r && r.id && !runMap.has(r.id)) {
          runMap.set(r.id, r);
          db.ref('kinematics_runs/' + r.id).set(r).catch(() => {});
        }
      });
    }

    kinRunsHistory = Array.from(runMap.values()).sort((a, b) => (b.startTime || 0) - (a.startTime || 0));
    saveKinematicsRunsToStorage();
    renderKinematicsRuns();
  });
}

function updateKinematicsStandbyStatus() {
  const badge = document.getElementById('kinDeviceLinkBadge');
  const mobLink = document.getElementById('kinMobileLinkState');
  const btnRecord = document.getElementById('btnToggleKinRecord');
  const btnText = document.getElementById('kinRecordBtnText');

  if (badge) {
    if (isSharingActive) {
      badge.className = 'link-status-badge active';
      badge.textContent = 'Device Connected (Active)';
    } else {
      badge.className = 'link-status-badge standby';
      badge.textContent = 'Device on Standby';
    }
  }
  if (mobLink) {
    mobLink.textContent = isSharingActive ? 'Live' : 'Standby';
    mobLink.classList.toggle('live', isSharingActive);
  }

  // Safety: If device went into standby during an active recording run, halt and save immediately
  if (isKinRecording && !isSharingActive) {
    stopKinematicsRecording(true);
    uiNotify('Recording stopped: tracker entered Standby. Run saved.', 'error');
    return;
  }

  if (!isKinRecording && btnRecord && btnText) {
    const cfg = KINEMATIC_MANEUVERS[currentManeuverKey];
    if (!isSharingActive) {
      btnRecord.classList.add('disabled-standby');
      btnRecord.classList.remove('idle', 'recording', 'finishing');
      btnRecord.title = 'Device is currently on standby. Press sharing button on tracker to record.';
      btnText.textContent = isMobileUI() ? 'Start sharing on tracker' : 'Standby - Start Sharing First';
    } else {
      btnRecord.classList.remove('disabled-standby', 'finishing');
      btnRecord.classList.add('idle');
      btnRecord.title = '';
      btnText.textContent = isMobileUI() ? 'Start' : `Start Recording ${cfg ? cfg.name : ''}`;
    }
  }
}

function selectKinematicsManeuver(key) {
  if (!KINEMATIC_MANEUVERS[key]) return;
  currentManeuverKey = key;
  const cfg = KINEMATIC_MANEUVERS[key];

  // Update active pill button on desktop
  document.querySelectorAll('.kin-cat-btn').forEach(btn => {
    btn.classList.toggle('active', btn.getAttribute('data-maneuver') === key);
  });

  // Sync mobile dropdown selector & mobile picker button
  const mobSelect = document.getElementById('kinMobileSelect');
  if (mobSelect && mobSelect.value !== key) {
    mobSelect.value = key;
  }
  if (window.ChalokUI && typeof window.ChalokUI.syncManeuverPickerDisplay === 'function') {
    window.ChalokUI.syncManeuverPickerDisplay(key);
  }

  // Update stage header and instructions
  const tagEl = document.getElementById('kinActiveTag');
  const titleEl = document.getElementById('kinActiveTitle');
  const descEl = document.getElementById('kinActiveDesc');
  const guideEl = document.getElementById('kinMimicGuide');
  const btnText = document.getElementById('kinRecordBtnText');
  const btnRecord = document.getElementById('btnToggleKinRecord');

  if (tagEl) tagEl.textContent = cfg.tag;
  if (titleEl) titleEl.textContent = cfg.title;
  if (descEl) descEl.textContent = cfg.desc;

  if (guideEl && cfg.guideSteps) {
    guideEl.innerHTML = cfg.guideSteps.map(gs => `
      <div class="guide-step"><strong>${escapeHtml(gs.step)}</strong> ${escapeHtml(gs.desc)}</div>
    `).join('');
  }

  if (btnText && !isKinRecording) {
    if (!isSharingActive) {
      if (btnRecord) btnRecord.classList.add('disabled-standby');
      btnText.textContent = isMobileUI() ? 'Start sharing on tracker' : 'Standby - Start Sharing First';
    } else {
      if (btnRecord) {
        btnRecord.classList.remove('disabled-standby');
        btnRecord.classList.add('idle');
      }
      btnText.textContent = isMobileUI() ? 'Start' : `Start Recording ${cfg.name}`;
    }
  }

  try {
    localStorage.setItem('chalok_kin_active_maneuver', key);
  } catch (e) {}

  // If filter is set to current, reset pagination to page 1 and re-render
  if (kinRunsFilter === 'current') {
    kinCurrentPage = 1;
    renderKinematicsRuns();
  }
}

function updateKinematicsHUDElements(telem) {
  const axEl = document.getElementById('hudAx');
  const ayEl = document.getElementById('hudAy');
  const azEl = document.getElementById('hudAz');
  const pitchEl = document.getElementById('hudPitch');
  const rollEl = document.getElementById('hudRoll');
  const speedEl = document.getElementById('hudSpeed');
  const streamStatus = document.getElementById('hudStreamStatus');
  const linkBadge = document.getElementById('kinDeviceLinkBadge');

  if (axEl) axEl.textContent = `${(telem.ax >= 0 ? '+' : '') + telem.ax.toFixed(2)} g`;
  if (ayEl) ayEl.textContent = `${(telem.ay >= 0 ? '+' : '') + telem.ay.toFixed(2)} g`;
  if (azEl) azEl.textContent = `${(telem.az >= 0 ? '+' : '') + telem.az.toFixed(2)} g`;
  if (pitchEl) pitchEl.textContent = `${(telem.pitch >= 0 ? '+' : '') + telem.pitch.toFixed(1)}°`;
  if (rollEl) rollEl.textContent = `${(telem.roll >= 0 ? '+' : '') + telem.roll.toFixed(1)}°`;
  if (speedEl) speedEl.textContent = `${telem.speed.toFixed(1)} km/h`;

  if (streamStatus) streamStatus.textContent = isSharingActive ? 'Stream: Active' : 'Stream: Standby';
  if (linkBadge) {
    if (isSharingActive) {
      linkBadge.textContent = 'Device Connected (Active)';
      linkBadge.className = 'link-status-badge active';
    } else {
      linkBadge.textContent = 'Device on Standby';
      linkBadge.className = 'link-status-badge standby';
    }
  }
  const mobLink = document.getElementById('kinMobileLinkState');
  if (mobLink) {
    mobLink.textContent = isSharingActive ? 'Live' : 'Standby';
    mobLink.classList.toggle('live', isSharingActive);
  }
}

let lastProcessedKinBatchId = null;
let latestReceivedKinBatchId = null;
let lastProcessedDeviceMillis = null;

function updateKinematicsTelemetry(telem) {
  kinLastStreamTime = Date.now();
  if (telem.batchId !== undefined && telem.batchId !== null) {
    latestReceivedKinBatchId = telem.batchId;
  }
  latestTelemSnapshot = {
    ax: telem.ax,
    ay: telem.ay,
    az: telem.az,
    tilt: telem.tilt,
    roll: telem.roll,
    pitch: telem.pitch,
    speed: telem.speed || 0.0,
    timestamp: telem.timestamp || Date.now()
  };

  updateKinematicsHUDElements(latestTelemSnapshot);

  // If currently recording and device is active, unpack real hardware samples (zero fake duplicates)
  if (isKinRecording && isSharingActive) {
    let ingestedFreshPacket = false;

    if (Array.isArray(telem.batch) && telem.batch.length > 0 && telem.batchId !== lastProcessedKinBatchId) {
      lastProcessedKinBatchId = telem.batchId;
      const arrivalNow = Date.now();
      kinLastBatchArrivalMs = arrivalNow;
      const lastItem = telem.batch[telem.batch.length - 1];
      const totalSpanMs = Array.isArray(lastItem) ? (Number(lastItem[0]) || 0) : 0;
      // Account for ~300ms ESP32->Firebase->browser transit so pre-start samples never bleed past Start
      const estimatedBatchEndMs = arrivalNow - 300;
      const batchOriginMs = estimatedBatchEndMs - totalSpanMs;

      telem.batch.forEach(item => {
        if (!Array.isArray(item) || item.length < 7) return;
        const dtMs = Number(item[0]) || 0;
        const sampleTs = batchOriginMs + dtMs;
        // Strictly ignore any cached/pre-recorded MPU samples taken before Start Recording was clicked
        if (sampleTs < kinRecordStartTime) return;
        recordKinematicsSample({
          ax: Number(item[1]) || 0,
          ay: Number(item[2]) || 0,
          az: Number(item[3]) || 0,
          pitch: Number(item[4]) || 0,
          roll: Number(item[5]) || 0,
          tilt: Number(item[6]) || 0,
          speed: item.length >= 8 ? (Number(item[7]) || 0) : (telem.speed || 0)
        }, sampleTs);
      });
      ingestedFreshPacket = true;
    } else if (!telem.batch) {
      // Fallback for older firmware without batching: record only when a fresh hardware packet arrives
      const devKey = telem.deviceMillis || telem.timestamp;
      if (devKey !== lastProcessedDeviceMillis) {
        lastProcessedDeviceMillis = devKey;
        kinLastBatchArrivalMs = Date.now();
        recordKinematicsSample(latestTelemSnapshot, kinLastBatchArrivalMs);
        ingestedFreshPacket = true;
      }
    }

    // If user already tapped Stop and we were waiting for the final 3s batch to arrive, finalize as soon as eligible
    if (ingestedFreshPacket && isKinStopPending) {
      kinStopTailBatchReceived = true;
      maybeFinalizePendingKinStop();
    }
  }
}

function recordKinematicsSample(snap, customTimestampMs = null) {
  const now = customTimestampMs !== null ? customTimestampMs : Date.now();
  const relTimeSec = Math.max(0, (now - kinRecordStartTime) / 1000);
  const d = new Date(now);
  const timeStr = d.toTimeString().split(' ')[0] + '.' + String(d.getMilliseconds()).padStart(3, '0');

  const activeKey = isKinRecording ? kinRecordingManeuverKey : currentManeuverKey;
  const maneuverCfg = KINEMATIC_MANEUVERS[activeKey];
  const classification = maneuverCfg && maneuverCfg.classifySample ? maneuverCfg.classifySample(snap) : { text: 'STEADY', cls: 'tag-steady' };

  const sample = {
    num: kinCurrentRunSamples.length + 1,
    relTimeSec: parseFloat(relTimeSec.toFixed(2)),
    timeStr,
    timestamp: now,
    ax: parseFloat(snap.ax.toFixed(2)),
    ay: parseFloat(snap.ay.toFixed(2)),
    az: parseFloat(snap.az.toFixed(2)),
    pitch: parseFloat(snap.pitch.toFixed(1)),
    roll: parseFloat(snap.roll.toFixed(1)),
    tilt: parseFloat(snap.tilt.toFixed(1)),
    speed: parseFloat(snap.speed.toFixed(1)),
    tagText: classification.text,
    tagCls: classification.cls
  };

  kinCurrentRunSamples.push(sample);

  // Update live sample count and live peak metric in UI
  const samplesEl = document.getElementById('kinLiveSamples');
  const peakEl = document.getElementById('kinLivePeakMetric');

  if (samplesEl) samplesEl.textContent = kinCurrentRunSamples.length;
  if (peakEl && maneuverCfg && maneuverCfg.getPeakMetric) {
    peakEl.textContent = maneuverCfg.getPeakMetric(kinCurrentRunSamples);
  }
}

function updateKinPendingStopButtonUI(elapsedMs) {
  const btnText = document.getElementById('kinRecordBtnText');
  if (!btnText || !isKinStopPending) return;
  const targetSec = Math.round(kinStopTargetElapsedMs / 1000);
  if (elapsedMs < kinStopTargetElapsedMs) {
    const remSec = Math.max(0.1, (kinStopTargetElapsedMs - elapsedMs) / 1000);
    btnText.textContent = `Finishing at ${targetSec}s (${remSec.toFixed(1)}s)...`;
  } else {
    btnText.textContent = `Syncing final 3s batch...`;
  }
}

function maybeFinalizePendingKinStop() {
  if (!isKinRecording || !isKinStopPending) return;
  const now = Date.now();
  const elapsedMs = now - kinRecordStartTime;
  const reachedMultiple = elapsedMs >= kinStopTargetElapsedMs;
  const hitHardDeadline = now >= kinStopHardDeadlineMs;

  if ((reachedMultiple && kinStopTailBatchReceived) || hitHardDeadline) {
    finalizeKinematicsRecording();
  }
}

function startKinematicsRecording() {
  // Prevent recording if device is on standby
  if (!isSharingActive) {
    uiNotify('Start sharing on tracker first.', 'error');
    return;
  }

  kinRecordingManeuverKey = currentManeuverKey;
  isKinRecording = true;
  isKinStopPending = false;
  kinRecordStartTime = Date.now();
  kinStopRequestedAtMs = 0;
  kinStopTargetElapsedMs = 0;
  kinStopTailBatchReceived = false;
  kinStopHardDeadlineMs = 0;
  kinLastBatchArrivalMs = 0;
  kinCurrentRunSamples = [];
  lastProcessedKinBatchId = latestReceivedKinBatchId;
  lastProcessedDeviceMillis = null;

  // Signal ESP32 that Motion Lab recording is active (enables on-demand MicroSD backup only during lab runs)
  db.ref('tracker/labRecording').set(true).catch(() => {});

  const btnRecord = document.getElementById('btnToggleKinRecord');
  const btnText = document.getElementById('kinRecordBtnText');
  const liveStats = document.getElementById('kinLiveRecordStats');
  const liveTimer = document.getElementById('kinLiveTimer');
  const liveSamples = document.getElementById('kinLiveSamples');
  const livePeak = document.getElementById('kinLivePeakMetric');

  if (btnRecord) {
    btnRecord.classList.remove('idle', 'disabled-standby', 'finishing');
    btnRecord.classList.add('recording');
  }
  if (btnText) btnText.textContent = isMobileUI() ? 'Stop and save' : `Stop & Save Run`;
  if (liveStats) liveStats.classList.remove('hidden');
  if (liveTimer) liveTimer.textContent = '00:00.0';
  if (liveSamples) liveSamples.textContent = '0';
  if (livePeak) livePeak.textContent = 'Peak: --';

  // Elapsed time display timer + 3-second cycle stop alignment monitor
  clearInterval(kinRecordTimerInterval);
  clearInterval(kinSamplingInterval);
  kinRecordTimerInterval = setInterval(() => {
    if (!isKinRecording) return;
    const elapsedMs = Date.now() - kinRecordStartTime;
    const totalSec = Math.floor(elapsedMs / 1000);
    const mins = String(Math.floor(totalSec / 60)).padStart(2, '0');
    const secs = String(totalSec % 60).padStart(2, '0');
    const tenths = Math.floor((elapsedMs % 1000) / 100);
    if (liveTimer) {
      uiSetCounter(liveTimer, `${mins}:${secs}.${tenths}`);
    }
    if (isKinStopPending) {
      updateKinPendingStopButtonUI(elapsedMs);
      maybeFinalizePendingKinStop();
    }
  }, 100);
}

function stopKinematicsRecording(forceImmediate = false) {
  if (!isKinRecording) return;

  // Immediate finalize when device drops into STANDBY (no further batches can arrive)
  if (forceImmediate) {
    finalizeKinematicsRecording();
    return;
  }

  // Already finishing the current 3-second cycle: ignore duplicate clicks
  if (isKinStopPending) return;

  const now = Date.now();
  const elapsedMs = Math.max(0, now - kinRecordStartTime);

  // Never stop earlier than the next multiple of 3 seconds (3s, 6s, 9s, 12s, ...)
  // so the last 0.01s–2.99s window sitting in ESP32 RAM is never discarded.
  const nextMultipleMs = Math.max(
    KIN_BATCH_CYCLE_MS,
    Math.ceil(Math.max(1, elapsedMs) / KIN_BATCH_CYCLE_MS) * KIN_BATCH_CYCLE_MS
  );

  isKinStopPending = true;
  kinStopRequestedAtMs = now;
  kinStopTargetElapsedMs = nextMultipleMs;

  // If we are already right on the 3s multiple AND a fresh batch landed within the last 350ms,
  // we already have the tail data; otherwise wait for the incoming 3s batch to arrive.
  const nearTargetBoundary = (nextMultipleMs - elapsedMs) <= 350;
  const freshBatchJustLanded = kinLastBatchArrivalMs > kinRecordStartTime && (now - kinLastBatchArrivalMs) <= 350;
  kinStopTailBatchReceived = Boolean(nearTargetBoundary && freshBatchJustLanded);

  // Safety deadline ensures recording never hangs if Wi-Fi drops while waiting for the last batch
  kinStopHardDeadlineMs = Math.max(
    kinRecordStartTime + kinStopTargetElapsedMs + KIN_STOP_TAIL_GRACE_MS,
    now + 4200
  );

  const btnRecord = document.getElementById('btnToggleKinRecord');
  if (btnRecord) {
    btnRecord.classList.remove('recording', 'idle');
    btnRecord.classList.add('finishing');
  }
  updateKinPendingStopButtonUI(elapsedMs);
  maybeFinalizePendingKinStop();
}

function finalizeKinematicsRecording() {
  if (!isKinRecording) return;
  isKinRecording = false;
  isKinStopPending = false;
  kinStopRequestedAtMs = 0;
  kinStopTargetElapsedMs = 0;
  kinStopTailBatchReceived = false;
  kinStopHardDeadlineMs = 0;

  // Signal ESP32 to stop on-demand MicroSD logging only AFTER the final 3s batch has been captured
  db.ref('tracker/labRecording').set(false).catch(() => {});

  clearInterval(kinRecordTimerInterval);
  clearInterval(kinSamplingInterval);

  const runManeuverKey = kinRecordingManeuverKey || currentManeuverKey;
  const cfg = KINEMATIC_MANEUVERS[runManeuverKey] || KINEMATIC_MANEUVERS[currentManeuverKey];
  const displayCfg = KINEMATIC_MANEUVERS[currentManeuverKey] || cfg;
  const btnRecord = document.getElementById('btnToggleKinRecord');
  const btnText = document.getElementById('kinRecordBtnText');
  const liveStats = document.getElementById('kinLiveRecordStats');

  if (btnRecord) {
    btnRecord.classList.remove('recording', 'finishing');
    if (!isSharingActive) {
      btnRecord.classList.add('disabled-standby');
    } else {
      btnRecord.classList.add('idle');
    }
  }
  if (btnText) {
    btnText.textContent = isSharingActive
      ? (isMobileUI() ? 'Start' : `Start Recording ${displayCfg.name}`)
      : (isMobileUI() ? 'Start sharing on tracker' : `Standby - Start Sharing First`);
  }
  if (liveStats) liveStats.classList.add('hidden');

  // Fallback if no hardware batch arrived at all (e.g., offline mid-run)
  if (kinCurrentRunSamples.length === 0) {
    recordKinematicsSample(latestTelemSnapshot);
  }

  const durationSec = Math.max(0.1, (Date.now() - kinRecordStartTime) / 1000);

  // Compute summary metrics for this run
  let maxPitch = -Infinity, minPitch = Infinity;
  let maxRoll = -Infinity, minRoll = Infinity;
  let maxAx = -Infinity, minAx = Infinity;
  let maxAy = -Infinity, minAy = Infinity;
  let maxAz = -Infinity, minAz = Infinity;
  let maxSpeed = -Infinity;

  kinCurrentRunSamples.forEach(s => {
    if (s.pitch > maxPitch) maxPitch = s.pitch;
    if (s.pitch < minPitch) minPitch = s.pitch;
    if (s.roll > maxRoll) maxRoll = s.roll;
    if (s.roll < minRoll) minRoll = s.roll;
    if (s.ax > maxAx) maxAx = s.ax;
    if (s.ax < minAx) minAx = s.ax;
    if (s.ay > maxAy) maxAy = s.ay;
    if (s.ay < minAy) minAy = s.ay;
    if (s.az > maxAz) maxAz = s.az;
    if (s.az < minAz) minAz = s.az;
    if (s.speed > maxSpeed) maxSpeed = s.speed;
  });

  const runId = 'kin_run_' + Date.now();
  const nextRunNumber = allocateNextKinematicRunNumber(runManeuverKey);
  const newRun = {
    id: runId,
    runNumber: nextRunNumber,
    maneuver: runManeuverKey,
    maneuverTitle: cfg.name,
    startTime: kinRecordStartTime,
    endTime: Date.now(),
    durationSec: parseFloat(durationSec.toFixed(1)),
    samples: [...kinCurrentRunSamples],
    peakMetric: cfg.getPeakMetric(kinCurrentRunSamples),
    summary: {
      maxPitch: maxPitch > -Infinity ? maxPitch : 0,
      minPitch: minPitch < Infinity ? minPitch : 0,
      maxRoll: maxRoll > -Infinity ? maxRoll : 0,
      minRoll: minRoll < Infinity ? minRoll : 0,
      maxAx: maxAx > -Infinity ? maxAx : 0,
      minAx: minAx < Infinity ? minAx : 0,
      maxAy: maxAy > -Infinity ? maxAy : 0,
      minAy: minAy < Infinity ? minAy : 0,
      maxAz: maxAz > -Infinity ? maxAz : 0,
      minAz: minAz < Infinity ? minAz : 0,
      maxSpeed: maxSpeed > -Infinity ? maxSpeed : 0
    }
  };

  // Prepend new run to history, save to local storage, and sync to Firebase Cloud
  kinRunsHistory.unshift(newRun);
  saveKinematicsRunsToStorage();
  db.ref('kinematics_runs/' + newRun.id).set(newRun).catch(err => {
    console.warn("Cloud sync of kinematic run pending/failed:", err);
  });
  kinCurrentPage = 1; // reset to first page so new run is instantly in view
  renderKinematicsRuns();

  // Directly open the modal table dialog for this newly recorded record!
  openKinRunModal(runId);
}

let knownKinRunIds = new Set();
let hasRenderedKinRunsOnce = false;

function renderKinematicsRuns() {
  const container = document.getElementById('kinRunsList');
  const countBadge = document.getElementById('kinRunsCountBadge');
  const paginationBar = document.getElementById('kinPaginationBar');
  const paginationInfo = document.getElementById('kinPaginationInfo');
  const btnPrev = document.getElementById('btnKinPrevPage');
  const btnNext = document.getElementById('btnKinNextPage');
  if (!container) return;

  // 1. Filter
  let runs = kinRunsFilter === 'all'
    ? [...kinRunsHistory]
    : kinRunsHistory.filter(r => r.maneuver === currentManeuverKey);

  // 2. Sort by Latest or Oldest
  if (kinRunsSortOrder === 'oldest') {
    runs.sort((a, b) => a.startTime - b.startTime);
  } else {
    runs.sort((a, b) => b.startTime - a.startTime);
  }

  const totalRuns = runs.length;
  if (countBadge) {
    countBadge.textContent = `${totalRuns} Run${totalRuns === 1 ? '' : 's'}`;
  }

  if (totalRuns === 0) {
    const curName = KINEMATIC_MANEUVERS[currentManeuverKey]?.name || 'this maneuver';
    const totalRunsInHistory = kinRunsHistory.length;

    if (kinRunsFilter === 'current' && totalRunsInHistory > 0) {
      container.innerHTML = `
        <div class="kin-empty-state">
          <i class="ph ph-waveform" style="font-size: 32px;" aria-hidden="true"></i>
          <h4>No Recorded Runs for ${escapeHtml(curName)} Yet</h4>
          <p>You have <strong>${totalRunsInHistory} run(s)</strong> saved in other maneuver categories. Switch to <strong>All</strong> to view them, or record a new run.</p>
        </div>
      `;
    } else {
      container.innerHTML = `
        <div class="kin-empty-state">
          <i class="ph ph-waveform" style="font-size: 32px;" aria-hidden="true"></i>
          <h4>No Recorded Runs for ${escapeHtml(curName)} Yet</h4>
          <p>Tap Start while the tracker is live to record a maneuver run.</p>
        </div>
      `;
    }
    knownKinRunIds = new Set(kinRunsHistory.map(r => r.id));
    hasRenderedKinRunsOnce = true;
    if (paginationBar) paginationBar.style.display = 'none';
    return;
  }

  // 3. Pagination calculations
  const totalPages = Math.max(1, Math.ceil(totalRuns / kinRunsPerPage));
  if (kinCurrentPage > totalPages) kinCurrentPage = totalPages;
  if (kinCurrentPage < 1) kinCurrentPage = 1;

  const startIdx = (kinCurrentPage - 1) * kinRunsPerPage;
  const pagedRuns = runs.slice(startIdx, startIdx + kinRunsPerPage);

  // Render individual run cards with dedicated "Open Record Table" modal triggers
  container.innerHTML = pagedRuns.map(run => {
    const runNum = getKinematicRunNumber(run);
    const d = new Date(run.startTime);
    const dateFormatted = d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
    const timeFormatted = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });

    return `
      <div class="kin-run-card" id="runCard_${run.id}">
        <!-- Run Card Header -->
        <div class="kin-run-header">
          <div class="kin-run-meta">
            <span class="pill-calc">${escapeHtml(run.maneuverTitle || run.maneuver)} #${runNum}</span>
            <span class="kin-run-time">${dateFormatted} • ${timeFormatted}</span>
            <span class="kin-run-duration">Duration: ${run.durationSec}s</span>
            <span class="kin-run-samples-count">${run.samples.length} samples</span>
          </div>
          <span class="run-peak-badge">${escapeHtml(run.peakMetric)}</span>
        </div>

        <!-- 4-Tile Quick Metric Overview -->
        <div class="kin-run-stat-grid">
          <div class="kin-stat-item">
            <span class="kin-stat-key">Pitch peak / min</span>
            <span class="kin-stat-val">${(run.summary.maxPitch >= 0 ? '+' : '') + run.summary.maxPitch.toFixed(1)}° / ${(run.summary.minPitch >= 0 ? '+' : '') + run.summary.minPitch.toFixed(1)}°</span>
          </div>
          <div class="kin-stat-item">
            <span class="kin-stat-key">Roll peak / min</span>
            <span class="kin-stat-val">${(run.summary.maxRoll >= 0 ? '+' : '') + run.summary.maxRoll.toFixed(1)}° / ${(run.summary.minRoll >= 0 ? '+' : '') + run.summary.minRoll.toFixed(1)}°</span>
          </div>
          <div class="kin-stat-item">
            <span class="kin-stat-key">Ax vert / Az long</span>
            <span class="kin-stat-val">${(run.summary.maxAx >= 0 ? '+' : '') + run.summary.maxAx.toFixed(2)}g / ${(run.summary.minAz >= 0 ? '+' : '') + run.summary.minAz.toFixed(2)}g</span>
          </div>
          <div class="kin-stat-item">
            <span class="kin-stat-key">Peak speed</span>
            <span class="kin-stat-val">${run.summary.maxSpeed.toFixed(1)} km/h</span>
          </div>
        </div>

        <!-- Actions Row: Modal Table Trigger, CSV Export, Delete Authority -->
        <div class="kin-run-actions-row">
          <button class="btn-toggle-table" onclick="openKinRunModal('${run.id}')" title="Open full tabular log dialog">
            <i class="ph ph-table" aria-hidden="true"></i>
            <span>Table (${run.samples.length})</span>
          </button>

          <div class="run-action-btns">
            <button class="btn-run-action" onclick="exportSingleRunCSV('${run.id}')" title="Download CSV for this run">
              <i class="ph ph-download-simple" aria-hidden="true"></i>
              <span>CSV</span>
            </button>
            <button class="btn-run-action danger" onclick="deleteKinematicsRun('${run.id}')" title="Delete this test run">
              <i class="ph ph-trash" aria-hidden="true"></i>
              <span>Delete</span>
            </button>
          </div>
        </div>
      </div>
    `;
  }).join('');

  // Mobile tap-to-expand run rows + Animated List slide-in for newly added runs only
  container.querySelectorAll('.kin-run-card').forEach((cardEl) => {
    const hdr = cardEl.querySelector('.kin-run-header');
    if (hdr) {
      hdr.addEventListener('click', () => {
        if (!isMobileUI()) return;
        cardEl.classList.toggle('is-expanded');
      });
    }
    const runId = cardEl.id.replace('runCard_', '');
    if (hasRenderedKinRunsOnce && !knownKinRunIds.has(runId) && window.ChalokUI) {
      window.ChalokUI.animateNewListRow(cardEl);
    }
  });
  knownKinRunIds = new Set(kinRunsHistory.map(r => r.id));
  hasRenderedKinRunsOnce = true;

  // Update Pagination Controls
  if (paginationBar) {
    paginationBar.style.display = totalRuns > kinRunsPerPage ? 'flex' : 'none';
    if (paginationInfo) {
      paginationInfo.textContent = isMobileUI()
        ? `${kinCurrentPage} / ${totalPages}`
        : `Page ${kinCurrentPage} of ${totalPages} (${totalRuns} runs)`;
    }
    if (btnPrev) btnPrev.disabled = (kinCurrentPage <= 1);
    if (btnNext) btnNext.disabled = (kinCurrentPage >= totalPages);
  }
}

function openKinRunModal(runId) {
  const run = kinRunsHistory.find(r => r.id === runId);
  if (!run) return;

  activeModalRunId = runId;
  const modal = document.getElementById('kinTableModal');
  const subEl = document.getElementById('kinModalSub');
  const titleEl = document.getElementById('kinModalTitle');
  const statBar = document.getElementById('kinModalStatGrid');
  const tbody = document.getElementById('kinModalTableBody');
  const noteEl = document.getElementById('kinModalSampleCountNote');

  const runNum = getKinematicRunNumber(run);
  const d = new Date(run.startTime);
  const dateFormatted = d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  const timeFormatted = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });

  if (subEl) subEl.textContent = `${escapeHtml(run.maneuverTitle || run.maneuver).toUpperCase()} RUN #${runNum} • ${dateFormatted} at ${timeFormatted}`;
  if (titleEl) titleEl.textContent = `${run.maneuverTitle || run.maneuver} Run #${runNum} (${run.durationSec}s)`;
  if (noteEl) noteEl.textContent = `Total samples: ${run.samples.length} rows | Duration: ${run.durationSec}s`;

  if (statBar) {
    statBar.innerHTML = `
      <div class="kin-stat-item">
        <span class="kin-stat-key">Pitch peak / min</span>
        <span class="kin-stat-val">${(run.summary.maxPitch >= 0 ? '+' : '') + run.summary.maxPitch.toFixed(1)}° / ${(run.summary.minPitch >= 0 ? '+' : '') + run.summary.minPitch.toFixed(1)}°</span>
      </div>
      <div class="kin-stat-item">
        <span class="kin-stat-key">Roll peak / min</span>
        <span class="kin-stat-val">${(run.summary.maxRoll >= 0 ? '+' : '') + run.summary.maxRoll.toFixed(1)}° / ${(run.summary.minRoll >= 0 ? '+' : '') + run.summary.minRoll.toFixed(1)}°</span>
      </div>
      <div class="kin-stat-item">
        <span class="kin-stat-key">Ax vert / Az long</span>
        <span class="kin-stat-val">${(run.summary.maxAx >= 0 ? '+' : '') + run.summary.maxAx.toFixed(2)}g / ${(run.summary.minAz >= 0 ? '+' : '') + run.summary.minAz.toFixed(2)}g</span>
      </div>
      <div class="kin-stat-item">
        <span class="kin-stat-key">Peak speed</span>
        <span class="kin-stat-val">${run.summary.maxSpeed.toFixed(1)} km/h</span>
      </div>
    `;
  }

  if (tbody) {
    tbody.innerHTML = run.samples.map(s => `
      <tr>
        <td>${s.num}</td>
        <td>+${s.relTimeSec.toFixed(2)}s</td>
        <td>${escapeHtml(s.timeStr)}</td>
        <td>${(s.ax >= 0 ? '+' : '') + s.ax.toFixed(2)}g</td>
        <td>${(s.ay >= 0 ? '+' : '') + s.ay.toFixed(2)}g</td>
        <td>${(s.az >= 0 ? '+' : '') + s.az.toFixed(2)}g</td>
        <td>${(s.pitch >= 0 ? '+' : '') + s.pitch.toFixed(1)}°</td>
        <td>${(s.roll >= 0 ? '+' : '') + s.roll.toFixed(1)}°</td>
        <td>${s.tilt.toFixed(1)}°</td>
        <td>${s.speed.toFixed(1)} km/h</td>
        <td><span class="tag-pill ${escapeHtml(s.tagCls || 'tag-steady')}">${escapeHtml(s.tagText || 'STEADY')}</span></td>
      </tr>
    `).join('');
  }

  if (modal) {
    modal.classList.remove('hidden');
    if (window.ChalokUI) window.ChalokUI.lockBodyScroll();
  }
}

function closeKinRunModal() {
  const modal = document.getElementById('kinTableModal');
  if (modal) modal.classList.add('hidden');
  activeModalRunId = null;
  if (window.ChalokUI) window.ChalokUI.unlockBodyScrollIfNoneOpen();
}

let kinDeleteBusy = false;
async function deleteKinematicsRun(runId) {
  if (kinDeleteBusy) return;
  kinDeleteBusy = true;
  try {
    const ok = await uiConfirm({
      title: 'Delete run?',
      message: 'Delete this recorded maneuver run permanently?',
      confirmText: 'Delete run',
      danger: true
    });
    if (!ok) return;

    await db.ref('kinematics_runs/' + runId).remove();
    kinRunsHistory = kinRunsHistory.filter(r => r.id !== runId);
    saveKinematicsRunsToStorage();
    if (activeModalRunId === runId) {
      closeKinRunModal();
    }
    renderKinematicsRuns();
    uiNotify('Deleted', 'success');
  } catch (err) {
    uiNotify('Failed to delete run: ' + err.message, 'error');
  } finally {
    kinDeleteBusy = false;
  }
}

function getKinematicRunNumber(run) {
  if (!run) return 1;
  if (typeof run.runNumber === 'number' && run.runNumber > 0) {
    return run.runNumber;
  }
  const sameManeuver = kinRunsHistory
    .filter(r => r && r.maneuver === run.maneuver)
    .sort((a, b) => (a.startTime || 0) - (b.startTime || 0));
  const idx = sameManeuver.findIndex(r => r.id === run.id);
  return idx >= 0 ? idx + 1 : 1;
}

function formatFilenameDateTime(tsMs) {
  const d = new Date(tsMs || Date.now());
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const dd = String(d.getDate()).padStart(2, '0');
  const mon = months[d.getMonth()];
  const yyyy = d.getFullYear();
  const h24 = d.getHours();
  const ampm = h24 >= 12 ? 'PM' : 'AM';
  const h12 = String(h24 % 12 || 12).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  const ms = String(d.getMilliseconds()).padStart(3, '0');
  return `${dd}-${mon}-${yyyy}_${h12}h-${mi}m-${ss}s-${ms}ms_${ampm}`;
}

function exportSingleRunCSV(runId) {
  const run = kinRunsHistory.find(r => r.id === runId);
  if (!run || !run.samples || run.samples.length === 0) {
    uiNotify('No data available to export for this run.', 'error');
    return;
  }

  const csvRows = [];
  csvRows.push(['SerialNo', 'RelTime_Sec', 'Timestamp', 'Ax_Vert_g', 'Ay_Lat_g', 'Az_Long_g', 'Pitch_deg', 'Roll_deg', 'Tilt_deg', 'Speed_kmh', 'Dynamic_State'].join(','));

  run.samples.forEach(s => {
    csvRows.push([
      s.num,
      s.relTimeSec.toFixed(2),
      `"${s.timeStr}"`,
      s.ax.toFixed(2),
      s.ay.toFixed(2),
      s.az.toFixed(2),
      s.pitch.toFixed(1),
      s.roll.toFixed(1),
      s.tilt.toFixed(1),
      s.speed.toFixed(1),
      `"${s.tagText || 'STEADY'}"`
    ].join(','));
  });

  const runNum = getKinematicRunNumber(run);
  const dtStr = formatFilenameDateTime(run.startTime);
  const blob = new Blob([csvRows.join('\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${run.maneuver}_run_#${runNum}_${dtStr}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function exportAllKinematicsCSV() {
  if (kinRunsHistory.length === 0) {
    uiNotify('No recorded runs to export.', 'error');
    return;
  }

  const csvRows = [];
  csvRows.push(['Run_ID', 'Maneuver', 'Run_Date', 'SerialNo', 'RelTime_Sec', 'Timestamp', 'Ax_Vert_g', 'Ay_Lat_g', 'Az_Long_g', 'Pitch_deg', 'Roll_deg', 'Tilt_deg', 'Speed_kmh', 'Dynamic_State'].join(','));

  kinRunsHistory.forEach(run => {
    const dStr = new Date(run.startTime).toISOString();
    run.samples.forEach(s => {
      csvRows.push([
        `"${run.id}"`,
        `"${run.maneuver}"`,
        `"${dStr}"`,
        s.num,
        s.relTimeSec.toFixed(2),
        `"${s.timeStr}"`,
        s.ax.toFixed(2),
        s.ay.toFixed(2),
        s.az.toFixed(2),
        s.pitch.toFixed(1),
        s.roll.toFixed(1),
        s.tilt.toFixed(1),
        s.speed.toFixed(1),
        `"${s.tagText || 'STEADY'}"`
      ].join(','));
    });
  });

  const dtStr = formatFilenameDateTime(Date.now());
  const blob = new Blob([csvRows.join('\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `chalok_all_runs_${kinRunsHistory.length}_${dtStr}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

let kinClearAllBusy = false;
async function clearAllKinematicsRuns() {
  if (kinClearAllBusy) return;
  if (kinRunsHistory.length === 0) {
    uiNotify('No runs to clear.');
    return;
  }
  kinClearAllBusy = true;
  try {
    const ok = await uiConfirm({
      title: 'Clear all runs?',
      message: 'Permanently delete all recorded kinematic test runs? This cannot be undone.',
      confirmText: 'Clear all runs',
      danger: true
    });
    if (!ok) return;

    await db.ref('kinematics_runs').remove();
    kinRunsHistory = [];
    closeKinRunModal();
    saveKinematicsRunsToStorage();
    kinCurrentPage = 1;
    renderKinematicsRuns();
    uiNotify('Deleted', 'success');
  } catch (err) {
    uiNotify('Failed to clear runs: ' + err.message, 'error');
  } finally {
    kinClearAllBusy = false;
  }
}

// Expose action handlers on window for HTML onclick compatibility
window.openKinRunModal = openKinRunModal;
window.closeKinRunModal = closeKinRunModal;
window.exportSingleRunCSV = exportSingleRunCSV;
window.deleteKinematicsRun = deleteKinematicsRun;

function setupKinematicsEventListeners() {
  // Maneuver pill clicks on desktop
  document.querySelectorAll('.kin-cat-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const m = btn.getAttribute('data-maneuver');
      selectKinematicsManeuver(m);
    });
  });

  // Maneuver dropdown change on mobile
  const mobileSelect = document.getElementById('kinMobileSelect');
  if (mobileSelect) {
    mobileSelect.addEventListener('change', (e) => {
      selectKinematicsManeuver(e.target.value);
    });
  }

  // Toggle record button
  const btnToggleRecord = document.getElementById('btnToggleKinRecord');
  if (btnToggleRecord) {
    btnToggleRecord.addEventListener('click', () => {
      if (isKinRecording) {
        stopKinematicsRecording();
      } else {
        startKinematicsRecording();
      }
    });
  }

  // Filter buttons: Current vs All
  const btnFilterCurrent = document.getElementById('btnFilterCurrentManeuver');
  const btnFilterAll = document.getElementById('btnFilterAllManeuvers');

  if (btnFilterCurrent) {
    btnFilterCurrent.addEventListener('click', () => {
      kinRunsFilter = 'current';
      btnFilterCurrent.classList.add('active');
      if (btnFilterAll) btnFilterAll.classList.remove('active');
      try { localStorage.setItem('chalok_kin_filter', 'current'); } catch (e) {}
      kinCurrentPage = 1;
      renderKinematicsRuns();
    });
  }

  if (btnFilterAll) {
    btnFilterAll.addEventListener('click', () => {
      kinRunsFilter = 'all';
      btnFilterAll.classList.add('active');
      if (btnFilterCurrent) btnFilterCurrent.classList.remove('active');
      try { localStorage.setItem('chalok_kin_filter', 'all'); } catch (e) {}
      kinCurrentPage = 1;
      renderKinematicsRuns();
    });
  }

  // Sorting filter dropdown: Latest vs Oldest
  const sortSelect = document.getElementById('kinSortSelect');
  if (sortSelect) {
    sortSelect.addEventListener('change', (e) => {
      kinRunsSortOrder = e.target.value;
      kinCurrentPage = 1;
      renderKinematicsRuns();
    });
  }

  // Pagination buttons: Previous & Next
  const btnPrev = document.getElementById('btnKinPrevPage');
  const btnNext = document.getElementById('btnKinNextPage');

  if (btnPrev) {
    btnPrev.addEventListener('click', () => {
      if (kinCurrentPage > 1) {
        kinCurrentPage--;
        renderKinematicsRuns();
      }
    });
  }

  if (btnNext) {
    btnNext.addEventListener('click', () => {
      kinCurrentPage++;
      renderKinematicsRuns();
    });
  }

  // Modal Table close handlers
  const btnCloseModal = document.getElementById('btnCloseKinTableModal');
  const btnDismissModal = document.getElementById('btnDismissKinTableModal');
  const modalBackdrop = document.getElementById('kinTableModalBackdrop');
  const btnModalExportCSV = document.getElementById('btnModalExportCSV');

  if (btnCloseModal) btnCloseModal.addEventListener('click', closeKinRunModal);
  if (btnDismissModal) btnDismissModal.addEventListener('click', closeKinRunModal);
  if (modalBackdrop) modalBackdrop.addEventListener('click', closeKinRunModal);

  if (btnModalExportCSV) {
    btnModalExportCSV.addEventListener('click', () => {
      if (activeModalRunId) exportSingleRunCSV(activeModalRunId);
    });
  }

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && activeModalRunId) {
      closeKinRunModal();
    }
  });

  // Global action buttons: Export all & Clear all
  const btnExportAll = document.getElementById('btnExportAllKinematics');
  const btnClearAll = document.getElementById('btnClearAllKinematics');

  if (btnExportAll) {
    btnExportAll.addEventListener('click', exportAllKinematicsCSV);
  }
  if (btnClearAll) {
    btnClearAll.addEventListener('click', clearAllKinematicsRuns);
  }
}

function initKinematicsLab() {
  loadKinematicsRunsFromStorage();
  syncKinematicsWithFirebase();

  let savedManeuver = 'speed_breaker';
  let savedFilter = 'current';
  try {
    savedManeuver = localStorage.getItem('chalok_kin_active_maneuver') || 'speed_breaker';
    savedFilter = localStorage.getItem('chalok_kin_filter') || 'current';
  } catch (e) {}

  kinRunsFilter = savedFilter;
  const btnFilterCurrent = document.getElementById('btnFilterCurrentManeuver');
  const btnFilterAll = document.getElementById('btnFilterAllManeuvers');
  if (btnFilterCurrent && btnFilterAll) {
    btnFilterCurrent.classList.toggle('active', kinRunsFilter === 'current');
    btnFilterAll.classList.toggle('active', kinRunsFilter === 'all');
  }

  selectKinematicsManeuver(savedManeuver);
  setupKinematicsEventListeners();
  updateKinematicsStandbyStatus();
  renderKinematicsRuns();
}

// =============================================================================
// APP INITIALIZATION
// =============================================================================
document.addEventListener('DOMContentLoaded', () => {
  initMainMap();
  setupFirebaseListeners();
  setupModeSwitcher();
  setupAdminFareConfig();
  setupRideDispatchFlow();
  setupAdminRecordingControls();
  setupClearHistoryButton();
  setupTripsPaginationControls();
  setupTripsToolbar();
  setupTripModalClose();
  setupNavigation();
  initKinematicsLab();
});