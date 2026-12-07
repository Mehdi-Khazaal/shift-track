// ═══════════════════════════════════════════════════════════════════════════
//  NOW VIEW
//
//  Who is on shift right now, at which house, and until when; who comes on in
//  the next couple of hours; and which houses are empty. Used by the admin
//  "Live" tab and Command center (list and map). Pure: it reads the data it is
//  given and changes nothing, so the Node test suite can require it.
//
//  "On shift" means scheduled: a logged shift or a regular (base) shift that
//  covers this minute, for an active employee, minus approved leave. There is
//  no clock-in. Swaps, pulls and claimed open shifts are already ordinary shift
//  rows, so they count automatically.
//
//  Rules:
//    - A base shift on a cancelled (suppressed) date doesn't count.
//    - The same hours entered twice (base and logged) count once.
//    - Leave with times is cut out of the shift (so "until" is when they
//      leave, and their return shows as "starting soon"). Leave without times
//      removes that many hours from the start of the day's shifts, the same
//      "earliest hours" rule the pay engine uses for call-offs; with no hours
//      either, the whole day.
//    - Back-to-back shifts at the same house are one stretch, so "until" is
//      the end of the whole stretch.
//    - A house is "tracked" when app staff work it (a shift in the last 4
//      weeks or next 2, or a regular schedule). Only tracked houses count as
//      empty; the rest are "other houses".
//
//  personStretches() and trackedHouses() are exported so the Command center's
//  7-day coverage (command-view.js) uses exactly the same rules.
//
//  Loaded after pay-engine.js.
// ═══════════════════════════════════════════════════════════════════════════
(function (root) {
  'use strict';

  const PE = root.PayEngine || (typeof require === 'function' ? require('./pay-engine.js') : null);
  const DAY = 1440;

  const dayOfWeek = dateStr => new Date(String(dateStr).slice(0, 10) + 'T12:00:00Z').getUTCDay();

  // Absolute minute of a local Date, on the same scale as PayEngine.absRange.
  function absOf(now) {
    return PE.dayNumber(PE.ymd(now)) * DAY + now.getHours() * 60 + now.getMinutes();
  }

  // The houses app staff work, as a Set of location ids: a logged shift from
  // 4 weeks before `today` to 2 weeks after, or any regular (base) shift.
  // Active employees only.
  function trackedHouses(o, today) {
    const from = PE.addDays(today, -28), to = PE.addDays(today, 14);
    const ids = new Set();
    for (const u of o.users || []) {
      if (u.is_active === false) continue;
      for (const s of (o.shiftsByUser || {})[u.id] || []) if (s.date >= from && s.date <= to) ids.add(s.locationId);
      for (const b of (o.basesByUser || {})[u.id] || []) ids.add(b.locationId);
    }
    // A house whose staff are all on the app and that is staffed 24/7 is
    // always watched, even with nobody scheduled (then it shows as empty).
    if (typeof o.needs247 === 'function') for (const l of o.locations || []) if (o.needs247(l)) ids.add(l.id);
    return ids;
  }

  // Back-to-back (or overlapping) shifts at the same house become one stretch.
  // Expects the list sorted by start.
  function joinStretches(list) {
    const out = [];
    for (const x of list) {
      const last = out[out.length - 1];
      if (last && last.locationId === x.locationId && x.startAbs <= last.endAbs && x.endAbs > last.startAbs) {
        last.endAbs = Math.max(last.endAbs, x.endAbs);
      } else {
        out.push({ ...x });
      }
    }
    return out;
  }

  // Parts of `a` (per house) that no interval of `b` at the same house covers.
  function subtractByHouse(a, b) {
    const out = [];
    for (const p of a) {
      let parts = [[p.startAbs, p.endAbs]];
      for (const q of b) {
        if (q.locationId !== p.locationId) continue;
        const next = [];
        for (const [s, e] of parts) {
          if (q.endAbs <= s || q.startAbs >= e) { next.push([s, e]); continue; }
          if (q.startAbs > s) next.push([s, q.startAbs]);
          if (q.endAbs < e) next.push([q.endAbs, e]);
        }
        parts = next;
      }
      for (const [s, e] of parts) if (e > s) out.push({ locationId: p.locationId, date: p.date, startAbs: s, endAbs: e });
    }
    return out;
  }

  // One person's shifts that start on `days` (dates, oldest first; include the
  // day before the range so overnight shifts running into it are seen).
  // Returns
  //   pieces  what they will actually work: stretches with approved leave taken out
  //   lost    scheduled time that approved leave removed
  // Each item: { locationId, date, startAbs, endAbs } (+ isBase on pieces).
  function personStretches(u, days, o) {
    const shifts = (o.shiftsByUser || {})[u.id] || [];
    const bases = (o.basesByUser || {})[u.id] || [];
    const suppressed = (o.suppressedByUser || {})[u.id];

    // Leave: timed ranges, and untimed hours per date (Infinity = whole day).
    const leaveRanges = [], leaveHours = new Map();
    for (const r of (o.leaveByUser || {})[u.id] || []) {
      const d = String(r.date || '').slice(0, 10);
      if (!d) continue;
      if (r.start_time && r.end_time) {
        leaveRanges.push(PE.absRange({ date: d, start: String(r.start_time).slice(0, 5), end: String(r.end_time).slice(0, 5) }));
      } else {
        const hrs = parseFloat(r.hours_requested);
        const add = Number.isFinite(hrs) && hrs > 0 ? hrs * 60 : Infinity;
        leaveHours.set(d, (leaveHours.get(d) || 0) + add);
      }
    }

    // Their shifts on those days, each once.
    const daySet = new Set(days);
    const seen = new Set(), occ = [];
    const add = (date, start, end, locationId, isBase) => {
      const key = `${locationId}|${date}|${start}|${end}`;
      if (seen.has(key)) return;
      seen.add(key);
      const r = PE.absRange({ date, start, end });
      occ.push({ date, locationId, startAbs: r.start, endAbs: r.end, isBase });
    };
    for (const s of shifts) if (daySet.has(s.date)) add(s.date, s.start, s.end, s.locationId, false);
    for (const d of days) {
      if (suppressed && suppressed.has(d)) continue;
      const wk = o.payWeekOf ? o.payWeekOf(d) : 1, dow = dayOfWeek(d);
      for (const b of bases) if (Number(b.week) === wk && Number(b.day) === dow) add(d, b.start, b.end, b.locationId, true);
    }
    occ.sort((a, b) => a.startAbs - b.startAbs);
    const planned = joinStretches(occ);

    // Untimed leave: take that many minutes from the start of the day's
    // shifts, earliest first (a 2-hour call-off on an 8 AM shift = in at 10).
    for (const [date, minutes] of leaveHours) {
      let left = minutes;
      for (const x of occ) {
        if (x.date !== date || left <= 0) continue;
        const len = x.endAbs - x.startAbs;
        if (left >= len) { x.endAbs = x.startAbs; left -= len; }
        else { x.startAbs += left; left = 0; }
      }
    }
    const stretches = joinStretches(occ.filter(x => x.endAbs > x.startAbs));

    // Timed leave: cut it out of the stretches, splitting where needed.
    let pieces = stretches;
    for (const lv of leaveRanges) {
      const next = [];
      for (const p of pieces) {
        if (lv.end <= p.startAbs || lv.start >= p.endAbs) { next.push(p); continue; }
        if (lv.start > p.startAbs) next.push({ ...p, endAbs: lv.start });
        if (lv.end < p.endAbs) next.push({ ...p, startAbs: lv.end });
      }
      pieces = next;
    }

    return { pieces, lost: subtractByHouse(planned, pieces) };
  }

  // opts:
  //   now                 Date (local time)
  //   users               [{ id, name, position, is_active }]
  //   shiftsByUser        { userId: [{ date, start, end, locationId }] }
  //   basesByUser         { userId: [{ week, day, start, end, locationId }] }
  //   suppressedByUser    { userId: Set(dateStr) }   cancelled base dates
  //   leaveByUser         { userId: [{ date, start_time, end_time }] }  approved only
  //   payWeekOf(dateStr)  1 or 2
  //   locations           [{ id, ... }]
  //   soonMinutes         default 120
  function build(opts) {
    const o = opts || {};
    const now = o.now || new Date();
    const soonMin = o.soonMinutes != null ? o.soonMinutes : 120;
    const today = PE.ymd(now);
    const nowAbs = absOf(now);
    const days = [PE.addDays(today, -1), today, PE.addDays(today, 1)];
    const tracked = trackedHouses(o, today);

    const houses = new Map();
    for (const loc of o.locations || []) houses.set(loc.id, { location: loc, onNow: [], soon: [], tracked: tracked.has(loc.id) });
    const house = id => houses.get(id);

    for (const u of o.users || []) {
      if (u.is_active === false) continue;
      for (const st of personStretches(u, days, o).pieces) {
        const h = house(st.locationId);
        if (!h) continue;
        if (st.startAbs <= nowAbs && nowAbs < st.endAbs) {
          h.onNow.push({ user: u, startAbs: st.startAbs, endAbs: st.endAbs, isBase: st.isBase });
          h.tracked = true;
        } else if (st.startAbs > nowAbs && st.startAbs <= nowAbs + soonMin) {
          h.soon.push({ user: u, startAbs: st.startAbs, endAbs: st.endAbs, isBase: st.isBase });
          h.tracked = true;
        }
      }
    }

    const list = [...houses.values()];
    for (const h of list) {
      h.onNow.sort((a, b) => a.endAbs - b.endAbs || String(a.user.name).localeCompare(String(b.user.name)));
      h.soon.sort((a, b) => a.startAbs - b.startAbs);
      h.status = h.onNow.length ? 'on' : h.tracked ? 'empty' : 'other';
    }
    const onUsers = new Set();
    for (const h of list) for (const p of h.onNow) onUsers.add(p.user.id);
    return {
      nowAbs, today, houses: list,
      counts: {
        people: onUsers.size,
        housesOn: list.filter(h => h.status === 'on').length,
        empty: list.filter(h => h.status === 'empty').length,
        soon: list.reduce((n, h) => n + h.soon.length, 0),
        other: list.filter(h => h.status === 'other').length,
      },
    };
  }

  // { time: "15:00", dayOffset: 0 | 1 | ... } for an absolute minute, relative
  // to now, so the page can say "until 3:00 PM" or "until tomorrow 10:00 AM".
  function clockOf(abs, nowAbs) {
    const mins = ((abs % DAY) + DAY) % DAY;
    const time = `${String(Math.floor(mins / 60)).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')}`;
    return { time, dayOffset: Math.floor(abs / DAY) - Math.floor(nowAbs / DAY) };
  }

  // Does a house or person match a search? Case-insensitive, any word order.
  function matches(h, query) {
    const q = String(query || '').trim().toLowerCase();
    if (!q) return true;
    const hay = [h.location && h.location.name, ...h.onNow.map(p => p.user.name), ...h.soon.map(p => p.user.name)]
      .filter(Boolean).join(' ').toLowerCase();
    return q.split(/\s+/).every(w => hay.includes(w));
  }

  const NowView = { build, clockOf, matches, absOf, personStretches, trackedHouses };

  root.NowView = NowView;
  if (typeof module !== 'undefined' && module.exports) module.exports = NowView;
})(typeof globalThis !== 'undefined' ? globalThis : this);
