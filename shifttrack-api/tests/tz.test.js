// Reminder times across clock changes (utils/tz.js). Shifts are stored as
// local wall-clock time; reminders must fire at the right real moment in both
// summer and winter time, whatever the server's own clock is set to.
'use strict';

const { test, describe, afterEach } = require('node:test');
const assert = require('node:assert');
const tz = require('../utils/tz');

const NY = 'America/New_York';
const iso = ms => new Date(ms).toISOString();
const saved = process.env.APP_TIMEZONE;
afterEach(() => { if (saved === undefined) delete process.env.APP_TIMEZONE; else process.env.APP_TIMEZONE = saved; });

describe('offsets', () => {
  test('New York is 5 hours behind in winter and 4 in summer', () => {
    assert.strictEqual(tz.zoneOffsetMinutes(NY, Date.UTC(2026, 11, 6, 12)), -300);
    assert.strictEqual(tz.zoneOffsetMinutes(NY, Date.UTC(2026, 6, 6, 12)), -240);
  });
});

describe('local shift time -> real moment', () => {
  test('an 8 AM shift is 13:00 UTC in December and 12:00 UTC in July', () => {
    const sub = { timezone: NY };
    assert.strictEqual(iso(tz.localToUtcMs('2026-12-06', '08:00:00', sub)), '2026-12-06T13:00:00.000Z');
    assert.strictEqual(iso(tz.localToUtcMs('2026-07-06', '08:00', sub)), '2026-07-06T12:00:00.000Z');
  });

  test('THE BUG: a phone that saved summer time (240) is right in winter once a zone is known', () => {
    const stale = { tz_offset: 240 };                    // saved before Nov 1
    delete process.env.APP_TIMEZONE;
    // Old behaviour: an hour off (12:00 UTC = 7 AM local) in December.
    assert.strictEqual(iso(tz.localToUtcMs('2026-12-06', '08:00', stale)), '2026-12-06T12:00:00.000Z');
    // With the company zone set on the server, the same phone is right.
    process.env.APP_TIMEZONE = NY;
    assert.strictEqual(iso(tz.localToUtcMs('2026-12-06', '08:00', stale)), '2026-12-06T13:00:00.000Z');
  });

  test("the phone's own zone wins over the server's; a bad zone name is ignored", () => {
    process.env.APP_TIMEZONE = NY;
    assert.strictEqual(iso(tz.localToUtcMs('2026-12-06', '08:00', { timezone: 'America/Chicago' })), '2026-12-06T14:00:00.000Z');
    assert.strictEqual(iso(tz.localToUtcMs('2026-12-06', '08:00', { timezone: 'Not/AZone' })), '2026-12-06T13:00:00.000Z');
  });

  test('with no zone anywhere, the saved offset is used exactly as before', () => {
    delete process.env.APP_TIMEZONE;
    assert.strictEqual(iso(tz.localToUtcMs('2026-12-06', '08:00', { tz_offset: 300 })), '2026-12-06T13:00:00.000Z');
    assert.strictEqual(iso(tz.localToUtcMs('2026-12-06', '08:00', {})), '2026-12-06T08:00:00.000Z');
  });

  test('clock-change days: the spring-forward and fall-back mornings', () => {
    const sub = { timezone: NY };
    // Sun Mar 14, 2027: 2 AM jumps to 3 AM. 8 AM that day is already summer time.
    assert.strictEqual(iso(tz.localToUtcMs('2027-03-14', '08:00', sub)), '2027-03-14T12:00:00.000Z');
    // Sun Nov 7, 2027: back to winter time at 2 AM. 8 AM is winter time.
    assert.strictEqual(iso(tz.localToUtcMs('2027-11-07', '08:00', sub)), '2027-11-07T13:00:00.000Z');
    // An overnight shift starting the evening before the change is still right.
    assert.strictEqual(iso(tz.localToUtcMs('2027-11-06', '22:00', sub)), '2027-11-07T02:00:00.000Z');
  });

  test('a time that does not exist (spring-forward 2:30 AM) rolls forward to 3:30 AM', () => {
    const sub = { timezone: NY };
    assert.strictEqual(iso(tz.localToUtcMs('2027-03-14', '02:30', sub)), '2027-03-14T07:30:00.000Z'); // 3:30 AM EDT
    assert.strictEqual(iso(tz.localToUtcMs('2027-03-14', '01:59', sub)), '2027-03-14T06:59:00.000Z'); // still EST
    assert.strictEqual(iso(tz.localToUtcMs('2027-03-14', '03:00', sub)), '2027-03-14T07:00:00.000Z'); // EDT
  });

  test('a time that happens twice (fall-back 1:30 AM) uses the first one', () => {
    const sub = { timezone: NY };
    assert.strictEqual(iso(tz.localToUtcMs('2027-11-07', '01:30', sub)), '2027-11-07T05:30:00.000Z'); // 1:30 AM EDT
  });

  test('every hour of a whole year maps back to the same wall time (outside the spring gap)', () => {
    const sub = { timezone: NY };
    for (let t = Date.UTC(2027, 0, 1); t < Date.UTC(2028, 0, 1); t += 3600000) {
      const d = new Date(t), date = d.toISOString().slice(0, 10), hh = String(d.getUTCHours()).padStart(2, '0');
      if (date === '2027-03-14' && hh === '02') continue;          // doesn't exist that night
      const utc = tz.localToUtcMs(date, `${hh}:00`, sub);
      const back = new Date(utc + tz.zoneOffsetMinutes(NY, utc) * 60000).toISOString();
      assert.strictEqual(back.slice(0, 13), `${date}T${hh}`, `${date} ${hh}:00`);
    }
  });
});

describe("today's local date (for regular schedules)", () => {
  test('just after midnight UTC it is still the previous evening in New York', () => {
    const now = Date.UTC(2026, 11, 7, 3, 30);              // 10:30 PM Dec 6 in New York
    const local = new Date(tz.localNowMs(now, { timezone: NY }));
    assert.strictEqual(local.toISOString().slice(0, 10), '2026-12-06');
    assert.strictEqual(local.getUTCDay(), 0);              // Sunday
  });
});
