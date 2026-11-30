"""Products (relational: matched against the inventory software) and stock movements."""
from ..db import dumps, loads
from .base import num, page

# browser field ↔ column
FIELDS = {
    'id': 'id', 'sku': 'sku', 'name': 'name', 'ta': 'ta', 'category': 'category', 'unit': 'unit',
    'price': 'price', 'cost': 'cost', 'stock': 'stock', 'lowAt': 'low_at', 'defaultQty': 'default_qty',
    'step': 'step', 'packSize': 'pack_size', 'packUnit': 'pack_unit', 'sackQty': 'sack_qty', 'boxQty': 'box_qty',
    'maxDiscount': 'max_discount', 'minPrice': 'min_price', 'autoPct': 'auto_pct',
    'synonyms': 'synonyms', 'discountRules': 'discount_rules', 'substitutes': 'substitutes',
    'source': 'source', 'needsLocalNames': 'needs_local_names', 'inventorySyncedAt': 'inventory_synced_at',
}
JSON_COLS = {'synonyms', 'discount_rules', 'substitutes'}
NUM_COLS = {'price', 'cost', 'stock', 'low_at', 'default_qty', 'step', 'pack_size', 'sack_qty', 'box_qty',
            'max_discount', 'min_price', 'auto_pct'}
ENTITY = 'product'


def to_doc(row):
    """Row → the browser's product object."""
    doc = {}
    for field, col in FIELDS.items():
        v = row[col]
        if col in JSON_COLS:
            v = loads(v, [])
        elif col == 'needs_local_names':
            if not v:
                continue
            v = True
        elif col in ('source', 'inventory_synced_at', 'sku') and v in (None, 'lalia'):
            continue
        doc[field] = v
    doc.update(loads(row['extra'], {}))
    return doc


def to_columns(doc):
    cols = {}
    for field, col in FIELDS.items():
        v = doc.get(field)
        if col in JSON_COLS:
            v = dumps(v if isinstance(v, list) else [])
        elif col in NUM_COLS:
            v = num(v)
        elif col == 'needs_local_names':
            v = 1 if v else 0
        elif col == 'source':
            v = v if v in ('lalia', 'inventory') else 'lalia'
        elif col in ('ta', 'category'):
            v = '' if v is None else str(v)
        elif v is not None:
            v = str(v)
        cols[col] = v
    cols['price'] = cols['price'] or 0
    cols['stock'] = cols['stock'] or 0
    cols['sku'] = cols['sku'] or None
    cols['extra'] = dumps({k: v for k, v in doc.items() if k not in FIELDS})
    return cols


def docs(conn, include_archived=False):
    sql = 'SELECT * FROM products' + ('' if include_archived else ' WHERE archived = 0') + ' ORDER BY rowid'
    return {r['id']: to_doc(r) for r in conn.execute(sql)}


def rows(conn, include_archived=False):
    sql = 'SELECT * FROM products' + ('' if include_archived else ' WHERE archived = 0') + ' ORDER BY rowid'
    return conn.execute(sql).fetchall()


def get_row(conn, pid, include_archived=False):
    return conn.execute('SELECT * FROM products WHERE id = ?' + ('' if include_archived else ' AND archived = 0'), (pid,)).fetchone()


def get(conn, pid):
    r = get_row(conn, pid)
    return to_doc(r) if r else None


def exists(conn, pid):
    return conn.execute('SELECT 1 FROM products WHERE id = ?', (pid,)).fetchone() is not None


def upsert(conn, doc, now, keep_stock=False):
    """Insert or update from a browser object. keep_stock: the caller writes the stock movement."""
    cols = to_columns(doc)
    if keep_stock:
        cols.pop('stock')
    existing = get_row(conn, doc['id'], include_archived=True)
    if existing is None:
        if keep_stock:
            cols['stock'] = 0
        names = ['id', *[c for c in cols if c != 'id'], 'archived', 'created_at', 'updated_at']
        values = [doc['id'], *[cols[c] for c in cols if c != 'id'], 0, now, now]
        conn.execute(f'INSERT INTO products ({", ".join(names)}) VALUES ({", ".join("?" * len(names))})', values)
    else:
        sets = [c for c in cols if c != 'id']
        conn.execute(f'UPDATE products SET {", ".join(f"{c} = ?" for c in sets)}, archived = 0, '
                     f'row_version = row_version + 1, updated_at = ? WHERE id = ?',
                     [*[cols[c] for c in sets], now, doc['id']])


def update_fields(conn, pid, cols, now):
    """Update named columns (API PATCH, inventory sync). Stock goes through add_movement."""
    cols = {k: v for k, v in cols.items() if k != 'stock'}
    if not cols:
        conn.execute('UPDATE products SET row_version = row_version + 1, updated_at = ? WHERE id = ?', (now, pid))
        return
    for c in list(cols):
        if c in JSON_COLS and not isinstance(cols[c], str):
            cols[c] = dumps(cols[c])
    conn.execute(f'UPDATE products SET {", ".join(f"{c} = ?" for c in cols)}, row_version = row_version + 1, '
                 f'updated_at = ? WHERE id = ?', [*cols.values(), now, pid])


def archive(conn, pid, now):
    conn.execute('UPDATE products SET archived = 1, updated_at = ? WHERE id = ?', (now, pid))


def archive_all(conn, now, except_ids):
    marks = ','.join('?' * len(except_ids)) or "''"
    conn.execute(f'UPDATE products SET archived = 1, updated_at = ? WHERE id NOT IN ({marks}) AND archived = 0', (now, *except_ids))


def list_page(conn, *, limit, cursor, updated_since=None, category=None, source=None, sku=None):
    where, params = [], []
    for col, v in (('category', category), ('source', source), ('sku', sku)):
        if v is not None:
            where.append(f'{col} = ?')
            params.append(v)
    return page(conn, 'products', where=where, params=params, limit=limit, cursor=cursor, updated_since=updated_since)


# ── Stock movements (append-only) ───────────────────────────
def add_movement(conn, pid, delta, reason, ref, now, note=None):
    """Change stock by delta and record why. Returns the new stock."""
    row = conn.execute('SELECT stock FROM products WHERE id = ?', (pid,)).fetchone()
    after = round((row['stock'] if row else 0) + delta, 3)
    conn.execute('UPDATE products SET stock = ?, row_version = row_version + 1, updated_at = ? WHERE id = ?', (after, now, pid))
    conn.execute('INSERT INTO stock_movements (product_id, delta, stock_after, reason, ref, note, ts, created_at, updated_at) '
                 'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', (pid, round(delta, 3), after, reason, ref, note, now, now, now))
    return after


def set_stock(conn, pid, stock, reason, ref, now, note=None):
    row = conn.execute('SELECT stock FROM products WHERE id = ?', (pid,)).fetchone()
    current = row['stock'] if row else 0
    delta = round(float(stock) - current, 3)
    if abs(delta) < 1e-9:
        return current, None
    return add_movement(conn, pid, delta, reason, ref, now, note), delta


def movement(conn, mid):
    return conn.execute('SELECT * FROM stock_movements WHERE id = ?', (mid,)).fetchone()


def last_movement_id(conn):
    r = conn.execute('SELECT MAX(id) AS m FROM stock_movements').fetchone()
    return r['m'] or 0


def movements_page(conn, *, limit, cursor, product_id=None, reason=None, updated_since=None):
    where, params = [], []
    if product_id:
        where.append('product_id = ?')
        params.append(product_id)
    if reason:
        where.append('reason = ?')
        params.append(reason)
    return page(conn, 'stock_movements', where=where, params=params, limit=limit, cursor=cursor,
                updated_since=updated_since, archived_col=False)


def movement_total(conn, pid):
    r = conn.execute('SELECT COALESCE(SUM(delta), 0) AS s FROM stock_movements WHERE product_id = ?', (pid,)).fetchone()
    return r['s']
