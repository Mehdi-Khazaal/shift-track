// Keeps drive times between houses up to date.
//
//   1. Finds the map point of every house address that has none yet (or whose
//      address changed), from the U.S. Census geocoder (utils/geocodeCensus.js).
//      Only a match for the same house number is accepted; the rest are marked
//      not_found so the admin can Find the address or tap the house on the map.
//   2. If any pair of map points has no drive time yet, asks openrouteservice
//      for the whole matrix in one request and stores it.
//   3. Prunes drive times for map points no longer used by any house.
//
// It never runs on an employee's page load. It runs after an admin saves an
// address, when the admin presses refresh, shortly after the server starts and
// once a night, and it does nothing when nothing is missing. Any failure is
// logged and leaves the stored drive times as they were.
'use strict';

const db = require('../db/index');
const provider = require('./travelProvider');
const census = require('./geocodeCensus');

// ~1 m precision. Two location records in the same building get the same key.
function placeKey(lat, lng) {
  return `${Number(lat).toFixed(5)},${Number(lng).toFixed(5)}`;
}

// A location's map point counts only if it was found for its CURRENT address.
const USABLE = `geo_status = 'ok' AND lat IS NOT NULL AND lng IS NOT NULL AND geo_address = address`;

async function usablePlaces() {
  const r = await db.query(`SELECT id, lat, lng FROM locations WHERE ${USABLE}`);
  return r.rows.map(l => ({ id: l.id, lat: Number(l.lat), lng: Number(l.lng), key: placeKey(l.lat, l.lng) }));
}

const sleep = ms => new Promise(res => setTimeout(res, ms));
const MAX_LOOKUPS_PER_RUN = 60;

async function geocodePending({ force }) {
  const r = await db.query(`
    SELECT id, address FROM locations
    WHERE TRIM(COALESCE(address, '')) <> ''
      AND (geo_address IS DISTINCT FROM address
           OR geo_status IS NULL OR geo_status = 'error'
           ${force ? "OR geo_status = 'not_found'" : ''})
    ORDER BY name
    LIMIT ${MAX_LOOKUPS_PER_RUN}
  `);
  const out = { found: 0, notFound: 0, errors: 0 };
  if (!r.rows.length) return out;

  let failedInARow = 0;
  for (const loc of r.rows) {
    let place;
    try {
      place = await census.locate(loc.address.trim());
      failedInARow = 0;
    } catch (err) {
      out.errors++;
      // "WHERE address = $2" everywhere below: if the admin edited the address
      // while this lookup was running, the result belongs to the old text and
      // is dropped.
      await db.query(
        `UPDATE locations SET geo_status='error', geo_address=$2, geo_at=NOW() WHERE id=$1 AND address=$2`,
        [loc.id, loc.address]);
      // The service is probably down: leave the rest for the next run.
      if (++failedInARow >= 3) break;
      continue;
    }
    if (place) {
      out.found++;
      // 'auto_zip': found only without the saved ZIP code; the admin is asked
      // to check the pin (and the ZIP).
      await db.query(
        `UPDATE locations
         SET lat=$3, lng=$4, geo_label=$5, geo_address=$2, geo_status='ok', geo_source=$6, geo_at=NOW()
         WHERE id=$1 AND address=$2`,
        [loc.id, loc.address, place.lat, place.lng, place.label.slice(0, 300), place.zipRetry ? 'auto_zip' : 'auto']);
    } else {
      out.notFound++;
      await db.query(
        `UPDATE locations
         SET lat=NULL, lng=NULL, geo_label=NULL, geo_address=$2, geo_status='not_found', geo_source=NULL, geo_at=NOW()
         WHERE id=$1 AND address=$2`,
        [loc.id, loc.address]);
    }
    await sleep(250); // be gentle with a free public service
  }
  return out;
}

async function refreshMatrix({ force }) {
  const places = await usablePlaces();
  const keys = [...new Set(places.map(p => p.key))].sort();
  const points = keys.map(k => { const [lat, lng] = k.split(',').map(Number); return { lat, lng }; });

  const have = new Set((await db.query('SELECT from_key, to_key FROM travel_times')).rows
    .map(r => `${r.from_key}|${r.to_key}`));
  let missing = 0;
  for (const a of keys) for (const b of keys) if (a !== b && !have.has(`${a}|${b}`)) missing++;

  let stored = 0;
  if (keys.length > 1 && (missing > 0 || force)) {
    const { durations, distances } = await provider.matrix(points);
    const from = [], to = [], dur = [], dist = [];
    for (let i = 0; i < keys.length; i++) {
      for (let j = 0; j < keys.length; j++) {
        if (i === j) continue;
        from.push(keys[i]); to.push(keys[j]); dur.push(durations[i][j]); dist.push(distances[i][j]);
      }
    }
    await db.query(
      `INSERT INTO travel_times (from_key, to_key, duration_s, distance_m)
       SELECT * FROM UNNEST($1::text[], $2::text[], $3::int[], $4::int[])
       ON CONFLICT (from_key, to_key)
       DO UPDATE SET duration_s = EXCLUDED.duration_s, distance_m = EXCLUDED.distance_m, computed_at = NOW()`,
      [from, to, dur, dist]);
    stored = from.length;
  }

  // Prune drive times for map points no house uses any more.
  const pruned = await db.query(
    `DELETE FROM travel_times WHERE NOT (from_key = ANY($1::text[]) AND to_key = ANY($1::text[]))`,
    [keys]);

  return { places: keys.length, missingBefore: missing, stored, pruned: pruned.rowCount };
}

async function doRefresh({ force = false, reason = '' } = {}) {
  if (!provider.isEnabled()) return { enabled: false };
  const lookups = await geocodePending({ force });
  const m = await refreshMatrix({ force });
  if (lookups.found || lookups.notFound || lookups.errors || m.stored || m.pruned) {
    console.log(`[travel] ${reason || 'refresh'}: addresses found ${lookups.found}, not found ${lookups.notFound}, `
      + `failed ${lookups.errors}; ${m.places} places, ${m.stored} drive times stored, ${m.pruned} pruned`);
  }
  return { enabled: true, ...lookups, ...m };
}

// Runs one at a time, in order. A change that arrives while a run is going
// queues exactly one more run, so the newest address is always picked up.
let queue = Promise.resolve();
let waiting = false;

function refresh(opts = {}) {
  const run = queue.then(() => { waiting = false; return doRefresh(opts); });
  queue = run.catch(() => {});
  return run;
}

// Fire and forget, for hooks that must never wait on (or fail because of) the
// drive-time service, such as saving a location.
function kick(reason) {
  if (!provider.isEnabled() || waiting) return;
  waiting = true;
  refresh({ reason }).catch(err => console.error(`[travel] ${reason || 'refresh'} failed:`, err.message));
}

module.exports = { refresh, kick, usablePlaces, placeKey, USABLE };
