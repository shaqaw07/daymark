'use strict';
// All sites on username.github.io share storage, so the key is app-specific.
const KEY = 'daymark:v1';
const COLORS = ['#2f8f6b','#3b7dd8','#7a5cd0','#c2528b','#d6524a','#d9822b','#b59a1c','#4c8c99'];
const $ = s => document.querySelector(s);
const esc = s => String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

const pad = n => String(n).padStart(2, '0');
const key = d => `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`;
const today = () => { const d = new Date(); d.setHours(12,0,0,0); return d; };
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate()+n); return x; };

// Accept only well-formed data (protects against damaged or edited backups).
function clean(data) {
  if (!data || !Array.isArray(data.habits)) throw new Error('Not a Daymark backup');
  return { habits: data.habits.map((h, i) => ({
    id: /^[\w-]{1,40}$/.test(h.id) ? h.id : `h${Date.now()}${i}`,
    name: String(h.name || 'Habit').slice(0, 60),
    color: COLORS.includes(h.color) ? h.color : COLORS[0],
    days: [...new Set((Array.isArray(h.days) ? h.days : []).filter(x => /^\d{4}-\d{2}-\d{2}$/.test(x)))]
  }))};
}

let state = { habits: [] };
let storageOk = true;
try {
  const raw = localStorage.getItem(KEY);
  if (raw) state = clean(JSON.parse(raw));
} catch (e) { storageOk = false; }

function save() {
  // Never overwrite data that could not be read.
  if (!storageOk) return alert('Saved data could not be read, so changes are not being stored. Restore a backup to continue.');
  try { localStorage.setItem(KEY, JSON.stringify(state)); }
  catch (e) { alert('Could not save. Check that your browser allows storage.'); }
}

function stats(h) {
  const done = new Set(h.days), t = today();
  let current = 0, d = done.has(key(t)) ? t : addDays(t, -1);
  while (done.has(key(d))) { current++; d = addDays(d, -1); }
  let best = 0, run = 0, prev = '';
  for (const k of [...done].sort()) {
    const [y, m, day] = k.split('-').map(Number);
    run = prev && key(addDays(new Date(y, m-1, day, 12), -1)) === prev ? run + 1 : 1;
    best = Math.max(best, run); prev = k;
  }
  let last30 = 0;
  for (let i = 0; i < 30; i++) if (done.has(key(addDays(t, -i)))) last30++;
  return { done, current, best, total: done.size, rate: Math.round(last30 / 30 * 100) };
}

function toggle(h, k) {
  const i = h.days.indexOf(k);
  i < 0 ? h.days.push(k) : h.days.splice(i, 1);
  save(); render();
  if (navigator.vibrate) navigator.vibrate(12);
}

function grid(h, done) {
  const weeks = Math.floor((Math.min(document.documentElement.clientWidth, 560) - 62 + 3) / 15);
  const t = today(), monday = addDays(t, -((t.getDay()+6) % 7));
  let d = addDays(monday, -7 * (weeks-1)), cells = '';
  for (let i = 0; i < weeks*7; i++, d = addDays(d, 1))
    cells += `<i class="${d > t ? 'future' : done.has(key(d)) ? 'on' : ''}"></i>`;
  return cells;
}

function render() {
  const t = today();
  $('#date').textContent = t.toLocaleDateString(undefined, { weekday:'long', month:'long', day:'numeric' });
  $('#empty').hidden = state.habits.length > 0;
  $('#list').innerHTML = state.habits.map(h => {
    const s = stats(h);
    return `<section class="card" data-id="${h.id}" style="--c:${h.color}">
      <div class="top">
        <button class="name" data-act="open"><b>${esc(h.name)}</b><small>${s.current}-day streak · ${s.total} total</small></button>
        <button class="check" data-act="check" aria-label="Done today: ${esc(h.name)}" aria-pressed="${s.done.has(key(t))}">✓</button>
      </div>
      <button class="grid" data-act="open" aria-label="Open history for ${esc(h.name)}">${grid(h, s.done)}</button>
    </section>`;
  }).join('');
}

// ---- Bottom sheet ----
let view = null; // redraws the open sheet
function show(fn) { view = fn; fn(); $('#overlay').hidden = false; document.body.style.overflow = 'hidden'; }
function close() { view = null; $('#overlay').hidden = true; document.body.style.overflow = ''; }
$('#overlay').onclick = e => { if (e.target.id === 'overlay') close(); };

function detail(h) {
  let month = new Date(today().getFullYear(), today().getMonth(), 1, 12);
  show(() => {
    const s = stats(h), t = today(), sheet = $('#sheet');
    const offset = (month.getDay()+6) % 7;
    const count = new Date(month.getFullYear(), month.getMonth()+1, 0).getDate();
    let cells = ['M','T','W','T','F','S','S'].map(x => `<small>${x}</small>`).join('') + '<span></span>'.repeat(offset);
    for (let n = 1; n <= count; n++) {
      const d = new Date(month.getFullYear(), month.getMonth(), n, 12), k = key(d);
      cells += `<button data-day="${k}" aria-pressed="${s.done.has(k)}" class="${s.done.has(k) ? 'on' : ''} ${k === key(t) ? 'today' : ''}" ${d > t ? 'disabled' : ''}>${n}</button>`;
    }
    sheet.style.setProperty('--c', h.color);
    sheet.innerHTML = `
      <div class="row"><h2>${esc(h.name)}</h2><button class="icon" id="x" aria-label="Close">✕</button></div>
      <div class="stats">
        <div><b>${s.current}</b><small>Streak</small></div><div><b>${s.best}</b><small>Best</small></div>
        <div><b>${s.total}</b><small>Total</small></div><div><b>${s.rate}%</b><small>30 days</small></div>
      </div>
      <div class="row"><button class="icon" id="prev" aria-label="Previous month">‹</button>
        <b>${month.toLocaleDateString(undefined, { month:'long', year:'numeric' })}</b>
        <button class="icon" id="next" aria-label="Next month">›</button></div>
      <div class="cal">${cells}</div>
      <div class="row"><button class="btn" id="edit">Edit</button><button class="btn" id="up">Move up</button><button class="btn danger" id="del">Delete</button></div>`;
    $('#x').onclick = close;
    $('#prev').onclick = () => { month.setMonth(month.getMonth()-1); view(); };
    $('#next').onclick = () => { month.setMonth(month.getMonth()+1); view(); };
    sheet.querySelectorAll('[data-day]').forEach(b => b.onclick = () => { toggle(h, b.dataset.day); view(); });
    $('#edit').onclick = () => form(h);
    $('#up').onclick = () => {
      const i = state.habits.indexOf(h);
      if (i > 0) { state.habits.splice(i, 1); state.habits.splice(i-1, 0, h); save(); render(); }
    };
    $('#del').onclick = e => {
      const b = e.currentTarget;
      if (!b.dataset.armed) { b.dataset.armed = 1; b.textContent = 'Tap to confirm'; return; }
      state.habits = state.habits.filter(x => x !== h); save(); render(); close();
    };
  });
}

function form(h) {
  let color = h ? h.color : COLORS[state.habits.length % COLORS.length];
  show(() => {
    $('#sheet').innerHTML = `
      <div class="row"><h2>${h ? 'Edit habit' : 'New habit'}</h2><button class="icon" id="x" aria-label="Close">✕</button></div>
      <form id="f"><label for="n" class="mute">Name</label>
        <input type="text" id="n" maxlength="60" required autocomplete="off" placeholder="e.g. Read 10 pages" value="${h ? esc(h.name) : ''}">
        <span class="mute">Color</span>
        <div class="swatches">${COLORS.map((c, i) => `<button type="button" style="--c:${c}" data-c="${c}" aria-label="Color ${i+1}" aria-pressed="${c === color}"></button>`).join('')}</div>
        <button class="primary" style="width:100%">Save</button></form>`;
    $('#x').onclick = close;
    $('#sheet').querySelectorAll('[data-c]').forEach(b => b.onclick = () => {
      color = b.dataset.c;
      $('#sheet').querySelectorAll('[data-c]').forEach(x => x.setAttribute('aria-pressed', x === b));
    });
    $('#f').onsubmit = e => {
      e.preventDefault();
      const name = $('#n').value.trim();
      if (!name) return;
      if (h) Object.assign(h, { name, color });
      else state.habits.push({ id: `h${Date.now()}`, name, color, days: [] });
      save(); render(); close();
      if (navigator.storage && navigator.storage.persist) navigator.storage.persist();
    };
  });
}

// ---- Backup ----
function backup() {
  show(() => {
    $('#sheet').innerHTML = `
      <div class="row"><h2>Backup</h2><button class="icon" id="x" aria-label="Close">✕</button></div>
      <p class="mute">Your habits are stored only on this device. Export a copy now and then.</p>
      <div class="row"><button class="btn" id="exp">Export</button><button class="btn" id="imp">Restore</button></div>
      <p class="mute">Restoring replaces the habits currently in the app.</p>`;
    $('#x').onclick = close;
    $('#imp').onclick = () => $('#file').click();
    $('#exp').onclick = async () => {
      const file = new File([JSON.stringify(state)], `daymark-${key(today())}.json`, { type:'application/json' });
      if (navigator.canShare && navigator.canShare({ files:[file] })) {
        try { await navigator.share({ files:[file] }); return; }
        catch (e) { if (e.name === 'AbortError') return; }
      }
      const a = document.createElement('a');
      a.href = URL.createObjectURL(file); a.download = file.name; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    };
  });
}

$('#file').onchange = async e => {
  const f = e.target.files[0];
  if (!f) return;
  try { state = clean(JSON.parse(await f.text())); storageOk = true; save(); render(); close(); }
  catch (err) { alert('That file is not a valid Daymark backup.'); }
  e.target.value = '';
};

$('#list').onclick = e => {
  const b = e.target.closest('[data-act]');
  if (!b) return;
  const h = state.habits.find(x => x.id === b.closest('[data-id]').dataset.id);
  b.dataset.act === 'check' ? toggle(h, key(today())) : detail(h);
};
$('#add').onclick = () => form();
$('#menu').onclick = backup;
addEventListener('resize', render);
document.addEventListener('visibilitychange', () => { if (!document.hidden) render(); });
render();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
