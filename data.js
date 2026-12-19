'use strict';
// Daymark data model (format v2). Pure functions with no DOM, shared by the app and the tests.
//
// State:  { v: 2, habits: [ Habit ] }
// Habit:  { id, name, color, ord, at, del, days: { 'YYYY-MM-DD': Entry } }
// Entry:  { d: 0|1, n: 'note', at }
//
// Every change carries a timestamp ("at"). Merging two copies keeps the newer
// change per habit setting and per day, so unchecked days and deleted habits
// stay that way instead of coming back. merge() never drops anything, which
// makes it order-independent and safe to repeat.
(function (root) {
  const VERSION = '1.1.0';
  const COLORS = ['#2f8f6b', '#3b7dd8', '#7a5cd0', '#c2528b', '#d6524a', '#d9822b', '#b59a1c', '#4c8c99'];
  const NOTE_MAX = 500, NAME_MAX = 60;
  const DAY_RE = /^\d{4}-\d{2}-\d{2}$/, ID_RE = /^[\w-]{1,40}$/;

  // ---- dates (local time; noon avoids daylight-saving edges) ----
  const pad = n => String(n).padStart(2, '0');
  const key = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const parseKey = k => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d, 12); };
  const validDay = k => typeof k === 'string' && DAY_RE.test(k) && key(parseKey(k)) === k;
  const today = () => { const d = new Date(); d.setHours(12, 0, 0, 0); return d; };
  const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };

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

  const entry = (d, n, at) => ({ d, n, at });
  const mkHabit = o => ({ id: o.id, name: o.name, color: o.color, ord: o.ord, at: o.at, del: o.del, days: o.days });
  const blank = () => ({ v: 2, habits: [] });

  // ---- reading data (accepts v1 files and v2 files; rejects anything else) ----
  function normEntry(e) {
    let d, n, at;
    if (Array.isArray(e)) [d, n, at] = e;
    else if (e && typeof e === 'object') ({ d, n, at } = e);
    else return null;
    return entry(d === 1 || d === true ? 1 : 0, typeof n === 'string' ? clip(n, NOTE_MAX) : '', cleanAt(at));
  }

  function normalize(raw) {
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.habits)) throw new Error('This is not a Daymark file.');
    if (raw.v !== undefined && raw.v !== 1 && raw.v !== 2) {
      const e = new Error(raw.v > 2 ? 'This file was made by a newer version of Daymark. Update the app first.' : 'This is not a Daymark file.');
      e.code = raw.v > 2 ? 'newer' : 'invalid';
      throw e;
    }
    const map = new Map();
    raw.habits.forEach((h, i) => {
      if (!h || typeof h !== 'object') return;
      const legacy = Array.isArray(h.days), del = h.del === true;
      const nh = mkHabit({
        id: typeof h.id === 'string' && ID_RE.test(h.id) ? h.id : newId(),
        name: del ? '' : (clip(String(h.name == null ? '' : h.name).trim(), NAME_MAX) || 'Habit'),
        color: COLORS.includes(h.color) ? h.color : COLORS[0],
        ord: Number.isFinite(h.ord) ? h.ord : i,
        at: legacy ? 1 : cleanAt(h.at),
        del, days: {}
      });
      if (legacy) {
        for (const k of h.days) if (validDay(k)) nh.days[k] = entry(1, '', 1);
      } else if (h.days && typeof h.days === 'object') {
        for (const [k, e] of Object.entries(h.days)) {
          if (!validDay(k)) continue;
          const ne = normEntry(e);
          if (ne) nh.days[k] = ne;
        }
      }
      map.set(nh.id, map.has(nh.id) ? mergeHabit(map.get(nh.id), nh) : nh);
    });
    const out = { v: 2, habits: [...map.values()] };
    for (const h of out.habits) { observe(h.at); for (const e of Object.values(h.days)) observe(e.at); }
    return out;
  }

  // ---- writing data: one habit per line, fixed order, so equal data is equal text ----
  function canon(s) {
    const hs = [...s.habits].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const lines = hs.map(h => {
      const days = {};
      for (const k of Object.keys(h.days).sort()) { const e = h.days[k]; days[k] = [e.d, e.n, e.at]; }
      return JSON.stringify({ id: h.id, name: h.name, color: h.color, ord: h.ord, at: h.at, del: h.del, days });
    });
    return '{"app":"daymark","v":2,"habits":[\n' + lines.join(',\n') + '\n]}\n';
  }

  // ---- merging ----
  const newerOf = (a, b) => {
    if (a.at !== b.at) return a.at > b.at ? a : b;
    return JSON.stringify(a) >= JSON.stringify(b) ? a : b; // same time: pick the same one on every device
  };
  const metaOf = h => ({ id: h.id, name: h.name, color: h.color, ord: h.ord, at: h.at, del: h.del });

  function mergeHabit(a, b) {
    const w = newerOf(metaOf(a), metaOf(b));
    const days = {};
    for (const src of [a.days, b.days]) {
      for (const [k, e] of Object.entries(src)) days[k] = days[k] ? newerOf(days[k], e) : e;
    }
    return mkHabit({ id: w.id, name: w.name, color: w.color, ord: w.ord, at: w.at, del: w.del, days });
  }

  function merge(a, b) {
    const map = new Map();
    for (const h of [...a.habits, ...b.habits]) {
      map.set(h.id, map.has(h.id) ? mergeHabit(map.get(h.id), h) : mergeHabit(h, h)); // mergeHabit copies days
    }
    return { v: 2, habits: [...map.values()] };
  }

  // ---- reading helpers ----
  const byOrd = (a, b) => (a.ord - b.ord) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const visible = s => s.habits.filter(h => !h.del).sort(byOrd);

  function stats(h) {
    const done = new Set(Object.keys(h.days).filter(k => h.days[k].d === 1));
    const t = today();
    let current = 0, d = done.has(key(t)) ? t : addDays(t, -1);
    while (done.has(key(d))) { current++; d = addDays(d, -1); }
    let best = 0, run = 0, prev = '';
    for (const k of [...done].sort()) {
      run = prev && key(addDays(parseKey(k), -1)) === prev ? run + 1 : 1;
      best = Math.max(best, run); prev = k;
    }
    let last30 = 0;
    for (let i = 0; i < 30; i++) if (done.has(key(addDays(t, -i)))) last30++;
    return { done, current, best, total: done.size, rate: Math.round(last30 / 30 * 100) };
  }

  // ---- changes made on this device ----
  function addHabit(s, name, color) {
    const h = mkHabit({
      id: newId(), name: clip(String(name).trim(), NAME_MAX) || 'Habit',
      color: COLORS.includes(color) ? color : COLORS[0],
      ord: stamp(), at: stamp(), del: false, days: {}   // new habits go last, in creation order, on every device
    });
    s.habits.push(h);
    return h;
  }
  function editHabit(h, name, color) {
    const n = clip(String(name).trim(), NAME_MAX) || h.name, c = COLORS.includes(color) ? color : h.color;
    if (n === h.name && c === h.color) return false;
    h.name = n; h.color = c; h.at = stamp();
    return true;
  }
  function deleteHabit(h) { h.del = true; h.name = ''; h.days = {}; h.at = stamp(); }
  function moveUp(s, h) {
    const list = visible(s), i = list.indexOf(h);
    if (i < 1) return false;
    list.splice(i, 1); list.splice(i - 1, 0, h);
    list.forEach((x, j) => { if (x.ord !== j) { x.ord = j; x.at = stamp(); } });
    return true;
  }
  function toggleDay(h, k) {
    const e = h.days[k];
    h.days[k] = entry(e && e.d === 1 ? 0 : 1, e ? e.n : '', stamp());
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
      for (const [k, e] of Object.entries(h.days)) if (e.d === 1 || e.n) days[k] = entry(e.d, e.n, t);
      out.set(h.id, mkHabit({ id: h.id, name: h.name, color: h.color, ord: i, at: t, del: false, days }));
    });
    for (const L of local.habits) {
      const o = out.get(L.id);
      if (!o) {
        out.set(L.id, L.del ? mergeHabit(L, L) : mkHabit({ id: L.id, name: '', color: L.color, ord: L.ord, at: t, del: true, days: {} }));
        continue;
      }
      for (const k of Object.keys(L.days)) if (!o.days[k]) o.days[k] = entry(0, '', t);
    }
    return { v: 2, habits: [...out.values()] };
  }

  const DM = {
    VERSION, COLORS, NOTE_MAX, NAME_MAX,
    key, parseKey, validDay, today, addDays,
    blank, normalize, canon, merge, visible, stats,
    addHabit, editHabit, deleteHabit, moveUp, toggleDay, setNote, replaceWith,
    _stamp: stamp
  };
  if (typeof module === 'object' && module.exports) module.exports = DM; else root.DM = DM;
})(typeof globalThis !== 'undefined' ? globalThis : this);
