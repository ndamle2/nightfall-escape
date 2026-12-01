/*
 * Nightfall Run (escape rules): rules engine.
 * Pure game logic, no DOM access. Works in the browser (window.Engine) and in Node (require).
 *
 * What differs from the classic chase:
 *   - The fugitive has a goal. The city has SITES (public); the fugitive's dossier secretly
 *     names `dealt` of them as its contacts. It must meet `needed` contacts (by ending a move
 *     on one), then reach an EXIT before dawn (`maxRounds` moves). Survival alone loses.
 *   - Meeting a contact is announced, with the station. These are the only reveals: there
 *     are no fixed reveal rounds, so the fugitive chooses when to give itself away.
 *   - Footprints. Every station the fugitive stops on keeps its trail. A detective who lands
 *     on one finds out publicly when the fugitive was last there ("move 7"), or that it never
 *     was. That pins one past position, which the travel log then carries forward.
 *   - False trails. With a move, the fugitive may plant a fake footprint, dated that move, on a
 *     station within `trailRange` stops of the one it is leaving. Laying one is public (the log
 *     marks the move); where it went is not, so footprints from that move can't be trusted.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.Engine = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // The numbers of the rules. A game keeps its own copy in state.cfg (createGame's opts.cfg
  // overrides any of them), so tools/simulate.js can try variants.
  const DEFAULTS = {
    maxRounds: 24, // dawn
    sites: 8, // contact sites on the map, public
    dealt: 4, // of which this many are the fugitive's contacts, secret
    needed: 3, // contacts the fugitive must meet before an exit opens
    exits: 6, // roads out of the city, round its edge, public
    siteGap: 3, // fewest moves between two sites
    trail: 0, // footprints older than this many moves have faded (0: they never fade)
    gift: 'double', // what each contact hands the fugitive: 'double', 'secret' or null
    reports: 'now', // search results: 'now' as each detective lands, or at the 'end' of the detectives' turn
    falseTrails: 2, // false-trail cards the fugitive starts with
    trailGift: 0, // extra false-trail cards per contact met
    trailRange: 2, // a false trail goes within this many stops (any line) of the station the fugitive leaves
    starts: 'anywhere', // 'anywhere': random stations each game; 'fixed': the city's start stations
    startGap: 3, // 'anywhere': the fugitive starts at least this many moves from every detective
    routeMin: 11, // re-deal until the fugitive's shortest route (start, `needed` contacts, an exit)
    routeMax: 15, //   is between these many moves (ignoring detectives)
    roadblocks: 1, // roadblocks each detective may set (instead of moving)
    blockRange: 2, // a roadblock goes within this many cab stops of the detective, never on a contact site
    blockTurns: 3, // and the fugitive can't stop on it for its next this-many moves
  };
  // where the exits go, as fractions of the map's width and height
  const EXIT_ANCHORS = {
    4: [[0, 0], [1, 0], [0, 1], [1, 1]],
    6: [[0, 0], [0.5, 0], [1, 0], [0, 1], [0.5, 1], [1, 1]],
  };
  const TRANSPORTS = ['cab', 'tram', 'metro', 'ferry'];
  const BASIC_TICKETS = ['cab', 'tram', 'metro'];
  const DETECTIVE_TICKETS = { cab: 10, tram: 8, metro: 4 };
  const FUGITIVE_TICKETS = { cab: 4, tram: 3, metro: 3 };
  const DOUBLE_CARDS = 2;

  function buildAdjacency(map) {
    const adj = {};
    for (const s of map.stations) adj[s.id] = { cab: [], tram: [], metro: [], ferry: [] };
    for (const e of map.edges) {
      adj[e.a][e.type].push(e.b);
      adj[e.b][e.type].push(e.a);
    }
    return adj;
  }

  function shuffle(arr, rng) {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  }

  const clone = (state) => JSON.parse(JSON.stringify(state));

  /** Fewest moves from src to every station, on any line except the ferry. */
  function hops(adj, src) {
    const d = { [src]: 0 };
    let frontier = [src];
    while (frontier.length) {
      const next = [];
      for (const u of frontier) for (const t of BASIC_TICKETS) for (const v of adj[u][t]) {
        if (d[v] === undefined) { d[v] = d[u] + 1; next.push(v); }
      }
      frontier = next;
    }
    return d;
  }

  /**
   * Picks the exits and contact sites for one game.
   * Exits: spread round the edge of the city (EXIT_ANCHORS), each near its anchor point.
   * Sites: random, at least cfg.siteGap moves apart,
   * never on a start station and at least 2 moves from any exit.
   */
  function placeObjectives(map, adj, rng, cfg = DEFAULTS) {
    const starts = new Set(cfg.starts === 'fixed' ? map.starts : []);
    const exits = [];
    for (const [ax, ay] of EXIT_ANCHORS[cfg.exits]) {
      // among the three stations nearest this point on the city's edge, not a start
      const pool = map.stations
        .filter((s) => !starts.has(s.id) && !exits.includes(s.id))
        .map((s) => ({ id: s.id, r: Math.hypot(s.x / map.width - ax, s.y / map.height - ay) }))
        .sort((a, b) => a.r - b.r)
        .slice(0, 3);
      exits.push(pool[Math.floor(rng() * pool.length)].id);
    }
    const exitDist = exits.map((e) => hops(adj, e));
    const ok = map.stations
      .map((s) => s.id)
      .filter((id) => !starts.has(id) && exitDist.every((d) => (d[id] ?? 99) >= 2));
    // random order, keeping only stations at least cfg.siteGap moves from every site chosen so far
    // (relaxing the gap if the city runs out of room)
    const sites = [];
    for (let gap = cfg.siteGap; gap >= 1 && sites.length < cfg.sites; gap--) {
      for (const id of shuffle(ok.slice(), rng)) {
        if (sites.length >= cfg.sites) break;
        if (sites.includes(id)) continue;
        const d = hops(adj, id);
        if (sites.every((s) => (d[s] ?? 99) >= gap)) sites.push(id);
      }
    }
    return { exits, sites };
  }

  /**
   * Public: the stations the fugitive may start on. 'fixed': the city's start stations not
   * taken by a detective. 'anywhere': any station that isn't an exit or a contact site and is
   * at least cfg.startGap moves from every detective. (Games saved before starts existed: fixed.)
   */
  function fugitiveStarts(state, adj, map) {
    const det = state.detectives.map((d) => d.start);
    if ((state.cfg.starts || 'fixed') === 'fixed') return map.starts.filter((s) => !det.includes(s));
    const dist = det.map((d) => hops(adj, d));
    const gap = state.cfg.startGap ?? 0;
    return map.stations
      .map((s) => s.id)
      .filter((id) => !state.exits.includes(id) && !state.sites.includes(id) && dist.every((d) => (d[id] ?? 99) >= gap));
  }

  /** Fewest moves (any line but the ferry, ignoring detectives) from pos through `need` of
   * `contacts`, in the best order, and on to the nearest exit. */
  function shortestRoute(adj, pos, contacts, need, exits) {
    const D = {};
    const dist = (a, b) => (D[a] ||= hops(adj, a))[b] ?? 99;
    let best = Infinity;
    const go = (p, left, k, len) => {
      if (len >= best) return;
      if (k === 0) { best = Math.min(best, len + Math.min(...exits.map((e) => dist(p, e)))); return; }
      left.forEach((c, i) => go(c, left.filter((_, j) => j !== i), k - 1, len + dist(p, c)));
    };
    go(pos, contacts, Math.min(need, contacts.length), 0);
    return best;
  }

  /** Random starting stations: n detectives (spread out, off exits and sites), then the fugitive. */
  function randomStarts(map, adj, rng, cfg, placed, n) {
    const free = shuffle(map.stations.map((s) => s.id).filter((id) => !placed.exits.includes(id) && !placed.sites.includes(id)), rng);
    for (let detGap = 3; detGap >= 1; detGap--) {
      for (let gap = cfg.startGap; gap >= 1; gap--) {
        const dets = [];
        const dist = [];
        for (const id of free) {
          if (dets.length >= n) break;
          if (dist.every((d) => (d[id] ?? 99) >= detGap)) { dets.push(id); dist.push(hops(adj, id)); }
        }
        if (dets.length < n) continue;
        const fug = free.find((id) => !dets.includes(id) && dist.every((d) => (d[id] ?? 99) >= gap));
        if (fug !== undefined) return { pool: [...dets, fug], gap };
      }
    }
    throw new Error('No room to start.');
  }

  function createGame(map, adj, opts) {
    const rng = opts.rng || Math.random;
    const n = opts.detectives.length;
    if (n < 1 || n > 5) throw new Error('A game needs 1–5 detectives.');
    const cfg = { ...DEFAULTS, ...(opts.cfg || {}) };
    if (cfg.starts === 'fixed' && map.starts.length < n + 1) throw new Error('Not enough start stations.');
    // deal (sites, exits, starts, contacts), re-dealing until the shortest route is fair
    const given = (opts.sites && opts.exits) || opts.contacts;
    let deal = null;
    for (let tries = 0; tries < (given ? 1 : 300); tries++) {
      const placed = opts.sites && opts.exits ? { sites: opts.sites, exits: opts.exits } : placeObjectives(map, adj, rng, cfg);
      let pool;
      let gap = cfg.startGap;
      if (cfg.starts === 'fixed') pool = shuffle(map.starts.slice(), rng);
      else {
        const r = randomStarts(map, adj, rng, cfg, placed, n);
        pool = r.pool;
        gap = r.gap;
        if (opts.fugitiveStart != null) {
          // a chosen start: never claim a wider gap than it really has
          const f = opts.fugitiveStart;
          const ds = opts.detectives.map((d, i) => d.start ?? pool[i]);
          gap = Math.min(gap, ...ds.map((d) => hops(adj, d)[f] ?? 99));
        }
      }
      const contacts = opts.contacts || shuffle(placed.sites.slice(), rng).slice(0, cfg.dealt).sort((a, b) => a - b);
      const route = shortestRoute(adj, opts.fugitiveStart ?? pool[n], contacts, cfg.needed, placed.exits);
      const off = Math.max(cfg.routeMin - route, route - cfg.routeMax, 0);
      if (!deal || off < deal.off) deal = { placed, pool, gap, contacts, route, off };
      if (off === 0) break;
    }
    const { placed, pool, contacts } = deal;
    if (cfg.starts !== 'fixed') cfg.startGap = deal.gap; // public: the gap actually used, so the deduction stays right
    const state = {
      version: 2,
      rules: 'escape',
      cfg,
      phase: 'fugitive', // 'fugitive' | 'detectives' | 'over'
      round: 0, // number of fugitive moves made so far (= filled log slots)
      sites: placed.sites.slice(),
      exits: placed.exits.slice(),
      fugitive: {
        name: opts.fugitiveName || 'The Fugitive',
        pos: opts.fugitiveStart ?? pool[n],
        start: opts.fugitiveStart ?? pool[n],
        tickets: { ...FUGITIVE_TICKETS, secret: n, double: DOUBLE_CARDS, trail: cfg.falseTrails },
        contacts, // SECRET: the fugitive's dossier
        decoys: [], // SECRET: false trails laid, { at, round }
        route: deal.route, // SECRET: moves on the shortest route at the start (for the records)
      },
      detectives: opts.detectives.map((d, i) => ({
        name: d.name,
        color: d.color,
        pos: d.start ?? pool[i],
        start: d.start ?? pool[i],
        tickets: { ...DETECTIVE_TICKETS },
        roadblocks: cfg.roadblocks,
      })),
      current: -1, // index of detective to move (during the detectives phase)
      double: null, // null | 'first' | 'second'
      log: [], // { round, ticket, pos (secret unless revealed), contact, reveal, decoy (public), double, blocked }
      met: [], // public: { site, round } for every contact met
      searches: [], // public: { at, round, by, found } — found: last move the fugitive stood here, or null
      blocks: [], // public: roadblocks { at, by, round, until }: the fugitive can't stop there on moves round+1..until
      pending: [], // searches made this detectives' turn, reported at its end (cfg.reports 'end')
      events: [], // public notices
      winner: null, // 'fugitive' | 'detectives'
      reason: '',
    };
    if (fugitiveMoves(state, adj).length === 0) {
      finish(state, 'detectives', 'The fugitive started with no way out.');
    }
    return state;
  }

  // ---------- Move generation ----------

  function collect(res, to, ticket) {
    if (!res.has(to)) res.set(to, []);
    const list = res.get(to);
    if (!list.includes(ticket)) list.push(ticket);
  }

  const toList = (res) =>
    [...res].map(([to, tickets]) => ({ to, tickets })).sort((a, b) => a.to - b.to);

  /** Legal fugitive moves: [{to, tickets:[...]}]. Cannot land on a detective. */
  /** Public: stations roadblocked for the fugitive's next move. */
  const activeBlocks = (state) => (state.blocks || []).filter((b) => state.round < b.until).map((b) => b.at);

  function fugitiveMoves(state, adj) {
    const f = state.fugitive;
    const blocked = new Set([...state.detectives.map((d) => d.pos), ...activeBlocks(state)]);
    const res = new Map();
    for (const t of BASIC_TICKETS) {
      if (f.tickets[t] <= 0) continue;
      for (const nb of adj[f.pos][t]) if (!blocked.has(nb)) collect(res, nb, t);
    }
    if (f.tickets.secret > 0) {
      for (const t of TRANSPORTS) {
        for (const nb of adj[f.pos][t]) if (!blocked.has(nb)) collect(res, nb, 'secret');
      }
    }
    return toList(res);
  }

  /** Legal moves for detective i. Cannot land on another detective; may land on the fugitive. */
  function detectiveMoves(state, adj, i) {
    const d = state.detectives[i];
    const blocked = new Set(state.detectives.filter((_, j) => j !== i).map((x) => x.pos));
    const res = new Map();
    for (const t of BASIC_TICKETS) {
      if (d.tickets[t] <= 0) continue;
      for (const nb of adj[d.pos][t]) if (!blocked.has(nb)) collect(res, nb, t);
    }
    return toList(res);
  }

  // ---------- Objectives ----------

  const metSites = (state) => state.met.map((m) => m.site);
  const exitsOpen = (state) => state.met.length >= state.cfg.needed;
  /** The fugitive's contacts it has not met yet (secret). */
  const unmetContacts = (state) => state.fugitive.contacts.filter((c) => !metSites(state).includes(c));

  /** The last move (0 = the start) on which the fugitive stood at `station`, up to move `upto`; or null. */
  function lastVisit(state, station, upto = state.round) {
    for (let r = Math.min(upto, state.log.length); r >= 1; r--) if (state.log[r - 1].pos === station) return r;
    return state.fugitive.start === station ? 0 : null;
  }

  /** The footprint a search of `station` finds now: the move of the newest trail there, real
   * or false, or null when there is none (or it has faded, with cfg.trail). */
  function footprint(state, station) {
    let r = lastVisit(state, station);
    for (const d of state.fugitive.decoys || []) if (d.at === station && (r === null || d.round > r)) r = d.round;
    if (r === null || (state.cfg.trail && state.round - r > state.cfg.trail)) return null;
    return r;
  }

  // ---------- Fugitive actions ----------

  function canUseDouble(state) {
    return (
      state.phase === 'fugitive' &&
      !state.winner &&
      state.double === null &&
      state.fugitive.tickets.double > 0 &&
      state.round <= state.cfg.maxRounds - 2
    );
  }

  function useDouble(state) {
    if (!canUseDouble(state)) throw new Error('A double move cannot be played now.');
    state.fugitive.tickets.double--;
    state.double = 'first';
    state.events.push({ round: state.round + 1, text: 'The fugitive played a double move.' });
    return state;
  }

  /** Stations within `range` stops of src, on any line (the ferry too). */
  function within(adj, src, range, types = TRANSPORTS) {
    const seen = new Set([src]);
    let frontier = [src];
    for (let k = 0; k < range; k++) {
      const next = [];
      for (const u of frontier) for (const t of types) for (const v of adj[u][t]) if (!seen.has(v)) { seen.add(v); next.push(v); }
      frontier = next;
    }
    return seen;
  }

  /** Where a false trail could lead on a move to `to`: any station within cfg.trailRange stops
   * of the fugitive's station, except `to` itself and stations detectives stand on. */
  function decoyOptions(state, adj, to) {
    if (!(state.fugitive.tickets.trail > 0)) return [];
    const dets = new Set(state.detectives.map((d) => d.pos));
    return [...within(adj, state.fugitive.pos, state.cfg.trailRange)]
      .filter((id) => id !== to && id !== state.fugitive.pos && !dets.has(id))
      .sort((a, b) => a - b);
  }

  /** Moves the fugitive. decoy: optionally, a station for a false trail (see decoyOptions). */
  function moveFugitive(state, adj, to, ticket, decoy = null) {
    if (state.phase !== 'fugitive' || state.winner) throw new Error('It is not the fugitive’s turn.');
    const opt = fugitiveMoves(state, adj).find((m) => m.to === to);
    if (!opt || !opt.tickets.includes(ticket)) throw new Error('Illegal fugitive move.');
    if (decoy !== null && !decoyOptions(state, adj, to, ticket).includes(decoy)) throw new Error('A false trail can’t go there.');
    const f = state.fugitive;
    const contact = unmetContacts(state).includes(to);
    const blocked = [...new Set([...state.detectives.map((d) => d.pos), ...activeBlocks(state)])]; // public: it can't be on these
    f.tickets[ticket]--;
    f.pos = to;
    state.round++;
    if (decoy !== null) {
      f.tickets.trail--;
      f.decoys.push({ at: decoy, round: state.round });
      state.events.push({ round: state.round, text: `The fugitive laid a false trail on move ${state.round}.` });
    }
    state.log.push({ round: state.round, ticket, pos: to, contact, reveal: contact, decoy: decoy !== null, double: state.double !== null, blocked });
    if (contact) {
      state.met.push({ site: to, round: state.round });
      if (state.cfg.gift) f.tickets[state.cfg.gift]++;
      if (state.cfg.trailGift) f.tickets.trail += state.cfg.trailGift;
      const left = state.cfg.needed - state.met.length;
      state.events.push({
        round: state.round,
        text: `The fugitive met a contact at ${to} on move ${state.round}. ` +
          (left > 0 ? `${left} more to go.` : 'The exits are now open to them.'),
      });
    }
    if (exitsOpen(state) && state.exits.includes(to)) {
      finish(state, 'fugitive', `The fugitive slipped out of the city at exit ${to} on move ${state.round}.`);
      return state;
    }
    if (state.double === 'first') {
      state.double = 'second';
      if (fugitiveMoves(state, adj).length === 0) {
        finish(state, 'detectives', 'The fugitive was cornered halfway through a double move.');
      }
      return state;
    }
    state.double = null;
    beginDetectivePhase(state, adj);
    return state;
  }

  // ---------- Detective actions ----------

  function beginDetectivePhase(state, adj) {
    state.phase = 'detectives';
    state.current = -1;
    advanceDetective(state, adj);
  }

  function advanceDetective(state, adj) {
    for (let i = state.current + 1; i < state.detectives.length; i++) {
      if (detectiveMoves(state, adj, i).length > 0) {
        state.current = i;
        return;
      }
      state.events.push({
        round: state.round,
        text: `${state.detectives[i].name} has no legal move and sits this turn out.`,
      });
    }
    endDetectivePhase(state, adj);
  }

  function endDetectivePhase(state, adj) {
    state.current = -1;
    flushReports(state);
    if (state.round >= state.cfg.maxRounds) {
      finish(state, 'detectives', `Dawn broke after move ${state.cfg.maxRounds} and the fugitive never got out of the city.`);
      return;
    }
    state.phase = 'fugitive';
    if (fugitiveMoves(state, adj).length === 0) {
      finish(state, 'detectives', 'The fugitive is surrounded with nowhere left to go.');
    }
  }

  function moveDetective(state, adj, to, ticket) {
    if (state.phase !== 'detectives' || state.winner) throw new Error('It is not the detectives’ turn.');
    const i = state.current;
    const opt = detectiveMoves(state, adj, i).find((m) => m.to === to);
    if (!opt || !opt.tickets.includes(ticket)) throw new Error('Illegal detective move.');
    const d = state.detectives[i];
    d.tickets[ticket]--;
    state.fugitive.tickets[ticket]++; // spent detective tickets go to the fugitive
    d.pos = to;
    if (to === state.fugitive.pos) {
      finish(state, 'detectives', `${d.name} caught the fugitive at station ${to}!`);
      return state;
    }
    // search the station for footprints
    const search = { at: to, round: state.round, by: i, found: footprint(state, to) };
    if (state.cfg.reports === 'now') report(state, search);
    else state.pending.push(search);
    advanceDetective(state, adj);
    return state;
  }

  /** Stations the current detective may roadblock: within cfg.blockRange cab stops, not a contact
   * site, not a detective's station, not already blocked. */
  function blockOptions(state, adj) {
    if (state.phase !== 'detectives' || state.winner) return [];
    const d = state.detectives[state.current];
    if (!d || !(d.roadblocks > 0)) return [];
    const taken = new Set([...state.sites, ...state.detectives.map((x) => x.pos), ...activeBlocks(state)]);
    return [...within(adj, d.pos, state.cfg.blockRange, ['cab'])].filter((s) => !taken.has(s)).sort((a, b) => a - b);
  }

  /** The current detective sets a roadblock instead of moving (no search this turn). */
  function placeRoadblock(state, adj, at) {
    if (state.phase !== 'detectives' || state.winner) throw new Error('It is not the detectives’ turn.');
    if (!blockOptions(state, adj).includes(at)) throw new Error('A roadblock can’t go there.');
    const i = state.current;
    const d = state.detectives[i];
    d.roadblocks--;
    const until = state.round + state.cfg.blockTurns;
    state.blocks.push({ at, by: i, round: state.round, until });
    const from = state.round + 1;
    state.events.push({
      round: state.round,
      text: `${d.name} set a roadblock at ${at}: the fugitive can't stop there on move${until > from ? `s ${from}–${until}` : ` ${from}`}.`,
    });
    advanceDetective(state, adj);
    return state;
  }

  /** Makes a search public. */
  function report(state, s) {
    state.searches.push(s);
    if (s.found === null) return;
    const ago = s.round - s.found;
    const doubt = doubtful(state, s.found);
    state.events.push({
      round: s.round,
      text: `${state.detectives[s.by].name} found footprints at ${s.at}: ` +
        (doubt ? `from move ${s.found}` : `the fugitive was here ${s.found === 0 ? 'at the start' : `on move ${s.found}`}`) +
        ` (${ago} move${ago === 1 ? '' : 's'} ago)` + (doubt ? ', when a false trail was laid. They may be fake.' : '.'),
    });
  }

  function flushReports(state) {
    for (const s of state.pending || []) report(state, s);
    state.pending = [];
  }

  function finish(state, winner, reason) {
    flushReports(state);
    state.phase = 'over';
    state.winner = winner;
    state.reason = reason;
    state.current = -1;
    state.double = null;
  }

  // ---------- Public-information helpers ----------

  /** Public: was a false trail laid on move r? Then footprints from that move may be fake. */
  const doubtful = (state, r) => r >= 1 && !!(state.log[r - 1] && state.log[r - 1].decoy);

  /** Public: move -> station for every past position everyone knows (contacts met, footprints
   * found from moves without a false trail). */
  function knownPositions(state) {
    const known = {};
    for (const s of state.searches) if (s.found !== null && !doubtful(state, s.found)) known[s.found] = s.at;
    for (const e of state.log) if (e.reveal) known[e.round] = e.pos;
    return known;
  }

  /** Public: footprints that may be fake: move -> the stations they were found on. */
  function doubtfulPrints(state) {
    const known = knownPositions(state);
    const out = {};
    for (const s of state.searches) {
      if (s.found === null || !doubtful(state, s.found) || known[s.found] !== undefined) continue;
      (out[s.found] = out[s.found] || []);
      if (!out[s.found].includes(s.at)) out[s.found].push(s.at);
    }
    return out;
  }

  /** Public: the most recent known position {pos, round, how: 'contact' | 'footprint'}, or null. */
  function lastKnown(state) {
    let best = null;
    const reveals = new Set(state.log.filter((e) => e.reveal).map((e) => e.round));
    for (const [r, pos] of Object.entries(knownPositions(state))) {
      const round = Number(r);
      if (!best || round > best.round) best = { pos, round, how: reveals.has(round) ? 'contact' : 'footprint' };
    }
    return best;
  }

  /** Public: sites shown not to be one of the fugitive's contacts (it surely stood there and met nobody). */
  function clearedSites(state) {
    const met = new Set(metSites(state));
    const known = knownPositions(state);
    const out = new Set();
    for (const s of state.searches) if (s.found !== null && known[s.found] === s.at && state.sites.includes(s.at) && !met.has(s.at)) out.add(s.at);
    return [...out].sort((a, b) => a - b);
  }

  /**
   * Public: where the fugitive could have been after each move, given the travel log, the
   * contacts met, every search (footprints found or not), and the stations detectives stood
   * on. Returns an array of sets, index = move number (0 = the start).
   *
   * A footprint from a move with a false trail is either real or the false trail. Either way
   * it lies within cfg.trailRange stops of the fugitive's previous station; two such
   * footprints from one move mean the fugitive was on one of them.
   */
  function possibleTrail(state, adj, map) {
    const fixed = {};
    const excluded = [];
    for (let r = 0; r <= state.round; r++) excluded.push(new Set());
    for (const [r, at] of Object.entries(knownPositions(state))) fixed[r] = at;
    for (const s of state.searches) {
      // nobody was caught at s.at after move s.round, and the fugitive wasn't there after its last visit
      const from = s.found !== null ? s.found + 1 : state.cfg.trail ? Math.max(0, Math.ceil(s.round - state.cfg.trail)) : 0;
      for (let r = from; r <= Math.min(s.round, state.round); r++) excluded[r].add(s.at);
    }
    for (const e of state.log) for (const b of e.blocked || []) excluded[e.round].add(b);
    const maybe = doubtfulPrints(state);
    const ok = (r, id) => (fixed[r] !== undefined ? fixed[r] === id : !excluded[r].has(id));
    let set = new Set(fugitiveStarts(state, adj, map).filter((s) => ok(0, s)));
    const trail = [set];
    for (const entry of state.log) {
      const types = entry.ticket === 'secret' ? TRANSPORTS : [entry.ticket];
      const prints = maybe[entry.round] || [];
      // the previous station must be within reach of every doubtful footprint from this move
      const near = prints.map((p) => within(adj, p, state.cfg.trailRange));
      const next = new Set();
      for (const s of set) {
        if (!near.every((n) => n.has(s))) continue;
        for (const t of types) for (const nb of adj[s][t]) if (ok(entry.round, nb) && (prints.length < 2 || prints.includes(nb))) next.add(nb);
      }
      set = next;
      trail.push(set);
    }
    return trail;
  }

  /** Public: stations the fugitive could be at right now. */
  function possibleLocations(state, adj, map) {
    const trail = possibleTrail(state, adj, map);
    const set = trail[trail.length - 1];
    for (const d of state.detectives) set.delete(d.pos);
    return [...set].sort((a, b) => a - b);
  }

  return {
    DEFAULTS,
    TRANSPORTS,
    fugitiveStarts,
    hops,
    shortestRoute,
    activeBlocks,
    blockOptions,
    placeRoadblock,
    DETECTIVE_TICKETS,
    FUGITIVE_TICKETS,
    buildAdjacency,
    placeObjectives,
    createGame,
    clone,
    fugitiveMoves,
    detectiveMoves,
    canUseDouble,
    useDouble,
    moveFugitive,
    moveDetective,
    exitsOpen,
    decoyOptions,
    doubtful,
    doubtfulPrints,
    unmetContacts,
    lastVisit,
    knownPositions,
    lastKnown,
    clearedSites,
    possibleTrail,
    possibleLocations,
  };
});
