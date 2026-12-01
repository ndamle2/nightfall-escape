/* Nightfall Run (escape rules) — game controller: turn flow, hot-seat privacy, panel UI, save/resume. */
(function () {
  'use strict';
  const E = window.Engine;
  // Every map registers itself in window.MAPS; the first one loaded is the default.
  const MAPS = window.MAPS || {};
  const MAP_KEYS = Object.keys(MAPS);
  let MAP = null;
  let MAP_KEY = null;
  let ADJ = null;
  // separate from the classic game's keys, so the two never load each other's saves
  const SAVE_KEY = 'nightfall-escape:save:v1';
  const PREF_KEY = 'nightfall-escape:prefs:v1';

  const PLAY_MODES = {
    hotseat: 'Pass and play: everyone at this computer',
    'human-fugitive': 'Play the fugitive against computer detectives',
    'human-detectives': 'Play the detectives against a computer fugitive',
  };
  let botCtx = null; // js/bots.js context for the current map
  let botRun = 0; // bumped to cancel a bot turn in progress
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const BOT_STEP_MS = 450; // minimum time each bot move stays on screen

  // bright enough to read on the night map
  const DET_PRESETS = [
    { name: 'Blue', color: '#3d86f2' },
    { name: 'Orange', color: '#f08a2c' },
    { name: 'Violet', color: '#9a72ee' },
    { name: 'Brown', color: '#b47c48' }, // no line, ticket or station uses brown
    { name: 'Rose', color: '#e2629f' },
  ];
  const FUG_COLOR = '#10131b'; // the fugitive is a shadow, ringed in pale light
  const FUG_RING = '#efe9dd';
  const FUG_HL = '#e9b13f';
  const BLOCK_COLOR = '#ff6b5e'; // roadblock options
  const TICKETS = {
    cab: { label: 'Cab', color: 'var(--cab)' },
    tram: { label: 'Tram', color: 'var(--tram)' },
    metro: { label: 'Metro', color: 'var(--metro)' },
    secret: { label: 'Secret', color: 'var(--secret)' },
    double: { label: 'Double', color: 'var(--double)' },
    trail: { label: 'False trail', color: 'var(--fugitive-ring)' },
    block: { label: 'Roadblock', color: 'var(--block)' },
  };

  const LINE_COLORS = { cab: '#e9b13f', tram: '#2fbf80', metro: '#ec5a4e', ferry: '#4d97ec' };
  const pairKey = (a, b) => (a < b ? `${a}-${b}` : `${b}-${a}`);
  let EDGES_BY_PAIR = new Map();
  /** For hover previews: which concrete lines could carry each legal move. */
  function legalRoutes(from, moves) {
    const out = new Map();
    for (const m of moves) {
      const types = new Set(m.tickets.includes('secret') ? E.TRANSPORTS : m.tickets);
      const list = (EDGES_BY_PAIR.get(pairKey(from, m.to)) || [])
        .filter((e) => types.has(e.type))
        .map((edge) => ({ edge, from, color: LINE_COLORS[edge.type] }));
      out.set(m.to, list);
    }
    return out;
  }

  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

  let board = null;

  /** Switches the city shown on the board (and used for new games). */
  function useMap(key) {
    if (!MAPS[key]) key = MAP_KEYS[0];
    if (key === MAP_KEY) return;
    MAP_KEY = key;
    MAP = MAPS[key];
    ADJ = E.buildAdjacency(MAP);
    EDGES_BY_PAIR = new Map();
    for (const e of MAP.edges) {
      const k = pairKey(e.a, e.b);
      if (!EDGES_BY_PAIR.has(k)) EDGES_BY_PAIR.set(k, []);
      EDGES_BY_PAIR.get(k).push(e);
    }
    botCtx = null; // built on first use
    if (board) board.setMap(MAP);
    else board = new BoardView($('#board'), MAP);
    const sub = document.querySelector('.brand .sub');
    if (sub) sub.textContent = `Get out of ${MAP.name} before dawn`;
  }

  // mode: 'setup' | 'handoff-fugitive' | 'fugitive' | 'handoff-detectives' | 'detectives'
  //       | 'bot-fugitive' | 'bot-detectives' | 'over'
  let game = null;
  let mode = 'setup';
  let turnSnapshot = null; // game state at the start of the fugitive's turn (for undo)
  let trailArmed = false; // the fugitive will lay a false trail with its next step
  let pendingDecoy = null; // {to, ticket}: step chosen, waiting for where the false trail goes
  let seenSearches = 0; // searches already announced
  let seenBlocks = 0; // roadblocks already announced
  let blockArmed = false; // the current (human) detective is picking a station to roadblock
  let prefs = loadPrefs();
  let gameMapKey = null; // the city the current game is played in
  useMap(prefs.mapKey);

  const cfg = () => (game && game.cfg) || E.DEFAULTS;

  // ---------- persistence ----------
  function loadPrefs() {
    try {
      return { showPossible: false, lighting: true, ...(JSON.parse(localStorage.getItem(PREF_KEY)) || {}) };
    } catch (e) {
      return { showPossible: false, lighting: true };
    }
  }
  function savePrefs() {
    try { localStorage.setItem(PREF_KEY, JSON.stringify(prefs)); } catch (e) { /* ignore */ }
  }
  function save() {
    if (!game) return;
    // Never persist a half-finished fugitive turn: store the start-of-turn snapshot instead.
    const data = mode === 'fugitive'
      ? { game: turnSnapshot, mode: 'handoff-fugitive', mapKey: gameMapKey, mapSeed: MAPS[gameMapKey].seed }
      : { game, mode, mapKey: gameMapKey, mapSeed: MAPS[gameMapKey].seed };
    try { localStorage.setItem(SAVE_KEY, JSON.stringify(data)); } catch (e) { /* ignore */ }
  }
  function loadSave() {
    try {
      const d = JSON.parse(localStorage.getItem(SAVE_KEY));
      // a save from a map that has since been regenerated would put pieces on unrelated stations
      const m = d && MAPS[d.mapKey];
      return d && d.game && d.game.version === 2 && m && d.mapSeed === m.seed ? d : null;
    } catch (e) {
      return null;
    }
  }
  function clearSave() {
    try { localStorage.removeItem(SAVE_KEY); } catch (e) { /* ignore */ }
  }

  // ---------- game records ----------
  // Every finished game goes to tools/serve.py, which appends it to records/games.csv. Records
  // that can't be sent (no server, page opened from a file) wait in the browser and are sent
  // with the next one.
  const QUEUE_KEY = 'nightfall-escape:unsent-records:v1';
  const readQueue = () => { try { return JSON.parse(localStorage.getItem(QUEUE_KEY)) || []; } catch (e) { return []; } };
  const writeQueue = (q) => { try { localStorage.setItem(QUEUE_KEY, JSON.stringify(q)); } catch (e) { /* ignore */ } };

  function buildRecord(g) {
    const pm = (g.meta && g.meta.mode) || 'hotseat';
    const how = g.winner === 'fugitive' ? 'escaped' : /caught/.test(g.reason) ? 'caught' : /Dawn/.test(g.reason) ? 'dawn' : 'cornered';
    const isDecoy = (s) => g.fugitive.decoys.some((d) => d.at === s.at && d.round === s.found);
    const found = g.searches.filter((s) => s.found !== null);
    return {
      id: g.meta.id,
      finished_at: new Date().toISOString(),
      started_at: g.meta.created,
      city: MAPS[gameMapKey].name,
      play_mode: pm,
      fugitive_player: pm === 'human-detectives' ? 'computer' : 'human',
      detective_player: pm === 'human-fugitive' ? 'computer' : 'human',
      detectives: g.detectives.length,
      winner: g.winner,
      how,
      reason: g.reason,
      moves: g.round,
      contacts_met: g.met.length,
      contacts_needed: g.cfg.needed,
      false_trails_laid: g.fugitive.decoys.length,
      false_trails_found: found.filter(isDecoy).length,
      footprints_found: found.filter((s) => !isDecoy(s)).length,
      doubtful_footprints_found: found.filter((s) => !isDecoy(s) && E.doubtful(g, s.found)).length,
      searches: g.searches.length,
      roadblocks: (g.blocks || []).length,
      route_moves: g.fugitive.route ?? '',
      double_moves: g.log.filter((e) => e.double).length / 2,
      secret_tickets: g.log.filter((e) => e.ticket === 'secret').length,
      shading_on: !!g.meta.shading,
      fugitive_name: g.fugitive.name,
      detective_names: g.detectives.map((d) => d.name).join('; '),
      rules: g.cfg,
      game_json: {
        mapKey: gameMapKey, mapSeed: MAPS[gameMapKey].seed, cfg: g.cfg, sites: g.sites, exits: g.exits,
        fugitive: { start: g.fugitive.start, end: g.fugitive.pos, contacts: g.fugitive.contacts, decoys: g.fugitive.decoys, tickets: g.fugitive.tickets },
        detectives: g.detectives.map((d) => ({ name: d.name, start: d.start, end: d.pos, tickets: d.tickets })),
        log: g.log, met: g.met, searches: g.searches, blocks: g.blocks || [], history: g.history, events: g.events,
      },
    };
  }

  async function sendRecords() {
    const q = readQueue();
    while (q.length) {
      try {
        const r = await fetch('api/record', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(q[0]) });
        if (!r.ok) break;
      } catch (e) { break; }
      q.shift();
      writeQueue(q);
    }
    return q.length;
  }

  /** Records a finished game once (a resumed or re-shown ending doesn't record it again). */
  // Records are only kept on this computer: when the game runs from tools/serve.py (localhost)
  // or from the file itself. On a website (GitHub Pages) there is no server to take them, so
  // nothing is recorded and players see no warning.
  const RECORDS_ON = location.protocol === 'file:' || ['localhost', '127.0.0.1', '[::1]', '::1'].includes(location.hostname);

  function recordGame(g) {
    if (!RECORDS_ON) return;
    if (!g.meta) g.meta = { mode: 'hotseat' };
    if (g.meta.recorded) return;
    g.meta.recorded = true;
    if (!g.meta.id) g.meta.id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`; // saves from before records
    save();
    writeQueue([...readQueue(), buildRecord(g)]);
    sendRecords().then((left) => {
      if (left) toast(`Couldn't reach the game server, so this game's record is waiting in the browser (${left} unsent). Run python3 tools/serve.py.`, 6000);
    });
  }

  // ---------- who plays what ----------
  const playMode = () => (game && game.meta && game.meta.mode) || 'hotseat';
  const humanIs = (side) => playMode() === `human-${side}`;
  const vsBot = () => playMode() !== 'hotseat';

  /** Appends an action to the game's history (kept inside the state, so undo and saves
   * carry it; the board uses it to animate each piece's last move). */
  function record(action, by) {
    if (!game.history) game.history = [];
    game.history.push({ ...action, by });
  }

  // ---------- computer players ----------
  /** The bot's next actions: the fugitive's whole turn, or the current detective's move. */
  function botActions() {
    if (!botCtx) botCtx = Bots.context(MAP, ADJ);
    return game.phase === 'fugitive'
      ? Bots.fugitiveTurn(game, botCtx).map((a) => ({ side: 'F', ...a }))
      : [{ side: 'D', i: game.current, ...Bots.detectiveMove(game, botCtx) }];
  }

  function applyBotAction(act) {
    if (act.type === 'double') E.useDouble(game);
    else if (act.side === 'F') E.moveFugitive(game, ADJ, act.to, act.ticket, act.decoy ?? null);
    else if (act.type === 'block') E.placeRoadblock(game, ADJ, act.at);
    else E.moveDetective(game, ADJ, act.to, act.ticket);
    record(act, 'bot');
  }

  async function runBotTurn() {
    const run = ++botRun;
    const g = game;
    const alive = () => run === botRun && game === g && !game.winner;
    const side = game.phase === 'fugitive' ? 'fugitive' : 'detectives';
    // let the page draw "thinking…" before the search blocks it
    await sleep(60);
    while (alive() && (side === 'fugitive' ? game.phase === 'fugitive' : game.phase === 'detectives')) {
      const t0 = Date.now();
      try {
        for (const a of botActions()) applyBotAction(a);
      } catch (e) {
        toast(`The computer ${side} could not move: ${e.message}`, 6000);
        return;
      }
      if (side === 'detectives') {
        render();
        announceSearches();
        announceBlocks();
        // each move stays on screen a moment, and at least until the piece has arrived
        const wait = Math.max(BOT_STEP_MS - (Date.now() - t0), board.busyMs() + 150);
        if (wait > 0) await sleep(wait);
      }
    }
    if (run !== botRun || game !== g) return; // cancelled (new game, resume, …)
    if (game.winner) return enterMode('over');
    if (side === 'fugitive') {
      enterMode('detectives');
      announceFugitiveTurn();
    } else beginFugitiveTurn();
  }

  // ---------- modal helpers ----------
  function openModal(html, { opaque = false } = {}) {
    $('#modal').innerHTML = html;
    $('#overlay').classList.toggle('opaque', opaque);
    $('#overlay').classList.remove('hidden');
  }
  function closeModal() {
    $('#overlay').classList.add('hidden');
  }

  let toastTimer = null;
  function toast(text, ms = 3500) {
    const t = $('#toast');
    t.textContent = text;
    t.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.add('hidden'), ms);
  }

  // ---------- setup ----------
  function showSetup() {
    botRun++;
    if (!game) { board.clearFx(); clearDispatch(); }
    mode = 'setup';
    closePicker();
    // every new game starts in a random city (the list still lets you pick)
    useMap(MAP_KEYS[Math.floor(Math.random() * MAP_KEYS.length)]);
    if (game) clearBoard();
    const saved = loadSave();
    const resumable = saved && saved.game.phase !== 'over';
    const c = E.DEFAULTS;
    openModal(`
      <h2>Nightfall Run</h2>
      <p>One player is the <b>Fugitive</b>, loose in <span id="city-name">${esc(MAP.name)}</span>. Before dawn they must
      meet <b>${c.needed} secret contacts</b> and slip out through one of the city's <b>exits</b>. Everyone else plays the
      <b>Detectives</b>, following the fugitive's footprints and guarding the places it needs to go.</p>
      <div class="form-grid">
        <label for="map-pick">City</label>
        <select id="map-pick">
          ${MAP_KEYS.map((k) => `<option value="${k}" ${k === MAP_KEY ? 'selected' : ''}>${esc(MAPS[k].name)}</option>`).join('')}
        </select>
        <span></span><span class="fineprint"><span id="city-blurb">${esc(MAP.blurb || '')}</span></span>
        <label for="play-mode">Players</label>
        <select id="play-mode">
          ${Object.entries(PLAY_MODES).map(([k, label]) => `<option value="${k}" ${k === (prefs.playMode || 'hotseat') ? 'selected' : ''}>${esc(label)}</option>`).join('')}
        </select>
        <label for="f-name">Fugitive</label>
        <input type="text" id="f-name" value="The Fugitive" maxlength="20">
        <label for="n-det">Detectives</label>
        <select id="n-det">
          ${[2, 3, 4, 5].map((n) => `<option value="${n}" ${n === 4 ? 'selected' : ''}>${n}</option>`).join('')}
        </select>
      </div>
      <div id="det-names" class="form-grid"></div>
      <p class="fineprint">Fewer people than pieces? One person can control several detectives.
      With the computer playing both sides, 4 detectives is about an even game; 3 favours the fugitive and 5 the detectives.</p>
      <div class="row">
        <button class="btn big" id="btn-start">Start game</button>
        ${resumable ? `<button class="btn ghost big" id="btn-resume">Resume saved game in ${esc(MAPS[saved.mapKey].name)} (move ${saved.game.round}/${saved.game.cfg.maxRounds})</button>` : ''}
        ${game ? '<button class="btn ghost big" id="btn-cancel">Cancel</button>' : ''}
      </div>`);
    $('#play-mode').addEventListener('change', () => {
      prefs.playMode = $('#play-mode').value;
      savePrefs();
    });
    const renderNames = () => {
      const n = Number($('#n-det').value);
      $('#det-names').innerHTML = DET_PRESETS.slice(0, n)
        .map((d, i) => `<label><span class="dot shield" style="background:${d.color}"></span></label>
          <input type="text" id="d-name-${i}" value="Detective ${d.name}" maxlength="20">`)
        .join('');
    };
    $('#n-det').addEventListener('change', renderNames);
    renderNames();
    $('#map-pick').addEventListener('change', () => {
      // preview the city on the board behind the dialog
      useMap($('#map-pick').value);
      prefs.mapKey = MAP_KEY;
      savePrefs();
      $('#city-name').textContent = MAP.name;
      $('#city-blurb').textContent = MAP.blurb || '';
      if (game) clearBoard();
    });
    $('#btn-start').addEventListener('click', () => {
      const n = Number($('#n-det').value);
      const detectives = DET_PRESETS.slice(0, n).map((d, i) => ({
        name: ($(`#d-name-${i}`).value || `Detective ${d.name}`).trim(),
        color: d.color,
      }));
      startGame({ fugitiveName: ($('#f-name').value || 'The Fugitive').trim(), detectives }, $('#play-mode').value);
    });
    if (resumable) $('#btn-resume').addEventListener('click', () => resume(saved));
    if (game) {
      $('#btn-cancel').addEventListener('click', () => {
        closeModal();
        useMap(gameMapKey); // back to the city of the game in progress
        mode = lastModeBeforeSetup || mode;
        enterMode(mode);
      });
    }
  }
  let lastModeBeforeSetup = null;
  let endingShown = null; // the game whose ending has played on the board

  function clearBoard() {
    board.setPieces([]);
    board.setHighlights([], '#000');
    board.setCandidates([]);
    board.setRoute(null, null);
    board.setMarks();
  }

  function startGame(opts, pm = 'hotseat') {
    botRun++;
    board.clearFx();
    clearDispatch();
    gameMapKey = MAP_KEY;
    game = E.createGame(MAP, ADJ, opts);
    game.meta = { mode: pm, created: new Date().toISOString(), id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`, shading: !!prefs.showPossible };
    game.history = [];
    seenSearches = 0;
    seenBlocks = 0;
    turnSnapshot = null;
    board.fit();
    if (game.phase === 'over') return enterMode('over');
    beginFugitiveTurn();
  }

  function resume(saved) {
    botRun++;
    board.clearFx();
    clearDispatch();
    useMap(saved.mapKey);
    gameMapKey = MAP_KEY;
    game = saved.game;
    seenSearches = game.searches.length;
    seenBlocks = (game.blocks || []).length;
    let m = saved.mode === 'fugitive' ? 'handoff-fugitive' : saved.mode;
    if (vsBot() && game.phase !== 'over') {
      // no curtains against the computer: go straight to whoever is to move
      if (game.phase === 'fugitive') m = humanIs('fugitive') ? 'fugitive-turn' : 'bot-fugitive';
      else m = humanIs('detectives') ? 'detectives' : 'bot-detectives';
    }
    if (m === 'fugitive-turn') return beginFugitiveTurn();
    enterMode(m);
  }

  /** The start of the fugitive's turn: a curtain in pass-and-play, the bot, or straight to the human. */
  function beginFugitiveTurn() {
    if (game.winner) return enterMode('over');
    if (playMode() === 'hotseat') return enterMode('handoff-fugitive');
    if (humanIs('detectives')) return enterMode('bot-fugitive');
    turnSnapshot = E.clone(game);
    enterMode('fugitive');
  }

  /** The log entries of the fugitive's last turn (two after a double move). */
  function lastTurnEntries() {
    const last = game.log[game.log.length - 1];
    if (!last) return [];
    return game.log.slice(last.double ? -2 : -1);
  }
  const ticketsDesc = (moves) => moves.map((e) => TICKETS[e.ticket].label).join(' then ') + (moves.length > 1 ? ' (double move)' : '') +
    (moves.some((e) => e.decoy) ? ', and laid a false trail' : '');

  /** After the fugitive's turn: tell the detectives which tickets it used, and any contact met. */
  function announceFugitiveTurn() {
    const moves = lastTurnEntries();
    if (!moves.length) return;
    const seen = moves.filter((e) => e.reveal).pop();
    if (seen) announceReveal(seen, `The fugitive travelled by ${ticketsDesc(moves)}.`);
    else toast(`The fugitive moved: ${ticketsDesc(moves)}.`, 4500);
  }

  /** The nearest district name to a station, or the city's name. */
  function placeName(pos) {
    const m = MAPS[gameMapKey] || MAP;
    const s = m.stations.find((x) => x.id === pos);
    let best = null, bd = 650;
    for (const lb of (m.decor && m.decor.labels) || []) {
      const d = Math.hypot(lb.x - s.x, lb.y - s.y);
      if (d < bd) { bd = d; best = lb.text; }
    }
    return best || m.name;
  }

  /** A contact met: a radio dispatch on the board and a searchlight on the station. */
  function announceReveal(entry, sub, you = false) {
    const k = game.met.findIndex((m) => m.round === entry.round) + 1;
    const need = cfg().needed;
    const open = k >= need;
    const gift = cfg().gift ? ` ${you ? 'You get' : 'They get'} a ${TICKETS[cfg().gift].label.toLowerCase()} move card.` : '';
    dispatch(
      `Dispatch · move ${entry.round}`,
      `${you ? 'You met your' : 'The fugitive met a'} contact at ${entry.pos}, ${placeName(entry.pos)}`,
      `Contact ${k} of ${need}.${gift} ${open ? 'The exits are now open!' : ''} ${sub || ''}`.trim(),
      7000
    );
    setTimeout(() => { if (game) board.revealAt(entry.pos); }, board.busyMs());
  }

  /** Announces footprints found by searches since the last call. */
  function announceSearches() {
    if (!game) return;
    seenSearches = Math.min(seenSearches, game.searches.length);
    const fresh = game.searches.slice(seenSearches).filter((s) => s.found !== null);
    seenSearches = game.searches.length;
    if (!fresh.length) return;
    const s = fresh.reduce((a, b) => (b.found > a.found ? b : a));
    const d = game.detectives[s.by];
    const ago = s.round - s.found;
    const when = s.found === 0 ? 'at the very start' : `on move ${s.found}, ${ago} move${ago === 1 ? '' : 's'} ago`;
    const fake = game.fugitive.decoys.some((x) => x.at === s.at && x.round === s.found);
    if (humanIs('fugitive')) {
      toast(fake ? `${d.name} found your false trail at ${s.at}. They can't tell it's fake.`
        : `${d.name} found your footprints at ${s.at}: you were there ${when}.${E.doubtful(game, s.found) ? ' Your false trail from that move keeps them guessing.' : ''}`, 5000);
    } else if (E.doubtful(game, s.found)) {
      dispatch(`Footprints? · ${d.name}`, `Footprints at ${s.at} from move ${s.found}`,
        `The fugitive laid a false trail on that move, so these may be fake. ${placeName(s.at)}.`, 5000);
    } else {
      dispatch(`Footprints · ${d.name}`, `The fugitive was at ${s.at} ${s.found === 0 ? 'at the start' : `on move ${s.found}`}`,
        `${ago} move${ago === 1 ? '' : 's'} ago, ${placeName(s.at)}.${fresh.length > 1 ? ` (${fresh.length} trails found this turn.)` : ''}`, 5000);
    }
  }

  /** Tells everyone about a new roadblock. */
  function announceBlocks() {
    if (!game || !game.blocks) return;
    seenBlocks = Math.min(seenBlocks, game.blocks.length);
    const fresh = game.blocks.slice(seenBlocks);
    seenBlocks = game.blocks.length;
    const b = fresh[fresh.length - 1];
    if (!b) return;
    const d = game.detectives[b.by];
    const n = b.until - b.round;
    const sub = `The fugitive can't stop there for the next ${n} move${n === 1 ? '' : 's'}. ${placeName(b.at)}.`;
    if (humanIs('fugitive')) toast(`${d.name} set a roadblock at ${b.at}. You can't stop there for your next ${n} move${n === 1 ? '' : 's'}.`, 5000);
    else dispatch(`Roadblock · ${d.name}`, `Station ${b.at} is blocked`, sub, 4500);
  }

  let dispatchTimer = null;
  function dispatch(head, main, sub, ms = 6000) {
    const d = $('#dispatch');
    d.innerHTML = `<div class="d-head">${esc(head)}</div><div class="d-main">${esc(main)}</div>${sub ? `<div class="d-sub">${esc(sub)}</div>` : ''}`;
    d.classList.remove('hidden', 'out');
    void d.offsetWidth; // restart the entrance animation
    d.classList.add('in');
    clearTimeout(dispatchTimer);
    dispatchTimer = setTimeout(() => {
      d.classList.add('out');
      dispatchTimer = setTimeout(() => d.classList.add('hidden'), 700);
    }, ms);
  }
  function clearDispatch() {
    clearTimeout(dispatchTimer);
    $('#dispatch').classList.add('hidden');
  }

  // ---------- mode transitions ----------
  function enterMode(m) {
    mode = m;
    closePicker();
    if (m === 'handoff-fugitive') {
      render();
      const r = game.round + 1;
      const left = cfg().maxRounds - game.round;
      const open = E.exitsOpen(game);
      openModal(`
        <div class="big-icon">🕶️</div>
        <div class="center">
          <h2>Move ${r} — the Fugitive</h2>
          <p><b>Detectives, look away from the screen.</b><br>
          Hand the computer to <b>${esc(game.fugitive.name)}</b>.</p>
          <p>${open ? '🚪 Your exits are <b>open</b>: land on any exit to escape.'
            : `Contacts met: <b>${game.met.length} of ${cfg().needed}</b>. Meeting one reveals where you are.`}
          ${left <= 6 ? `<br>⏳ Only <b>${left}</b> move${left === 1 ? '' : 's'} left before dawn.` : ''}</p>
          <div class="row" style="justify-content:center">
            <button class="btn big" id="btn-go">I'm the fugitive. Show my position</button>
          </div>
        </div>`, { opaque: true });
      $('#btn-go').addEventListener('click', () => {
        turnSnapshot = E.clone(game);
        closeModal();
        enterMode('fugitive');
      });
      return;
    }
    if (m === 'bot-fugitive' || m === 'bot-detectives') {
      closeModal();
      render();
      runBotTurn();
      return;
    }
    if (m === 'fugitive') {
      trailArmed = false;
      pendingDecoy = null;
      closeModal();
      render();
      board.centerOn(game.fugitive.pos);
      return;
    }
    if (m === 'handoff-detectives') {
      render();
      const moves = lastTurnEntries();
      const desc = moves.map((e) => `<b>${TICKETS[e.ticket].label}</b>`).join(' then ');
      const contact = moves.filter((e) => e.reveal).pop();
      openModal(`
        <div class="big-icon">🔒</div>
        <div class="center">
          <h2>The fugitive has moved</h2>
          <p>Hand the computer back to the detectives.</p>
          <p>Ticket${moves.length > 1 ? 's' : ''} used: ${desc}${moves.length > 1 ? ' (double move)' : ''}.</p>
          ${contact ? '<p>📡 A dispatch has come in…</p>' : ''}
          <div class="row" style="justify-content:center">
            <button class="btn big" id="btn-go">Start the detectives' turn</button>
          </div>
        </div>`, { opaque: true });
      $('#btn-go').addEventListener('click', () => {
        closeModal();
        enterMode('detectives');
        if (contact) announceReveal(contact, `The fugitive travelled by ${ticketsDesc(moves)}.`);
      });
      return;
    }
    if (m === 'detectives') {
      closeModal();
      render();
      return;
    }
    if (m === 'over') {
      botRun++;
      render();
      const g = game;
      recordGame(g);
      if (endingShown === g) return showGameOver();
      endingShown = g;
      // let the last move arrive, play the ending on the board, then show the result
      setTimeout(() => {
        if (game !== g) return;
        if (g.winner === 'fugitive') board.escapeAt(g.fugitive.pos);
        else if (/Dawn/.test(g.reason)) board.sunrise();
        else board.capture(g.fugitive.pos, g.detectives.map((d) => d.color));
        setTimeout(() => { if (game === g && mode === 'over') showGameOver(); }, board.fxOn ? 2000 : 0);
      }, board.busyMs() + 120);
    }
  }

  function showGameOver() {
    const fw = game.winner === 'fugitive';
    openModal(`
      <div class="big-icon">${fw ? '🌙' : /Dawn/.test(game.reason) ? '🌅' : '🔦'}</div>
      <div class="center">
        <h2>${fw ? `${esc(game.fugitive.name)} escapes!` : 'The detectives win!'}</h2>
        <p>${esc(game.reason)}</p>
        <p class="fineprint">The fugitive's full route and contacts are now shown on the map.</p>
        <div class="row" style="justify-content:center">
          <button class="btn big" id="btn-again">New game</button>
          <button class="btn ghost big" id="btn-view">View the board</button>
        </div>
      </div>`);
    $('#btn-again').addEventListener('click', () => { clearSave(); game = null; showSetup(); });
    $('#btn-view').addEventListener('click', closeModal);
  }

  // ---------- board interaction ----------
  function onStationClick(id, cx, cy) {
    if (!game || game.winner) return;
    if (mode === 'fugitive' && game.phase === 'fugitive') {
      const step = (to, t, decoy = null) => {
        E.moveFugitive(game, ADJ, to, t, decoy);
        record({ side: 'F', to, ticket: t, decoy }, 'human');
        trailArmed = false;
        pendingDecoy = null;
        render();
        const e = game.log[game.log.length - 1];
        if (e.contact && !game.winner) toast(`Contact made at ${to}. Everyone will know you were here.`, 4000);
        else if (decoy !== null && !game.winner) toast(`False trail laid at ${decoy}: a search there finds footprints from move ${e.round}.`, 4000);
      };
      if (pendingDecoy) {
        if (E.decoyOptions(game, ADJ, pendingDecoy.to).includes(id)) step(pendingDecoy.to, pendingDecoy.ticket, id);
        return;
      }
      const mv = E.fugitiveMoves(game, ADJ).find((m) => m.to === id);
      if (!mv) return;
      chooseTicket(mv, game.fugitive.tickets, cx, cy, (t) => {
        if (trailArmed && E.decoyOptions(game, ADJ, id).length) {
          pendingDecoy = { to: id, ticket: t };
          return render();
        }
        step(id, t);
      });
    } else if (mode === 'detectives' && game.phase === 'detectives' && blockArmed) {
      if (!E.blockOptions(game, ADJ).includes(id)) return;
      const i = game.current;
      E.placeRoadblock(game, ADJ, id);
      record({ side: 'D', i, type: 'block', at: id }, 'human');
      blockArmed = false;
      if (game.winner) return enterMode('over');
      render();
      announceBlocks();
    } else if (mode === 'detectives' && game.phase === 'detectives') {
      const d = game.detectives[game.current];
      const mv = E.detectiveMoves(game, ADJ, game.current).find((m) => m.to === id);
      if (!mv) return;
      chooseTicket(mv, d.tickets, cx, cy, (t) => {
        const i = game.current;
        E.moveDetective(game, ADJ, id, t);
        record({ side: 'D', i, to: id, ticket: t }, 'human');
        if (game.winner) return enterMode('over');
        render();
        announceSearches();
      });
    }
  }

  function chooseTicket(move, tickets, cx, cy, cb) {
    if (move.tickets.length === 1) return cb(move.tickets[0]);
    const p = $('#picker');
    p.innerHTML = `<div class="title">Travel to ${move.to} using…</div>` +
      move.tickets.map((t) => `<button data-t="${t}"><span class="sw" style="--c:${TICKETS[t].color}"></span>
        ${TICKETS[t].label}<span class="cnt">${tickets[t]} left</span></button>`).join('');
    p.classList.remove('hidden');
    const r = p.getBoundingClientRect();
    p.style.left = Math.min(cx + 12, window.innerWidth - r.width - 8) + 'px';
    p.style.top = Math.min(cy + 12, window.innerHeight - r.height - 8) + 'px';
    p.querySelectorAll('button').forEach((b) =>
      b.addEventListener('click', (ev) => {
        ev.stopPropagation();
        closePicker();
        cb(b.dataset.t);
      })
    );
  }
  function closePicker() {
    $('#picker').classList.add('hidden');
  }
  document.addEventListener('pointerdown', (e) => {
    if (!$('#picker').contains(e.target)) closePicker();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    closePicker();
    if (pendingDecoy && game) { pendingDecoy = null; render(); }
    if (blockArmed && game) { blockArmed = false; render(); }
  });

  // ---------- rendering ----------
  /** May the person at the screen see the fugitive's secrets right now? */
  const seesFugitive = () => mode === 'fugitive' || mode === 'over' || (humanIs('fugitive') && mode !== 'setup');

  function render() {
    if (!game) {
      clearBoard();
      board.setSky(0);
      $('#cand-count').textContent = '';
      $('#turn').innerHTML = '<div class="hint">Set up a game to begin.</div>';
      $('#goal').innerHTML = '';
      $('#players').innerHTML = '';
      $('#log').innerHTML = '';
      $('#notices').innerHTML = '';
      return;
    }
    const secret = seesFugitive();
    const pieces = game.detectives.map((d, i) => ({
      key: `d${i}`,
      pos: d.pos,
      color: d.color,
      badge: String(i + 1),
      kind: 'detective',
      active: (mode === 'detectives' || mode === 'bot-detectives') && game.phase === 'detectives' && game.current === i,
      via: lastMove('D', i, d.start, d.pos),
    }));
    if (secret) {
      pieces.push({
        key: 'f', pos: game.fugitive.pos, color: FUG_COLOR, badge: 'F', kind: 'fugitive', active: mode === 'fugitive',
        via: lastMove('F', null, game.fugitive.start, game.fugitive.pos),
      });
    }
    board.setPieces(pieces);
    board.setSky(Math.min(1, game.round / cfg().maxRounds));
    board.setMarks({
      sites: game.sites,
      exits: game.exits,
      open: E.exitsOpen(game),
      mine: secret ? game.fugitive.contacts : null,
      met: game.met.map((m) => m.site),
      cleared: E.clearedSites(game),
      prints: game.searches.filter((s) => s.found !== null).map((s) => ({ ...s, doubt: E.doubtful(game, s.found) })),
      decoys: secret ? game.fugitive.decoys : [],
      blocks: (game.blocks || []).filter((b) => game.round < b.until).map((b) => ({
        at: b.at, left: b.until - game.round, color: game.detectives[b.by].color, by: game.detectives[b.by].name,
      })),
    });

    let moves = [];
    let from = null;
    let hlColor = '#000';
    if (mode === 'fugitive' && game.phase === 'fugitive' && !game.winner && pendingDecoy) {
      // where the false trail may go
      moves = E.decoyOptions(game, ADJ, pendingDecoy.to).map((to) => ({ to, tickets: [] }));
      hlColor = FUG_RING;
    } else if (mode === 'fugitive' && game.phase === 'fugitive' && !game.winner) {
      moves = E.fugitiveMoves(game, ADJ);
      from = game.fugitive.pos;
      hlColor = FUG_HL;
    } else if (mode === 'detectives' && game.phase === 'detectives' && blockArmed) {
      // where the roadblock may go
      moves = E.blockOptions(game, ADJ).map((to) => ({ to, tickets: [] }));
      hlColor = BLOCK_COLOR;
    } else if (mode === 'detectives' && game.phase === 'detectives') {
      moves = E.detectiveMoves(game, ADJ, game.current);
      from = game.detectives[game.current].pos;
      hlColor = game.detectives[game.current].color;
    }
    board.setHighlights(moves.map((m) => m.to), hlColor);
    board.setLegalRoutes(from ? legalRoutes(from, moves) : null);

    // public information only, so it is safe to show to anyone, the fugitive included (it
    // shows them which stations the detectives can't rule out)
    const cands = prefs.showPossible && mode !== 'setup' && game.phase !== 'over'
      ? E.possibleLocations(game, ADJ, MAP)
      : [];
    board.setCandidates(cands);
    const suspects = seesFugitive() ? ' the detectives can’t rule out' : '';
    $('#cand-count').textContent = cands.length ? `${cands.length} station${cands.length === 1 ? '' : 's'}${suspects}` : '';

    if (secret) {
      board.setRoute(null, [game.fugitive.start, ...game.log.map((e) => e.pos)]); // the route so far
    } else {
      const last = E.lastKnown(game);
      board.setRoute(last ? { pos: last.pos, round: last.round, label: `${last.how === 'footprint' ? 'trace' : 'seen'} · ${last.round || 'start'}` } : null, null);
    }

    renderTurn();
    renderGoal();
    renderPlayers();
    renderLog();
    renderNotices();
    save();
  }

  /** Dusk to dawn: the night so far, with the contacts met marked. */
  function nightClock() {
    const max = cfg().maxRounds;
    const done = Math.min(game.round, max);
    const pct = (r) => ((r / max) * 100).toFixed(2);
    const over = game.phase === 'over';
    const dawn = over && /Dawn/.test(game.reason);
    const left = max - done;
    const note = dawn ? 'Dawn broke' : over ? (game.winner === 'fugitive' ? `Escaped on move ${done}` : `Caught after ${done} move${done === 1 ? '' : 's'}`)
      : `${left} move${left === 1 ? '' : 's'} to dawn`;
    return `<div class="nightclock" title="Diamonds: contacts met">
      <div class="nc-track">${game.met.map((m) => `<span class="nc-tick contact past" style="left:${pct(m.round)}%"></span>`).join('')}
        <span class="nc-moon ${dawn ? 'sun' : ''}" style="left:${pct(dawn ? max : done)}%"></span></div>
      <div class="nc-labels"><span>Dusk</span><span>${note}</span><span>Dawn</span></div></div>`;
  }

  /** The move that brought a piece to `pos` ({from, ticket}), from the game's history, so
   * the board can show it travelling; null when its last move didn't end here (an undo). */
  function lastMove(side, i, start, pos) {
    const mine = (a) => a.side === side && a.to != null && (side === 'F' || a.i === i);
    const h = game.history || [];
    let k = h.length - 1;
    while (k >= 0 && !mine(h[k])) k--;
    if (k < 0 || h[k].to !== pos) return null;
    let j = k - 1;
    while (j >= 0 && !mine(h[j])) j--;
    return { from: j >= 0 ? h[j].to : start, ticket: h[k].ticket };
  }

  function renderTurn() {
    const el = $('#turn');
    const max = cfg().maxRounds;
    const roundLabel = `Move ${Math.min(game.round + (game.phase === 'fugitive' ? 1 : 0), max)} of ${max}`;
    let who = '';
    let hint = '';
    let actions = '';

    if (mode === 'over') {
      who = game.winner === 'fugitive' ? `🌙 ${esc(game.fugitive.name)} escaped` : '🔦 Detectives win';
      hint = esc(game.reason);
      actions = '<button class="btn" id="a-new">New game</button><button class="btn ghost" id="a-result">Show result</button>';
    } else if (mode === 'fugitive') {
      who = `<span class="dot" style="background:${FUG_COLOR}"></span>${esc(game.fugitive.name)}`;
      const done = game.phase !== 'fugitive';
      const goal = E.exitsOpen(game) ? 'Your exits are open: land on one to escape.' : 'Gold stars mark your contacts.';
      if (game.winner) {
        hint = game.winner === 'fugitive'
          ? 'You made it out! Confirm to end the game.'
          : 'You are trapped. Undo to try a different route, or confirm to end the game.';
      } else if (done) {
        hint = vsBot()
          ? `You're now at <b>${game.fugitive.pos}</b>. Confirm to end your turn.`
          : `You're now at <b>${game.fugitive.pos}</b>. Confirm to hide the board and pass to the detectives.`;
      } else if (pendingDecoy) {
        hint = `You're heading for <b>${pendingDecoy.to}</b>. Now pick where the <b>false trail</b> goes: any pale station within
          ${cfg().trailRange} stops. A search there will find footprints from move ${game.round + 1}. (Esc to cancel.)`;
      } else if (game.double === 'second') {
        hint = `Double move, step 2 of 2. You're at <b>${game.fugitive.pos}</b>. Pick your next station.`;
      } else if (game.double === 'first') {
        hint = `Double move, step 1 of 2. You're at <b>${game.fugitive.pos}</b>. Pick your first station.`;
      } else {
        hint = `You're at <b>${game.fugitive.pos}</b>. Click a highlighted station to move there. ${goal}`;
      }
      const changed = turnSnapshot && JSON.stringify(turnSnapshot) !== JSON.stringify(game);
      const canTrail = !done && !game.winner && game.fugitive.tickets.trail > 0;
      if (canTrail && trailArmed && !pendingDecoy) hint += ' <b>False trail on:</b> after you pick your station, you pick where the fake footprints go.';
      actions =
        (E.canUseDouble(game) ? `<button class="btn double" id="a-double">Play double move (${game.fugitive.tickets.double})</button>` : '') +
        (canTrail ? `<button class="btn ${trailArmed ? '' : 'ghost'}" id="a-trail" aria-pressed="${trailArmed}">${
          pendingDecoy ? 'Cancel false trail' : trailArmed ? 'False trail: on' : `Lay a false trail (${game.fugitive.tickets.trail})`}</button>` : '') +
        `<button class="btn ghost" id="a-undo" ${changed ? '' : 'disabled'}>Undo</button>` +
        `<button class="btn" id="a-confirm" ${done || game.winner ? '' : 'disabled'}>${vsBot() || game.winner ? 'Confirm' : 'Confirm &amp; hide'}</button>`;
    } else if (mode === 'detectives') {
      if (game.phase === 'detectives') {
        const d = game.detectives[game.current];
        who = `<span class="dot shield" style="background:${d.color}"></span>${esc(d.name)}`;
        const canBlock = E.blockOptions(game, ADJ).length > 0;
        if (!canBlock) blockArmed = false;
        const c = cfg();
        hint = blockArmed
          ? `Pick a highlighted station within ${c.blockRange} cab stops to <b>roadblock</b>. You won't move or search this turn;
            the fugitive can't stop there for its next ${c.blockTurns} moves. Contact sites can't be blocked. (Esc to cancel.)`
          : `At station <b>${d.pos}</b>. Click a highlighted station to move there and search it for footprints. Moves can't be undone.`;
        if (canBlock) {
          actions = `<button class="btn ${blockArmed ? '' : 'ghost'}" id="a-block" aria-pressed="${blockArmed}">${
            blockArmed ? 'Cancel roadblock' : `Set a roadblock (${d.roadblocks})`}</button>`;
        }
      } else {
        who = 'Detectives done';
        hint = vsBot() ? 'Every detective has moved. End the turn to let the fugitive move.' : 'Every detective has moved. Pass the computer to the fugitive.';
      }
      if (game.phase === 'fugitive') actions = `<button class="btn" id="a-pass">${vsBot() ? 'End the detectives’ turn' : 'Pass to the fugitive'}</button>`;
    } else if (mode === 'bot-fugitive') {
      who = `<span class="dot" style="background:${FUG_COLOR}"></span>${esc(game.fugitive.name)} (computer)`;
      hint = 'The fugitive is making its move…';
    } else if (mode === 'bot-detectives') {
      const d = game.phase === 'detectives' ? game.detectives[game.current] : null;
      who = d ? `<span class="dot shield" style="background:${d.color}"></span>${esc(d.name)} (computer)` : 'Computer detectives';
      hint = 'The detectives are searching…';
    } else {
      who = 'Waiting…';
      hint = 'Follow the on-screen instructions.';
    }

    el.innerHTML = `<div class="round">${roundLabel}</div>${nightClock()}<div class="who">${who}</div>
      <div class="hint">${hint}</div><div class="actions">${actions}</div>`;

    const on = (id, fn) => { const b = document.getElementById(id); if (b) b.addEventListener('click', fn); };
    on('a-double', () => { E.useDouble(game); record({ side: 'F', type: 'double' }, 'human'); render(); });
    on('a-trail', () => {
      if (pendingDecoy) { pendingDecoy = null; trailArmed = false; } else trailArmed = !trailArmed;
      render();
    });
    on('a-block', () => { blockArmed = !blockArmed; render(); });
    on('a-undo', () => {
      if (mode === 'fugitive') game = E.clone(turnSnapshot);
      trailArmed = false;
      pendingDecoy = null;
      render();
    });
    on('a-confirm', () => {
      if (game.winner) return enterMode('over');
      if (vsBot()) {
        const seen = lastTurnEntries().filter((e) => e.reveal).pop();
        if (seen) announceReveal(seen, 'The detectives know where you are. Move on fast.', true);
        return enterMode('bot-detectives');
      }
      enterMode('handoff-detectives');
    });
    on('a-pass', () => {
      if (vsBot()) return enterMode('bot-fugitive');
      enterMode('handoff-fugitive');
    });
    on('a-new', () => { clearSave(); game = null; showSetup(); });
    on('a-result', showGameOver);
  }

  /** The objective: contacts met, whether the exits are open, and (to the fugitive) its dossier. */
  function renderGoal() {
    const c = cfg();
    const n = game.met.length;
    const open = E.exitsOpen(game);
    let html = `<h2>The escape</h2><div class="goal">
      ${Array.from({ length: c.needed }, (_, i) => `<span class="pip ${i < n ? 'on' : ''}" title="Contact ${i + 1}"></span>`).join('')}
      <span class="exit-state ${open ? 'open' : ''}">${open ? 'Exits OPEN' : `${n} of ${c.needed} contacts met · exits closed`}</span></div>`;
    if (seesFugitive()) {
      const met = new Set(game.met.map((m) => m.site));
      const whose = mode === 'over' && !humanIs('fugitive') ? `${esc(game.fugitive.name)}'s contacts` : 'Your contacts';
      html += `<div class="dossier">${whose} (meet any ${c.needed}): ${game.fugitive.contacts
        .map((id) => (met.has(id) ? `<s>${id}</s>` : `<b>${id}</b>`)).join(', ')}</div>`;
    } else {
      const cleared = E.clearedSites(game).length;
      const prints = game.searches.filter((s) => s.found !== null).length;
      html += `<div class="dossier">${c.sites} sites, ${c.dealt} of them the fugitive's contacts. ` +
        `${cleared ? `${cleared} ruled out. ` : ''}${prints ? `Footprints found: ${prints}.` : 'No footprints found yet.'}</div>`;
    }
    $('#goal').innerHTML = html;
  }

  function ticketChips(t, keys) {
    return keys.map((k) => `<span class="tk ${t[k] ? '' : 'empty'}" style="--c:${TICKETS[k].color}" title="${TICKETS[k].label}">${TICKETS[k].label} ${t[k]}</span>`).join('');
  }

  function renderPlayers() {
    const last = E.lastKnown(game);
    const fWhere = seesFugitive()
      ? `At ${game.fugitive.pos}`
      : last ? `${{ contact: 'Met a contact', footprint: 'Traced' }[last.how]} at ${last.pos} (${last.round ? `move ${last.round}` : 'start'})` : 'No trace yet';
    let html = `<div class="player ${mode === 'fugitive' || mode === 'bot-fugitive' ? 'current' : ''}" style="--pc:${FUG_RING}">
      <span class="dot" style="background:${FUG_COLOR}"></span>
      <div><div class="name">${esc(game.fugitive.name)}</div><div class="where">${fWhere}</div></div>
      <div class="tickets">${ticketChips(game.fugitive.tickets, ['cab', 'tram', 'metro', 'secret', 'double', 'trail'])}</div>
    </div>`;
    game.detectives.forEach((d, i) => {
      const cur = (mode === 'detectives' || mode === 'bot-detectives') && game.phase === 'detectives' && game.current === i;
      html += `<div class="player ${cur ? 'current' : ''}" style="--pc:${d.color}">
        <span class="dot shield" style="background:${d.color}">${i + 1}</span>
        <div><div class="name">${esc(d.name)}</div><div class="where">At ${d.pos}</div></div>
        <div class="tickets">${ticketChips({ ...d.tickets, block: d.roadblocks ?? 0 }, ['cab', 'tram', 'metro', ...(cfg().roadblocks ? ['block'] : [])])}</div>
      </div>`;
    });
    $('#players').innerHTML = html;
  }

  function renderLog() {
    const showAll = seesFugitive();
    const known = E.knownPositions(game);
    const maybe = E.doubtfulPrints(game);
    let html = '';
    for (let r = 1; r <= cfg().maxRounds; r++) {
      const e = game.log[r - 1];
      const next = !e && r === game.round + 1 && game.phase !== 'over';
      const traced = e && !e.reveal && known[r] !== undefined;
      const doubt = e && !showAll && maybe[r];
      let inner = `<span class="n">${r}</span>`;
      if (e) {
        if (e.double) inner += '<span class="dbl">2×</span>';
        inner += `<span class="tchip" style="--c:${TICKETS[e.ticket].color}" title="${TICKETS[e.ticket].label}"></span>`;
        inner += `<span class="pos">${known[r] !== undefined || showAll ? e.pos : doubt ? doubt.join('/') : TICKETS[e.ticket].label}</span>`;
      }
      const title = [
        e && e.contact ? 'Contact met' : traced ? 'Footprints found here' : doubt ? 'Footprints found, but they may be the false trail' : '',
        e && e.decoy ? 'A false trail was laid on this move' : '',
      ].filter(Boolean).join('. ');
      html += `<div class="slot ${e && e.contact ? 'contact' : ''} ${traced ? 'traced' : ''} ${doubt ? 'doubt' : ''} ${e && e.decoy ? 'decoy' : ''} ${next ? 'next' : ''}" title="${title}">${inner}</div>`;
    }
    $('#log').innerHTML = html;
  }

  function renderNotices() {
    const recent = game.events.filter((ev) => ev.round >= game.round - 1).slice(-3);
    $('#notices').innerHTML = recent.map((ev) => `<div class="notice">${esc(ev.text)}</div>`).join('');
  }

  // ---------- rules ----------
  function showRules() {
    const c = cfg();
    openModal(`
      <h2>How to play</h2>
      <p>The Fugitive is loose in ${MAP.name}. To win, they must meet ${c.needed} secret contacts and then get out of the city
      through an exit before dawn (move ${c.maxRounds}). The Detectives win by catching them, or by holding them in the city until dawn.</p>
      <h3>Turns and travel</h3>
      <ul>
        <li>The fugitive moves first, in secret, while the detectives look away. Then each detective moves in order.</li>
        <li>Every move travels along one line to a neighbouring station and costs one ticket of that line's colour.
        Cab lines (yellow) link every station; tram lines (green) stop only at green and red stations; metro lines (red) only at red stations.</li>
        <li>The travel log shows which ticket the fugitive used each move, but not the station.</li>
      </ul>
      <h3>Contacts and exits</h3>
      <ul>
        <li>The map shows <b>${c.sites} contact sites</b> (◆). The fugitive's secret dossier names <b>${c.dealt}</b> of them; the detectives don't know which.</li>
        <li>The fugitive meets a contact by ending a move on one of their sites. <b>This is announced, station and all</b>: it is the only time the fugitive is seen.</li>
        ${c.gift ? `<li>Each contact hands the fugitive a <b>${TICKETS[c.gift].label.toLowerCase()} move</b> card, to get away from the scene.</li>` : ''}
        <li>Once ${c.needed} contacts are met, the <b>exits</b> open. The fugitive escapes the moment they land on one.</li>
        <li>A site the fugitive is shown to have passed through without meeting anyone is <b>cleared</b>: it is not one of their contacts.</li>
        ${c.routeMax < 99 ? `<li>Every deal is fair: the fugitive's shortest route (ignoring detectives) through ${c.needed} of its contacts and out takes ${c.routeMin}–${c.routeMax} moves.</li>` : ''}
      </ul>
      <h3>Footprints</h3>
      <ul>
        <li>Every station the fugitive stops on keeps their trail.</li>
        <li>When a detective lands on a station, they search it. If the fugitive has ever stood there, everyone learns the last move they did ("move 7").
        The travel log fills in that station, and the shading of possible stations narrows.</li>
        ${c.trail ? `<li>Footprints fade after ${c.trail} moves.</li>` : ''}
        <li>Because every landing is a search, detective moves can't be undone.</li>
      </ul>
      <h3>False trails</h3>
      <ul>
        <li>The fugitive has <b>${c.falseTrails}</b> false-trail card${c.falseTrails === 1 ? '' : 's'}${c.trailGift ? `, plus ${c.trailGift} for each contact met` : ''}.
        With a move, they can lay one on any station within <b>${c.trailRange}</b> stops of the station they're leaving.</li>
        <li>A search there finds footprints dated that move, just like real ones.</li>
        <li>Laying a false trail is public (the travel log marks the move ⤳), but where it went is not. So footprints from that
        move are shown with a question mark ("7?"): they may be real or fake. Footprints from other moves are always real.</li>
        <li>Two footprints from the same move mean one is real: the fugitive was on one of them.</li>
      </ul>
      ${c.roadblocks ? `<h3>Roadblocks</h3>
      <ul>
        <li>Each detective has <b>${c.roadblocks}</b> roadblock${c.roadblocks === 1 ? '' : 's'}. Instead of moving, a detective can set one on any station within
        <b>${c.blockRange}</b> cab stops, except a contact site or a station a detective is on.</li>
        <li>For the fugitive's next <b>${c.blockTurns}</b> moves it can't stop on that station. Roadblocks are public, and a block can corner the fugitive.</li>
        <li>Setting a roadblock uses the detective's turn: no move, no search.</li>
      </ul>` : ''}
      <h3>Starting</h3>
      <ul>
        <li>${c.starts === 'fixed' ? "Everyone starts on one of the city's start stations." : `Everyone starts on a random station (never an exit or a contact site). The fugitive starts at least <b>${c.startGap}</b> moves from every detective, so that's all the detectives know at first.`}</li>
      </ul>
      <h3>Tickets</h3>
      <ul>
        <li><b>Secret tickets</b> (one per detective) work on any line, including the river ferry, and hide which transport was used.</li>
        <li><b>Double moves</b> let the fugitive move twice in a row; each step fills its own log slot and leaves its own footprints.</li>
        <li>Detectives start with 10 Cab, 8 Tram and 4 Metro tickets. Every ticket they spend goes to the fugitive.</li>
        <li>The fugitive can't move onto a detective. Two detectives can't share a station. A detective with no legal move sits out.</li>
      </ul>
      <h3>Winning</h3>
      <ul>
        <li><b>The fugitive</b> wins by landing on an open exit.</li>
        <li><b>The detectives</b> win the moment one lands on the fugitive, if the fugitive has no legal move, or when move ${c.maxRounds} ends with the fugitive still in the city.</li>
      </ul>
      <p class="fineprint">Tip: tick “Shade every station the fugitive could be at” to see every station that fits the public
      evidence: the travel log, the contacts met and every search so far, allowing for false trails.</p>
      <div class="row"><button class="btn" id="btn-close">Got it</button></div>`);
    $('#btn-close').addEventListener('click', () => {
      closeModal();
      if (mode === 'over') return;
      if (mode === 'handoff-fugitive' || mode === 'handoff-detectives') enterMode(mode);
    });
  }

  // ---------- wiring ----------
  board.onStationClick = onStationClick;
  document.querySelectorAll('.zoom-controls button').forEach((b) =>
    b.addEventListener('click', () => {
      const z = b.dataset.zoom;
      if (z === 'in') board.zoomCenter(0.75);
      else if (z === 'out') board.zoomCenter(1.33);
      else board.fit();
    })
  );
  $('#btn-rules').addEventListener('click', () => {
    if (mode === 'setup') return;
    showRules();
  });
  $('#btn-new').addEventListener('click', () => {
    if (game && game.phase !== 'over' && !confirm('Abandon the current game and start a new one?')) return;
    lastModeBeforeSetup = mode;
    showSetup();
  });
  const lit = $('#opt-lighting');
  lit.checked = prefs.lighting !== false;
  board.setEffects(lit.checked);
  lit.addEventListener('change', () => {
    prefs.lighting = lit.checked;
    savePrefs();
    board.setEffects(lit.checked);
  });
  const opt = $('#opt-possible');
  opt.checked = prefs.showPossible;
  opt.addEventListener('change', () => {
    prefs.showPossible = opt.checked;
    savePrefs();
    if (game && game.meta && opt.checked) game.meta.shading = true; // used at any point in the game
    if (game) render();
  });

  render();
  showSetup();
  if (RECORDS_ON) sendRecords(); // anything left over from before
})();
