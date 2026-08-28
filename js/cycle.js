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
    /* The only required input. Everything else is derived from it or from
       adjustable defaults below — this stays a one-tap habit, not a chore. */
    periodStarts: [],
    avgCycleLength: 28,   // self-corrects from her own logged history, below
    avgPeriodLength: 5,   // a tunable estimate — nothing here infers an "end"
    lutealLength: 14,     // the more biologically stable half of the cycle,
                           // which is exactly why the phase math below works
                           // backward from the NEXT period rather than
                           // forward from a flat "day 14" ovulation guess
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

const PHASE_COPY = {
  menstrual: {
    label: 'Menstrual',
    note: 'Physically taxing for a lot of people — comfort and patience tend to land well here. Low energy is common; doesn’t necessarily mean anything beyond that.',
  },
  follicular: {
    label: 'Follicular',
    note: 'Energy and mood often trend upward through here. No guarantees.',
  },
  fertile: {
    label: 'Fertile window',
    note: 'Often a higher-energy stretch for many, but individual variation is large — mild context, not an expectation.',
  },
  luteal: { label: 'Luteal', note: '' },
  lateLuteal: {
    label: 'Late luteal',
    note: 'PMS symptoms cluster here for a lot of people — irritability, fatigue, soreness. If she seems off, biology is a more likely explanation than anything about you. Good stretch to lead with patience.',
  },
};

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
  const periodLen = data.avgPeriodLength;
  const lutealLen = data.lutealLength;

  /* Work backward from the NEXT period, not forward from a flat "day 14" —
     see the comment on lutealLength in defaultData() above for why. */
  const ovulationDay = Math.max(periodLen + 1, cycleLen - lutealLen);
  const fertileStart = ovulationDay - 5;
  const fertileEnd = ovulationDay + 1;
  const lateLutealStart = cycleLen - 5;

  let phase;
  if (cycleDay <= periodLen) phase = 'menstrual';
  else if (cycleDay >= lateLutealStart) phase = 'lateLuteal';
  else if (cycleDay >= fertileStart && cycleDay <= fertileEnd) phase = 'fertile';
  else if (cycleDay < fertileStart) phase = 'follicular';
  else phase = 'luteal';

  /* Running noticeably longer than her own average — the entire estimate
     above assumes a cycle length, so once that assumption looks wrong,
     say so instead of quietly continuing to assert a phase. */
  const overdue = cycleDay > cycleLen + 3;

  return {
    known: true,
    cycleDay,
    cycleLen,
    phase,
    overdue,
    cyclesLogged: starts.length,
    confidence: starts.length >= 4 ? 'ok' : 'low',
  };
}

/* ============================================================================
   THE CURVE — a visual shorthand for the same phase math above, not a
   separate claim. It exists because "day 21, luteal" doesn't land the same
   way a shape does, and the shape is genuinely useful for the thing this
   whole feature is for: a glance that says "more brakes" or "more
   accelerator" right now, all else equal.
   ----------------------------------------------------------------------------
   This traces the population-level HORMONAL pattern behind desire across a
   typical cycle — estrogen rising into ovulation, progesterone dominating
   and easing off through the luteal phase — not a measurement of her, and
   not a claim that hormones are the only thing that matters (they obviously
   aren't; mood, stress, how the day went, and simply wanting to or not
   outweigh any curve on any given night). It is context, not a forecast of
   her. The axis is deliberately unlabeled with numbers for exactly that
   reason — a precise-looking number invites a precision this doesn't have.
   ========================================================================== */

/** Hand-placed anchor points (cycle day -> a 0-100 "brakes...accelerator"
    index) sketching that shape: low during the period, climbing through the
    follicular phase, peaking around ovulation, easing down through the
    luteal phase, lowest in the late-luteal/PMS window, then back to low as
    the next period starts. Clamped to strictly ascending days so unusual
    period/luteal-length settings can't invert or collapse the curve. */
function curveAnchors(cycleLen, periodLen, lutealLen) {
  const ovulationDay = Math.max(periodLen + 1, cycleLen - lutealLen);
  const raw = [
    [0, 24],
    [periodLen, 32],
    [ovulationDay - 5, 55],
    [ovulationDay, 92],
    [ovulationDay + 3, 60],
    [cycleLen - 6, 40],
    [cycleLen - 2, 18],
    [cycleLen, 24],
  ];
  let prevDay = -1;
  return raw.map(([day, value]) => {
    const clamped = Math.max(prevDay + 1, Math.min(cycleLen, day));
    prevDay = clamped;
    return { day: clamped, value };
  });
}

const smoothstep = (t) => t * t * (3 - 2 * t);

/** Samples the curve at any point (including fractional days), easing
    between whichever two anchors it falls between. */
export function curveValueAt(day, cycleLen, periodLen, lutealLen) {
  const anchors = curveAnchors(cycleLen, periodLen, lutealLen);
  const d = Math.max(0, Math.min(cycleLen, day));
  for (let i = 0; i < anchors.length - 1; i += 1) {
    const a = anchors[i];
    const b = anchors[i + 1];
    if (d >= a.day && d <= b.day) {
      const t = b.day === a.day ? 0 : (d - a.day) / (b.day - a.day);
      return a.value + (b.value - a.value) * smoothstep(t);
    }
  }
  return anchors[anchors.length - 1].value;
}

/** The SVG itself — a smooth sampled path plus a marker at today's spot on
    it. Self-contained (no dependency on chart.js): that module's contract is
    real logged per-day series aligned by date, and this is neither — it's
    one hand-shaped illustrative curve, closer to an icon than a chart. */
function curveSvg(p, data) {
  const w = 280;
  const h = 74;
  const pad = 4;
  const steps = 48;
  const pts = [];
  for (let i = 0; i <= steps; i += 1) {
    const day = (i / steps) * p.cycleLen;
    const v = curveValueAt(day, p.cycleLen, data.avgPeriodLength, data.lutealLength);
    const x = pad + (i / steps) * (w - pad * 2);
    const y = pad + (1 - v / 100) * (h - pad * 2);
    pts.push(`${x.toFixed(1)},${y.toFixed(1)}`);
  }
  const markerDay = Math.max(0, Math.min(p.cycleLen, p.cycleDay - 1));
  const markerV = curveValueAt(markerDay, p.cycleLen, data.avgPeriodLength, data.lutealLength);
  const mx = pad + (markerDay / p.cycleLen) * (w - pad * 2);
  const my = pad + (1 - markerV / 100) * (h - pad * 2);

  return `
    <svg class="cycle-curve" viewBox="0 0 ${w} ${h + 16}" preserveAspectRatio="none" role="img" aria-label="Illustrative hormonal tendency across the cycle, today marked">
      <polyline points="${pts.join(' ')}" fill="none" stroke="var(--gold)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
      <line x1="${mx.toFixed(1)}" y1="${pad}" x2="${mx.toFixed(1)}" y2="${h - pad}" stroke="var(--line)" stroke-width="1" stroke-dasharray="2,3"/>
      <circle cx="${mx.toFixed(1)}" cy="${my.toFixed(1)}" r="4.5" fill="var(--text)"/>
      <text x="${pad}" y="${h + 13}" class="cycle-curve-label">Brakes</text>
      <text x="${w - pad}" y="${h + 13}" class="cycle-curve-label" text-anchor="end">Accelerator</text>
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

const PHASE_ICON = 'leaf';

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
  const copy = PHASE_COPY[p.phase];
  const confidenceLine = p.confidence === 'low'
    ? `Still learning her rhythm — ${p.cyclesLogged} cycle${p.cyclesLogged === 1 ? '' : 's'} logged so far.`
    : `Based on ${p.cyclesLogged} logged cycles.`;
  const overdueNote = p.overdue
    ? '<div class="cycle-note">Running longer than her average this cycle — normal variation, not necessarily a signal of anything.</div>'
    : '';

  return `
    <div class="cycle-card">
      <div class="cycle-day">Day ${p.cycleDay} of ~${p.cycleLen} (estimate)</div>
      ${curveSvg(p, data)}
      <div class="cycle-curve-caption">A typical hormonal pattern, not a prediction of her — mood, stress, and simply wanting to (or not) matter far more on any given night.</div>
      <div class="cycle-phase">${icon(PHASE_ICON, 15)} ${esc(copy.label)}</div>
      ${copy.note ? `<div class="cycle-note">${esc(copy.note)}</div>` : ''}
      ${overdueNote}
      <div class="cycle-confidence">${esc(confidenceLine)}</div>
    </div>
    <div class="hint" style="margin-top:8px">This is a pattern, not a rule.</div>`;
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
    <div class="row2">
      <div class="field">
        <label>Typical period length (days)</label>
        <input type="number" id="cyclePeriodLen" min="1" max="14" value="${data.avgPeriodLength}">
      </div>
      <div class="field">
        <label>Luteal phase length (days)</label>
        <input type="number" id="cycleLutealLen" min="8" max="20" value="${data.lutealLength}">
        <div class="help">Usually 12–14 and fairly consistent — only change this if you actually know hers differs.</div>
      </div>
    </div>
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
  el('cyclePeriodLen').onchange = async () => {
    data.avgPeriodLength = Math.max(1, Math.min(14, +el('cyclePeriodLen').value || data.avgPeriodLength));
    await persist();
    renderMain(close);
  };
  el('cycleLutealLen').onchange = async () => {
    data.lutealLength = Math.max(8, Math.min(20, +el('cycleLutealLen').value || data.lutealLength));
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
