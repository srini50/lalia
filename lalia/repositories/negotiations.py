"""Price negotiations (customers and suppliers) and their messages."""
from .base import DocRepository, ms


def _messages(conn, tid, doc, now):
    conn.execute('DELETE FROM negotiation_messages WHERE thread_id = ?', (tid,))
    for i, m in enumerate(doc.get('messages') or []):
        conn.execute('INSERT INTO negotiation_messages (thread_id, seq, message_id, sender, kind, text, ts, created_at, updated_at) '
                     'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
                     (tid, i + 1, m.get('id'), m.get('from'), m.get('kind'), str(m.get('text') or '')[:4000], ms(m.get('ts')), now, now))


threads = DocRepository('negotiation_threads', 'negotiation', columns={
    'kind': lambda d: d.get('kind'),
    'status': lambda d: d.get('status'),
    'customer_id': lambda d: d.get('customerId'),
    'vendor_id': lambda d: d.get('supplierId'),
    'ts': lambda d: ms(d.get('updatedTs')),
}, children=_messages, filters={'kind': 'kind', 'status': 'status', 'customer_id': 'customer_id', 'vendor_id': 'vendor_id'})
