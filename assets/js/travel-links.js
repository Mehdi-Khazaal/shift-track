// ═══════════════════════════════════════════════════════════════════════════
//  TRAVEL LINKS
//
//  Finds where an employee goes straight from one house to another, so the
//  app can show the drive time between the two shifts. DISPLAY ONLY: nothing
//  here may feed into pay, and the blocks passed in are never modified.
//
//  Rules:
//    - Works on blocks from DisplayBlocks.build() (same-house stretches are
//      already one block), sorted by start.
//    - A link joins a block to the block that ended latest before it starts,
//      when that gap is 0 to MAX_GAP_MIN minutes and the houses differ.
//    - Overlapping shifts, or two earlier shifts ending at the same minute,
//      are ambiguous: no link, rather than a wrong one.
//    - No link when the drive time is unknown (null) or 0 (same building).
//    - opts.skip(block) keeps a block out of every link (e.g. a date with
//      approved leave, where it is unclear which shift still happens).
//
//  Loaded after display-blocks.js, and require()-able from the Node test suite.
// ═══════════════════════════════════════════════════════════════════════════
(function (root) {
  'use strict';

  const MAX_GAP_MIN = 120;

  // blocks:        DisplayBlocks.build() output
  // driveMinutes:  (fromLocationId, toLocationId) -> minutes, or null if unknown
  // returns Map: index of the LATER block -> link
  function links(blocks, driveMinutes, opts) {
    const o = opts || {};
    const skip = o.skip || (() => false);
    const maxGap = o.maxGapMin != null ? o.maxGapMin : MAX_GAP_MIN;
    const out = new Map();
    const list = blocks || [];

    for (let i = 1; i < list.length; i++) {
      const next = list[i];
      let prev = null, latestEnd = -Infinity, tie = false;
      for (let j = 0; j < i; j++) {
        const b = list[j];
        if (b.endAbs > latestEnd) { latestEnd = b.endAbs; prev = b; tie = false; }
        else if (b.endAbs === latestEnd) tie = true;
      }
      if (!prev || tie) continue;
      const gapMin = next.startAbs - prev.endAbs;
      if (!(gapMin >= 0 && gapMin <= maxGap)) continue;          // overlap, or a real break
      if (prev.locationId == null || next.locationId == null) continue;
      if (prev.locationId === next.locationId) continue;
      if (skip(prev) || skip(next)) continue;
      const driveMin = driveMinutes(prev.locationId, next.locationId);
      if (typeof driveMin !== 'number' || !Number.isFinite(driveMin) || driveMin <= 0) continue;
      out.set(i, {
        from: prev, to: next,
        fromLocationId: prev.locationId, toLocationId: next.locationId,
        gapMin, driveMin,
        // 'touch': the next shift starts the minute this one ends
        // 'tight': there is a gap, but it is shorter than the drive
        // 'ok':    the gap covers the drive
        kind: gapMin === 0 ? 'touch' : gapMin < driveMin ? 'tight' : 'ok',
      });
    }
    return out;
  }

  // "45 min", "1 hr", "1 hr 30 min"
  function formatGap(min) {
    const h = Math.floor(min / 60), m = min % 60;
    if (!h) return `${m} min`;
    return m ? `${h} hr ${m} min` : `${h} hr`;
  }

  const TravelLinks = { links, formatGap, MAX_GAP_MIN };

  root.TravelLinks = TravelLinks;
  if (typeof module !== 'undefined' && module.exports) module.exports = TravelLinks;
})(typeof globalThis !== 'undefined' ? globalThis : this);
