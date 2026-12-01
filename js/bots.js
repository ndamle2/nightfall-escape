/*
 * Nightfall Run (escape rules): computer players.
 *
 *   fugitive    sees everything. Plans the shortest route through the contacts it still
 *               needs and on to an exit, and weighs progress along it against danger (moves
 *               to the nearest detective, judged harder when the move reveals it). Considers
 *               every single move and, when a double is in hand, every pair of moves.
 *               Lays a false trail when a detective is close or it was just seen, pointing
 *               away from where it really went.
 *   detectives  use only public information (Engine.possibleTrail / possibleLocations).
 *               Step onto a possible station when one is in reach; otherwise minimise a
 *               team score: closing in on the possible stations, covering the sites and
 *               exits the fugitive could reach soonest (credited once per target to the
 *               nearest detective, so the team spreads over them), and searching stations
 *               on the fugitive's likely trail for footprints.
 *
 * W holds the weights; tools/simulate.js passes overrides for tuning.
 */
(function (root, factory) {
  const api = factory(root.Engine || (typeof require === 'function' ? require('./engine.js') : null));
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.Bots = api;
})(typeof self !== 'undefined' ? self : this, function (E) {
  'use strict';

  const INF = 99;
  const TYPES = ['cab', 'tram', 'metro'];
  const maskOf = (t) => (t.cab > 0 ? 1 : 0) | (t.tram > 0 ? 2 : 0) | (t.metro > 0 ? 4 : 0);

  const W = {
    // fugitive
    caught: 120, // times the chance a detective steps onto it next turn
    closeSeen: 18, // revealing itself 2 moves from a detective
    safe: 3, // per move of distance to the nearest detective (capped at 4)
    progress: 5, // per move of route left
    rush: 6, // extra per move of route left when time is short
    late: 25, // the route no longer fits before dawn
    doubleCost: 22,
    guarded: 3, // extra route cost of a contact or exit a detective stands next to
    trailNear: 3, // lay a false trail when a detective is this close (or right after a contact)
    // detectives
    chase: 1,
    guardSite: 2.2,
    guardExit: [0.6, 0.9, 2.2, 4.5], // by contacts met
    search: 1.6,
    spread: 0.75,
    block: 1.6, // set a roadblock when it is worth at least this (see blockValue)
  };

  /** dist[mask][u][v]: fewest moves u→v using only the ticket types in mask. */
  function buildDistances(map, adj) {
    const ids = map.stations.map((s) => s.id);
    const dist = {};
    for (let mask = 1; mask < 8; mask++) {
      const ts = TYPES.filter((_, i) => mask & (1 << i));
      const table = {};
      for (const src of ids) {
        const d = { [src]: 0 };
        let frontier = [src];
        while (frontier.length) {
          const next = [];
          for (const u of frontier) for (const t of ts) for (const v of adj[u][t]) {
            if (d[v] === undefined) { d[v] = d[u] + 1; next.push(v); }
          }
          frontier = next;
        }
        table[src] = d;
      }
      dist[mask] = table;
    }
    return dist;
  }

  function context(map, adj, weights) {
    return { map, adj, dist: buildDistances(map, adj), w: { ...W, ...(weights || {}) } };
  }

  const dd = (ctx, mask, u, v) => (mask ? ctx.dist[mask][u][v] ?? INF : INF);
  const fd = (ctx, u, v) => ctx.dist[7][u][v] ?? INF; // the fugitive's distance (any line)

  function richestTicket(tickets, options) {
    let best = null;
    for (const t of options) if (t !== 'secret' && (best === null || tickets[t] > tickets[best])) best = t;
    return best || 'secret';
  }

  /**
   * Moves left on the fugitive's best route: through `need` of `contacts`, then to an exit.
   * extra: station -> added cost (a detective standing guard nearby).
   */
  function routeLength(ctx, pos, contacts, need, exits, extra = {}) {
    const toExit = (p) => Math.min(...exits.map((e) => fd(ctx, p, e) + (extra[e] || 0)));
    if (need <= 0) return toExit(pos);
    let best = INF;
    const go = (p, left, k, len) => {
      if (len >= best) return;
      if (k === 0) { best = Math.min(best, len + toExit(p)); return; }
      for (let i = 0; i < left.length; i++) {
        go(left[i], left.filter((_, j) => j !== i), k - 1, len + fd(ctx, p, left[i]) + (extra[left[i]] || 0));
      }
    };
    go(pos, contacts, Math.min(need, contacts.length), 0);
    return best;
  }

  /** Targets with a detective on or next to them cost more to reach. */
  function guardCosts(g, ctx, targets) {
    const extra = {};
    for (const t of targets) {
      const near = Math.min(...g.detectives.map((d) => dd(ctx, maskOf(d.tickets), d.pos, t)));
      if (near <= 1) extra[t] = ctx.w.guarded;
      else if (near === 2) extra[t] = ctx.w.guarded / 3;
    }
    return extra;
  }

  /** How good a position is for the fugitive. seen: its station was revealed this turn. */
  function fugitiveValue(g, ctx, seen, rng) {
    const w = ctx.w;
    if (g.winner === 'fugitive') return 1e6;
    if (g.winner === 'detectives') return -1e6;
    const pos = g.fugitive.pos;
    const danger = Math.min(...g.detectives.map((d) => dd(ctx, maskOf(d.tickets), d.pos, pos)));
    // the chance a detective steps onto it next turn: each detective that can reach it picks
    // among the possible stations it can reach (all of them once its station is revealed)
    let pCatch = 0;
    if (danger <= 1) {
      const cands = seen ? [pos] : E.possibleLocations(g, ctx.adj, ctx.map);
      let miss = 1;
      for (const d of g.detectives) {
        const mask = maskOf(d.tickets);
        if (dd(ctx, mask, d.pos, pos) !== 1) continue;
        const inReach = cands.filter((c) => dd(ctx, mask, d.pos, c) === 1).length;
        miss *= 1 - 1 / Math.max(1, inReach);
      }
      pCatch = 1 - miss;
    }
    let v = -w.caught * pCatch;
    if (danger === 2 && seen) v -= w.closeSeen;
    v += w.safe * Math.min(danger, 4);
    // safe exits: neighbours no detective can reach next turn
    let exits = 0;
    for (const t of E.TRANSPORTS) for (const nb of ctx.adj[pos][t]) {
      if (g.detectives.every((d) => dd(ctx, maskOf(d.tickets), d.pos, nb) >= 2)) exits++;
    }
    v += Math.min(exits, 6) * 0.6;
    const need = g.cfg.needed - g.met.length;
    const unmet = E.unmetContacts(g);
    const route = routeLength(ctx, pos, unmet, need, g.exits, guardCosts(g, ctx, [...unmet, ...g.exits]));
    const left = g.cfg.maxRounds - g.round;
    const slack = left - route;
    v -= w.progress * route;
    if (slack < 4) v -= w.rush * route;
    if (slack < 0) v -= w.late;
    return v + rng() * 0.8;
  }

  /** Picks the ticket for a fugitive step: a secret right after a reveal, else the most plentiful. */
  function pickTicket(g, move, seenNow) {
    if (move.tickets.length === 1) return move.tickets[0];
    const last = g.log[g.log.length - 1];
    if ((seenNow || (last && last.reveal)) && move.tickets.includes('secret')) return 'secret';
    return richestTicket(g.fugitive.tickets, move.tickets);
  }

  /** The fugitive's whole turn as actions: [{type:'double'}?, {to, ticket}, ...]. */
  function fugitiveTurn(game, ctx, rng = Math.random) {
    const { adj } = ctx;
    const step = (g, m) => {
      const h = E.clone(g);
      const t = pickTicket(h, m, false);
      E.moveFugitive(h, adj, m.to, t);
      return { h, act: { to: m.to, ticket: t }, seen: h.log[h.log.length - 1].reveal };
    };
    let best = null;
    for (const m of E.fugitiveMoves(game, adj)) {
      const s = step(game, m);
      const v = fugitiveValue(s.h, ctx, s.seen, rng);
      if (!best || v > best.v) best = { v, acts: [s.act] };
    }
    if (E.canUseDouble(game)) {
      const g0 = E.clone(game);
      E.useDouble(g0);
      for (const m1 of E.fugitiveMoves(g0, adj)) {
        const s1 = step(g0, m1);
        if (s1.h.winner) {
          const v = fugitiveValue(s1.h, ctx, s1.seen, rng) - ctx.w.doubleCost;
          if (!best || v > best.v) best = { v, acts: [{ type: 'double' }, s1.act] };
          continue;
        }
        for (const m2 of E.fugitiveMoves(s1.h, adj)) {
          const s2 = step(s1.h, m2);
          const v = fugitiveValue(s2.h, ctx, s1.seen || s2.seen, rng) - ctx.w.doubleCost;
          if (!best || v > best.v) best = { v, acts: [{ type: 'double' }, s1.act, s2.act] };
        }
      }
    }
    return best ? addDecoys(game, ctx, best.acts, rng) : [];
  }

  /**
   * Adds a false trail to one step of the turn, if one is worth laying: when the fugitive was
   * just seen (a contact) or a detective is close. It goes away from the real station, next to
   * a detective, where it will be found.
   */
  function addDecoys(game, ctx, acts, rng) {
    if (!(game.fugitive.tickets.trail > 0)) return acts;
    const h = E.clone(game);
    for (const a of acts) {
      if (a.type === 'double') { E.useDouble(h); continue; }
      const last = h.log[h.log.length - 1];
      const near = Math.min(...h.detectives.map((d) => dd(ctx, maskOf(d.tickets), d.pos, a.to)));
      const opts = E.decoyOptions(h, ctx.adj, a.to);
      if (opts.length && ((last && last.reveal) || near <= ctx.w.trailNear)) {
        let best = null, bv = -Infinity;
        for (const o of opts) {
          const seen = Math.min(...h.detectives.map((d) => fd(ctx, d.pos, o)));
          // away from the real station, but where a detective will soon search
          const v = Math.min(fd(ctx, a.to, o), 3) - 1.5 * Math.max(seen - 1, 0) + rng();
          if (v > bv) { bv = v; best = o; }
        }
        a.decoy = best;
        return acts;
      }
      E.moveFugitive(h, ctx.adj, a.to, a.ticket);
      if (h.winner) break;
    }
    return acts;
  }

  /** The current detective's move {to, ticket}, from public information only. */
  function detectiveMove(game, ctx, rng = Math.random) {
    const g = game;
    const { adj, map, w } = ctx;
    const me = g.current;
    const d = g.detectives[me];
    const trail = E.possibleTrail(g, adj, map);
    const cands = [...trail[trail.length - 1]].filter((c) => !g.detectives.some((x) => x.pos === c));
    const candSet = new Set(cands);

    // stations worth searching: where the fugitive may have been in the last few moves
    const searched = new Set(g.searches.map((s) => s.at));
    const trailSet = new Set();
    for (let r = Math.max(0, trail.length - 7); r < trail.length - 1; r++) {
      if (trail[r].size <= 30) for (const s of trail[r]) if (!searched.has(s)) trailSet.add(s);
    }

    // targets the fugitive may head for, weighted by how soon it could get there
    const met = g.met.length;
    const metSet = new Set(g.met.map((m) => m.site));
    const cleared = new Set(E.clearedSites(g));
    const targets = [];
    const threat = (t) => {
      let mn = INF;
      for (const c of cands) mn = Math.min(mn, fd(ctx, c, t));
      return mn;
    };
    if (met < g.cfg.needed) {
      for (const s of g.sites) if (!metSet.has(s) && !cleared.has(s)) targets.push({ at: s, w: w.guardSite * Math.exp(-threat(s) / 2.5) });
    }
    const gx = w.guardExit[Math.min(met, w.guardExit.length - 1)];
    for (const e of g.exits) targets.push({ at: e, w: gx * Math.exp(-threat(e) / 3) });
    const others = g.detectives.filter((_, j) => j !== me);

    let best = null;
    let bestScore = Infinity;
    for (const m of E.detectiveMoves(g, adj, me)) {
      const t = richestTicket(d.tickets, m.tickets);
      const mask = maskOf({ ...d.tickets, [t]: d.tickets[t] - 1 });
      let score = 0;
      if (candSet.has(m.to)) score = -1000 - 10 / cands.length;
      else if (cands.length) {
        let mn = INF, sum = 0;
        for (const c of cands) { const x = dd(ctx, mask, m.to, c); mn = Math.min(mn, x); sum += Math.min(x, 12); }
        score += w.chase * (3 * mn + sum / cands.length);
      }
      // team cover: each target counts at the distance of its nearest detective
      for (const tg of targets) {
        let cover = dd(ctx, mask, m.to, tg.at);
        for (const o of others) cover = Math.min(cover, dd(ctx, maskOf(o.tickets), o.pos, tg.at));
        score += tg.w * Math.min(cover, 6);
      }
      if (trailSet.has(m.to)) score -= w.search;
      for (const o of others) if (dd(ctx, 7, m.to, o.pos) <= 1) score += w.spread;
      score += rng() * 0.1;
      if (score < bestScore) { bestScore = score; best = { to: m.to, ticket: t }; }
    }
    // a roadblock instead, unless this move might catch the fugitive
    if (bestScore > -1000 && cands.length && cands.length <= 12) {
      let bb = null, bv = -Infinity;
      for (const b of E.blockOptions(g, adj)) {
        const v = blockValue(g, ctx, b, cands, threat) + rng() * 0.05;
        if (v > bv) { bv = v; bb = b; }
      }
      if (bb !== null && bv >= w.block) return { type: 'block', at: bb };
    }
    return best;
  }

  /**
   * How much a roadblock at b hurts the fugitive: the share of its possible stations that could
   * step onto b next, more when few moves are open to it; and an open exit it could reach soon.
   */
  function blockValue(g, ctx, b, cands, threat) {
    const { adj } = ctx;
    let next = 0, squeeze = 0;
    for (const c of cands) {
      const nbs = new Set(E.TRANSPORTS.flatMap((t) => adj[c][t]));
      if (!nbs.has(b)) continue;
      next++;
      squeeze += 1 / nbs.size;
    }
    let v = (2 * next) / cands.length + 2 * squeeze / cands.length;
    if (g.exits.includes(b) && g.met.length >= g.cfg.needed) v += 3 * Math.exp(-(threat(b) - 1) / 1.5);
    return v;
  }

  return { W, context, fugitiveTurn, detectiveMove, routeLength };
});
