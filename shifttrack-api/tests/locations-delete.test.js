// Deleting a house must never erase history. The schema deletes a house's
// shifts, regular schedule rows, open shifts, swaps and pulls along with it, so
// the API refuses to delete a house that still has any of them.
'use strict';

const { test, before, after, describe } = require('node:test');
const assert = require('node:assert');
const { setup, stopServer, api, login } = require('./helpers');

describe('deleting a house', () => {
  let admin, emp;

  before(async () => {
    await setup();
    admin = await login('admin@local.test');
    emp = await login('ayman@local.test');
  });
  after(stopServer);

  const locs = async () => (await api('GET', '/api/locations', { token: admin.token })).body.locations;

  test('a house with a logged shift is refused, and the shift survives', async () => {
    const created = await api('POST', '/api/locations', { token: admin.token, body: { name: 'Busy Test House', rate: 20 } });
    const houseId = created.body.location.id;
    const shift = await api('POST', '/api/shifts', { token: emp.token, body: { location_id: houseId, date: '2027-03-10', start_time: '10:00', end_time: '12:00' } });
    assert.equal(shift.body.ok, true, JSON.stringify(shift.body));

    const r = await api('DELETE', `/api/locations/${houseId}`, { token: admin.token });
    assert.equal(r.status, 409);
    assert.equal(r.body.ok, false);
    assert.equal(r.body.in_use.shifts, 1);
    assert.equal(r.body.error, "Can't delete Busy Test House: it still has 1 logged shift. Deleting it would erase them. "
      + 'Edit the house instead, or move them to another house first.');

    assert.ok((await locs()).some(l => l.id === houseId), 'the house is still there');
    const mine = (await api('GET', '/api/shifts', { token: emp.token })).body.shifts;
    assert.ok(mine.some(s => s.id === shift.body.shift.id), 'the shift was not erased');
  });

  test('a house with only a regular schedule is refused too', async () => {
    const house = (await locs()).find(l => l.name === 'Mount Pleasant B'); // seeded regular schedule
    const r = await api('DELETE', `/api/locations/${house.id}`, { token: admin.token });
    assert.equal(r.status, 409);
    assert.ok(r.body.in_use.schedule > 0);
    assert.match(r.body.error, /^Can't delete Mount Pleasant B: it still has \d+ regular schedule entr(y|ies)\./);
    assert.ok((await locs()).some(l => l.id === house.id));
  });

  test('a house a shift was pulled FROM is refused, so the pull can still be undone', async () => {
    const src = (await api('POST', '/api/locations', { token: admin.token, body: { name: 'Pull Source House', rate: 20 } })).body.location;
    const dst = (await api('POST', '/api/locations', { token: admin.token, body: { name: 'Pull Target House', rate: 20 } })).body.location;
    const shift = (await api('POST', '/api/shifts', { token: emp.token, body: { location_id: src.id, date: '2027-04-10', start_time: '10:00', end_time: '12:00' } })).body.shift;
    const pull = await api('POST', '/api/pulls/admin', { token: admin.token, body: {
      user_id: emp.user.id, shift_id: shift.id, from_location_id: src.id, to_location_id: dst.id,
      pull_date: '2027-04-10', shift_start: '10:00', shift_end: '12:00', has_bonus: false } });
    assert.equal(pull.body.ok, true, JSON.stringify(pull.body));

    // The shift now sits at the target house; the source only appears as "pulled from".
    const r = await api('DELETE', `/api/locations/${src.id}`, { token: admin.token });
    assert.equal(r.status, 409, JSON.stringify(r.body));
    assert.equal(r.body.in_use.shifts, 0);
    assert.equal(r.body.in_use.pulls, 1);
    assert.match(r.body.error, /^Can't delete Pull Source House: it still has 1 pull\./);
    assert.ok((await locs()).some(l => l.id === src.id));
  });

  test('a shift being saved at the same moment is never erased', async () => {
    const { Pool } = require('pg');
    const house = (await api('POST', '/api/locations', { token: admin.token, body: { name: 'Race Test House', rate: 20 } })).body.location;
    const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: false });
    const tx = await pool.connect();
    try {
      // An employee's shift insert, still in progress (not committed yet).
      await tx.query('BEGIN');
      await tx.query(
        `INSERT INTO shifts (user_id, location_id, date, start_time, end_time) VALUES ($1, $2, '2027-05-01', '09:00', '10:00')`,
        [emp.user.id, house.id]);
      // The admin deletes the house meanwhile; it must wait for the insert...
      const pending = api('DELETE', `/api/locations/${house.id}`, { token: admin.token });
      await new Promise(r => setTimeout(r, 300));
      await tx.query('COMMIT');
      // ...and then see the shift and refuse.
      const r = await pending;
      assert.equal(r.status, 409, JSON.stringify(r.body));
      assert.equal(r.body.in_use.shifts, 1);
      const left = await pool.query('SELECT COUNT(*)::int AS n FROM shifts WHERE location_id=$1', [house.id]);
      assert.equal(left.rows[0].n, 1, 'the shift must survive');
    } finally {
      tx.release();
      await pool.end();
    }
  });

  test('an empty house deletes normally', async () => {
    const created = await api('POST', '/api/locations', { token: admin.token, body: { name: 'Empty Test House', rate: 20, address: '' } });
    assert.equal(created.status, 201);
    const r = await api('DELETE', `/api/locations/${created.body.location.id}`, { token: admin.token });
    assert.equal(r.status, 200);
    assert.equal(r.body.ok, true);
    assert.ok(!(await locs()).some(l => l.id === created.body.location.id));
  });

  test('only admins can delete, and an unknown house is a 404', async () => {
    const house = (await locs())[0];
    assert.equal((await api('DELETE', `/api/locations/${house.id}`, { token: emp.token })).status, 403);
    assert.equal((await api('DELETE', '/api/locations/00000000-0000-0000-0000-000000000000', { token: admin.token })).status, 404);
  });
});
