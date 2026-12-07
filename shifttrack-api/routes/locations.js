const express = require('express');
const router  = express.Router();
const db      = require('../db/index');
const auth    = require('../middleware/auth');
const travelJob = require('../utils/travelJob');

function adminOnly(req, res, next){
  if(req.role !== 'admin') return res.status(403).json({ ok: false, error: 'Admin access required' });
  next();
}

const POSITION_RATES = { tc: 22.25, src: 22.25, dsp: 19.25 };

// The map point the admin picked from the address suggestions, sent along as
// { lat, lng, label }. Only kept when it came with a non-empty address.
function pickedGeo(geo, address) {
  if (!geo || !address) return null;
  const lat = Number(geo.lat), lng = Number(geo.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  return { lat, lng, label: String(geo.label || '').slice(0, 300) };
}

function regionNameToHue(name) {
  if (!name) return 210;
  let h = 5381;
  for (let i = 0; i < name.length; i++) h = ((h * 33) ^ name.charCodeAt(i)) >>> 0;
  return h % 360;
}
function hslToHex(h, s, l) {
  s /= 100; l /= 100;
  const a = s * Math.min(l, 1 - l);
  const f = n => {
    const k = (n + h / 30) % 12;
    return Math.round(255 * (l - a * Math.max(Math.min(k - 3, 9 - k, 1), -1))).toString(16).padStart(2, '0');
  };
  return `#${f(0)}${f(8)}${f(4)}`;
}
function positionTypeColor(regionName, posType) {
  const hue = regionNameToHue(regionName || '');
  if (posType === 'tc')  return hslToHex(hue, 72, 55);
  if (posType === 'src') return hslToHex(hue, 65, 48);
  if (posType === 'dsp') return hslToHex(hue, 52, 60);
  return null;
}

// The coverage switches (db/index.js): true or false sets one; anything else
// (left out, as the classic admin does) leaves it as it is.
const flag = v => (v === true || v === false) ? v : null;

// GET /api/locations
router.get('/', auth, async (req, res) => {
  try {
    const result = await db.query(`
      SELECT
        l.*,
        r.name           AS region_name,
        r.office_address AS region_office_address,
        u.name           AS specialist_name,
        u.email          AS specialist_email
      FROM locations l
      LEFT JOIN regions r ON r.id = l.region_id
      LEFT JOIN users   u ON u.id = l.specialist_id
      ORDER BY r.name ASC NULLS LAST, l.name ASC
    `);
    res.json({ ok: true, locations: result.rows });
  } catch(err) {
    res.status(500).json({ ok: false, error: 'Server error' });
  }
});

// POST /api/locations
router.post('/', auth, adminOnly, async (req, res) => {
  let { name, color, rate, address, phone, region_id, specialist_id, consumer_count, position_type = 'none', gender_type = 'mixed' } = req.body;
  position_type = ['tc', 'src', 'dsp'].includes(position_type) ? position_type : 'none';
  gender_type   = ['male', 'female', 'mixed'].includes(gender_type) ? gender_type : 'mixed';
  if (!name) return res.status(400).json({ ok: false, error: 'name is required' });
  if (POSITION_RATES[position_type] != null) {
    rate = POSITION_RATES[position_type];
  } else if (rate == null || isNaN(parseFloat(rate))) {
    return res.status(400).json({ ok: false, error: 'rate is required' });
  }
  try {
    if (position_type !== 'none') {
      color = positionTypeColor(name, position_type) || '#5b8fff';
    }
    const geo = pickedGeo(req.body.geo, address);
    const result = await db.query(
      `INSERT INTO locations (name, color, rate, address, phone, region_id, specialist_id, consumer_count, position_type, gender_type, created_by,
                              lat, lng, geo_label, geo_address, geo_status, geo_source, geo_at, needs_247, all_staff_on_app)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,
               $12,$13,$14,
               CASE WHEN $12::float8 IS NULL THEN NULL ELSE $4 END,
               CASE WHEN $12::float8 IS NULL THEN NULL ELSE 'ok' END,
               CASE WHEN $12::float8 IS NULL THEN NULL ELSE 'picked' END,
               CASE WHEN $12::float8 IS NULL THEN NULL ELSE NOW() END,
               COALESCE($15::boolean, TRUE), COALESCE($16::boolean, FALSE)) RETURNING *`,
      [name, color || '#5b8fff', parseFloat(rate), address || '', phone || '', region_id || null, specialist_id || null, consumer_count || 0, position_type, gender_type, req.userId,
       geo ? geo.lat : null, geo ? geo.lng : null, geo ? geo.label : null,
       flag(req.body.needs_247), flag(req.body.all_staff_on_app)]
    );
    res.status(201).json({ ok: true, location: result.rows[0] });
    // Drive times for the new house; never holds up or fails the save.
    if (address) travelJob.kick('location added');
  } catch(err) {
    res.status(500).json({ ok: false, error: 'Server error' });
  }
});

// PUT /api/locations/:id
router.put('/:id', auth, adminOnly, async (req, res) => {
  let { name, color, rate, address, phone, region_id, specialist_id, consumer_count, position_type = 'none', gender_type = 'mixed' } = req.body;
  position_type = ['tc', 'src', 'dsp'].includes(position_type) ? position_type : 'none';
  gender_type   = ['male', 'female', 'mixed'].includes(gender_type) ? gender_type : 'mixed';
  if (!name) return res.status(400).json({ ok: false, error: 'name is required' });
  if (POSITION_RATES[position_type] != null) {
    rate = POSITION_RATES[position_type];
  } else if (rate == null || isNaN(parseFloat(rate))) {
    return res.status(400).json({ ok: false, error: 'rate is required' });
  }
  try {
    if (position_type !== 'none') {
      color = positionTypeColor(name, position_type) || '#5b8fff';
    }
    // Map point for drive times: a point picked from the suggestions replaces
    // it; a changed address without one clears it (the background job looks
    // the new address up); an unchanged address keeps it.
    const geo = pickedGeo(req.body.geo, address);
    const prev = await db.query('SELECT address FROM locations WHERE id=$1', [req.params.id]);
    if(!prev.rows.length) return res.status(404).json({ ok: false, error: 'Location not found' });
    const addressChanged = (prev.rows[0].address || '') !== (address || '');
    const params = [name, color || '#5b8fff', parseFloat(rate), address || '', phone || '', region_id || null, specialist_id || null, consumer_count || 0, position_type, gender_type, req.params.id,
                    flag(req.body.needs_247), flag(req.body.all_staff_on_app)];
    let geoSql = '';
    if (geo) {
      geoSql = `, lat=$14, lng=$15, geo_label=$16, geo_address=$4, geo_status='ok', geo_source='picked', geo_at=NOW()`;
      params.push(geo.lat, geo.lng, geo.label);
    } else if (addressChanged) {
      geoSql = `, lat=NULL, lng=NULL, geo_label=NULL, geo_address=NULL, geo_status=NULL, geo_source=NULL, geo_at=NULL`;
    }
    const result = await db.query(
      `UPDATE locations
       SET name=$1, color=$2, rate=$3, address=$4, phone=$5, region_id=$6, specialist_id=$7, consumer_count=$8, position_type=$9, gender_type=$10,
           needs_247=COALESCE($12::boolean, needs_247), all_staff_on_app=COALESCE($13::boolean, all_staff_on_app)${geoSql}
       WHERE id=$11 RETURNING *`,
      params
    );
    if(!result.rows.length) return res.status(404).json({ ok: false, error: 'Location not found' });
    res.json({ ok: true, location: result.rows[0] });
    if (geo || addressChanged) travelJob.kick('location address changed');
  } catch(err) {
    res.status(500).json({ ok: false, error: 'Server error' });
  }
});

// DELETE /api/locations/:id
// Deleting a house used to erase everything at it: the schema deletes its
// shifts, regular schedule rows, open shifts, swaps and pulls along with it
// (ON DELETE CASCADE), while the admin was told shifts would only "lose their
// rate". Now a house that still has any of those is refused, with the counts,
// so real history can never be wiped by one click. Empty houses still delete.
// A house that is only where a shift was pulled FROM counts as in use too:
// deleting it would blank the pull's origin and break "undo pull".
const IN_USE_SQL = `
  SELECT
    (SELECT COUNT(*) FROM shifts        WHERE location_id = $1)::int AS shifts,
    (SELECT COUNT(*) FROM base_schedule WHERE location_id = $1)::int AS schedule,
    (SELECT COUNT(*) FROM open_shifts   WHERE location_id = $1)::int AS open_shifts,
    (SELECT COUNT(*) FROM shift_swaps   WHERE initiator_location_id = $1 OR target_location_id = $1)::int AS swaps,
    (SELECT COUNT(*) FROM shift_pulls   WHERE to_location_id = $1 OR from_location_id = $1)::int
      + (SELECT COUNT(*) FROM shifts    WHERE pulled_from_location_id = $1
           AND id NOT IN (SELECT shift_id FROM shift_pulls WHERE shift_id IS NOT NULL))::int AS pulls`;

function inUseMessage(name, c) {
  const parts = [
    [c.shifts, 'logged shift'], [c.schedule, 'regular schedule entry', 'regular schedule entries'],
    [c.open_shifts, 'open shift'], [c.swaps, 'shift swap'], [c.pulls, 'pull'],
  ].filter(([n]) => n > 0).map(([n, one, many]) => `${n} ${n === 1 ? one : (many || one + 's')}`);
  return `Can't delete ${name}: it still has ${parts.join(', ')}. Deleting it would erase them. `
    + 'Edit the house instead, or move them to another house first.';
}

router.delete('/:id', auth, adminOnly, async (req, res) => {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    // Lock the house first. A shift (or anything else) being added at this
    // house right now needs a share lock on this row, so it either finished
    // before (and the counts below see it) or waits until we are done. Without
    // the lock, a shift saved at the same moment could be missed and erased.
    const loc = await client.query('SELECT name FROM locations WHERE id=$1 FOR UPDATE', [req.params.id]);
    if (!loc.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ ok: false, error: 'Location not found' });
    }
    const counts = (await client.query(IN_USE_SQL, [req.params.id])).rows[0];
    if (Object.values(counts).some(n => n > 0)) {
      await client.query('ROLLBACK');
      return res.status(409).json({ ok: false, error: inUseMessage(loc.rows[0].name, counts), in_use: counts });
    }
    await client.query('DELETE FROM locations WHERE id=$1', [req.params.id]);
    await client.query('COMMIT');
    res.json({ ok: true });
  } catch(err) {
    await client.query('ROLLBACK').catch(() => {});
    res.status(500).json({ ok: false, error: 'Server error' });
  } finally {
    client.release();
  }
});

module.exports = router;
