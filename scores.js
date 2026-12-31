// Shared leaderboards for every game on this site. See README.md.
//
//   <script src="/games/scores.js"></script>
//   Scores.submit('roadway', 412, 'meadow');   // when a run ends
//   Scores.open('roadway', 'meadow');          // show the leaderboard over the game
//
// Nothing here throws. If the leaderboard is down, the game carries on and the
// score is kept in the browser and sent next time.
(() => {
  // Both values are public by design. Never put a secret or service_role key here.
  const URL_ = 'https://ellznmzzhnmxwlvyhjfm.supabase.co';
  const KEY = 'sb_publishable_SMW9zHsKarArc7WoHiDUCg_9CIjMUj-';

  const ready = Boolean(URL_ && KEY);
  const SESSION = 'games.session', NAME = 'games.name', QUEUE = 'games.queue', PAST = 'games.past';

  const load = (key, fallback) => {
    try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
  };
  const store = (key, value) => {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* private mode or full */ }
  };

  async function request(path, body, token) {
    const headers = { apikey: KEY };
    if (body) headers['Content-Type'] = 'application/json';
    if (token) headers.Authorization = `Bearer ${token}`;
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(), 10000);
    try {
      const res = await fetch(URL_ + path, {
        method: body ? 'POST' : 'GET', headers, signal: stop.signal,
        body: body && JSON.stringify(body),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        const error = new Error(data?.message || data?.msg || `HTTP ${res.status}`);
        error.status = res.status;
        throw error;
      }
      return data;
    } finally { clearTimeout(timer); }
  }

  // A refusal is final. Anything else (offline, paused project, expired login) is worth a retry.
  const refused = (error) => error.status >= 400 && error.status < 500 && ![401, 408, 429].includes(error.status);

  // ---- Player: an anonymous login, created on the first score or name ----

  const fresh = (s) => s?.access_token && s.expires_at * 1000 > Date.now() + 60000;
  const locked = (fn) => (navigator.locks ? navigator.locks.request('games.session', fn) : fn());

  async function token() {
    if (fresh(load(SESSION))) return load(SESSION).access_token;
    return locked(async () => {
      let s = load(SESSION);  // another tab may have just renewed it
      if (fresh(s)) return s.access_token;
      let next = null;
      if (s?.refresh_token) {
        try {
          next = await request('/auth/v1/token?grant_type=refresh_token', { refresh_token: s.refresh_token });
        } catch (error) { if (!refused(error)) throw error; }
      }
      const isNew = !next;
      next ||= await request('/auth/v1/signup', { data: {} });
      s = {
        access_token: next.access_token,
        refresh_token: next.refresh_token,
        expires_at: next.expires_at || Math.floor(Date.now() / 1000) + next.expires_in,
      };
      store(SESSION, s);
      const name = load(NAME, '');
      if (isNew && name) await rpc('set_name', { p_name: name }, s.access_token).catch(() => {});
      return s.access_token;
    });
  }

  const rpc = (fn, args, auth) => request(`/rest/v1/rpc/${fn}`, args, auth);

  async function setName(name) {
    if (!ready) return { ok: false, reason: 'Leaderboards are not open yet.' };
    try {
      const saved = await rpc('set_name', { p_name: String(name) }, await token());
      store(NAME, saved);
      return { ok: true, name: saved };
    } catch (error) {
      return { ok: false, reason: refused(error) ? 'Use 2 to 16 characters.' : 'Could not save. Try again in a moment.' };
    }
  }

  // ---- Scores ----

  const send = async (s) => rpc('submit_score', { p_game: s.game, p_board: s.board, p_value: s.value }, await token());

  // value: points, or milliseconds on a timed board.
  // Resolves to { ok, best, rank } or { ok: false, reason, queued }.
  async function submit(game, value, board = 'main') {
    const score = { game, board, value: Math.round(value) };
    if (!ready) return { ok: false, reason: 'Leaderboards are not open yet.', queued: false };
    if (!Number.isFinite(score.value)) return { ok: false, reason: 'Not a number.', queued: false };
    try {
      const result = await send(score);
      flush();
      return { ok: true, ...result };
    } catch (error) {
      const queued = !refused(error);
      if (queued) store(QUEUE, [...load(QUEUE, []), score].slice(-20));
      else console.warn(`Scores: ${game}/${board} refused: ${error.message}`);
      return { ok: false, reason: error.message, queued };
    }
  }

  let flushing = false;
  async function flush() {
    if (!ready || flushing || !load(QUEUE, []).length) return;
    flushing = true;
    try {
      for (let next; (next = load(QUEUE, [])[0]);) {
        try { await send(next); } catch (error) {
          if (!refused(error)) {
            if (error.status === 429) setTimeout(flush, 65000);  // over the limit of 10 a minute
            break;
          }
        }
        store(QUEUE, load(QUEUE, []).slice(1));
      }
    } finally { flushing = false; }
  }

  // Bests the player set before the game had a leaderboard: { board: value }.
  // Call it each time the game loads. Each browser sends them once.
  function addPast(game, bests) {
    const done = load(PAST, []);
    if (!ready || done.includes(game)) return;
    const past = Object.entries(bests)
      .map(([board, value]) => ({ game, board, value: Math.round(value) }))
      .filter((s) => s.value > 0);
    store(PAST, [...done, game]);
    if (!load(PAST, []).includes(game)) return;  // storage is blocked, so this would repeat on every visit
    store(QUEUE, [...load(QUEUE, []), ...past]);
    flush();
  }

  // Resolves to [{ rank, name, value, is_me }], or null if it could not load.
  async function top(game, board = 'main', limit = 10) {
    if (!ready) return null;
    try {
      const auth = load(SESSION) ? await token().catch(() => null) : null;
      return await rpc('top_scores', { p_game: game, p_board: board, p_limit: limit }, auth);
    } catch { return null; }
  }

  // Resolves to [{ game, board, label, unit, lowest_wins }], or null if it could not load.
  let boardList;
  async function boards() {
    if (!ready) return null;
    try {
      boardList ||= await request('/rest/v1/boards?select=game,board,label,unit,lowest_wins&order=game,position');
      return boardList;
    } catch { return null; }
  }

  function format(value, unit) {
    if (unit !== 'time') return Number(value).toLocaleString();
    const ms = Number(value);
    const seconds = String(Math.floor(ms / 1000) % 60).padStart(2, '0');
    return `${Math.floor(ms / 60000)}:${seconds}.${String(ms % 1000).padStart(3, '0')}`;
  }

  // ---- The leaderboard shown over a game ----

  const CSS = `
    dialog{box-sizing:border-box;width:min(420px,calc(100vw - 32px));max-height:calc(100dvh - 32px);overflow:auto;padding:22px;border:3px solid #fff;border-radius:16px;outline:3px solid #0a6644;background:#0a6644;color:#fff;font:17px/1.4 system-ui,sans-serif}
    dialog::backdrop{background:#0009}
    [hidden]{display:none!important}
    h2{margin:0 0 12px;font-size:26px;line-height:1.1}
    ol{list-style:none;margin:0;padding:0}
    li{display:grid;grid-template-columns:2.2em 1fr auto;gap:8px;padding:7px 10px;border-radius:8px}
    li span:nth-child(2){overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    li span:last-child{font-variant-numeric:tabular-nums;font-weight:700}
    .me{background:#ffc52e;color:#1d1a16}
    form{display:flex;flex-wrap:wrap;gap:8px;margin-top:16px}label{flex:1 0 100%}
    select{width:100%;margin-bottom:10px;background:#fff;color:#1d1a16}
    input,select,button{box-sizing:border-box;min-height:44px;border:0;border-radius:8px;padding:0 14px;font:inherit}
    input{flex:1;min-width:0;background:#fff;color:#1d1a16}button{background:#ffc52e;color:#1d1a16;font-weight:700;cursor:pointer}
    .close{width:100%;margin-top:12px;background:#fff}
    :focus-visible{outline:3px solid #1d1a16;outline-offset:2px}p{margin:8px 0 0}`;

  function rows(list, scores, unit) {
    list.replaceChildren(...scores.map((s) => {
      const li = document.createElement('li');
      if (s.is_me) li.className = 'me';
      li.append(...[s.rank, s.name, format(s.value, unit)].map((text) => {
        const span = document.createElement('span');
        span.textContent = text;
        return span;
      }));
      return li;
    }));
  }

  async function open(game, board = 'main') {
    const host = document.createElement('div');
    const root = host.attachShadow({ mode: 'open' });
    root.innerHTML = `<style>${CSS}</style><dialog aria-labelledby="t"><h2 id="t">Leaderboard</h2>
      <select aria-label="Board" hidden></select><ol></ol><p class="status" role="status">Loading…</p>
      <form hidden><label for="n">Your name on the board</label><input id="n" minlength="2" maxlength="16" required autocomplete="nickname"><button>Save</button></form>
      <button class="close" type="button">Close</button></dialog>`;
    const $ = (q) => root.querySelector(q);
    // Typing a name must not steer the car behind the dialog.
    for (const type of ['keydown', 'keyup', 'keypress']) host.addEventListener(type, (e) => e.stopPropagation());
    document.body.append(host);
    const dialog = $('dialog');
    dialog.addEventListener('close', () => host.remove());
    $('.close').onclick = () => dialog.close();
    dialog.showModal();
    $('select').onchange = async () => {
      board = $('select').value;
      $('ol').replaceChildren();
      $('.status').textContent = 'Loading…';
      await refresh();
    };

    const refresh = async () => {
      const shown = board;
      const [list, scores] = await Promise.all([boards(), top(game, shown)]);
      if (shown !== board) return;  // another board was picked while this one loaded
      const all = (list || []).filter((b) => b.game === game);
      const info = all.find((b) => b.board === board);
      if (all.length > 1 && !$('option')) {
        $('select').append(...all.map((b) => new Option(b.label, b.board)));
        $('select').value = board;
        $('select').hidden = false;
      } else if (all.length === 1) $('h2').textContent = info?.label ?? 'Leaderboard';
      rows($('ol'), scores || [], info?.unit);
      $('.status').textContent = !scores ? 'The leaderboard is not available right now.' : scores.length ? '' : 'No scores yet. Yours could be first.';
      $('form').hidden = !scores;
    };
    $('input').value = load(NAME, '');
    $('form').onsubmit = async (e) => {
      e.preventDefault();
      const result = await setName($('input').value);
      if (result.ok) await refresh();
      $('.status').textContent = result.ok ? 'Name saved.' : result.reason;
    };
    await refresh();
  }

  window.Scores = { ready, submit, addPast, top, boards, open, setName, format, rows, get name() { return load(NAME, ''); } };
  flush();
})();
