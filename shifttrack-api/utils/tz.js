// Turning a shift's local date and time into a real moment, for reminders.
//
// Shifts are stored as wall-clock time ("2026-12-06", "08:00"). Each phone
// that turned reminders on used to save only a fixed offset from UTC (240 for
// summer time in the East), which went stale at the clock change: after
// Nov 1, 2026 three phones got every reminder an hour early. A time zone NAME
// ("America/New_York") stays right all year, so reminders now use, in order:
//   1. the phone's own zone, sent when reminders are turned on or re-timed;
//   2. APP_TIMEZONE from .env, the company's zone (fixes existing phones with
//      nothing for anyone to change);
//   3. the phone's saved offset, the old behaviour, as a last resort.
// No database imports; plain functions, so tests can require it freely.
'use strict';

function isValidZone(zone) {
  if (!zone || typeof zone !== 'string' || zone.length > 64) return false;
  try { new Intl.DateTimeFormat('en-US', { timeZone: zone }); return true; } catch { return false; }
}

// The zone a subscription's reminders follow, or null to use its fixed offset.
function zoneFor(sub) {
  if (sub && isValidZone(sub.timezone)) return sub.timezone;
  const app = (process.env.APP_TIMEZONE || '').trim();
  return isValidZone(app) ? app : null;
}

// Minutes the zone is ahead of UTC at that moment (New York: -300 in winter,
// -240 in summer).
function zoneOffsetMinutes(zone, utcMs) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: zone, hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(utcMs));
  const p = Object.fromEntries(parts.map(x => [x.type, x.value]));
  const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  return Math.round((asUtc - utcMs) / 60000);
}

// The real moment (ms since 1970, UTC) of a local date and time for this
// subscription. timeStr may be "HH:MM" or "HH:MM:SS".
function localToUtcMs(dateStr, timeStr, sub) {
  const [y, mo, d] = String(dateStr).slice(0, 10).split('-').map(Number);
  const [h, mi] = String(timeStr).split(':').map(Number);
  const wall = Date.UTC(y, mo - 1, d, h, mi);
  const zone = zoneFor(sub);
  if (!zone) return wall + Number((sub && sub.tz_offset) || 0) * 60000;
  // Try the zone's offset from just before and just after this wall time (they
  // differ only around a clock change) and keep a moment that really shows
  // this wall time in the zone.
  const DAY_HALF = 12 * 3600000;
  const before = wall - zoneOffsetMinutes(zone, wall - DAY_HALF) * 60000;
  const after  = wall - zoneOffsetMinutes(zone, wall + DAY_HALF) * 60000;
  const shows = utc => utc + zoneOffsetMinutes(zone, utc) * 60000 === wall;
  const ok = [before, after].filter(shows);
  // Autumn: 1:30 AM happens twice; take the first. Normal days: both agree.
  if (ok.length) return Math.min(...ok);
  // Spring: 2:30 AM doesn't exist (the clock jumps 2:00 -> 3:00). Roll forward
  // the way clocks do: 2:30 becomes 3:30.
  return before;
}

// A timestamp whose UTC calendar date is the subscription's local date right
// now; add whole days to it and read .toISOString().slice(0, 10) and
// .getUTCDay() for the local date and weekday.
function localNowMs(nowMs, sub) {
  const zone = zoneFor(sub);
  if (!zone) return nowMs - Number((sub && sub.tz_offset) || 0) * 60000;
  return nowMs + zoneOffsetMinutes(zone, nowMs) * 60000;
}

module.exports = { isValidZone, zoneFor, zoneOffsetMinutes, localToUtcMs, localNowMs };
