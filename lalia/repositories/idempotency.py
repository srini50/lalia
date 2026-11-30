"""Stored responses for Idempotency-Key, so a retried POST never creates a second record."""
from ..db import dumps, loads


def get(conn, client, key):
    return conn.execute('SELECT * FROM idempotency_keys WHERE client = ? AND key = ?', (client, key)).fetchone()


def save(conn, *, client, key, method, path, request_hash, status, body, now):
    conn.execute('INSERT OR IGNORE INTO idempotency_keys (client, key, method, path, request_hash, status, body, created_at, updated_at) '
                 'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', (client, key, method, path, request_hash, status, dumps(body), now, now))


def body(row):
    return loads(row['body'])
