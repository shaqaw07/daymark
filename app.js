'use strict';
// GitHub Pages can serve a cached copy of the old page next to this newer script. If the page and the
// scripts do not match, reload once to fetch the matching page, and touch no data in the meantime.
if (typeof DM === 'undefined' || typeof Sync === 'undefined' || !document.getElementById('syncstat') ||
    !document.querySelector('meta[name="daymark-build"]') || document.querySelector('meta[name="daymark-build"]').content !== DM.VERSION) {
  try { if (!sessionStorage.getItem('daymark-reload')) { sessionStorage.setItem('daymark-reload', '1'); location.reload(); } } catch (e) { /* ignore */ }
  throw new Error('Daymark: page and script versions do not match');
}
// All sites on username.github.io share storage, so the keys are app-specific.
const KEY = 'daymark:v2', OLD_KEY = 'daymark:v1';   // KEY keeps its v1.1 name; the format inside is read by version
const { COLORS, NOTE_MAX, DESC_MAX, COUNT_MAX, VERSION, key, parseKey, today, stats, visible } = DM;
const $ = s => document.querySelector(s);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (d, o) => d.toLocaleDateString(undefined, o);
const pl = (n, w) => n + ' ' + w + (n === 1 ? '' : 's');
const fmtTime = t => new Date(2000, 0, 1, Number(t.slice(0, 2)), Number(t.slice(3))).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
// [letter, name, Date.getDay()] in the order the calendar shows them. A reminder's days are a bit mask: bit = 1 << getDay().
const WEEK = [['M', 'Monday', 1], ['T', 'Tuesday', 2], ['W', 'Wednesday', 3], ['T', 'Thursday', 4], ['F', 'Friday', 5], ['S', 'Saturday', 6], ['S', 'Sunday', 0]];
function remDays(mask) {
  if (mask === 127) return 'every day';
  if (mask === 62) return 'weekdays';
  if (mask === 65) return 'weekends';
  return WEEK.filter(w => mask & (1 << w[2])).map(w => w[1].slice(0, 3)).join(', ');
}
const remText = r => remDays(r.d) + ' at ' + fmtTime(r.t);
const dailySummary = () => { const d = DM.getDaily(state); return 'Daily reminder: ' + (d && d.on ? 'on, ' + fmtTime(d.t) : 'off') + '.'; };
const verNum = v => { const [a, b] = String(v).split('.').map(Number); return (a || 0) * 1000 + (b || 0); };   // "1.4.0" -> 1004
const deviceTz = () => { try { const z = Intl.DateTimeFormat().resolvedOptions().timeZone; return DM.cleanRem({ t: '00:00', d: 1, tz: z }) ? z : 'UTC'; } catch (e) { return 'UTC'; } };
// A start date shown without the year when it is in the current year, with it otherwise ("Mar 1, 2062").
const fmtStart = k => { const d = parseKey(k); return fmt(d, d.getFullYear() === today().getFullYear() ? { month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric', year: 'numeric' }); };
const SKIP_ICON = '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h10"/><path d="M12 6l6 6-6 6"/></svg>';
// What a sync needs to know to tell that the controls of an open day panel are out of date.
const sigOf = (h, k) => h.kind + h.track + (DM.isSkipped(h, k) ? 'S' : '') + (h.arch ? 'A' : '');
const monthOf = k => { const d = parseKey(k); return new Date(d.getFullYear(), d.getMonth(), 1, 12); };
const monthPrefix = m => m.getFullYear() + '-' + String(m.getMonth() + 1).padStart(2, '0');
const dayTitle = k => fmt(parseKey(k), Object.assign({ weekday: 'long', day: 'numeric', month: 'long' }, parseKey(k).getFullYear() === today().getFullYear() ? {} : { year: 'numeric' }));

// ---------------------------------------------------------------- data
let state = DM.blank();
let storageOk = true;   // false when saved data exists but could not be read: never overwrite it
let warned = false;

function load() {
  let s = null, migrated = false;
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) s = DM.normalize(JSON.parse(raw));
    else {
      const old = localStorage.getItem(OLD_KEY);          // v1.0 data
      if (old) { s = DM.normalize(JSON.parse(old)); migrated = true; }
    }
  } catch (e) { storageOk = false; }
  state = s || DM.blank();
  if (migrated && storageOk) {
    try {                                                   // drop the old copy only once the new one reads back
      const text = DM.canon(state);
      localStorage.setItem(KEY, text);
      if (localStorage.getItem(KEY) === text) localStorage.removeItem(OLD_KEY);
    } catch (e) { /* keep the old copy; try again next launch */ }
  }
}

function persist() {
  if (!storageOk) {
    if (!warned) { warned = true; alert('Saved data could not be read, so changes are not being stored. Restore a backup to continue.'); }
    return false;
  }
  try { localStorage.setItem(KEY, DM.canon(state)); return true; }
  catch (e) {
    if (!warned) { warned = true; alert('Could not save. Check that your browser allows storage.'); }
    return false;
  }
}
function save() { if (persist()) Sync.notifyChange(); }
const find = id => state.habits.find(h => h.id === id && !h.del);

// ---------------------------------------------------------------- sound and vibration
// Two per-device switches, both off by default. They live in their own localStorage keys and nowhere else: not in
// the habit data, not in a backup, not in sync. Only a tap on a habit's round button on the home screen uses them.
const FX_KEYS = { sound: 'daymark:sound', vibrate: 'daymark:vibrate' };
const fx = { sound: false, vibrate: false };
for (const n in FX_KEYS) { try { fx[n] = localStorage.getItem(FX_KEYS[n]) === '1'; } catch (e) { /* stays off */ } }
function fxSet(n, on) {
  fx[n] = on;
  try { localStorage.setItem(FX_KEYS[n], on ? '1' : '0'); } catch (e) { /* the choice then lasts until the app is closed */ }
}
// Each sound is a few sine notes: [hertz, start (s), length (s), volume]. Nothing is downloaded.
const TONES = {
  done: [[523.25, 0, 0.1, 0.16], [659.25, 0.075, 0.1, 0.16], [783.99, 0.15, 0.26, 0.16]],   // rising C-E-G
  tick: [[740, 0, 0.06, 0.07]],                                                              // small and soft
  slip: [[196, 0, 0.3, 0.17]]                                                                // one low note
};
const BUZZ = { done: 18, tick: 8, slip: 30 };
let audio = null, voice = null;
function audioCtx() {
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    if (audio && audio.state === 'closed') audio = null;
    if (!audio) audio = new AC();
    if (audio.state !== 'running') { const p = audio.resume(); if (p && p.catch) p.catch(() => {}); }
    return audio;
  } catch (e) { audio = null; return null; }
}
// An iPhone app that comes back from the background can be left with audio that makes no sound.
// So the audio is dropped when the app is hidden and made again, inside the next tap.
function dropAudio() {
  voice = null;
  const a = audio; audio = null;
  try { if (a && a.close) { const p = a.close(); if (p && p.catch) p.catch(() => {}); } } catch (e) { /* ignore */ }
}
function playTone(kind) {
  const c = audioCtx(); if (!c || !TONES[kind]) return;
  try {
    if (voice) {   // one sound at a time: fade the one still playing
      const t = c.currentTime, g = voice.gain.gain;
      g.cancelScheduledValues(t); g.setValueAtTime(g.value, t); g.linearRampToValueAtTime(0, t + 0.02);
    }
    const now = c.currentTime, out = c.createGain();
    out.connect(c.destination);
    for (const [hz, at, len, vol] of TONES[kind]) {
      const o = c.createOscillator(), g = c.createGain();
      o.type = 'sine'; o.frequency.value = hz;
      g.gain.setValueAtTime(0.0001, now + at);
      g.gain.exponentialRampToValueAtTime(vol, now + at + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0001, now + at + len);
      o.connect(g); g.connect(out);
      o.start(now + at); o.stop(now + at + len + 0.03);
    }
    voice = { gain: out };
  } catch (e) { /* no sound is better than a broken tap */ }
}
// Android: navigator.vibrate. iPhone (iOS 17.4 and later, Safari): there is no vibrate call, but switching a
// checkbox that has the "switch" attribute gives a light tap. The hidden one is in index.html.
function buzz(kind) {
  try {
    if (navigator.vibrate) { navigator.vibrate(BUZZ[kind] || 12); return; }
    const el = document.querySelector('.hap');
    if (el) el.click();
  } catch (e) { /* ignore */ }
}
// kind: 'done', 'tick', 'slip' or '' (silent). Called only from a tap, never from a render or a sync.
function feel(kind) {
  if (!kind) return;
  if (fx.sound) playTone(kind);
  if (fx.vibrate) buzz(kind);
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && audio) dropAudio(); });

// ---------------------------------------------------------------- home screen
const cellClass = i => i.state === 'done' || i.state === 'clean' ? 'on' : i.state === 'partial' ? (i.level >= 2 ? 'p2' : 'p1') : i.state === 'slip' ? 'slip' : i.state === 'pre' ? 'pre' : i.state === 'skip' ? 'skip' : '';

function grid(h) {
  const weeks = Math.floor((Math.min(document.documentElement.clientWidth, 560) - 62 + 3) / 15);
  const t = today(), monday = DM.addDays(t, -((t.getDay() + 6) % 7));
  let d = DM.addDays(monday, -7 * (weeks - 1)), cells = '';
  for (let i = 0; i < weeks * 7; i++, d = DM.addDays(d, 1))
    cells += `<i class="${d > t ? 'future' : cellClass(DM.dayInfo(h, key(d)))}"></i>`;
  return cells;
}

function subline(h, s, i) {
  if (h.kind === 'quit') {
    if (h.since > key(today())) return 'Starts ' + fmtStart(h.since);
    return `${s.current}-day streak · ${pl(s.total, 'clean day')}`;
  }
  if (i.state === 'skip') return `Skipped today · ${s.current}-day streak`;
  if (h.track === 'count') return `${i.value} of ${i.goal} today · ${s.current}-day streak`;
  return `${s.current}-day streak · ${s.total} total`;
}

// The round button on each card. Yes/no: a tick. Quit: filled while clean, a cross after a slip.
// Count: the number still to go, then a tick.
function checkBtn(h, i) {
  const nm = esc(h.name);
  if (h.kind === 'quit') {
    if (i.state === 'pre') return `<button class="check" data-act="check" data-s="pre" disabled aria-label="${nm}: starts later">–</button>`;
    const slip = i.state === 'slip';
    return `<button class="check" data-act="check" data-s="${slip ? 'slip' : 'done'}" aria-label="${nm}: ${slip ? 'slipped today. Tap to undo' : 'clean today. Tap to log a slip'}">${slip ? '✕' : '✓'}</button>`;
  }
  if (i.state === 'skip') return `<button class="check" data-act="check" data-s="skip" aria-label="${nm}: skipped today. Tap to log it">${SKIP_ICON}</button>`;
  if (h.track === 'count') {
    const left = Math.max(i.goal - i.value, 0);
    return `<button class="check${i.done ? '' : ' num d' + Math.min(String(left).length, 5)}" data-act="check" data-s="${i.done ? 'done' : i.value > 0 ? 'partial' : 'none'}" aria-label="${nm}: ${i.value} of ${i.goal} today${i.done ? ', goal reached' : ', ' + left + ' left'}">${i.done ? '✓' : left}</button>`;
  }
  return `<button class="check" data-act="check" data-s="${i.done ? 'done' : 'none'}" aria-pressed="${i.done}" aria-label="Done today: ${nm}">✓</button>`;
}

function render() {
  const t = today(), tk = key(t), list = visible(state);
  $('#date').textContent = fmt(t, { weekday: 'short', month: 'short', day: 'numeric' });
  const nArch = DM.archived(state).length;
  $('#empty').hidden = list.length > 0;
  $('#emptyh').textContent = nArch ? 'No active habits' : 'No habits yet';
  $('#emptyp').textContent = nArch ? 'Everything is archived. Restore a habit below, or add a new one.' : 'Add one and fill in your first square today.';
  $('#archrow').hidden = !nArch;
  $('#archrow').textContent = `Archived (${nArch}) ›`;
  $('#list').innerHTML = list.map(h => {
    const s = stats(h), i = DM.dayInfo(h, tk);
    return `<section class="card" data-id="${h.id}" style="--c:${h.color}">
      <div class="top">
        <button class="name" data-act="open"><b>${esc(h.name)}</b><small>${esc(subline(h, s, i))}</small></button>
        ${checkBtn(h, i)}
      </div>
      <button class="grid" data-act="open" aria-label="Open history for ${esc(h.name)}">${grid(h)}</button>
    </section>`;
  }).join('');
  renderSyncStatus();
}

function tapToday(h) {
  const k = key(today()), i = DM.dayInfo(h, k);
  if (i.state === 'pre') return;
  let kind = '';   // what the tap sounds like: 'done', 'tick' (a count below its goal), 'slip', or nothing
  if (h.kind === 'build' && h.track === 'count') {
    if (h.tap === 'total' || i.done) { show({ v: 'count', id: h.id, key: k, focus: h.tap === 'total' ? '#cv' : null }); return; }
    if (DM.addOne(h, k)) kind = DM.dayInfo(h, k).done ? 'done' : 'tick';
  } else {
    DM.toggleDay(h, k);
    const a = DM.dayInfo(h, k);
    kind = h.kind === 'quit' ? (a.state === 'slip' ? 'slip' : '') : (a.done ? 'done' : '');
  }
  save(); render();
  feel(kind);
}

$('#list').onclick = e => {
  const b = e.target.closest('[data-act]');
  if (!b) return;
  const h = find(b.closest('[data-id]').dataset.id);
  if (!h) return;
  if (b.dataset.act === 'check') tapToday(h);
  else { const t = today(); show({ v: 'detail', id: h.id, month: new Date(t.getFullYear(), t.getMonth(), 1, 12) }); }
};
$('#add').onclick = () => show({ v: 'form', id: null });
$('#archrow').onclick = () => show({ v: 'archived' });
$('#menu').onclick = () => show({ v: 'backup' });

// ---------------------------------------------------------------- sync status line
function ago(ts) {
  const m = Math.floor((Date.now() - ts) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return m + ' min ago';
  const h = Math.floor(m / 60);
  if (h < 24) return h + ' h ago';
  return fmt(new Date(ts), { day: 'numeric', month: 'short' });
}
function statusLine(st) {
  if (!Sync.configured()) return '';
  if (st.state === 'syncing') return 'Syncing…';
  if (st.state === 'paused') return 'Sync paused: ' + st.msg + ' Open ⇅ to fix it.';
  if (st.state === 'error') return st.kind === 'offline' ? st.msg : 'Sync problem: ' + st.msg;
  return st.at ? 'Synced ' + ago(st.at) : 'Not synced yet';
}
function renderSyncStatus() {
  const st = Sync.status(), txt = statusLine(st), bad = st.state === 'paused' || st.state === 'error';
  const el = $('#syncstat');
  el.textContent = txt; el.className = bad ? 'bad' : '';
  const needs = Sync.configured() && st.state === 'paused', mb = $('#menu');   // red dot on the ⇅ button only when you must act
  mb.querySelector('.dot').hidden = !needs;
  mb.setAttribute('aria-label', needs ? 'Backup and sync, needs attention' : 'Backup and sync');
  const b = $('#bstat');
  if (b) { b.textContent = txt || 'Not synced yet.'; b.className = bad ? 'danger' : 'mute'; }
}
Sync.onStatus(renderSyncStatus);
setInterval(renderSyncStatus, 30000);

// ---------------------------------------------------------------- bottom sheet
let ui = null, opener = null, noteTimer = null, repaint = null;

function show(next) {
  commitNote();
  clearTimeout(noteTimer);
  repaint = null;
  const wasOpen = !!ui;
  ui = next;
  if (!wasOpen) {
    opener = document.activeElement;
    history.pushState({ sheet: 1 }, '');                    // lets the phone's back button close the sheet
    $('#overlay').hidden = false; $('#app').inert = true; document.body.style.overflow = 'hidden';
  }
  draw(true);
}

function closeSheet(fromPop) {
  if (!ui) return;
  commitNote();
  clearTimeout(noteTimer);
  ui = null; repaint = null;
  $('#overlay').hidden = true; $('#app').inert = false; document.body.style.overflow = '';
  if (!fromPop && history.state && history.state.sheet) history.back();
  if (opener && document.contains(opener)) opener.focus();
  opener = null;
}

function draw(refocus) {
  const sheet = $('#sheet'), active = document.activeElement;
  let keep = null;
  if (!refocus && sheet.contains(active)) {
    keep = active.id ? '#' + active.id : active.dataset.day ? `[data-day="${active.dataset.day}"]` : null;
  }
  views[ui.v]();
  if (!ui) return;                                         // the view closed the sheet (habit no longer exists)
  const want = ui.focus && sheet.querySelector(ui.focus);  // a view can ask for a field to be focused once
  if (want) { ui.focus = null; want.focus(); if (want.select) want.select(); return; }
  const el = keep && sheet.querySelector(keep);
  (el || sheet).focus();
}

const closeBtn = () => { $('#x').onclick = () => closeSheet(); };

$('#overlay').onclick = e => { if (e.target.id === 'overlay') closeSheet(); };
addEventListener('popstate', () => { if (ui) closeSheet(true); });
addEventListener('keydown', e => {
  if (!ui) return;
  if (e.key === 'Escape') { closeSheet(); return; }
  if (e.key === 'Tab') {                                   // keep keyboard focus inside the sheet
    const f = [...$('#sheet').querySelectorAll('button:not([disabled]),input:not([type=hidden]),textarea,a[href]')];
    if (!f.length) return;
    const first = f[0], last = f[f.length - 1];
    if (e.shiftKey && (document.activeElement === first || document.activeElement === $('#sheet'))) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  }
});

// ---- habit detail: stats, month calendar, notes ----
const noteBtn = (k, text, dis) => `
  <button class="note" data-day="${k}" ${dis ? 'disabled' : ''}><small>${fmt(parseKey(k), { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })} · ${DM.relDay(k)}</small><span>${esc(text)}</span></button>`;

function stateLabel(i) {
  switch (i.state) {
    case 'done': return i.goal > 1 ? `, ${i.value} of ${i.goal}, goal reached` : ', done';
    case 'clean': return ', clean day';
    case 'slip': return ', slipped';
    case 'partial': return `, ${i.value} of ${i.goal}`;
    case 'pre': return ', before the start date';
    case 'skip': return ', skipped';
    default: return '';
  }
}

function vDetail() {
  const h = find(ui.id);
  if (!h) return closeSheet();
  const s = stats(h), t = today(), m = ui.month, sheet = $('#sheet');
  const unstarted = h.kind === 'quit' && h.since > key(t), nv = x => (unstarted ? '–' : x);   // a quit habit that has not begun has no numbers yet
  const offset = (m.getDay() + 6) % 7, count = new Date(m.getFullYear(), m.getMonth() + 1, 0).getDate();
  const thisMonth = m.getFullYear() === t.getFullYear() && m.getMonth() === t.getMonth();
  let cells = ['M', 'T', 'W', 'T', 'F', 'S', 'S'].map(x => `<small aria-hidden="true">${x}</small>`).join('') + '<span></span>'.repeat(offset);
  for (let n = 1; n <= count; n++) {
    const d = new Date(m.getFullYear(), m.getMonth(), n, 12), k = key(d), e = h.days[k], i = DM.dayInfo(h, k);
    const note = !!(e && e.n);
    const label = fmt(d, { day: 'numeric', month: 'long' }) + stateLabel(i) + (note ? ', has a note' : '');
    cells += `<button data-day="${k}" class="${[cellClass(i), note ? 'has-note' : '', k === key(t) ? 'today' : ''].join(' ').trim()}" aria-label="${esc(label)}" ${d > t || h.arch ? 'disabled' : ''}>${n}</button>`;
  }
  const hint = h.arch ? 'Archived. Restore it to make changes.' : h.kind === 'quit' ? 'Tap a day to log a slip or add a note.' : h.track === 'count' ? 'Tap a day to set its count or add a note.' : 'Tap a day to mark it or add a note.';
  const all = DM.notes(h), inMonth = DM.notes(h, monthPrefix(m)), shown = inMonth.slice(0, 5);
  const order = visible(state), pos = order.indexOf(h), first = pos === 0, last = pos === order.length - 1;
  sheet.style.setProperty('--c', h.color);
  sheet.innerHTML = `
    <div class="row"><h2 id="sheet-title">${esc(h.name)}</h2><button class="icon" id="x" aria-label="Close">✕</button></div>
    ${h.desc ? `<p class="mute desc">${esc(h.desc)}</p>` : ''}
    <div class="stats">
      <div><b>${nv(s.current)}</b><small>Streak</small></div><div><b>${nv(s.best)}</b><small>Best</small></div>
      <div><b>${nv(s.total)}</b><small>${h.kind === 'quit' ? 'Clean' : 'Total'}</small></div><div><b>${nv(s.rate + '%')}</b><small>30 days</small></div>
    </div>
    ${unstarted ? `<p class="mute">Starts ${esc(fmt(parseKey(h.since), { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }))}. Counting begins that day.</p>` : ''}
    ${h.rem ? `<p class="mute rem-line">Reminder: ${esc(remText(h.rem))}</p>` : ''}
    <div class="row"><button class="icon" id="prev" aria-label="Previous month">‹</button>
      <b>${fmt(m, { month: 'long', year: 'numeric' })}</b>
      <button class="icon" id="next" aria-label="Next month" ${thisMonth ? 'disabled' : ''}>›</button></div>
    <div class="cal">${cells}</div>
    <p class="mute">${hint}</p>
    ${all.length ? `<div class="row sub"><h3>Notes<span class="cnt" id="ncount">${inMonth.length}</span></h3><button class="btn sm" id="allnotes">All notes ›</button></div>
      ${shown.length ? `<div class="notes">${shown.map(x => noteBtn(x.k, x.n, h.arch)).join('')}</div>` : `<p class="mute">No notes in ${esc(fmt(m, { month: 'long', year: 'numeric' }))}.</p>`}` : ''}
    ${h.arch ? `<div class="row"><button class="btn" id="restore">Restore</button><button class="btn danger" id="del">Delete</button></div>`
      : `<div class="row"><button class="btn" id="edit">Edit</button><button class="btn" id="arch">Archive</button><button class="btn danger" id="del">Delete</button></div>
    <div class="row"><button class="btn" id="up" ${first ? 'disabled' : ''}>Move up</button><button class="btn" id="down" ${last ? 'disabled' : ''}>Move down</button></div>
    <p class="mute pos" id="pos" role="status">Position ${pos + 1} of ${order.length}</p>`}`;
  closeBtn();
  $('#prev').onclick = () => { ui.month = new Date(m.getFullYear(), m.getMonth() - 1, 1, 12); draw(false); };
  $('#next').onclick = () => { ui.month = new Date(m.getFullYear(), m.getMonth() + 1, 1, 12); draw(false); };
  sheet.querySelectorAll('[data-day]').forEach(b => b.onclick = () => show({ v: 'day', id: h.id, key: b.dataset.day, month: m }));
  if ($('#allnotes')) $('#allnotes').onclick = () => show({ v: 'notes', id: h.id, month: m });
  if (h.arch) $('#restore').onclick = () => { DM.restoreHabit(h); save(); render(); closeSheet(); };
  else {
    $('#edit').onclick = () => show({ v: 'form', id: h.id });
    $('#arch').onclick = () => { DM.archiveHabit(h); save(); render(); closeSheet(); };
  }
  const move = (fn, id, other) => () => {
    if (!fn(state, h)) return;
    save(); render(); draw(false);
    const b = $(id).disabled ? $(other) : $(id);               // the pressed button was redrawn: keep the focus on a working one
    if (b && !b.disabled) b.focus();
  };
  if (!h.arch) {
    $('#up').onclick = move(DM.moveUp, '#up', '#down');
    $('#down').onclick = move(DM.moveDown, '#down', '#up');
  }
  $('#del').onclick = e => {
    const b = e.currentTarget;
    if (!b.dataset.armed) { b.dataset.armed = 1; b.textContent = 'Tap to confirm'; return; }
    DM.deleteHabit(h); save(); render(); closeSheet();
  };
}

// ---- archived habits: out of the home list and the reminders, history kept ----
function vArchived() {
  const list = DM.archived(state);
  if (!list.length) return closeSheet();
  const sheet = $('#sheet');
  sheet.innerHTML = `
    <div class="row"><h2 id="sheet-title">Archived habits</h2><button class="icon" id="x" aria-label="Close">✕</button></div>
    <p class="mute">Archived habits keep their history and notes, and send no reminders. Tap a name to look at one.</p>
    ${list.map(h => { const s = stats(h); return `<div class="arow" data-id="${h.id}" style="--c:${h.color}">
      <button class="name" data-act="open"><b>${esc(h.name)}</b><small>${esc((h.kind === 'quit' ? pl(s.total, 'clean day') : s.total + ' total') + ' · best ' + s.best)}</small></button>
      <button class="btn sm" data-act="restore" aria-label="Restore ${esc(h.name)}">Restore</button></div>`; }).join('')}`;
  closeBtn();
  sheet.querySelectorAll('.arow').forEach(r => {
    const h = find(r.dataset.id);
    r.querySelector('[data-act=open]').onclick = () => show({ v: 'detail', id: h.id, month: new Date(today().getFullYear(), today().getMonth(), 1, 12) });
    r.querySelector('[data-act=restore]').onclick = () => { DM.restoreHabit(h); save(); render(); draw(false); };
  });
}

// ---- every note of one habit, newest first, grouped by month ----
function vNotes() {
  const h = find(ui.id);
  if (!h) return closeSheet();
  const list = DM.notes(h), groups = [];
  for (const x of list) {
    const p = x.k.slice(0, 7);
    if (!groups.length || groups[groups.length - 1].p !== p) groups.push({ p, items: [] });
    groups[groups.length - 1].items.push(x);
  }
  const sheet = $('#sheet');
  sheet.style.setProperty('--c', h.color);
  sheet.innerHTML = `
    <div class="row"><button class="icon" id="back" aria-label="Back to calendar">‹</button><h2 id="sheet-title">All notes</h2><button class="icon" id="x" aria-label="Close">✕</button></div>
    <p class="mute">${esc(h.name)}</p>
    ${groups.length ? groups.map(g => `<div class="sub"><h3>${esc(fmt(parseKey(g.p + '-01'), { month: 'long', year: 'numeric' }))}<span class="cnt">${g.items.length}</span></h3></div>
      <div class="notes">${g.items.map(x => noteBtn(x.k, x.n, h.arch)).join('')}</div>`).join('') : '<p class="mute">No notes yet.</p>'}`;
  closeBtn();
  $('#back').onclick = () => show({ v: 'detail', id: h.id, month: ui.month });
  sheet.querySelectorAll('[data-day]').forEach(b => b.onclick = () => show({ v: 'day', id: h.id, key: b.dataset.day, month: ui.month, from: 'notes' }));
}

// The skip button is only available while the day has nothing recorded (or to take a skip back).
function paintSkip(c, k) { const b = $('#skip'); if (b) b.disabled = !DM.isSkipped(c, k) && !!c.days[k] && c.days[k].d !== 0; }

// ---- a count: minus, number, plus (used on the home circle's editor and in the day panel) ----
const counterHTML = () => `
  <div class="counter"><button class="icon" id="dec" aria-label="One less">−</button>
    <input type="text" id="cv" inputmode="numeric" pattern="[0-9]*" maxlength="5" autocomplete="off" aria-label="Count">
    <button class="icon" id="inc" aria-label="One more">+</button></div>
  <p class="mute ctr" id="cstat"></p>`;

function bindCounter(k) {
  // The id is captured now: the box can fire a blur event while the sheet is closing, when `ui` is already gone.
  const id = ui.id, inp = $('#cv'), cur = () => { const c = find(id); return c && c.days[k] ? Math.max(c.days[k].d, 0) : 0; };
  const open = () => !!ui && ui.id === id;
  const paint = () => {
    const c = find(id);
    if (!c || !open()) return;
    const i = DM.dayInfo(c, k);
    paintSkip(c, k);
    if (document.activeElement !== inp) inp.value = i.value;
    $('#cstat').textContent = `Goal ${i.goal} · ` + (i.done ? (i.value > i.goal ? `reached, ${i.value - i.goal} over` : 'reached') : `${i.goal - i.value} left`);
  };
  const set = n => { const c = find(id); if (c && DM.setCount(c, k, n)) { save(); render(); } paint(); };
  $('#dec').onclick = () => set(cur() - 1);
  $('#inc').onclick = () => set(cur() + 1);
  inp.oninput = () => {
    const d = inp.value.replace(/\D/g, '').slice(0, 5);
    if (d !== inp.value) inp.value = d;
    if (d !== '') set(Math.min(COUNT_MAX, Number(d)));
  };
  inp.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); inp.blur(); } };
  inp.onblur = () => { if (!open()) return; inp.value = cur(); paint(); };
  repaint = paint;
  paint();
}

// ---- the count editor opened from the home circle ----
function vCount() {
  const h = find(ui.id), sheet = $('#sheet');
  if (!h || h.arch || h.kind !== 'build' || h.track !== 'count') return closeSheet();
  sheet.style.setProperty('--c', h.color);
  sheet.innerHTML = `
    <div class="row"><h2 id="sheet-title">${esc(h.name)}</h2><button class="icon" id="x" aria-label="Close">✕</button></div>
    <p class="mute ctr">${esc(dayTitle(ui.key))}</p>
    ${counterHTML()}
    <div class="row"><button class="btn" id="cnote">${h.days[ui.key] && h.days[ui.key].n ? 'Edit note' : 'Add a note'}</button><button class="primary" id="cdone">Done</button></div>`;
  closeBtn();
  bindCounter(ui.key);
  $('#cdone').onclick = () => closeSheet();
  $('#cnote').onclick = () => show({ v: 'day', id: h.id, key: ui.key, from: 'count' });
}

// ---- one day: done / slipped / count, plus a note ----
function vDay() {
  const h = find(ui.id);
  if (!h || h.arch || ui.key > key(today())) return closeSheet();
  ui.sig = sigOf(h, ui.key);                               // lets a sync tell that the controls below are out of date
  const e = h.days[ui.key], sheet = $('#sheet'), quit = h.kind === 'quit', cnt = h.kind === 'build' && h.track === 'count';
  const pre = quit && DM.dayInfo(h, ui.key).state === 'pre', skipped = DM.isSkipped(h, ui.key);
  sheet.style.setProperty('--c', h.color);
  sheet.innerHTML = `
    <div class="row"><button class="icon" id="back" aria-label="Back">‹</button>
      <h2 id="sheet-title">${esc(dayTitle(ui.key))}</h2>
      <button class="icon" id="x" aria-label="Close">✕</button></div>
    <p class="mute">${esc(h.name)}</p>
    ${skipped ? '<p class="mute skipmsg">Skipped. This day does not count toward your total and does not break your streak.</p>'
      : cnt ? counterHTML() : `<button class="toggle" id="tg" ${pre ? 'disabled' : ''} aria-label="${quit ? 'Clean day' : 'Done on this day'}"></button>`}
    ${pre ? `<p class="mute">This day is before the start date (${esc(fmt(parseKey(h.since), { day: 'numeric', month: 'short', year: 'numeric' }))}), so it is not counted.</p>` : ''}
    ${quit ? '' : `<button class="btn skipbtn" id="skip">${skipped ? 'Undo skip' : 'Skip this day'}</button>`}
    <label class="mute" for="note">Note</label>
    <textarea id="note" maxlength="${NOTE_MAX}" rows="5" placeholder="How did it go? (optional)"></textarea>
    <div class="row"><small id="count"></small><button class="primary" id="save">Save</button></div>`;
  const ta = $('#note');
  ta.value = e ? e.n : '';
  const count = () => { $('#count').textContent = ta.value.length + ' / ' + NOTE_MAX; };
  count();
  if (skipped) repaint = null;
  else if (cnt) bindCounter(ui.key);
  else {
    const paint = () => {
      const cur = find(ui.id);
      if (!cur) return;
      const i = DM.dayInfo(cur, ui.key), on = quit ? i.state !== 'slip' : i.done;
      $('#tg').setAttribute('aria-pressed', on);
      $('#tg').textContent = pre ? 'Not counted' : quit ? (on ? '✓ Clean day' : 'Slipped') : (on ? '✓ Done' : 'Not done');
      paintSkip(cur, ui.key);
    };
    paint();
    repaint = paint;
    $('#tg').onclick = () => {
      const cur = find(ui.id);
      if (!cur) return;
      commitNote();
      DM.toggleDay(cur, ui.key); save(); render(); paint();
    };
  }
  if ($('#skip')) {
    paintSkip(h, ui.key);
    $('#skip').onclick = () => {
      const cur = find(ui.id);
      if (!cur) return;
      commitNote();
      if (DM.setSkip(cur, ui.key, !DM.isSkipped(cur, ui.key))) { save(); render(); draw(false); }
    };
  }
  const back = () => {
    if (ui.from === 'count') closeSheet();
    else if (ui.from === 'notes') show({ v: 'notes', id: ui.id, month: ui.month });
    else show({ v: 'detail', id: ui.id, month: ui.month || monthOf(ui.key) });
  };
  closeBtn();
  $('#back').onclick = back;
  $('#save').onclick = back;
  ta.oninput = () => { count(); clearTimeout(noteTimer); noteTimer = setTimeout(commitNote, 600); };
}

// Saves the note being edited (called while typing, and whenever the panel is left).
function commitNote() {
  clearTimeout(noteTimer);
  if (!ui || ui.v !== 'day') return;
  const ta = $('#note'), h = find(ui.id);
  if (ta && h && DM.setNote(h, ui.key, ta.value)) { save(); render(); }
}

// ---- add / edit habit ----
function vForm() {
  const h = ui.id ? find(ui.id) : null;
  if (ui.id && !h) return closeSheet();
  const tk = key(today());
  if (!ui.f) {
    ui.f = h
      ? { name: h.name, desc: h.desc, color: h.color, kind: h.kind, since: h.kind === 'quit' ? h.since : tk, track: h.track, goal: String(h.track === 'count' ? DM.goalOn(h, tk) : 2), tap: h.tap,
          rem: !!h.rem, remT: h.rem ? h.rem.t : '20:00', remD: h.rem ? h.rem.d : 127, remTz: h.rem ? h.rem.tz : deviceTz() }
      : { name: '', desc: '', color: COLORS[visible(state).length % COLORS.length], kind: 'build', since: tk, track: 'yn', goal: '2', tap: 'add',
          rem: false, remT: '20:00', remD: 127, remTz: deviceTz() };
  }
  const f = ui.f, quit = f.kind === 'quit', cnt = !quit && f.track === 'count';
  const minDay = key(DM.addDays(today(), -3650)), min = h && h.kind === 'quit' && h.since < minDay ? h.since : minDay;
  const sheet = $('#sheet');
  const seg = (id, on, label, dis) => `<button type="button" id="${id}" aria-pressed="${on}" ${dis ? 'disabled' : ''}>${label}</button>`;
  sheet.innerHTML = `
    <div class="row"><h2 id="sheet-title">${h ? 'Edit habit' : 'New habit'}</h2><button class="icon" id="x" aria-label="Close">✕</button></div>
    <form id="f" novalidate><label for="n" class="mute">Name</label>
      <input type="text" id="n" maxlength="60" required autocomplete="off" placeholder="e.g. Read 10 pages">
      <label for="d" class="mute">Description (optional)</label>
      <textarea id="d" class="desc-in" maxlength="${DESC_MAX}" rows="2" placeholder="What is this habit for?"></textarea>
      <small class="mute dcount" id="dcount"></small>
      <span class="mute">Color</span>
      <div class="swatches">${COLORS.map((c, i) => `<button type="button" style="--c:${c}" data-c="${c}" aria-label="Color ${i + 1}" aria-pressed="${c === f.color}"></button>`).join('')}</div>
      <span class="mute" id="kl">Habit type</span>
      <div class="seg" role="group" aria-labelledby="kl">${seg('k-build', !quit, 'Build a habit')}${seg('k-quit', quit, 'Quit a habit')}</div>
      <p class="mute hint">${quit ? 'Every day counts as clean unless you log a slip. Your streak is the run of slip-free days.' : 'Mark each day you complete it.'}</p>
      ${quit ? `<label for="since" class="mute">Count clean days from</label>
        <input type="date" id="since" min="${min}" max="${DM.SINCE_MAX}"><p class="mute hint">Days before this date are not counted. Pick a later date to start in the future.</p>` : ''}
      <span class="mute" id="tl">Tracking</span>
      <div class="seg" role="group" aria-labelledby="tl">${seg('t-yn', !cnt, 'Yes / No')}${seg('t-count', cnt, 'Count', quit)}</div>
      <p class="mute hint">${quit ? 'Quit habits are Yes / No only: a day is clean unless you log a slip.' : cnt ? 'Count toward a daily goal: glasses, sets, pages.' : 'Check the day off: done or not done.'}</p>
      ${cnt ? `<label for="goal" class="mute">Daily goal</label>
        <div class="goal"><input type="text" id="goal" inputmode="numeric" pattern="[0-9]*" maxlength="5" autocomplete="off">
          <button type="button" class="icon" id="gm" aria-label="Lower the goal">−</button><button type="button" class="icon" id="gp" aria-label="Raise the goal">+</button></div>
        <p class="mute hint">Reaching this amount completes the day. A new goal applies from today; earlier days keep the goal they had.</p>
        <span class="mute" id="ol">On tap</span>
        <div class="seg" role="group" aria-labelledby="ol">${seg('p-add', f.tap === 'add', 'Add 1')}${seg('p-total', f.tap === 'total', 'Enter total')}</div>
        <p class="mute hint">${f.tap === 'add' ? 'Adds one. At your goal, opens the editor.' : 'Opens an editor where you type the total.'}</p>` : ''}
      ${quit ? '<p class="mute hint">Quit habits have no reminders. Log a slip as soon as it happens.</p>' : `
        <span class="mute" id="rl">Reminder</span>
        <div class="seg" role="group" aria-labelledby="rl">${seg('r-off', !f.rem, 'None')}${seg('r-on', f.rem, 'Remind me')}</div>
        ${f.rem ? `<label for="rt" class="mute">Time</label><input type="time" id="rt">
          <span class="mute" id="rdl">Days</span>
          <div class="seg days" role="group" aria-labelledby="rdl">${WEEK.map(w => `<button type="button" data-d="${w[2]}" aria-pressed="${!!(f.remD & (1 << w[2]))}" aria-label="${w[1]}">${w[0]}</button>`).join('')}</div>
          <p class="mute hint" id="rtzline"></p>
          <p class="mute hint">Sent by your private repo (Backup &amp; sync › Reminders) at or a little after this time, and only if the day isn’t done yet.</p>` : `<p class="mute hint">Get a notification on days you haven’t done it yet.</p>`}`}
      <p id="ferr" class="danger" role="alert"></p>
      <button class="primary" style="width:100%">Save</button></form>`;
  $('#n').value = f.name;
  $('#n').oninput = () => { f.name = $('#n').value; };
  const dcount = () => { $('#dcount').textContent = $('#d').value.length + ' / ' + DESC_MAX; };
  $('#d').value = f.desc; dcount();
  $('#d').oninput = () => { f.desc = $('#d').value; dcount(); };
  if (quit) { $('#since').value = f.since; $('#since').onchange = $('#since').oninput = () => { f.since = $('#since').value; }; }
  if (cnt) {
    $('#goal').value = f.goal;
    $('#goal').oninput = () => { const d = $('#goal').value.replace(/\D/g, '').slice(0, 5); if (d !== $('#goal').value) $('#goal').value = d; f.goal = d; };
    const bump = n => { f.goal = String(Math.min(COUNT_MAX, Math.max(1, (Number(f.goal) || 1) + n))); $('#goal').value = f.goal; };
    $('#gm').onclick = () => bump(-1);
    $('#gp').onclick = () => bump(1);
    $('#p-add').onclick = () => { f.tap = 'add'; draw(false); };
    $('#p-total').onclick = () => { f.tap = 'total'; draw(false); };
  }
  $('#k-build').onclick = () => { f.kind = 'build'; if (f.prevTrack) f.track = f.prevTrack; draw(false); };
  $('#k-quit').onclick = () => { if (f.kind !== 'quit') f.prevTrack = f.track; f.kind = 'quit'; f.track = 'yn'; draw(false); };
  $('#t-yn').onclick = () => { f.track = 'yn'; draw(false); };
  $('#t-count').onclick = () => { f.track = 'count'; draw(false); };
  if (!quit) {
    const rm = h && h.rem;
    // The time zone is the device's whenever the reminder's time or days change; an untouched reminder keeps its own.
    const paintTz = () => {
      const el = $('#rtzline'); if (!el) return;
      const dev = deviceTz();
      el.innerHTML = 'Time zone: ' + esc(f.remTz) + '.' + (f.remTz !== dev ? ` <button type="button" class="btn sm" id="rtz">Use this device’s (${esc(dev)})</button>` : '');
      if ($('#rtz')) $('#rtz').onclick = () => { f.remTz = dev; paintTz(); };
    };
    const retz = () => { f.remTz = rm && f.remT === rm.t && f.remD === rm.d ? rm.tz : deviceTz(); paintTz(); };
    $('#r-off').onclick = () => { f.rem = false; draw(false); };
    $('#r-on').onclick = () => { f.rem = true; draw(false); };
    if (f.rem) {
      $('#rt').value = f.remT;
      $('#rt').onchange = $('#rt').oninput = () => { f.remT = $('#rt').value.slice(0, 5); retz(); };
      sheet.querySelectorAll('[data-d]').forEach(b => b.onclick = () => {
        f.remD ^= 1 << Number(b.dataset.d);
        b.setAttribute('aria-pressed', !!(f.remD & (1 << Number(b.dataset.d))));
        retz();
      });
      paintTz();
    }
  }
  closeBtn();
  sheet.querySelectorAll('[data-c]').forEach(b => b.onclick = () => {
    f.color = b.dataset.c;
    sheet.querySelectorAll('[data-c]').forEach(x => x.setAttribute('aria-pressed', x === b));
  });
  $('#f').onsubmit = e => {
    e.preventDefault();
    const err = m => { $('#ferr').textContent = m; };
    const name = $('#n').value.trim();
    if (!name) { err('Give the habit a name.'); $('#n').focus(); return; }
    if (quit && !(DM.validDay(f.since) && f.since <= DM.SINCE_MAX && (f.since >= min || (h && h.since === f.since)))) { err('Pick a start date no more than 10 years back and no later than 2099.'); return; }
    if (cnt && !(Number(f.goal) >= 1)) { err('Enter a daily goal of 1 or more.'); return; }
    const rem = !quit && f.rem;
    if (rem && !/^([01]\d|2[0-3]):[0-5]\d$/.test(f.remT)) { err('Pick a time for the reminder.'); return; }
    if (rem && !f.remD) { err('Pick at least one day for the reminder.'); return; }
    const next = { desc: $('#d').value, kind: f.kind, since: f.since, track: quit ? 'yn' : f.track, goal: cnt ? Number(f.goal) : 1, tap: f.tap, rem: rem ? { t: f.remT, d: f.remD, tz: f.remTz } : null };
    if (h) {
      const plan = DM.planChange(h, next);
      if (plan.confirm) { show({ v: 'convert', id: h.id, name, color: f.color, next, plan, f }); return; }
      DM.editHabit(h, name, f.color, next);
    } else DM.addHabit(state, name, f.color, next);
    save(); render(); closeSheet();
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist();
  };
}

// ---- changing a habit's type or tracking: say exactly what happens to the history first ----
function vConvert() {
  const h = find(ui.id);
  if (!h) return closeSheet();
  const p = ui.plan, since = h.since ? fmt(parseKey(h.since), { day: 'numeric', month: 'short', year: 'numeric' }) : '';
  const newSince = p.to.since ? fmt(parseKey(p.to.since), { day: 'numeric', month: 'short', year: 'numeric' }) : '';
  const word = x => x.kind === 'quit' ? 'a quit habit' : x.track === 'count' ? 'a count habit' : 'a yes / no habit';
  const lines = [], bec = n => (n === 1 ? 'becomes' : 'become');
  if (p.from.kind !== p.to.kind || p.from.track !== p.to.track) lines.push(`${esc(ui.name)} changes from ${word(p.from)} to ${word(p.to)}.`);
  if (p.toGoal) lines.push(`${pl(p.toGoal, 'completed day')} will count as reaching the goal (${p.to.goal}).`);
  if (p.kept) lines.push(`${pl(p.kept, 'day')} that reached the goal stay done.`);
  if (p.dropped) lines.push(`${pl(p.dropped, 'partial day')} will lose ${p.dropped === 1 ? 'its count' : 'their counts'}, because yes / no habits only record done or not done.`);
  if (p.to.kind === 'quit' && p.from.kind === 'build') lines.push(`Clean days count from ${newSince}. Earlier days keep their marks but are not counted.`);
  if (p.remCleared) lines.push(`The reminder (${esc(remText(h.rem))}) will be removed, because quit habits have no reminders.`);
  if (p.skipsCleared) lines.push(`${pl(p.skipsCleared, 'skipped day')} will be cleared, because quit habits have no skipped days.`);
  if (p.cleared) lines.push(`${pl(p.cleared, 'completed day')} from ${newSince} on will be cleared, because they would otherwise count as slips.`);
  if (p.from.kind === 'quit' && p.to.kind === 'build' && p.from.since > key(today())) lines.push('This habit has not started yet, so no days change.');
  else if (p.from.kind === 'quit' && p.to.kind === 'build') lines.push(`${pl(p.cleanToDone || 0, 'clean day')} since ${since} ${bec(p.cleanToDone || 0)} completed ${(p.cleanToDone || 0) === 1 ? 'day' : 'days'}${p.slipsToNot ? `, and ${pl(p.slipsToNot, 'slipped day')} ${bec(p.slipsToNot)} not done` : ''}.`);
  if (p.slipsInRange) lines.push(`${pl(p.slipsInRange, 'marked day')} between ${fmt(parseKey(p.rangeFrom), { day: 'numeric', month: 'short', year: 'numeric' })} and the old start date will now count as slips.`);
  const sheet = $('#sheet');
  sheet.innerHTML = `
    <div class="row"><h2 id="sheet-title">Change this habit?</h2><button class="icon" id="x" aria-label="Close">✕</button></div>
    <ul class="steps">${lines.map(l => `<li>${l}</li>`).join('')}</ul>
    <p class="mute">Notes are kept.${Sync.configured() ? ' With sync on more than one device, make this change on one device, let it sync, then use the others.' : ''}</p>
    <div class="row"><button class="btn" id="cancel">Cancel</button><button class="btn danger" id="doit">Change</button></div>`;
  closeBtn();
  $('#cancel').onclick = () => show({ v: 'form', id: h.id, f: ui.f });
  $('#doit').onclick = () => {
    const cur = find(ui.id);
    if (cur) { DM.editHabit(cur, ui.name, ui.color, ui.next); save(); render(); }
    closeSheet();
  };
}

// ---- backup and sync ----
function vBackup() {
  const on = Sync.configured(), sheet = $('#sheet');
  sheet.innerHTML = `
    <div class="row"><h2 id="sheet-title">Backup &amp; sync</h2><button class="icon" id="x" aria-label="Close">✕</button></div>
    <h3>Sync between devices</h3>
    ${on ? `<p>Syncing with <b>${esc(Sync.repo())}</b></p><p id="bstat" class="mute"></p>
      <div class="row"><button class="btn" id="now">Sync now</button><button class="btn" id="chg">Change token</button><button class="btn danger" id="disc">Disconnect</button></div>`
    : `<p class="mute">Keep your habits and notes in a private GitHub repository and share them between your devices.</p>
      <button class="btn" id="setup" style="width:100%">Set up sync</button>`}
    <h3>Reminders</h3>
    <p class="mute">Get a phone notification for habits you haven’t done yet.</p>
    <p class="mute" id="dsum">${dailySummary()}</p>
    <button class="btn" id="rems" style="width:100%">Reminders</button>
    <h3>Sounds and vibration</h3>
    <p class="mute">A short sound or buzz when you tap a habit’s round button on the home screen. These two settings are for this device only.</p>
    <span class="mute" id="snl">Sound</span>
    <div class="seg" role="group" aria-labelledby="snl"><button type="button" id="s-off">Off</button><button type="button" id="s-on">On</button></div>
    <span class="mute" id="vbl">Vibrate</span>
    <div class="seg" role="group" aria-labelledby="vbl"><button type="button" id="v-off">Off</button><button type="button" id="v-on">On</button></div>
    <p class="mute hint">Sound is muted while the phone is on silent. Vibration may not work on every iPhone.</p>
    <h3>Backup file</h3>
    <p class="mute">Your habits are stored on this device. Export a copy now and then.</p>
    <div class="row"><button class="btn" id="exp">Export</button><button class="btn" id="imp">Restore</button></div>
    <p class="mute foot">Daymark v${VERSION}</p>`;
  closeBtn();
  renderSyncStatus();
  $('#rems').onclick = () => show({ v: 'reminders' });
  const paintFx = () => ['sound', 'vibrate'].forEach(n => {
    const p = n[0];
    $('#' + p + '-on').setAttribute('aria-pressed', fx[n]); $('#' + p + '-off').setAttribute('aria-pressed', !fx[n]);
  });
  paintFx();
  // Switching one on gives a sample, so you can tell at once whether it works on this phone.
  const setFx = (n, on) => { if (fx[n] === on) return; fxSet(n, on); paintFx(); if (on) { if (n === 'sound') playTone('done'); else buzz('done'); } };
  $('#s-on').onclick = () => setFx('sound', true);  $('#s-off').onclick = () => setFx('sound', false);
  $('#v-on').onclick = () => setFx('vibrate', true); $('#v-off').onclick = () => setFx('vibrate', false);
  $('#imp').onclick = () => $('#file').click();
  $('#exp').onclick = exportBackup;
  if (on) {
    $('#now').onclick = async e => {
      e.currentTarget.disabled = true;
      await Sync.syncNow();
      const b = $('#now'); if (b) b.disabled = false;
    };
    $('#chg').onclick = () => show({ v: 'setup' });
    $('#disc').onclick = e => {
      const b = e.currentTarget;
      if (!b.dataset.armed) { b.dataset.armed = 1; b.textContent = 'Tap to confirm'; return; }
      Sync.disconnect(); render(); show({ v: 'backup' });
    };
  } else $('#setup').onclick = () => show({ v: 'setup' });
}

async function exportBackup() {
  const file = new File([DM.canon(state)], `daymark-${key(today())}.json`, { type: 'application/json' });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file] }); return; }
    catch (e) { if (e.name === 'AbortError') return; }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file); a.download = file.name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function vSetup() {
  const sheet = $('#sheet');
  sheet.innerHTML = `
    <div class="row"><button class="icon" id="back" aria-label="Back">‹</button><h2 id="sheet-title">Set up sync</h2><button class="icon" id="x" aria-label="Close">✕</button></div>
    <ol class="steps">
      <li>Create a <b>private</b> repository and tick “Add a README”. <a href="https://github.com/new" target="_blank" rel="noopener noreferrer">github.com/new</a></li>
      <li>Create a <b>fine-grained</b> token for only that repository, with <b>Contents: Read and write</b>. <a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noopener noreferrer">Create token</a></li>
      <li>Enter both below, on each device you want to sync. On a new device, connect <b>before</b> adding habits, so nothing is duplicated.</li>
    </ol>
    <form id="sf">
      <label for="repo" class="mute">Repository (owner/name)</label>
      <input type="text" id="repo" placeholder="your-name/daymark-data" autocapitalize="off" autocomplete="off" spellcheck="false">
      <label for="tok" class="mute">Token</label>
      <input type="password" id="tok" autocapitalize="off" autocomplete="off" spellcheck="false">
      <p id="err" class="danger" role="alert"></p>
      <button class="primary" id="go" style="width:100%">Connect</button>
    </form>
    <p class="mute">The token is stored only on this device and is not included in backup files. Revoke it on GitHub at any time.</p>`;
  closeBtn();
  $('#back').onclick = () => show({ v: 'backup' });
  if (Sync.configured()) $('#repo').value = Sync.repo();
  $('#sf').onsubmit = async e => {
    e.preventDefault();
    const go = $('#go'), err = $('#err');
    err.textContent = ''; go.disabled = true; go.textContent = 'Connecting…';
    try {
      await Sync.connect($('#repo').value, $('#tok').value);
      if (ui && ui.v === 'setup') show({ v: 'backup' });
    } catch (ex) {
      const g = $('#go');
      if (g) { $('#err').textContent = ex.message; g.disabled = false; g.textContent = 'Connect'; }
    }
  };
}

// ---- reminders: what is set, and whether the job in the data repo is running ----
function remStatus(r) {
  if (!r) return ['mute', 'Checking the reminder job…'];
  if (r.kind === 'none') return ['mute', 'Not running yet. Finish the setup below, then check again.'];
  if (r.kind === 'error') return ['danger', 'Couldn’t check the job: ' + r.msg];
  const when = ago(r.lastRun);
  if (!r.ok) return ['danger', 'The last run (' + when + ') reported a problem: ' + (r.error || 'unknown').replace(/[.\s]+$/, '') + '. SETUP.md in the reminders download lists fixes.'];
  if (Date.now() - r.lastRun > 150 * 60000) return ['danger', 'The last run was ' + when + '. GitHub may have paused or skipped it: open the Actions tab of your data repo.'];
  return ['', 'Working. Last run ' + when + '.'];
}

// The habits that have their own reminder (redrawn on its own, so a sync arriving does not disturb the daily controls).
function paintRemList() {
  const el = $('#remlist'); if (!el) return;
  const withRem = visible(state).filter(h => h.rem);
  el.innerHTML = withRem.length ? `<ul class="steps">${withRem.map(h => `<li><b>${esc(h.name)}</b>: ${esc(remText(h.rem))}</li>`).join('')}</ul>`
    : '<p class="mute">None yet. Open a habit, tap Edit and choose “Remind me”.</p>';
}

// The daily reminder: an Off / On switch and a time, saved as soon as they change.
const dailySay = t => { const m = $('#dmsg'); if (m) m.textContent = t; };
const dailyStore = v => { if (DM.setDaily(state, v)) { save(); render(); } };
function paintDailyTz() {
  const el = $('#dtz'), cur = DM.getDaily(state); if (!el || !cur) return;
  const dev = deviceTz();
  el.innerHTML = 'Time zone: ' + esc(cur.tz) + '.' + (cur.tz !== dev ? ` <button type="button" class="btn sm" id="dtzb">Use this device’s (${esc(dev)})</button>` : '');
  if ($('#dtzb')) $('#dtzb').onclick = () => { dailyStore({ on: true, t: cur.t, tz: dev }); paintDailyTz(); dailySay('Saved.'); };
}
function paintDaily() {
  const box = $('#dbox'); if (!box) return;
  const d = DM.getDaily(state), on = !!(d && d.on);
  box.innerHTML = `<p class="mute">One notification a day at the time you choose, saying how many habits are left, or “All done”. Quit habits aren’t counted.</p>
    <span class="mute" id="dl">Send it every day</span>
    <div class="seg" role="group" aria-labelledby="dl"><button type="button" id="d-off" aria-pressed="${!on}">Off</button><button type="button" id="d-on" aria-pressed="${on}">On</button></div>
    ${on ? `<p class="danger hint" id="djob" role="alert"></p>
      <label for="dt" class="mute">Time</label><input type="time" id="dt">
      <p class="mute hint" id="dtz"></p>
      <p class="mute hint" id="dmsg" role="status"></p>` : ''}`;
  $('#d-on').onclick = () => { if (!on) { dailyStore({ on: true, t: d ? d.t : '21:00', tz: deviceTz() }); paintDaily(); dailySay('Saved.'); } };
  $('#d-off').onclick = () => { if (on) { dailyStore({ on: false, t: d.t, tz: d.tz }); paintDaily(); } };
  if (!on) return;
  $('#dt').value = d.t;
  $('#dt').onchange = () => {
    const v = $('#dt').value.slice(0, 5), cur = DM.getDaily(state);
    if (!DM.cleanDaily({ on: true, t: v, tz: 'UTC' })) { $('#dt').value = cur.t; dailySay('Pick a time for the daily reminder.'); return; }   // a cleared field keeps the old time
    dailyStore({ on: true, t: v, tz: deviceTz() });
    paintDailyTz(); dailySay('Saved.');
  };
  paintDailyTz(); paintDailyJob();
}
// A change arrived from another device: rebuild the control only if the switch itself changed; otherwise
// update the values in place, so a field the person is typing in is never taken away from them.
function refreshDaily() {
  const d = DM.getDaily(state), on = !!(d && d.on);
  if (!$('#dbox')) return;
  if (on !== !!$('#dt')) { paintDaily(); return; }
  if (!on) return;
  if (document.activeElement !== $('#dt')) $('#dt').value = d.t;
  paintDailyTz();
}

// Tell the person when the job's files are too old to send the daily reminder.
function paintDailyJob() {
  const el = $('#djob'), r = ui && ui.rs;
  if (!el) return;
  el.textContent = r && r.kind === 'ok' && r.build && verNum(r.build) < verNum('1.4')
    ? 'The reminder files in your repo are from Daymark ' + r.build + ' and can’t send the daily reminder yet. Replace reminders/remind.js and reminders/data.js with the latest copies.' : '';
}

function vReminders() {
  const sheet = $('#sheet'), on = Sync.configured();
  const url = location.origin + location.pathname.replace(/[^/]*$/, '');
  sheet.innerHTML = `
    <div class="row"><button class="icon" id="back" aria-label="Back">‹</button><h2 id="sheet-title">Reminders</h2><button class="icon" id="x" aria-label="Close">✕</button></div>
    <p class="mute">A small job in your private data repo sends each reminder through Pushover, so it arrives even when Daymark is closed. It runs about every 30 minutes: a reminder arrives at or a little after its time, usually within 30 to 60 minutes.</p>
    <h3>Status</h3>
    ${on ? `<p id="rstat"></p><p id="rver" class="mute"></p><button class="btn sm" id="rchk">Check again</button>`
      : `<p class="mute">Reminders need sync, because the job reads your habits from the data repo.</p><button class="btn" id="rsync" style="width:100%">Set up sync</button>`}
    <h3>Daily reminder</h3>
    <div id="dbox"></div>
    <h3>Habits with a reminder</h3>
    <div id="remlist"></div>
    <h3>Set up (once)</h3>
    <ol class="steps">
      <li>On pushover.net, copy your <b>User Key</b> and create an application named Daymark to get an <b>API Token</b>.</li>
      <li>In your data repo, open Settings › Secrets and variables › Actions and add two secrets: <b>PUSHOVER_USER</b> and <b>PUSHOVER_TOKEN</b>.</li>
      <li>Add the three files from the <b>reminders download</b> (reminders.yml, remind.js, data.js) to that repo. Its SETUP.md lists the exact file names and where each goes.</li>
      <li>On the repo’s Actions tab, run <b>Daymark reminders</b> once with “Only send a test notification”.</li>
    </ol>
    <p class="mute">Your Pushover keys go only into GitHub, never into Daymark. To make a notification open Daymark, add this address as a variable named <b>DAYMARK_URL</b> (optional):</p>
    <div class="row"><input type="text" id="aurl" readonly aria-label="Daymark address" style="margin:0;flex:1"><button class="btn sm" id="copy">Copy</button></div>`;
  closeBtn();
  $('#back').onclick = () => show({ v: 'backup' });
  paintRemList(); paintDaily();
  $('#aurl').value = url;
  $('#copy').onclick = async () => {
    const b = $('#copy');
    try { await navigator.clipboard.writeText(url); b.textContent = 'Copied'; } catch (e) { $('#aurl').select(); b.textContent = 'Press copy'; }
  };
  if (!on) { $('#rsync').onclick = () => show({ v: 'setup' }); return; }
  const paint = () => {
    const el = $('#rstat'); if (!el) return;
    const [c, t] = remStatus(ui.rs);
    el.className = c; el.textContent = t;
    const r = ui.rs, minor = v => String(v).split('.').slice(0, 2).join('.');
    $('#rver').textContent = r && r.kind === 'ok' && r.build && minor(r.build) !== minor(VERSION)
      ? 'The reminder files in your repo are from Daymark ' + r.build + ' (this app is ' + VERSION + '). If a reminder looks wrong (for example for an archived habit or a skipped day), replace reminders/remind.js and reminders/data.js with the latest copies.' : '';
    paintDailyJob();
  };
  const check = () => {
    const mine = ui;
    ui.rs = null; paint();
    Sync.reminderStatus().then(r => { if (ui === mine) { ui.rs = r; paint(); } });
  };
  $('#rchk').onclick = check;
  if (ui.rs === undefined) check(); else paint();
}

// ---- restore: confirm before replacing anything ----
$('#file').onchange = async e => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  try {
    if (f.size > 5e6) throw new Error('That file is too large to be a Daymark backup.');
    const imp = DM.normalize(JSON.parse(await f.text()));
    show({ v: 'confirm', imp, name: f.name });
  } catch (err) {
    alert(err.code === 'newer' ? err.message : 'That file is not a valid Daymark backup.');
  }
};

function vConfirm() {
  const sheet = $('#sheet'), n = DM.live(ui.imp).length, cur = DM.live(state).length, nArch = DM.archived(ui.imp).length;
  sheet.innerHTML = `
    <div class="row"><h2 id="sheet-title">Restore this backup?</h2><button class="icon" id="x" aria-label="Close">✕</button></div>
    <p><b>${esc(ui.name)}</b> has ${n} habit${n === 1 ? '' : 's'}${n ? ': ' + esc(DM.live(ui.imp).slice(0, 6).map(h => h.name).join(', ') + (n > 6 ? ', …' : '')) : ''}${nArch ? ` (${nArch} archived)` : ''}. You currently have ${cur}.</p>
    <p class="mute">Restoring replaces everything in the app with the backup's contents${Sync.configured() ? ', and the synced copy follows on your next sync' : ''}. Export first if you might want the current data.${DM.getDaily(state) ? ' Your daily reminder setting is not part of a backup and stays as it is.' : ''}</p>
    <div class="row"><button class="btn" id="cancel">Cancel</button><button class="btn danger" id="doit">Replace</button></div>`;
  closeBtn();
  $('#cancel').onclick = () => show({ v: 'backup' });
  $('#doit').onclick = async e => {
    const imp = ui.imp;
    e.currentTarget.disabled = true;
    if (Sync.configured() && storageOk) await Sync.syncNow();   // learn about the other device's changes first
    state = DM.replaceWith(state, imp);
    storageOk = true;
    save(); render(); closeSheet();
  };
}

const views = { archived: vArchived, detail: vDetail, notes: vNotes, count: vCount, day: vDay, form: vForm, convert: vConvert, backup: vBackup, setup: vSetup, reminders: vReminders, confirm: vConfirm };

// ---------------------------------------------------------------- updates arriving from sync
function applyFromSync(merged) {
  state = merged;
  persist();
  render();
  if (!ui) return;
  const h = ui.id ? find(ui.id) : null;
  if (ui.id && !h) { closeSheet(); return; }               // the habit was deleted on another device
  if (ui.v === 'detail' || ui.v === 'notes' || ui.v === 'archived') draw(false);
  else if (ui.v === 'reminders') { paintRemList(); refreshDaily(); }
  else if (ui.v === 'backup') { const e = $('#dsum'); if (e) e.textContent = dailySummary(); }
  else if (ui.v === 'count') { if (h.arch || h.kind !== 'build' || h.track !== 'count') closeSheet(); else if (repaint) repaint(); }
  else if (ui.v === 'day') {
    if (ui.sig !== sigOf(h, ui.key)) { commitNote(); draw(true); }   // the habit's type changed: rebuild the controls, keep the note
    else if (repaint) repaint();
  }
}

// ---------------------------------------------------------------- start
if (history.state && history.state.sheet) history.replaceState(null, '');
load();
Sync.init({ getState: () => state, apply: applyFromSync, canSync: () => storageOk });
addEventListener('resize', render);
document.addEventListener('visibilitychange', () => { if (document.hidden) commitNote(); else render(); });
addEventListener('pagehide', commitNote);
render();
Sync.start();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
