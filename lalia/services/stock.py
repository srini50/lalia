"""Stock changes. Every change is a stock_movements row; nothing else writes products.stock."""
from ..repositories import products as products_repo

REASONS = ('order', 'grn', 'return', 'adjust', 'inventory_sync')


def move(conn, product_id, delta, reason, ref, now, note=None):
    if reason not in REASONS:
        raise ValueError(f'unknown stock reason {reason}')
    return products_repo.add_movement(conn, product_id, float(delta), reason, ref, now, note)


def set_stock(conn, product_id, stock, reason, ref, now, note=None):
    """Bring stock to an absolute value (inventory sync, the app's own edits) with one movement."""
    if reason not in REASONS:
        raise ValueError(f'unknown stock reason {reason}')
    return products_repo.set_stock(conn, product_id, float(stock), reason, ref, now, note)


def consistent(conn, product_id):
    """True when products.stock equals the sum of its movements."""
    row = products_repo.get_row(conn, product_id, include_archived=True)
    return row is not None and abs(row['stock'] - products_repo.movement_total(conn, product_id)) < 1e-6
