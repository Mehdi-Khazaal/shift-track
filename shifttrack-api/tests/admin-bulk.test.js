// The admin panel loads every employee's shifts and schedule in one request.
// It must return exactly what the two per-employee endpoints return.
'use strict';

const { test, before, after, describe } = require('node:test');
const assert = require('node:assert');
const { setup, stopServer, api, login, BASE } = require('./helpers');

describe('admin: everyone in one request', () => {
  let admin, emp;

  before(async () => {
    await setup();
    admin = await login('admin@local.test');
    emp = await login('ayman@local.test');
  });
  after(stopServer);

  test('matches the per-employee endpoints for every user', async () => {
    const bulk = await api('GET', '/api/admin/shifts-and-schedules', { token: admin.token });
    assert.equal(bulk.status, 200);
    assert.equal(bulk.body.ok, true);
    const users = (await api('GET', '/api/admin/users', { token: admin.token })).body.users;
    let withShifts = 0;
    for (const u of users) {
      const one = (await api('GET', `/api/admin/users/${u.id}/shifts`, { token: admin.token })).body.shifts;
      const sch = (await api('GET', `/api/admin/users/${u.id}/schedule`, { token: admin.token })).body.schedule;
      assert.deepEqual(bulk.body.shifts[u.id] || [], one, `shifts differ for ${u.email}`);
      assert.deepEqual(bulk.body.schedules[u.id] || [], sch, `schedule differs for ${u.email}`);
      if (one.length) withShifts++;
    }
    assert.ok(withShifts > 0, 'the seed has shifts, so the comparison means something');
  });

  test('only admins can use it', async () => {
    assert.equal((await api('GET', '/api/admin/shifts-and-schedules', { token: emp.token })).status, 403);
    assert.equal((await api('GET', '/api/admin/shifts-and-schedules')).status, 401);
  });

  test('browsers may reuse the CORS preflight answer for 2 hours', async () => {
    const res = await fetch(BASE + '/api/admin/shifts-and-schedules', {
      method: 'OPTIONS',
      headers: { Origin: 'http://localhost:5500', 'Access-Control-Request-Method': 'GET', 'Access-Control-Request-Headers': 'authorization,content-type' },
    });
    assert.equal(res.headers.get('access-control-max-age'), '7200');
    assert.equal(res.headers.get('access-control-allow-origin'), 'http://localhost:5500');
  });
});
