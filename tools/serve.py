#!/usr/bin/env python3
"""
Serves the game on http://localhost:8001 and records every finished game.

    python3 tools/serve.py [port]

The page POSTs each finished game to /api/record; this appends one row to
records/games.csv (created with a header on first use). Everything stays on this computer.
"""
import csv
import json
import os
import shutil
import sys
import threading
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RECORDS = os.environ.get('NIGHTFALL_RECORDS') or os.path.join(ROOT, 'records')  # override for tests
CSV_PATH = os.path.join(RECORDS, 'games.csv')

# one row per game; game_json holds the whole game for later analysis
COLUMNS = [
    'id', 'finished_at', 'started_at', 'city', 'play_mode', 'fugitive_player', 'detective_player',
    'detectives', 'winner', 'how', 'reason', 'moves', 'contacts_met', 'contacts_needed',
    'false_trails_laid', 'false_trails_found', 'footprints_found', 'doubtful_footprints_found',
    'searches', 'roadblocks', 'route_moves', 'double_moves', 'secret_tickets', 'shading_on', 'fugitive_name', 'detective_names',
    'rules', 'game_json',
]
lock = threading.Lock()


def upgrade_csv():
    """An older file (fewer columns) is rewritten with today's header; its old copy is kept as .bak."""
    if not os.path.exists(CSV_PATH):
        return
    with open(CSV_PATH, newline='') as f:
        r = csv.DictReader(f)
        if r.fieldnames == COLUMNS:
            return
        rows = list(r)
    shutil.copyfile(CSV_PATH, CSV_PATH + '.bak')
    with open(CSV_PATH, 'w', newline='') as f:
        w = csv.DictWriter(f, fieldnames=COLUMNS, extrasaction='ignore')
        w.writeheader()
        for row in rows:
            w.writerow({k: row.get(k, '') for k in COLUMNS})


def known_ids():
    if not os.path.exists(CSV_PATH):
        return set()
    with open(CSV_PATH, newline='') as f:
        return {row.get('id') for row in csv.DictReader(f)}


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=ROOT, **kwargs)

    def end_headers(self):
        # always load the latest code while play-testing
        self.send_header('Cache-Control', 'no-store')
        super().end_headers()

    def do_POST(self):
        if self.path != '/api/record':
            return self.send_error(404)
        try:
            n = int(self.headers.get('Content-Length', 0))
            if n > 5_000_000:
                return self.send_error(413)
            rec = json.loads(self.rfile.read(n))
            row = {k: rec.get(k, '') for k in COLUMNS}
            for k in ('rules', 'game_json'):
                if not isinstance(row[k], str):
                    row[k] = json.dumps(row[k], separators=(',', ':'))
            with lock:
                os.makedirs(RECORDS, exist_ok=True)
                upgrade_csv()
                status = 'duplicate' if str(row['id']) in known_ids() else 'saved'
                if status == 'saved':
                    new = not os.path.exists(CSV_PATH)
                    with open(CSV_PATH, 'a', newline='') as f:
                        w = csv.DictWriter(f, fieldnames=COLUMNS)
                        if new:
                            w.writeheader()
                        w.writerow(row)
            body = json.dumps({'ok': True, 'status': status}).encode()
            self.send_response(200)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        except (ValueError, KeyError) as e:
            self.send_error(400, str(e))


if __name__ == '__main__':
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8001
    print(f'Nightfall Run (escape rules) on http://localhost:{port}  ·  records → {CSV_PATH}', flush=True)
    ThreadingHTTPServer(('127.0.0.1', port), Handler).serve_forever()
