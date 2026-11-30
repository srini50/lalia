"""Purchase orders, every locked version and the current lines."""
from ..db import dumps
from .base import DocRepository, ms, num


def total(doc):
    return round(sum((num(l.get('qty')) or 0) * (num(l.get('rate')) or 0) for l in doc.get('lines') or [] if not l.get('removed')), 2)


def _children(conn, pid, doc, now):
    conn.execute('DELETE FROM po_versions WHERE po_id = ?', (pid,))
    for v in doc.get('versions') or []:
        conn.execute('INSERT OR REPLACE INTO po_versions (po_id, version, total, reason, ts, lines, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
                     (pid, int(v.get('v') or 0), num(v.get('total')), v.get('reason'), ms(v.get('ts')), dumps(v.get('lines') or []), now, now))
    conn.execute('DELETE FROM po_lines WHERE po_id = ?', (pid,))
    for l in doc.get('lines') or []:
        conn.execute('INSERT OR REPLACE INTO po_lines (po_id, lid, product_id, raw, qty, unit, rate, level, removed, created_at, updated_at) '
                     'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
                     (pid, str(l.get('lid')), l.get('productId'), l.get('raw'), num(l.get('qty')), l.get('unit'), num(l.get('rate')),
                      l.get('level'), 1 if l.get('removed') else 0, now, now))


purchase_orders = DocRepository('purchase_orders', 'purchase_order', columns={
    'vendor_id': lambda d: d.get('vendorId'),
    'status': lambda d: d.get('status'),
    'version': lambda d: d.get('version'),
    'total': total,
    'ts': lambda d: ms(d.get('createdTs')),
}, children=_children, filters={'vendor_id': 'vendor_id', 'status': 'status'})


def versions(conn, po_id):
    return conn.execute('SELECT * FROM po_versions WHERE po_id = ? ORDER BY version', (po_id,)).fetchall()
