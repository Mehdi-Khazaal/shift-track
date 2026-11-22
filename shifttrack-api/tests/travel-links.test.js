// Unit tests for drive-time links between shifts at different houses
// (assets/js/travel-links.js). Display only; never feeds pay.
'use strict';

const { test, describe } = require('node:test');
const assert = require('node:assert');
const path = require('path');

require(path.resolve(__dirname, '../../assets/js/pay-engine.js'));
const DisplayBlocks = require(path.resolve(__dirname, '../../assets/js/display-blocks.js'));
const TravelLinks = require(path.resolve(__dirname, '../../assets/js/travel-links.js'));

const A = 'house-a', B = 'house-b', C = 'house-c', A2 = 'house-a-second-record';
// A->B 20 min, B->A 22 min (one-way streets), A and A2 are the same building.
const DRIVE = { [`${A}>${B}`]: 20, [`${B}>${A}`]: 22, [`${A}>${A2}`]: 0, [`${A2}>${A}`]: 0, [`${B}>${C}`]: 15 };
const drive = (f, t) => (DRIVE[`${f}>${t}`] ?? null);

let seq = 0;
const s = (date, start, end, locationId, extra) =>
  Object.assign({ id: `s${++seq}`, locationId, date, start, end, isBase: false }, extra || {});

const SAT = '2026-11-21', SUN = '2026-11-22';
const linksFor = (parts, opts) => {
  const blocks = DisplayBlocks.build(parts);
  return { blocks, links: TravelLinks.links(blocks, drive, opts) };
};
const only = ({ links }) => { assert.strictEqual(links.size, 1); return [...links.values()][0]; };

describe('when a drive time shows', () => {
  test('shifts that touch at different houses: "touch", with the drive time', () => {
    const l = only(linksFor([s(SAT, '08:00', '16:00', A), s(SAT, '16:00', '23:00', B)]));
    assert.strictEqual(l.gapMin, 0);
    assert.strictEqual(l.driveMin, 20);
    assert.strictEqual(l.kind, 'touch');
    assert.strictEqual(l.fromLocationId, A);
    assert.strictEqual(l.toLocationId, B);
  });

  test('a gap shorter than the drive is "tight"; a gap that covers it is "ok"', () => {
    assert.strictEqual(only(linksFor([s(SAT, '08:00', '16:00', A), s(SAT, '16:15', '23:00', B)])).kind, 'tight');
    assert.strictEqual(only(linksFor([s(SAT, '08:00', '16:00', A), s(SAT, '16:45', '23:00', B)])).kind, 'ok');
  });

  test('direction matters: B to A uses the B->A time', () => {
    assert.strictEqual(only(linksFor([s(SAT, '08:00', '16:00', B), s(SAT, '16:00', '23:00', A)])).driveMin, 22);
  });

  test('a gap of exactly 2 hours still shows; 2 hours and 1 minute does not', () => {
    assert.strictEqual(linksFor([s(SAT, '08:00', '14:00', A), s(SAT, '16:00', '23:00', B)]).links.size, 1);
    assert.strictEqual(linksFor([s(SAT, '08:00', '14:00', A), s(SAT, '16:01', '23:00', B)]).links.size, 0);
  });

  test('overnight: a shift ending at midnight, then another house from midnight', () => {
    const l = only(linksFor([s(SAT, '16:00', '00:00', A), s(SUN, '00:00', '08:00', B)]));
    assert.strictEqual(l.kind, 'touch');
    assert.strictEqual(l.to.date, SUN);
  });

  test('a combined same-house stretch, then another house: one link, from the end of the stretch', () => {
    const r = linksFor([s(SAT, '08:00', '12:00', A), s(SAT, '12:00', '16:00', A), s(SAT, '16:30', '23:00', B)]);
    assert.strictEqual(r.blocks.length, 2);
    const l = only(r);
    assert.strictEqual(l.gapMin, 30);
    assert.strictEqual(l.from.parts.length, 2);
  });

  test('three houses in a row give two links', () => {
    const r = linksFor([s(SAT, '06:00', '10:00', A), s(SAT, '10:00', '14:00', B), s(SAT, '14:00', '18:00', C)]);
    assert.deepStrictEqual([...r.links.keys()], [1, 2]);
  });

  test('regular (base) and logged shifts link the same way', () => {
    const r = linksFor([s(SAT, '08:00', '16:00', A, { isBase: true }), s(SAT, '16:00', '23:00', B)]);
    assert.strictEqual(r.links.size, 1);
  });
});

describe('when nothing shows', () => {
  test('the same house (they are one combined block anyway)', () => {
    assert.strictEqual(linksFor([s(SAT, '08:00', '16:00', A), s(SAT, '16:00', '23:00', A)]).links.size, 0);
  });

  test('two location records in the same building (drive time 0)', () => {
    assert.strictEqual(linksFor([s(SAT, '08:00', '16:00', A), s(SAT, '16:00', '23:00', A2)]).links.size, 0);
  });

  test('no known drive time (address missing or not found)', () => {
    assert.strictEqual(linksFor([s(SAT, '08:00', '16:00', A), s(SAT, '16:00', '23:00', C)]).links.size, 0);
  });

  test('overlapping shifts', () => {
    assert.strictEqual(linksFor([s(SAT, '08:00', '16:00', A), s(SAT, '15:00', '23:00', B)]).links.size, 0);
  });

  test('a later shift overlapping the gap makes it ambiguous', () => {
    // A ends 12:00; B runs 10:00-18:00 (overlaps); C at 18:00 links from B only.
    const r = linksFor([s(SAT, '08:00', '12:00', A), s(SAT, '10:00', '18:00', B), s(SAT, '18:00', '22:00', C)]);
    assert.deepStrictEqual([...r.links.values()].map(l => [l.fromLocationId, l.toLocationId]), [[B, C]]);
  });

  test('two earlier shifts ending at the same minute', () => {
    const r = linksFor([s(SAT, '08:00', '16:00', A), s(SAT, '09:00', '16:00', C), s(SAT, '16:00', '23:00', B)]);
    assert.strictEqual(r.links.size, 0);
  });

  test('a block the caller skips (leave that day)', () => {
    const r = linksFor([s(SAT, '08:00', '16:00', A), s(SAT, '16:00', '23:00', B)],
      { skip: b => b.locationId === B });
    assert.strictEqual(r.links.size, 0);
  });

  test('inputs are not modified', () => {
    const parts = [s(SAT, '08:00', '16:00', A), s(SAT, '16:00', '23:00', B)];
    const before = JSON.stringify(parts);
    linksFor(parts);
    assert.strictEqual(JSON.stringify(parts), before);
  });
});

test('formatGap', () => {
  assert.strictEqual(TravelLinks.formatGap(45), '45 min');
  assert.strictEqual(TravelLinks.formatGap(60), '1 hr');
  assert.strictEqual(TravelLinks.formatGap(90), '1 hr 30 min');
});
