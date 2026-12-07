/* ============================================================================
   BRAND — the painted art from the Ascent brand board, and where it goes.
   ----------------------------------------------------------------------------
   Every image under assets/brand/ is cut straight from the board (see the
   README's "Brand art" section for how). This module is the one place that
   says which piece of art stands for which thing in the app:

     badges      the monthly tiers, Second Wind and the prestige chain
     medallions  a habit's icon, when the board has a painted one for it
     shields     the streak milestones (7 / 30 / 90 days, 1 year)

   Anything without painted art (a habit whose icon the board never drew)
   falls back to the gold line icon set inside a struck medallion frame, so
   every row still reads as part of the same family.
   ========================================================================== */

import { icon, resolveIcon } from './icons.js';

const BASE = 'assets/brand/';

/** Badge art key (config.js `art`) -> painted badge on the board. */
export const BADGE_ART = {
  bronze: 'badge-mountain',      // Foundation — the climb begins
  steel: 'badge-flame',          // Momentum — it's lit
  gold: 'badge-hourglass',       // Consistency — time on task
  platinum: 'badge-rune',        // Discipline — the board's own Discipline rune
  prismatic: 'badge-skullcrown', // Relentless — the crowned skull
  comeback: 'badge-blood',       // Second Wind — bled for it
  ember: 'shield-90',            // 3 months running — the 90-day shield
  aurora: 'badge-helmet',        // 6 months running
  eclipse: 'shield-365',         // 12 months running — the 1-year shield
};

/** Habit icon key -> painted medallion. Keys are icons.js keys. */
export const MEDALLION = {
  dumbbell: 'badge-dumbbell',
  book: 'badge-book',
  utensils: 'badge-bowl',
  noAlcohol: 'badge-padlock',
  flame: 'badge-flame',
  mountain: 'badge-mountain',
  clock: 'badge-hourglass',
  snowflake: 'badge-snowflake',
  cross: 'badge-cross',
  skull: 'badge-demon',
  ring: 'badge-ring',
};
/* No droplet: the board's only drop is the blood-red Second Wind badge, which
   would read wrong for water, so Hydration keeps the framed line icon. */

/** Streak milestones, lowest first. */
export const MILESTONES = [
  { days: 7, art: 'shield-7', label: '7 days' },
  { days: 30, art: 'shield-30', label: '30 days' },
  { days: 90, art: 'shield-90', label: '90 days' },
  { days: 365, art: 'shield-365', label: '1 year' },
];

export const src = (name, ext = 'webp') => `${BASE}${name}.${ext}`;

/** A painted badge as an <img>, or null when the art key has none. */
export function badgeImg(art, size, dim = false) {
  const name = BADGE_ART[art];
  if (!name) return null;
  return `<img class="badge-svg badge-img${dim ? ' is-locked' : ''}" src="${src(name)}" width="${size}" height="${size}" alt="" decoding="async" draggable="false">`;
}

/** A habit's icon: the painted medallion when there is one, else the line
    icon struck into a medallion frame. Unknown emoji still render as text. */
export function habitGlyph(h, size = 20) {
  const key = resolveIcon(h.icon || h.emoji);
  const box = Math.round(size * 2);
  if (key && MEDALLION[key]) {
    return `<img class="medal" src="${src(MEDALLION[key])}" width="${box}" height="${box}" alt="" decoding="async" draggable="false">`;
  }
  return `<span class="medal medal-frame" style="width:${box}px;height:${box}px">${icon(h.icon || h.emoji, Math.round(size * 0.95))}</span>`;
}

/** The highest streak milestone reached, or null. */
export function milestoneFor(days) {
  return [...MILESTONES].reverse().find((m) => days >= m.days) || null;
}

/** The ornament used between a section heading's text and its rule. */
export const ORNAMENT = `<svg class="orn" width="30" height="8" viewBox="0 0 30 8" aria-hidden="true"><path d="M0 4h11M19 4h11" stroke="currentColor" stroke-width=".8"/><path d="M15 .5L18.5 4 15 7.5 11.5 4z" fill="currentColor"/></svg>`;
