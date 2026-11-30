"""Shared repository code: JSON-document tables with indexed columns, and cursor pagination."""
import base64

from ..db import dumps, loads


def encode_cursor(rowid):
    return base64.urlsafe_b64encode(str(rowid).encode()).decode().rstrip('=')


def decode_cursor(cursor):
    if not cursor:
        return 0
    try:
        pad = '=' * (-len(cursor) % 4)
        return int(base64.urlsafe_b64decode(cursor + pad).decode())
    except (ValueError, UnicodeDecodeError):
        raise ValueError('invalid cursor') from None


def page(conn, table, *, where=(), params=(), limit=50, cursor=None, updated_since=None, archived_col=True):
    """One page of rows ordered by insertion; returns (rows, next_cursor)."""
    clauses = list(where)
    args = list(params)
    if archived_col:
        clauses.append('archived = 0')
    after = decode_cursor(cursor)
    clauses.append('rowid > ?')
    args.append(after)
    if updated_since:
        clauses.append('updated_at >= ?')
        args.append(updated_since)
    sql = f'SELECT rowid AS _rowid, * FROM {table} WHERE {" AND ".join(clauses)} ORDER BY rowid LIMIT ?'
    rows = conn.execute(sql, (*args, limit + 1)).fetchall()
    nxt = encode_cursor(rows[limit - 1]['_rowid']) if len(rows) > limit else None
    return rows[:limit], nxt


class DocRepository:
    """A table holding the app's object in `doc` plus columns pulled out for queries.

    columns: {column: fn(doc) -> value}; children(conn, id, doc, now) rebuilds child tables.
    """

    def __init__(self, table, entity, columns=None, children=None, filters=None):
        self.table = table
        self.entity = entity
        self.columns = columns or {}
        self.children = children
        self.filters = filters or {}       # API filter name -> column

    # reads
    def docs(self, conn, include_archived=False):
        sql = f'SELECT id, doc FROM {self.table}' + ('' if include_archived else ' WHERE archived = 0') + ' ORDER BY rowid'
        return {r['id']: loads(r['doc']) for r in conn.execute(sql)}

    def get(self, conn, id_):
        r = conn.execute(f'SELECT doc FROM {self.table} WHERE id = ? AND archived = 0', (id_,)).fetchone()
        return loads(r['doc']) if r else None

    def row(self, conn, id_):
        return conn.execute(f'SELECT * FROM {self.table} WHERE id = ? AND archived = 0', (id_,)).fetchone()

    def list(self, conn, *, limit=50, cursor=None, updated_since=None, **filters):
        where, params = [], []
        for name, value in filters.items():
            if value is None:
                continue
            col = self.filters.get(name)
            if col:
                where.append(f'{col} = ?')
                params.append(value)
        return page(conn, self.table, where=where, params=params, limit=limit, cursor=cursor, updated_since=updated_since)

    # writes
    def upsert(self, conn, doc, now):
        cols = {c: fn(doc) for c, fn in self.columns.items()}
        names = ['id', 'doc', *cols, 'archived', 'created_at', 'updated_at']
        values = [str(doc['id']), dumps(doc), *cols.values(), 0, now, now]
        updates = ', '.join(f'{n} = excluded.{n}' for n in ['doc', *cols, 'archived', 'updated_at'])
        conn.execute(
            f'INSERT INTO {self.table} ({", ".join(names)}) VALUES ({", ".join("?" * len(names))}) '
            f'ON CONFLICT (id) DO UPDATE SET {updates}', values)
        if self.children:
            self.children(conn, str(doc['id']), doc, now)

    def archive(self, conn, id_, now):
        conn.execute(f'UPDATE {self.table} SET archived = 1, updated_at = ? WHERE id = ?', (now, id_))

    def wipe(self, conn):
        """Reset only: the demo data is rebuilt (audit_log and stock_movements are kept)."""
        conn.execute(f'DELETE FROM {self.table}')


def num(v):
    try:
        return None if v is None or v == '' else float(v)
    except (TypeError, ValueError):
        return None


def ms(v):
    try:
        return None if v is None else int(float(v))
    except (TypeError, ValueError):
        return None
