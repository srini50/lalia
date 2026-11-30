"""Resources: products, stock movements, customers, vendors, orders, purchase orders, ledger entries, audit log.

GET list (cursor pagination) / GET one / POST create / PATCH update. Nothing the app keeps as
history can be deleted: cancel or reverse with a new entry instead.
"""
from flask import Blueprint, g, jsonify

from .. import models
from ..db import get_db, loads, transaction, utcnow
from ..errors import ApiError
from ..http import body, expected_revision, idempotent, list_args, paged
from ..repositories import audit, settings
from ..repositories import products as products_repo
from ..repositories.customers import customers
from ..repositories.ledger import ledger
from ..repositories.orders import list_page as orders_page
from ..repositories.orders import orders
from ..repositories.purchase_orders import purchase_orders
from ..repositories.vendors import vendors
from ..schemas import LedgerCreate, OrderCreate, ProductPatch, StockMovementCreate
from ..services import orders as order_service
from ..services import stock

bp = Blueprint('api_resources', __name__, url_prefix='/api/v1')


def _ctx():
    return {'client': g.get('client'), 'request_id': g.get('request_id')}


def _created(obj, location):
    resp = jsonify(obj)
    resp.status_code = 201
    resp.headers['Location'] = location
    return resp


def _doc_row(row):
    return loads(row['doc'], {}), row


# ── Products ────────────────────────────────────────────────
def _product(row):
    return models.out(models.Product.from_row(row))


@bp.get('/products')
def list_products():
    args = list_args('category', 'source', 'sku')
    return paged(lambda **a: products_repo.list_page(get_db(), **a), _product, args)


@bp.get('/products/<product_id>')
def get_product(product_id):
    row = products_repo.get_row(get_db(), product_id)
    if not row:
        raise ApiError(404, 'not_found', f'Product {product_id} not found')
    resp = jsonify(_product(row))
    resp.headers['ETag'] = f'"{row["row_version"]}"'
    return resp


PATCH_COLS = {'name': 'name', 'ta': 'ta', 'category': 'category', 'unit': 'unit', 'price': 'price', 'cost': 'cost',
              'low_at': 'low_at', 'max_discount': 'max_discount', 'min_price': 'min_price', 'auto_pct': 'auto_pct',
              'synonyms': 'synonyms', 'discount_rules': 'discount_rules', 'sku': 'sku'}


@bp.patch('/products/<product_id>')
def patch_product(product_id):
    data = body(ProductPatch)
    want = expected_revision(data.revision)
    conn = get_db()
    with transaction(conn):
        row = products_repo.get_row(conn, product_id)
        if not row:
            raise ApiError(404, 'not_found', f'Product {product_id} not found')
        if row['row_version'] != want:
            raise ApiError(409, 'revision_conflict', f'Product changed (revision {row["row_version"]}, you sent {want}).',
                           extra={'current': _product(row)}, headers={'ETag': f'"{row["row_version"]}"'})
        fields = data.model_dump(exclude_unset=True, exclude={'revision'})
        if not fields:
            raise ApiError(400, 'validation_error', 'Nothing to change', [{'field': 'body', 'issue': 'send at least one field'}])
        if 'discount_rules' in fields:
            fields['discount_rules'] = [{'minQty': r['minQty'], 'pct': r['pct']} for r in fields['discount_rules']]
        if 'synonyms' in fields:
            fields['synonyms'] = list(dict.fromkeys(s.lower() for s in fields['synonyms']))
        if fields.get('min_price') is not None and (fields.get('price', row['price']) or 0) < fields['min_price']:
            raise ApiError(422, 'business_rule', 'The lowest price cannot be above the selling price', [{'field': 'min_price', 'issue': 'above price'}])
        if fields.get('sku'):
            clash = conn.execute('SELECT id FROM products WHERE sku = ? AND id != ?', (fields['sku'], product_id)).fetchone()
            if clash:
                raise ApiError(409, 'conflict', f'SKU {fields["sku"]} already belongs to {clash["id"]}', [{'field': 'sku', 'issue': 'already used'}])
        cols = {PATCH_COLS[k]: v for k, v in fields.items()}
        if 'synonyms' in fields and row['needs_local_names']:
            cols['needs_local_names'] = 0 if (fields.get('ta') or row['ta']) else 1
        if fields.get('ta') and row['needs_local_names']:
            cols['needs_local_names'] = 0
        now = utcnow()
        before = {k: (loads(row[c], []) if c in ('synonyms', 'discount_rules') else row[c]) for k, c in PATCH_COLS.items() if k in fields}
        products_repo.update_fields(conn, product_id, cols, now)
        rev = settings.bump_revision(conn, now)
        audit.add(conn, revision=rev, entity='product', entity_id=product_id, action='update', before=before, after=fields,
                  source='api', now=now, **_ctx())
        row = products_repo.get_row(conn, product_id)
    resp = jsonify(_product(row))
    resp.headers['ETag'] = f'"{row["row_version"]}"'
    return resp


# ── Stock movements ─────────────────────────────────────────
def _movement(row):
    return models.out(models.StockMovement.from_row(row))


@bp.get('/stock-movements')
def list_movements():
    args = list_args('product_id', 'reason')
    return paged(lambda **a: products_repo.movements_page(get_db(), **a), _movement, args)


@bp.post('/stock-movements')
@idempotent
def create_movement():
    data = body(StockMovementCreate)
    conn = get_db()
    with transaction(conn):
        row = products_repo.get_row(conn, data.product_id)
        if not row:
            raise ApiError(422, 'business_rule', f'Unknown product {data.product_id}', [{'field': 'product_id', 'issue': 'not found'}])
        if row['stock'] + data.delta < 0:
            raise ApiError(422, 'business_rule', f'Stock would go below zero (now {row["stock"]:g} {row["unit"]})',
                           [{'field': 'delta', 'issue': 'more than the stock'}])
        now = utcnow()
        stock.move(conn, data.product_id, data.delta, data.reason, data.ref, now, data.note)
        mid = products_repo.last_movement_id(conn)
        rev = settings.bump_revision(conn, now)
        audit.add(conn, revision=rev, entity='product', entity_id=data.product_id, action='update', before={'stock': row['stock']},
                  after={'stock': round(row['stock'] + data.delta, 3), 'reason': data.reason, 'ref': data.ref}, source='api', now=now, **_ctx())
        out = _movement(products_repo.movement(conn, mid))
    return _created(out, f'/api/v1/stock-movements?product_id={data.product_id}')


# ── Customers, vendors ──────────────────────────────────────
@bp.get('/customers')
def list_customers():
    args = list_args('kind')
    return paged(lambda **a: customers.list(get_db(), **a), lambda r: models.out(models.Customer.from_row(r)), args)


@bp.get('/customers/<customer_id>')
def get_customer(customer_id):
    row = customers.row(get_db(), customer_id)
    if not row:
        raise ApiError(404, 'not_found', f'Customer {customer_id} not found')
    out = models.out(models.Customer.from_row(row))
    from ..repositories.ledger import balance
    out['balance'] = balance(get_db(), 'customer', customer_id)
    return jsonify(out)


@bp.get('/vendors')
def list_vendors():
    args = list_args('kind')
    return paged(lambda **a: vendors.list(get_db(), **a), lambda r: models.out(models.Vendor.from_row(r)), args)


@bp.get('/vendors/<vendor_id>')
def get_vendor(vendor_id):
    row = vendors.row(get_db(), vendor_id)
    if not row:
        raise ApiError(404, 'not_found', f'Vendor {vendor_id} not found')
    out = models.out(models.Vendor.from_row(row))
    from ..repositories.ledger import balance
    out['balance'] = balance(get_db(), 'vendor', vendor_id)
    return jsonify(out)


# ── Orders ──────────────────────────────────────────────────
def _order(row):
    return models.out(models.Order.from_doc(loads(row['doc'], {}), row))


@bp.get('/orders')
def list_orders():
    args = list_args('status', 'customer_id', 'channel', 'product_id')
    return paged(lambda **a: orders_page(get_db(), **a), _order, args)


@bp.get('/orders/<order_id>')
def get_order(order_id):
    row = orders.row(get_db(), order_id)
    if not row:
        raise ApiError(404, 'not_found', f'Order {order_id} not found')
    return jsonify(_order(row))


@bp.post('/orders')
@idempotent
def create_order():
    data = body(OrderCreate)
    conn = get_db()
    order = order_service.create(conn, data, **_ctx())
    return _created(_order(orders.row(conn, order['id'])), f'/api/v1/orders/{order["id"]}')


# ── Purchase orders ─────────────────────────────────────────
def _po(row):
    return models.out(models.PurchaseOrder.from_doc(loads(row['doc'], {}), row))


@bp.get('/purchase-orders')
def list_pos():
    args = list_args('status', 'vendor_id')
    return paged(lambda **a: purchase_orders.list(get_db(), **a), _po, args)


@bp.get('/purchase-orders/<po_id>')
def get_po(po_id):
    row = purchase_orders.row(get_db(), po_id)
    if not row:
        raise ApiError(404, 'not_found', f'Purchase order {po_id} not found')
    return jsonify(_po(row))


# ── Ledger ──────────────────────────────────────────────────
def _entry(row):
    return models.out(models.LedgerEntry.from_doc(loads(row['doc'], {}), row))


@bp.get('/ledger-entries')
def list_ledger():
    args = list_args('party', 'party_id', 'type', 'customer_id', 'vendor_id')
    if args.get('customer_id'):
        args['party'], args['party_id'] = 'customer', args.pop('customer_id')
    if args.get('vendor_id'):
        args['party'], args['party_id'] = 'vendor', args.pop('vendor_id')
    args.pop('customer_id', None)
    args.pop('vendor_id', None)
    return paged(lambda **a: ledger.list(get_db(), **a), _entry, args)


@bp.get('/ledger-entries/<entry_id>')
def get_entry(entry_id):
    row = ledger.row(get_db(), entry_id)
    if not row:
        raise ApiError(404, 'not_found', f'Ledger entry {entry_id} not found')
    return jsonify(_entry(row))


@bp.post('/ledger-entries')
@idempotent
def create_entry():
    data = body(LedgerCreate)
    conn = get_db()
    entry = order_service.create_ledger(conn, data, **_ctx())
    return _created(_entry(ledger.row(conn, entry['id'])), f'/api/v1/ledger-entries/{entry["id"]}')


# ── Audit log ───────────────────────────────────────────────
def _audit(r):
    return {'id': str(r['id']), 'ts': r['ts'], 'revision': r['revision'], 'entity': r['entity'], 'entity_id': r['entity_id'],
            'action': r['action'], 'before': loads(r['before']), 'after': loads(r['after']), 'source': r['source'],
            'client': r['client'], 'request_id': r['request_id']}


@bp.get('/audit-log')
def list_audit():
    args = list_args('entity', 'entity_id')
    return paged(lambda **a: audit.list_page(get_db(), **a), _audit, args)
