/* Rules-engine tests for the escape rules.  Run: node tests/engine.test.js */
'use strict';
const assert = require('assert');
const E = require('../js/engine.js');
const Bots = require('../js/bots.js');
const { loadMaps } = require('../tools/genmap.js');
const MAPS = loadMaps();

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log('  ✓', name);
  } catch (err) {
    console.error('  ✗', name);
    console.error(err);
    process.exitCode = 1;
  }
}

// A tiny hand-made map:
//   1 -cab- 2 -cab- 3 -cab- 4 -cab- 5 -cab- 6 -cab- 7 -cab- 8 -cab- 9 -cab- 10
//   1 =tram= 3 =tram= 5,   2 ~metro~ 6,   4 ~ferry~ 6
const tiny = {
  width: 100,
  height: 10,
  stations: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((id) => ({ id, x: id * 10, y: 5 })),
  edges: [
    ...[[1, 2], [2, 3], [3, 4], [4, 5], [5, 6], [6, 7], [7, 8], [8, 9], [9, 10]].map(([a, b]) => ({ a, b, type: 'cab' })),
    { a: 1, b: 3, type: 'tram' },
    { a: 3, b: 5, type: 'tram' },
    { a: 2, b: 6, type: 'metro' },
    { a: 4, b: 6, type: 'ferry' },
  ],
  starts: [1, 4, 8, 10],
};
const adj = E.buildAdjacency(tiny);

/** Fugitive at fpos, detectives at dets; sites 3, 5, 7 (contacts 3 and 5, need 2); exit 9. */
function tinyGame(fpos, dets, cfg = {}) {
  return E.createGame(tiny, adj, {
    fugitiveName: 'F',
    fugitiveStart: fpos,
    detectives: dets.map((p, i) => ({ name: `D${i + 1}`, color: '#000', start: p })),
    sites: [3, 5, 7],
    exits: [9],
    contacts: [3, 5],
    cfg: { needed: 2, starts: 'fixed', ...cfg },
  });
}

console.log('Escape rules');

test('ending a move on a contact meets it, publicly, and hands over a double move', () => {
  const g = tinyGame(4, [10]);
  E.moveFugitive(g, adj, 3, 'cab');
  assert.deepStrictEqual(g.met, [{ site: 3, round: 1 }]);
  assert.strictEqual(g.log[0].contact, true);
  assert.strictEqual(g.fugitive.tickets.double, 3);
  assert.deepStrictEqual(E.knownPositions(g), { 1: 3 });
  assert.deepStrictEqual(E.lastKnown(g), { pos: 3, round: 1, how: 'contact' });
});

test('a site that is not one of its contacts does nothing', () => {
  const g = tinyGame(8, [1]);
  E.moveFugitive(g, adj, 7, 'cab');
  assert.deepStrictEqual(g.met, []);
  assert.strictEqual(g.log[0].contact, false);
});

test('meeting the same contact twice counts once', () => {
  const g = tinyGame(4, [10]);
  E.moveFugitive(g, adj, 3, 'cab');
  E.moveDetective(g, adj, 9, 'cab');
  E.moveFugitive(g, adj, 4, 'cab');
  E.moveDetective(g, adj, 10, 'cab');
  E.moveFugitive(g, adj, 3, 'cab');
  assert.strictEqual(g.met.length, 1);
});

test('exits are closed until enough contacts are met, then landing on one wins', () => {
  const g = tinyGame(8, [1]);
  E.moveFugitive(g, adj, 9, 'cab');
  assert.strictEqual(g.winner, null, 'a closed exit is just a station');
  const h = tinyGame(4, [10]);
  h.met = [{ site: 3, round: 0 }, { site: 5, round: 0 }];
  h.fugitive.pos = 8;
  E.moveFugitive(h, adj, 9, 'cab');
  assert.strictEqual(h.winner, 'fugitive');
  assert.match(h.reason, /exit 9/);
});

test('escaping on the first step of a double move ends the game at once', () => {
  const g = tinyGame(8, [1]);
  g.met = [{ site: 3, round: 0 }, { site: 5, round: 0 }];
  E.useDouble(g);
  E.moveFugitive(g, adj, 9, 'cab');
  assert.strictEqual(g.winner, 'fugitive');
  assert.strictEqual(g.phase, 'over');
});

test('dawn: the detectives win when the last move ends with the fugitive in the city', () => {
  const g = tinyGame(4, [10], { maxRounds: 2 });
  E.moveFugitive(g, adj, 5, 'cab'); // contact
  E.moveDetective(g, adj, 9, 'cab');
  E.moveFugitive(g, adj, 6, 'cab');
  assert.strictEqual(g.winner, null);
  E.moveDetective(g, adj, 10, 'cab');
  assert.strictEqual(g.winner, 'detectives');
  assert.match(g.reason, /Dawn/);
});

test('landing on the fugitive still catches it', () => {
  const g = tinyGame(8, [10]);
  E.moveFugitive(g, adj, 9, 'cab');
  E.moveDetective(g, adj, 9, 'cab');
  assert.strictEqual(g.winner, 'detectives');
});

console.log('Footprints');

test('a search finds the last move the fugitive stood on a station', () => {
  const g = tinyGame(4, [10]);
  E.moveFugitive(g, adj, 5, 'cab'); // 1
  E.moveDetective(g, adj, 9, 'cab');
  E.moveFugitive(g, adj, 6, 'cab'); // 2
  E.moveDetective(g, adj, 8, 'cab');
  E.moveFugitive(g, adj, 2, 'metro'); // 3
  E.moveDetective(g, adj, 7, 'cab');
  E.moveFugitive(g, adj, 1, 'cab'); // 4
  E.moveDetective(g, adj, 6, 'cab'); // footprints from move 2
  const s = g.searches[g.searches.length - 1];
  assert.deepStrictEqual(s, { at: 6, round: 4, by: 0, found: 2 });
  assert.strictEqual(E.knownPositions(g)[2], 6);
  assert.match(g.events[g.events.length - 1].text, /on move 2 \(2 moves ago\)/);
});

test('a search finds the start station, and an empty station finds nothing', () => {
  const g = tinyGame(8, [1]);
  E.moveFugitive(g, adj, 9, 'cab'); // 1
  E.moveDetective(g, adj, 2, 'cab');
  assert.strictEqual(g.searches[0].found, null);
  E.moveFugitive(g, adj, 10, 'cab'); // 2
  E.moveDetective(g, adj, 6, 'metro');
  E.moveFugitive(g, adj, 9, 'cab'); // 3
  E.moveDetective(g, adj, 7, 'cab');
  E.moveFugitive(g, adj, 10, 'cab'); // 4
  E.moveDetective(g, adj, 8, 'cab');
  assert.strictEqual(g.searches[g.searches.length - 1].found, 0);
  assert.match(g.events[g.events.length - 1].text, /at the start/);
});

test('footprints fade with cfg.trail', () => {
  const g = tinyGame(4, [10], { trail: 1 });
  E.moveFugitive(g, adj, 5, 'cab'); // 1 (contact)
  E.moveDetective(g, adj, 9, 'cab');
  E.moveFugitive(g, adj, 6, 'cab'); // 2
  E.moveDetective(g, adj, 8, 'cab');
  E.moveFugitive(g, adj, 7, 'cab'); // 3
  E.moveDetective(g, adj, 9, 'cab');
  E.moveFugitive(g, adj, 6, 'cab'); // 4
  E.moveDetective(g, adj, 8, 'cab');
  E.moveFugitive(g, adj, 5, 'cab'); // 5
  // 7 was visited on move 3, two moves ago: faded
  E.moveDetective(g, adj, 7, 'cab');
  assert.strictEqual(g.searches[g.searches.length - 1].found, null);
});

test("reports 'end' holds search results until every detective has moved", () => {
  const g = tinyGame(4, [10, 8], { reports: 'end' });
  E.moveFugitive(g, adj, 5, 'cab');
  E.moveDetective(g, adj, 9, 'cab');
  assert.strictEqual(g.searches.length, 0);
  assert.strictEqual(g.pending.length, 1);
  E.moveDetective(g, adj, 7, 'cab');
  assert.strictEqual(g.searches.length, 2);
  assert.strictEqual(g.pending.length, 0);
});

test('cleared sites: the fugitive stood there and met nobody', () => {
  const g = tinyGame(8, [1]);
  E.moveFugitive(g, adj, 7, 'cab'); // 1: site 7, not a contact
  E.moveDetective(g, adj, 2, 'cab');
  E.moveFugitive(g, adj, 8, 'cab'); // 2
  E.moveDetective(g, adj, 6, 'metro');
  E.moveFugitive(g, adj, 9, 'cab'); // 3
  assert.deepStrictEqual(E.clearedSites(g), []);
  E.moveDetective(g, adj, 7, 'cab'); // footprints from move 1
  assert.deepStrictEqual(E.clearedSites(g), [7]);
});

console.log('False trails');

test('a false trail goes within 2 stops of the station the fugitive leaves, and costs a card', () => {
  const g = tinyGame(4, [10]);
  assert.strictEqual(g.fugitive.tickets.trail, 2);
  // from 4: 3, 5, 6 (ferry) one stop away; 1, 2, 7 two. Not 5, where it really goes.
  assert.deepStrictEqual(E.decoyOptions(g, adj, 5), [1, 2, 3, 6, 7]);
  assert.deepStrictEqual(E.decoyOptions(tinyGame(4, [10], { trailRange: 1 }), adj, 5), [3, 6]);
  assert.deepStrictEqual(E.decoyOptions(tinyGame(4, [7]), adj, 5), [1, 2, 3, 6], 'not on a detective');
  assert.throws(() => E.moveFugitive(g, adj, 5, 'cab', 9), /false trail/); // too far
  assert.throws(() => E.moveFugitive(g, adj, 5, 'cab', 5), /false trail/); // not where it really goes
  E.moveFugitive(g, adj, 5, 'cab', 3);
  assert.strictEqual(g.fugitive.tickets.trail, 1);
  assert.deepStrictEqual(g.fugitive.decoys, [{ at: 3, round: 1 }]);
  assert.strictEqual(g.log[0].decoy, true);
  assert.match(g.events.map((e) => e.text).join(' '), /laid a false trail on move 1/);
  const none = tinyGame(4, [10], { falseTrails: 0 });
  assert.deepStrictEqual(E.decoyOptions(none, adj, 5, 'cab'), []);
});

test('a search finds the false trail, flagged as doubtful, and it pins nothing', () => {
  const g = tinyGame(8, [1]);
  E.moveFugitive(g, adj, 9, 'cab', 7); // really 9; false trail at 7
  E.moveDetective(g, adj, 2, 'cab');
  E.moveFugitive(g, adj, 10, 'cab'); // 2
  E.moveDetective(g, adj, 6, 'metro');
  E.moveFugitive(g, adj, 9, 'cab'); // 3
  E.moveDetective(g, adj, 7, 'cab'); // finds the false trail
  assert.strictEqual(g.searches[g.searches.length - 1].found, 1);
  assert.match(g.events[g.events.length - 1].text, /may be fake/);
  assert.deepStrictEqual(E.knownPositions(g), {});
  assert.strictEqual(E.lastKnown(g), null);
  assert.deepStrictEqual(E.clearedSites(g), [], 'a doubtful footprint clears no site');
  assert.deepStrictEqual(E.doubtfulPrints(g), { 1: [7] });
  // the deduction keeps both stories: at 7, or one cab ride from a start that reaches 7
  assert.ok(E.possibleTrail(g, adj, tiny)[1].has(9));
  assert.ok(E.possibleLocations(g, adj, tiny).includes(9));
});

test('a doubtful footprint still needs the previous station to be near it', () => {
  // starts open to the fugitive: 1, 4, 8. A footprint at 9 from move 1 (real, or a false trail
  // within 1 stop) means it started at 8; it then went to 7 or 9.
  const g = tinyGame(8, [10], { trailRange: 1 });
  E.moveFugitive(g, adj, 7, 'cab', 9);
  E.moveDetective(g, adj, 9, 'cab');
  assert.deepStrictEqual([...E.possibleTrail(g, adj, tiny)[1]].sort((a, b) => a - b), [7, 9]);
  assert.deepStrictEqual(E.possibleLocations(g, adj, tiny), [7]); // a detective stands on 9 now
});

test('two footprints from one move: the fugitive was on one of them', () => {
  const g = tinyGame(8, [10, 5]);
  E.moveFugitive(g, adj, 7, 'cab', 9); // really 7 (not a contact); false trail at 9
  E.moveDetective(g, adj, 9, 'cab'); // move 1 at 9
  E.moveDetective(g, adj, 6, 'cab'); // nothing
  E.moveFugitive(g, adj, 8, 'cab'); // 2
  E.moveDetective(g, adj, 10, 'cab');
  E.moveDetective(g, adj, 7, 'cab'); // move 1 at 7 as well: one of them is fake
  assert.deepStrictEqual(E.doubtfulPrints(g), { 1: [9, 7] });
  assert.deepStrictEqual([...E.possibleTrail(g, adj, tiny)[1]].sort((a, b) => a - b), [7, 9]);
  assert.deepStrictEqual(E.possibleLocations(g, adj, tiny), [8]);
});

test('a contact on the same move shows the footprint elsewhere was the fake', () => {
  const g = tinyGame(4, [10]);
  E.moveFugitive(g, adj, 3, 'cab', 5); // contact at 3, false trail at 5
  E.moveDetective(g, adj, 9, 'cab');
  E.moveFugitive(g, adj, 2, 'cab');
  E.moveDetective(g, adj, 8, 'cab');
  E.moveFugitive(g, adj, 1, 'cab');
  E.moveDetective(g, adj, 7, 'cab');
  E.moveFugitive(g, adj, 2, 'cab');
  E.moveDetective(g, adj, 6, 'cab');
  E.moveFugitive(g, adj, 1, 'cab');
  E.moveDetective(g, adj, 5, 'cab'); // the false trail, from move 1
  assert.deepStrictEqual(E.knownPositions(g)[1], 3);
  assert.deepStrictEqual(E.doubtfulPrints(g), {});
  assert.ok(E.possibleLocations(g, adj, tiny).includes(1));
});

console.log('Roadblocks');

test('a roadblock: within 2 stops, never on a site, uses the move, and stops the fugitive for 3 moves', () => {
  const g = tinyGame(8, [10]);
  E.moveFugitive(g, adj, 7, 'cab'); // move 1
  assert.deepStrictEqual(E.blockOptions(g, adj), [8, 9]); // 10 is the detective's own station
  assert.throws(() => E.placeRoadblock(g, adj, 7), /can’t go there/); // a contact site
  E.placeRoadblock(g, adj, 8);
  assert.strictEqual(g.detectives[0].pos, 10, 'no move');
  assert.strictEqual(g.detectives[0].roadblocks, 0);
  assert.strictEqual(g.searches.length, 0, 'no search');
  assert.strictEqual(g.phase, 'fugitive');
  assert.match(g.events.at(-1).text, /roadblock at 8.*moves 2–4/);
  const only6 = () => assert.deepStrictEqual(E.fugitiveMoves(g, adj).map((m) => m.to), [6]);
  only6();
  E.moveFugitive(g, adj, 6, 'cab'); // move 2
  E.moveDetective(g, adj, 9, 'cab');
  E.moveFugitive(g, adj, 7, 'cab'); // move 3
  assert.deepStrictEqual(E.blockOptions(g, adj), [], 'one roadblock each');
  E.moveDetective(g, adj, 10, 'cab');
  only6(); // move 4: still blocked
  E.moveFugitive(g, adj, 6, 'cab');
  E.moveDetective(g, adj, 9, 'cab');
  assert.deepStrictEqual(E.activeBlocks(g), [], 'lifted after move 4');
  E.moveFugitive(g, adj, 7, 'cab'); // move 5
  E.moveDetective(g, adj, 10, 'cab');
  assert.ok(E.fugitiveMoves(g, adj).some((m) => m.to === 8));
  // the deduction knows the fugitive was never on 8 during the block
  const trail = E.possibleTrail(g, adj, tiny);
  for (const r of [2, 3, 4]) assert.ok(!trail[r].has(8), `move ${r}`);
});

test('a roadblock can corner the fugitive', () => {
  const g = tinyGame(8, [10, 6]);
  E.moveFugitive(g, adj, 7, 'cab'); // between 6 (a detective) and 8
  E.placeRoadblock(g, adj, 8); // D1
  E.moveDetective(g, adj, 5, 'cab'); // D2 steps away from 6...
  assert.strictEqual(g.winner, null, '...so 6 is open again');
  const h = tinyGame(8, [10, 2]);
  E.moveFugitive(h, adj, 7, 'cab');
  E.placeRoadblock(h, adj, 8);
  E.moveDetective(h, adj, 6, 'metro');
  assert.strictEqual(h.winner, 'detectives');
  assert.match(h.reason, /surrounded/);
});

console.log('Deals');

test('deals are re-dealt until the shortest route is 11–15 moves', () => {
  let rngState = 5;
  const rng = () => ((rngState = (rngState * 16807) % 2147483647) / 2147483647);
  let fair = 0, total = 0;
  for (const { data: map } of MAPS) {
    const a = E.buildAdjacency(map);
    for (let k = 0; k < 30; k++) {
      const g = E.createGame(map, a, { rng, detectives: [0, 1, 2, 3].map((i) => ({ name: `D${i}` })) });
      const r = E.shortestRoute(a, g.fugitive.start, g.fugitive.contacts, g.cfg.needed, g.exits);
      assert.strictEqual(r, g.fugitive.route);
      total++;
      if (r >= 11 && r <= 15) fair++;
    }
  }
  assert.strictEqual(fair, total);
});

console.log('Deduction');

test('possible locations follow the log, and a footprint pins a past position', () => {
  const g = tinyGame(4, [10]);
  // starts available to the fugitive: 1, 4, 8
  E.moveFugitive(g, adj, 3, 'cab'); // contact at 3: pinned
  E.moveDetective(g, adj, 9, 'cab');
  E.moveFugitive(g, adj, 2, 'cab');
  assert.deepStrictEqual(E.possibleLocations(g, adj, tiny), [2, 4]);
  E.moveDetective(g, adj, 8, 'cab');
  E.moveFugitive(g, adj, 6, 'metro');
  assert.deepStrictEqual(E.possibleLocations(g, adj, tiny), [6]);
});

test('an empty search rules a station out of the trail', () => {
  const g = tinyGame(8, [1]);
  E.moveFugitive(g, adj, 9, 'cab'); // from the starts 4, 8, 10 by cab: 3, 5, 7 or 9
  assert.deepStrictEqual([...E.possibleTrail(g, adj, tiny)[1]].sort((a, b) => a - b), [3, 5, 7, 9]);
  E.moveDetective(g, adj, 3, 'tram'); // nothing at 3
  assert.strictEqual(g.searches[0].found, null);
  assert.deepStrictEqual([...E.possibleTrail(g, adj, tiny)[1]].sort((a, b) => a - b), [5, 7, 9]);
});

test('random starts: anywhere off exits and sites, fugitive kept clear of detectives', () => {
  let rngState = 11;
  const rng = () => ((rngState = (rngState * 16807) % 2147483647) / 2147483647);
  const used = new Set();
  for (const { data: map } of MAPS) {
    const a = E.buildAdjacency(map);
    for (let k = 0; k < 20; k++) {
      const g = E.createGame(map, a, { rng, detectives: [0, 1, 2, 3, 4].map((i) => ({ name: `D${i}` })) });
      const all = [g.fugitive.start, ...g.detectives.map((d) => d.start)];
      assert.strictEqual(new Set(all).size, all.length, 'everyone on a different station');
      for (const s of all) assert.ok(!g.sites.includes(s) && !g.exits.includes(s), 'no start on a site or exit');
      for (const d of g.detectives) assert.ok(E.hops(a, d.start)[g.fugitive.start] >= g.cfg.startGap);
      assert.ok(g.cfg.startGap >= 2, 'the gap rarely needs relaxing');
      assert.ok(E.fugitiveStarts(g, a, map).includes(g.fugitive.start), 'the deduction allows the real start');
      all.forEach((s) => used.add(`${map.key}:${s}`));
    }
  }
  const fixed = new Set(MAPS.flatMap(({ data: m }) => m.starts.map((s) => `${m.key}:${s}`)));
  assert.ok([...used].some((s) => !fixed.has(s)), 'not just the old start stations');
});

test('the true position is always among the possible locations (random games, all cities)', () => {
  let rngState = 7;
  const rng = () => ((rngState = (rngState * 16807) % 2147483647) / 2147483647);
  let games = 0;
  for (const { data: map } of MAPS) {
    const a = E.buildAdjacency(map);
    const ctx = Bots.context(map, a);
    for (let k = 0; k < 12; k++) {
      for (const cfg of [{}, { reports: 'end' }, { trail: 4 }, { falseTrails: 6, trailGift: 1 }, { starts: 'fixed' }]) {
        const g = E.createGame(map, a, { rng, cfg, detectives: [0, 1, 2, 3].map((i) => ({ name: `D${i}` })) });
        assert.strictEqual(g.sites.length, E.DEFAULTS.sites);
        assert.strictEqual(new Set([...g.sites, ...g.exits]).size, g.sites.length + g.exits.length, 'sites and exits never share a station');
        let steps = 0;
        while (!g.winner) {
          assert.ok(++steps < 400, 'game ends');
          if (g.phase === 'fugitive') {
            for (const act of Bots.fugitiveTurn(g, ctx, rng)) {
              if (act.type === 'double') { E.useDouble(g); continue; }
              // now and then a random false trail too, to test the deduction beyond the bot's habits
              let decoy = act.decoy ?? null;
              if (decoy === null && g.cfg.falseTrails > 2 && rng() < 0.3) {
                const opts = E.decoyOptions(g, a, act.to);
                if (opts.length) decoy = opts[Math.floor(rng() * opts.length)];
              }
              E.moveFugitive(g, a, act.to, act.ticket, decoy);
            }
          } else {
            const m = Bots.detectiveMove(g, ctx, rng);
            if (m.type === 'block') E.placeRoadblock(g, a, m.at);
            else E.moveDetective(g, a, m.to, m.ticket);
          }
          if (!g.winner) {
            assert.ok(E.possibleLocations(g, a, map).includes(g.fugitive.pos), 'true station is possible');
            const trail = E.possibleTrail(g, a, map);
            g.log.forEach((e) => assert.ok(trail[e.round].has(e.pos), `move ${e.round} is possible`));
          }
        }
        if (g.winner === 'fugitive') assert.ok(g.met.length >= g.cfg.needed && g.exits.includes(g.fugitive.pos));
        games++;
      }
    }
  }
  console.log(`      (${games} games)`);
});

console.log(`\n${passed} passed${process.exitCode ? ', some FAILED' : ''}`);
