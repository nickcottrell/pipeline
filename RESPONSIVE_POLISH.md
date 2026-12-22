# Responsive Polish — onstage views

Captured from Nick's desktop notes (PDF, 2026-12-21). The **onstage** Pipeline board is fine wide but
degrades as it narrows. Three observed widths:

| width | state | note |
|---|---|---|
| **WIDEST** (desktop) | ✅ fine | "OK and mostly not broken" |
| **"NORMAL"** (portrait / tablet) | ⚠ jumbled | "this view gets a little jumbled on the grid" |
| **NARROW** (phone) | ❌ breaks | "stuff stops working at this width" |

The culprit is the row **grid** (`.pipeline-row { grid-template-columns: 4px minmax(0,1fr) auto }`): the
trailing `auto` column crams dot · name · **sparkline · slider · actions** together, and the routine
**day-grid** (Sat–Fri dot columns) overflows. Names truncate ("Scribe the Spellb…", "Convene the Wiza…").

## The fix series (do in order; each is a small, isolated pass)

1. **Breakpoints.** Define two: a `--jumbled` width (where NORMAL starts crowding) and a `--narrow` width
   (where NARROW breaks). Everything below hangs off these two media queries. No magic numbers scattered.

2. **Today header.** At `--narrow`, stack title / weather / Push vertically (it already half-does this —
   finish it so weather + Push don't collide with the title). Keep `Pair` reachable.

3. **Track rows (the main offender).** At `--jumbled`, move the **sparkline below** the name (or drop it),
   and let the **slider go full-width** on its own line under the name. Keep dot · name on the top line,
   controls (slider, edit/trash) on a second line. At `--narrow`, the row becomes a small stacked card.

4. **Routine day-grid.** At `--jumbled`, shrink the dot cells; at `--narrow`, either (a) horizontally
   scroll the 7-day strip, or (b) collapse to a compact "today + count" chip. Pick one — scroll is dumber.

5. **Name truncation.** Make it consistent: wrap OR ellipsis, not a mix. Full name available on tap/hover.

6. **Horizon + V-Pool.** Ensure the bottom sections don't clip under the fold at narrow (they looked cut
   off in the NORMAL shot). Let them flow, not fixed-height.

7. **The band (top).** The persistent heartbeat band + its slider/neural button must stay usable at narrow
   (it's `position: fixed` full-width; check it doesn't overlap the title or wrap badly).

## Scope notes
- This is **onstage** only (the performed view). Backstage is the dev/debug surface — lower priority.
- Onstage is "locked" per Nick, so these are *polish* (make it survive narrow), not redesign.
- Target: works clean down to a phone portrait width without horizontal scroll (except the day-strip if
  we choose scroll in #4).
