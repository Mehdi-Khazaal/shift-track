// Unit tests for the U.S. Census address lookup's pure parts
// (utils/geocodeCensus.js). No network: nothing here calls the real service.
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const C = require('../utils/geocodeCensus');

test('official addresses are made readable, state and ZIP kept together', () => {
  assert.strictEqual(C.prettyAddress('1600 PENNSYLVANIA AVE NW, WASHINGTON, DC, 20500'), '1600 Pennsylvania Ave NW, Washington, DC 20500');
  assert.strictEqual(C.prettyAddress('5281 STATE RTE 136, SOMEWHERE, PA, 15601'), '5281 State Rte 136, Somewhere, PA 15601');
  assert.strictEqual(C.prettyAddress('12 S 4TH ST, TOWN, PA, 15000'), '12 S 4th St, Town, PA 15000');
  assert.strictEqual(C.prettyAddress(''), '');
});

test('the ZIP code is dropped only from the end', () => {
  assert.strictEqual(C.withoutZip('88 Mt Pleasant Rd, Mount Pleasant, PA 15666'), '88 Mt Pleasant Rd, Mount Pleasant, PA');
  assert.strictEqual(C.withoutZip('88 Mt Pleasant Rd, Mount Pleasant, PA, 15666-1234'), '88 Mt Pleasant Rd, Mount Pleasant, PA');
  assert.strictEqual(C.withoutZip('12345 Main St, Town, PA'), null, 'a 5-digit house number is not a ZIP');
  assert.strictEqual(C.withoutZip('5 Jackson Ave'), null);
});

test('house numbers, including one followed by a comma', () => {
  assert.strictEqual(C.houseNumber('414 Grant St'), '414');
  assert.strictEqual(C.houseNumber('123, Azalea Dr, Town, PA'), '123');
  assert.strictEqual(C.houseNumber('Main St'), null);
});

test('toPlace reads x as longitude and y as latitude, and rejects nonsense', () => {
  assert.deepStrictEqual(C.toPlace({ matchedAddress: '414 GRANT ST, PITTSBURGH, PA, 15219', coordinates: { x: -79.99731, y: 40.43839 } }),
    { lat: 40.43839, lng: -79.99731, label: '414 Grant St, Pittsburgh, PA 15219' });
  assert.strictEqual(C.toPlace({ coordinates: { x: -79, y: 95 } }), null);
  assert.strictEqual(C.toPlace({}), null);
});
