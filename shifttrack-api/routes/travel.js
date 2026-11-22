// Drive times between houses. See utils/travelJob.js for how they are kept up
// to date. Everything here is optional for the app: when the feature is off or
// anything fails, the employee app simply shows no drive times.
//
// Who sees drive times in the employee app (TRAVEL_SHOW_TO in .env):
//   blank -> nobody (the default; lets the numbers be checked first)
//   all   -> every employee
//   ids   -> comma-separated user ids, for trying it out on a few people
'use strict';

const express   = require('express');
const rateLimit = require('express-rate-limit');
const router    = express.Router();
const db        = require('../db/index');
const auth      = require('../middleware/auth');
const provider  = require('../utils/travelProvider');
const census    = require('../utils/geocodeCensus');
const travelJob = require('../utils/travelJob');

function adminOnly(req, res, next) {
  if (req.role !== 'admin') return res.status(403).json({ ok: false, error: 'Admin access required' });
  next();
}

function showTo() {
  return (process.env.TRAVEL_SHOW_TO || '').trim();
}

function visibleTo(userId) {
  const v = showTo();
  if (!v) return false;
  if (v === 'all') return true;
  return v.split(',').map(s => s.trim()).filter(Boolean).includes(String(userId));
}

// GET /api/travel/times - minutes between every pair of houses with a known
// map point, as { ids: [locationId...], minutes: [[...]] }. 0 means the same
// building; null means no drive time is known.
router.get('/times', auth, async (req, res) => {
  try {
    if (!visibleTo(req.userId)) return res.json({ ok: true, enabled: false });
    const places = await travelJob.usablePlaces();
    const rows = (await db.query('SELECT from_key, to_key, duration_s, computed_at FROM travel_times')).rows;
    const secs = new Map(rows.map(r => [`${r.from_key}|${r.to_key}`, r.duration_s]));
    const minutes = places.map(a => places.map(b => {
      if (a.key === b.key) return 0;
      const s = secs.get(`${a.key}|${b.key}`);
      return typeof s === 'number' ? Math.round(s / 60) : null;
    }));
    const latest = rows.reduce((m, r) => (r.computed_at && (!m || r.computed_at > m) ? r.computed_at : m), null);
    res.json({
      ok: true, enabled: true,
      ids: places.map(p => p.id), minutes,
      computed_at: latest, attribution: provider.ATTRIBUTION,
    });
  } catch (err) {
    console.error('[travel] times failed:', err.message);
    res.status(500).json({ ok: false, error: 'Server error' });
  }
});

// GET /api/travel/status - for the admin panel.
router.get('/status', auth, adminOnly, async (req, res) => {
  try {
    const r = await db.query('SELECT COUNT(*)::int AS pairs, MAX(computed_at) AS computed_at FROM travel_times');
    const v = showTo();
    res.json({
      ok: true,
      enabled: provider.isEnabled(),
      showing: !v ? 'nobody' : v === 'all' ? 'everyone' : 'some',
      pairs: r.rows[0].pairs,
      computed_at: r.rows[0].computed_at,
      attribution: provider.ATTRIBUTION,
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: 'Server error' });
  }
});

// POST /api/travel/address-search { q } - the admin's Find button: looks the
// typed house address up in the U.S. Census geocoder (no key needed, so this
// works whether or not drive times are on). POST so the address text stays
// out of URL access logs.
const searchLimiter = rateLimit({
  windowMs: 60 * 1000, max: 60, standardHeaders: true, legacyHeaders: false,
  handler: (req, res) => res.status(429).json({ ok: false, error: 'Too many searches, wait a minute' }),
});
router.post('/address-search', auth, adminOnly, searchLimiter, async (req, res) => {
  const q = String((req.body && req.body.q) || '').trim();
  if (q.length < 4 || q.length > 200) return res.json({ ok: true, results: [] });
  try {
    const results = (await census.find(q))
      .filter(p => p.label)
      .map(p => ({ label: p.label, lat: p.lat, lng: p.lng }));
    res.json({ ok: true, results });
  } catch (err) {
    console.error('[travel] address lookup failed:', err.message);
    res.json({ ok: false, error: 'Address lookup is unavailable right now' });
  }
});

// POST /api/travel/refresh { force } - look up any missing addresses and drive
// times now (force: also retry addresses not found before, and re-ask every
// drive time). Answers within ~45 s; a longer run carries on in the background.
router.post('/refresh', auth, adminOnly, async (req, res) => {
  if (!provider.isEnabled()) return res.json({ ok: true, enabled: false });
  const run = travelJob.refresh({ force: !!(req.body && req.body.force), reason: 'admin refresh' });
  let timer;
  const slow = new Promise(r => { timer = setTimeout(() => r({ running: true }), 45000); });
  try {
    const result = await Promise.race([run, slow]);
    res.json({ ok: true, ...result });
  } catch (err) {
    console.error('[travel] admin refresh failed:', err.message);
    const why = err.status === 401 || err.status === 403 ? 'The drive-time key was refused'
      : err.status === 429 ? 'The daily drive-time limit is used up; try again tomorrow'
      : 'The drive-time service did not answer';
    res.json({ ok: false, error: why });
  } finally {
    clearTimeout(timer);
    run.catch(() => {}); // a run that outlives the response must not crash the process
  }
});

module.exports = router;
