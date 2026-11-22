// Drive times from openrouteservice (run by HeiGIT, built on OpenStreetMap
// roads). Plain HTTP only: this file imports nothing that touches the
// database, so tests can require it freely.
//
// Address lookups do NOT use this service: OpenStreetMap has few house numbers
// where the houses are (it found 2 of 40). See utils/geocodeCensus.js.
//
// Configuration (shifttrack-api/.env, never the frontend; the repo is public):
//   TRAVEL_PROVIDER=ors     turns drive times on; anything else leaves them off
//   ORS_API_KEY=...         sent in the Authorization header, never in a URL
//   ORS_BASE_URL=...        optional; tests point it at a local fake server
'use strict';

const DEFAULT_BASE = 'https://api.heigit.org';
const TIMEOUT_MS = 10000;
// Hosted limit: origins x destinations per matrix request.
const MAX_MATRIX_ELEMENTS = 3500;

function config() {
  const key = (process.env.ORS_API_KEY || '').trim();
  return {
    enabled: process.env.TRAVEL_PROVIDER === 'ors' && key !== '',
    key,
    base: (process.env.ORS_BASE_URL || DEFAULT_BASE).replace(/\/+$/, ''),
  };
}

function isEnabled() {
  return config().enabled;
}

async function call(url, options = {}) {
  const { key } = config();
  const res = await fetch(url, {
    ...options,
    headers: { Authorization: key, Accept: 'application/json', ...(options.headers || {}) },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) {
    const err = new Error(`openrouteservice answered HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return res.json();
}

// Split n origins into groups so each request stays under the element limit.
function planChunks(n, max = MAX_MATRIX_ELEMENTS) {
  if (n <= 0) return [];
  const rows = Math.max(1, Math.floor(max / n));
  const chunks = [];
  for (let i = 0; i < n; i += rows) chunks.push([i, Math.min(n, i + rows)]);
  return chunks;
}

const cleanNum = v => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v) : null);

// Driving durations (seconds) and distances (meters) between every pair of
// points. A cell is null when there is no route. Throws on any bad answer, so
// a partial or malformed matrix is never stored.
async function matrix(points) {
  const n = points.length;
  const locations = points.map(p => [p.lng, p.lat]);
  const durations = [], distances = [];
  const chunks = planChunks(n);
  for (const [from, to] of chunks) {
    const body = { locations, metrics: ['duration', 'distance'], units: 'm' };
    const count = to - from;
    if (chunks.length > 1) body.sources = Array.from({ length: count }, (_, k) => String(from + k));
    const json = await call(`${config().base}/openrouteservice/v2/matrix/driving-car`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const d = json && json.durations, m = json && json.distances;
    const rowsOk = rows => Array.isArray(rows) && rows.length === count && rows.every(r => Array.isArray(r) && r.length === n);
    if (!rowsOk(d)) throw new Error('openrouteservice matrix answer had an unexpected shape');
    for (let r = 0; r < count; r++) {
      durations.push(d[r].map(cleanNum));
      distances.push(rowsOk(m) ? m[r].map(cleanNum) : new Array(n).fill(null));
    }
  }
  return { durations, distances };
}

const ATTRIBUTION = 'Drive times © openrouteservice.org by HeiGIT · Map data © OpenStreetMap contributors';

module.exports = { isEnabled, matrix, planChunks, ATTRIBUTION };
