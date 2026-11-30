"""SQLite through the standard library: one connection per request, WAL, foreign keys on.

Schema changes are numbered SQL files in lalia/migrations (001_initial.sql, …), applied
in order and recorded in the schema_version table. Only lalia/repositories runs SQL.
"""
import contextlib
import json
import os
import re
import sqlite3
from datetime import datetime, timezone

from flask import current_app, g

MIGRATIONS = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'migrations')


def utcnow():
    return datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%S.%f')[:-3] + 'Z'


def iso(ms):
    """Epoch milliseconds (the browser's timestamps) → ISO 8601 UTC."""
    if ms is None or ms == '':
        return None
    try:
        return datetime.fromtimestamp(float(ms) / 1000, timezone.utc).strftime('%Y-%m-%dT%H:%M:%S.%f')[:-3] + 'Z'
    except (TypeError, ValueError, OverflowError, OSError):
        return None


def dumps(v):
    return json.dumps(v, ensure_ascii=False, separators=(',', ':'))


def loads(v, default=None):
    if v is None:
        return default
    try:
        return json.loads(v)
    except (TypeError, ValueError):
        return default


def connect(path):
    os.makedirs(os.path.dirname(path) or '.', exist_ok=True)
    conn = sqlite3.connect(path, timeout=10, isolation_level=None, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute('PRAGMA foreign_keys = ON')
    conn.execute('PRAGMA busy_timeout = 10000')
    with contextlib.suppress(sqlite3.OperationalError):
        conn.execute('PRAGMA journal_mode = WAL')
    conn.execute('PRAGMA synchronous = NORMAL')
    return conn


def get_db():
    if 'db' not in g:
        g.db = connect(current_app.config['DATABASE_PATH'])
    return g.db


def close_db(_exc=None):
    conn = g.pop('db', None)
    if conn is not None:
        conn.close()


@contextlib.contextmanager
def transaction(conn):
    """BEGIN IMMEDIATE … COMMIT (or ROLLBACK on any error). Nested calls join the outer one."""
    if conn.in_transaction:
        yield conn
        return
    conn.execute('BEGIN IMMEDIATE')
    try:
        yield conn
    except BaseException:
        conn.execute('ROLLBACK')
        raise
    conn.execute('COMMIT')


# ── Migrations ──────────────────────────────────────────────
def migration_files():
    out = []
    for name in sorted(os.listdir(MIGRATIONS)):
        m = re.match(r'^(\d{3})_([a-z0-9_]+)\.sql$', name)
        if m:
            out.append((int(m.group(1)), m.group(2), os.path.join(MIGRATIONS, name)))
    return out


def schema_version(conn):
    conn.execute('CREATE TABLE IF NOT EXISTS schema_version (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)')
    row = conn.execute('SELECT MAX(version) AS v FROM schema_version').fetchone()
    return row['v'] or 0


def migrate(conn):
    """Apply every migration newer than the database. Returns the list applied."""
    current = schema_version(conn)
    applied = []
    for version, name, path in migration_files():
        if version <= current:
            continue
        with open(path, encoding='utf-8') as f:
            sql = f.read()
        # executescript commits first; wrap the file and its version row in one transaction.
        conn.executescript('BEGIN IMMEDIATE;\n' + sql + f"\nINSERT INTO schema_version (version, name, applied_at) VALUES ({version}, '{name}', '{utcnow()}');\nCOMMIT;")
        applied.append(f'{version:03d}_{name}')
    return applied
