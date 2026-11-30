"""Inventory sync runs (one row per sync or file import, with its report)."""
from ..db import dumps
from .base import page


def start(conn, source, file_name, now):
    cur = conn.execute("INSERT INTO inventory_sync_runs (started_at, source, file_name, status, created_at, updated_at) "
                       "VALUES (?, ?, ?, 'running', ?, ?)", (now, source, file_name, now, now))
    return cur.lastrowid


def finish(conn, run_id, *, status, rows, matched, updated, added, unmatched, review, errors, now):
    conn.execute('UPDATE inventory_sync_runs SET status = ?, finished_at = ?, rows = ?, matched = ?, updated = ?, added = ?, '
                 'unmatched = ?, review = ?, errors = ?, updated_at = ? WHERE id = ?',
                 (status, now, rows, matched, updated, added, dumps(unmatched), dumps(review), dumps(errors), now, run_id))


def set_review(conn, run_id, review, status, now):
    conn.execute('UPDATE inventory_sync_runs SET review = ?, status = ?, updated_at = ? WHERE id = ?', (dumps(review), status, now, run_id))


def get(conn, run_id):
    return conn.execute('SELECT * FROM inventory_sync_runs WHERE id = ?', (run_id,)).fetchone()


def last(conn):
    return conn.execute("SELECT * FROM inventory_sync_runs WHERE status != 'running' ORDER BY id DESC LIMIT 1").fetchone()


def list_page(conn, *, limit, cursor, status=None, updated_since=None):
    where, params = [], []
    if status:
        where.append('status = ?')
        params.append(status)
    return page(conn, 'inventory_sync_runs', where=where, params=params, limit=limit, cursor=cursor,
                updated_since=updated_since, archived_col=False)
