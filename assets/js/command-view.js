// ═══════════════════════════════════════════════════════════════════════════
//  COMMAND VIEW
//
//  The numbers behind the admin Command center that the Live view
//  (now-view.js) doesn't already give:
//
//    coverage(opts)  the next 7 days for every house app staff work: when
//                    someone from the app is scheduled, which scheduled time
//                    approved leave or a call-off took away with nobody else
//                    from the app covering it ("lost"), and which posted open
//                    shifts are still unfilled ("open").
//    queue(opts)     what needs the admin, most urgent first.
//    health(opts)    data problems (houses with no map pin, people with no
//                    home house, houses with no region).
//
//  Time with no app staff is NOT shown as a gap: not everyone who works the
//  houses uses the app yet, and overnight sleep is unlogged time between two
//  shifts. Only lost and open time is a problem. needs247(location) is the
//  place for a per-house "staffed 24/7 by app staff" switch; when it says yes,
//  every uncovered hour at that house becomes a gap. No house has the setting
//  yet, so nothing passes it today.
//
//  Pure, like now-view.js, so the Node tests can require it. Loaded after
//  pay-engine.js and now-view.js.
// ═══════════════════════════════════════════════════════════════════════════
(function (root) {
  'use strict';

  const PE = root.PayEngine || (typeof require === 'function' ? require('./pay-engine.js') : null);
  const NV = root.NowView || (typeof require === 'function' ? require('./now-view.js') : null);
  const DAY = 1440;

  // Merge [start, end) minute ranges into a sorted list with no overlaps.
  function union(list) {
    const xs = list.filter(([s, e]) => e > s).map(([s, e]) => [s, e]).sort((a, b) => a[0] - b[0]);
    const out = [];
    for (const x of xs) {
      const last = out[out.length - 1];
      if (last && x[0] <= last[1]) last[1] = Math.max(last[1], x[1]);
      else out.push(x);
    }
    return out;
  }

  // The parts of `a` that `b` doesn't cover.
  function subtract(a, b) {
    const out = [];
    for (const [s0, e0] of a) {
      let parts = [[s0, e0]];
      for (const [bs, be] of b) {
        if (be <= s0 || bs >= e0) continue;
        const next = [];
        for (const [s, e] of parts) {
          if (be <= s || bs >= e) { next.push([s, e]); continue; }
          if (bs > s) next.push([s, bs]);
          if (be < e) next.push([be, e]);
        }
        parts = next;
      }
      for (const p of parts) if (p[1] > p[0]) out.push(p);
    }
    return out;
  }

  const minutesIn = list => list.reduce((n, [s, e]) => n + (e - s), 0);
  const rangeOf = s => PE.absRange({
    date: String(s.date).slice(0, 10),
    start: String(s.start_time).slice(0, 5),
    end: String(s.end_time).slice(0, 5),
  });

  // opts: everything NowView.build takes (now, users, locations, shiftsByUser,
  // basesByUser, suppressedByUser, leaveByUser, payWeekOf), plus
  //   openShifts   [{ id, location_id, date, start_time, end_time, status }]
  //   days         how many days starting today (default 7)
  //   needs247(location)  see the header
  //
  // Returns { dates, houses, lostItems, openItems, problems }. Each house:
  //   { location, problems, needs247, days: [{ date, problems, onMinutes,
  //     segs: [{ kind: 'on'|'lost'|'open'|'gap', from, to }] }] }
  // where from/to are minutes after that day's midnight (0-1440). Houses with
  // the most problems come first.
  function coverage(opts) {
    const o = opts || {};
    const now = o.now || new Date();
    const today = PE.ymd(now);
    const n = o.days || 7;
    const dates = Array.from({ length: n }, (_, i) => PE.addDays(today, i));
    const span = [PE.addDays(today, -1), ...dates];   // yesterday: overnight shifts running into today
    const tracked = NV.trackedHouses(o, today);

    const per = new Map();
    const at = id => {
      if (!per.has(id)) per.set(id, { work: [], lost: [], open: [] });
      return per.get(id);
    };
    for (const u of o.users || []) {
      if (u.is_active === false) continue;
      const { pieces, lost } = NV.personStretches(u, span, o);
      for (const p of pieces) at(p.locationId).work.push([p.startAbs, p.endAbs]);
      for (const l of lost) at(l.locationId).lost.push({ s: l.startAbs, e: l.endAbs, user: u });
    }
    for (const s of o.openShifts || []) {
      if (s.status !== 'open' || !s.location_id) continue;
      const r = rangeOf(s);
      at(s.location_id).open.push({ s: r.start, e: r.end, shift: s });
    }

    const winS = PE.dayNumber(today) * DAY, winE = winS + n * DAY;
    const clip = (list, ds, de) => list.map(([s, e]) => [Math.max(s, ds), Math.min(e, de)]).filter(([s, e]) => e > s);
    const houses = [], lostItems = [], openItems = [];

    for (const loc of o.locations || []) {
      const h = per.get(loc.id) || { work: [], lost: [], open: [] };
      if (!tracked.has(loc.id) && !h.open.length) continue;
      const work = union(h.work);

      const lostAll = [];
      for (const l of h.lost) {
        for (const [s, e] of subtract([[l.s, l.e]], work)) {
          if (e <= winS || s >= winE) continue;
          lostItems.push({ location: loc, user: l.user, startAbs: s, endAbs: e });
          lostAll.push([s, e]);
        }
      }
      const lost = union(lostAll);

      const openAll = [];
      for (const x of h.open) {
        const left = subtract(subtract([[x.s, x.e]], work), lost);
        if (!left.length || x.e <= winS || x.s >= winE) continue;
        openItems.push({ location: loc, shift: x.shift, startAbs: x.s, endAbs: x.e });
        openAll.push(...left);
      }
      const open = union(openAll);

      const full = typeof o.needs247 === 'function' && !!o.needs247(loc);
      const gaps = full ? subtract(subtract(subtract([[winS, winE]], work), lost), open) : [];

      // One problem per stretch, even when it runs past midnight into the next day.
      const problems = [...lost, ...open, ...gaps].filter(([s, e]) => e > winS && s < winE).length;
      const days = dates.map((date, i) => {
        const ds = winS + i * DAY, de = ds + DAY;
        const segs = [];
        for (const [kind, list] of [['on', work], ['lost', lost], ['open', open], ['gap', gaps]]) {
          for (const [s, e] of clip(list, ds, de)) segs.push({ kind, from: s - ds, to: e - ds });
        }
        segs.sort((a, b) => a.from - b.from);
        const bad = segs.filter(x => x.kind !== 'on').length;
        return { date, segs, problems: bad, onMinutes: minutesIn(clip(work, ds, de)) };
      });
      houses.push({ location: loc, days, problems, needs247: full });
    }

    houses.sort((a, b) => b.problems - a.problems || String(a.location.name).localeCompare(String(b.location.name)));
    return { dates, houses, lostItems, openItems, problems: houses.reduce((t, h) => t + h.problems, 0) };
  }

  // What needs the admin, most urgent first. Kinds and order:
  //   cover  approved leave / a call-off left time with nobody, now (rank 0)
  //          or in the next 48 hours (rank 1)
  //   open   an open shift nobody has claimed starting within 48 hours (1);
  //          other open shifts still open (3)
  //   leave  a leave request waiting for a decision: within 3 days (2), later (3)
  //   ot     someone scheduled past the overtime line this pay week (3)
  // Within a rank, the earliest first (overtime counts as now, most hours first).
  //   swap   a swap waiting on an employee; the admin can still reject it (4)
  // opts: what coverage() takes, plus
  //   coverage      coverage()'s result
  //   pendingLeave  [{ id, user_id, date, start_time, end_time, hours_requested, ... }]
  //   swaps         [{ id, status, initiator_date, ... }]
  //   otRisk        [{ user, hours, ot }]
  function queue(opts) {
    const o = opts || {};
    const now = o.now || new Date();
    const nowAbs = NV.absOf(now);
    const todayN = PE.dayNumber(PE.ymd(now));
    const H48 = 48 * 60;
    const cov = o.coverage || { lostItems: [] };
    const items = [];

    for (const x of cov.lostItems || []) {
      if (x.endAbs <= nowAbs || x.startAbs >= nowAbs + H48) continue;
      const isNow = x.startAbs <= nowAbs;
      items.push({ kind: 'cover', rank: isNow ? 0 : 1, at: x.startAbs, isNow,
        location: x.location, user: x.user, startAbs: x.startAbs, endAbs: x.endAbs });
    }

    for (const s of o.openShifts || []) {
      if (s.status !== 'open') continue;
      const r = rangeOf(s);
      if (r.end <= nowAbs) continue;
      const claimed = (s.claims || []).filter(c => c.response === 'claimed').length;
      const dl = new Date(s.deadline).getTime();
      const minsLeft = Number.isFinite(dl) ? Math.round((dl - now.getTime()) / 60000) : null;
      const soon = r.start - nowAbs <= H48;
      items.push({ kind: 'open', rank: !claimed && soon ? 1 : 3, at: r.start, shift: s,
        startAbs: r.start, endAbs: r.end, claimed, minsLeft, urgent: !claimed && soon });
    }

    const users = o.users || [];
    for (const r of o.pendingLeave || []) {
      const d = String(r.date).slice(0, 10);
      const daysAway = PE.dayNumber(d) - todayN;
      const u = users.find(x => x.id === r.user_id) || { id: r.user_id };
      // The shifts this would take them off: for set hours, every shift those
      // hours overlap (an overnight shift from the day before included);
      // for a whole day, their schedule that day.
      const pieces = NV.personStretches(u, [PE.addDays(d, -1), d, PE.addDays(d, 1)], o).pieces;
      let affects;
      if (r.start_time && r.end_time) {
        const lr = PE.absRange({ date: d, start: String(r.start_time).slice(0, 5), end: String(r.end_time).slice(0, 5) });
        affects = pieces.filter(p => p.startAbs < lr.end && p.endAbs > lr.start);
      } else {
        affects = pieces.filter(p => p.date === d);
      }
      items.push({ kind: 'leave', rank: daysAway <= 3 ? 2 : 3, at: PE.dayNumber(d) * DAY, request: r, daysAway, affects });
    }

    for (const x of o.otRisk || []) {
      items.push({ kind: 'ot', rank: 3, at: nowAbs - x.hours, user: x.user, hours: x.hours, ot: x.ot });
    }

    for (const s of o.swaps || []) {
      if (s.status !== 'pending') continue;
      const d = String(s.initiator_date || s.target_date || '').slice(0, 10);
      items.push({ kind: 'swap', rank: 4, at: d ? PE.dayNumber(d) * DAY : Infinity, swap: s });
    }

    items.sort((a, b) => a.rank - b.rank || a.at - b.at);
    return items;
  }

  // Data problems worth fixing. Each: { key, tone: 'warn'|'info', names }.
  function health(opts) {
    const o = opts || {};
    const today = PE.ymd(o.now || new Date());
    const tracked = NV.trackedHouses(o, today);
    const locs = o.locations || [];
    const byName = (a, b) => String(a).localeCompare(String(b));
    const out = [];

    const unpinned = locs.filter(l => l.lat == null || l.lng == null);
    if (unpinned.length) {
      out.push({ key: 'pins', tone: unpinned.some(l => tracked.has(l.id)) ? 'warn' : 'info',
        names: unpinned.map(l => l.name).sort(byName) });
    }
    const noHome = (o.users || []).filter(u => u.is_active !== false && u.role !== 'admin' && !u.location_id);
    if (noHome.length) {
      out.push({ key: 'home', tone: 'warn', names: noHome.map(u => u.name || u.email || '?').sort(byName) });
    }
    if ((o.regions || []).length) {
      const noRegion = locs.filter(l => !l.region_id);
      if (noRegion.length) out.push({ key: 'region', tone: 'info', names: noRegion.map(l => l.name).sort(byName) });
    }
    return out;
  }

  const CommandView = { coverage, queue, health, union, subtract };

  root.CommandView = CommandView;
  if (typeof module !== 'undefined' && module.exports) module.exports = CommandView;
})(typeof globalThis !== 'undefined' ? globalThis : this);
