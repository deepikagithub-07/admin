// probe.js — updated: removes vibration, locates user, draws polyline, navigate uses user -> probe
function getQueryParam(name) { return new URLSearchParams(window.location.search).get(name); }
const ESP32_A_BASE = "http://192.168.4.1"; // change if needed

// UI cache
let el = {};
function setText(id, txt) { const d = el[id]; if (!d) return; d.textContent = (txt === null || txt === undefined) ? '—' : String(txt); }

// Probe state
const probeState = { id: null, status: "not-detected", lastUpdate: null, server_ts: 0, lat: null, lng: null };

// Leaflet
let map = null, probeMarker = null, userMarker = null, routePolyline = null;

function initMapIfNeeded() {
  if (map) return;
  const container = document.getElementById('mapFrameContainer');
  if (!container) return;
  map = L.map('mapFrameContainer', { zoomControl: true }).setView([11.34, 77.72], 13);
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; OpenStreetMap' }).addTo(map);
  probeMarker = L.marker([0,0], { opacity: 0 }).addTo(map).bindPopup('Probe');
  userMarker = L.marker([0,0], { opacity: 0 }).addTo(map).bindPopup('You (demo)');
  routePolyline = L.polyline([], { weight: 4, dashArray: '6 6' }).addTo(map);
}

function fitMapToMarkers() {
  const pts = [];
  if (probeMarker && probeMarker.getLatLng && probeMarker.getLatLng().lat !== 0) pts.push(probeMarker.getLatLng());
  if (userMarker && userMarker.getLatLng && userMarker.getLatLng().lat !== 0) pts.push(userMarker.getLatLng());
  if (pts.length === 0) return;
  if (pts.length === 1) { map.setView(pts[0], 15); routePolyline.setLatLngs([]); return; }
  const bounds = L.latLngBounds(pts);
  map.fitBounds(bounds.pad(0.25));
  routePolyline.setLatLngs([pts[0], pts[1]]);
}

function setProbeCoords(lat, lng) {
  if (!lat || !lng) return;
  initMapIfNeeded();
  probeMarker.setLatLng([lat, lng]).setOpacity(1).bindPopup(`Probe @ ${Number(lat).toFixed(6)}, ${Number(lng).toFixed(6)}`);
  fitMapToMarkers();
}

function setUserCoords(lat, lng) {
  if (!lat || !lng) return;
  initMapIfNeeded();
  userMarker.setLatLng([lat, lng]).setOpacity(1).bindPopup(`You @ ${Number(lat).toFixed(6)}, ${Number(lng).toFixed(6)}`);
  fitMapToMarkers();
}

// Attempt to get browser's location and set user marker
function tryGetUserLocation(showAlertOnFail = false) {
  if (!navigator.geolocation) {
    if (showAlertOnFail) alert('Geolocation not supported by this browser.');
    return;
  }
  navigator.geolocation.getCurrentPosition((pos) => {
    setUserCoords(pos.coords.latitude, pos.coords.longitude);
    // after locating, update navigate button availability (renderProbeDetail handles text)
    renderProbeDetail();
  }, (err) => {
    console.warn('User location denied or failed:', err);
    if (showAlertOnFail) alert('Failed to get your location. Make sure you allowed location access.');
  }, { enableHighAccuracy: false, timeout: 7000 });
}

// Render UI
function renderProbeDetail() {
  setText('probeId', probeState.id ? `P0${probeState.id}` : '—');
  setText('probeIdBadge', probeState.id ? `ID • P0${probeState.id}` : 'ID • —');

  const badge = el.probeStatusBadge;
  if (badge) {
    badge.className = 'status-badge ' + (probeState.status === 'detected' ? 'status-alert' : (probeState.status === 'safe' ? 'status-safe' : 'status-idle'));
    badge.textContent = (probeState.status === 'detected') ? 'Activated' : (probeState.status === 'safe' ? 'Safe' : 'Not Detected');
  }
  setText('detectedText', (probeState.status === 'detected') ? 'Detected' : (probeState.status === 'safe' ? 'Safe' : 'Not Detected'));
  setText('lastUpdateInfo', probeState.lastUpdate ? `Last update: ${new Date(probeState.lastUpdate).toLocaleString()}` : 'Last update: waiting for signal…');

  setText('latVal', probeState.lat ? Number(probeState.lat).toFixed(6) : '—');
  setText('lngVal', probeState.lng ? Number(probeState.lng).toFixed(6) : '—');

  // enable/disable navigate button visually
  const navBtn = document.getElementById('navigateBtn');
  if (navBtn) {
    navBtn.disabled = !(probeState.lat && probeState.lng && userMarker && userMarker.getLatLng && userMarker.getLatLng().lat !== 0);
  }
}

// Update status and coords (used both for incoming broadcasts and server polling)
function updateProbeDetailStatus(status, coords, server_ts) {
  probeState.status = status === 'detected' ? 'detected' : (status === 'safe' ? 'safe' : 'not-detected');

  if (server_ts && Number(server_ts) > (probeState.server_ts || 0)) {
    probeState.server_ts = Number(server_ts);
    probeState.lastUpdate = Date.now();
  } else if (!probeState.lastUpdate) {
    probeState.lastUpdate = Date.now();
  }

  if (coords && coords.lat && coords.lng) {
    probeState.lat = Number(coords.lat);
    probeState.lng = Number(coords.lng);
    setProbeCoords(probeState.lat, probeState.lng);
  }
  renderProbeDetail();
}

// Incoming messages
function handleIncomingEvent(payload) {
  if (!payload || payload.type !== 'probe-event') return;
  const target = Number(payload.probe);
  if (Number.isNaN(target) || target !== probeState.id) return;
  const coords = (payload.lat && payload.lng) ? { lat: Number(payload.lat), lng: Number(payload.lng) } : null;
  updateProbeDetailStatus(payload.status || 'detected', coords, payload.ts || Date.now());
}

// BroadcastChannel
if ('BroadcastChannel' in window) {
  const bc = new BroadcastChannel('probe-channel');
  bc.addEventListener('message', (ev) => { try { handleIncomingEvent(ev.data); } catch (e) { console.warn(e); } });
}
// postMessage fallback
window.addEventListener('message', (ev) => {
  if (ev.origin !== window.location.origin) return;
  try { handleIncomingEvent(ev.data); } catch (e) {}
});
// storage fallback
window.addEventListener('storage', (ev) => {
  if (ev.key !== 'probe_event') return;
  try { const payload = JSON.parse(ev.newValue || ev.oldValue || '{}'); handleIncomingEvent(payload); } catch (e) {}
});

// Server polling fallback
async function refreshFromServer() {
  try {
    const res = await fetch(`${ESP32_A_BASE}/getStatus`);
    if (!res.ok) throw new Error('no status');
    const j = await res.json();
    const pid = probeState.id;
    const serverStatus = pid === 1 ? j.probe1 : j.probe2;
    if (serverStatus) {
      const server_ts = pid === 1 ? j.probe1_ts : j.probe2_ts;
      const lat = pid === 1 ? j.probe1_lat : j.probe2_lat;
      const lng = pid === 1 ? j.probe1_lng : j.probe2_lng;
      const coords = (lat && lng) ? { lat: Number(lat), lng: Number(lng) } : null;
      updateProbeDetailStatus(serverStatus, coords, server_ts);
    }
  } catch (e) { console.warn('refresh failed', e); }
}

// Trigger buzzer (same as before)
async function triggerBuzzerAndMark() {
  const triggerBtn = el.buzzerBtn;
  if (!triggerBtn) return;
  triggerBtn.disabled = true;
  const originalText = triggerBtn.textContent;
  triggerBtn.textContent = 'Triggering...';

  const path = (probeState.id === 1) ? '/buzzA' : '/buzzB';
  try {
    const controller = new AbortController();
    const id = setTimeout(()=>controller.abort(), 10000);
    const res = await fetch(`${ESP32_A_BASE}${path}`, { method:'GET', signal: controller.signal });
    clearTimeout(id);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    updateProbeDetailStatus('detected', null, Date.now());
    alert(`Probe ${probeState.id} triggered (buzzer).`);
  } catch (err) { alert('Failed to trigger: ' + (err.message || err)); }
  finally { triggerBtn.disabled = false; triggerBtn.textContent = originalText; }
}

// Navigation: open Google Maps directions using user's marker as origin
function handleNavigateClick() {
  if (!probeState.lat || !probeState.lng) {
    alert('No coordinates available yet. Admin can broadcast them.');
    return;
  }
  if (!userMarker || !userMarker.getLatLng || userMarker.getLatLng().lat === 0) {
    // try to get user location immediately if not available
    tryGetUserLocation(true);
    alert('Trying to get your location. After allowing, press Navigate again.');
    return;
  }
  const u = userMarker.getLatLng();
  const origin = `${u.lat},${u.lng}`;
  const destination = `${probeState.lat},${probeState.lng}`;
  const url = `https://www.google.com/maps/dir/?api=1&origin=${origin}&destination=${destination}&travelmode=walking`;
  window.open(url, '_blank');
}

// Init
let refreshTimer = null;
document.addEventListener('DOMContentLoaded', () => {
  // cache elements
  el.probeStatusBadge = document.getElementById('probeStatusBadge');
  el.probeId = document.getElementById('probeId');
  el.probeIdBadge = document.getElementById('probeIdBadge');
  el.detectedText = document.getElementById('detectedText');
  el.lastUpdateInfo = document.getElementById('lastUpdateInfo') || null;
  el.latVal = document.getElementById('latVal');
  el.lngVal = document.getElementById('lngVal');
  el.locationName = document.getElementById('locationName');
  el.locAccuracy = document.getElementById('locAccuracy');
  el.buzzerBtn = document.getElementById('buzzerBtn');

  const idParam = getQueryParam('id');
  const id = idParam ? Number(idParam) : NaN;
  if (!id || Number.isNaN(id)) {
    alert('No valid probe ID provided in URL. Redirecting to dashboard.');
    window.location.href = 'index.html';
    return;
  }
  probeState.id = id;

  renderProbeDetail();
  initMapIfNeeded();
  tryGetUserLocation(); // obtain user location on load

  // wire buttons
  document.getElementById('backToDashboard').addEventListener('click', ()=>{ window.location.href = 'index.html'; });
  document.getElementById('navigateBtn').addEventListener('click', handleNavigateClick);
  document.getElementById('locateBtn').addEventListener('click', ()=> tryGetUserLocation(true));
  if (el.buzzerBtn) el.buzzerBtn.addEventListener('click', triggerBuzzerAndMark);

  // server fallback polling
  refreshFromServer();
  refreshTimer = setInterval(refreshFromServer, 1000);
});
