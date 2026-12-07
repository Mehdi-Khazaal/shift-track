// Command center numbers (assets/js/command-view.js): 7-day coverage, the
// action queue and data health.
'use strict';

const { test, describe } = require('node:test');
const assert = require('node:assert');
const path = require('path');

require(path.resolve(__dirname, '../../assets/js/pay-engine.js'));
require(path.resolve(__dirname, '../../assets/js/now-view.js'));
const CV = require(path.resolve(__dirname, '../../assets/js/command-view.js'));

const A = 'house-a', B = 'house-b', C = 'house-c';
const locations = [
  { id: A, name: 'Aspen', lat: 40.1, lng: -79.9, region_id: 'r1' },
  { id: B, name: 'Birch', lat: 40.2, lng: -79.8, region_id: 'r1' },
  { id: C, name: 'Cedar', lat: null, lng: null, region_id: null },
];
const ali = { id: 'u1', name: 'Ali', location_id: A };
const sam = { id: 'u2', name: 'Sam', location_id: B };
const boss = { id: 'u9', name: 'Boss', role: 'admin' };

// Sunday Dec 6, 2026 (local time), 2:30 PM.
const NOW = new Date(2026, 11, 6, 14, 30);
const TODAY = '2026-12-06', TOMORROW = '2026-12-07', WED = '2026-12-09';

const base = extra => ({ now: NOW, users: [ali, sam], locations, payWeekOf: () => 1, ...extra });
const house = (cov, id) => cov.houses.find(h => h.location.id === id);
const kinds = day => day.segs.map(s => `${s.kind} ${s.from}-${s.to}`);

describe('7-day coverage', () => {
  test('scheduled time shows as covered, by day, with an overnight shift split at midnight', () => {
    const cov = CV.coverage(base({ shiftsByUser: { u1: [{ date: TODAY, start: '22:00', end: '08:00', locationId: A }] } }));
    assert.strictEqual(cov.dates.length, 7);
    const h = house(cov, A);
    assert.deepStrictEqual(kinds(h.days[0]), ['on 1320-1440']);
    assert.deepStrictEqual(kinds(h.days[1]), ['on 0-480']);
    assert.strictEqual(h.problems, 0);
  });

  test('time with no app staff is not a problem', () => {
    const cov = CV.coverage(base({ shiftsByUser: { u1: [{ date: TODAY, start: '08:00', end: '12:00', locationId: A }] } }));
    assert.strictEqual(house(cov, A).problems, 0);
    assert.strictEqual(cov.problems, 0);
  });

  test('approved leave that leaves nobody: "lost" time, named in lostItems', () => {
    const cov = CV.coverage(base({
      shiftsByUser: { u1: [{ date: TOMORROW, start: '14:00', end: '22:00', locationId: A }] },
      leaveByUser: { u1: [{ date: TOMORROW, start_time: null, end_time: null, hours_requested: '8' }] },
    }));
    const h = house(cov, A);
    assert.deepStrictEqual(kinds(h.days[1]), ['lost 840-1320']);
    assert.strictEqual(h.problems, 1);
    assert.strictEqual(cov.lostItems.length, 1);
    assert.strictEqual(cov.lostItems[0].user.name, 'Ali');
  });

  test('leave is not lost time when someone else from the app is there', () => {
    const cov = CV.coverage(base({
      shiftsByUser: {
        u1: [{ date: TOMORROW, start: '14:00', end: '22:00', locationId: A }],
        u2: [{ date: TOMORROW, start: '14:00', end: '18:00', locationId: A }],
      },
      leaveByUser: { u1: [{ date: TOMORROW, start_time: '14:00:00', end_time: '22:00:00' }] },
    }));
    assert.deepStrictEqual(kinds(house(cov, A).days[1]), ['on 840-1080', 'lost 1080-1320'], 'only the part Sam does not cover');
  });

  test('an open shift nobody has taken is a problem; a filled one is not', () => {
    const open = { id: 'o1', location_id: B, date: WED, start_time: '22:00:00', end_time: '06:00:00', status: 'open' };
    const cov = CV.coverage(base({ openShifts: [open, { ...open, id: 'o2', date: TOMORROW, status: 'claimed' }] }));
    const h = house(cov, B);
    assert.deepStrictEqual(kinds(h.days[3]), ['open 1320-1440']);
    assert.deepStrictEqual(kinds(h.days[4]), ['open 0-360']);
    assert.strictEqual(h.problems, 1, 'one overnight open shift is one problem, not one per day');
    assert.strictEqual(cov.openItems.length, 1);

    const covered = CV.coverage(base({ openShifts: [open], shiftsByUser: { u2: [{ date: WED, start: '22:00', end: '06:00', locationId: B }] } }));
    assert.strictEqual(house(covered, B).problems, 0);
  });

  test('houses app staff never work are left out; the most problems come first', () => {
    const cov = CV.coverage(base({
      shiftsByUser: { u1: [{ date: TODAY, start: '08:00', end: '16:00', locationId: A }], u2: [{ date: TOMORROW, start: '08:00', end: '16:00', locationId: B }] },
      leaveByUser: { u2: [{ date: TOMORROW }] },
    }));
    assert.deepStrictEqual(cov.houses.map(h => h.location.name), ['Birch', 'Aspen']);
  });

  test('the per-house 24/7 switch turns every uncovered hour into a gap', () => {
    const cov = CV.coverage(base({
      shiftsByUser: { u1: [{ date: TODAY, start: '08:00', end: '16:00', locationId: A }] },
      needs247: loc => loc.id === A,
    }));
    const h = house(cov, A);
    assert.strictEqual(h.needs247, true);
    assert.deepStrictEqual(kinds(h.days[0]), ['gap 0-480', 'on 480-960', 'gap 960-1440']);
    assert.deepStrictEqual(kinds(h.days[1]), ['gap 0-1440']);
  });
});

describe('action queue', () => {
  test('most urgent first: lost time now, open shift soon, leave soon, overtime, swaps', () => {
    const opts = base({
      shiftsByUser: { u1: [{ date: TODAY, start: '13:00', end: '21:00', locationId: A }], u2: [{ date: WED, start: '08:00', end: '16:00', locationId: B }] },
      leaveByUser: { u1: [{ date: TODAY, start_time: null, end_time: null, hours_requested: '8' }] },
      openShifts: [
        { id: 'o1', location_id: B, date: TOMORROW, start_time: '22:00:00', end_time: '06:00:00', status: 'open', claims: [], deadline: '2026-12-07T12:00:00' },
        { id: 'o2', location_id: B, date: '2026-12-20', start_time: '08:00:00', end_time: '16:00:00', status: 'open', claims: [{ response: 'claimed' }] },
        { id: 'o3', location_id: B, date: '2026-12-05', start_time: '08:00:00', end_time: '16:00:00', status: 'open', claims: [] },
      ],
      pendingLeave: [
        { id: 'l1', user_id: 'u2', date: '2026-12-30T00:00:00.000Z', hours_requested: '8' },
        { id: 'l2', user_id: 'u2', date: WED + 'T00:00:00.000Z', hours_requested: '8' },
      ],
      swaps: [{ id: 's1', status: 'pending', initiator_date: '2026-12-10' }, { id: 's2', status: 'accepted', initiator_date: '2026-12-08' }],
      otRisk: [{ user: sam, hours: 46, ot: 6 }],
    });
    opts.coverage = CV.coverage(opts);
    const q = CV.queue(opts);
    assert.deepStrictEqual(q.map(i => i.kind + ':' + (i.shift?.id || i.request?.id || i.swap?.id || i.user?.name)),
      ['cover:Ali', 'open:o1', 'leave:l2', 'ot:Sam', 'open:o2', 'leave:l1', 'swap:s1']);
    assert.strictEqual(q[0].isNow, true);
    assert.strictEqual(q[1].urgent, true);
    // The soon leave request knows which shift it would take Sam off.
    assert.deepStrictEqual(q[2].affects.map(p => p.locationId), [B]);
    assert.strictEqual(q[2].daysAway, 3);
  });

  test('leave for set hours shows the shifts those hours overlap, overnight ones included', () => {
    const opts = base({
      shiftsByUser: { u2: [
        { date: TOMORROW, start: '22:00', end: '08:00', locationId: B },   // Mon 10 PM - Tue 8 AM
        { date: '2026-12-08', start: '22:00', end: '06:00', locationId: A }, // Tue 10 PM, not touched
      ] },
      pendingLeave: [{ id: 'l1', user_id: 'u2', date: '2026-12-08', start_time: '00:00:00', end_time: '04:00:00', hours_requested: '4' }],
    });
    opts.coverage = CV.coverage(opts);
    const leave = CV.queue(opts).find(i => i.kind === 'leave');
    assert.deepStrictEqual(leave.affects.map(p => p.locationId), [B]);
  });

  test('lost time already over, or more than 48 hours away, is not in the queue', () => {
    const opts = base({
      shiftsByUser: { u1: [{ date: TODAY, start: '06:00', end: '10:00', locationId: A }, { date: WED, start: '08:00', end: '16:00', locationId: A }] },
      leaveByUser: { u1: [{ date: TODAY }, { date: WED }] },
    });
    opts.coverage = CV.coverage(opts);
    assert.strictEqual(opts.coverage.lostItems.length, 2, 'both show in the grid');
    assert.deepStrictEqual(CV.queue(opts), []);
  });
});

test('data health: houses with no pin, active staff with no home house, houses with no region', () => {
  const h = CV.health(base({
    users: [ali, { id: 'u3', name: 'Zed' }, { id: 'u4', name: 'Old', is_active: false }, boss],
    regions: [{ id: 'r1', name: 'North' }],
  }));
  assert.deepStrictEqual(h.map(x => [x.key, x.tone, x.names.join(',')]), [
    ['pins', 'info', 'Cedar'],
    ['home', 'warn', 'Zed'],
    ['region', 'info', 'Cedar'],
  ]);
});

test('union and subtract', () => {
  assert.deepStrictEqual(CV.union([[5, 9], [1, 3], [2, 4], [9, 10]]), [[1, 4], [5, 10]]);
  assert.deepStrictEqual(CV.subtract([[0, 10]], [[2, 3], [5, 7]]), [[0, 2], [3, 5], [7, 10]]);
  assert.deepStrictEqual(CV.subtract([[0, 10]], [[0, 10]]), []);
});

describe('coverage for any range, with who works it', () => {
  test('starts on the date asked for and names the people, overnight shifts split by day', () => {
    const cov = CV.coverage(base({
      from: WED, days: 2,
      shiftsByUser: { u1: [{ date: WED, start: '22:00', end: '06:00', locationId: A }] },
    }));
    assert.deepStrictEqual(cov.dates, [WED, '2026-12-10']);
    const h = house(cov, A);
    assert.deepStrictEqual(h.days[0].people.map(p => [p.user.name, p.from, p.to]), [['Ali', 1320, 1440]]);
    assert.deepStrictEqual(h.days[1].people.map(p => [p.user.name, p.from, p.to]), [['Ali', 0, 360]]);
  });

  test('lost time says whose leave it was; open time says which open shift', () => {
    const open = { id: 'o9', location_id: B, date: TOMORROW, start_time: '08:00:00', end_time: '16:00:00', status: 'open' };
    const cov = CV.coverage(base({
      shiftsByUser: { u1: [{ date: TOMORROW, start: '14:00', end: '22:00', locationId: A }] },
      leaveByUser: { u1: [{ date: TOMORROW }] },
      openShifts: [open],
    }));
    assert.deepStrictEqual(house(cov, A).days[1].lostBy.map(x => [x.user.name, x.from, x.to]), [['Ali', 840, 1320]]);
    assert.deepStrictEqual(house(cov, B).days[1].openBy.map(x => [x.shift.id, x.from, x.to]), [['o9', 480, 960]]);
  });
});

describe('shift changes', () => {
  test('arrivals and departures in the next 12 hours, and a departure that leaves a house empty', () => {
    const ev = CV.changes(base({
      shiftsByUser: {
        u1: [{ date: TODAY, start: '08:00', end: '16:00', locationId: A }, { date: TODAY, start: '16:00', end: '22:00', locationId: B }],
        u2: [{ date: TODAY, start: '15:00', end: '23:00', locationId: A }, { date: TOMORROW, start: '07:00', end: '15:00', locationId: A }],
      },
    }));
    assert.deepStrictEqual(ev.map(e => `${e.location.name} ${e.at % 1440} in:${e.ins.map(u => u.name)} out:${e.outs.map(u => u.name)}${e.leavesEmpty ? ' EMPTY' : ''}`), [
      'Aspen 900 in:Sam out:',
      'Aspen 960 in: out:Ali',
      'Birch 960 in:Ali out:',
      'Birch 1320 in: out:Ali EMPTY',
      'Aspen 1380 in: out:Sam EMPTY',
    ]);
    const last = ev[ev.length - 1];
    assert.strictEqual(last.nextUser.name, 'Sam', 'next at Aspen is Sam tomorrow morning');
    assert.strictEqual(last.nextAt % 1440, 420);
  });
});

test('an overnight open shift whose hours in the range are covered is not a problem there', () => {
  const open = { id: 'o5', location_id: B, date: TOMORROW, start_time: '22:00:00', end_time: '06:00:00', status: 'open' };
  const opts = base({ from: '2026-12-08', days: 1, openShifts: [open],
    shiftsByUser: { u2: [{ date: '2026-12-08', start: '00:00', end: '08:00', locationId: B }] } });
  const cov = CV.coverage(opts);
  assert.strictEqual(cov.openItems.length, 0);
  assert.strictEqual(house(cov, B).problems, 0);
  assert.deepStrictEqual(house(cov, B).days[0].openBy, []);
});

test('a house with no staff is listed for an open shift only in a range that holds it', () => {
  const open = { id: 'o6', location_id: C, date: TOMORROW, start_time: '08:00:00', end_time: '16:00:00', status: 'open' };
  const inRange = CV.coverage(base({ openShifts: [open] }));
  assert.ok(house(inRange, C), 'listed in the week that has the open shift');
  assert.strictEqual(house(inRange, C).problems, 1);
  const later = CV.coverage(base({ from: '2026-12-20', openShifts: [open] }));
  assert.strictEqual(house(later, C), undefined, 'not listed in a week without it');
});

describe('24/7 houses with all staff on the app', () => {
  const only = id => l => l.id === id;

  test('a house with nobody scheduled is listed, with the whole range as one gap', () => {
    const cov = CV.coverage(base({ needs247: only(C) }));
    const h = house(cov, C);
    assert.ok(h, 'listed even with no staff');
    assert.strictEqual(h.needs247, true);
    assert.strictEqual(h.problems, 1);
    assert.strictEqual(cov.gapItems.length, 1);
    assert.deepStrictEqual(kinds(h.days[0]), ['gap 0-1440']);
  });

  test('the hours around a shift are gaps; the shift itself is not', () => {
    const cov = CV.coverage(base({ days: 1, needs247: only(A),
      shiftsByUser: { u1: [{ date: TODAY, start: '08:00', end: '16:00', locationId: A }] } }));
    assert.deepStrictEqual(kinds(house(cov, A).days[0]), ['gap 0-480', 'on 480-960', 'gap 960-1440']);
    assert.strictEqual(house(cov, A).problems, 2);
    // Houses without the switches are unchanged: no gaps.
    assert.strictEqual(cov.gapItems.every(x => x.location.id === A), true);
  });

  test('a gap happening now goes to the top of the action queue', () => {
    const opts = base({ days: 1, needs247: only(A),
      shiftsByUser: { u1: [{ date: TODAY, start: '08:00', end: '14:00', locationId: A }] } });
    const q = CV.queue({ ...opts, coverage: CV.coverage(opts) });
    assert.strictEqual(q[0].kind, 'gap');
    assert.strictEqual(q[0].isNow, true);
    assert.strictEqual(q[0].location.id, A);
  });
});
