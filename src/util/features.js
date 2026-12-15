// Feature switches. One place to turn whole features on or off.
//
// DEALS_ENABLED (Josh, 2026-12-15): the Deals tab is hidden for launch and
// users can't turn it back on. Only one affiliate program approved Plugr,
// deal feeds read as spammy next to the core pitch, and it's the part of
// Plugr that overlaps most with Josh's day job. The code stays; flip this
// (and DEALS_ENABLED in electron/main.cjs) to bring it back.
export const DEALS_ENABLED = false;
