'use strict';
// Daymark data model (format v3, or v4 when the data uses an archived habit or a skipped day). Pure functions with no DOM,
// shared by the app, the tests and the reminder job.
//
// State:  { v: 3, habits: [ Habit ] }
// Habit:  { id, name, color, ord, at, del,
//           kind:  'build' | 'quit',        quit habits count every day as clean unless a slip is logged
//           since: 'YYYY-MM-DD' | '',       quit habits only: the first day that counts
//           track: 'yn' | 'count',          count habits only apply to build habits
//           goals: [ [fromDay, goal] ],     count habits only: the goal in force from each date, oldest first
//           tap:   'add' | 'total',         count habits only: what tapping the home circle does
//           arch:  true | absent,           archived: hidden from the home list and from reminders, history kept (format 4)
//           rem:   { t, d, tz } | absent,   build habits only: a daily reminder. t = 'HH:MM' local time,
//                                           d = weekdays as a bit mask (Sunday = 1 ... Saturday = 64, every day = 127),
//                                           tz = IANA time zone. Sent by the reminder job in the data repo, not by the app.
//           ...unknown fields (kept as they are, so a newer app's settings survive this app's edits),
//           days: { 'YYYY-MM-DD': Entry } }
// Entry:  [ d, note, at ]  (stored as an array; d is a number)
//           yes/no build habit  d = 1 done, 0 not done
//           quit habit          d = 1 slipped, 0 clean
//           count habit         d = how many, done when d >= the goal for that day
//           build habit         d = -1 means the day was skipped: it does not count and does not break a streak (format 4)
//
// Every change carries a timestamp ("at"). Merging two copies keeps the newer change per habit
// setting and per day, so unchecked days and deleted habits stay that way instead of coming back.
// merge() never drops anything, which makes it order-independent and safe to repeat.
(function (root) {
  const VERSION = '1.5.2', FORMAT = 3, FORMAT_NEW = 4;   // FORMAT: what is written normally. FORMAT_NEW: written only when archive or skip is in use
  const COLORS = ['#2f8f6b', '#3b7dd8', '#7a5cd0', '#c2528b', '#d6524a', '#d9822b', '#b59a1c', '#4c8c99'];
  const NOTE_MAX = 500, NAME_MAX = 60, DESC_MAX = 200, COUNT_MAX = 99999;
  const SINCE_MIN = '2000-01-01', SINCE_MAX = '2099-12-31';
  const SENT = '0000-00-00';                      // "from the beginning" in a goal list
  const FLIP_MAX_DAYS = 3660;                     // most days rewritten when a quit habit becomes a build habit
  const DAY_RE = /^\d{4}-\d{2}-\d{2}$/, ID_RE = /^[\w-]{1,40}$/, X_KEY = /^[A-Za-z][A-Za-z0-9]{0,23}$/;
  const KNOWN = new Set(['id', 'name', 'color', 'ord', 'at', 'del', 'kind', 'since', 'track', 'goals', 'tap', 'rem', 'arch', 'desc', 'x', 'days']);
  const DAILY_ID = '_daily';                     // the hidden record that holds the daily-reminder setting
  const REM_T = /^([01]\d|2[0-3]):[0-5]\d$/, REM_TZ = /^(UTC|[A-Za-z][A-Za-z0-9_+-]*(\/[A-Za-z0-9_+-]+){1,2})$/;

  // ---- dates (local time; noon avoids daylight-saving edges) ----
  const pad = n => String(n).padStart(2, '0');
  const key = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const parseKey = k => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d, 12); };
  const validDay = k => typeof k === 'string' && DAY_RE.test(k) && key(parseKey(k)) === k;
  const validSince = k => validDay(k) && k >= SINCE_MIN && k <= SINCE_MAX;
  const today = () => { const d = new Date(); d.setHours(12, 0, 0, 0); return d; };
  const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
  // whole-day numbers (no daylight-saving drift), for counting days between two keys
  const dayNum = k => { const [y, m, d] = k.split('-').map(Number); return Math.round(Date.UTC(y, m - 1, d) / 864e5); };
  const keyOfNum = n => { const d = new Date(n * 864e5); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`; };

  // "3 days ago" for a note's date
  function relDay(k, tk) {
    const d = dayNum(tk || key(today())) - dayNum(k);
    if (d < 0) return '';
    if (d === 0) return 'Today';
    if (d === 1) return 'Yesterday';
    if (d < 60) return d + ' days ago';
    if (d < 730) { const m = Math.floor(d / 30.4); return m + (m === 1 ? ' month ago' : ' months ago'); }
    return Math.floor(d / 365.25) + ' years ago';
  }

  // ---- change clock: always moves forward, even if this device's clock is behind ----
  let clock = 0;
  const stamp = () => (clock = Math.max(Date.now(), clock + 1));
  const observe = at => { if (at > clock) clock = at; };
  function cleanAt(x) {
    x = Number(x);
    if (!Number.isFinite(x) || x < 0) return 0;
    return Math.min(Math.floor(x), Date.now() + 30 * 864e5);
  }

  const newId = () => {
    const a = new Uint8Array(8), c = root.crypto;
    if (c && c.getRandomValues) c.getRandomValues(a); else for (let i = 0; i < 8; i++) a[i] = Math.floor(Math.random() * 256);
    return 'h' + Array.from(a, b => b.toString(16).padStart(2, '0')).join('');
  };
  const clip = (s, max) => {
    let t = String(s).slice(0, max);
    if (/[\ud800-\udbff]$/.test(t)) t = t.slice(0, -1); // do not cut an emoji in half
    return t;
  };
  // A description is one plain-text paragraph: line breaks and runs of spaces become single spaces.
  const cleanDesc = v => typeof v === 'string' ? clip(v.replace(/\s+/g, ' ').trim(), DESC_MAX).trim() : '';
  const cleanGoal = g => { g = Math.floor(Number(g)); return Number.isFinite(g) ? Math.min(COUNT_MAX, Math.max(1, g)) : 1; };
  const cleanD = d => {
    if (d === true) return 1;
    if (typeof d !== 'number' || !Number.isFinite(d)) return 0;
    return Math.min(COUNT_MAX, Math.max(0, Math.floor(d)));
  };
  const SKIP = -1;                                // a skipped day (build habits only)
  const cleanDay = d => (d === SKIP ? SKIP : cleanD(d));

  // A reminder is kept only if every part is valid; anything else means "no reminder".
  // Key order is fixed (t, d, tz): the file text must be the same on every device and every version.
  function cleanRem(r) {
    if (!r || typeof r !== 'object' || Array.isArray(r)) return null;
    if (typeof r.t !== 'string' || !REM_T.test(r.t)) return null;
    if (!Number.isInteger(r.d) || r.d < 1 || r.d > 127) return null;
    if (typeof r.tz !== 'string' || r.tz.length > 64 || !REM_TZ.test(r.tz)) return null;
    return { t: r.t, d: r.d, tz: r.tz };
  }

  // The daily reminder: one switch, a time and a time zone. Anything invalid reads as "not set".
  function cleanDaily(r) {
    if (!r || typeof r !== 'object' || Array.isArray(r)) return null;
    if (typeof r.on !== 'boolean' || typeof r.t !== 'string' || !REM_T.test(r.t)) return null;
    if (typeof r.tz !== 'string' || r.tz.length > 64 || !REM_TZ.test(r.tz)) return null;
    return { on: r.on, t: r.t, tz: r.tz };
  }

  const entry = (d, n, at) => ({ d, n, at });
  const cloneJSON = v => JSON.parse(JSON.stringify(v));
  // Every habit passes through here, so every field always exists (with its default).
  const mkHabit = o => ({
    id: o.id, name: o.name, color: o.color, ord: o.ord, at: o.at, del: o.del,
    kind: o.kind === 'quit' ? 'quit' : 'build',
    since: typeof o.since === 'string' ? o.since : '',
    track: o.track === 'count' ? 'count' : 'yn',
    goals: Array.isArray(o.goals) ? o.goals.map(g => [g[0], g[1]]) : [],
    tap: o.tap === 'total' ? 'total' : 'add',
    arch: o.arch === true && o.del !== true,
    desc: cleanDesc(o.desc),
    rem: o.kind === 'quit' || o.del === true ? null : cleanRem(o.rem),   // build habits only
    x: o.x && typeof o.x === 'object' ? cloneJSON(o.x) : {},
    days: o.days
  });
  const blank = () => ({ v: FORMAT, habits: [] });

  // ---- reading data (accepts v1 to v4 files; rejects anything newer) ----
  function normEntry(e) {
    let d, n, at;
    if (Array.isArray(e)) [d, n, at] = e;
    else if (e && typeof e === 'object') ({ d, n, at } = e);
    else return null;
    return entry(cleanDay(d), typeof n === 'string' ? clip(n, NOTE_MAX) : '', cleanAt(at));
  }

  function parseGoals(raw) {
    const m = new Map();
    if (Array.isArray(raw)) for (const g of raw) if (Array.isArray(g) && typeof g[0] === 'string' && DAY_RE.test(g[0])) m.set(g[0], cleanGoal(g[1]));
    let list = [...m.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    if (list.length > 500) list = list.slice(-500);
    if (!list.length) list = [[SENT, 1]];
    list[0] = [SENT, list[0][1]];                    // the first goal always covers every earlier day
    return list;
  }

  // Fields this version does not know about are kept (so a newer app's settings are not lost), within limits.
  function pickX(h) {
    const x = {};
    let n = 0;
    for (const [k, v] of Object.entries(h)) {
      if (KNOWN.has(k) || !X_KEY.test(k)) continue;  // X_KEY also rules out "__proto__"
      if (++n > 20) break;
      x[k] = v;
    }
    try {
      const s = JSON.stringify(x);
      return s.length > 2000 ? {} : JSON.parse(s);
    } catch (e) { return {}; }
  }

  function normalize(raw) {
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.habits)) throw new Error('This is not a Daymark file.');
    if (raw.v !== undefined && raw.v !== 1 && raw.v !== 2 && raw.v !== 3 && raw.v !== 4) {
      const newer = typeof raw.v === 'number' && raw.v > FORMAT_NEW;
      const e = new Error(newer ? 'This file was made by a newer version of Daymark. Update the app first.' : 'This is not a Daymark file.');
      e.code = newer ? 'newer' : 'invalid';
      throw e;
    }
    const map = new Map();
    raw.habits.forEach((h, i) => {
      if (!h || typeof h !== 'object') return;
      const legacy = Array.isArray(h.days), id = typeof h.id === 'string' && ID_RE.test(h.id) ? h.id : newId();
      const del = h.del === true || id === DAILY_ID;       // the settings record can never show up as a habit
      const at = legacy ? 1 : cleanAt(h.at);
      const kind = h.kind === 'quit' ? 'quit' : 'build';
      const track = kind === 'quit' ? 'yn' : (h.track === 'count' ? 'count' : 'yn');
      const nh = mkHabit({
        id,
        name: del ? '' : (clip(String(h.name == null ? '' : h.name).trim(), NAME_MAX) || 'Habit'),
        color: COLORS.includes(h.color) ? h.color : COLORS[0],
        ord: Number.isFinite(h.ord) ? h.ord : i,
        at, del, kind,
        since: kind === 'quit' ? (validSince(h.since) ? h.since : (at > 0 && key(new Date(at)) >= SINCE_MIN ? key(new Date(at)) : SINCE_MIN)) : '',
        track,
        goals: track === 'count' ? parseGoals(h.goals) : [],
        tap: h.tap === 'total' ? 'total' : 'add',
        arch: h.arch === true && !del,
        desc: cleanDesc(h.desc),
        rem: cleanRem(h.rem),
        x: pickX(h), days: {}
      });
      if (legacy) {
        for (const k of h.days) if (validDay(k)) nh.days[k] = entry(1, '', 1);
      } else if (h.days && typeof h.days === 'object') {
        for (const [k, e] of Object.entries(h.days)) {
          if (!validDay(k)) continue;
          const ne = normEntry(e);
          if (ne) { if (ne.d < 0 && kind === 'quit') ne.d = 0; nh.days[k] = ne; }   // quit habits have no skipped days

        }
      }
      map.set(nh.id, map.has(nh.id) ? mergeHabit(map.get(nh.id), nh) : nh);
    });
    const out = { v: FORMAT, habits: [...map.values()] };
    for (const h of out.habits) { observe(h.at); for (const e of Object.values(h.days)) observe(e.at); }
    return out;
  }

  // ---- writing data: one habit per line, fixed order, so equal data is equal text ----
  // Skipped days only exist on live build habits. Anywhere else a stray -1 is written as 0.
  const skipsHere = h => h.kind === 'build' && !h.del;
  // Archive and skip are the only things older versions would misread, so only they raise the format number:
  // data that uses neither is written exactly as before (format 3, same text).
  const needsNew = s => s.habits.some(h => !h.del && (h.arch || (skipsHere(h) && Object.values(h.days).some(e => e.d < 0))));
  function canon(s) {
    const hs = [...s.habits].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const lines = hs.map(h => {
      const days = {};
      const keep = skipsHere(h);
      for (const k of Object.keys(h.days).sort()) { const e = h.days[k]; days[k] = [e.d < 0 && !keep ? 0 : e.d, e.n, e.at]; }
      // v1.2 keeps a reminder as an "unknown" field and writes those sorted by name, so we do the same:
      // then a v1.2 device and a v1.3 device produce identical text and never rewrite each other's file.
      const ext = Object.assign({}, h.x);
      if (h.rem) ext.rem = { t: h.rem.t, d: h.rem.d, tz: h.rem.tz };
      if (h.arch && !h.del) ext.arch = true;           // sorted in with the other extras, like rem
      if (h.desc) ext.desc = h.desc;                   // older versions keep it as an unknown field and write it in the same place
      const x = {};
      for (const k of Object.keys(ext).sort()) x[k] = ext[k];
      return JSON.stringify({
        id: h.id, name: h.name, color: h.color, ord: h.ord, at: h.at, del: h.del,
        kind: h.kind, since: h.since, track: h.track, goals: h.goals, tap: h.tap, ...x, days
      });
    });
    return '{"app":"daymark","v":' + (needsNew(s) ? FORMAT_NEW : FORMAT) + ',"habits":[\n' + lines.join(',\n') + '\n]}\n';
  }

  // ---- merging ----
  const newerOf = (a, b) => {
    if (a.at !== b.at) return a.at > b.at ? a : b;
    return JSON.stringify(a) >= JSON.stringify(b) ? a : b; // same time: pick the same one on every device
  };
  const metaOf = h => ({
    id: h.id, name: h.name, color: h.color, ord: h.ord, at: h.at, del: h.del,
    kind: h.kind, since: h.since, track: h.track, goals: h.goals, tap: h.tap, rem: h.rem, arch: h.arch, desc: h.desc, x: h.x
  });

  function mergeHabit(a, b) {
    const w = newerOf(metaOf(a), metaOf(b));
    const days = {};
    for (const src of [a.days, b.days]) {
      for (const [k, e] of Object.entries(src)) days[k] = days[k] ? newerOf(days[k], e) : e;
    }
    return mkHabit(Object.assign({}, w, { days }));
  }

  function merge(a, b) {
    const map = new Map();
    for (const h of [...a.habits, ...b.habits]) {
      map.set(h.id, map.has(h.id) ? mergeHabit(map.get(h.id), h) : mergeHabit(h, h)); // mergeHabit copies days
    }
    return { v: FORMAT, habits: [...map.values()] };
  }

  // ---- reading helpers ----
  const byOrd = (a, b) => (a.ord - b.ord) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const visible = s => s.habits.filter(h => !h.del && !h.arch).sort(byOrd);          // active habits: the home list
  const archived = s => s.habits.filter(h => !h.del && h.arch).sort(byOrd);
  const live = s => s.habits.filter(h => !h.del).sort(byOrd);                         // active and archived

  // The goal in force on a day (count habits); 1 for everything else.
  function goalOn(h, k) {
    if (h.track !== 'count' || !h.goals.length) return 1;
    let g = h.goals[0][1];
    for (const [from, v] of h.goals) { if (from <= k) g = v; else break; }
    return g;
  }

  // What one day looks like. state: done | clean | partial | none | slip | pre | skip.
  // level (for shading): 0 nothing, 1 under half the goal, 2 half or more, 3 done.
  function dayInfo(h, k) {
    const e = h.days[k], v = e ? e.d : 0;
    if (h.kind === 'quit') {
      if (h.since && k < h.since) return { state: 'pre', value: v, goal: 1, done: false, level: 0 };
      return v >= 1 ? { state: 'slip', value: v, goal: 1, done: false, level: 0 } : { state: 'clean', value: 0, goal: 1, done: true, level: 3 };
    }
    if (v < 0) return { state: 'skip', value: 0, goal: goalOn(h, k), done: false, level: 0 };
    if (h.track === 'count') {
      const g = goalOn(h, k);
      if (v >= g) return { state: 'done', value: v, goal: g, done: true, level: 3 };
      return { state: v > 0 ? 'partial' : 'none', value: v, goal: g, done: false, level: v <= 0 ? 0 : v * 2 >= g ? 2 : 1 };
    }
    return v >= 1 ? { state: 'done', value: v, goal: 1, done: true, level: 3 } : { state: 'none', value: 0, goal: 1, done: false, level: 0 };
  }
  const isDone = (h, k) => dayInfo(h, k).done;

  function quitStats(h, tk) {
    const t = dayNum(tk), s0 = dayNum(h.since);
    if (t < s0) return { current: 0, best: 0, total: 0, rate: 0 };
    const slips = Object.keys(h.days).filter(k => k >= h.since && k <= tk && h.days[k].d >= 1).map(dayNum).sort((a, b) => a - b);
    let prev = s0 - 1, best = 0;
    for (const n of slips) { best = Math.max(best, n - prev - 1); prev = n; }
    best = Math.max(best, t - prev);
    const from = Math.max(s0, t - 29), len = t - from + 1, inWindow = slips.filter(n => n >= from).length;
    return { current: t - prev, best, total: t - s0 + 1 - slips.length, rate: Math.round((len - inWindow) / len * 100) };
  }

  function stats(h) {
    const t = today();
    if (h.kind === 'quit') return quitStats(h, key(t));
    // A skipped day neither counts nor breaks a streak; the 30-day rate leaves skipped days out.
    const keys = Object.keys(h.days);
    const done = new Set(keys.filter(k => isDone(h, k))), skip = new Set(keys.filter(k => h.days[k].d < 0));
    const tkey = key(t);
    let current = 0, d = done.has(tkey) || skip.has(tkey) ? t : addDays(t, -1);   // an unmarked today is not a miss yet
    for (;; d = addDays(d, -1)) {
      const k = key(d);
      if (done.has(k)) current++;
      else if (!skip.has(k)) break;
    }
    let best = 0, run = 0, prev = '';
    for (const k of [...done, ...skip].sort()) {
      if (prev && dayNum(k) !== dayNum(prev) + 1) run = 0;                    // unmarked days in between end the run
      if (done.has(k)) { run++; best = Math.max(best, run); }
      prev = k;
    }
    let last30 = 0, skipped30 = 0;
    for (let i = 0; i < 30; i++) { const k = key(addDays(t, -i)); if (done.has(k)) last30++; else if (skip.has(k)) skipped30++; }
    return { current, best, total: done.size, rate: skipped30 >= 30 ? 0 : Math.round(last30 / (30 - skipped30) * 100) };
  }

  // notes of one habit, newest first; with a "YYYY-MM" prefix only that month's
  function notes(h, prefix) {
    return Object.keys(h.days).filter(k => h.days[k].n && (!prefix || k.startsWith(prefix))).sort().reverse().map(k => ({ k, n: h.days[k].n }));
  }

  // ---- changes made on this device ----
  function addHabit(s, name, color, opts) {
    const o = opts || {}, kind = o.kind === 'quit' ? 'quit' : 'build';
    const track = kind === 'quit' ? 'yn' : (o.track === 'count' ? 'count' : 'yn');
    const h = mkHabit({
      id: newId(), name: clip(String(name).trim(), NAME_MAX) || 'Habit',
      color: COLORS.includes(color) ? color : COLORS[0],
      ord: stamp(), at: stamp(), del: false,   // new habits go last, in creation order, on every device
      kind, since: kind === 'quit' ? (validSince(o.since) ? o.since : key(today())) : '',
      track, goals: track === 'count' ? [[SENT, cleanGoal(o.goal)]] : [], tap: o.tap === 'total' ? 'total' : 'add',
      rem: kind === 'quit' ? null : cleanRem(o.rem),
      desc: cleanDesc(o.desc),
      days: {}
    });
    s.habits.push(h);
    return h;
  }

  // What the habit should become. Anything not given stays as it is.
  function target(h, next) {
    const tk = key(today());
    const kind = next.kind === 'quit' || next.kind === 'build' ? next.kind : h.kind;
    const track = kind === 'quit' ? 'yn' : (next.track === 'count' || next.track === 'yn' ? next.track : h.track);
    const since = kind === 'quit' ? (validSince(next.since) ? next.since : (h.kind === 'quit' ? h.since : tk)) : '';
    const goal = cleanGoal(next.goal != null ? next.goal : (h.track === 'count' ? goalOn(h, tk) : 1));
    const tap = next.tap === 'total' || next.tap === 'add' ? next.tap : h.tap;
    // a reminder only exists on build habits; "rem" in next (a reminder or null) changes it, otherwise it stays
    const rem = kind === 'quit' ? null : ('rem' in next ? cleanRem(next.rem) : h.rem);
    return { kind, track, since, goal, tap, rem, desc: 'desc' in next ? cleanDesc(next.desc) : h.desc };
  }

  // A new goal applies from today on; earlier days keep the goal they had.
  function setGoal(h, g, tk) {
    const hasPast = Object.keys(h.days).some(k => k < tk);
    const list = hasPast ? h.goals.filter(x => x[0] < tk).concat([[tk, g]]) : [[SENT, g]];
    const out = [];
    for (const e of list) if (!out.length || out[out.length - 1][1] !== e[1]) out.push(e);
    out[0] = [SENT, out[0][1]];
    h.goals = out;
  }

  // Applies the changes to h and tallies what happened to the history in rep. Returns true if anything changed.
  function applyChange(h, next, rep) {
    const T = target(h, next), tk = key(today());
    let changed = false, converted = false;
    const setDay = (k, d) => { const e = h.days[k]; h.days[k] = entry(d, e ? e.n : '', stamp()); };
    const count = (f, n) => { rep[f] = (rep[f] || 0) + (n === undefined ? 1 : n); };

    const toYn = () => {
      for (const k of Object.keys(h.days)) {
        const d = h.days[k].d;
        if (!d || d < 0) continue;                    // not done, or skipped: nothing to convert
        const nd = d >= goalOn(h, k) ? 1 : 0;
        count(nd ? 'kept' : 'dropped');
        if (nd !== d) setDay(k, nd);
      }
      h.track = 'yn'; h.goals = []; converted = changed = true;
    };
    const toCount = g => {
      for (const k of Object.keys(h.days)) {
        const d = h.days[k].d;
        if (d >= 1) { count('toGoal'); if (d !== g) setDay(k, g); }
      }
      h.track = 'count'; h.goals = [[SENT, g]]; converted = changed = true;
    };
    const toQuit = since => {
      for (const k of Object.keys(h.days)) {
        const d = h.days[k].d;
        if (d < 0) { count('skipsCleared'); setDay(k, 0); }             // quit habits have no skipped days
        else if (k >= since && d >= 1) { count('cleared'); setDay(k, 0); }
      }
      h.kind = 'quit'; h.since = since; changed = true;
    };
    const toBuild = () => {
      const t = dayNum(tk), from = Math.max(dayNum(h.since), t - FLIP_MAX_DAYS);
      for (let n = from; n <= t; n++) {
        const k = keyOfNum(n), e = h.days[k];
        if (e && e.d >= 1) { count('slipsToNot'); setDay(k, 0); } else { count('cleanToDone'); setDay(k, 1); }
      }
      h.kind = 'build'; h.since = ''; changed = true;
    };

    if (T.kind === 'quit') {
      if (h.track === 'count') toYn();                // get to yes/no while it is still a build habit
      if (h.kind === 'build') toQuit(T.since);
      else if (h.since !== T.since) {
        if (T.since < h.since) {
          let n = 0;
          for (const k of Object.keys(h.days)) if (k >= T.since && k < h.since && h.days[k].d >= 1) n++;
          if (n) { rep.slipsInRange = n; rep.rangeFrom = T.since; rep.rangeTo = h.since; }
        }
        h.since = T.since; changed = true;
      }
    } else {
      if (h.kind === 'quit') toBuild();               // flip clean/slipped first, then change the tracking
      if (h.track === 'yn' && T.track === 'count') toCount(T.goal);
      else if (h.track === 'count' && T.track === 'yn') toYn();
    }
    if (h.track === 'count' && !converted && T.goal !== goalOn(h, tk)) { setGoal(h, T.goal, tk); changed = true; }
    if (h.tap !== T.tap) { h.tap = T.tap; changed = true; }
    if (h.rem && !T.rem && T.kind === 'quit') count('remCleared');   // switching to quit removes the reminder
    if (JSON.stringify(h.rem) !== JSON.stringify(T.rem)) { h.rem = T.rem; changed = true; }
    if (h.desc !== T.desc) { h.desc = T.desc; changed = true; }
    return changed;
  }

  function editHabit(h, name, color, next) {
    const n = clip(String(name).trim(), NAME_MAX) || h.name, c = COLORS.includes(color) ? color : h.color;
    let changed = false;
    if (n !== h.name || c !== h.color) { h.name = n; h.color = c; changed = true; }
    if (next && applyChange(h, next, {})) changed = true;
    if (changed) h.at = stamp();
    return changed;
  }

  // Dry run on a copy: what would editHabit do to the history? confirm is true when the person should be asked.
  function planChange(h, next) {
    const c = cloneJSON(h), rep = {};
    applyChange(c, next, rep);
    rep.confirm = c.kind !== h.kind || c.track !== h.track || !!rep.slipsInRange;   // a reminder change alone needs no question
    rep.from = { kind: h.kind, track: h.track, since: h.since };
    rep.to = { kind: c.kind, track: c.track, since: c.since, goal: c.track === 'count' ? goalOn(c, key(today())) : 1 };
    return rep;
  }

  function deleteHabit(h) { h.del = true; h.arch = false; h.name = ''; h.desc = ''; h.days = {}; h.rem = null; h.at = stamp(); }

  // ---- the daily reminder lives in a hidden, already-removed record, so it syncs like any habit and
  // older versions keep it untouched (they treat its setting as an unknown field) ----
  const getDaily = s => {
    const r = s.habits.find(h => h.id === DAILY_ID);
    return r ? cleanDaily(r.x.daily) : null;
  };
  // Returns false when nothing changed (so no needless change time and no needless sync).
  function setDaily(s, v) {
    const next = cleanDaily(v);
    if (!next) return false;
    let r = s.habits.find(h => h.id === DAILY_ID);
    const cur = r ? cleanDaily(r.x.daily) : null;
    if (cur && cur.on === next.on && cur.t === next.t && cur.tz === next.tz) return false;
    if (!r && !next.on) return false;                    // nothing stored and nothing to turn off
    if (!r) {
      r = mkHabit({ id: DAILY_ID, name: '', color: COLORS[0], ord: 0, at: 0, del: true, kind: 'build', since: '', track: 'yn', goals: [], tap: 'add', days: {} });
      s.habits.push(r);
    }
    r.x = Object.assign({}, r.x, { daily: next });
    r.at = stamp();
    return true;
  }
  function moveUp(s, h) {
    const list = visible(s), i = list.indexOf(h);
    if (i < 1) return false;
    list.splice(i, 1); list.splice(i - 1, 0, h);
    list.forEach((x, j) => { if (x.ord !== j) { x.ord = j; x.at = stamp(); } });
    return true;
  }
  function moveDown(s, h) {
    const list = visible(s), i = list.indexOf(h);
    if (i < 0 || i >= list.length - 1) return false;
    list.splice(i, 1); list.splice(i + 1, 0, h);
    list.forEach((x, j) => { if (x.ord !== j) { x.ord = j; x.at = stamp(); } });
    return true;
  }
  // yes/no and quit habits flip between 0 and 1; a count habit flips between 0 and its goal
  function toggleDay(h, k) {
    const e = h.days[k], g = goalOn(h, k);
    const nd = h.track === 'count' ? (e && e.d >= g ? 0 : g) : (e && e.d >= 1 ? 0 : 1);
    h.days[k] = entry(nd, e ? e.n : '', stamp());
  }
  function setCount(h, k, n) {
    const e = h.days[k], v = cleanD(Math.floor(Number(n)));
    if ((e ? e.d : 0) === v) return false;
    h.days[k] = entry(v, e ? e.n : '', stamp());
    return true;
  }
  const addOne = (h, k) => setCount(h, k, (h.days[k] ? Math.max(h.days[k].d, 0) : 0) + 1);
  // Skip a day (or take the skip back). Build habits only. Only a day with nothing recorded can be skipped,
  // so a done day or a count is never thrown away silently. Returns false when nothing changed.
  function setSkip(h, k, on = true) {
    if (h.kind !== 'build') return false;
    const e = h.days[k], cur = e ? e.d : 0;
    if (on) {
      if (cur !== 0) return false;
      h.days[k] = entry(SKIP, e ? e.n : '', stamp());
    } else {
      if (cur >= 0) return false;
      h.days[k] = entry(0, e ? e.n : '', stamp());
    }
    return true;
  }
  const isSkipped = (h, k) => h.kind === 'build' && !!h.days[k] && h.days[k].d < 0;
  // Archive keeps the history, the notes and the reminder setting; the habit just leaves the home list and the reminders.
  function archiveHabit(h) {
    if (h.del || h.arch) return false;
    h.arch = true; h.at = stamp();
    return true;
  }
  function restoreHabit(h) {
    if (h.del || !h.arch) return false;
    h.arch = false; h.ord = stamp(); h.at = stamp();         // back at the bottom of the list, like a new habit
    return true;
  }
  function setNote(h, k, text) {
    const n = clip(String(text).trim(), NOTE_MAX), e = h.days[k];
    if ((e ? e.n : '') === n) return false;
    h.days[k] = entry(e ? e.d : 0, n, stamp());
    return true;
  }

  // Restore: make the app match the backup exactly. Everything in the backup gets a fresh
  // timestamp, and anything it does not contain is marked removed, so a synced device
  // does not bring it back.
  function replaceWith(local, imp) {
    const t = stamp(), out = new Map();
    imp.habits.filter(h => !h.del).sort(byOrd).forEach((h, i) => {
      const days = {};
      for (const [k, e] of Object.entries(h.days)) if (e.d !== 0 || e.n) days[k] = entry(e.d, e.n, t);
      out.set(h.id, mkHabit(Object.assign({}, h, { ord: i, at: t, del: false, days })));
    });
    for (const L of local.habits) {
      const o = out.get(L.id);
      if (!o) {
        out.set(L.id, L.del ? mergeHabit(L, L) : mkHabit(Object.assign({}, L, { name: '', desc: '', at: t, del: true, days: {} })));
        continue;
      }
      for (const k of Object.keys(L.days)) if (!o.days[k]) o.days[k] = entry(0, '', t);
    }
    return { v: FORMAT, habits: [...out.values()] };
  }

  const DM = {
    VERSION, FORMAT, FORMAT_NEW, SINCE_MAX, COLORS, NOTE_MAX, NAME_MAX, DESC_MAX, COUNT_MAX,
    key, parseKey, validDay, today, addDays, dayNum, relDay,
    blank, normalize, canon, merge, visible, archived, live, stats, dayInfo, isDone, goalOn, notes,
    cleanRem, cleanDaily, getDaily, setDaily, DAILY_ID, addHabit, editHabit, planChange, deleteHabit, moveUp, moveDown, toggleDay, setCount, addOne, setSkip, isSkipped, archiveHabit, restoreHabit, setNote, replaceWith,
    _stamp: stamp
  };
  if (typeof module === 'object' && module.exports) module.exports = DM; else root.DM = DM;
})(typeof globalThis !== 'undefined' ? globalThis : this);
