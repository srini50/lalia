"""Vendors (with the products each supplies) and vendor call transcripts."""
from .base import DocRepository, ms


def _items(conn, vid, doc, now):
    conn.execute('DELETE FROM vendor_items WHERE vendor_id = ?', (vid,))
    for pid in dict.fromkeys(str(x) for x in doc.get('items') or []):
        conn.execute('INSERT INTO vendor_items (vendor_id, product_id, created_at, updated_at) VALUES (?, ?, ?, ?)', (vid, pid, now, now))


vendors = DocRepository('vendors', 'vendor', columns={
    'name': lambda d: d.get('name'),
    'kind': lambda d: d.get('kind'),
    'phone': lambda d: d.get('phone'),
    'credit_days': lambda d: d.get('creditDays'),
}, children=_items, filters={'kind': 'kind'})

calls = DocRepository('vendor_calls', 'vendor_call', columns={
    'vendor_id': lambda d: d.get('vendorId'),
    'po_id': lambda d: d.get('poId'),
    'ts': lambda d: ms(d.get('startTs') or d.get('ts')),
}, filters={'vendor_id': 'vendor_id'})


def supplies(conn, product_id):
    return [r['vendor_id'] for r in conn.execute('SELECT vendor_id FROM vendor_items WHERE product_id = ?', (product_id,))]
