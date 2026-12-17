(() => {
  const API = '';
  const FREE = '__FREE__';
  const POLL_MS = 4000;
  const MIN_FOR_SIZE = { 3: 9, 4: 16, 5: 24 };

  const $ = (sel) => document.querySelector(sel);
  const store = {
    get pw() { return localStorage.getItem('fb_pw') || ''; },
    set pw(v) { v ? localStorage.setItem('fb_pw', v) : localStorage.removeItem('fb_pw'); },
    player(nightId) { return localStorage.getItem(`fb_player_${nightId}`); },
    setPlayer(nightId, id) { id ? localStorage.setItem(`fb_player_${nightId}`, id) : localStorage.removeItem(`fb_player_${nightId}`); },
    get name() { return localStorage.getItem('fb_name') || ''; },
    set name(v) { localStorage.setItem('fb_name', v); },
  };

  let state = null;
  let quotes = [];
  let view = 'play';
  let showSetup = false;
  let setupSize = null;
  let setupMode = 'line';
  let pollTimer = null;
  let lastWins = null;
  let busy = false;
  let pendingMarks = 0;
  let armedPlayer = null;
  let armTimer = null;

  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  async function api(path, opts = {}) {
    const res = await fetch(API + path, {
      method: opts.method || 'GET',
      headers: { 'Content-Type': 'application/json', 'X-Password': opts.password ?? store.pw },
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 && !opts.password) {
      logout();
      throw new Error('Log opnieuw in');
    }
    if (!res.ok) throw new Error(data.error || 'Er ging iets mis');
    return data;
  }

  let toastTimer;
  function toast(msg, isError = false) {
    const el = $('#toast');
    el.textContent = msg;
    el.classList.toggle('is-error', isError);
    el.classList.add('is-on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('is-on'), 2800);
  }

  function celebrate() {
    const el = $('#celebrate');
    el.classList.remove('is-on');
    void el.offsetWidth;
    el.classList.add('is-on');
    setTimeout(() => el.classList.remove('is-on'), 2300);
  }

  function ago(ts) {
    const s = Math.max(0, Math.round((Date.now() - ts) / 1000));
    if (s < 45) return 'zojuist';
    const m = Math.round(s / 60);
    if (m < 60) return `${m} min geleden`;
    const h = Math.round(m / 60);
    return `${h} uur geleden`;
  }

  const dateLabel = (ts) => new Date(ts).toLocaleDateString('nl-NL', { weekday: 'short', day: 'numeric', month: 'short' });

  /* Login */

  function showLogin() {
    stopPolling();
    $('#app').hidden = true;
    $('#login').hidden = false;
    $('#pw').value = '';
    setTimeout(() => $('#pw').focus(), 50);
  }

  function logout() {
    store.pw = '';
    state = null;
    showLogin();
  }

  $('#login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const pw = $('#pw').value;
    $('#login-error').textContent = '';
    try {
      await api('/api/login', { method: 'POST', body: { password: pw }, password: pw });
      store.pw = pw;
      enterApp();
    } catch (err) {
      $('#login-error').textContent = err.message;
      $('#pw').select();
    }
  });

  $('#logout').addEventListener('click', logout);

  function enterApp() {
    $('#login').hidden = true;
    $('#app').hidden = false;
    switchView(view);
    refreshQuotes();
  }

  /* Tabs */

  function switchView(next) {
    view = next;
    document.querySelectorAll('.tab').forEach((t) => {
      const on = t.dataset.view === next;
      t.classList.toggle('is-active', on);
      t.setAttribute('aria-selected', on);
    });
    $('#view-play').hidden = next !== 'play';
    $('#view-quotes').hidden = next !== 'quotes';
    $('#view-players').hidden = next !== 'players';
    if (next === 'quotes') {
      stopPolling();
      refreshQuotes();
    } else {
      refreshState();
      startPolling();
    }
  }

  document.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => switchView(t.dataset.view)));

  /* Polling */

  function startPolling() {
    stopPolling();
    pollTimer = setInterval(() => {
      if (!document.hidden && !busy) refreshState();
    }, POLL_MS);
  }
  function stopPolling() {
    clearInterval(pollTimer);
    pollTimer = null;
  }
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && view !== 'quotes' && !$('#app').hidden) refreshState();
  });

  async function refreshState() {
    const nightId = state?.night?.id;
    const playerId = nightId ? store.player(nightId) : null;
    try {
      const data = await api('/api/state' + (playerId ? `?player=${encodeURIComponent(playerId)}` : ''));
      // A stored player id from this night that we didn't ask for yet: fetch again with it.
      if (data.night && !playerId && store.player(data.night.id)) {
        state = data;
        return refreshState();
      }
      if (pendingMarks) return;
      setState(data);
    } catch (err) {
      if (store.pw) toast(err.message, true);
    }
  }

  function setState(data) {
    const prevNight = state?.night?.id;
    state = data;
    if (data.night && data.night.id !== prevNight) lastWins = null;
    if (data.me) {
      const wins = winsOf(data.me);
      if (lastWins !== null && wins > lastWins) celebrate();
      lastWins = wins;
    }
    if (data.night && store.player(data.night.id) && !data.me) store.setPlayer(data.night.id, null);
    if (typeof data.quoteCount === 'number') $('#quote-count').textContent = data.quoteCount;
    renderPlay();
  }

  /* Play view */

  const isFull = () => state?.night?.mode === 'full';
  // What counts as a bingo this night: completed lines, or 1 once the whole card is done.
  const winsOf = (p) => (isFull() ? p.full : p.lines);
  const MODE_LABEL = { line: 'Rij', full: 'Volle kaart' };

  function renderPlay() {
    if (!state) return;
    const { night, me } = state;

    $('#me-chip').hidden = !me;
    if (me) $('#me-chip').innerHTML = `<span class="avatar">${esc(me.name[0])}</span>${esc(me.name)}`;
    $('#night-label').textContent = night ? `${dateLabel(night.created_at)} · ${night.size}×${night.size} · ${MODE_LABEL[night.mode] || 'Rij'}` : '';
    $('#new-night').hidden = !night || showSetup;

    const area = $('#card-area');
    if (!night || showSetup) swap(area, setupHtml());
    else if (!me) swap(area, joinHtml());
    else swap(area, cardHtml(me, night.size));

    renderLeaderboard();
    renderFeed();
    renderPlayers();
  }

  // Re-render only on change, and keep typed text and focus, since the poll redraws every few seconds.
  function swap(el, html) {
    if (el._html === html) return;
    const active = el.contains(document.activeElement) ? document.activeElement : null;
    const cell = active?.dataset.cell;
    const inputs = [...el.querySelectorAll('input[name]')].map((i) => [i.name, i.value, i === active, i.selectionStart]);
    el.innerHTML = html;
    el._html = html;
    fitCells(el);
    for (const [name, value, focused, pos] of inputs) {
      const input = el.querySelector(`input[name="${name}"]`);
      if (!input) continue;
      input.value = value;
      if (focused) {
        input.focus();
        input.setSelectionRange(pos, pos);
      }
    }
    if (cell !== undefined) el.querySelector(`[data-cell="${cell}"]`)?.focus({ preventScroll: true });
  }

  const MIN_CELL_PX = 8;
  // Shrink each square's text until it fits; at the smallest readable size, cut it off with an ellipsis.
  function fitCells(root = document) {
    for (const span of root.querySelectorAll('.cell-text')) {
      const cell = span.parentElement;
      const full = span.dataset.full;
      span.textContent = full;
      cell.style.fontSize = '';
      const cs = getComputedStyle(cell);
      const room = cell.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
      const fits = () => span.offsetHeight <= room && span.scrollWidth <= span.offsetWidth + 1;
      let size = parseFloat(cs.fontSize);
      while (!fits() && size > MIN_CELL_PX) {
        size = Math.max(MIN_CELL_PX, size - 0.5);
        cell.style.fontSize = size + 'px';
      }
      if (fits()) continue;
      const words = full.split(' ');
      while (words.length > 1 && !fits()) {
        words.pop();
        span.textContent = words.join(' ').replace(/[,.;:!?-]+$/, '') + '…';
      }
    }
  }
  let fitTimer;
  window.addEventListener('resize', () => {
    clearTimeout(fitTimer);
    fitTimer = setTimeout(() => fitCells(), 150);
  });
  document.fonts?.ready.then(() => fitCells());

  function setupHtml() {
    const count = state.quoteCount;
    const fits = [3, 4, 5].filter((s) => count >= MIN_FOR_SIZE[s]);
    if (!fits.includes(setupSize)) setupSize = fits[fits.length - 1] ?? null;
    const sizes = [3, 4, 5]
      .map((s) => `<button class="size ${s === setupSize ? 'is-active' : ''}" data-size="${s}" ${fits.includes(s) ? '' : 'disabled'}>
          <b>${s}×${s}</b><span>${MIN_FOR_SIZE[s]}+ uitspraken</span></button>`)
      .join('');
    const modes = [
      ['line', 'Rij', 'Een volle rij, kolom of diagonaal'],
      ['full', 'Volle kaart', 'Alle vakjes afgestreept'],
    ]
      .map(([m, label, sub]) => `<button class="size ${m === setupMode ? 'is-active' : ''}" data-mode="${m}"><b class="size-word">${label}</b><span>${sub}</span></button>`)
      .join('');
    return `<div class="setup">
      <h2 class="setup-title">${state.night ? 'Nieuwe avond' : 'Aftrap'}</h2>
      <p class="muted">${
        fits.length
          ? `Kies het formaat en wanneer het bingo is. Iedereen krijgt een eigen, willekeurige kaart uit de ${count} uitspraken.${state.night ? ' De huidige avond wordt afgesloten.' : ''}`
          : `Er zijn nog maar ${count} uitspraken. Voeg er minstens 9 toe bij <a href="#" data-go="quotes" style="color:var(--accent)">Uitspraken</a> om te beginnen.`
      }</p>
      <p class="field-label">Kaartformaat</p>
      <div class="sizes">${sizes}</div>
      <p class="field-label">Bingo bij</p>
      <div class="sizes modes">${modes}</div>
      <button class="btn btn-primary btn-wide" data-action="start" ${setupSize ? '' : 'disabled'}>Avond starten</button>
      ${state.night ? '<div class="card-actions"><button class="link-btn" data-action="cancel-setup">Annuleren</button></div>' : ''}
    </div>`;
  }

  function joinHtml() {
    const names = state.players.map((p) => `<button class="chip" data-join="${esc(p.name)}">${esc(p.name)}</button>`).join('');
    return `<div class="setup">
      <h2 class="setup-title">Doe mee</h2>
      <p class="muted">Vul je naam in en je krijgt je eigen kaart voor vanavond. Dezelfde naam geeft altijd dezelfde kaart terug.</p>
      <form class="join-form" data-form="join">
        <input class="input" name="name" maxlength="24" placeholder="Je naam" autocomplete="nickname" value="${esc(store.name)}" required>
        <button class="btn btn-primary" type="submit">Kaart ophalen</button>
      </form>
      ${names ? `<p class="field-label" style="margin:22px 0 0">Al op de kaart? Kies je naam</p><div class="chips">${names}</div>` : ''}
    </div>`;
  }

  function cardHtml(me, size) {
    const win = new Set(me.winningCells);
    const cells = me.card
      .map((text, i) => {
        if (text === FREE) return `<div class="cell is-free is-marked ${win.has(i) ? 'is-win' : ''}">Free</div>`;
        const cls = ['cell', me.marks[i] && 'is-marked', win.has(i) && 'is-win', text.length > 42 && 'is-long'].filter(Boolean).join(' ');
        return `<button class="${cls}" data-cell="${i}" aria-pressed="${me.marks[i]}" lang="nl" title="${esc(text)}"><span class="cell-text" data-full="${esc(text)}">${esc(text)}</span></button>`;
      })
      .join('');
    const lineWord = me.lines === 1 ? 'Lijn' : 'Lijnen';
    const left = me.total - me.marked;
    const second = isFull()
      ? `<div class="stat ${left ? '' : 'is-hot'}"><b>${left}</b><span>Te gaan</span></div>`
      : `<div class="stat ${me.lines ? 'is-hot' : ''}"><b>${me.lines}</b><span>${lineWord}</span></div>`;
    const goal = isFull() ? 'Bingo bij een volle kaart' : 'Bingo bij een volle rij, kolom of diagonaal';
    return `<div class="card-head">
        <div>
          <div class="card-name">${esc(me.name)}</div>
          <div class="card-sub muted small">Tik een vakje aan zodra het gebeurt · ${goal}</div>
        </div>
        <div class="stats">
          <div class="stat"><b>${me.marked}<span style="font-size:15px">/${me.total}</span></b><span>Vakjes</span></div>
          ${second}
        </div>
      </div>
      <div class="card"><div class="grid s${size}" role="group" aria-label="Bingokaart">${cells}</div></div>
      <div class="card-actions"><button class="link-btn" data-action="switch-player">Niet ${esc(me.name)}? Wissel van speler</button></div>`;
  }

  function renderLeaderboard() {
    const list = $('#leaderboard');
    const players = state?.players || [];
    if (!state?.night) {
      list.innerHTML = '<li class="empty">Nog geen avond gestart.</li>';
      return;
    }
    if (!players.length) {
      list.innerHTML = '<li class="empty">Nog niemand heeft een kaart opgehaald.</li>';
      return;
    }
    const myName = state.me?.name;
    list.innerHTML = players
      .map((p, i) => {
        const pct = p.total ? Math.round((p.marked / p.total) * 100) : 0;
        const badge = p.full ? '<span class="badge badge-gold">Volle kaart</span>' : !isFull() && p.lines ? `<span class="badge">Bingo${p.lines > 1 ? ` ×${p.lines}` : ''}</span>` : '';
        return `<li class="row ${p.name === myName ? 'is-me' : ''}">
          <span class="pos ${p.marked ? 'has-score' : ''}">${i + 1}</span>
          <div class="row-name"><strong><span style="overflow:hidden;text-overflow:ellipsis">${esc(p.name)}</span>${badge}</strong><div class="bar"><i style="width:${pct}%"></i></div></div>
          <div class="row-score">${p.marked}<small>/${p.total}</small></div>
        </li>`;
      })
      .join('');
  }

  /* Players view */

  function renderPlayers() {
    const players = state?.players || [];
    $('#player-count').textContent = state?.night ? players.length : '';
    $('#players-night').textContent = state?.night ? `${dateLabel(state.night.created_at)} · ${state.night.size}×${state.night.size}` : '';
    const myName = state?.me?.name;
    const empty = !state?.night ? 'Nog geen avond gestart.' : 'Nog niemand heeft een kaart opgehaald.';
    const sorted = [...players].sort((a, b) => a.name.localeCompare(b.name, 'nl'));
    $('#player-list').innerHTML = sorted.length
      ? sorted
          .map((p) => {
            const armed = armedPlayer === p.id;
            return `<li class="quote">
              <span><strong class="player-name">${esc(p.name)}</strong>${p.name === myName ? ' <span class="badge">Jij</span>' : ''}
                <span class="muted small">· ${p.marked}/${p.total} vakjes</span></span>
              <button class="del ${armed ? 'is-armed' : ''}" data-remove="${esc(p.id)}">${armed ? 'Zeker?' : 'Verwijderen'}</button>
            </li>`;
          })
          .join('')
      : `<li class="empty">${empty}</li>`;
  }

  // Removing a player needs a second click within 3 seconds; the armed state survives the poll redraw.
  $('#player-list').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-remove]');
    if (!btn) return;
    const id = btn.dataset.remove;
    clearTimeout(armTimer);
    if (armedPlayer !== id) {
      armedPlayer = id;
      armTimer = setTimeout(() => { armedPlayer = null; renderPlayers(); }, 3000);
      return renderPlayers();
    }
    armedPlayer = null;
    const mine = state.night ? store.player(state.night.id) : null;
    try {
      const data = await api(`/api/players/${encodeURIComponent(id)}` + (mine ? `?player=${encodeURIComponent(mine)}` : ''), { method: 'DELETE' });
      setState(data);
      toast('Speler verwijderd');
    } catch (err) {
      toast(err.message, true);
      renderPlayers();
    }
  });

  function renderFeed() {
    const feed = state?.feed || [];
    $('#feed').innerHTML = feed.length
      ? feed.map((f) => `<li><b>${esc(f.name)}</b><time>${ago(f.at)}</time><q>${esc(f.text)}</q></li>`).join('')
      : '<li class="empty">Nog niets afgestreept.</li>';
  }

  $('#card-area').addEventListener('click', async (e) => {
    const go = e.target.closest('[data-go]');
    if (go) {
      e.preventDefault();
      return switchView(go.dataset.go);
    }

    const mode = e.target.closest('[data-mode]');
    if (mode) {
      setupMode = mode.dataset.mode;
      return renderPlay();
    }

    const size = e.target.closest('[data-size]');
    if (size) {
      setupSize = Number(size.dataset.size);
      return renderPlay();
    }

    const action = e.target.closest('[data-action]')?.dataset.action;
    if (action === 'start') return startNight();
    if (action === 'cancel-setup') {
      showSetup = false;
      return renderPlay();
    }
    if (action === 'switch-player') {
      store.setPlayer(state.night.id, null);
      state.me = null;
      lastWins = null;
      return renderPlay();
    }

    const join = e.target.closest('[data-join]');
    if (join) return joinAs(join.dataset.join);

    const cell = e.target.closest('[data-cell]');
    if (cell) return toggleCell(Number(cell.dataset.cell));
  });

  $('#card-area').addEventListener('submit', (e) => {
    if (e.target.dataset.form !== 'join') return;
    e.preventDefault();
    joinAs(new FormData(e.target).get('name'));
  });

  // Arrow keys move between cells.
  $('#card-area').addEventListener('keydown', (e) => {
    const cell = e.target.closest('.cell');
    if (!cell || !state?.night) return;
    const n = state.night.size;
    const delta = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -n, ArrowDown: n }[e.key];
    if (!delta) return;
    e.preventDefault();
    const cells = [...document.querySelectorAll('#card-area .cell')];
    const i = cells.indexOf(cell);
    let j = i + delta;
    if (Math.abs(delta) === 1 && Math.floor(j / n) !== Math.floor(i / n)) return;
    while (cells[j] && cells[j].tagName !== 'BUTTON') j += delta;
    cells[j]?.focus();
  });

  $('#new-night').addEventListener('click', () => {
    showSetup = true;
    setupSize = state?.night?.size ?? null;
    setupMode = state?.night?.mode || 'line';
    renderPlay();
    $('#card-area').scrollIntoView({ behavior: 'smooth', block: 'start' });
  });

  async function startNight() {
    if (!setupSize || busy) return;
    busy = true;
    try {
      const data = await api('/api/night', { method: 'POST', body: { size: setupSize, mode: setupMode } });
      showSetup = false;
      setState(data);
      toast('Aftrap! Vul je naam in voor je kaart.');
    } catch (err) {
      toast(err.message, true);
    } finally {
      busy = false;
    }
  }

  async function joinAs(name) {
    name = String(name || '').trim();
    if (!name || busy) return;
    busy = true;
    try {
      const data = await api('/api/join', { method: 'POST', body: { name } });
      store.name = data.me.name;
      store.setPlayer(data.night.id, data.me.id);
      setState(data);
    } catch (err) {
      toast(err.message, true);
    } finally {
      busy = false;
    }
  }

  // Taps apply at once; only the reply to the last pending tap is drawn, so quick taps never flicker back.
  async function toggleCell(i) {
    const me = state?.me;
    if (!me) return;
    const marked = !me.marks[i];
    me.marks[i] = marked;
    renderPlay();
    pendingMarks++;
    busy = true;
    let data = null;
    try {
      data = await api(`/api/players/${encodeURIComponent(me.id)}/mark`, { method: 'POST', body: { index: i, marked } });
    } catch (err) {
      toast(err.message, true);
    }
    if (--pendingMarks === 0) {
      busy = false;
      if (data) setState(data);
      else refreshState();
    }
  }

  /* Quotes view */

  async function refreshQuotes() {
    try {
      const data = await api('/api/quotes');
      quotes = data.quotes;
      $('#quote-count').textContent = quotes.length;
      renderQuotes();
    } catch (err) {
      if (store.pw) toast(err.message, true);
    }
  }

  function renderQuotes() {
    const q = $('#quote-search').value.trim().toLowerCase();
    const shown = q ? quotes.filter((x) => x.text.toLowerCase().includes(q)) : quotes;
    $('#quote-list').innerHTML = shown.length
      ? shown.map((x) => `<li class="quote"><span>${esc(x.text)}</span><button class="del" data-del="${x.id}">Verwijderen</button></li>`).join('')
      : `<li class="empty">${q ? 'Niets gevonden.' : 'Nog geen uitspraken. Zet de eerste erin!'}</li>`;
  }

  $('#quote-search').addEventListener('input', renderQuotes);

  $('#quote-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      $('#quote-form').requestSubmit();
    }
  });

  $('#quote-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const texts = $('#quote-input').value.split('\n').map((s) => s.trim()).filter(Boolean);
    if (!texts.length) return;
    try {
      const { added, skipped } = await api('/api/quotes', { method: 'POST', body: { texts } });
      $('#quote-input').value = '';
      const parts = [];
      if (added) parts.push(`${added} toegevoegd`);
      if (skipped) parts.push(`${skipped} stond${skipped === 1 ? '' : 'en'} er al in`);
      toast(parts.join(', '));
      refreshQuotes();
    } catch (err) {
      toast(err.message, true);
    }
  });

  // Delete needs a second click within 3 seconds.
  $('#quote-list').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-del]');
    if (!btn) return;
    if (!btn.classList.contains('is-armed')) {
      document.querySelectorAll('.del.is-armed').forEach((b) => { b.classList.remove('is-armed'); b.textContent = 'Verwijderen'; });
      btn.classList.add('is-armed');
      btn.textContent = 'Zeker?';
      setTimeout(() => { btn.classList.remove('is-armed'); btn.textContent = 'Verwijderen'; }, 3000);
      return;
    }
    try {
      await api(`/api/quotes/${btn.dataset.del}`, { method: 'DELETE' });
      quotes = quotes.filter((x) => String(x.id) !== btn.dataset.del);
      $('#quote-count').textContent = quotes.length;
      renderQuotes();
    } catch (err) {
      toast(err.message, true);
    }
  });

  /* Boot */

  if (store.pw) {
    api('/api/login', { method: 'POST', body: { password: store.pw }, password: store.pw })
      .then(enterApp)
      .catch(showLogin);
  } else {
    showLogin();
  }
})();
