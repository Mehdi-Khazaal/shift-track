// Who is on shift right now (assets/js/now-view.js), for the admin "Now" tab.
'use strict';

const { test, describe } = require('node:test');
const assert = require('node:assert');
const path = require('path');

const PE = require(path.resolve(__dirname, '../../assets/js/pay-engine.js'));
const NowView = require(path.resolve(__dirname, '../../assets/js/now-view.js'));

const A = 'house-a', B = 'house-b', C = 'house-c', D = 'house-d';
const locations = [A, B, C, D].map(id => ({ id, name: id }));
const ali = { id: 'u1', name: 'Ali', position: 'DSP' };
const sam = { id: 'u2', name: 'Sam', position: 'SRC' };
const zoe = { id: 'u3', name: 'Zoe', is_active: false };

// Sunday Dec 6, 2026 (local time), 2:30 PM.
const NOW = new Date(2026, 11, 6, 14, 30);
const TODAY = '2026-12-06', YESTERDAY = '2026-12-05', TOMORROW = '2026-12-07';

function run(extra) {
  return NowView.build({ now: NOW, users: [ali, sam, zoe], locations, payWeekOf: () => 1, ...extra });
}
const h = (m, id) => m.houses.find(x => x.location.id === id);
const names = list => list.map(p => p.user.name);
const until = (m, p) => NowView.clockOf(p.endAbs, m.nowAbs);

describe('who is on now', () => {
  test('a logged shift covering now, with its end time', () => {
    const m = run({ shiftsByUser: { u1: [{ date: TODAY, start: '08:00', end: '16:00', locationId: A }] } });
    assert.deepStrictEqual(names(h(m, A).onNow), ['Ali']);
    assert.deepStrictEqual(until(m, h(m, A).onNow[0]), { time: '16:00', dayOffset: 0 });
    assert.strictEqual(h(m, A).status, 'on');
  });

  test("an overnight regular shift from last night still on this morning", () => {
    const morning = new Date(2026, 11, 6, 7, 0);
    const m = NowView.build({ now: morning, users: [ali], locations, payWeekOf: () => 1,
      basesByUser: { u1: [{ week: 1, day: 6, start: '22:00', end: '08:00', locationId: B }] } }); // Saturday night
    assert.deepStrictEqual(names(h(m, B).onNow), ['Ali']);
    assert.deepStrictEqual(until(m, h(m, B).onNow[0]), { time: '08:00', dayOffset: 0 });
  });

  test('back-to-back shifts at the same house: "until" is the end of the stretch', () => {
    const m = run({ shiftsByUser: { u1: [
      { date: TODAY, start: '08:00', end: '16:00', locationId: A },
      { date: TODAY, start: '16:00', end: '00:00', locationId: A },
    ] } });
    assert.strictEqual(h(m, A).onNow.length, 1);
    assert.deepStrictEqual(until(m, h(m, A).onNow[0]), { time: '00:00', dayOffset: 1 });
  });

  test('going straight on to another house: on now at one, starting soon at the other', () => {
    const m = run({ shiftsByUser: { u1: [
      { date: TODAY, start: '08:00', end: '16:00', locationId: A },
      { date: TODAY, start: '16:00', end: '22:00', locationId: B },
    ] } });
    assert.deepStrictEqual(names(h(m, A).onNow), ['Ali']);
    assert.deepStrictEqual(names(h(m, B).soon), ['Ali']);
    assert.strictEqual(h(m, B).status, 'empty', 'nobody there yet, but app staff work it');
  });

  test('"starting soon" means within 2 hours, not later', () => {
    const m = run({ shiftsByUser: {
      u1: [{ date: TODAY, start: '16:30', end: '23:00', locationId: A }],   // in 2 h
      u2: [{ date: TODAY, start: '16:31', end: '23:00', locationId: A }],   // in 2 h 1 min
    } });
    assert.deepStrictEqual(names(h(m, A).soon), ['Ali']);
  });

  test('the same hours entered twice (regular and logged) count once', () => {
    const m = run({
      shiftsByUser: { u1: [{ date: TODAY, start: '08:00', end: '16:00', locationId: A }] },
      basesByUser: { u1: [{ week: 1, day: 0, start: '08:00', end: '16:00', locationId: A }] },
    });
    assert.strictEqual(h(m, A).onNow.length, 1);
  });
});

describe('who is not on now', () => {
  test('a regular shift on a cancelled date', () => {
    const m = run({
      basesByUser: { u1: [{ week: 1, day: 0, start: '08:00', end: '16:00', locationId: A }] },
      suppressedByUser: { u1: new Set([TODAY]) },
    });
    assert.deepStrictEqual(h(m, A).onNow, []);
    assert.strictEqual(h(m, A).status, 'empty', 'still a house app staff work');
  });

  test('a whole day of approved leave removes that day', () => {
    const m = run({
      shiftsByUser: { u1: [{ date: TODAY, start: '08:00', end: '16:00', locationId: A }] },
      leaveByUser: { u1: [{ date: TODAY + 'T00:00:00.000Z', start_time: null, end_time: null }] },
    });
    assert.deepStrictEqual(h(m, A).onNow, []);
  });

  test('leave with times removes the person only while it covers', () => {
    const shiftsByUser = { u1: [{ date: TODAY, start: '08:00', end: '18:00', locationId: A }] };
    const leaveByUser = { u1: [{ date: TODAY, start_time: '12:00:00', end_time: '15:00:00' }] };
    assert.deepStrictEqual(h(run({ shiftsByUser, leaveByUser }), A).onNow, []);
    const later = NowView.build({ now: new Date(2026, 11, 6, 15, 30), users: [ali], locations, payWeekOf: () => 1, shiftsByUser, leaveByUser });
    assert.deepStrictEqual(names(h(later, A).onNow), ['Ali']);
  });

  test('leave later in the shift: "until" is when they leave, and their return shows as next', () => {
    const m = run({
      shiftsByUser: { u1: [{ date: TODAY, start: '08:00', end: '18:00', locationId: A }] },
      leaveByUser: { u1: [{ date: TODAY, start_time: '15:00:00', end_time: '16:00:00' }] },
    });
    assert.deepStrictEqual(until(m, h(m, A).onNow[0]), { time: '15:00', dayOffset: 0 });
    assert.deepStrictEqual(names(h(m, A).soon), ['Ali']);
    assert.deepStrictEqual(NowView.clockOf(h(m, A).soon[0].startAbs, m.nowAbs), { time: '16:00', dayOffset: 0 });
  });

  test('a call-off entered as hours (no times) takes the first hours of the day, like pay does', () => {
    const shiftsByUser = { u1: [{ date: TODAY, start: '13:00', end: '21:00', locationId: A }] };
    const leaveByUser = { u1: [{ date: TODAY, start_time: null, end_time: null, hours_requested: '2.00' }] };
    const m = run({ shiftsByUser, leaveByUser });                       // 2:30 PM: still within the first 2 h
    assert.deepStrictEqual(h(m, A).onNow, []);
    assert.deepStrictEqual(NowView.clockOf(h(m, A).soon[0].startAbs, m.nowAbs), { time: '15:00', dayOffset: 0 });
    const later = NowView.build({ now: new Date(2026, 11, 6, 15, 30), users: [ali], locations, payWeekOf: () => 1, shiftsByUser, leaveByUser });
    assert.deepStrictEqual(names(h(later, A).onNow), ['Ali']);
    // A call-off as long as the shift removes it completely.
    const full = run({ shiftsByUser, leaveByUser: { u1: [{ date: TODAY, hours_requested: '8' }] } });
    assert.deepStrictEqual(h(full, A).onNow, []);
    assert.deepStrictEqual(h(full, A).soon, []);
  });

  test('inactive employees never count', () => {
    const m = run({ shiftsByUser: { u3: [{ date: TODAY, start: '08:00', end: '16:00', locationId: A }] } });
    assert.deepStrictEqual(h(m, A).onNow, []);
    assert.strictEqual(h(m, A).status, 'other');
  });

  test('a shift that ended or starts tomorrow afternoon', () => {
    const m = run({ shiftsByUser: { u1: [
      { date: TODAY, start: '06:00', end: '14:00', locationId: A },
      { date: TOMORROW, start: '15:00', end: '23:00', locationId: B },
    ] } });
    assert.deepStrictEqual(h(m, A).onNow, []);
    assert.deepStrictEqual(h(m, B).soon, []);
  });
});

describe('which houses count as empty', () => {
  test('tracked: worked in the last 4 weeks, or on a regular schedule; others are "other"', () => {
    const m = run({
      shiftsByUser: { u1: [{ date: '2026-11-15', start: '08:00', end: '16:00', locationId: A }] },   // 3 weeks ago
      basesByUser: { u2: [{ week: 2, day: 3, start: '08:00', end: '16:00', locationId: B }] },
    });
    assert.strictEqual(h(m, A).status, 'empty');
    assert.strictEqual(h(m, B).status, 'empty');
    assert.strictEqual(h(m, C).status, 'other');
    const old = run({ shiftsByUser: { u1: [{ date: '2026-10-01', start: '08:00', end: '16:00', locationId: D }] } });
    assert.strictEqual(h(old, D).status, 'other', 'more than 4 weeks ago');
  });

  test('counts for the header', () => {
    const m = run({
      shiftsByUser: { u1: [{ date: TODAY, start: '08:00', end: '16:00', locationId: A }], u2: [{ date: TODAY, start: '15:00', end: '23:00', locationId: B }] },
      basesByUser: { u2: [{ week: 1, day: 1, start: '08:00', end: '16:00', locationId: C }] },
    });
    assert.deepStrictEqual(m.counts, { people: 1, housesOn: 1, empty: 2, soon: 1, other: 1 });
  });
});

test('search matches a house or a person, any order, any case', () => {
  const m = run({ shiftsByUser: { u1: [{ date: TODAY, start: '08:00', end: '16:00', locationId: A }] } });
  assert.strictEqual(NowView.matches(h(m, A), 'ali'), true);
  assert.strictEqual(NowView.matches(h(m, A), 'HOUSE-A'), true);
  assert.strictEqual(NowView.matches(h(m, B), 'ali'), false);
  assert.strictEqual(NowView.matches(h(m, B), ''), true);
});

test('clockOf gives the clock time and how many days from today', () => {
  const nowAbs = NowView.absOf(NOW);
  assert.deepStrictEqual(NowView.clockOf(nowAbs, nowAbs), { time: '14:30', dayOffset: 0 });
  assert.deepStrictEqual(NowView.clockOf(PE.absRange({ date: TODAY, start: '22:00', end: '06:00' }).end, nowAbs), { time: '06:00', dayOffset: 1 });
  assert.strictEqual(NowView.clockOf(PE.absRange({ date: YESTERDAY, start: '08:00', end: '09:00' }).start, nowAbs).dayOffset, -1);
});

test('a 24/7 house with all staff on the app shows as empty when nobody is on', () => {
  const m = NowView.build({ now: NOW, users: [], locations, payWeekOf: () => 1, needs247: l => l.id === D });
  assert.strictEqual(m.houses.find(h => h.location.id === D).status, 'empty');
  assert.strictEqual(m.houses.find(h => h.location.id === C).status, 'other');
});
