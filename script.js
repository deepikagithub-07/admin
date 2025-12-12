// script.js (Dashboard) — Updated: Trigger now rings buzzer+LED, sets override, broadcasts event
const ESP32_A_BASE = "http://192.168.4.1"; // change if needed
const SAMPLE_COORDS = { lat: 11.3412, lng: 77.7276 }; // used for demo broadcasts when dashboard has no coords
const DEFAULT_TIMEOUT_MS = 10000;

let probes = [
  { id: 1, name: "Probe 1", status: "not-detected", lastUpdate: null, server_ts: 0 },
  { id: 2, name: "Probe 2", status: "not-detected", lastUpdate: null, server_ts: 0 }
];

// ---------- small util ----------
function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, (m) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[m]
  );
}
function formatTimestamp(ms) {
  if (!ms) return "No signal yet";
  try { return new Date(ms).toLocaleString(); } catch (e) { return "No signal yet"; }
}

// fetch helper with timeout and best-effort JSON/text parsing
async function fetchWithTimeout(url, opts = {}, timeout = DEFAULT_TIMEOUT_MS) {
  const controller = new AbortController();
  const id = setTimeout(() => controller.abort(), timeout);
  try {
    const res = await fetch(url, Object.assign({}, opts, { signal: controller.signal }));
    clearTimeout(id);
    if (!res.ok) {
      const text = await res.text().catch(()=>'');
      throw new Error(`HTTP ${res.status} ${text}`);
    }
    const ctype = res.headers.get?.('content-type') || '';
    if (ctype.includes('application/json')) return await res.json().catch(()=>undefined);
    return await res.text().catch(()=>undefined);
  } catch (err) {
    clearTimeout(id);
    throw err;
  }
}

// ---------- Broadcast (BroadcastChannel -> postMessage -> localStorage) ----------
function broadcastPayload(payload) {
  // Try BroadcastChannel
  try {
    if ('BroadcastChannel' in window) {
      const bc = new BroadcastChannel('probe-channel');
      bc.postMessage(payload);
      bc.close();
      return;
    }
  } catch (e) {
    console.warn('BroadcastChannel failed', e);
  }

  // Try posting to a named window (if opened)
  try {
    const win = window.open('', `probe${payload.probe}`);
    if (win && !win.closed) {
      win.postMessage(payload, window.location.origin);
      return;
    }
  } catch (e) {
    // ignore
  }

  // Final fallback: localStorage event
  try {
    localStorage.setItem('probe_event', JSON.stringify(payload));
    localStorage.removeItem('probe_event');
  } catch (e) {
    console.warn('localStorage fallback failed', e);
  }
}

// ---------- Rendering ----------
function renderProbes() {
  const grid = document.getElementById("probeGrid");
  if (!grid) return;
  grid.innerHTML = "";

  probes.forEach((probe) => {
    const card = document.createElement("article");
    card.className = "probe-card";
    card.dataset.probeId = probe.id;

    const statusClass =
      probe.status === "detected"
        ? "status-alert"
        : probe.status === "safe"
        ? "status-safe"
        : "status-idle";

    const statusText =
      probe.status === "detected"
        ? "Activated"
        : probe.status === "safe"
        ? "Safe"
        : "Not Detected";

    const lastUpdateText = probe.lastUpdate ? `Last update: ${formatTimestamp(probe.lastUpdate)}` : "Last update: No signal yet";

    card.innerHTML = `
      <div class="probe-header">
        <h2 class="probe-name">${escapeHtml(probe.name)}</h2>
        <span class="probe-id">ID #${probe.id}</span>
      </div>

      <div class="probe-meta">
        <span class="meta-label">Geophone Status</span>
        <span class="status-badge ${statusClass}">
          <span class="status-dot"></span>
          <span>${statusText}</span>
        </span>
      </div>

      <div class="probe-meta">
        <span class="last-update">${lastUpdateText}</span>
      </div>

      <div style="margin-top:10px; display:flex; gap:8px; justify-content:flex-end;">
        <button class="btn btn-secondary trigger-btn" data-probe="${probe.id}">Trigger</button>
        <button class="btn btn-primary open-btn" data-probe="${probe.id}">Open</button>
      </div>
    `;

    // click on card => open detail
    card.addEventListener("click", (ev) => {
      if (ev.target.closest(".trigger-btn") || ev.target.closest(".open-btn")) return;
      window.location.href = `probe.html?id=${probe.id}`;
    });

    // Trigger button
    const triggerBtn = card.querySelector(".trigger-btn");
    triggerBtn.addEventListener("click", async (ev) => {
      ev.stopPropagation();
      triggerBtn.disabled = true;
      const originalText = triggerBtn.textContent;
      triggerBtn.textContent = "Triggering...";
      try {
        await triggerProbeBuzzer(probe.id);
        // after successful trigger attempt update UI + broadcast
        setLocalStatus(probe.id, "detected");
        // create payload and broadcast (include SAMPLE_COORDS so probe page can show marker)
        const payload = {
          type: 'probe-event',
          probe: probe.id,
          id: `P0${probe.id}`,
          status: 'detected',
          lat: SAMPLE_COORDS.lat,
          lng: SAMPLE_COORDS.lng,
          ts: Date.now()
        };
        broadcastPayload(payload);
      } catch (err) {
        console.error("Trigger failed:", err);
        alert("Trigger failed: " + (err.message || err));
      } finally {
        triggerBtn.disabled = false;
        triggerBtn.textContent = originalText;
      }
    });

    // Open detail page button
    const openBtn = card.querySelector(".open-btn");
    openBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      window.location.href = `probe.html?id=${probe.id}`;
    });

    grid.appendChild(card);
  });
}

// ---------- Local UI helpers ----------
function setLocalStatus(probeId, status) {
  const p = probes.find(x => x.id === probeId);
  if (!p) return;
  p.status = status === "detected" ? "detected" : "not-detected";
  p.lastUpdate = Date.now();
  renderProbes();
}

// ---------- Trigger HTTP calls (buzzer + set override) ----------
// Trigger buzzer and also set fakeStatus override on ESP32-A (best-effort)
async function triggerProbeBuzzer(probeId) {
  const buzzPath = probeId === 1 ? "/buzzA" : "/buzzB";
  const fakeQs = `?probe=${probeId}&status=detected`;
  const buzzUrl = `${ESP32_A_BASE}${buzzPath}`;
  const fakeUrl = `${ESP32_A_BASE}/fakeStatus${fakeQs}`;

  // Try buzzer first (so device rings immediately)
  try {
    await fetchWithTimeout(buzzUrl, { method: 'GET' }, DEFAULT_TIMEOUT_MS);
  } catch (e) {
    // warn but continue to attempt fakeStatus and broadcast
    console.warn('Buzzer call failed (continuing):', e);
  }

  // Try to set override on ESP32 so /getStatus reflects detected
  try {
    await fetchWithTimeout(fakeUrl, { method: 'GET' }, DEFAULT_TIMEOUT_MS);
  } catch (e) {
    console.warn('fakeStatus call failed:', e);
  }

  // return to caller (we treat this as best-effort; if both fail an exception would have been thrown earlier)
  return true;
}

// ---------- Polling getStatus ----------
async function pollStatus() {
  try {
    const res = await fetch(`${ESP32_A_BASE}/getStatus`);
    if (!res.ok) throw new Error(`Status HTTP ${res.status}`);
    const j = await res.json();

    const serverP1 = j.probe1 || "not-detected";
    const serverP2 = j.probe2 || "not-detected";

    // Probe 1
    const p1 = probes[0];
    if (serverP1 !== p1.status) p1.status = serverP1;
    const s1ts = Number(j.probe1_ts) || 0;
    if (s1ts && s1ts > (p1.server_ts || 0)) { p1.server_ts = s1ts; p1.lastUpdate = Date.now(); }

    // Probe 2
    const p2 = probes[1];
    if (serverP2 !== p2.status) p2.status = serverP2;
    const s2ts = Number(j.probe2_ts) || 0;
    if (s2ts && s2ts > (p2.server_ts || 0)) { p2.server_ts = s2ts; p2.lastUpdate = Date.now(); }

    renderProbes();
  } catch (err) {
    console.warn("pollStatus failed:", err);
  }
}

// ---------- Incoming admin broadcast (update dashboard instantly) ----------
function handleIncomingEvent(payload) {
  if (!payload || payload.type !== 'probe-event') return;
  const pid = Number(payload.probe);
  const p = probes.find(x => x.id === pid);
  if (!p) return;
  p.status = payload.status === 'detected' ? 'detected' : 'not-detected';
  p.lastUpdate = Date.now();
  renderProbes();
}

// BroadcastChannel listener
if ('BroadcastChannel' in window) {
  const bc = new BroadcastChannel('probe-channel');
  bc.addEventListener('message', (ev) => {
    try { handleIncomingEvent(ev.data); } catch (e) { console.warn('BC error', e); }
  });
}

// storage fallback
window.addEventListener('storage', (ev) => {
  if (ev.key !== 'probe_event') return;
  try {
    const payload = JSON.parse(ev.newValue || ev.oldValue || '{}');
    handleIncomingEvent(payload);
  } catch (e) {}
});

// postMessage fallback
window.addEventListener('message', (ev) => {
  if (ev.origin !== window.location.origin) return;
  try { handleIncomingEvent(ev.data); } catch(e) {}
});

// ---------- Init ----------
let pollInterval = null;
document.addEventListener("DOMContentLoaded", () => {
  renderProbes();
  // initial poll
  pollStatus();
  // poll every second to pick up admin overrides quickly
  pollInterval = setInterval(pollStatus, 1000);
  // expose for debug in console
  window._probes = probes;
  window._pollStatus = pollStatus;
});
