/**
 * eSolat GPS Qibla Card
 * Pure-math worldwide Qibla Map (OpenStreetMap + Satellite) & Spatial AR card
 * for the eSolat GPS integration (https://github.com/zubir2k/homeassistant-esolatgps).
 *
 * Map: Bundled Leaflet 1.9.4 (BSD-2) with OpenStreetMap & optional Esri World Imagery tiles.
 * Math: Spherical great-circle azimuth, Haversine distance & SLERP geodesic path — zero API calls.
 *
 * MIT License
 */

export const QIBLA_CARD_VERSION = "0.4.15";

const BASE = new URL(".", import.meta.url).href.replace(/\/$/, "");
const KAABA_LAT = 21.422487;
const KAABA_LON = 39.826206;
const EARTH_R_M = 6371000;
const EARTH_R_KM = 6371;
const ALIGN_THRESHOLD_DEG = 4;

const toRad = (d) => (d * Math.PI) / 180;
const toDeg = (r) => (r * 180) / Math.PI;

const escapeHtml = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const safeCssSize = (v) => (typeof v === "string" && /^\d+(?:\.\d+)?(?:px|vh|dvh|rem|em|%)$/.test(v.trim()) ? v.trim() : "");

/* ---------- pure offline spherical math ---------- */

export function computeQibla(lat, lon) {
  const phi1 = toRad(lat);
  const phi2 = toRad(KAABA_LAT);
  const dLon = toRad(KAABA_LON - lon);
  const y = Math.sin(dLon);
  const x = Math.cos(phi1) * Math.tan(phi2) - Math.sin(phi1) * Math.cos(dLon);
  const bearing = (toDeg(Math.atan2(y, x)) + 360) % 360;

  const dLat = phi2 - phi1;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(phi1) * Math.cos(phi2) * Math.sin(dLon / 2) ** 2;
  const distKm = Math.round(EARTH_R_KM * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));

  const degInt = Math.floor(bearing);
  const minInt = Math.round((bearing - degInt) * 60);
  const normDeg = minInt === 60 ? (degInt + 1) % 360 : degInt;
  const normMin = minInt === 60 ? 0 : minInt;
  const dms = `${normDeg}° ${String(normMin).padStart(2, "0")}′`;

  const dirs = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];
  const compass = dirs[Math.round(bearing / 22.5) % 16];
  return { bearing, dms, distKm, compass };
}

function shortestDelta(fromDeg, toDegVal) {
  return ((toDegVal - fromDeg + 540) % 360) - 180;
}

function destinationPoint(lat, lon, bearingDeg, distMeters) {
  const ang = distMeters / EARTH_R_M;
  const brng = toRad(bearingDeg);
  const phi1 = toRad(lat);
  const lam1 = toRad(lon);
  const phi2 = Math.asin(Math.sin(phi1) * Math.cos(ang) + Math.cos(phi1) * Math.sin(ang) * Math.cos(brng));
  const lam2 =
    lam1 +
    Math.atan2(
      Math.sin(brng) * Math.sin(ang) * Math.cos(phi1),
      Math.cos(ang) - Math.sin(phi1) * Math.sin(phi2)
    );
  return [toDeg(phi2), ((toDeg(lam2) + 540) % 360) - 180];
}

function geodesicPath(lat1, lon1, lat2, lon2, steps = 80) {
  const p1 = toRad(lat1), l1 = toRad(lon1);
  const p2 = toRad(lat2), l2 = toRad(lon2);
  const v1 = [Math.cos(p1) * Math.cos(l1), Math.cos(p1) * Math.sin(l1), Math.sin(p1)];
  const v2 = [Math.cos(p2) * Math.cos(l2), Math.cos(p2) * Math.sin(l2), Math.sin(p2)];
  const dot = Math.max(-1, Math.min(1, v1[0] * v2[0] + v1[1] * v2[1] + v1[2] * v2[2]));
  const omega = Math.acos(dot);
  if (omega < 1e-6) return [[lat1, lon1], [lat2, lon2]];
  const sinO = Math.sin(omega);
  const pts = [];
  let prevLon = lon1;
  for (let i = 0; i <= steps; i++) {
    const f = i / steps;
    const a = Math.sin((1 - f) * omega) / sinO;
    const b = Math.sin(f * omega) / sinO;
    const x = a * v1[0] + b * v2[0];
    const y = a * v1[1] + b * v2[1];
    const z = a * v1[2] + b * v2[2];
    const lat = toDeg(Math.atan2(z, Math.hypot(x, y)));
    let lon = toDeg(Math.atan2(y, x));
    // Keep longitude continuous across the antimeridian so Leaflet draws one smooth curve
    while (lon - prevLon > 180) lon -= 360;
    while (lon - prevLon < -180) lon += 360;
    prevLon = lon;
    pts.push([lat, lon]);
  }
  return pts;
}

/* ---------- shared eSolat GPS color palettes ---------- */

const SKY = {
  isyak: ["#0b1026", "#1b2350", "#2c2f6b"],
  imsak: ["#0d1330", "#23295e", "#3d3a78"],
  subuh: ["#1d2b5a", "#5b4b8a", "#d98aa0"],
  syuruk: ["#2f5f94", "#d98a45", "#c9733a"],
  isyraq: ["#2f6db5", "#4f8fcf", "#79b2df"],
  dhuha: ["#2563a8", "#3e82c4", "#5c9ed6"],
  zohor: ["#1d4e89", "#2b6cb0", "#4287c7"],
  asar: ["#255f9e", "#c98543", "#b8702f"],
  maghrib: ["#2b1d4f", "#b0436b", "#f28c4b"],
};

const PALETTES = {
  emerald: {
    bg: "linear-gradient(160deg,#0a2e22,#0f3d2e 55%,#123f30)",
    solid: "#0f3d2e",
    deeper: "#08241b",
    accent: "#d4af37",
    accentText: "#0a2e22",
    text: "#f4efe0",
    muted: "rgba(244,239,224,.66)",
    row: "rgba(255,255,255,.07)",
    rowActive: "rgba(212,175,55,.18)",
    border: "rgba(255,255,255,.14)",
  },
  midnight: {
    bg: "linear-gradient(160deg,#0b1430,#13204a 60%,#182a5c)",
    solid: "#13204a",
    deeper: "#091026",
    accent: "#e6c87a",
    accentText: "#0b1430",
    text: "#eef1fb",
    muted: "rgba(238,241,251,.64)",
    row: "rgba(255,255,255,.07)",
    rowActive: "rgba(230,200,122,.18)",
    border: "rgba(255,255,255,.14)",
  },
  turquoise: {
    bg: "linear-gradient(160deg,#06302f,#0b4645 60%,#0f5553)",
    solid: "#0b4645",
    deeper: "#052423",
    accent: "#f0b860",
    accentText: "#06302f",
    text: "#effaf8",
    muted: "rgba(239,250,248,.66)",
    row: "rgba(255,255,255,.08)",
    rowActive: "rgba(240,184,96,.2)",
    border: "rgba(255,255,255,.14)",
  },
  sable: {
    bg: "linear-gradient(160deg,#2a1a10,#3a2516 60%,#45301d)",
    solid: "#3a2516",
    deeper: "#20130b",
    accent: "#f2a93b",
    accentText: "#2a1a10",
    text: "#fbf3e8",
    muted: "rgba(251,243,232,.66)",
    row: "rgba(255,255,255,.07)",
    rowActive: "rgba(242,169,59,.2)",
    border: "rgba(255,255,255,.14)",
  },
  slate: {
    bg: "linear-gradient(160deg,#1e2328,#2a3036 60%,#333a41)",
    solid: "#2a3036",
    deeper: "#161a1e",
    accent: "#e9dca6",
    accentText: "#1e2328",
    text: "#f6f7f8",
    muted: "rgba(246,247,248,.66)",
    row: "rgba(255,255,255,.08)",
    rowActive: "rgba(233,220,166,.2)",
    border: "rgba(255,255,255,.14)",
  },
};

const T = {
  ms: {
    eyebrow: "Garisan kiblat",
    yourLoc: "Lokasi Semasa Anda",
    homeLoc: "Lokasi Rumah",
    gpsLive: "GPS tepat",
    gpsBtn: "GPS",
    gpsWaiting: "Mencari…",
    world: "Laluan",
    local: "Dekat Lokasi",
    ar: "AR",
    map: "Peta",
    backPrayer: "Waktu Solat",
    kaaba: "Kaabah",
    northShort: "U 0°",
    legGreat: "Garisan bulatan agung ke Kaabah",
    legCw: (b) => `Sudut ikut arah jam (${b}°)`,
    legNorth: "Utara benar (0°)",
    aligned: (b) => `Menghadap Kiblat · ${b}°`,
    left: (d) => `Kiri ${d}°`,
    right: (d) => `Kanan ${d}°`,
    osmDark: "Gelap",
    osmLight: "Cerah",
    sat: "Satelit",
    noCoords: "Koordinat GPS tidak tersedia",
    httpsNote: "HTTPS diperlukan untuk kamera & kompas langsung — gunakan gelangsar atau Peta.",
    sensorWait: "Gerakkan telefon dalam bentuk angka 8 untuk menentukur kompas, atau cuba gelangsar.",
    enableSensors: "Aktifkan Kompas & AR",
    camDenied: "Kamera dimatikan — mod kompas ruang aktif.",
    previewLabel: "Pratonton arah",
  },
  en: {
    eyebrow: "Qibla bearing",
    yourLoc: "Your Current Location",
    homeLoc: "Home Location",
    gpsLive: "Exact GPS",
    gpsBtn: "GPS",
    gpsWaiting: "Locating…",
    world: "Path",
    local: "Near Location",
    ar: "AR",
    map: "Map",
    backPrayer: "Prayer Times",
    kaaba: "Kaaba",
    northShort: "N 0°",
    legGreat: "Great-circle line to Kaaba",
    legCw: (b) => `Clockwise angle (${b}°)`,
    legNorth: "True north (0°)",
    aligned: (b) => `Facing Qibla · ${b}°`,
    left: (d) => `Left ${d}°`,
    right: (d) => `Right ${d}°`,
    osmDark: "Dark",
    osmLight: "Light",
    sat: "Satellite",
    noCoords: "GPS coordinates unavailable",
    httpsNote: "HTTPS is required for live camera & compass — use the preview slider or Map.",
    sensorWait: "Move your phone in a figure-8 to calibrate compass, or test with the slider.",
    enableSensors: "Enable Compass & AR",
    camDenied: "Camera off — spatial compass mode active.",
    previewLabel: "Preview heading",
  },
};

/* ---------- bundled Leaflet 1.9.4 loader ---------- */

let leafletPromise;
function loadLeaflet() {
  if (window.L && window.L.map) return Promise.resolve(window.L);
  if (!leafletPromise) {
    leafletPromise = new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = `${BASE}/leaflet.js?v=1.9.4`;
      s.onload = () => resolve(window.L);
      s.onerror = () => reject(new Error("Leaflet failed to load"));
      document.head.appendChild(s);
    });
  }
  return leafletPromise;
}

/* ===================================================================== */

export class EsolatGpsQiblaCard extends HTMLElement {
  static getStubConfig() {
    return {
      type: "custom:esolatgps-qibla-card",
      entity: "auto",
      theme: "emerald",
      language: "ms",
      default_view: "local",
      map_style: "auto",
    };
  }

  static getConfigForm() {
    return {
      schema: [
        { name: "entity", selector: { text: {} } },
        { name: "title", selector: { text: {} } },
        {
          type: "grid",
          name: "",
          schema: [
            {
              name: "theme",
              selector: {
                select: {
                  mode: "dropdown",
                  options: [
                    { value: "emerald", label: "Emerald" },
                    { value: "sky", label: "Sky (matches current prayer period)" },
                    { value: "midnight", label: "Midnight" },
                    { value: "turquoise", label: "Turquoise" },
                    { value: "sable", label: "Sable" },
                    { value: "slate", label: "Slate" },
                    { value: "ha", label: "Follow Home Assistant theme" },
                  ],
                },
              },
            },
            {
              name: "language",
              selector: {
                select: {
                  mode: "dropdown",
                  options: [
                    { value: "ms", label: "Bahasa Melayu" },
                    { value: "en", label: "English" },
                  ],
                },
              },
            },
            {
              name: "default_view",
              selector: {
                select: {
                  mode: "dropdown",
                  options: [
                    { value: "local", label: "Near Location (building alignment)" },
                    { value: "world", label: "Path to Kaaba (great-circle map)" },
                  ],
                },
              },
            },
            {
              name: "map_style",
              selector: {
                select: {
                  mode: "dropdown",
                  options: [
                    { value: "auto", label: "Auto (matches card theme)" },
                    { value: "osm-dark", label: "Dark" },
                    { value: "osm-light", label: "Light" },
                    { value: "satellite", label: "Satellite" },
                  ],
                },
              },
            },
          ],
        },
        { name: "home_when_home", selector: { boolean: {} } },
        { name: "height", selector: { text: {} } },
      ],
      computeLabel: (s) =>
        ({
          entity: "Location entity (auto, person.*, zone.home, or sensor.esolat_*)",
          title: "Title (optional)",
          theme: "Theme",
          language: "Language",
          default_view: "Default map view",
          map_style: "Default map style",
          home_when_home: "Use Home zone when user is home (auto)",
          height: "Fixed height (e.g. 560px, optional)",
        }[s.name] ?? s.name),
    };
  }

  constructor() {
    super();
    this._mapMode = "local";
    this._arOpen = false;
    this._cameraOn = true;
    this._stream = null;
    this._heading = null;
    this._smoothSin = null;
    this._smoothCos = null;
    this._liveSensorActive = false;
    this._wasAligned = false;
    this._gpsOverride = null;
    this._userLayer = null;
    this._map = null;
    this._L = null;
    this._ro = null;
    this._userInteracted = false;
    this._worldBounds = null;
    this._rafId = null;
    this._boundOrientation = (e) => this._onOrientation(e);
    this._boundVisibility = () => {
      if (document.hidden && this._arOpen) this._stopArHardware();
    };
  }

  setConfig(config) {
    if (!config || typeof config !== "object") throw new Error("Invalid configuration");
    const oneOf = (key, allowed) => {
      if (config[key] !== undefined && !allowed.includes(config[key])) {
        throw new Error(`Invalid ${key}: "${config[key]}". Use one of: ${allowed.join(", ")}`);
      }
    };
    oneOf("theme", ["sky", "ha", ...Object.keys(PALETTES)]);
    oneOf("language", ["ms", "en"]);
    oneOf("default_view", ["local", "world"]);
    oneOf("map_style", ["auto", "osm-dark", "osm-light", "satellite"]);

    this._config = {
      entity: "auto",
      theme: "emerald",
      language: "ms",
      default_view: "local",
      map_style: "auto",
      home_when_home: false,
      ...config,
    };
    this._mapMode = this._config.default_view;
    this._userLayer = null;
    if (!this.shadowRoot) this.attachShadow({ mode: "open" });
    this._built = false;
    this._render();
  }

  set hass(hass) {
    const prev = this._hass;
    this._hass = hass;
    if (prev && this._built && this._watchIds) {
      const changed = this._watchIds.some((id) => prev.states[id] !== hass.states[id]);
      const darkChanged = prev.themes?.darkMode !== hass.themes?.darkMode;
      if (!changed && !darkChanged) return;
    }
    this._render();
  }

  connectedCallback() {
    document.addEventListener("visibilitychange", this._boundVisibility);
  }

  disconnectedCallback() {
    document.removeEventListener("visibilitychange", this._boundVisibility);
    this._stopArHardware();
    if (this._ro) {
      this._ro.disconnect();
      this._ro = null;
    }
    if (this._map) {
      this._map.remove();
      this._map = null;
    }
  }

  getCardSize() {
    return 9;
  }

  getGridOptions() {
    return { columns: 12, min_columns: 6, rows: "auto" };
  }

  /* ---------- location & theme helpers ---------- */

  _resolveLocation() {
    const hass = this._hass;
    const cfg = this._config;
    if (!hass) return null;

    const watch = ["zone.home", "sensor.esolat_home", "sensor.esolatnow"];
    let person = null;
    let sensor = null;
    let lat = null;
    let lon = null;
    let isHome = false;
    let place = "";
    let zoneCode = "";
    let sourceLabel = "";

    const ent = cfg.entity && cfg.entity !== "auto" ? cfg.entity : null;

    if (ent && ent.startsWith("person.")) {
      person = hass.states[ent];
      watch.push(ent);
      const slug = ent.split(".")[1];
      sensor = hass.states[`sensor.esolat_${slug}`];
      watch.push(`sensor.esolat_${slug}`);
    } else if (ent && ent.startsWith("sensor.esolat_")) {
      sensor = hass.states[ent];
      watch.push(ent);
      const slug = ent.replace("sensor.esolat_", "");
      if (slug === "home") {
        isHome = true;
      } else {
        person = hass.states[`person.${slug}`];
        watch.push(`person.${slug}`);
      }
    } else if (ent === "zone.home") {
      isHome = true;
      sensor = hass.states["sensor.esolat_home"];
    } else {
      // Auto: find logged-in user's person entity
      const userId = hass.user?.id;
      const userName = hass.user?.name;
      person =
        (this._personId ? hass.states[this._personId] : null) ||
        Object.values(hass.states).find(
          (s) =>
            s.entity_id.startsWith("person.") &&
            (s.attributes.user_id === userId || s.attributes.friendly_name === userName)
        );
      if (person) {
        this._personId = person.entity_id;
        watch.push(person.entity_id);
        const slug = person.entity_id.split(".")[1];
        const pSensor = hass.states[`sensor.esolat_${slug}`];
        watch.push(`sensor.esolat_${slug}`);
        if (cfg.home_when_home && person.state === "home") {
          isHome = true;
          sensor = hass.states["sensor.esolat_home"];
        } else {
          sensor = pSensor || hass.states["sensor.esolat_home"];
        }
      } else {
        isHome = true;
        sensor = hass.states["sensor.esolat_home"];
      }
    }

    this._watchIds = [...new Set(watch)];

    if (this._gpsOverride) {
      lat = this._gpsOverride.lat;
      lon = this._gpsOverride.lon;
    } else if (!isHome && person && Number.isFinite(Number(person.attributes.latitude)) && Number.isFinite(Number(person.attributes.longitude))) {
      lat = Number(person.attributes.latitude);
      lon = Number(person.attributes.longitude);
    } else {
      const homeZone = hass.states["zone.home"];
      if (homeZone && Number.isFinite(Number(homeZone.attributes.latitude)) && Number.isFinite(Number(homeZone.attributes.longitude))) {
        lat = Number(homeZone.attributes.latitude);
        lon = Number(homeZone.attributes.longitude);
        isHome = true;
      } else if (Number.isFinite(Number(hass.config?.latitude)) && Number.isFinite(Number(hass.config?.longitude))) {
        lat = Number(hass.config.latitude);
        lon = Number(hass.config.longitude);
        isHome = true;
      }
    }

    if (lat === null || lon === null) return null;

    if (sensor && !["unknown", "unavailable"].includes(sensor.state)) {
      place = sensor.state;
      zoneCode = sensor.attributes.zone || (sensor.attributes.provider === "Aladhan" ? "Aladhan" : "");
      sourceLabel = sensor.attributes.region ? `${place}` : place;
    } else if (person?.attributes?.friendly_name && !isHome) {
      place = person.attributes.friendly_name;
    } else {
      place = hass.config?.location_name || "";
    }

    return {
      lat,
      lon,
      isHome,
      place: sourceLabel || place,
      zoneCode,
      isLiveGps: Boolean(this._gpsOverride),
      accuracyM: this._gpsOverride?.accuracy ?? null,
    };
  }

  _currentPrayerPeriod() {
    const nowSensor = this._hass?.states["sensor.esolatnow"];
    const arr = nowSensor?.attributes?.array;
    if (arr && typeof arr === "object") {
      const first = Object.values(arr)[0];
      const cur = String(first?.current || "").toLowerCase();
      if (SKY[cur]) return cur;
    }
    return "zohor";
  }

  _themeMeta() {
    const theme = this._config?.theme || "emerald";
    const haDark = Boolean(this._hass?.themes?.darkMode);
    if (theme === "ha") {
      return {
        isDark: haDark,
        solid: haDark ? "#1c2b26" : "#0f3d2e",
        deeper: haDark ? "#111a17" : "#08241b",
        accent: haDark ? "#34d399" : "#0d7c5f",
        accentText: haDark ? "#052e16" : "#ffffff",
        arAccent: haDark ? "#34d399" : "#d4af37",
        vars: `--esg-bg: var(--ha-card-background, var(--card-background-color));
          --esg-text: var(--primary-text-color);
          --esg-muted: var(--secondary-text-color);
          --esg-accent: var(--primary-color);
          --esg-accent-text: #ffffff;
          --esg-row: var(--secondary-background-color);
          --esg-row-active: rgba(var(--rgb-primary-color, 13, 124, 95), .16);
          --esg-border: var(--divider-color, rgba(128,128,128,.22));`,
      };
    }
    if (theme === "sky") {
      const key = this._currentPrayerPeriod();
      const g = SKY[key] || SKY.zohor;
      const day = ["syuruk", "isyraq", "dhuha", "zohor", "asar"].includes(key);
      const accent = day ? "#fff3c4" : "#ffd27a";
      return {
        isDark: true,
        solid: g[0],
        deeper: "#0b1629",
        accent,
        accentText: g[0],
        arAccent: accent,
        vars: `--esg-bg: linear-gradient(170deg, ${g[0]} 0%, ${g[1]} 55%, ${g[2]} 100%);
          --esg-text: #ffffff;
          --esg-muted: rgba(255,255,255,${day ? ".86" : ".72"});
          --esg-accent: ${accent};
          --esg-accent-text: ${g[0]};
          --esg-row: ${day ? "rgba(0,0,0,.16)" : "rgba(255,255,255,.09)"};
          --esg-row-active: rgba(255,255,255,${day ? ".26" : ".2"});
          --esg-border: rgba(255,255,255,.18);`,
      };
    }
    const p = PALETTES[theme] || PALETTES.emerald;
    return {
      isDark: true,
      solid: p.solid,
      deeper: p.deeper,
      accent: p.accent,
      accentText: p.accentText,
      arAccent: p.accent,
      vars: `--esg-bg: ${p.bg};
        --esg-text: ${p.text};
        --esg-muted: ${p.muted};
        --esg-accent: ${p.accent};
        --esg-accent-text: ${p.accentText};
        --esg-row: ${p.row};
        --esg-row-active: ${p.rowActive};
        --esg-border: ${p.border};`,
    };
  }

  _effectiveLayer(tm) {
    if (this._userLayer) return this._userLayer;
    const cfgStyle = this._config?.map_style || "auto";
    if (cfgStyle === "auto") return tm.isDark ? "osm-dark" : "osm-light";
    return cfgStyle;
  }

  /* ---------- DOM build & reactive update ---------- */

  _render() {
    if (!this._config || !this._hass || !this.shadowRoot) return;
    const loc = this._resolveLocation();
    const tm = this._themeMeta();
    const lang = this._config.language === "en" ? "en" : "ms";
    const t = T[lang];

    if (!this._built) {
      this._buildShell(t, tm);
      this._built = true;
    }

    const card = this.shadowRoot.getElementById("qcard");
    if (!card) return;
    card.setAttribute("style", tm.vars);
    const h = safeCssSize(this._config.height);
    if (h) card.style.height = h;

    this._tm = tm;
    this._t = t;
    this._loc = loc;

    const noCoordsEl = this.shadowRoot.getElementById("noCoords");
    const mainBody = this.shadowRoot.getElementById("mainBody");
    if (!loc) {
      noCoordsEl.textContent = t.noCoords;
      noCoordsEl.classList.remove("hidden");
      mainBody.classList.add("hidden");
      return;
    }
    noCoordsEl.classList.add("hidden");
    mainBody.classList.remove("hidden");

    const q = computeQibla(loc.lat, loc.lon);
    this._q = q;
    const bStr = q.bearing.toFixed(1);

    // Header text updates
    const title = this._config.title || (loc.isHome && !loc.isLiveGps ? t.homeLoc : t.yourLoc);
    const zoneSeg = loc.zoneCode ? ` · ${loc.zoneCode}` : "";
    const liveSeg = loc.isLiveGps
      ? ` · <span class="acc">${escapeHtml(loc.accuracyM ? `±${Math.round(loc.accuracyM)}m` : t.gpsLive)}</span>`
      : "";

    this.shadowRoot.getElementById("eyebrow").innerHTML =
      `${escapeHtml(t.eyebrow)}${escapeHtml(zoneSeg)}${liveSeg}`;
    this.shadowRoot.getElementById("title").textContent = title;
    this.shadowRoot.getElementById("bearing").textContent = `${bStr}°`;
    this.shadowRoot.getElementById("dmsDist").textContent = `${q.dms} · ${q.distKm.toLocaleString()} km`;
    this.shadowRoot.getElementById("place").textContent = loc.place || `${loc.lat.toFixed(4)}, ${loc.lon.toFixed(4)}`;

    // Buttons & Legend
    this.shadowRoot.getElementById("btnWorldTxt").textContent = t.world;
    this.shadowRoot.getElementById("btnLocalTxt").textContent = t.local;
    this.shadowRoot.getElementById("btnArTxt").textContent = t.ar;
    this.shadowRoot.getElementById("legGreat").textContent = t.legGreat;
    this.shadowRoot.getElementById("legCw").textContent = t.legCw(bStr);
    this.shadowRoot.getElementById("legNorth").textContent = t.legNorth;

    const backBtn = this.shadowRoot.getElementById("backBtn");
    if (typeof this.onClose === "function") {
      backBtn.classList.remove("hidden");
      this.shadowRoot.getElementById("backBtnTxt").textContent = t.backPrayer;
    } else {
      backBtn.classList.add("hidden");
    }

    // Active map mode buttons
    this.shadowRoot.querySelectorAll(".seg-btn").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.mode === this._mapMode);
    });

    // Layer badge & filter
    const layer = this._effectiveLayer(tm);
    const layerLabel = layer === "satellite" ? t.sat : layer === "osm-dark" ? t.osmDark : t.osmLight;
    this.shadowRoot.getElementById("layerBtn").textContent = `${layerLabel} ▾`;

    // Initialize or redraw Leaflet map (wait for layout + leaflet.css in shadow DOM)
    const locKey = `${loc.lat.toFixed(5)},${loc.lon.toFixed(5)},${this._mapMode},${layer},${tm.accent}`;
    if (!this._map) {
      Promise.all([loadLeaflet(), this._cssReady || Promise.resolve()])
        .then(([L]) => {
          requestAnimationFrame(() => {
            if (!this.isConnected) return;
            this._initMap(L);
            if (!this._map) return;
            this._updateMapLayer(layer);
            this._userInteracted = false;
            this._drawMapOverlay(loc, q, tm, t);
            this._lastMapKey = locKey;
          });
        })
        .catch(() => {});
    } else if (locKey !== this._lastMapKey) {
      this._updateMapLayer(layer);
      this._userInteracted = false;
      this._drawMapOverlay(loc, q, tm, t);
      this._lastMapKey = locKey;
    }

    // Keep AR HUD synced if open
    if (this._arOpen) this._renderArFrame();
  }

  _buildShell(t, tm) {
    this.shadowRoot.innerHTML = `
      <link id="leafletCssLink" rel="stylesheet" href="${BASE}/leaflet.css?v=1.9.4" />
      <style>${this._css()}</style>
      <ha-card id="qcard">
        <div class="bg"></div>
        <div class="wrap">
          <div class="top-row">
            <div class="top-left">
              <button id="backBtn" class="pill-btn hidden" type="button">← <span id="backBtnTxt"></span></button>
              <div id="eyebrow" class="eyebrow"></div>
            </div>
            <button id="gpsBtn" class="pill-btn" type="button" title="Use live phone GPS">
              <svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2">
                <circle cx="12" cy="12" r="3"/><path d="M12 2v3m0 14v3M2 12h3m14 0h3"/>
              </svg>
              <span id="gpsBtnTxt">${escapeHtml(t.gpsBtn)}</span>
            </button>
          </div>

          <div id="noCoords" class="notice hidden"></div>

          <div id="mainBody" class="main-body">
            <div class="hero-row">
              <div id="title" class="title"></div>
              <div id="bearing" class="bearing"></div>
            </div>
            <div class="meta">
              <div id="dmsDist" class="dms"></div>
              <div id="place" class="place"></div>
            </div>

            <div class="ctrl-row">
              <div class="seg" role="tablist">
                <button class="seg-btn" data-mode="world" type="button">
                  <svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/>
                    <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/>
                  </svg>
                  <span id="btnWorldTxt"></span>
                </button>
                <button class="seg-btn" data-mode="local" type="button">
                  <svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/>
                  </svg>
                  <span id="btnLocalTxt"></span>
                </button>
              </div>
              <button id="arBtn" class="ar-launch" type="button">
                <svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2">
                  <path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/>
                  <circle cx="12" cy="13" r="4"/>
                </svg>
                <span id="btnArTxt"></span>
              </button>
            </div>

            <div class="map-box" id="mapBox">
              <div id="map" class="map-el"></div>
              <button id="layerBtn" class="map-layer-btn" type="button"></button>
            </div>

            <div class="legend">
              <span><i class="sw solid"></i><em id="legGreat"></em></span>
              <span><i class="sw dash-acc"></i><em id="legCw"></em></span>
              <span><i class="sw dash-n"></i><em id="legNorth"></em></span>
            </div>
          </div>
        </div>

        <!-- SPATIAL AR OVERLAY (Google Qibla Finder geometry in eSolat GPS Theme!) -->
        <div id="arOverlay" class="ar-overlay hidden">
          <video id="arVideo" class="ar-video" playsinline muted autoplay></video>
          <div id="arSpatialBg" class="ar-spatial-bg"></div>
          <div class="ar-vignette"></div>

          <div class="ar-top">
            <button id="arCloseBtn" class="ar-pill" type="button">← <span id="arBackTxt"></span></button>
            <div class="ar-pill ar-loc-pill">
              <span id="arDot" class="ar-dot"></span>
              <span id="arTopInfo"></span>
            </div>
            <button id="arCamToggle" class="ar-cam-pill" type="button" title="Toggle live camera">
              <span id="arCamCheck">✓</span>
              <span id="arCamCircle" class="ar-cam-circle">
                <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor">
                  <path d="M12 15.2a3.2 3.2 0 1 0 0-6.4 3.2 3.2 0 0 0 0 6.4z"/>
                  <path d="M9 2L7.17 4H4c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V6c0-1.1-.9-2-2-2h-3.17L15 2H9zm3 15c-2.76 0-5-2.24-5-5s2.24-5 5-5 5 2.24 5 5-2.24 5-5 5z"/>
                </svg>
              </span>
            </button>
          </div>

          <!-- 3D Perspective Beam + Isometric Kaaba Pin + Distance Bubble + Center Reticle -->
          <svg id="arSvg" class="ar-svg" viewBox="0 0 370 520" preserveAspectRatio="xMidYMid slice">
            <defs>
              <linearGradient id="beamTheme" x1="0" y1="1" x2="0" y2="0">
                <stop id="bStop0" offset="0%" stop-color="#d4af37" stop-opacity="0.9"/>
                <stop id="bStop1" offset="65%" stop-color="#d4af37" stop-opacity="0.7"/>
                <stop id="bStop2" offset="100%" stop-color="#d4af37" stop-opacity="0.1"/>
              </linearGradient>
              <linearGradient id="beamLocked" x1="0" y1="1" x2="0" y2="0">
                <stop offset="0%" stop-color="#0f766e" stop-opacity="0.95"/>
                <stop offset="55%" stop-color="#10b981" stop-opacity="0.9"/>
                <stop offset="100%" stop-color="#d4af37" stop-opacity="0.25"/>
              </linearGradient>
            </defs>

            <polygon id="arBeam" points="162,520 208,520 189,210 181,210" fill="url(#beamTheme)"/>

            <g id="arPin" transform="translate(185, 152)">
              <path id="arPinBody" d="M0,-62 C32,-62 52,-40 52,-12 C52,20 0,68 0,68 C0,68 -52,20 -52,-12 C-52,-40 -32,-62 0,-62 Z" fill="#0f3d2e" fill-opacity="0.94" stroke="#d4af37" stroke-width="2.2"/>
              <circle id="arPinInner" cx="0" cy="-12" r="34" fill="#08241b" fill-opacity="0.9"/>
              <g transform="translate(0, -12)">
                <polygon points="0,22 -20,11 0,0 20,11" fill="#e5dec9" opacity="0.82"/>
                <polygon points="-16,-9 0,-1 0,18 -16,10" fill="#141417"/>
                <polygon points="16,-9 0,-1 0,18 16,10" fill="#232328"/>
                <polygon points="0,-17 16,-9 0,-1 -16,-9" fill="#a8a29e"/>
                <polygon points="-16,-3.5 0,4.5 0,8 -16,0" fill="#d4af37"/>
                <polygon points="16,-3.5 0,4.5 0,8 16,0" fill="#f3d778"/>
                <polygon points="5.5,8.5 10,6 10,14.5 5.5,17" fill="#f3d778" opacity="0.9"/>
              </g>
            </g>

            <g id="arDistGroup" transform="translate(185, 300)">
              <rect id="arDistRect" x="-44" y="-17" width="88" height="30" rx="9" fill="#0f3d2e" stroke="#d4af37" stroke-width="1.4" opacity="0.95"/>
              <polygon id="arDistTip" points="-6,13 6,13 0,21" fill="#0f3d2e"/>
              <text id="arDistTxt" x="0" y="3" text-anchor="middle" fill="#f4efe0" font-size="13" font-weight="700"></text>
            </g>

            <g transform="translate(185, 278)">
              <circle id="arReticle" cx="0" cy="0" r="28" fill="none" stroke="#d4af37" stroke-width="3"/>
              <circle id="arReticleGlow" cx="0" cy="0" r="35" fill="none" stroke="#10b981" stroke-opacity="0" stroke-width="2"/>
            </g>
          </svg>

          <div id="arAligned" class="ar-aligned hidden">✓ <span id="arAlignedTxt"></span></div>
          <div id="arTurnL" class="ar-turn left hidden"><span class="arr">‹</span><span id="arTurnLTxt"></span></div>
          <div id="arTurnR" class="ar-turn right hidden"><span id="arTurnRTxt"></span><span class="arr">›</span></div>

          <!-- Bottom-Left Mini FOV Radar Compass -->
          <div id="arRadar" class="ar-radar">
            <svg viewBox="0 0 100 100" width="82" height="82">
              <defs>
                <linearGradient id="fovGrad" x1="0" y1="1" x2="0" y2="0">
                  <stop id="fovStop" offset="0%" stop-color="#d4af37" stop-opacity="0.38"/>
                  <stop offset="100%" stop-color="#d4af37" stop-opacity="0.02"/>
                </linearGradient>
              </defs>
              <path d="M50,50 L24,10 A48,48 0 0,1 76,10 Z" fill="url(#fovGrad)"/>
              <g id="radarRot" style="transform-origin:50px 50px;">
                <text x="50" y="18" text-anchor="middle" fill="#f4efe0" font-size="11" font-weight="700">N</text>
                <g id="radarKaaba" style="transform-origin:50px 50px;">
                  <rect x="44" y="14" width="12" height="12" rx="2" fill="#18181b" stroke="#d4af37" stroke-width="1.6"/>
                  <rect x="44" y="17.5" width="12" height="2" fill="#d4af37"/>
                </g>
              </g>
              <circle cx="50" cy="50" r="5.5" fill="#f4efe0"/>
            </svg>
          </div>

          <!-- Graceful notice / fallback heading slider (shown only when live compass unavailable) -->
          <div id="arFallbackBar" class="ar-fallback hidden">
            <div id="arFallbackMsg" class="ar-fb-msg"></div>
            <div class="ar-fb-row">
              <span id="arPreviewLbl"></span>
              <input id="arSimSlider" type="range" min="0" max="359" value="292" />
              <span id="arSimDeg" class="tabular">292°</span>
            </div>
          </div>
        </div>
      </ha-card>
    `;

    // Track when shadow-DOM leaflet.css finishes applying so tiles never measure 0x0
    const cssLink = this.shadowRoot.getElementById("leafletCssLink");
    this._cssReady = cssLink
      ? new Promise((resolve) => {
          if (cssLink.sheet) return resolve();
          const done = () => resolve();
          cssLink.addEventListener("load", done, { once: true });
          cssLink.addEventListener("error", done, { once: true });
          setTimeout(done, 400);
        })
      : Promise.resolve();

    // Bind events
    this.shadowRoot.getElementById("backBtn").addEventListener("click", (e) => {
      e.stopPropagation();
      this._closeAr();
      if (typeof this.onClose === "function") this.onClose();
    });

    this.shadowRoot.querySelectorAll(".seg-btn").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        this._mapMode = btn.dataset.mode;
        this._render();
      });
    });

    this.shadowRoot.getElementById("layerBtn").addEventListener("click", (e) => {
      e.stopPropagation();
      const cur = this._effectiveLayer(this._tm || this._themeMeta());
      const order = ["osm-dark", "osm-light", "satellite"];
      this._userLayer = order[(order.indexOf(cur) + 1) % order.length];
      this._render();
    });

    this.shadowRoot.getElementById("gpsBtn").addEventListener("click", (e) => {
      e.stopPropagation();
      this._requestBrowserGps();
    });

    this.shadowRoot.getElementById("arBtn").addEventListener("click", (e) => {
      e.stopPropagation();
      this._openAr();
    });

    this.shadowRoot.getElementById("arCloseBtn").addEventListener("click", (e) => {
      e.stopPropagation();
      this._closeAr();
    });

    this.shadowRoot.getElementById("arCamToggle").addEventListener("click", (e) => {
      e.stopPropagation();
      this._cameraOn = !this._cameraOn;
      if (this._cameraOn) this._startCamera();
      else this._stopCamera();
      this._renderArFrame();
    });

    this.shadowRoot.getElementById("arSimSlider").addEventListener("input", (e) => {
      this._heading = Number(e.target.value);
      this._renderArFrame();
    });
  }

  /* ---------- browser live GPS snap ---------- */

  _requestBrowserGps() {
    const btnTxt = this.shadowRoot.getElementById("gpsBtnTxt");
    const t = this._t || T.ms;
    if (this._gpsOverride) {
      this._gpsOverride = null;
      btnTxt.textContent = t.gpsBtn;
      this._render();
      return;
    }
    if (!navigator.geolocation) return;
    btnTxt.textContent = t.gpsWaiting;
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        this._gpsOverride = {
          lat: pos.coords.latitude,
          lon: pos.coords.longitude,
          accuracy: pos.coords.accuracy,
        };
        btnTxt.textContent = `±${Math.round(pos.coords.accuracy)}m ✓`;
        this._render();
      },
      () => {
        btnTxt.textContent = t.gpsBtn;
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 15000 }
    );
  }

  /* ---------- Leaflet map ---------- */

  _initMap(L) {
    const el = this.shadowRoot.getElementById("map");
    if (!el || this._map) return;
    this._L = L;
    this._map = L.map(el, { zoomControl: true, attributionControl: true, scrollWheelZoom: false });
    this._map.zoomControl.setPosition("bottomright");
    this._overlayGroup = L.layerGroup().addTo(this._map);

    this._osmTiles = L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      referrerPolicy: "strict-origin-when-cross-origin",
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
    });
    this._satTiles = L.tileLayer(
      "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
      {
        maxZoom: 19,
        attribution: "Tiles &copy; Esri",
      }
    );

    this._map.on("dragstart", () => { this._userInteracted = true; });
    this._map.on("zoomstart", (e) => { if (e && e.originalEvent) this._userInteracted = true; });
    this._map.on("zoomend", () => {
      if (this._mapMode === "local" && this._loc && this._q) {
        this._drawLocalGeometry(this._loc, this._q, this._tm, this._t);
      }
    });

    const syncSize = () => {
      if (!this._map || !el.clientWidth || !el.clientHeight) return;
      this._map._sizeChanged = true;
      this._map.invalidateSize({ pan: false });
      if (!this._userInteracted) this._recenter();
    };

    this._lastW = el.clientWidth;
    this._lastH = el.clientHeight;
    this._ro = new ResizeObserver(() => {
      if (!this._map || !el.clientWidth || !el.clientHeight) return;
      const w = el.clientWidth, h = el.clientHeight;
      if (Math.abs(w - this._lastW) > 2 || Math.abs(h - this._lastH) > 2) {
        this._lastW = w;
        this._lastH = h;
        syncSize();
      }
    });
    this._ro.observe(el);

    setTimeout(syncSize, 150);
    setTimeout(syncSize, 450);
  }

  _recenter() {
    if (!this._map || !this._loc) return;
    if (this._mapMode === "local") {
      this._map.setView([this._loc.lat, this._loc.lon], 18, { animate: false });
    } else if (this._worldBounds) {
      this._map.fitBounds(this._worldBounds, { padding: [44, 44], maxZoom: 6, animate: false });
    }
  }

  _updateMapLayer(layer) {
    if (!this._map) return;
    const isSat = layer === "satellite";
    const isOsmDark = layer === "osm-dark";

    if (isSat) {
      if (this._map.hasLayer(this._osmTiles)) this._map.removeLayer(this._osmTiles);
      if (!this._map.hasLayer(this._satTiles)) this._satTiles.addTo(this._map);
    } else {
      if (this._map.hasLayer(this._satTiles)) this._map.removeLayer(this._satTiles);
      if (!this._map.hasLayer(this._osmTiles)) this._osmTiles.addTo(this._map);
    }

    const box = this.shadowRoot.getElementById("mapBox");
    box.classList.toggle("osm-dark", isOsmDark);
    box.classList.toggle("osm-light", layer === "osm-light");
  }

  _drawMapOverlay(loc, q, tm, t) {
    if (!this._map || !this._L) return;
    this._overlayGroup.clearLayers();
    if (this._mapMode === "local") {
      this._map.setView([loc.lat, loc.lon], 18, { animate: false });
      this._drawLocalGeometry(loc, q, tm, t);
    } else {
      this._drawWorldGeometry(loc, q, tm, t);
    }
  }

  _overlayColors(tm) {
    const layer = this._effectiveLayer(tm);
    const lightBg = layer === "osm-light";
    return {
      ray: lightBg ? (tm.isDark ? "#0d7c5f" : tm.accent) : layer === "satellite" ? "#fbbf24" : tm.accent,
      halo: lightBg ? "rgba(255,255,255,0.85)" : "rgba(0,0,0,0.58)",
      north: lightBg ? "#374151" : "#e2e8f0",
      pinBg: lightBg ? "#ffffff" : tm.solid,
      pillBg: lightBg ? "rgba(255,255,255,0.93)" : "rgba(8,22,18,0.88)",
      pillTxt: lightBg ? "#1f2937" : "#f4efe0",
    };
  }

  _drawLocalGeometry(loc, q, tm, t) {
    if (!this._map || !this._L) return;
    const L = this._L;
    this._overlayGroup.clearLayers();
    const col = this._overlayColors(tm);

    // Scale radius smoothly to current map zoom so the clockwise arc always looks balanced
    const zoom = this._map.getZoom() || 18;
    const mpp = (156543.03392 * Math.cos(toRad(loc.lat))) / Math.pow(2, zoom);
    const arcRadiusM = Math.max(25, Math.min(250000, mpp * 88));
    const rayLengthM = arcRadiusM * 4.5;
    const northLengthM = arcRadiusM * 2.2;

    // 1. True North (0°) dashed line
    const northPt = destinationPoint(loc.lat, loc.lon, 0, northLengthM);
    L.polyline([[loc.lat, loc.lon], northPt], { color: col.halo, weight: 4, dashArray: "6 5", interactive: false }).addTo(this._overlayGroup);
    L.polyline([[loc.lat, loc.lon], northPt], { color: col.north, weight: 1.8, dashArray: "6 5", interactive: false }).addTo(this._overlayGroup);

    // 2. Clockwise dashed angle arc from 0° → q.bearing
    const steps = Math.max(24, Math.ceil(q.bearing / 5));
    const arcPts = [];
    for (let i = 0; i <= steps; i++) {
      const deg = (q.bearing * i) / steps;
      arcPts.push(destinationPoint(loc.lat, loc.lon, deg, arcRadiusM));
    }
    L.polyline(arcPts, { color: col.halo, weight: 4.5, dashArray: "5 4", interactive: false }).addTo(this._overlayGroup);
    L.polyline(arcPts, { color: col.ray, weight: 2.2, dashArray: "5 4", interactive: false }).addTo(this._overlayGroup);

    // 3. Solid great-circle Qibla ray
    const rayPt = destinationPoint(loc.lat, loc.lon, q.bearing, rayLengthM);
    L.polyline([[loc.lat, loc.lon], rayPt], { color: col.halo, weight: 6.5, interactive: false }).addTo(this._overlayGroup);
    L.polyline([[loc.lat, loc.lon], rayPt], { color: col.ray, weight: 3.2, interactive: false }).addTo(this._overlayGroup);

    // 4. User Marker + floating pill label
    const labelText = `${loc.isHome && !loc.isLiveGps ? t.homeLoc : t.yourLoc} · ${q.bearing.toFixed(1)}°`;
    const pinIcon = L.divIcon({
      className: "esg-qibla-pin",
      iconSize: [24, 24],
      iconAnchor: [12, 12],
      html: `<div class="pin-wrap">
        <span class="pin-ring" style="background:${col.ray};"></span>
        <span class="pin-dot" style="background:${col.pinBg};border-color:${col.ray};"><i style="background:${col.ray};"></i></span>
        <span class="pin-pill" style="background:${col.pillBg};color:${col.pillTxt};border-color:${col.ray}66;">${escapeHtml(labelText)}</span>
      </div>`,
    });
    L.marker([loc.lat, loc.lon], { icon: pinIcon, interactive: false }).addTo(this._overlayGroup);
  }

  _drawWorldGeometry(loc, q, tm, t) {
    if (!this._map || !this._L) return;
    const L = this._L;
    this._overlayGroup.clearLayers();
    const col = this._overlayColors(tm);

    const pts = geodesicPath(loc.lat, loc.lon, KAABA_LAT, KAABA_LON, 84);
    const kaabaUnwrapped = pts[pts.length - 1];

    L.polyline(pts, { color: col.halo, weight: 6, interactive: false }).addTo(this._overlayGroup);
    const curve = L.polyline(pts, { color: col.ray, weight: 3, interactive: false }).addTo(this._overlayGroup);

    // Kaaba Marker (matching AR isometric 3D Kaaba icon)
    const kaabaIcon = L.divIcon({
      className: "esg-kaaba-pin",
      iconSize: [34, 34],
      iconAnchor: [17, 17],
      html: `<div class="kaaba-wrap">
        <div class="kaaba-disc" style="background:${tm.solid};border-color:${col.ray};">
          <svg viewBox="-22 -21 44 46" width="22" height="22">
            <polygon points="0,22 -19,11 0,0 19,11" fill="#e5dec9" opacity="0.82"/>
            <polygon points="-15,-8 0,0 0,17 -15,9" fill="#141417"/>
            <polygon points="15,-8 0,0 0,17 15,9" fill="#232328"/>
            <polygon points="0,-16 15,-8 0,0 -15,-8" fill="#a8a29e"/>
            <polygon points="-15,-3 0,4.5 0,7.5 -15,0" fill="#d4af37"/>
            <polygon points="15,-3 0,4.5 0,7.5 15,0" fill="#f3d778"/>
            <polygon points="5,8 9.5,5.8 9.5,13.5 5,15.8" fill="#f3d778" opacity="0.9"/>
          </svg>
        </div>
        <span class="kaaba-tag" style="background:${col.pillBg};color:${col.pillTxt};border-color:${col.ray}66;">${escapeHtml(t.kaaba)}</span>
      </div>`,
    });
    L.marker(kaabaUnwrapped, { icon: kaabaIcon, interactive: false }).addTo(this._overlayGroup);

    // User Marker with U 0° north badge
    const userIcon = L.divIcon({
      className: "esg-qibla-pin",
      iconSize: [24, 24],
      iconAnchor: [12, 12],
      html: `<div class="pin-wrap">
        <span class="north-chip">${escapeHtml(t.northShort)}</span>
        <span class="pin-dot" style="background:${col.pinBg};border-color:${col.ray};"><i style="background:${col.ray};"></i></span>
        <span class="pin-pill" style="background:${col.pillBg};color:${col.pillTxt};border-color:${col.ray}66;">${escapeHtml(t.yourLoc)} · ${q.bearing.toFixed(1)}°</span>
      </div>`,
    });
    L.marker([loc.lat, loc.lon], { icon: userIcon, interactive: false }).addTo(this._overlayGroup);

    this._worldBounds = curve.getBounds();
    this._map.fitBounds(this._worldBounds, { padding: [44, 44], maxZoom: 6, animate: false });
  }

  /* ---------- Spatial AR & Live Compass Engine ---------- */

  async _openAr() {
    this._arOpen = true;
    this._liveSensorActive = false;
    this._wasAligned = false;
    this._smoothSin = null;
    this._smoothCos = null;

    if (this._heading === null && this._q) {
      // Start near Qibla only for fallback preview until real sensor arrives
      this._heading = Math.round((this._q.bearing + 25) % 360);
    }

    const overlay = this.shadowRoot.getElementById("arOverlay");
    overlay.classList.remove("hidden");
    this.shadowRoot.getElementById("arSimSlider").value = String(Math.round(this._heading || 0));

    this._renderArFrame();

    const fbBar = this.shadowRoot.getElementById("arFallbackBar");
    const fbMsg = this.shadowRoot.getElementById("arFallbackMsg");
    const t = this._t || T.ms;

    if (!window.isSecureContext) {
      this._cameraOn = false;
      fbMsg.textContent = t.httpsNote;
      fbBar.classList.remove("hidden");
      this._renderArFrame();
      return;
    }

    // Request iOS 13+ orientation permission directly inside click gesture
    if (typeof DeviceOrientationEvent !== "undefined" && typeof DeviceOrientationEvent.requestPermission === "function") {
      try {
        const res = await DeviceOrientationEvent.requestPermission();
        if (res === "granted") this._attachOrientationListeners();
      } catch (_) {
        // User declined or unsupported
      }
    } else if (typeof DeviceOrientationEvent !== "undefined") {
      this._attachOrientationListeners();
    }

    if (this._cameraOn) {
      this._startCamera();
    }

    // If no live orientation event fires within 1.8s (e.g. desktop PC), expose graceful fallback slider
    clearTimeout(this._sensorCheckTimer);
    this._sensorCheckTimer = setTimeout(() => {
      if (this._arOpen && !this._liveSensorActive) {
        fbMsg.textContent = t.sensorWait;
        fbBar.classList.remove("hidden");
      }
    }, 1800);
  }

  _closeAr() {
    this._arOpen = false;
    clearTimeout(this._sensorCheckTimer);
    this._stopArHardware();
    const overlay = this.shadowRoot?.getElementById("arOverlay");
    if (overlay) overlay.classList.add("hidden");
  }

  _attachOrientationListeners() {
    window.removeEventListener("deviceorientationabsolute", this._boundOrientation, true);
    window.removeEventListener("deviceorientation", this._boundOrientation, true);
    window.addEventListener("deviceorientationabsolute", this._boundOrientation, true);
    window.addEventListener("deviceorientation", this._boundOrientation, true);
  }

  _onOrientation(ev) {
    let rawHeading = null;
    if (typeof ev.webkitCompassHeading === "number" && !Number.isNaN(ev.webkitCompassHeading)) {
      // iOS Safari / WKWebView true-north heading
      rawHeading = ev.webkitCompassHeading;
    } else if (ev.absolute === true && typeof ev.alpha === "number") {
      const screenAngle = (screen.orientation && screen.orientation.angle) || window.orientation || 0;
      rawHeading = (360 - ev.alpha + screenAngle) % 360;
    } else if (typeof ev.alpha === "number" && !this._liveSensorActive) {
      const screenAngle = (screen.orientation && screen.orientation.angle) || window.orientation || 0;
      rawHeading = (360 - ev.alpha + screenAngle) % 360;
    }
    if (rawHeading === null) return;

    this._liveSensorActive = true;
    const fbBar = this.shadowRoot?.getElementById("arFallbackBar");
    if (fbBar) fbBar.classList.add("hidden");

    // Circular low-pass filter for buttery-smooth rotation across 359° ↔ 0°
    const rad = toRad(rawHeading);
    const k = 0.22;
    if (this._smoothSin === null) {
      this._smoothSin = Math.sin(rad);
      this._smoothCos = Math.cos(rad);
    } else {
      this._smoothSin = this._smoothSin * (1 - k) + Math.sin(rad) * k;
      this._smoothCos = this._smoothCos * (1 - k) + Math.cos(rad) * k;
    }
    this._heading = (toDeg(Math.atan2(this._smoothSin, this._smoothCos)) + 360) % 360;

    if (!this._rafId) {
      this._rafId = requestAnimationFrame(() => {
        this._rafId = null;
        if (this._arOpen) this._renderArFrame();
      });
    }
  }

  async _startCamera() {
    if (!navigator.mediaDevices?.getUserMedia || !window.isSecureContext) {
      this._cameraOn = false;
      this._renderArFrame();
      return;
    }
    try {
      this._stopCamera();
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: "environment" } },
        audio: false,
      });
      if (!this._arOpen || !this._cameraOn) {
        stream.getTracks().forEach((tr) => tr.stop());
        return;
      }
      this._stream = stream;
      const vid = this.shadowRoot.getElementById("arVideo");
      vid.srcObject = stream;
      await vid.play().catch(() => {});
      this._renderArFrame();
    } catch (_) {
      // Gracefully fall back to dark spatial compass mode
      this._cameraOn = false;
      this._renderArFrame();
    }
  }

  _stopCamera() {
    if (this._stream) {
      this._stream.getTracks().forEach((tr) => tr.stop());
      this._stream = null;
    }
    const vid = this.shadowRoot?.getElementById("arVideo");
    if (vid) vid.srcObject = null;
  }

  _stopArHardware() {
    this._stopCamera();
    window.removeEventListener("deviceorientationabsolute", this._boundOrientation, true);
    window.removeEventListener("deviceorientation", this._boundOrientation, true);
    if (this._rafId) {
      cancelAnimationFrame(this._rafId);
      this._rafId = null;
    }
  }

  _renderArFrame() {
    if (!this._q || !this._loc || !this.shadowRoot) return;
    const q = this._q;
    const t = this._t || T.ms;
    const tm = this._tm || this._themeMeta();
    const heading = this._heading ?? 0;
    const delta = shortestDelta(heading, q.bearing);
    const absDelta = Math.round(Math.abs(delta));
    const isAligned = Math.abs(delta) <= ALIGN_THRESHOLD_DEG;
    const bStr = q.bearing.toFixed(1);

    if (isAligned && !this._wasAligned && this._liveSensorActive && navigator.vibrate) {
      try { navigator.vibrate(25); } catch (_) {}
    }
    this._wasAligned = isAligned;

    const arAcc = tm.arAccent;
    const root = this.shadowRoot;

    // Back & info labels
    root.getElementById("arBackTxt").textContent = t.map;
    root.getElementById("arTopInfo").textContent = `${bStr}° · ${q.compass}`;
    root.getElementById("arDot").style.background = isAligned ? "#10b981" : arAcc;
    root.getElementById("arDistTxt").textContent = `${q.distKm.toLocaleString()} km`;
    root.getElementById("arPreviewLbl").textContent = t.previewLabel;
    root.getElementById("arSimDeg").textContent = `${Math.round(heading)}°`;

    // Spatial backdrop vs live camera video
    const hasVideo = this._cameraOn && Boolean(this._stream);
    root.getElementById("arVideo").style.opacity = hasVideo ? "1" : "0";
    const spBg = root.getElementById("arSpatialBg");
    spBg.style.opacity = hasVideo ? "0" : "1";
    spBg.style.background = `radial-gradient(circle at 50% 38%, ${tm.solid} 0%, ${tm.deeper} 74%, #050a08 100%)`;

    // Camera toggle pill (eSolat GPS theme palette)
    const camBtn = root.getElementById("arCamToggle");
    camBtn.style.background = hasVideo ? `${tm.solid}cc` : "rgba(0,0,0,0.55)";
    camBtn.style.borderColor = hasVideo ? arAcc : "rgba(255,255,255,0.22)";
    root.getElementById("arCamCheck").textContent = hasVideo ? "✓" : "✕";
    root.getElementById("arCamCheck").style.color = hasVideo ? arAcc : "rgba(255,255,255,0.6)";
    const camCircle = root.getElementById("arCamCircle");
    camCircle.style.background = hasVideo ? arAcc : "rgba(255,255,255,0.16)";
    camCircle.style.color = hasVideo ? tm.deeper : "#ffffff";

    // Beam stops & 3D perspective geometry
    for (const id of ["bStop0", "bStop1", "bStop2"]) root.getElementById(id).setAttribute("stop-color", arAcc);

    const frac = Math.max(-1.25, Math.min(1.25, delta / 48));
    const targetX = 185 + frac * 175;
    const beamTopX = Math.max(15, Math.min(355, targetX));

    const beam = root.getElementById("arBeam");
    beam.setAttribute("points", `162,520 208,520 ${(beamTopX + 5).toFixed(1)},210 ${(beamTopX - 5).toFixed(1)},210`);
    beam.setAttribute("fill", isAligned ? "url(#beamLocked)" : "url(#beamTheme)");
    beam.setAttribute("opacity", Math.abs(delta) > 72 ? "0.24" : "1");

    // Teardrop Isometric Kaaba Pin
    const pinX = Math.max(-60, Math.min(430, targetX));
    root.getElementById("arPin").setAttribute("transform", `translate(${pinX.toFixed(1)}, 152) scale(${isAligned ? 1.05 : 0.94})`);
    root.getElementById("arPinBody").setAttribute("fill", isAligned ? "#065f46" : tm.solid);
    root.getElementById("arPinBody").setAttribute("stroke", isAligned ? "#34d399" : arAcc);
    root.getElementById("arPinInner").setAttribute("fill", isAligned ? "#042f2e" : tm.deeper);

    // Distance Bubble
    root.getElementById("arDistGroup").setAttribute("transform", `translate(${(185 + (beamTopX - 185) * 0.65).toFixed(1)}, 300)`);
    root.getElementById("arDistRect").setAttribute("fill", isAligned ? "#064e3b" : tm.solid);
    root.getElementById("arDistRect").setAttribute("stroke", isAligned ? "#34d399" : arAcc);
    root.getElementById("arDistTip").setAttribute("fill", isAligned ? "#064e3b" : tm.solid);

    // Reticle Ring
    root.getElementById("arReticle").setAttribute("stroke", isAligned ? "#34d399" : arAcc);
    root.getElementById("arReticleGlow").setAttribute("stroke-opacity", isAligned ? "0.48" : "0");

    // Aligned Banner & Off-screen Turn Arrows
    const alignedEl = root.getElementById("arAligned");
    alignedEl.classList.toggle("hidden", !isAligned);
    root.getElementById("arAlignedTxt").textContent = t.aligned(bStr);

    const turnL = root.getElementById("arTurnL");
    const turnR = root.getElementById("arTurnR");
    turnL.classList.toggle("hidden", !(delta < -36));
    turnR.classList.toggle("hidden", !(delta > 36));
    turnL.style.borderColor = `${arAcc}66`;
    turnR.style.borderColor = `${arAcc}66`;
    root.getElementById("arTurnLTxt").textContent = t.left(absDelta);
    root.getElementById("arTurnRTxt").textContent = t.right(absDelta);

    // Mini FOV Radar
    root.getElementById("arRadar").style.borderColor = `${arAcc}66`;
    root.getElementById("fovStop").setAttribute("stop-color", arAcc);
    root.getElementById("radarRot").style.transform = `rotate(${-heading}deg)`;
    root.getElementById("radarKaaba").style.transform = `rotate(${q.bearing}deg)`;
  }

  _css() {
    return `
      :host { display:block; }
      .hidden { display:none !important; }
      ha-card {
        position:relative; overflow:hidden; color:var(--esg-text); border:none;
        min-height:100%; box-sizing:border-box;
      }
      .bg { position:absolute; inset:0; background:var(--esg-bg); transition:background .6s; }
      .wrap { position:relative; padding:16px; display:flex; flex-direction:column; gap:10px; box-sizing:border-box; }
      .top-row { display:flex; align-items:center; justify-content:space-between; gap:8px; }
      .top-left { display:flex; align-items:center; gap:8px; min-width:0; }
      .eyebrow { font-size:.76rem; color:var(--esg-muted); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
      .eyebrow .acc { color:var(--esg-accent); font-weight:600; }

      .pill-btn {
        display:inline-flex; align-items:center; gap:5px; border:none; cursor:pointer;
        background:var(--esg-row); color:var(--esg-text); border-radius:999px;
        padding:5px 10px; font-size:.75rem; font-weight:600; flex-shrink:0; font-family:inherit;
      }
      .pill-btn:hover { opacity:.88; }
      .ico { width:14px; height:14px; flex-shrink:0; }
      #gpsBtn .ico { color:var(--esg-accent); }

      .main-body { display:flex; flex-direction:column; gap:10px; }
      .hero-row { display:flex; align-items:baseline; justify-content:space-between; gap:10px; }
      .title { font-size:1.12rem; font-weight:600; line-height:1.25; }
      .bearing { font-size:1.75rem; font-weight:700; font-variant-numeric:tabular-nums; line-height:1; color:var(--esg-accent); }
      .meta { margin-top:-4px; display:flex; flex-direction:column; gap:2px; font-size:.78rem; color:var(--esg-muted); }
      .dms { font-weight:600; font-variant-numeric:tabular-nums; }
      .place { white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }

      .ctrl-row { display:flex; align-items:center; gap:8px; }
      .seg {
        flex:1; display:grid; grid-template-columns:1fr 1fr; padding:3px; border-radius:999px;
        background:var(--esg-row); border:1px solid var(--esg-border);
      }
      .seg-btn {
        display:inline-flex; align-items:center; justify-content:center; gap:5px; border:none;
        background:transparent; color:var(--esg-muted); padding:6px 8px; border-radius:999px;
        font-size:.76rem; font-weight:600; cursor:pointer; font-family:inherit; transition:all .2s;
        white-space:nowrap;
      }
      .seg-btn.active { background:var(--esg-accent); color:var(--esg-accent-text); }

      .ar-launch {
        display:inline-flex; align-items:center; gap:5px; padding:8px 13px; border-radius:999px;
        background:var(--esg-row-active); color:var(--esg-accent); border:1px solid var(--esg-accent);
        font-size:.78rem; font-weight:700; cursor:pointer; flex-shrink:0; font-family:inherit;
      }
      .ar-launch:active { transform:scale(.96); }

      .map-box {
        position:relative; height:290px; border-radius:14px; overflow:hidden;
        border:1px solid var(--esg-border); background:rgba(0,0,0,.2);
      }
      .map-el { width:100%; height:100%; z-index:1; }
      .map-box.osm-dark .leaflet-tile-pane {
        filter:invert(100%) hue-rotate(180deg) brightness(92%) contrast(90%) saturate(45%);
      }
      .map-layer-btn {
        position:absolute; top:10px; left:10px; z-index:450; padding:5px 10px; border-radius:9px;
        background:rgba(10,24,20,.86); color:#f4efe0; border:1px solid rgba(255,255,255,.18);
        font-size:.72rem; font-weight:600; cursor:pointer; backdrop-filter:blur(6px); font-family:inherit;
      }
      .map-box.osm-light .map-layer-btn {
        background:rgba(255,255,255,.92); color:#1f2937; border-color:rgba(0,0,0,.14);
      }

      /* Leaflet custom divIcon pins */
      .esg-qibla-pin, .esg-kaaba-pin { background:transparent; border:none; }
      .pin-wrap { position:relative; width:24px; height:24px; display:flex; align-items:center; justify-content:center; }
      .kaaba-wrap { position:relative; width:34px; height:34px; display:flex; align-items:center; justify-content:center; }
      .pin-ring {
        position:absolute; width:24px; height:24px; border-radius:50%; opacity:.28;
        animation:esgPing 2.2s cubic-bezier(0,0,.2,1) infinite;
      }
      @keyframes esgPing { 0% { transform:scale(1); opacity:.4; } 100% { transform:scale(2.3); opacity:0; } }
      .pin-dot {
        position:relative; width:15px; height:15px; flex-shrink:0; box-sizing:border-box; border-radius:50%; border:2.5px solid;
        display:flex; align-items:center; justify-content:center; box-shadow:0 2px 6px rgba(0,0,0,.4);
      }
      .pin-dot i { width:6px; height:6px; border-radius:50%; display:block; }
      .pin-pill, .kaaba-tag {
        position:absolute; top:22px; left:50%; transform:translateX(-50%);
        white-space:nowrap; padding:3px 9px; border-radius:999px; font-size:11px; font-weight:600;
        border:1px solid; box-shadow:0 3px 10px rgba(0,0,0,.28); backdrop-filter:blur(6px);
      }
      .north-chip {
        position:absolute; bottom:24px; left:50%; transform:translateX(-50%);
        white-space:nowrap; padding:1px 6px; border-radius:999px; font-size:10px; font-weight:700;
        background:rgba(0,0,0,.68); color:#f4efe0;
      }
      .kaaba-disc {
        width:34px; height:34px; flex-shrink:0; box-sizing:border-box; border-radius:50%; border:2px solid;
        display:flex; align-items:center; justify-content:center; box-shadow:0 3px 10px rgba(0,0,0,.38);
      }
      .kaaba-tag { top:38px; }

      .legend {
        display:flex; flex-wrap:wrap; gap:6px 14px; font-size:.72rem; color:var(--esg-muted); padding-top:2px;
      }
      .legend span { display:inline-flex; align-items:center; gap:6px; }
      .legend em { font-style:normal; }
      .sw { display:inline-block; width:16px; }
      .sw.solid { height:2.5px; border-radius:2px; background:var(--esg-accent); }
      .sw.dash-acc { border-top:2px dashed var(--esg-accent); }
      .sw.dash-n { border-top:2px dashed var(--esg-muted); }
      .notice { padding:14px; border-radius:12px; background:var(--esg-row); font-size:.85rem; }

      /* Spatial AR Overlay */
      .ar-overlay {
        position:absolute; inset:0; z-index:600; background:#050a08; color:#ffffff;
        overflow:hidden; user-select:none;
      }
      .ar-video {
        position:absolute; inset:0; width:100%; height:100%; object-fit:cover;
        opacity:0; transition:opacity .3s;
      }
      .ar-spatial-bg { position:absolute; inset:0; transition:opacity .3s; }
      .ar-vignette { position:absolute; inset:0; background:rgba(0,0,0,.28); pointer-events:none; }
      .ar-svg { position:absolute; inset:0; width:100%; height:100%; pointer-events:none; z-index:4; }

      .ar-top {
        position:relative; z-index:10; display:flex; align-items:center; justify-content:space-between;
        gap:8px; padding:12px 14px;
      }
      .ar-pill {
        display:inline-flex; align-items:center; gap:6px; padding:6px 11px; border-radius:999px;
        background:rgba(0,0,0,.58); color:#ffffff; border:1px solid rgba(255,255,255,.18);
        font-size:.75rem; font-weight:600; backdrop-filter:blur(8px); cursor:pointer; font-family:inherit;
      }
      .ar-loc-pill { cursor:default; font-variant-numeric:tabular-nums; }
      .ar-dot { width:7px; height:7px; border-radius:50%; }
      .ar-cam-pill {
        display:inline-flex; align-items:center; gap:6px; padding:3px 3px 3px 10px;
        border-radius:999px; border:1px solid; cursor:pointer; backdrop-filter:blur(8px); font-family:inherit;
        font-size:.75rem; font-weight:700;
      }
      .ar-cam-circle {
        width:28px; height:28px; border-radius:50%; display:flex; align-items:center; justify-content:center;
      }

      .ar-aligned {
        position:absolute; top:56px; left:50%; transform:translateX(-50%); z-index:10;
        padding:6px 14px; border-radius:999px; background:rgba(6,95,70,.92); border:1px solid #34d399;
        color:#ffffff; font-size:.76rem; font-weight:700; white-space:nowrap; box-shadow:0 4px 16px rgba(0,0,0,.35);
      }
      .ar-turn {
        position:absolute; top:50%; transform:translateY(-50%); z-index:10;
        display:flex; align-items:center; gap:6px; padding:7px 11px; border-radius:14px;
        background:rgba(0,0,0,.72); border:1px solid; font-size:.76rem; font-weight:700;
        backdrop-filter:blur(8px);
      }
      .ar-turn.left { left:12px; }
      .ar-turn.right { right:12px; }
      .ar-turn .arr { font-size:1.1rem; line-height:1; color:var(--esg-accent); }

      .ar-radar {
        position:absolute; bottom:16px; left:16px; z-index:10; width:82px; height:82px;
        border-radius:50%; background:rgba(0,0,0,.66); border:1px solid; backdrop-filter:blur(8px);
        display:flex; align-items:center; justify-content:center; box-shadow:0 8px 24px rgba(0,0,0,.45);
      }
      .ar-fallback {
        position:absolute; bottom:14px; left:108px; right:14px; z-index:10;
        padding:8px 10px; border-radius:12px; background:rgba(0,0,0,.74); border:1px solid rgba(255,255,255,.16);
        backdrop-filter:blur(8px); font-size:.7rem; display:flex; flex-direction:column; gap:5px;
      }
      .ar-fb-msg { opacity:.86; line-height:1.3; }
      .ar-fb-row { display:flex; align-items:center; gap:8px; }
      .ar-fb-row input { flex:1; accent-color:var(--esg-accent); }
      .tabular { font-variant-numeric:tabular-nums; font-weight:700; }
    `;
  }
}

if (!customElements.get("esolatgps-qibla-card")) {
  customElements.define("esolatgps-qibla-card", EsolatGpsQiblaCard);
  window.customCards = window.customCards || [];
  window.customCards.push({
    type: "esolatgps-qibla-card",
    name: "eSolat GPS Qibla Card",
    description: "Worldwide Qibla map (OpenStreetMap + Satellite) and live AR finder using eSolat GPS coordinates.",
    preview: true,
    documentationURL: "https://github.com/zubir2k/homeassistant-esolatgps",
  });
}
