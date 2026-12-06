/* ============================================================================
   IMPORTER — turn a training-program spreadsheet into dated, planned workouts.
   ----------------------------------------------------------------------------
   Three steps, each a pure function so the whole path can be tested in Node:

     readTable(file)     .xlsx or .csv  ->  rows of cell values
     parseRoutine(rows)  rows           ->  items, each with a day offset
     buildPlan(...)      items + start  ->  { plan by date, new exercises }

   The .xlsx reader is written here rather than pulled in as a library: the
   app's Content-Security-Policy only allows its own scripts, and an .xlsx is
   just a zip of XML files, which the browser can already unzip itself
   (DecompressionStream). Only what a program sheet needs is supported —
   text, numbers, dates, and the cached result of formulas.

   Columns are found by their header names, not their positions, so a sheet
   laid out differently still imports as long as it has an "Exercise" column
   and either a "Date" column or "Week" + "Day" columns.
   ========================================================================== */

import { makeBlock, makeSet } from './workouts.js';
import { newId } from './ids.js';

/* -------------------------------------------------------------- reading -- */

export async function readTable(file) {
  const name = String(file.name || '').toLowerCase();
  const buf = await file.arrayBuffer();
  const bytes = new Uint8Array(buf);
  /* Zip files start with "PK". Trust the bytes over the file name. */
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) return readXlsx(bytes);
  if (name.endsWith('.xls')) throw new Error('Old .xls files aren\'t supported. Save it as .xlsx (or .csv) and try again.');
  return parseCsv(new TextDecoder().decode(bytes));
}

/** All sheets of an .xlsx as { name, rows }, in workbook order. */
export async function readXlsx(bytes) {
  const files = await unzip(bytes);
  const text = (p) => (files[p] ? new TextDecoder().decode(files[p]) : '');

  const shared = [...text('xl/sharedStrings.xml').matchAll(/<si>([\s\S]*?)<\/si>/g)]
    .map((m) => [...m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((t) => xmlText(t[1])).join(''));

  const wb = text('xl/workbook.xml');
  const date1904 = /date1904="(1|true)"/.test(wb);
  const rels = Object.fromEntries([...text('xl/_rels/workbook.xml.rels').matchAll(/<Relationship\b[^>]*>/g)]
    .map((m) => [attr(m[0], 'Id'), attr(m[0], 'Target')]));

  return [...wb.matchAll(/<sheet\b[^>]*>/g)].map((m) => {
    const target = rels[attr(m[0], 'r:id')] || '';
    const path = target.startsWith('/') ? target.slice(1) : `xl/${target.replace(/^\.\//, '')}`;
    return { name: xmlText(attr(m[0], 'name')), rows: sheetRows(text(path), shared), date1904 };
  });
}

function sheetRows(xml, shared) {
  const rows = [];
  for (const rm of xml.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    const rIdx = Number(attr(rm[1], 'r')) - 1;
    const row = [];
    for (const cm of (rm[2] || '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const ref = attr(cm[1], 'r');
      const col = colIndex(ref.replace(/\d+/g, ''));
      const t = attr(cm[1], 't');
      const body = cm[2] || '';
      const v = (body.match(/<v>([\s\S]*?)<\/v>/) || [])[1];
      let val = null;
      if (t === 's') val = v != null ? shared[Number(v)] ?? null : null;
      else if (t === 'inlineStr') val = [...body.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((x) => xmlText(x[1])).join('');
      else if (t === 'str' || t === 'e') val = v != null ? xmlText(v) : null;
      else if (t === 'b') val = v === '1';
      else if (v != null && v !== '') val = Number(v);
      if (val !== null && val !== '') row[col] = val;
    }
    rows[Number.isFinite(rIdx) ? rIdx : rows.length] = row;
  }
  return Array.from(rows, (r) => r || []);
}

/** Minimal zip reader: central directory -> each file's bytes, inflated. */
async function unzip(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i -= 1) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('That file isn\'t a readable .xlsx.');
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const out = {};
  for (let i = 0; i < count; i += 1) {
    if (dv.getUint32(p, true) !== 0x02014b50) break;
    const method = dv.getUint16(p + 10, true);
    const csize = dv.getUint32(p + 20, true);
    const nlen = dv.getUint16(p + 28, true);
    const elen = dv.getUint16(p + 30, true);
    const clen = dv.getUint16(p + 32, true);
    const local = dv.getUint32(p + 42, true);
    const name = new TextDecoder().decode(bytes.subarray(p + 46, p + 46 + nlen));
    p += 46 + nlen + elen + clen;
    if (!/^xl\/(workbook\.xml|sharedStrings\.xml|_rels\/workbook\.xml\.rels|worksheets\/[^/]+\.xml)$/.test(name)) continue;
    const start = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true);
    const data = bytes.subarray(start, start + csize);
    if (method === 0) out[name] = data;
    else if (method === 8) out[name] = await inflateRaw(data);
  }
  return out;
}

async function inflateRaw(data) {
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

const attr = (tag, name) => {
  const m = tag.match(new RegExp(`\\s${name.replace(':', '\\:')}="([^"]*)"`));
  return m ? m[1] : '';
};
const colIndex = (letters) => [...letters].reduce((n, ch) => n * 26 + (ch.charCodeAt(0) - 64), 0) - 1;
const xmlText = (s) => String(s)
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
  .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
  .replace(/&amp;/g, '&');

/** CSV -> one sheet. Handles quoted fields, "" escapes and newlines in quotes. */
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let cur = '';
  let q = false;
  const src = text.replace(/^﻿/, '');
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (q) {
      if (ch === '"' && src[i + 1] === '"') { cur += '"'; i += 1; } else if (ch === '"') q = false; else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') { row.push(cur); cur = ''; } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i += 1;
      row.push(cur); rows.push(row); row = []; cur = '';
    } else cur += ch;
  }
  if (cur !== '' || row.length) { row.push(cur); rows.push(row); }
  const cells = rows.map((r) => r.map((c) => {
    const t = c.trim();
    if (t === '') return undefined;
    return /^-?\d+(\.\d+)?$/.test(t) ? Number(t) : t;
  }));
  return [{ name: 'CSV', rows: cells, date1904: false }];
}

/* -------------------------------------------------------------- parsing -- */

const HEADERS = {
  week: /^week$/i,
  date: /^date$/i,
  day: /^day$/i,
  exercise: /exercise|movement|workout name/i,
  sets: /^sets?$/i,
  reps: /^reps?$/i,
  load: /^(load|weight)\b/i,
  prescription: /prescription|format|description|details/i,
  note: /coach|^notes?$/i,
  type: /^type$/i,
  block: /^(block|phase)$/i,
  window: /window|duration|time cap/i,
  order: /^#$|^order$/i,
};

const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

/**
 * Find the program sheet and turn its rows into items with a day offset
 * from the program's first day. Throws with a readable message if the sheet
 * can't be understood.
 */
export function parseRoutine(sheets) {
  const sheet = sheets.find((s) => headerRow(s.rows) >= 0);
  if (!sheet) throw new Error('No sheet has an "Exercise" column, so there\'s nothing to import.');
  const h = headerRow(sheet.rows);
  const head = sheet.rows[h].map((c) => String(c ?? '').trim());
  const col = {};
  Object.entries(HEADERS).forEach(([key, re]) => {
    const i = head.findIndex((c) => c && re.test(c));
    if (i >= 0) col[key] = i;
  });
  const get = (r, k) => (col[k] == null ? undefined : r[col[k]]);
  if (col.date == null && (col.week == null || col.day == null)) {
    throw new Error('The sheet needs a "Date" column, or "Week" and "Day" columns, to know when each workout falls.');
  }

  let skipped = 0;
  const raw = [];
  sheet.rows.slice(h + 1).forEach((r, i) => {
    const exercise = clean(get(r, 'exercise'));
    if (!exercise) return;
    const week = get(r, 'week');
    const type = clean(get(r, 'type'));
    /* A "Pre"/baseline section, or rows marked already completed, are a log
       of the past — not part of the plan to schedule. */
    if ((col.week != null && !Number.isFinite(Number(week))) || /^completed$/i.test(type)) { skipped += 1; return; }
    const date = toDayKey(get(r, 'date'), sheet.date1904);
    raw.push({
      row: h + 2 + i,
      week: Number.isFinite(Number(week)) ? Number(week) : null,
      date,
      day: clean(get(r, 'day')),
      order: Number(get(r, 'order')),
      exercise,
      sets: num(get(r, 'sets')),
      reps: get(r, 'reps'),
      load: num(get(r, 'load')),
      prescription: clean(get(r, 'prescription')),
      note: clean(get(r, 'note')),
      type,
      block: clean(get(r, 'block')),
      window: clean(get(r, 'window')),
    });
  });
  if (!raw.length) throw new Error('No workouts found under the header row.');

  /* Every item gets a day offset from the program's first day. Real dates
     win when the sheet has them; otherwise week + weekday (or "Day 3"). */
  let offsets;
  let firstDate = null;
  if (raw.every((x) => x.date)) {
    firstDate = raw.map((x) => x.date).sort()[0];
    offsets = raw.map((x) => daysBetween(firstDate, x.date));
  } else {
    const idx = (d) => {
      const n = String(d).match(/(\d+)/);
      if (/^day\s*\d+/i.test(d) && n) return { n: Number(n[1]) - 1, named: false };
      const w = WEEKDAYS.indexOf(String(d).slice(0, 3).toLowerCase());
      return { n: w, named: true };
    };
    const base = idx(raw[0].day);
    if (base.n < 0) throw new Error(`Couldn't read the day "${raw[0].day}". Use weekday names or "Day 1", "Day 2"...`);
    offsets = raw.map((x) => {
      const d = idx(x.day);
      if (d.n < 0) throw new Error(`Couldn't read the day "${x.day}" on row ${x.row}.`);
      const within = d.named ? (d.n - base.n + 7) % 7 : d.n;
      return ((x.week || 1) - 1) * 7 + within;
    });
  }
  const items = raw.map((x, i) => ({ ...x, offset: offsets[i] }));
  return {
    sheetName: sheet.name,
    firstDate,
    items,
    skipped,
    days: new Set(items.map((x) => x.offset)).size,
    weeks: Math.max(...items.map((x) => x.week || Math.floor(x.offset / 7) + 1)),
  };
}

function headerRow(rows) {
  return rows.findIndex((r) => (r || []).some((c) => typeof c === 'string' && HEADERS.exercise.test(c.trim())));
}

const clean = (v) => (v == null ? '' : String(v).replace(/\s+/g, ' ').trim());
const num = (v) => (v === '' || v == null || !Number.isFinite(Number(v)) ? null : Number(v));

/** Excel serial date, a Date, or "12/7/2026" / "2026-12-07" text -> day key. */
export function toDayKey(v, date1904 = false) {
  if (v == null || v === '') return null;
  if (typeof v === 'number' && v > 59) {
    const ms = Date.UTC(date1904 ? 1904 : 1899, date1904 ? 0 : 11, date1904 ? 1 : 30) + Math.round(v) * 86400000;
    return new Date(ms).toISOString().slice(0, 10);
  }
  const s = String(v).trim();
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  m = s.match(/^(\d{1,2})[/.](\d{1,2})[/.](\d{2,4})$/);
  if (m) {
    const y = m[3].length === 2 ? `20${m[3]}` : m[3];
    return `${y}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`;
  }
  return null;
}

/* Day math in UTC, so a daylight-saving change can never shift a workout. */
const utc = (k) => { const [y, m, d] = k.split('-').map(Number); return Date.UTC(y, m - 1, d); };
export const daysBetween = (a, b) => Math.round((utc(b) - utc(a)) / 86400000);
export const shiftDay = (k, n) => new Date(utc(k) + n * 86400000).toISOString().slice(0, 10);

/* ------------------------------------------------------------- building -- */

/**
 * Lay the parsed items onto the calendar from `startDay`. Exercises are
 * matched to the library by name; ones that aren't there are returned in
 * `newExercises` for the caller to add when the import is confirmed.
 */
export function buildPlan(parsed, startDay, exercises, programId) {
  const lib = [...exercises];
  const newExercises = [];
  const byOffset = new Map();
  [...parsed.items]
    .sort((a, b) => a.offset - b.offset || (a.order || 0) - (b.order || 0))
    .forEach((x) => {
      if (!byOffset.has(x.offset)) byOffset.set(x.offset, []);
      byOffset.get(x.offset).push(x);
    });

  const plan = {};
  byOffset.forEach((rows, offset) => {
    const day = shiftDay(startDay, offset);
    const first = rows[0];
    const labels = [...new Set(rows.map((r) => r.exercise))];
    const optional = rows.every((r) => /bonus|optional/i.test(r.type));
    plan[day] = [{
      id: newId(),
      programId,
      name: `${first.week ? `Week ${first.week}: ` : ''}${labels.join(' + ')}`,
      note: [first.block, optional ? 'Optional' : '', first.window].filter(Boolean).join(' · '),
      blocks: rows.map((r) => rowToBlock(r, lib, newExercises)),
    }];
  });
  return { plan, newExercises };
}

const normName = (s) => String(s).toLowerCase().replace(/[^a-z0-9]/g, '').replace(/s$/, '');
const minutesIn = (s) => { const m = String(s || '').match(/(\d+)\s*-?\s*min/i); return m ? Number(m[1]) : null; };

function findOrCreateExercise(name, track, lib, created) {
  const key = normName(name);
  const hit = lib.find((e) => !e.archived && normName(e.name) === key);
  if (hit) return hit.id;
  const ex = {
    id: newId(),
    name: name.charAt(0).toUpperCase() + name.slice(1),
    category: track === 'distance' ? 'Cardio' : track === 'weight_reps' ? 'Other' : 'Bodyweight',
    track,
    archived: false,
  };
  lib.push(ex);
  created.push(ex);
  return ex.id;
}

/** One spreadsheet row -> one workout block. */
export function rowToBlock(r, lib, created) {
  const text = `${r.exercise} ${r.prescription}`;
  const note = [r.prescription, r.note].filter(Boolean).join(' — ');
  const reps = r.reps == null ? '' : String(r.reps).trim();
  const dist = reps.match(/^(?:(\d+)\s*x\s*)?(\d+(?:\.\d+)?)\s*(m|km|mi)\b/i);
  const repNum = /^\d+(\s*\/\s*side)?$/i.test(reps) ? parseInt(reps, 10) : null;
  const windowMin = minutesIn(r.window);

  /* Straight sets: there's a set count, a numeric rep target, or a distance. */
  if (dist || (repNum != null && !/amrap|emom|for time/i.test(text))) {
    const label = r.exercise.split(/\s+[—–-]\s+|\s*\(/)[0].trim() || r.exercise;
    const track = dist ? 'distance' : r.load != null ? 'weight_reps' : 'reps';
    const exerciseId = findOrCreateExercise(label, track, lib, created);
    const meters = dist ? Number(dist[2]) * ({ m: 1, km: 1000, mi: 1609 }[dist[3].toLowerCase()]) : null;
    const count = dist?.[1] ? Number(dist[1]) : r.sets || 1;
    const block = makeBlock('straight', {
      exerciseId,
      sets: Array.from({ length: count }, () => makeSet({ weight: r.load, reps: dist ? null : repNum, distance: meters })),
    });
    if (label !== r.exercise) block.name = r.exercise;
    block.note = note;
    return block;
  }

  let block;
  if (/amrap/i.test(text)) {
    block = makeBlock('amrap', { minutes: minutesIn(text) || minutesIn(reps) || windowMin || 12 });
  } else if (/emom/i.test(text)) {
    block = makeBlock('emom', { minutes: minutesIn(text) || windowMin || 10 });
  } else {
    /* "For time", and anything written free-form (a KB circuit, a walk):
       logged as a time and rounds, with the written workout as its note. */
    const rounds = (text.match(/(\d+)\s*rounds?/i) || [])[1];
    const cap = (`${text} ${r.note}`.match(/cap\s*(\d+)\s*min/i) || [])[1];
    block = makeBlock('rft', { rounds: rounds ? Number(rounds) : 1, capMinutes: cap ? Number(cap) : windowMin || 30 });
  }
  block.name = r.exercise;
  block.note = note;
  return block;
}

/** Program name from the file name: "12_Week_Training_Program.xlsx" -> "12 Week Training Program". */
export function programNameFrom(fileName) {
  return String(fileName || 'Imported routine').replace(/\.[^.]+$/, '').replace(/[_]+/g, ' ').trim() || 'Imported routine';
}
