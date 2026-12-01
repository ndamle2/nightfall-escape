/*
 * Bot-vs-bot simulation for the escape rules, on every city.
 *
 *   node tools/simulate.js [games per city] [--dets 3,4,5] [--seed N]
 *                          [--w '{"guardSite":3}']     bot weight overrides (js/bots.js W)
 *                          [--cfg '{"trail":6}']       rule overrides (js/engine.js DEFAULTS)
 *
 * Prints, per detective count: how often each side wins and how (escaped, caught, dawn,
 * cornered), plus contacts met, footprints found and game length.
 */
'use strict';
const E = require('../js/engine.js');
const Bots = require('../js/bots.js');
const { loadMaps } = require('./genmap.js');

const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(name);
  return i >= 0 ? args.splice(i, 2)[1] : dflt;
};
const dets = opt('--dets', '3,4,5').split(',').map(Number);
const weights = JSON.parse(opt('--w', '{}'));
const cfg = JSON.parse(opt('--cfg', '{}'));
let seed = Number(opt('--seed', 1));
const games = Number(args[0] || 40);

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function playOne(map, adj, ctx, n, rng) {
  const g = E.createGame(map, adj, {
    rng,
    cfg,
    detectives: Array.from({ length: n }, (_, i) => ({ name: `D${i + 1}`, color: '#000' })),
  });
  let guard = 0;
  while (!g.winner) {
    if (++guard > 500) throw new Error('game did not end');
    if (g.phase === 'fugitive') {
      for (const a of Bots.fugitiveTurn(g, ctx, rng)) {
        if (a.type === 'double') E.useDouble(g);
        else E.moveFugitive(g, adj, a.to, a.ticket, a.decoy ?? null);
      }
    } else {
      if (g.current === 0) {
        g.candSum = (g.candSum || 0) + E.possibleLocations(g, adj, map).length;
        g.candN = (g.candN || 0) + 1;
      }
      const m = Bots.detectiveMove(g, ctx, rng);
      if (m.type === 'block') E.placeRoadblock(g, adj, m.at);
      else E.moveDetective(g, adj, m.to, m.ticket);
    }
  }
  return g;
}

const maps = loadMaps();
const t0 = Date.now();
for (const n of dets) {
  const tally = { blocks: 0, route: 0, decoys: 0, fooled: 0, cands: 0, fugitive: 0, escaped: 0, caught: 0, dawn: 0, cornered: 0, met: 0, prints: 0, rounds: 0, games: 0 };
  const byMap = {};
  for (const { key, data: map } of maps) {
    const adj = E.buildAdjacency(map);
    const ctx = Bots.context(map, adj, weights);
    byMap[key] = 0;
    for (let k = 0; k < games; k++) {
      const g = playOne(map, adj, ctx, n, mulberry32(seed + k * 7919 + n * 104729));
      tally.games++;
      tally.met += g.met.length;
      tally.blocks += g.blocks.length;
      tally.route += g.fugitive.route;
      tally.decoys += g.fugitive.decoys.length;
      tally.fooled += g.searches.filter((s) => s.found !== null && g.fugitive.decoys.some((d) => d.at === s.at && d.round === s.found)).length;
      tally.prints += g.searches.filter((s) => s.found !== null).length;
      tally.rounds += g.round;
      tally.cands += g.candSum / Math.max(1, g.candN);
      if (g.winner === 'fugitive') { tally.fugitive++; tally.escaped++; byMap[key]++; }
      else if (/caught/.test(g.reason)) tally.caught++;
      else if (/Dawn/.test(g.reason)) tally.dawn++;
      else tally.cornered++;
    }
  }
  const pct = (x) => `${((100 * x) / tally.games).toFixed(1)}%`;
  console.log(
    `${n} detectives, ${tally.games} games: fugitive escapes ${pct(tally.fugitive)} | caught ${pct(tally.caught)}, ` +
      `dawn ${pct(tally.dawn)}, cornered ${pct(tally.cornered)} | route ${(tally.route / tally.games).toFixed(1)}, roadblocks ${(tally.blocks / tally.games).toFixed(2)}, contacts met ${(tally.met / tally.games).toFixed(2)}, false trails ${(tally.decoys / tally.games).toFixed(2)} (found ${(tally.fooled / tally.games).toFixed(2)}), ` +
      `footprints found ${(tally.prints / tally.games).toFixed(1)}, moves ${(tally.rounds / tally.games).toFixed(1)}, ` +
      `possible stations ${(tally.cands / tally.games).toFixed(1)}`
  );
  console.log('   escapes by city: ' + Object.entries(byMap).map(([k, v]) => `${k} ${((100 * v) / games).toFixed(0)}%`).join(', '));
}
console.error(`(${((Date.now() - t0) / 1000).toFixed(1)} s)`);
