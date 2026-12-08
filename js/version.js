/* ============================================================================
   VERSION — the one place the build number lives.
   ----------------------------------------------------------------------------
   sw.js's CACHE must equal BUILD (test/version.test.mjs enforces it). The
   Settings footer shows it, and boot.js compares it with what is deployed to
   reload a stale copy when the app comes back to the foreground.
   ========================================================================== */
export const BUILD = 'ascent-v48';
export const BUILD_NUMBER = Number(BUILD.split('-v')[1]);
