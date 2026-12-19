'use strict';
// GitHub Pages can serve a cached copy of the old page next to this newer script. If the page and the
// scripts do not match, reload once to fetch the matching page, and touch no data in the meantime.
if (typeof DM === 'undefined' || typeof Sync === 'undefined' || !document.getElementById('syncstat')) {
  try { if (!sessionStorage.getItem('daymark-reload')) { sessionStorage.setItem('daymark-reload', '1'); location.reload(); } } catch (e) { /* ignore */ }
  throw new Error('Daymark: page and script versions do not match');
}
// All sites on username.github.io share storage, so the keys are app-specific.
const KEY = 'daymark:v2', OLD_KEY = 'daymark:v1';
const { COLORS, NOTE_MAX, VERSION, key, parseKey, today, stats, visible } = DM;
const $ = s => document.querySelector(s);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (d, o) => d.toLocaleDateString(undefined, o);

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

// ---------------------------------------------------------------- home screen
function grid(done) {
  const weeks = Math.floor((Math.min(document.documentElement.clientWidth, 560) - 62 + 3) / 15);
  const t = today(), monday = DM.addDays(t, -((t.getDay() + 6) % 7));
  let d = DM.addDays(monday, -7 * (weeks - 1)), cells = '';
  for (let i = 0; i < weeks * 7; i++, d = DM.addDays(d, 1))
    cells += `<i class="${d > t ? 'future' : done.has(key(d)) ? 'on' : ''}"></i>`;
  return cells;
}

function render() {
  const t = today(), list = visible(state);
  $('#date').textContent = fmt(t, { weekday: 'long', month: 'long', day: 'numeric' });
  $('#empty').hidden = list.length > 0;
  $('#list').innerHTML = list.map(h => {
    const s = stats(h);
    return `<section class="card" data-id="${h.id}" style="--c:${h.color}">
      <div class="top">
        <button class="name" data-act="open"><b>${esc(h.name)}</b><small>${s.current}-day streak · ${s.total} total</small></button>
        <button class="check" data-act="check" aria-label="Done today: ${esc(h.name)}" aria-pressed="${s.done.has(key(t))}">✓</button>
      </div>
      <button class="grid" data-act="open" aria-label="Open history for ${esc(h.name)}">${grid(s.done)}</button>
    </section>`;
  }).join('');
  renderSyncStatus();
}

$('#list').onclick = e => {
  const b = e.target.closest('[data-act]');
  if (!b) return;
  const h = find(b.closest('[data-id]').dataset.id);
  if (!h) return;
  if (b.dataset.act === 'check') { DM.toggleDay(h, key(today())); save(); render(); if (navigator.vibrate) navigator.vibrate(12); }
  else { const t = today(); show({ v: 'detail', id: h.id, month: new Date(t.getFullYear(), t.getMonth(), 1, 12) }); }
};
$('#add').onclick = () => show({ v: 'form', id: null });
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
  const b = $('#bstat');
  if (b) { b.textContent = txt || 'Not synced yet.'; b.className = bad ? 'danger' : 'mute'; }
}
Sync.onStatus(renderSyncStatus);
setInterval(renderSyncStatus, 30000);

// ---------------------------------------------------------------- bottom sheet
let ui = null, opener = null, noteTimer = null;

function show(next) {
  commitNote();
  clearTimeout(noteTimer);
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
  ui = null;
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
function vDetail() {
  const h = find(ui.id);
  if (!h) return closeSheet();
  const s = stats(h), t = today(), m = ui.month, sheet = $('#sheet');
  const offset = (m.getDay() + 6) % 7, count = new Date(m.getFullYear(), m.getMonth() + 1, 0).getDate();
  const thisMonth = m.getFullYear() === t.getFullYear() && m.getMonth() === t.getMonth();
  let cells = ['M', 'T', 'W', 'T', 'F', 'S', 'S'].map(x => `<small aria-hidden="true">${x}</small>`).join('') + '<span></span>'.repeat(offset);
  for (let n = 1; n <= count; n++) {
    const d = new Date(m.getFullYear(), m.getMonth(), n, 12), k = key(d), e = h.days[k];
    const done = !!(e && e.d === 1), note = !!(e && e.n);
    const label = fmt(d, { day: 'numeric', month: 'long' }) + (done ? ', done' : '') + (note ? ', has a note' : '');
    cells += `<button data-day="${k}" class="${[done ? 'on' : '', note ? 'has-note' : '', k === key(t) ? 'today' : ''].join(' ').trim()}" aria-label="${esc(label)}" ${d > t ? 'disabled' : ''}>${n}</button>`;
  }
  const notes = Object.keys(h.days).filter(k => h.days[k].n).sort().reverse().slice(0, 8);
  const first = visible(state)[0] === h;
  sheet.style.setProperty('--c', h.color);
  sheet.innerHTML = `
    <div class="row"><h2 id="sheet-title">${esc(h.name)}</h2><button class="icon" id="x" aria-label="Close">✕</button></div>
    <div class="stats">
      <div><b>${s.current}</b><small>Streak</small></div><div><b>${s.best}</b><small>Best</small></div>
      <div><b>${s.total}</b><small>Total</small></div><div><b>${s.rate}%</b><small>30 days</small></div>
    </div>
    <div class="row"><button class="icon" id="prev" aria-label="Previous month">‹</button>
      <b>${fmt(m, { month: 'long', year: 'numeric' })}</b>
      <button class="icon" id="next" aria-label="Next month" ${thisMonth ? 'disabled' : ''}>›</button></div>
    <div class="cal">${cells}</div>
    <p class="mute">Tap a day to mark it or add a note.</p>
    ${notes.length ? `<h3>Notes</h3><div class="notes">${notes.map(k => `
      <button class="note" data-day="${k}"><small>${fmt(parseKey(k), { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })}</small><span>${esc(h.days[k].n)}</span></button>`).join('')}</div>` : ''}
    <div class="row"><button class="btn" id="edit">Edit</button><button class="btn" id="up" ${first ? 'disabled' : ''}>Move up</button><button class="btn danger" id="del">Delete</button></div>`;
  closeBtn();
  $('#prev').onclick = () => { ui.month = new Date(m.getFullYear(), m.getMonth() - 1, 1, 12); draw(false); };
  $('#next').onclick = () => { ui.month = new Date(m.getFullYear(), m.getMonth() + 1, 1, 12); draw(false); };
  sheet.querySelectorAll('[data-day]').forEach(b => b.onclick = () => show({ v: 'day', id: h.id, key: b.dataset.day, month: m }));
  $('#edit').onclick = () => show({ v: 'form', id: h.id });
  $('#up').onclick = () => { if (DM.moveUp(state, h)) { save(); render(); draw(false); } };
  $('#del').onclick = e => {
    const b = e.currentTarget;
    if (!b.dataset.armed) { b.dataset.armed = 1; b.textContent = 'Tap to confirm'; return; }
    DM.deleteHabit(h); save(); render(); closeSheet();
  };
}

// ---- one day: done toggle + note ----
function vDay() {
  const h = find(ui.id);
  if (!h || ui.key > key(today())) return closeSheet();
  const e = h.days[ui.key], sheet = $('#sheet');
  sheet.style.setProperty('--c', h.color);
  sheet.innerHTML = `
    <div class="row"><button class="icon" id="back" aria-label="Back to calendar">‹</button>
      <h2 id="sheet-title">${fmt(parseKey(ui.key), Object.assign({ weekday: 'long', day: 'numeric', month: 'long' }, parseKey(ui.key).getFullYear() === today().getFullYear() ? {} : { year: 'numeric' }))}</h2>
      <button class="icon" id="x" aria-label="Close">✕</button></div>
    <p class="mute">${esc(h.name)}</p>
    <button class="toggle" id="tg" aria-label="Done on this day"></button>
    <label class="mute" for="note">Note</label>
    <textarea id="note" maxlength="${NOTE_MAX}" rows="5" placeholder="How did it go? (optional)"></textarea>
    <div class="row"><small id="count"></small><button class="primary" id="save">Save</button></div>`;
  const ta = $('#note');
  ta.value = e ? e.n : '';
  const count = () => { $('#count').textContent = ta.value.length + ' / ' + NOTE_MAX; };
  const paint = () => {
    const cur = find(ui.id), on = !!(cur && cur.days[ui.key] && cur.days[ui.key].d === 1);
    $('#tg').setAttribute('aria-pressed', on); $('#tg').textContent = on ? '✓ Done' : 'Not done';
  };
  count(); paint();
  const back = () => show({ v: 'detail', id: ui.id, month: ui.month });
  closeBtn();
  $('#back').onclick = back;
  $('#save').onclick = back;
  ta.oninput = () => { count(); clearTimeout(noteTimer); noteTimer = setTimeout(commitNote, 600); };
  $('#tg').onclick = () => {
    const cur = find(ui.id);
    if (!cur) return;
    commitNote();
    DM.toggleDay(cur, ui.key); save(); render(); paint();
  };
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
  if (!ui.color) ui.color = h ? h.color : COLORS[visible(state).length % COLORS.length];
  const sheet = $('#sheet');
  sheet.innerHTML = `
    <div class="row"><h2 id="sheet-title">${h ? 'Edit habit' : 'New habit'}</h2><button class="icon" id="x" aria-label="Close">✕</button></div>
    <form id="f"><label for="n" class="mute">Name</label>
      <input type="text" id="n" maxlength="60" required autocomplete="off" placeholder="e.g. Read 10 pages">
      <span class="mute">Color</span>
      <div class="swatches">${COLORS.map((c, i) => `<button type="button" style="--c:${c}" data-c="${c}" aria-label="Color ${i + 1}" aria-pressed="${c === ui.color}"></button>`).join('')}</div>
      <button class="primary" style="width:100%">Save</button></form>`;
  $('#n').value = h ? h.name : '';
  closeBtn();
  sheet.querySelectorAll('[data-c]').forEach(b => b.onclick = () => {
    ui.color = b.dataset.c;
    sheet.querySelectorAll('[data-c]').forEach(x => x.setAttribute('aria-pressed', x === b));
  });
  $('#f').onsubmit = e => {
    e.preventDefault();
    const name = $('#n').value.trim();
    if (!name) return;
    if (h) DM.editHabit(h, name, ui.color); else DM.addHabit(state, name, ui.color);
    save(); render(); closeSheet();
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist();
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
    <h3>Backup file</h3>
    <p class="mute">Your habits are stored on this device. Export a copy now and then.</p>
    <div class="row"><button class="btn" id="exp">Export</button><button class="btn" id="imp">Restore</button></div>
    <p class="mute foot">Daymark v${VERSION}</p>`;
  closeBtn();
  renderSyncStatus();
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
  const sheet = $('#sheet'), n = visible(ui.imp).length, cur = visible(state).length;
  sheet.innerHTML = `
    <div class="row"><h2 id="sheet-title">Restore this backup?</h2><button class="icon" id="x" aria-label="Close">✕</button></div>
    <p><b>${esc(ui.name)}</b> has ${n} habit${n === 1 ? '' : 's'}${n ? ': ' + esc(visible(ui.imp).slice(0, 6).map(h => h.name).join(', ') + (n > 6 ? ', …' : '')) : ''}. You currently have ${cur}.</p>
    <p class="mute">Restoring replaces everything in the app with the backup's contents${Sync.configured() ? ', and the synced copy follows on your next sync' : ''}. Export first if you might want the current data.</p>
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

const views = { detail: vDetail, day: vDay, form: vForm, backup: vBackup, setup: vSetup, confirm: vConfirm };

// ---------------------------------------------------------------- updates arriving from sync
function applyFromSync(merged) {
  state = merged;
  persist();
  render();
  if (!ui) return;
  if (ui.v === 'detail') draw(false);
  else if ((ui.v === 'day' || ui.v === 'form') && ui.id && !find(ui.id)) closeSheet();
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
