'use strict';
// Daymark sync: keeps one file (daymark.json) in a private GitHub repo and merges it with this device.
// The token and repo name live under their own storage keys and are never part of exports.
(function (root) {
  const SKEY = 'daymark:sync', MKEY = 'daymark:syncmeta';
  const API = 'https://api.github.com', FILE = 'daymark.json';
  const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
  const PAUSING = ['auth', 'perm', 'notfound', 'format', 'public', 'local']; // need the person to act

  class SyncError extends Error {
    constructor(message, kind) { super(message); this.kind = kind; }
  }

  let host = null, cfg = readCfg(), busy = null, again = false, blocked = false;
  let dirty = false, changes = 0, timer = null, lastRun = 0, started = false;
  let status = { state: 'idle', msg: '', kind: '', at: readMeta() };
  const listeners = [];

  function readCfg() {
    try {
      const c = JSON.parse(localStorage.getItem(SKEY) || 'null');
      if (c && REPO_RE.test(c.repo) && typeof c.token === 'string' && c.token) return { repo: c.repo, token: c.token };
    } catch (e) { /* no usable settings */ }
    return null;
  }
  function readMeta() {
    try { return Number(JSON.parse(localStorage.getItem(MKEY) || '{}').at) || 0; } catch (e) { return 0; }
  }
  function setStatus(s) {
    status = Object.assign({}, status, s);
    listeners.forEach(f => { try { f(status); } catch (e) { /* a listener must not break sync */ } });
  }

  // ---- text <-> base64 (notes can hold any character) ----
  function toB64(str) {
    const bytes = new TextEncoder().encode(str);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  }
  function fromB64(b64) {
    const bin = atob(String(b64).replace(/\s/g, ''));
    return new TextDecoder().decode(Uint8Array.from(bin, c => c.charCodeAt(0)));
  }

  // ---- GitHub calls ----
  async function api(method, path, opt, auth) {
    opt = opt || {}; auth = auth || cfg;
    const ctl = new AbortController(), to = setTimeout(() => ctl.abort(), 20000);
    // A unique URL on every GET sidesteps GitHub's 60 s response cache without adding request headers.
    if (method === 'GET') path += (path.includes('?') ? '&' : '?') + '_=' + Date.now();
    try {
      return await fetch(API + path, {
        method, signal: ctl.signal,
        headers: Object.assign({ Accept: opt.accept || 'application/vnd.github+json', Authorization: 'Bearer ' + auth.token },
          opt.body ? { 'Content-Type': 'application/json' } : {}),
        body: opt.body ? JSON.stringify(opt.body) : undefined
      });
    } catch (e) {
      throw new SyncError('Can’t reach GitHub right now. Will retry.', 'offline');
    } finally { clearTimeout(to); }
  }

  function httpError(res) {
    const s = res.status;
    if (s === 401) return new SyncError('GitHub rejected the token. It may have expired or been revoked.', 'auth');
    if (s === 403 || s === 429) {
      if (s === 429 || res.headers.get('x-ratelimit-remaining') === '0' || res.headers.get('retry-after')) {
        return new SyncError('GitHub is limiting requests. Will retry later.', 'rate');
      }
      return new SyncError('GitHub denied access. Check that the token allows Contents: Read and write on the data repo.', 'perm');
    }
    if (s === 404) return new SyncError('Repository not found, or the token can’t access it.', 'notfound');
    if (s === 409 || s === 422) return new SyncError('The file changed on GitHub while syncing.', 'conflict');
    return new SyncError('GitHub returned an error (' + s + '). Will retry.', 'http');
  }

  async function checkRepo(auth) {
    const res = await api('GET', '/repos/' + auth.repo, {}, auth);
    if (!res.ok) throw httpError(res);
    const j = await res.json();
    if (j.private !== true) {
      throw new SyncError('That repository is public, so your habits would be visible to everyone. Use a private repository.', 'public');
    }
    if (j.permissions && j.permissions.push === false) {
      throw new SyncError('The token can only read this repository. Give it Contents: Read and write.', 'perm');
    }
  }

  async function getRemote(auth) {
    const path = '/repos/' + auth.repo + '/contents/' + FILE;
    const res = await api('GET', path, {}, auth);
    if (res.status === 404) { await checkRepo(auth); return { sha: null, text: null }; }
    if (!res.ok) throw httpError(res);
    const j = await res.json();
    if (Array.isArray(j) || j.type !== 'file') throw new SyncError('The repo has a folder named ' + FILE + '. Remove it and try again.', 'format');
    if (j.encoding === 'base64' && typeof j.content === 'string' && (j.content || j.size === 0)) return { sha: j.sha, text: fromB64(j.content) };
    // Files over 1 MB come back without content: ask for the raw text instead.
    const raw = await api('GET', path, { accept: 'application/vnd.github.raw+json' }, auth);
    if (!raw.ok) throw httpError(raw);
    return { sha: j.sha, text: await raw.text() };
  }

  async function putRemote(auth, text, sha) {
    const body = { message: 'Daymark sync', content: toB64(text) };
    if (sha) body.sha = sha;
    const res = await api('PUT', '/repos/' + auth.repo + '/contents/' + FILE, { body }, auth);
    if (res.status === 200 || res.status === 201) return;
    throw httpError(res);
  }

  // ---- one sync: pull, merge, save locally, push if GitHub is behind ----
  async function doSync() {
    lastRun = Date.now();
    if (!host.canSync()) return fail(new SyncError('Saved data could not be read, so sync is off until you restore a backup.', 'local'));
    if (navigator.onLine === false) return fail(new SyncError('Offline. Will sync when you’re back online.', 'offline'));
    setStatus({ state: 'syncing', msg: '', kind: '' });
    const seq = changes, auth = cfg;
    try {
      for (let attempt = 0; attempt < 3; attempt++) {
        const { sha, text } = await getRemote(auth);
        let remote = null;
        if (text && text.trim()) {
          try { remote = DM.normalize(JSON.parse(text)); } catch (e) {
            throw new SyncError(e.code === 'newer' ? e.message
              : FILE + ' in the repo isn’t a valid Daymark file, so it was left untouched.', 'format');
          }
        }
        const local = host.getState();
        const merged = remote ? DM.merge(local, remote) : local;
        const out = DM.canon(merged);
        if (DM.canon(local) !== out) host.apply(merged);        // GitHub had newer data
        if (!(remote && DM.canon(remote) === out)) {            // GitHub is behind
          try { await putRemote(auth, out, sha); }
          catch (e) { if (e.kind === 'conflict' && attempt < 2) continue; throw e; }
        }
        if (changes === seq) dirty = false;
        const at = Date.now();
        try { localStorage.setItem(MKEY, JSON.stringify({ at })); } catch (e) { /* display only */ }
        setStatus({ state: 'ok', msg: '', kind: '', at });
        return { ok: true };
      }
      throw new SyncError('The file kept changing on GitHub. Will retry.', 'conflict');
    } catch (e) {
      return fail(e instanceof SyncError ? e : new SyncError('Unexpected sync error: ' + e.message, 'http'));
    }
  }

  function fail(e) {
    if (PAUSING.includes(e.kind)) blocked = true;
    setStatus({ state: blocked ? 'paused' : 'error', msg: e.message, kind: e.kind });
    return { ok: false, kind: e.kind, msg: e.message };
  }

  function run() {
    if (!cfg) return Promise.resolve({ ok: false, kind: 'none', msg: 'Sync is not set up.' });
    if (busy) { again = true; return busy; }
    busy = doSync().finally(() => { busy = null; if (again) { again = false; kick(0); } });
    return busy;
  }

  function kick(delay) {
    if (!cfg || blocked || !host || !host.canSync()) return;
    clearTimeout(timer);
    timer = setTimeout(run, delay);
  }

  // ---- public API ----
  const Sync = {
    init(h) { host = h; },
    configured: () => !!cfg,
    repo: () => (cfg ? cfg.repo : ''),
    status: () => status,
    onStatus(f) { listeners.push(f); },

    start() {
      if (started) return;
      started = true;
      document.addEventListener('visibilitychange', () => {
        if (!cfg) return;
        if (document.hidden) { if (dirty) kick(0); }
        else if (Date.now() - lastRun > 15000) kick(0);
      });
      addEventListener('online', () => kick(0));
      setInterval(() => {
        if (cfg && !document.hidden && navigator.onLine && Date.now() - lastRun > 100000) kick(0);
      }, 60000);
      kick(0);
    },

    // The reminder job (in the data repo) saves a small status file on its own branch. Read it with the same token.
    // Never throws: the result says what was found.
    async reminderStatus() {
      if (!cfg) return { kind: 'off' };
      try {
        const res = await api('GET', '/repos/' + cfg.repo + '/contents/reminders-state.json?ref=daymark-reminders');
        if (res.status === 404) return { kind: 'none' };
        if (!res.ok) return { kind: 'error', msg: httpError(res).message };
        const j = await res.json();
        let st = null;
        try { st = JSON.parse(fromB64(j.content)); } catch (e) { /* reported below */ }
        const lastRun = st && typeof st === 'object' ? Date.parse(st.lastRun) : NaN;
        if (!Number.isFinite(lastRun)) return { kind: 'error', msg: 'The status file is not readable.' };
        return { kind: 'ok', lastRun, ok: st.ok === true, error: typeof st.error === 'string' ? st.error.slice(0, 300) : '', build: typeof st.build === 'string' ? st.build.slice(0, 20) : '' };
      } catch (e) { return { kind: 'error', msg: e && e.message ? e.message : 'Could not read the reminder status.' }; }
    },

    notifyChange() { if (!cfg) return; dirty = true; changes++; kick(4000); },
    syncNow() { blocked = false; return run(); },

    async connect(repoInput, tokenInput) {
      const repo = String(repoInput || '').trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\.git$/i, '').replace(/\/+$/, '');
      const token = String(tokenInput || '').trim();
      if (!REPO_RE.test(repo)) throw new SyncError('Enter the repository as owner/name, for example sam/daymark-data.', 'input');
      if (!token || /\s/.test(token)) throw new SyncError('Paste the token exactly as GitHub showed it (it has no spaces).', 'input');
      if (/^(ghp_|gho_|ghu_|ghs_)/.test(token)) {
        throw new SyncError('That looks like a classic token, which can reach all of your repositories. Create a fine-grained token limited to the data repo.', 'input');
      }
      const auth = { repo, token };
      await checkRepo(auth);
      try { localStorage.setItem(SKEY, JSON.stringify(auth)); }
      catch (e) { throw new SyncError('This browser wouldn’t let the app store the token.', 'input'); }
      const prev = cfg;
      cfg = auth; blocked = false;
      const r = await run();
      if (!r.ok && PAUSING.includes(r.kind)) {
        if (prev) { cfg = prev; try { localStorage.setItem(SKEY, JSON.stringify(prev)); } catch (e) { /* keep going */ } }
        else Sync.disconnect();
        throw new SyncError(r.msg, r.kind);
      }
      return r;
    },

    disconnect() {
      clearTimeout(timer);
      try { localStorage.removeItem(SKEY); localStorage.removeItem(MKEY); } catch (e) { /* ignore */ }
      cfg = null; blocked = false; dirty = false;
      setStatus({ state: 'idle', msg: '', kind: '', at: 0 });
    }
  };

  root.Sync = Sync;
})(globalThis);
