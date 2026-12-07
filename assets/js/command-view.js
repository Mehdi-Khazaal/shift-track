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
//  shifts. Only lost and open time is a problem, except at a house where
//  needs247(location) says yes (the admin turned on both "24/7" and "all
//  staff use the app"): there every uncovered hour is a gap, and the house
//  is listed even when nobody is scheduled.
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
  //   from         first day, 'YYYY-MM-DD' (default today)
  //   days         how many days (default 7)
  //   needs247(location)  see the header
  //
  // Returns { dates, houses, lostItems, openItems, problems }. Each house:
  //   gapItems [{ location, startAbs, endAbs }]  uncovered time at needs247 houses
  //   { location, problems, needs247, days: [{ date, problems, onMinutes,
  //     segs:   [{ kind: 'on'|'lost'|'open'|'gap', from, to }],
  //     people: [{ user, isBase, startAbs, endAbs, from, to }],  who works it
  //     lostBy: [{ user, startAbs, endAbs, from, to }],         whose leave
  //     openBy: [{ shift, startAbs, endAbs, from, to }] }] }    which open shift
  // where from/to are minutes after that day's midnight (0-1440). A house is
  // listed when app staff work it (around today, or in the range) or it has an
  // open shift. Houses with the most problems come first.
  function coverage(opts) {
    const o = opts || {};
    const now = o.now || new Date();
    const today = PE.ymd(now);
    const n = o.days || 7;
    const from = o.from || today;
    const dates = Array.from({ length: n }, (_, i) => PE.addDays(from, i));
    const span = [PE.addDays(from, -1), ...dates];   // the day before: overnight shifts running in
    const tracked = NV.trackedHouses(o, today);

    const per = new Map();
    const at = id => {
      if (!per.has(id)) per.set(id, { work: [], ppl: [], lost: [], open: [] });
      return per.get(id);
    };
    for (const u of o.users || []) {
      if (u.is_active === false) continue;
      const { pieces, lost } = NV.personStretches(u, span, o);
      for (const p of pieces) {
        at(p.locationId).work.push([p.startAbs, p.endAbs]);
        at(p.locationId).ppl.push({ user: u, isBase: !!p.isBase, s: p.startAbs, e: p.endAbs });
      }
      for (const l of lost) at(l.locationId).lost.push({ s: l.startAbs, e: l.endAbs, user: u });
    }
    for (const s of o.openShifts || []) {
      if (s.status !== 'open' || !s.location_id) continue;
      const r = rangeOf(s);
      at(s.location_id).open.push({ s: r.start, e: r.end, shift: s });
    }

    const winS = PE.dayNumber(from) * DAY, winE = winS + n * DAY;
    const inWin = (s, e) => e > winS && s < winE;
    const clip = (list, ds, de) => list.map(([s, e]) => [Math.max(s, ds), Math.min(e, de)]).filter(([s, e]) => e > s);
    const houses = [], lostItems = [], openItems = [], gapItems = [];

    for (const loc of o.locations || []) {
      const h = per.get(loc.id) || { work: [], ppl: [], lost: [], open: [] };
      const busy = h.work.some(([s, e]) => inWin(s, e)) || h.lost.some(l => inWin(l.s, l.e));
      const full = typeof o.needs247 === 'function' && !!o.needs247(loc);
      if (!full && !tracked.has(loc.id) && !busy && !h.open.some(x => inWin(x.s, x.e))) continue;
      const work = union(h.work);

      const lostAll = [], lostMine = [];
      for (const l of h.lost) {
        for (const [s, e] of subtract([[l.s, l.e]], work)) {
          if (!inWin(s, e)) continue;
          const item = { location: loc, user: l.user, startAbs: s, endAbs: e };
          lostItems.push(item); lostMine.push(item);
          lostAll.push([s, e]);
        }
      }
      const lost = union(lostAll);

      const openAll = [], openMine = [];
      for (const x of h.open) {
        // Only the hours nobody covers, inside the range: an overnight open
        // shift whose second half is covered is not a problem the next day.
        const left = subtract(subtract([[x.s, x.e]], work), lost).filter(([s, e]) => inWin(s, e));
        for (const [s, e] of left) {
          const item = { location: loc, shift: x.shift, startAbs: s, endAbs: e };
          openItems.push(item); openMine.push(item);
        }
        openAll.push(...left);
      }
      const open = union(openAll);

      const gaps = full ? subtract(subtract(subtract([[winS, winE]], work), lost), open) : [];
      for (const [s, e] of gaps) gapItems.push({ location: loc, startAbs: s, endAbs: e });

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
        const within = (list, map) => list.filter(x => x.e > ds && x.s < de)
          .map(x => ({ ...map(x), startAbs: x.s, endAbs: x.e, from: Math.max(x.s, ds) - ds, to: Math.min(x.e, de) - ds }));
        const people = within(h.ppl, x => ({ user: x.user, isBase: x.isBase }))
          .sort((a, b) => a.startAbs - b.startAbs || String(a.user.name).localeCompare(String(b.user.name)));
        const lostBy = within(lostMine.map(x => ({ ...x, s: x.startAbs, e: x.endAbs })), x => ({ user: x.user }));
        const openBy = within(openMine.map(x => ({ ...x, s: x.startAbs, e: x.endAbs })), x => ({ shift: x.shift }));
        return { date, segs, problems: bad, onMinutes: minutesIn(clip(work, ds, de)), people, lostBy, openBy };
      });
      houses.push({ location: loc, days, problems, needs247: full });
    }

    houses.sort((a, b) => b.problems - a.problems || String(a.location.name).localeCompare(String(b.location.name)));
    return { dates, houses, lostItems, openItems, gapItems, problems: houses.reduce((t, h) => t + h.problems, 0) };
  }

  // What needs the admin, most urgent first. Kinds and order:
  //   cover  approved leave / a call-off left time with nobody, now (rank 0)
  //          or in the next 48 hours (rank 1)
  //   gap    nobody scheduled at a needs247 house: now (0), in the next 48 hours (1)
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

    for (const x of cov.gapItems || []) {
      if (x.endAbs <= nowAbs || x.startAbs >= nowAbs + H48) continue;
      const isNow = x.startAbs <= nowAbs;
      items.push({ kind: 'gap', rank: isNow ? 0 : 1, at: x.startAbs, isNow,
        location: x.location, startAbs: x.startAbs, endAbs: x.endAbs });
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

  // Shift changes coming up: who arrives and who leaves each house over the
  // next opts.hours (default 12), one entry per house and moment, earliest
  // first. leavesEmpty: after it, nobody from the app is at that house; then
  // nextAt / nextUser say when the next person arrives (within 2 days).
  function changes(opts) {
    const o = opts || {};
    const now = o.now || new Date();
    const nowAbs = NV.absOf(now);
    const H = (o.hours || 12) * 60;
    const today = PE.ymd(now);
    const days = [PE.addDays(today, -1), today, PE.addDays(today, 1), PE.addDays(today, 2)];
    const byLoc = new Map();
    for (const u of o.users || []) {
      if (u.is_active === false) continue;
      for (const p of NV.personStretches(u, days, o).pieces) {
        if (!byLoc.has(p.locationId)) byLoc.set(p.locationId, []);
        byLoc.get(p.locationId).push({ user: u, s: p.startAbs, e: p.endAbs });
      }
    }
    const locs = new Map((o.locations || []).map(l => [l.id, l]));
    const soon = t => t > nowAbs && t <= nowAbs + H;
    const out = [];
    for (const [id, list] of byLoc) {
      const location = locs.get(id);
      if (!location) continue;
      const times = new Set();
      for (const x of list) { if (soon(x.s)) times.add(x.s); if (soon(x.e)) times.add(x.e); }
      for (const t of times) {
        const ins = list.filter(x => x.s === t).map(x => x.user);
        const outs = list.filter(x => x.e === t).map(x => x.user);
        const leavesEmpty = !list.some(x => x.s <= t && x.e > t);
        const next = leavesEmpty ? list.filter(x => x.s > t).sort((a, b) => a.s - b.s)[0] : null;
        out.push({ at: t, location, ins, outs, leavesEmpty, nextAt: next ? next.s : null, nextUser: next ? next.user : null });
      }
    }
    return out.sort((a, b) => a.at - b.at || String(a.location.name).localeCompare(String(b.location.name)));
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

  const CommandView = { coverage, queue, changes, health, union, subtract };

  root.CommandView = CommandView;
  if (typeof module !== 'undefined' && module.exports) module.exports = CommandView;
})(typeof globalThis !== 'undefined' ? globalThis : this);
