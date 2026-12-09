/* ============================================================================
   BOOT — starts the app and registers the service worker.
   ----------------------------------------------------------------------------
   This lives in its own file rather than in a <script> block inside
   index.html for one specific reason: the Content-Security-Policy in that
   file sets script-src 'self', which blocks inline scripts outright. That
   is the point — an inline-script allowance is exactly what a cross-site
   scripting payload needs to run. Keeping every line of JavaScript in a
   real file is what lets the policy stay strict.
   ========================================================================== */

import { start } from './ui.js';
import { BUILD } from './version.js';

start();

/* The service worker is what makes the app open instantly and work with no
   signal. It only registers on a real https address, so opening the file
   locally just skips it harmlessly. */
if ('serviceWorker' in navigator && location.protocol === 'https:') {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  });
}
watchForUpdates();

/* ---- picking up a new build without being asked ----
   An installed iPhone app that's switched away from and back to is resumed,
   not reloaded: it keeps running the code it opened with, however many new
   builds have shipped since. So whenever the app comes back to the
   foreground, ask the server which build is live (sw.js names it, and is
   always fetched fresh) and, if it's newer than the one running, reload.
   It waits rather than interrupt you: never while a sheet is open, a field
   is being typed in, or a workout is in progress — it tries again on the
   next return. Throttled to once a minute. */
function watchForUpdates() {
  let lastCheck = 0;
  const busy = () => document.querySelector('.modal-back')
    || /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '')
    || hasLiveWorkout();
  const check = async () => {
    if (document.visibilityState !== 'visible' || Date.now() - lastCheck < 60000) return;
    lastCheck = Date.now();
    try {
      const res = await fetch('sw.js', { cache: 'no-store' });
      const live = ((await res.text()).match(/const CACHE = '([^']+)'/) || [])[1];
      if (!live || live === BUILD) return;
      /* At most ONE reload per new build. If the reload still comes back
         running the old code (a half-propagated deploy, a stale cached
         file), stop rather than loop; it's retried for the next build. */
      if (sessionStorage.getItem('ascent.reloadedFor') === live) return;
      navigator.serviceWorker?.getRegistration().then((r) => r?.update()).catch(() => {});
      if (!busy()) {
        sessionStorage.setItem('ascent.reloadedFor', live);
        location.reload();
      } else lastCheck = 0;                   // try again on the next return
    } catch { /* offline: keep running what we have */ }
  };
  document.addEventListener('visibilitychange', check);
  window.addEventListener('pageshow', check);
}

function hasLiveWorkout() {
  try {
    const s = JSON.parse(localStorage.getItem('habitforge.v1') || '{}');
    /* Only a workout started in the last 4 hours counts as live — one left
       unfinished days ago must not block updates forever. */
    const recent = Date.now() - 4 * 3600 * 1000;
    return (s.sessions || []).some((x) => !x.finishedAt && new Date(x.startedAt || 0).getTime() > recent);
  } catch { return false; }
}

/* The screens with painted title art keep their title bar see-through until
   the page scrolls (app.css "SCREEN ART"). */
{
  const mark = () => document.documentElement.classList.toggle('scrolled', scrollY > 24);
  addEventListener('scroll', mark, { passive: true });
  mark();
}
