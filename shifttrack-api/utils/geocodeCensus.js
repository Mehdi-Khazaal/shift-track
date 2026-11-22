// Address -> map point, from the U.S. Census Bureau geocoder: free, no key or
// account, and public-domain data, so results may be stored. Points sit on the
// house's side of the street, placed along the block by house number, which
// is close enough for drive times; the admin can drag the pin for the exact
// spot. Plain HTTP only: no database imports, so tests can require it freely.
//
// Chosen after checking the real houses on 2026-11-21: this found all 40
// (37 directly, 3 only without the saved ZIP code); openrouteservice's address
// search found 2, as OpenStreetMap has few house numbers in that area.
//
//   CENSUS_BASE_URL=...   optional; tests point it at a local fake server
'use strict';

const DEFAULT_BASE = 'https://geocoding.geo.census.gov';
const TIMEOUT_MS = 10000;

function base() {
  return (process.env.CENSUS_BASE_URL || DEFAULT_BASE).replace(/\/+$/, '');
}

// "1600 PENNSYLVANIA AVE NW, WASHINGTON, DC, 20500"
//   -> "1600 Pennsylvania Ave NW, Washington, DC 20500"
const KEEP_UPPER = new Set(['N', 'S', 'E', 'W', 'NE', 'NW', 'SE', 'SW', 'US', 'PO']);
function prettyAddress(s) {
  const parts = String(s || '').split(',').map(p => p.trim()).filter(Boolean);
  let tail = null;
  if (parts.length >= 3 && /^\d{5}(-\d{4})?$/.test(parts[parts.length - 1]) && /^[A-Z]{2}$/.test(parts[parts.length - 2])) {
    const zip = parts.pop(), state = parts.pop();
    tail = `${state} ${zip}`;
  }
  const word = w => (KEEP_UPPER.has(w) ? w : w.charAt(0) + w.slice(1).toLowerCase());
  const out = parts.map(p => p.split(/\s+/).map(word).join(' '));
  if (tail) out.push(tail);
  return out.join(', ');
}

// The address with a trailing ZIP code removed, or null if it has none.
function withoutZip(address) {
  const m = String(address || '').match(/^(.*\S)[\s,]+\d{5}(?:-\d{4})?\s*$/);
  return m ? m[1].replace(/[\s,]+$/, '') : null;
}

function houseNumber(s) {
  const m = String(s || '').match(/^\s*(\d+)/);
  return m ? m[1] : null;
}

function toPlace(match) {
  const c = match && match.coordinates;
  const lng = Number(c && c.x), lat = Number(c && c.y);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  return { lat, lng, label: prettyAddress(match.matchedAddress) };
}

function distanceM(a, b) {
  const R = 6371000, rad = x => x * Math.PI / 180;
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

async function query(address) {
  const u = new URL(`${base()}/geocoder/locations/onelineaddress`);
  u.searchParams.set('address', address);
  u.searchParams.set('benchmark', 'Public_AR_Current');
  u.searchParams.set('format', 'json');
  const res = await fetch(u, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) {
    const err = new Error(`Census geocoder answered HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  const json = await res.json();
  const matches = json && json.result && Array.isArray(json.result.addressMatches) ? json.result.addressMatches : [];
  return matches.map(toPlace).filter(Boolean);
}

// Up to 5 candidates for the admin's Find button. When the saved ZIP code
// stops a match, the lookup is tried again without it.
async function find(address) {
  let places = await query(address);
  if (!places.length) {
    const nz = withoutZip(address);
    if (nz) places = await query(nz);
  }
  return places.slice(0, 5);
}

// One point for a saved house address, or null when there is no safe answer:
// no match, a different house number, or candidates more than 1 km apart (the
// same street name in two places). zipRetry marks a point found only after
// dropping the ZIP code, so the admin is asked to check it.
async function locate(address) {
  let places = await query(address);
  let zipRetry = false;
  if (!places.length) {
    const nz = withoutZip(address);
    if (nz) { places = await query(nz); zipRetry = places.length > 0; }
  }
  const num = houseNumber(address);
  const same = places.filter(p => !num || houseNumber(p.label) === num);
  if (!same.length) return null;
  if (same.some(p => distanceM(p, same[0]) > 1000)) return null;
  return { ...same[0], zipRetry };
}

module.exports = { find, locate, prettyAddress, withoutZip, houseNumber, toPlace };
