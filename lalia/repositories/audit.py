"""Append-only audit log (triggers forbid UPDATE and DELETE)."""
from ..db import dumps
from .base import page


def add(conn, *, revision, entity, entity_id, action, before=None, after=None, source='api', client=None, request_id=None, now):
    conn.execute('INSERT INTO audit_log (ts, revision, entity, entity_id, action, before, after, source, client, request_id, created_at, updated_at) '
                 'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
                 (now, revision, entity, str(entity_id), action, None if before is None else dumps(before),
                  None if after is None else dumps(after), source, client, request_id, now, now))


def count(conn, **where):
    clauses = ' AND '.join(f'{k} = ?' for k in where) or '1 = 1'
    return conn.execute(f'SELECT COUNT(*) AS n FROM audit_log WHERE {clauses}', tuple(where.values())).fetchone()['n']


def list_page(conn, *, limit, cursor, entity=None, entity_id=None, updated_since=None):
    where, params = [], []
    for col, v in (('entity', entity), ('entity_id', entity_id)):
        if v:
            where.append(f'{col} = ?')
            params.append(v)
    return page(conn, 'audit_log', where=where, params=params, limit=limit, cursor=cursor, updated_since=updated_since, archived_col=False)
