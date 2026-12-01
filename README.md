# Nightfall Run: escape rules

A hidden-movement chase for 3–6 people on one computer, or solo against the computer. One
player is the Fugitive, loose in the city. Before dawn they must **meet 3 secret contacts and
slip out through an exit**. Everyone else plays the Detectives, who follow the fugitive's
**footprints** and guard the places it needs to go, while the fugitive lays **false trails**.

This folder is a fork of `../nightfall-run` (the classic rules) with three changes from the
redesign: an escape objective, footprints, and false trails. The cities, renderer, look and
turn flow are the same.

## Play

Run `python3 tools/serve.py` and open http://localhost:8001. (Double-clicking `index.html`
also works, but then games aren't recorded until the server runs.) The game saves itself in
the browser, under its own keys, so it never clashes with the classic game's save.

### Game records

Every finished game is appended as one row to `records/games.csv`, by `tools/serve.py`.
Nothing leaves this computer. A record that can't be sent (no server running) waits in the
browser and goes with the next one, and a game is never recorded twice. Recording only happens on
this computer (localhost, or the file opened directly). On a website such as GitHub Pages
nothing is recorded and players see no warning. `records/` is in `.gitignore`, so play-test
data never goes into the repo.

Columns: id, times, city, play mode, who played each side (human or computer), number of
detectives, winner and how (escaped, caught, dawn, cornered), moves, contacts met, false trails
laid and found, footprints found (real, and real ones from a move with a false trail),
searches, double moves and secret tickets used, whether the possible-stations shading was
switched on, player names, the rule settings, and `game_json`: the whole game (start
positions, contacts, every move, search and event) for later analysis.

## What changed from the classic rules

| Classic | Escape rules |
| --- | --- |
| The fugitive wins by surviving 24 moves | The fugitive wins only by **escaping**: meet 3 contacts, then land on an open exit. Dawn (move 24) is a detective win. |
| Reveals on fixed moves 3, 8, 13, 18, 24 | **No fixed reveals.** Meeting a contact is announced with its station, so the fugitive chooses when to give itself away. |
| Detectives can only walk | Every detective landing is a **search**: if the fugitive ever stood there, everyone learns the last move it did ("move 7"). |
| Two double-move cards | Two, plus **one more for each contact met** (the contact helps you get away from the scene). |
| – | Two **false-trail** cards: plant fake footprints near where you really went. |
| Detectives can undo moves | They can't: an undone search would let them peek for free. |
| – | One **roadblock** per detective: instead of moving, block a station within 2 cab stops for the fugitive's next 3 moves. |
| Everyone starts on one of the city's 18 start stations | Everyone starts on a **random station** (never an exit or site); the fugitive at least 3 moves from every detective. |

Unchanged: tickets and the public ticket log, secret tickets, detective tickets passing to the
fugitive, capture by landing on the fugitive, and the five cities.

### The objective in detail

- Each game places **8 contact sites** (public, ◆ on the map, at least 3 moves apart) and
  **6 exits** (public, round the edge of the city). The fugitive's dossier secretly names
  **4** of the sites; it must meet any **3** of them.
- A contact is met by ending a move on it (the middle of a double move counts). This is
  announced with the station.
- If the fugitive is shown to have stood on a site without meeting anyone, that site is
  **cleared**: it can't be one of its contacts. The map greys it out.
- Once 3 contacts are met, the exits open. The fugitive wins the moment it lands on one,
  even on the first step of a double move.

### Footprints in detail

- Every station the fugitive stops on (including its start) keeps its trail.
- A detective who lands on a station sees the last move the fugitive stood there, or nothing.
  The result is public at once, so later detectives that turn can act on it.
- A footprint pins a past position. The travel log fills in that station, and the
  possible-stations shading carries it forward through the tickets used since.
- An empty search is evidence too: the fugitive was never there.

## False trails

- The fugitive starts with **2** false-trail cards. With any move (either step of a double
  counts), it can lay one on a station within **2 stops** (any line, the ferry too) of the
  station it is leaving, other than where it really goes or a detective's station.
- A search of that station finds footprints dated that move, exactly like real ones. A real
  visit there later replaces it as usual.
- Laying a false trail is **public**: the travel log marks the move (⤳). Where it went is
  secret. So footprints from that move are shown as "7?": they could be real or fake.
  Footprints from any other move are always real.
- The deduction takes that into account. A doubtful footprint pins nothing, but it still lies
  within 2 stops of the fugitive's previous station, so it narrows that down. Two footprints
  from the same move mean one of them is real. A doubtful footprint on a contact site doesn't
  clear the site. A contact met on the same move shows which footprint was the fake.
- On screen: **Lay a false trail** on the fugitive's turn, pick your station as usual, then
  pick where the fake footprints go from the pale stations. The fugitive sees its own false
  trails as grey, struck-through tags.

Effect, computer vs computer (200 games per row, about ±7 points):

| Detectives | No false trails | 2, within 1 stop | 2, within 2 stops (default) | 2, anywhere |
| --- | --- | --- | --- | --- |
| 3 | 61.0% | 60.5% | 66.0% | 67.5% |
| 4 | 43.5% | 49.5% | 44.0% | 47.0% |
| 5 | 22.5% | 29.5% | 23.5% | 22.0% |
| False trails found per game (4 det.) | – | 1.7 | 2.1 | 0.04 |

Against the computer detectives, false trails barely move the result. Those bots reason
exactly about which stations are possible, so a doubtful footprint never sends them the wrong
way; they just learn less from it. What false trails buy is a bluff against people, which the
simulator can't measure. The range sets how often the trail gets found: within 1 stop it says
almost as much as a real footprint; placed anywhere, nobody ever finds it. 2 stops is the
middle. Starting with 4 cards, or getting one per contact (`trailGift`), also stayed within
noise.

## Roadblocks

- Each detective has **1** roadblock. Instead of moving (so no search that turn), a detective can
  set it on any station within **2 cab stops**, except a contact site or a station a detective is on.
  Exits can be blocked.
- For the fugitive's next **3** moves it can't stop there. Roadblocks are public, so the
  deduction (and the shading) knows the fugitive wasn't on a blocked station while it was blocked.
  A roadblock can corner the fugitive.
- The detective bot sets one when it has narrowed the fugitive down to 12 stations or fewer and a
  block would cut off a good share of their next moves, or guard an open exit nearby.
- The range counts cab stops only: by any line, two metro stops could put a block across the city.

Bot-vs-bot escape rates (200 games per row, fair deals on):

| Detectives | No roadblocks | 1 roadblock each (default) |
| --- | --- | --- |
| 3 | 68.5% | 63.0% |
| 4 | 36.5% | 40.5% |
| 5 | 20.5% | 23.0% |

The overall effect is within noise, but more of the detectives' wins come from cornering the
fugitive (4 detectives: 4.5% of games, up to 11.5%).

## Fair deals

Each game is re-dealt (sites, exits, starts and contacts) until the fugitive's shortest route from
its start, through 3 of its 4 contacts in the best order, and out of the nearest exit is
**11–15 moves**, ignoring detectives. Before this the median was 14 but 1 deal in 10 needed 17+
moves (worst: 22 of 24), which left no time to dodge anyone. Each game record has the
deal's `route_moves`.

### Lit stations (removed)

An experiment where the metro hubs were lit and a fugitive ending a move on one near a
detective was spotted. It mostly made the fugitive avoid the metro (0.08 sightings a game)
without changing much, so it was taken out.

## Balance

The computer playing both sides (`node tools/simulate.js 40 --dets 2,3,4,5`: 200 games per
row, 40 per city, so about ±7 points):

| Detectives | Fugitive escapes | Caught | Dawn | Cornered | Contacts met | Footprints found |
| --- | --- | --- | --- | --- | --- | --- |
| 2 | 86.0% | 6.0% | 6.0% | 2.0% | 2.81 | 10.8 |
| 3 | 61.0% | 16.5% | 21.5% | 1.0% | 2.56 | 15.5 |
| 4 | **43.5%** | 26.0% | 25.5% | 5.0% | 2.35 | 18.8 |
| 5 | 22.5% | 43.5% | 23.0% | 11.0% | 1.77 | 16.3 |

At 4 detectives the five cities are within noise of each other (40–48% escapes). The bots
are simple heuristics (below), so treat these as a starting point for play-testing, not a
measurement of human games.

How the numbers got here: the first version had the fugitive needing 17–18 moves of route out
of 24, and the detectives won almost every game. Placing sites randomly (instead of as far
apart as possible) and using 6 exits instead of 4 brought the route down to about 14. With
footprints off entirely, the fugitive escaped 48% / 27% / 10% against 3 / 4 / 5 detectives,
so footprints cost it roughly 7–17 points. The double move per contact gave back about 15
points at 4 detectives.

### Rule settings

Every rule number lives in `DEFAULTS` at the top of `js/engine.js`. A game keeps its own copy
in `state.cfg`, so the simulator can try variants without editing code:

```
node tools/simulate.js 40 --cfg '{"trail": 6, "reports": "end"}'
```

| Setting | Default | What it does |
| --- | --- | --- |
| `maxRounds` | 24 | Dawn |
| `sites` / `dealt` / `needed` | 8 / 4 / 3 | Contact sites on the map, how many are the fugitive's, how many it must meet |
| `exits` | 6 | 4 (corners) or 6 (corners and edge midpoints) |
| `siteGap` | 3 | Fewest moves between two sites |
| `gift` | `'double'` | What each contact gives the fugitive: `'double'`, `'secret'` or `null` |
| `trail` | 0 | Footprints fade after this many moves (0 = never). Made little difference in tests. |
| `falseTrails` / `trailGift` / `trailRange` | 2 / 0 / 2 | False-trail cards at the start, extra per contact met, and how many stops from the fugitive's station one may go |
| `starts` / `startGap` | `'anywhere'` / 3 | `'anywhere'`: random starting stations each game, the fugitive at least `startGap` moves from every detective; `'fixed'`: the city's start stations. Bot escape rates barely moved (3/4/5 detectives: 65.5 / 39 / 20.5% vs 66 / 44 / 23.5% fixed), but the detectives begin with about twice as many possible stations. |
| `routeMin` / `routeMax` | 11 / 15 | Re-deal until the shortest route is in this range (`0` / `99` to turn off) |
| `roadblocks` / `blockRange` / `blockTurns` | 1 / 2 / 3 | Roadblocks per detective, how many cab stops away one may go, and for how many fugitive moves it holds |
| `reports` | `'now'` | `'end'` holds search results until every detective has moved, so the detectives can't chain off each other's finds within a turn |

## Computer players

`js/bots.js` holds new heuristic bots for these rules. Weights are in `W`; the simulator takes
`--w '{...}'` overrides.

- **Fugitive** (sees everything): plans the shortest route through the contacts it still needs
  and on to an exit. Contacts and exits with a detective standing next to them cost extra. It
  weighs progress along the route against the chance a detective steps onto it next turn,
  which depends on how many stations the detectives have to consider. It considers every
  single move and, with a double in hand, every pair of moves. It lays a false trail when a
  detective is within 3 moves or it has just met a contact, away from where it really went
  and next to a detective, where it will be found.
- **Detectives** (public information only): step onto a possible station when one is in
  reach. Otherwise they minimise a team score made of three parts: closing in on the possible
  stations; covering the sites and exits the fugitive could reach soonest (each target counts
  once, at its nearest detective, so the team spreads out); and searching stations on the
  fugitive's likely recent trail.

## Not carried over from the classic game

- **The strong bots** (`ai/` in Python; `js/ai/` alpha-beta and ISMCTS). Their search,
  evaluation, value model and location model are all built on the classic rules. They would
  need new terms for contacts, exits and footprints, and refitting. The heuristic bots above
  stand in for now.
- **Post-game review, game records, the `ai.serve` server and the Google Sheet upload.**
  Records from this game would have been mixed in with the classic game's data, so the
  upload is not wired in at all.

## Project layout

| Path | What it is |
| --- | --- |
| `index.html`, `css/style.css` | The page |
| `js/engine.js` | Rules engine (pure logic; browser and Node). Includes the public deduction helpers: `possibleTrail`, `possibleLocations`, `knownPositions`, `lastKnown`, `clearedSites`, `doubtfulPrints`. |
| `js/bots.js` | Computer players for the escape rules |
| `js/render.js` | SVG board renderer (copied, plus a `marks` layer for sites, exits and footprints, and an escape effect) |
| `js/ui.js` | Turn flow, pass-and-play curtains, games against the computer, panel, save/resume |
| `js/maps/*.js` | The five cities, unchanged |
| `tools/genmap.js`, `decor.js`, `layouts.js`, `mapstats.js` | Map generator and statistics, unchanged |
| `tools/serve.py` | Local server: serves the game and appends finished games to `records/games.csv` |
| `tools/simulate.js` | Bot-vs-bot balance on every city, with rule and weight overrides |
| `tests/engine.test.js` | Rules tests, plus 240 bot games (some laying extra random false trails) checking after every move that the deduction never rules out the fugitive's true station (`node tests/engine.test.js`) |

## Next steps

1. Play-test with people. The numbers to watch are how often games end at dawn (a fugitive
   that can't find a way through) and how often a contact visit gets the fugitive caught soon after.
2. Play-test false trails with people: are they found, and do they mislead? Then ideas 4–5
   from the redesign: detective roles, and a heat meter replacing secret and double tickets.
3. Port the strong bots once the rules settle.
