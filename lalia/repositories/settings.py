"""Key/value settings (seq counters, UI settings) and the state revision."""
from ..db import dumps, loads


def get(conn, key, default=None):
    r = conn.execute('SELECT value FROM settings WHERE key = ?', (key,)).fetchone()
    return loads(r['value'], default) if r else default


def put(conn, key, value, now):
    conn.execute('INSERT INTO settings (key, value, created_at, updated_at) VALUES (?, ?, ?, ?) '
                 'ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at',
                 (key, dumps(value), now, now))


def revision(conn):
    r = conn.execute('SELECT revision FROM state_meta WHERE id = 1').fetchone()
    return r['revision'] if r else 0


def meta(conn):
    return conn.execute('SELECT * FROM state_meta WHERE id = 1').fetchone()


def bump_revision(conn, now):
    conn.execute('INSERT INTO state_meta (id, revision, created_at, updated_at) VALUES (1, 1, ?, ?) '
                 'ON CONFLICT (id) DO UPDATE SET revision = revision + 1, updated_at = excluded.updated_at', (now, now))
    return revision(conn)


def mark_seeded(conn, now):
    conn.execute('UPDATE state_meta SET seeded_at = ?, updated_at = ? WHERE id = 1', (now, now))


def next_seq(conn, name, now, start=0):
    """Next number of a browser sequence (order, ledger …), shared with the app's seq counters."""
    seq = get(conn, 'seq', {}) or {}
    n = int(seq.get(name) or start) + 1
    seq[name] = n
    put(conn, 'seq', seq, now)
    return n
