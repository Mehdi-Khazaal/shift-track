// Unit tests for the openrouteservice drive-time adapter's pure parts
// (utils/travelProvider.js). No network: nothing here calls the real service.
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const P = require('../utils/travelProvider');

test('matrix requests are split to stay under 3,500 origin x destination pairs', () => {
  assert.deepStrictEqual(P.planChunks(0), []);
  assert.deepStrictEqual(P.planChunks(44), [[0, 44]]);             // 1,936: one request
  assert.deepStrictEqual(P.planChunks(59), [[0, 59]]);             // 3,481
  assert.deepStrictEqual(P.planChunks(60), [[0, 58], [58, 60]]);   // 58 x 60 = 3,480
  for (const n of [1, 7, 60, 100, 250]) {
    const chunks = P.planChunks(n);
    assert.strictEqual(chunks[0][0], 0);
    assert.strictEqual(chunks[chunks.length - 1][1], n);
    for (const [a, b] of chunks) assert.ok((b - a) * n <= 3500);
  }
});

test('the service stays off unless TRAVEL_PROVIDER=ors AND a key is set', () => {
  const save = { p: process.env.TRAVEL_PROVIDER, k: process.env.ORS_API_KEY };
  try {
    process.env.TRAVEL_PROVIDER = 'disabled'; process.env.ORS_API_KEY = 'k';
    assert.strictEqual(P.isEnabled(), false);
    process.env.TRAVEL_PROVIDER = 'ors'; process.env.ORS_API_KEY = '  ';
    assert.strictEqual(P.isEnabled(), false);
    process.env.ORS_API_KEY = 'k';
    assert.strictEqual(P.isEnabled(), true);
  } finally {
    if (save.p === undefined) delete process.env.TRAVEL_PROVIDER; else process.env.TRAVEL_PROVIDER = save.p;
    if (save.k === undefined) delete process.env.ORS_API_KEY; else process.env.ORS_API_KEY = save.k;
  }
});
