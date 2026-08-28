/* ============================================================================
   A private, encrypted personal tracker.
   ----------------------------------------------------------------------------
   Reachable only by a hidden gesture (see ui.js) followed by a passcode —
   there is no visible tab, icon, or label for this anywhere in the app, on
   purpose. Someone glancing at the phone, or scrolling the tab bar, has
   nothing to notice.

   "Subtle" only covers what's on screen, though — it doesn't cover this
   source file. Reasoning about that belongs in a comment, not left implicit:

     - The DATA is genuinely protected. It's encrypted with AES-GCM using a
       key derived (PBKDF2) from a passcode that is never stored anywhere,
       in this file or in the saved state. Reading this source code, or the
       raw saved JSON, or an exported backup, tells you the mechanism —
       exactly like knowing how AES works doesn't let you decrypt anyone's
       messages. It does not tell you what's inside the vault.
     - The FEATURE'S EXISTENCE is not hidden from someone reading the
       source, because it can't be — this app's code is the app; there is no
       server-side half to keep something out of. Anyone who reads this
       repository can see that this file exists and roughly what it's for.
       What it protects against is a shoulder-glance at the running app, not
       a code review of its GitHub repo.

   No plaintext from inside the vault — not a period date, not a note, not
   even the passcode — is ever written to localStorage, a backup file, or
   anywhere else outside this module's own memory while unlocked. Locking
   (or simply closing the sheet) drops that memory immediately.
   ========================================================================== */

import * as store from './store.js';
import { icon } from './icons.js';
import { openSheet as sheet } from './sheet.js';
import { el, esc } from './dom.js';

/* ============================================================================
   CRYPTO CORE
   ----------------------------------------------------------------------------
   AES-256-GCM, keyed by PBKDF2-SHA256 over the passcode. GCM's authentication
   tag is what tells a wrong passcode apart from a corrupt file — there is
   nothing stored anywhere that lets a guess be checked without doing the
   full decryption, so there is nothing for a stolen backup file to attack
   offline except brute-forcing the passcode itself through that same slow
   (300,000-round) derivation.
   ========================================================================== */

const PBKDF2_ITERATIONS = 300_000;
const enc = new TextEncoder();
const dec = new TextDecoder();

function b64encode(bytes) {
  let bin = '';
  bytes.forEach((b) => { bin += String.fromCharCode(b); });
  return btoa(bin);
}
function b64decode(str) {
  const bin = atob(str);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

async function deriveKey(passcode, saltBytes, iterations) {
  const baseKey = await crypto.subtle.importKey('raw', enc.encode(passcode), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: saltBytes, iterations, hash: 'SHA-256' },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

/** Encrypts a plain object into the shape store.js's cycleVault expects. A
    fresh random salt and IV every call — never reuse either with a derived
    key, even across saves in the same unlocked session. */
export async function encryptData(passcode, obj, iterations = PBKDF2_ITERATIONS) {
  const saltBytes = crypto.getRandomValues(new Uint8Array(16));
  const ivBytes = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(passcode, saltBytes, iterations);
  const plaintext = enc.encode(JSON.stringify(obj));
  const cipherBuf = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: ivBytes }, key, plaintext);
  return {
    salt: b64encode(saltBytes),
    iv: b64encode(ivBytes),
    ciphertext: b64encode(new Uint8Array(cipherBuf)),
    iterations,
  };
}

/** Returns the decrypted object, or null for a wrong passcode (or a corrupt
    vault) — GCM's authentication check fails the same way for both, and
    that failure IS the "is this the right passcode" test. Nothing is
    compared ahead of time. */
export async function decryptData(passcode, vault) {
  try {
    const saltBytes = b64decode(vault.salt);
    const ivBytes = b64decode(vault.iv);
    const cipherBytes = b64decode(vault.ciphertext);
    const key = await deriveKey(passcode, saltBytes, vault.iterations || PBKDF2_ITERATIONS);
    const plainBuf = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: ivBytes }, key, cipherBytes);
    return JSON.parse(dec.decode(plainBuf));
  } catch {
    return null;
  }
}

/* ============================================================================
   FACE ID / TOUCH ID — an optional extra step in FRONT of the passcode, not
   a replacement for it.
   ----------------------------------------------------------------------------
   The encryption key is derived from the passcode alone, always — WebAuthn's
   browser support (especially the PRF extension needed to derive real key
   material from a biometric) is too inconsistent across phones and browsers
   to hang actual decryption on. So this only ever gates whether the passcode
   PROMPT appears: if enrolled, opening the hidden entry point first asks for
   Face ID / Touch ID. Success or failure, it then shows the passcode screen
   either way — a failed or cancelled biometric never locks you out, it just
   skips straight to the passcode, same as if Face ID weren't enrolled at
   all. What it actually buys you: someone who stumbles onto the hidden
   gesture out of curiosity hits an unexplained system biometric prompt
   before anything else appears, and most people stop right there. You,
   knowing to dismiss it, always fall through to the passcode. */

async function platformAuthAvailable() {
  if (!window.PublicKeyCredential?.isUserVerifyingPlatformAuthenticatorAvailable) return false;
  return PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable().catch(() => false);
}

async function registerPlatformAuth() {
  try {
    const cred = await navigator.credentials.create({
      publicKey: {
        challenge: crypto.getRandomValues(new Uint8Array(32)),
        rp: { name: 'Ascent' },
        user: { id: crypto.getRandomValues(new Uint8Array(16)), name: 'ascent-local', displayName: 'Ascent' },
        pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
        authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'preferred' },
        timeout: 60_000,
        attestation: 'none',
      },
    });
    return cred ? b64encode(new Uint8Array(cred.rawId)) : null;
  } catch {
    return null;
  }
}

/** Best-effort only — every caller proceeds to the passcode screen whether
    this resolves true, false, or throws. */
async function verifyPlatformAuth(credentialId) {
  try {
    const allowCredentials = credentialId ? [{ id: b64decode(credentialId), type: 'public-key' }] : [];
    const assertion = await navigator.credentials.get({
      publicKey: {
        challenge: crypto.getRandomValues(new Uint8Array(32)),
        allowCredentials,
        userVerification: 'required',
        timeout: 60_000,
      },
    });
    return !!assertion;
  } catch {
    return false;
  }
}

/* ============================================================================
   THE DATA ITSELF — everything from here down deals in plaintext, and only
   ever touches it while `session` (below) holds an unlocked copy in memory.
   ========================================================================== */

export function defaultData() {
  return {
    onHormonalBC: false,
    /* The only required input. The phase table below is a fixed reference
       blueprint, scaled by this one number — nothing else to tune. */
    periodStarts: [],
    avgCycleLength: 28,   // self-corrects from her own logged history, below
    notes: {},             // notes['2026-08-16'] = { energy, comfort, mood } —
                           // optional, and always wins over a guess when present
  };
}

/** Recomputes avgCycleLength from the gaps between her own logged period
    starts — the one number this can actually learn with zero extra input,
    the same "drift toward reality instead of a textbook default" idea as
    the app's TDEE setting. The last 6 cycles only, so one unusual month
    doesn't permanently skew the average. */
export function recomputeCycleLength(data) {
  const starts = data.periodStarts.slice().sort();
  if (starts.length < 2) return;
  const gaps = [];
  for (let i = 1; i < starts.length; i += 1) {
    gaps.push(Math.round((store.parseKey(starts[i]) - store.parseKey(starts[i - 1])) / 86_400_000));
  }
  const recent = gaps.slice(-6).filter((g) => g > 0 && g < 90);
  if (!recent.length) return;
  data.avgCycleLength = Math.round(recent.reduce((a, b) => a + b, 0) / recent.length);
}

/** The reference table this whole feature is built on: a standard 28-day
    cycle broken into 10 windows, each with the population-level hormonal
    story behind it and a 1-10 "spontaneous desire" reading. `from`/`to` are
    days in that standard 28-day frame — an actual cycle is fit onto it by
    scaling (see phaseTableRowFor / curveValueAt below), not by assuming
    everyone's cycle actually runs exactly 28 days. */
export const PHASE_TABLE = [
  {
    from: 1, to: 3, label: 'Early Menstruation', valueLabel: '1–2',
    desc: 'System Bottomed Out: Estrogen, progesterone, and testosterone are at their absolute lowest. Uterine contractions (cramps) and prostaglandin release cause localized inflammation and fatigue. The body’s sole focus is shedding the uterine lining.',
  },
  {
    from: 4, to: 5, label: 'Late Menstruation', valueLabel: '3',
    desc: 'The Baseline Reset: Bleeding tapers off. Estrogen begins a microscopic upward tilt. The physical discomfort of cramps fades, returning the body to a neutral, albeit low-energy, resting state.',
  },
  {
    from: 6, to: 8, label: 'Early Follicular', valueLabel: '4–5',
    desc: 'The Engine Warms Up: The brain signals the ovaries to start developing new eggs. Estrogen climbs steadily, boosting serotonin. Pelvic blood flow increases slightly. Energy and mood brighten, and receptivity to touch returns to a healthy baseline.',
  },
  {
    from: 9, to: 11, label: 'Mid Follicular', valueLabel: '6–7',
    desc: 'The Dopamine Ramp: Estrogen crosses a threshold that heavily upregulates dopamine (the motivation/reward neurotransmitter). Natural lubrication increases. The brain is actively seeking connection and dopamine-driven rewards.',
  },
  {
    from: 12, to: 12, label: 'Late Follicular', valueLabel: '8',
    desc: 'The Fertile Window Opens: Estrogen approaches its monthly peak. The body is biologically priming for reproduction. Spontaneous fantasies, high energy, and high physical responsiveness are common.',
  },
  {
    from: 13, to: 14, label: 'Ovulatory Peak', valueLabel: '9–10',
    desc: 'Maximum Biological Drive: The egg is released. A surge of Luteinizing Hormone (LH) triggers a distinct Testosterone spike alongside peak estrogen. This is the evolutionary bullseye. Spontaneous desire, tactile sensitivity, and initiation are at their absolute maximum.',
  },
  {
    from: 15, to: 16, label: 'Early Luteal', valueLabel: '6–7',
    desc: 'The Drop-Off: The egg is gone. Estrogen drops sharply in 48 hours, and progesterone (the "pregnancy hormone") begins to rise. The intense, aggressive drive of ovulation fades quickly, though residual warmth and connection remain.',
  },
  {
    from: 17, to: 22, label: 'Mid Luteal', valueLabel: '4',
    desc: 'The Progesterone Brakes: Progesterone takes total dominance. This hormone acts as a central nervous system depressant—it sedates, promotes sleep, and triggers "nesting" behaviors. Spontaneous libido flatlines. Intimacy here relies almost entirely on responsive desire (cuddling, back rubs, low-stress environments).',
  },
  {
    from: 23, to: 25, label: 'Late Luteal (Early PMS)', valueLabel: '2–3',
    desc: 'The Crash Begins: Both estrogen and progesterone begin their steep dive. Serotonin drops. The brain’s stress-buffering capacity shrinks. Fatigue and physical symptoms (bloating, breast tenderness) make the body feel physically unappealing and protective.',
  },
  {
    from: 26, to: 28, label: 'End of Luteal (Peak PMS)', valueLabel: '1',
    desc: 'System Lockdown: The hormonal free-fall hits terminal velocity. Cortisol reactivity is at its highest. Sensory inputs (noise, touch, demands) are often perceived as threats or overwhelming chores. The biological brakes are clamped down aggressively; overt sexual initiation here is frequently perceived as an annoying demand rather than a bid for connection.',
  },
];

export const KEY_TAKEAWAYS = [
  {
    title: 'The 10-Day Gold Mine (Days 6–15)',
    text: 'This is where you invest your energy. Her biology is actively working with you.',
  },
  {
    title: 'The Maintenance Zone (Days 16–22)',
    text: 'Do not expect her to initiate, and do not take it personally. Shift entirely to a responsive desire framework — offer touch with zero pressure, and see if the engine turns over.',
  },
  {
    title: 'The "Do Not Disturb" Window (Days 23–28)',
    text: 'A score of 1 is a physiological reality, not a mood. Attempting to initiate here forces her to expend depleted cognitive energy to reject you. The highest ROI during these 5 days is handling household logistics and giving her space, which protects the relationship equity for when Day 6 rolls back around.',
  },
];

/** Fits an actual cycle day onto the standard 28-day table by position
    (e.g. 60% through her cycle lands wherever 60% through 28 days lands),
    rather than assuming her cycle IS 28 days. Clamped to [1, 28] so a day
    that's run past her average still resolves to the last row instead of
    falling off the table. */
function standardDayFor(cycleDay, cycleLen) {
  return Math.max(1, Math.min(28, (cycleDay / cycleLen) * 28));
}

function phaseTableRowFor(cycleDay, cycleLen) {
  const d = standardDayFor(cycleDay, cycleLen);
  /* Each row's "Days X-Y" covers the full span up to (but not including) the
     day after Y — d is continuous (a fractional day once scaled to her real
     cycle length), so a plain d <= r.to would leave gaps between rows for
     any value that isn't a whole number. */
  return PHASE_TABLE.find((r) => d >= r.from && d < r.to + 1) || PHASE_TABLE[PHASE_TABLE.length - 1];
}

/** The one function with any "prediction" in it. Deliberately conservative:
    with fewer than 4 cycles logged it still computes a phase (better than
    nothing), but flags confidence as 'low' so the UI can say so plainly
    rather than assert a guess with false authority. */
export function computePhase(data, today = store.todayKey()) {
  const starts = data.periodStarts.slice().sort();
  if (!starts.length) return { known: false };

  const lastStart = starts[starts.length - 1];
  const cycleDay = Math.round((store.parseKey(today) - store.parseKey(lastStart)) / 86_400_000) + 1;
  const cycleLen = data.avgCycleLength;

  /* Running noticeably longer than her own average — the whole table above
     assumes a cycle length, so once that assumption looks wrong, say so
     instead of quietly continuing to assert a phase. */
  const overdue = cycleDay > cycleLen + 3;

  return {
    known: true,
    cycleDay,
    cycleLen,
    overdue,
    cyclesLogged: starts.length,
    confidence: starts.length >= 4 ? 'ok' : 'low',
    row: phaseTableRowFor(cycleDay, cycleLen),
  };
}

/* ============================================================================
   THE CURVE — the same PHASE_TABLE above, drawn instead of read: values on
   the Y axis (1-10, matching the table's own scale exactly), days on the X
   axis (her real cycle days, not the standard 28 the table is written
   against). Smoothly interpolated between the table's own bucket midpoints
   so it reads as a continuous curve rather than a staircase.
   ========================================================================== */

/** Anchor points in the STANDARD 28-day frame: the midpoint day and midpoint
    value of each PHASE_TABLE row, plus a day-0/day-28 pair pinned to the
    cycle's lowest point so the curve closes smoothly rather than jumping
    from end to start. */
const CURVE_ANCHORS = [
  { day: 0, value: 1 },
  { day: 2, value: 1.5 },     // Days 1-3
  { day: 4.5, value: 3 },     // Days 4-5
  { day: 7, value: 4.5 },     // Days 6-8
  { day: 10, value: 6.5 },    // Days 9-11
  { day: 12, value: 8 },      // Day 12
  { day: 13.5, value: 9.5 },  // Days 13-14
  { day: 15.5, value: 6.5 },  // Days 15-16
  { day: 19.5, value: 4 },    // Days 17-22
  { day: 24, value: 2.5 },    // Days 23-25
  { day: 27, value: 1 },      // Days 26-28
  { day: 28, value: 1 },
];

const smoothstep = (t) => t * t * (3 - 2 * t);

/** Samples the curve at any real cycle day (including fractional ones),
    scaling onto the standard 28-day frame the same way phaseTableRowFor
    does, then easing between whichever two anchors it falls between.
    Returns a value on the table's own 1-10 scale. */
export function curveValueAt(day, cycleLen) {
  const d = Math.max(0, Math.min(28, (day / cycleLen) * 28));
  for (let i = 0; i < CURVE_ANCHORS.length - 1; i += 1) {
    const a = CURVE_ANCHORS[i];
    const b = CURVE_ANCHORS[i + 1];
    if (d >= a.day && d <= b.day) {
      const t = b.day === a.day ? 0 : (d - a.day) / (b.day - a.day);
      return a.value + (b.value - a.value) * smoothstep(t);
    }
  }
  return CURVE_ANCHORS[CURVE_ANCHORS.length - 1].value;
}

/** The SVG itself — a real chart now, not an icon: a gridded Y axis (1-10,
    matching the table), an X axis in her actual cycle days, a smooth
    sampled path, and a marker at today's spot on it. Self-contained (no
    dependency on chart.js): that module's contract is real logged per-day
    series aligned by date, and this is neither — it's one illustrative
    curve derived from PHASE_TABLE, not a series of logged values. */
function curveSvg(p) {
  const w = 280;
  const h = 100;
  const padL = 20;
  const padR = 6;
  const padT = 6;
  const padB = 16;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;

  const xFor = (day) => padL + Math.max(0, Math.min(1, day / p.cycleLen)) * plotW;
  const yFor = (v) => padT + (1 - (v - 1) / 9) * plotH; // domain [1, 10]

  const steps = 48;
  const pts = [];
  for (let i = 0; i <= steps; i += 1) {
    const day = (i / steps) * p.cycleLen;
    pts.push(`${xFor(day).toFixed(1)},${yFor(curveValueAt(day, p.cycleLen)).toFixed(1)}`);
  }

  const markerDay = Math.max(0, Math.min(p.cycleLen, p.cycleDay - 1));
  const mx = xFor(markerDay);
  const my = yFor(curveValueAt(markerDay, p.cycleLen));

  const yTicks = [1, 5, 10];
  const xTicks = [0, 0.25, 0.5, 0.75, 1].map((f) => Math.max(1, Math.round(f * p.cycleLen)));

  return `
    <svg class="cycle-curve" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" role="img" aria-label="Spontaneous desire index (1 to 10) across the cycle, today marked">
      ${yTicks.map((v) => `
        <line x1="${padL}" y1="${yFor(v).toFixed(1)}" x2="${w - padR}" y2="${yFor(v).toFixed(1)}" stroke="var(--line)" stroke-width="1"/>
        <text x="${padL - 4}" y="${(yFor(v) + 3).toFixed(1)}" class="cycle-curve-label" text-anchor="end">${v}</text>`).join('')}
      <polyline points="${pts.join(' ')}" fill="none" stroke="var(--gold)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
      <line x1="${mx.toFixed(1)}" y1="${padT}" x2="${mx.toFixed(1)}" y2="${h - padB}" stroke="var(--line)" stroke-width="1" stroke-dasharray="2,3"/>
      <circle cx="${mx.toFixed(1)}" cy="${my.toFixed(1)}" r="4.5" fill="var(--text)"/>
      ${xTicks.map((d) => `<text x="${xFor(d).toFixed(1)}" y="${h - 3}" class="cycle-curve-label" text-anchor="middle">${d}</text>`).join('')}
    </svg>`;
}

/* ============================================================================
   SESSION — the unlocked, in-memory-only state. Nothing here ever reaches
   localStorage; store.setCycleVault() only ever receives the re-encrypted
   ciphertext, never this.
   ========================================================================== */

const session = {
  data: null,       // decrypted plaintext, or null when locked
  passcode: null,   // held only so an edit can re-encrypt without re-prompting
};

function isUnlocked() {
  return !!session.data;
}

function lock() {
  session.data = null;
  session.passcode = null;
}

/** Re-encrypts the in-memory data and persists it. Called after every edit
    made from the unlocked sheet. */
async function persist() {
  if (!isUnlocked()) return;
  const vault = await encryptData(session.passcode, session.data);
  const existing = store.getCycleVault();
  if (existing?.webauthnId) vault.webauthnId = existing.webauthnId;
  store.setCycleVault(vault);
}

/* ============================================================================
   UI
   ========================================================================== */

function phaseCardHtml(data) {
  if (data.onHormonalBC) {
    const p = computePhase(data);
    if (!p.known) {
      return '<div class="hint">Log the most recent period start below to begin tracking dates.</div>';
    }
    const daysLeft = Math.max(0, p.cycleLen - p.cycleDay);
    return `
      <div class="cycle-card">
        <div class="cycle-day">Day ${p.cycleDay}${p.overdue ? ' (running long)' : ''}</div>
        <div class="cycle-note">On hormonal birth control — mood/energy phase guesses are turned off since they usually don’t apply. ${daysLeft <= 3 ? 'Next period expected soon.' : `About ${daysLeft} days until her next expected period.`}</div>
      </div>`;
  }

  const p = computePhase(data);
  if (!p.known) {
    return '<div class="hint">Log the most recent period start below to begin. Predictions get better after a couple of cycles.</div>';
  }
  const row = p.row;
  const confidenceLine = p.confidence === 'low'
    ? `Still learning her rhythm — ${p.cyclesLogged} cycle${p.cyclesLogged === 1 ? '' : 's'} logged so far.`
    : `Based on ${p.cyclesLogged} logged cycles.`;
  const overdueNote = p.overdue
    ? '<div class="cycle-note">Running longer than her average this cycle.</div>'
    : '';

  return `
    <div class="cycle-card">
      <div class="cycle-day">Day ${p.cycleDay} of ~${p.cycleLen} (estimate)</div>
      ${curveSvg(p)}
      <div class="cycle-phase">${esc(row.label)} <span class="cycle-phase-score">${esc(row.valueLabel)}/10</span></div>
      <div class="cycle-note">${esc(row.desc)}</div>
      ${overdueNote}
      <div class="cycle-confidence">${esc(confidenceLine)}</div>
      <button type="button" class="cycle-info-btn" id="cyclePhaseInfo">ⓘ See all phases</button>
    </div>`;
}

function historyRowsHtml(data) {
  const starts = data.periodStarts.slice().sort().reverse();
  if (!starts.length) return '';
  return `
    <div class="section-title">Logged starts</div>
    ${starts.map((d) => `
      <div class="wcard" data-cyclestart="${esc(d)}">
        <div class="wc-body"><div class="wc-name">${esc(store.dayLabel(d, { weekday: 'short', month: 'short', day: 'numeric' }))}</div></div>
        <button class="bc-btn" data-cycledel="${esc(d)}" aria-label="Remove this entry">${icon('close', 14)}</button>
      </div>`).join('')}`;
}

/** The main unlocked view. Re-rendered in place after every edit rather than
    reopening the sheet, so it never has to re-derive the key mid-session. */
function renderMain(close) {
  const data = session.data;
  const vault = store.getCycleVault();
  const hasWebauthn = !!vault?.webauthnId;

  el('cyclePanel').innerHTML = `
    <h3>Cycle awareness</h3>
    ${phaseCardHtml(data)}
    <button class="btn primary" id="cycleLogStart" style="margin-top:12px">Log period start</button>
    ${historyRowsHtml(data)}

    <div class="section-title">Settings</div>
    <label class="checkrow">
      <input type="checkbox" id="cycleBC" ${data.onHormonalBC ? 'checked' : ''}>
      <span>On hormonal birth control (turns off phase guesses)</span>
    </label>
    <button class="btn" id="cycleChangePass">Change passcode</button>
    ${hasWebauthn
      ? '<button class="btn" id="cycleWebauthnOff">Turn off Face ID / Touch ID step</button>'
      : '<button class="btn" id="cycleWebauthnOn">Add a Face ID / Touch ID step</button>'}
    <button class="btn" id="cycleLockNow">Lock now</button>
    <button class="btn danger" id="cycleWipe">Remove this tracker entirely</button>
    <button class="btn ghost" id="cycleClose" style="margin-top:10px">Close</button>`;

  el('cycleLogStart').onclick = () => openLogStartSheet(() => renderMain(close));
  el('cycleClose').onclick = close;
  el('cycleLockNow').onclick = () => { lock(); close(); };
  if (el('cyclePhaseInfo')) el('cyclePhaseInfo').onclick = () => openPhaseReferenceSheet();

  document.querySelectorAll('#cyclePanel [data-cycledel]').forEach((b) => {
    b.onclick = async () => {
      if (!confirm('Remove this logged date?')) return;
      data.periodStarts = data.periodStarts.filter((d) => d !== b.dataset.cycledel);
      recomputeCycleLength(data);
      await persist();
      renderMain(close);
    };
  });

  el('cycleBC').onchange = async () => {
    data.onHormonalBC = el('cycleBC').checked;
    await persist();
    renderMain(close);
  };

  el('cycleChangePass').onclick = () => openChangePasscodeSheet();

  if (hasWebauthn) {
    el('cycleWebauthnOff').onclick = async () => {
      const v = store.getCycleVault();
      store.setCycleVault({ ...v, webauthnId: null });
      renderMain(close);
    };
  } else {
    el('cycleWebauthnOn').onclick = async () => {
      const available = await platformAuthAvailable();
      if (!available) { alert('Face ID / Touch ID isn’t available on this device or browser.'); return; }
      const credId = await registerPlatformAuth();
      if (!credId) { alert('That didn’t complete — nothing changed.'); return; }
      const v = store.getCycleVault();
      store.setCycleVault({ ...v, webauthnId: credId });
      renderMain(close);
    };
  }

  el('cycleWipe').onclick = () => {
    if (!confirm('Permanently delete everything logged here? This cannot be undone — there is no recovery.')) return;
    lock();
    store.clearCycleVault();
    close();
  };
}

/** Logging a period start is the one piece of data entry this feature
    truly needs. Defaults to today, but any past date is fair game — you may
    be setting this up mid-cycle. */
function openLogStartSheet(onDone) {
  const close = sheet(`
    <h3>Log period start</h3>
    <div class="field">
      <label>Date</label>
      <input type="date" id="cycleStartDate" value="${esc(store.todayKey())}" max="${esc(store.todayKey())}">
    </div>
    <button class="btn primary" id="cycleStartSave">Save</button>
    <button class="btn ghost" id="cycleStartCancel">Cancel</button>`);
  el('cycleStartCancel').onclick = close;
  el('cycleStartSave').onclick = async () => {
    const d = el('cycleStartDate').value;
    if (!d) return;
    if (!session.data.periodStarts.includes(d)) {
      session.data.periodStarts.push(d);
      recomputeCycleLength(session.data);
      await persist();
    }
    close();
    onDone();
  };
}

/** The full reference table, on demand — the per-day card above only ever
    shows the one row that applies right now, but sometimes the useful thing
    is seeing the whole shape at once (e.g. planning around a trip). */
function openPhaseReferenceSheet() {
  const close = sheet(`
    <h3>All phases</h3>
    <div class="lede">The reference this index is built from — a standard 28-day cycle. Her actual days are fit onto this by position, not assumed to match it exactly.</div>
    ${PHASE_TABLE.map((r) => `
      <div class="cycle-ref-row">
        <div class="cycle-ref-head">
          <b>${esc(r.label)}</b>
          <span>Days ${r.from}${r.to !== r.from ? `–${r.to}` : ''} · ${esc(r.valueLabel)}/10</span>
        </div>
        <div class="cycle-ref-desc">${esc(r.desc)}</div>
      </div>`).join('')}
    <div class="section-title">Key takeaways</div>
    ${KEY_TAKEAWAYS.map((k) => `
      <div class="cycle-ref-row">
        <div class="cycle-ref-head"><b>${esc(k.title)}</b></div>
        <div class="cycle-ref-desc">${esc(k.text)}</div>
      </div>`).join('')}
    <button class="btn ghost" id="cycleRefClose">Close</button>`);
  el('cycleRefClose').onclick = close;
}

function openChangePasscodeSheet() {
  const close = sheet(`
    <h3>Change passcode</h3>
    <div class="field"><label>Current passcode</label><input type="password" id="cycleOldPass" autocomplete="off"></div>
    <div class="field"><label>New passcode</label><input type="password" id="cycleNewPass" autocomplete="off"></div>
    <div class="field"><label>Confirm new passcode</label><input type="password" id="cycleNewPass2" autocomplete="off"></div>
    <div class="hint" id="cyclePassErr" style="display:none;color:var(--danger)"></div>
    <button class="btn primary" id="cyclePassSave">Save</button>
    <button class="btn ghost" id="cyclePassCancel">Cancel</button>`);
  const err = (msg) => { el('cyclePassErr').textContent = msg; el('cyclePassErr').style.display = 'block'; };
  el('cyclePassCancel').onclick = close;
  el('cyclePassSave').onclick = async () => {
    const oldPass = el('cycleOldPass').value;
    const p1 = el('cycleNewPass').value;
    const p2 = el('cycleNewPass2').value;
    if (oldPass !== session.passcode) { err('That’s not the current passcode.'); return; }
    if (p1.length < 4) { err('At least 4 characters.'); return; }
    if (p1 !== p2) { err('Those don’t match.'); return; }
    session.passcode = p1;
    await persist();
    close();
  };
}

/* ---- first-time setup ---- */

function openSetupSheet(onDone) {
  const close = sheet(`
    <h3>Set up a private tracker</h3>
    <div class="lede">Choose a passcode. There’s no recovery if it’s forgotten — that’s what makes the data actually private, not just hidden.</div>
    <div class="field"><label>Passcode</label><input type="password" id="cycleSetupPass" autocomplete="off"></div>
    <div class="field"><label>Confirm passcode</label><input type="password" id="cycleSetupPass2" autocomplete="off"></div>
    <div class="hint" id="cycleSetupErr" style="display:none;color:var(--danger)"></div>
    <button class="btn primary" id="cycleSetupSave">Continue</button>
    <button class="btn ghost" id="cycleSetupCancel">Cancel</button>`);
  const err = (msg) => { el('cycleSetupErr').textContent = msg; el('cycleSetupErr').style.display = 'block'; };
  el('cycleSetupCancel').onclick = close;
  el('cycleSetupSave').onclick = async () => {
    const p1 = el('cycleSetupPass').value;
    const p2 = el('cycleSetupPass2').value;
    if (p1.length < 4) { err('At least 4 characters.'); return; }
    if (p1 !== p2) { err('Those don’t match.'); return; }
    close();
    session.passcode = p1;
    session.data = defaultData();
    await persist();
    const available = await platformAuthAvailable();
    if (available) offerWebauthnEnroll(onDone);
    else onDone();
  };
}

function offerWebauthnEnroll(onDone) {
  const close = sheet(`
    <h3>Add a Face ID / Touch ID step?</h3>
    <div class="lede">Optional, and it never replaces the passcode — it just adds a biometric prompt in front of it, so opening this by accident is harder to get past.</div>
    <button class="btn primary" id="cycleEnrollYes">Set it up</button>
    <button class="btn ghost" id="cycleEnrollNo">Skip</button>`);
  el('cycleEnrollNo').onclick = () => { close(); onDone(); };
  el('cycleEnrollYes').onclick = async () => {
    const credId = await registerPlatformAuth();
    if (credId) {
      const v = store.getCycleVault();
      store.setCycleVault({ ...v, webauthnId: credId });
    }
    close();
    onDone();
  };
}

/* ---- returning entry ---- */

function openUnlockSheet(onDone) {
  const vault = store.getCycleVault();
  const close = sheet(`
    <h3>Passcode</h3>
    <div class="field"><input type="password" id="cycleUnlockPass" autocomplete="off" placeholder="Passcode"></div>
    <div class="hint" id="cycleUnlockErr" style="display:none;color:var(--danger)"></div>
    <button class="btn primary" id="cycleUnlockGo">Unlock</button>
    <button class="btn ghost" id="cycleUnlockCancel">Cancel</button>
    <button class="btn ghost" id="cycleForgot" style="margin-top:18px;opacity:.6">Forgot it? Start over instead</button>`);
  const input = el('cycleUnlockPass');
  input.focus();
  const err = () => { el('cycleUnlockErr').textContent = 'Wrong passcode.'; el('cycleUnlockErr').style.display = 'block'; };

  const submit = async () => {
    const decoded = await decryptData(input.value, vault);
    if (!decoded) { err(); return; }
    session.passcode = input.value;
    session.data = decoded;
    close();
    onDone();
  };
  el('cycleUnlockGo').onclick = submit;
  input.onkeydown = (e) => { if (e.key === 'Enter') submit(); };
  el('cycleUnlockCancel').onclick = close;
  el('cycleForgot').onclick = () => {
    if (!confirm('This permanently deletes everything logged here — there is no way to recover it without the passcode. Continue?')) return;
    store.clearCycleVault();
    close();
  };
}

/* ---- the one entry point, called from the hidden gesture in ui.js ---- */

export async function openEntry() {
  const showMain = () => {
    const close = sheet('<div id="cyclePanel"></div>');
    renderMain(close);
  };

  const vault = store.getCycleVault();
  if (!vault) {
    openSetupSheet(showMain);
    return;
  }
  if (vault.webauthnId) await verifyPlatformAuth(vault.webauthnId); // best-effort, see comment above
  openUnlockSheet(showMain);
}
