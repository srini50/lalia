"""Customer orders and their lines."""
from .base import DocRepository, ms, num, page


def _lines(conn, oid, doc, now):
    conn.execute('DELETE FROM order_lines WHERE order_id = ?', (oid,))
    for i, l in enumerate(doc.get('items') or []):
        conn.execute('INSERT INTO order_lines (order_id, line_no, product_id, name, qty, unit, price, discount_pct, net, created_at, updated_at) '
                     'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
                     (oid, i + 1, l.get('productId'), l.get('name'), num(l.get('qty')), l.get('unit'), num(l.get('price')),
                      num(l.get('discountPct')), num(l.get('net')), now, now))


orders = DocRepository('orders', 'order', columns={
    'customer_id': lambda d: d.get('customerId'),
    'status': lambda d: d.get('status'),
    'channel': lambda d: d.get('channel'),
    'subtotal': lambda d: num(d.get('subtotal')),
    'discount': lambda d: num(d.get('discount')),
    'total': lambda d: num(d.get('total')),
    'payment_method': lambda d: (d.get('payment') or {}).get('method'),
    'ts': lambda d: ms(d.get('ts')),
}, children=_lines, filters={'customer_id': 'customer_id', 'status': 'status', 'channel': 'channel'})


def list_page(conn, *, product_id=None, limit=50, cursor=None, updated_since=None, **filters):
    where, params = [], []
    if product_id:
        where.append('id IN (SELECT order_id FROM order_lines WHERE product_id = ?)')
        params.append(product_id)
    for name, col in orders.filters.items():
        if filters.get(name) is not None:
            where.append(f'{col} = ?')
            params.append(filters[name])
    return page(conn, 'orders', where=where, params=params, limit=limit, cursor=cursor, updated_since=updated_since)
