// Drive times between houses, end to end: address lookup, the matrix, what
// employees receive, and that failures leave stored data alone.
//
// Runs its own API server pointed at ONE local fake that plays both the U.S.
// Census geocoder and openrouteservice. Nothing here reaches the real services
// (CI has TRAVEL_PROVIDER=disabled and no key; this file overrides that for its
// own server only).
'use strict';

const { test, before, after, describe } = require('node:test');
const assert = require('node:assert');
const http = require('http');
const { resetAndSeed, startServer, stopServer, api, login } = require('./helpers');

const FAKE_PORT = 3199;
const KEY = 'fake-test-key';
const ENV = {
  TRAVEL_PROVIDER: 'ors',
  ORS_API_KEY: KEY,
  ORS_BASE_URL: `http://127.0.0.1:${FAKE_PORT}`,
  CENSUS_BASE_URL: `http://127.0.0.1:${FAKE_PORT}`,
  TRAVEL_SHOW_TO: 'all',
};

// Address text the server sends -> what the fake Census geocoder answers.
// '210 Georgetown Pike' has no entry: not found.
const GEO = {
  '14 Orchard St':        { coords: [-77.0, 40.0], official: '14 ORCHARD ST, TESTVILLE, PA, 15000' },
  '88 Mt Pleasant Rd':    { coords: [-77.1, 40.1], official: '88 MT PLEASANT RD, TESTVILLE, PA, 15000' },
  '5 Jackson Ave':        { coords: [-77.2, 40.2], official: '5 JACKSON AVE, TESTVILLE, PA, 15000' },
  '99 New Rd':            { coords: [-77.3, 40.3], official: '99 NEW RD, TESTVILLE, PA, 15000' },
  // Matches only WITHOUT the saved ZIP code, like 3 of the real houses.
  '12 Retry Rd, Testville, PA': { coords: [-77.4, 40.4], official: '12 RETRY RD, TESTVILLE, PA, 15001' },
  // Different house number than asked for: must not be accepted.
  '7 Wrong St':           { coords: [-77.5, 40.5], official: '9 WRONG ST, TESTVILLE, PA, 15000' },
};

const fake = { mode: 'ok', badAuth: 0, matrixCalls: 0, censusCalls: 0, keySentToCensus: 0 };
// Deterministic drive times: 6000 s per degree, +60 s against index order, so
// A->B and B->A differ the way one-way streets make them differ.
const secs = (a, b, i, j) => Math.round((Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1])) * 6000) + (i > j ? 60 : 0);

const fakeServer = http.createServer((req, res) => {
  const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
  const url = new URL(req.url, 'http://x');
  // Census geocoder: no key, and it must never be sent ours.
  if (req.method === 'GET' && url.pathname === '/geocoder/locations/onelineaddress') {
    fake.censusCalls++;
    if (req.headers.authorization) fake.keySentToCensus++;
    if (fake.mode === 'census-down') return send(503, { error: 'unavailable' });
    const g = GEO[url.searchParams.get('address')];
    return send(200, { result: { addressMatches: g ? [{ matchedAddress: g.official, coordinates: { x: g.coords[0], y: g.coords[1] } }] : [] } });
  }
  // openrouteservice: needs our key.
  if (req.headers.authorization !== KEY) { fake.badAuth++; return send(401, { error: 'Authorization field missing' }); }
  if (fake.mode === 'unauthorized') return send(403, { error: 'Access to this API has been disallowed' });
  if (req.method === 'POST' && url.pathname === '/openrouteservice/v2/matrix/driving-car') {
    let raw = '';
    req.on('data', c => { raw += c; });
    req.on('end', () => {
      fake.matrixCalls++;
      if (fake.mode === 'fail-matrix') return send(500, { error: 'boom' });
      const { locations } = JSON.parse(raw);
      const durations = locations.map((a, i) => locations.map((b, j) => (i === j ? 0 : secs(a, b, i, j))));
      const distances = durations.map(r => r.map(s => s * 20));
      send(200, { durations, distances });
    });
    return;
  }
  send(404, { error: 'not found' });
});

const locByName = async (token, name) => {
  const r = await api('GET', '/api/locations', { token });
  return r.body.locations.find(l => l.name === name);
};
// What an employee's app would show between two houses.
const minutesBetween = (times, idA, idB) => {
  const i = times.ids.indexOf(idA), j = times.ids.indexOf(idB);
  return i < 0 || j < 0 ? undefined : times.minutes[i][j];
};

describe('drive times between houses', () => {
  let admin, emp, ids = {};

  before(async () => {
    // Fail fast (rather than hang) if something else already holds the port.
    await new Promise((resolve, reject) => {
      fakeServer.once('error', reject);
      fakeServer.listen(FAKE_PORT, '127.0.0.1', resolve);
    });
    await resetAndSeed();
    await startServer(ENV);
    admin = await login('admin@local.test');
    emp = await login('ayman@local.test');
    for (const n of ['Orchard', 'Mount Pleasant B', 'Jackson', 'Georgetown']) ids[n] = (await locByName(admin.token, n)).id;
  });
  after(async () => {
    await stopServer();
    await new Promise(r => fakeServer.close(r));
  });

  test('before anything is looked up, employees get an empty table', async () => {
    const r = await api('GET', '/api/travel/times', { token: emp.token });
    assert.equal(r.status, 200);
    assert.equal(r.body.enabled, true);
    assert.deepEqual(r.body.ids, []);
  });

  test('employees cannot run lookups or search addresses', async () => {
    assert.equal((await api('POST', '/api/travel/refresh', { token: emp.token, body: {} })).status, 403);
    assert.equal((await api('POST', '/api/travel/address-search', { token: emp.token, body: { q: '14 Orch' } })).status, 403);
    assert.equal((await api('GET', '/api/travel/status', { token: emp.token })).status, 403);
  });

  test('refresh finds the houses, marks an unknown address not found, and stores every pair', async () => {
    const r = await api('POST', '/api/travel/refresh', { token: admin.token, body: {} });
    assert.equal(r.body.ok, true, JSON.stringify(r.body));
    assert.equal(r.body.found, 3);
    assert.equal(r.body.notFound, 1);
    assert.equal(r.body.places, 3);
    assert.equal(r.body.stored, 6);
    assert.equal(fake.badAuth, 0, 'the key goes in the Authorization header');
    assert.ok(fake.censusCalls > 0);
    assert.equal(fake.keySentToCensus, 0, 'our key must never go to the address lookup');

    const orchard = await locByName(admin.token, 'Orchard');
    assert.equal(orchard.geo_status, 'ok');
    assert.equal(orchard.geo_source, 'auto');
    assert.equal(orchard.lat, 40.0);
    assert.equal(orchard.geo_label, '14 Orchard St, Testville, PA 15000');
    const gt = await locByName(admin.token, 'Georgetown');
    assert.equal(gt.geo_status, 'not_found');
    assert.equal(gt.lat, null);
  });

  test('a second refresh with nothing missing does not ask for the matrix again', async () => {
    const before = fake.matrixCalls;
    const r = await api('POST', '/api/travel/refresh', { token: admin.token, body: {} });
    assert.equal(r.body.ok, true);
    assert.equal(r.body.stored, 0);
    assert.equal(fake.matrixCalls, before);
  });

  test('employees get minutes in both directions, 0 to the same house, nothing for unknown ones', async () => {
    const t = (await api('GET', '/api/travel/times', { token: emp.token })).body;
    assert.equal(t.enabled, true);
    assert.equal(t.ids.length, 3);
    assert.match(t.attribution, /OpenStreetMap/);
    assert.equal(minutesBetween(t, ids.Orchard, ids['Mount Pleasant B']), 20);
    assert.equal(minutesBetween(t, ids['Mount Pleasant B'], ids.Orchard), 21);
    assert.equal(minutesBetween(t, ids.Orchard, ids.Orchard), 0);
    assert.equal(minutesBetween(t, ids.Orchard, ids.Georgetown), undefined, 'address not found: no drive time');
  });

  test('Find answers with the official address (ZIP included) and its map point', async () => {
    const hit = await api('POST', '/api/travel/address-search', { token: admin.token, body: { q: '5 Jackson Ave' } });
    assert.equal(hit.body.ok, true);
    assert.deepEqual(hit.body.results, [{ label: '5 Jackson Ave, Testville, PA 15000', lat: 40.2, lng: -77.2 }]);
    const miss = await api('POST', '/api/travel/address-search', { token: admin.token, body: { q: '77 Nowhere Lane' } });
    assert.deepEqual(miss.body.results, []);
    const short = await api('POST', '/api/travel/address-search', { token: admin.token, body: { q: '14' } });
    assert.deepEqual(short.body.results, []);
  });

  test('Find tries again without the ZIP when the saved ZIP stops a match', async () => {
    const r = await api('POST', '/api/travel/address-search', { token: admin.token, body: { q: '12 Retry Rd, Testville, PA 15999' } });
    assert.deepEqual(r.body.results.map(x => x.label), ['12 Retry Rd, Testville, PA 15001']);
  });

  const putLoc = (token, loc, changes) => api('PUT', `/api/locations/${loc.id}`, { token, body: {
    name: loc.name, color: loc.color, rate: loc.rate, address: loc.address, phone: loc.phone,
    region_id: loc.region_id, specialist_id: loc.specialist_id, consumer_count: loc.consumer_count,
    position_type: loc.position_type, gender_type: loc.gender_type, ...changes } });

  test('saving a house without changing its address keeps its map point', async () => {
    const orchard = await locByName(admin.token, 'Orchard');
    const r = await putLoc(admin.token, orchard, { phone: '555-0100' });
    assert.equal(r.body.ok, true);
    assert.equal(r.body.location.lat, 40.0);
    assert.equal(r.body.location.geo_status, 'ok');
  });

  test('a picked suggestion sets the point; the same building means no drive', async () => {
    const gt = await locByName(admin.token, 'Georgetown');
    const r = await putLoc(admin.token, gt, { address: '14 Orchard St', geo: { lat: 40.0, lng: -77.0, label: '14 Orchard St, Testville, PA' } });
    assert.equal(r.body.location.geo_status, 'ok');
    assert.equal(r.body.location.geo_source, 'picked');
    await api('POST', '/api/travel/refresh', { token: admin.token, body: {} });
    const t = (await api('GET', '/api/travel/times', { token: emp.token })).body;
    assert.equal(minutesBetween(t, ids.Georgetown, ids.Orchard), 0);
    assert.equal(minutesBetween(t, ids.Georgetown, ids['Mount Pleasant B']), 20);
  });

  test('a changed address drops the old point at once; the new one is looked up', async () => {
    const jackson = await locByName(admin.token, 'Jackson');
    const r = await putLoc(admin.token, jackson, { address: '99 New Rd' });
    assert.equal(r.body.location.lat, null, 'old point must not survive an address change');
    assert.equal(r.body.location.geo_status, null);
    await api('POST', '/api/travel/refresh', { token: admin.token, body: {} });
    const after = await locByName(admin.token, 'Jackson');
    assert.equal(after.geo_status, 'ok');
    assert.equal(after.lat, 40.3);
    const st = (await api('GET', '/api/travel/status', { token: admin.token })).body;
    assert.equal(st.pairs, 6, 'three distinct points; pairs for the old Jackson point pruned');
    const t = (await api('GET', '/api/travel/times', { token: emp.token })).body;
    assert.equal(minutesBetween(t, ids.Orchard, ids.Jackson), 60);
  });

  test('a house found only without its saved ZIP is pinned but flagged for checking', async () => {
    const mpb = await locByName(admin.token, 'Mount Pleasant B');
    await putLoc(admin.token, mpb, { address: '12 Retry Rd, Testville, PA 15999' });
    await api('POST', '/api/travel/refresh', { token: admin.token, body: {} });
    const after = await locByName(admin.token, 'Mount Pleasant B');
    assert.equal(after.geo_status, 'ok');
    assert.equal(after.geo_source, 'auto_zip');
    assert.equal(after.lat, 40.4);
  });

  test('a match for a different house number is never accepted', async () => {
    const jackson = await locByName(admin.token, 'Jackson');
    await putLoc(admin.token, jackson, { address: '7 Wrong St' });
    await api('POST', '/api/travel/refresh', { token: admin.token, body: {} });
    const after = await locByName(admin.token, 'Jackson');
    assert.equal(after.geo_status, 'not_found');
    assert.equal(after.lat, null);
  });

  test('if the address lookup is down, the house is tried again on the next run', async () => {
    const jackson = await locByName(admin.token, 'Jackson');
    fake.mode = 'census-down';
    try {
      await putLoc(admin.token, jackson, { address: '99 New Rd' });
      const r = await api('POST', '/api/travel/refresh', { token: admin.token, body: {} });
      assert.equal(r.body.ok, true);
      assert.equal((await locByName(admin.token, 'Jackson')).geo_status, 'error');
    } finally { fake.mode = 'ok'; }
    await api('POST', '/api/travel/refresh', { token: admin.token, body: {} });
    assert.equal((await locByName(admin.token, 'Jackson')).geo_status, 'ok');
  });

  test('if the service fails, stored drive times are kept', async () => {
    const before = (await api('GET', '/api/travel/times', { token: emp.token })).body;
    fake.mode = 'fail-matrix';
    try {
      const r = await api('POST', '/api/travel/refresh', { token: admin.token, body: { force: true } });
      assert.equal(r.body.ok, false);
    } finally { fake.mode = 'ok'; }
    const t = (await api('GET', '/api/travel/times', { token: emp.token })).body;
    assert.deepEqual(t.minutes, before.minutes);
  });

  test('a refused key is reported plainly and changes nothing', async () => {
    fake.mode = 'unauthorized';
    try {
      const jackson = await locByName(admin.token, 'Jackson');
      await putLoc(admin.token, jackson, { address: '5 Jackson Ave' }); // needs a lookup
      const r = await api('POST', '/api/travel/refresh', { token: admin.token, body: {} });
      assert.equal(r.body.ok, false);
      assert.match(r.body.error, /key was refused/);
    } finally { fake.mode = 'ok'; }
    // Health is not affected by the drive-time service.
    const h = await fetch('http://127.0.0.1:3101/health').then(x => x.json());
    assert.equal(h.ok, true);
  });
});

describe('who sees drive times', () => {
  after(stopServer);

  test('TRAVEL_SHOW_TO blank: nobody, and lookups stay off without a key', async () => {
    await startServer({ TRAVEL_PROVIDER: 'disabled' });
    const emp = await login('ayman@local.test');
    const admin = await login('admin@local.test');
    assert.equal((await api('GET', '/api/travel/times', { token: emp.token })).body.enabled, false);
    const r = await api('POST', '/api/travel/refresh', { token: admin.token, body: {} });
    assert.equal(r.body.enabled, false);
    await stopServer();
  });

  test('TRAVEL_SHOW_TO with ids: only those people', async () => {
    const probe = await (async () => { await startServer({}); const u = await login('ayman@local.test'); await stopServer(); return u.user.id; })();
    await startServer({ TRAVEL_SHOW_TO: probe });
    const ayman = await login('ayman@local.test');
    const muzan = await login('muzan@local.test');
    assert.equal((await api('GET', '/api/travel/times', { token: ayman.token })).body.enabled, true);
    assert.equal((await api('GET', '/api/travel/times', { token: muzan.token })).body.enabled, false);
  });
});
