// The two coverage switches on a house (db/index.js): needs_247 (on by
// default, nearly every house is staffed around the clock) and
// all_staff_on_app (off by default). Coverage only shows gaps when both are
// on. A save that leaves them out, as the classic admin's does, keeps them.
'use strict';

const { test, before, after, describe } = require('node:test');
const assert = require('node:assert');
const { setup, stopServer, api, login } = require('./helpers');

describe('house coverage switches', () => {
  let admin, emp;

  before(async () => {
    await setup();
    admin = await login('admin@local.test');
    emp = await login('ayman@local.test');
  });
  after(stopServer);

  const put = (id, body) => api('PUT', `/api/locations/${id}`, { token: admin.token, body });

  test('a new house is 24/7, with its staff not yet all on the app', async () => {
    const r = await api('POST', '/api/locations', { token: admin.token, body: { name: 'Switch Default House', rate: 20 } });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.location.needs_247, true);
    assert.equal(r.body.location.all_staff_on_app, false);
  });

  test('a new house can be created with both switches set', async () => {
    const r = await api('POST', '/api/locations', { token: admin.token,
      body: { name: 'Switch Set House', rate: 20, needs_247: false, all_staff_on_app: true } });
    assert.equal(r.body.location.needs_247, false);
    assert.equal(r.body.location.all_staff_on_app, true);
  });

  test('saving sets them, and a save without them keeps them', async () => {
    const id = (await api('POST', '/api/locations', { token: admin.token, body: { name: 'Switch Edit House', rate: 20 } })).body.location.id;

    let r = await put(id, { name: 'Switch Edit House', rate: 20, needs_247: true, all_staff_on_app: true });
    assert.equal(r.body.ok, true, JSON.stringify(r.body));
    assert.equal(r.body.location.all_staff_on_app, true);

    // The classic admin's save: no switches in the body.
    r = await put(id, { name: 'Switch Edit House', rate: 21 });
    assert.equal(r.body.location.rate, '21.00');
    assert.equal(r.body.location.needs_247, true);
    assert.equal(r.body.location.all_staff_on_app, true);

    // Anything but true or false is ignored.
    r = await put(id, { name: 'Switch Edit House', rate: 21, needs_247: 'no', all_staff_on_app: null });
    assert.equal(r.body.location.needs_247, true);
    assert.equal(r.body.location.all_staff_on_app, true);

    r = await put(id, { name: 'Switch Edit House', rate: 21, needs_247: false, all_staff_on_app: false });
    assert.equal(r.body.location.needs_247, false);
    assert.equal(r.body.location.all_staff_on_app, false);

    const listed = (await api('GET', '/api/locations', { token: admin.token })).body.locations.find(l => l.id === id);
    assert.equal(listed.needs_247, false);
    assert.equal(listed.all_staff_on_app, false);
  });

  test('a picked map point still saves next to the switches', async () => {
    const id = (await api('POST', '/api/locations', { token: admin.token, body: { name: 'Switch Map House', rate: 20 } })).body.location.id;
    const r = await put(id, { name: 'Switch Map House', rate: 20, address: '1 Test St, Pittsburgh, PA 15201',
      geo: { lat: 40.45, lng: -79.95, label: '1 Test St', address: '1 Test St, Pittsburgh, PA 15201' }, all_staff_on_app: true });
    assert.equal(r.body.ok, true, JSON.stringify(r.body));
    assert.equal(r.body.location.all_staff_on_app, true);
    assert.equal(Number(r.body.location.lat), 40.45);
    assert.equal(r.body.location.geo_source, 'picked');
  });

  test('employees cannot change them', async () => {
    const id = (await api('POST', '/api/locations', { token: admin.token, body: { name: 'Switch Guard House', rate: 20 } })).body.location.id;
    const r = await api('PUT', `/api/locations/${id}`, { token: emp.token, body: { name: 'Switch Guard House', rate: 20, all_staff_on_app: true } });
    assert.equal(r.status, 403);
  });
});
