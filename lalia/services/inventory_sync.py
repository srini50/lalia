"""Match Lalia's products with the shop's inventory / billing software (Tally, Vyapar, Marg, GoFrugal …).

Reads an export (CSV, XLSX or JSON file, or a JSON/CSV REST endpoint), maps its columns with
data/inventory_mapping.json and matches each row to a product, in this order:
  1. sku (item code)   2. Lalia product id   3. exact name
  4. name or synonym after normalising case, spaces and punctuation
  5. fuzzy name (same similarity as parser.js) — only ever a suggestion for the shopkeeper.

Matched rows update price, cost, stock (one 'inventory_sync' stock movement for the difference),
category and the sku; Lalia's own fields (Tamil name, synonyms, sack/box sizes, discount rules)
are kept. Unit mismatches and price/cost changes above INVENTORY_PRICE_REVIEW_PCT (20%) are held
for review. Inventory rows Lalia doesn't know are added (source='inventory', needs local names).
Lalia products missing from the export are listed, never deleted. Each run is one transaction
and bumps the state revision, so open pages reload.
"""
import csv
import io
import json
import logging
import os
import re
import threading
import time

import requests

from ..db import transaction, utcnow
from ..errors import ApiError
from ..repositories import audit, inventory_runs, settings
from ..repositories import products as products_repo
from . import stock

log = logging.getLogger('lalia.inventory')

DEFAULT_MAPPING = {
    'fields': {
        'sku': ['Item Code', 'SKU', 'Barcode', 'Code', 'Item ID', 'Product Code'],
        'name': ['Item Name', 'Stock Item', 'Product', 'Name', 'Item', 'Product Name', 'Description'],
        'category': ['Group', 'Category', 'Stock Group', 'Item Group'],
        'unit': ['Unit', 'UOM', 'Units', 'Base Unit'],
        'price': ['MRP', 'Selling Price', 'Sale Rate', 'Sales Price', 'Rate', 'Price'],
        'cost': ['Purchase Rate', 'Cost', 'Purchase Price', 'Cost Price', 'Landing Cost'],
        'stock': ['Closing Stock', 'Qty', 'Stock', 'Quantity', 'Closing Qty', 'Balance Qty', 'Current Stock'],
    },
    'units': {
        'kg': ['kg', 'kgs', 'kilo', 'kilogram', 'kilograms'],
        'g': ['g', 'gm', 'gms', 'gram', 'grams'],
        'L': ['l', 'ltr', 'ltrs', 'litre', 'litres', 'liter', 'liters', 'lt'],
        'ml': ['ml', 'mls'],
        'nos': ['nos', 'no', 'pcs', 'pc', 'piece', 'pieces', 'each', 'ea', 'unit', 'units'],
        'packet': ['pkt', 'pkts', 'packet', 'packets', 'pack', 'packs', 'pouch'],
        'dozen': ['dozen', 'doz', 'dz'],
        'bunch': ['bunch', 'bunches', 'kattu'],
        'box': ['box', 'boxes', 'carton', 'ctn'],
        'sack': ['sack', 'bag', 'bags', 'moota'],
    },
}
STEP = {'kg': 0.25, 'L': 0.5, 'nos': 1, 'packet': 1, 'dozen': 0.5, 'bunch': 1}
LOW = {'kg': 10, 'L': 8, 'nos': 30, 'packet': 8, 'dozen': 4, 'bunch': 8}
FUZZY = 0.75
FORMATS = ('csv', 'xlsx', 'json')


# ── Text helpers ────────────────────────────────────────────
def norm_header(h):
    return re.sub(r'[^a-z0-9]', '', str(h or '').lower())


def norm_name(s):
    return re.sub(r'\s+', ' ', re.sub(r'[^\w\s]|_', ' ', str(s or '').lower())).strip()


def levenshtein(a, b):
    if a == b:
        return 0
    if not a:
        return len(b)
    if not b:
        return len(a)
    prev = list(range(len(b) + 1))
    for i, ca in enumerate(a, 1):
        cur = [i]
        for j, cb in enumerate(b, 1):
            cur.append(min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (ca != cb)))
        prev = cur
    return prev[-1]


def similarity(a, b):
    m = max(len(a), len(b))
    return 1 - levenshtein(a, b) / m if m else 1


def parse_number(v):
    """'₹1,250.00', 'Rs. 46', '12 Kgs', '(3)' → float; blank → None."""
    if v is None:
        return None
    if isinstance(v, (int, float)) and not isinstance(v, bool):
        return float(v)
    s = str(v).strip()
    if not s:
        return None
    neg = s.startswith('(') and s.endswith(')') or s.startswith('-')
    m = re.search(r'\d[\d,]*(?:\.\d+)?|\.\d+', s)
    if not m:
        raise ValueError(f'not a number: {s[:30]}')
    n = float(m.group(0).replace(',', ''))
    return -n if neg else n


def unit_in(s):
    """'12 Kgs' → 'kg' (the unit text after a number in a stock cell)."""
    m = re.search(r'[A-Za-z]+\.?$', str(s or '').strip())
    return m.group(0).rstrip('.') if m else None


# ── Mapping ─────────────────────────────────────────────────
def load_mapping(path):
    mapping = json.loads(json.dumps(DEFAULT_MAPPING))
    if path and os.path.exists(path):
        with open(path, encoding='utf-8') as f:
            custom = json.load(f)
        for k, v in (custom.get('fields') or {}).items():
            mapping['fields'][k] = list(dict.fromkeys([*(v if isinstance(v, list) else [v]), *mapping['fields'].get(k, [])]))
        for k, v in (custom.get('units') or {}).items():
            mapping['units'][k] = list(dict.fromkeys([*v, *mapping['units'].get(k, [])]))
    return mapping


def unit_normaliser(mapping):
    table = {}
    for unit, words in mapping['units'].items():
        for w in [unit, *words]:
            table[w.lower().rstrip('.')] = unit
    return lambda u: table.get(str(u or '').strip().lower().rstrip('.')) if u not in (None, '') else None


def header_map(headers, mapping):
    """{column index: field} for the headers we recognise (first match per field wins)."""
    aliases = {norm_header(a): field for field, names in mapping['fields'].items() for a in names}
    out, used = {}, set()
    for i, h in enumerate(headers):
        field = aliases.get(norm_header(h))
        if field and field not in used:
            out[i] = field
            used.add(field)
    return out


# ── Reading the export ──────────────────────────────────────
def detect_format(file_name, content_type=None, fmt=None):
    if fmt:
        fmt = fmt.lower()
        if fmt not in FORMATS:
            raise ApiError(400, 'validation_error', f'Unknown inventory format {fmt}', [{'field': 'format', 'issue': f'must be one of {FORMATS}'}])
        return fmt
    name = (file_name or '').lower()
    for ext, f in (('.xlsx', 'xlsx'), ('.xlsm', 'xlsx'), ('.csv', 'csv'), ('.txt', 'csv'), ('.json', 'json')):
        if name.endswith(ext):
            return f
    ct = (content_type or '').lower()
    if 'json' in ct:
        return 'json'
    if 'spreadsheet' in ct or 'excel' in ct:
        return 'xlsx'
    return 'csv'


def _table(content, fmt):
    """Export bytes → list of rows (lists of cells)."""
    if fmt == 'xlsx':
        from openpyxl import load_workbook
        try:
            wb = load_workbook(io.BytesIO(content), read_only=True, data_only=True)
        except Exception as e:  # noqa: BLE001 - openpyxl raises many kinds
            raise ApiError(400, 'invalid_file', f'Could not read the XLSX file: {str(e)[:120]}') from None
        ws = wb.worksheets[0]
        rows = [['' if c is None else c for c in r] for r in ws.iter_rows(values_only=True)]
        wb.close()
        return rows
    if fmt == 'json':
        try:
            data = json.loads(content.decode('utf-8-sig'))
        except (ValueError, UnicodeDecodeError):
            raise ApiError(400, 'invalid_file', 'The JSON export is not valid JSON.') from None
        if isinstance(data, dict):
            data = next((data[k] for k in ('items', 'data', 'products', 'stock_items', 'StockItems') if isinstance(data.get(k), list)), None)
        if not isinstance(data, list) or not all(isinstance(x, dict) for x in data):
            raise ApiError(400, 'invalid_file', 'The JSON export must be a list of items (or {"items": [...]})')
        headers = list(dict.fromkeys(k for x in data for k in x))
        return [headers, *[[x.get(h, '') for h in headers] for x in data]]
    for enc in ('utf-8-sig', 'cp1252'):
        try:
            text = content.decode(enc)
            break
        except UnicodeDecodeError:
            continue
    try:
        dialect = csv.Sniffer().sniff(text[:4096], delimiters=',;\t|')
    except csv.Error:
        dialect = csv.excel
    return [r for r in csv.reader(io.StringIO(text), dialect)]


def read_rows(content, fmt, mapping):
    """→ (rows: [{sku, name, category, unit, price, cost, stock, line}], errors)."""
    table = _table(content, fmt)
    # Tally and others put a title block above the header row: find the first row naming the item column.
    header_at, cols = None, {}
    for i, row in enumerate(table[:25]):
        cols = header_map(row, mapping)
        if 'name' in cols.values() and len(cols) >= 2:
            header_at = i
            break
    if header_at is None:
        raise ApiError(400, 'invalid_file', 'No header row with an item name column (e.g. "Item Name", "Stock Item") was found.',
                       [{'field': 'header', 'issue': 'columns not recognised; see data/inventory_mapping.json'}])
    norm_unit = unit_normaliser(mapping)
    rows, errors = [], []
    for n, raw in enumerate(table[header_at + 1:], start=header_at + 2):
        rec = {field: (raw[i] if i < len(raw) else '') for i, field in cols.items()}
        name = str(rec.get('name') or '').strip()
        if not name and not any(str(v).strip() for v in raw):
            continue
        if not name or name.lower() in ('total', 'grand total'):
            if name:
                continue
            errors.append({'line': n, 'issue': 'no item name'})
            continue
        try:
            out = {
                'line': n, 'name': name,
                'sku': str(rec.get('sku') or '').strip() or None,
                'category': str(rec.get('category') or '').strip() or None,
                'price': parse_number(rec.get('price')),
                'cost': parse_number(rec.get('cost')),
                'stock': parse_number(rec.get('stock')),
            }
        except ValueError as e:
            errors.append({'line': n, 'name': name, 'issue': str(e)})
            continue
        if isinstance(out['sku'], str) and out['sku'].endswith('.0') and out['sku'][:-2].isdigit():
            out['sku'] = out['sku'][:-2]          # spreadsheet numbers
        unit_raw = rec.get('unit') or unit_in(rec.get('stock'))
        out['unit_raw'] = str(unit_raw).strip() if unit_raw not in (None, '') else None
        out['unit'] = norm_unit(unit_raw)
        if out['unit_raw'] and not out['unit']:
            errors.append({'line': n, 'name': name, 'issue': f'unknown unit "{out["unit_raw"]}" (add it to inventory_mapping.json)'})
        for f in ('price', 'cost'):
            if out[f] is not None and out[f] < 0:
                errors.append({'line': n, 'name': name, 'issue': f'{f} is negative'})
                out[f] = None
        rows.append(out)
    return rows, errors


def fetch(source, fmt=None, api_key='', timeout=30):
    """Read the configured source: an https:// endpoint or a file path. → (bytes, format, file name)."""
    if source.startswith(('http://', 'https://')):
        headers = {'Accept': 'application/json, text/csv, */*'}
        if api_key:
            headers['Authorization'] = f'Bearer {api_key}'
        try:
            r = requests.get(source, headers=headers, timeout=timeout)
        except requests.RequestException as e:
            raise ApiError(502, 'provider_failed', f'Inventory endpoint not reachable: {type(e).__name__}') from None
        if r.status_code != 200:
            raise ApiError(502, 'provider_failed', f'Inventory endpoint returned HTTP {r.status_code}')
        name = source.rsplit('/', 1)[-1].split('?')[0]
        return r.content, detect_format(name, r.headers.get('Content-Type'), fmt), name
    from ..config import ROOT
    path = source if os.path.isabs(source) else os.path.join(ROOT, source)
    if not os.path.isfile(path):
        raise ApiError(501, 'not_configured', f'Inventory file not found: {source}')
    with open(path, 'rb') as f:
        return f.read(), detect_format(path, None, fmt), os.path.basename(path)


# ── Matching ────────────────────────────────────────────────
def _slug(name, taken):
    base = re.sub(r'[^a-z0-9]+', '-', name.lower()).strip('-')[:40] or 'item'
    pid, i = base, 2
    while pid in taken:
        pid, i = f'{base}-{i}', i + 1
    taken.add(pid)
    return pid


class Matcher:
    def __init__(self, rows):
        self.rows = {r['id']: r for r in rows}
        self.by_sku = {r['sku']: r['id'] for r in rows if r['sku']}
        self.by_name = {}
        self.by_norm = {}
        clash = set()
        for r in rows:
            self.by_name.setdefault(r['name'], r['id'])
            for n in {norm_name(r['name']), *(norm_name(s) for s in json.loads(r['synonyms'] or '[]'))}:
                if not n:
                    continue
                if self.by_norm.get(n, r['id']) != r['id']:
                    clash.add(n)
                self.by_norm.setdefault(n, r['id'])
        for n in clash:
            self.by_norm.pop(n, None)       # a synonym shared by two products proves nothing

    def match(self, row):
        if row['sku'] and row['sku'] in self.by_sku:
            return self.by_sku[row['sku']], 'sku'
        if row['sku'] and row['sku'] in self.rows:
            return row['sku'], 'id'
        if row['name'] in self.by_name:
            return self.by_name[row['name']], 'name'
        n = norm_name(row['name'])
        if n in self.by_norm:
            return self.by_norm[n], 'synonym'
        return None, None

    def suggest(self, row):
        n = norm_name(row['name'])
        best, score = None, 0
        for key, pid in self.by_norm.items():
            if abs(len(key) - len(n)) > 6:
                continue
            s = similarity(n, key)
            if s > score:
                best, score = pid, s
        return (best, round(score, 3)) if score >= FUZZY else (None, 0)


def _pct(old, new):
    if old in (None, 0):
        return 100.0 if new else 0.0
    return abs(new - old) / old * 100


def _review(items, kind, product, row, reason, current, proposed):
    items.append({'id': f'r{len(items) + 1}', 'kind': kind, 'product_id': product['id'] if product else None,
                  'name': product['name'] if product else row['name'], 'line': row['line'], 'reason': reason,
                  'current': current, 'proposed': proposed, 'row': row, 'status': 'pending'})


def _apply_row(conn, product, row, now, ref, *, review=None, threshold=20.0, force=False):
    """Apply one inventory row to a matched product. Returns (changes applied, held for review?)."""
    pid = product['id']
    cols, changed = {}, {}
    if row['unit'] and row['unit'] != product['unit'] and not force:
        _review(review, 'unit', product, row, f'Unit differs: inventory says {row["unit_raw"] or row["unit"]}, Lalia says {product["unit"]}',
                {'unit': product['unit'], 'price': product['price'], 'cost': product['cost'], 'stock': product['stock']},
                {'unit': row['unit'], 'price': row['price'], 'cost': row['cost'], 'stock': row['stock']})
        return {}, True
    if force and row['unit'] and row['unit'] != product['unit']:
        cols['unit'] = row['unit']
    held = False
    for f in ('price', 'cost'):
        new = row[f]
        old = product[f]
        if new is None or (old is not None and abs(new - old) < 0.005):
            continue
        if not force and old not in (None, 0) and _pct(old, new) > threshold:
            _review(review, f, product, row, f'{f.title()} changes by {_pct(old, new):.0f}% (₹{old:g} → ₹{new:g})', {f: old}, {f: new})
            held = True
            continue
        cols[f] = round(new, 2)
    if row['category'] and row['category'] != product['category']:
        cols['category'] = row['category']
    if row['sku'] and row['sku'] != product['sku']:
        clash = conn.execute('SELECT id FROM products WHERE sku = ? AND id != ?', (row['sku'], pid)).fetchone()
        if not clash:
            cols['sku'] = row['sku']
    for c, v in cols.items():
        changed[c] = [product[c], v]
    cols['inventory_synced_at'] = now
    products_repo.update_fields(conn, pid, cols, now)
    if row['stock'] is not None and abs(row['stock'] - product['stock']) > 1e-9:
        stock.set_stock(conn, pid, row['stock'], 'inventory_sync', ref, now)
        changed['stock'] = [product['stock'], row['stock']]
    return changed, held


def _add_product(conn, row, now, ref, taken):
    unit = row['unit'] or 'nos'
    doc = {
        'id': _slug(row['name'], taken), 'sku': row['sku'], 'name': row['name'], 'ta': '',
        'synonyms': [row['name'].lower()], 'category': row['category'] or 'Other', 'price': row['price'] or 0,
        'unit': unit, 'stock': 0, 'lowAt': LOW.get(unit, 5), 'defaultQty': 1, 'step': STEP.get(unit, 1),
        'packSize': None, 'packUnit': None, 'sackQty': None, 'boxQty': None, 'discountRules': [], 'maxDiscount': 0,
        'minPrice': None, 'autoPct': None, 'cost': row['cost'] if row['cost'] is not None else round((row['price'] or 0) * 0.8, 2),
        'incoming': 0, 'incomingDate': None, 'substitutes': [], 'source': 'inventory', 'needsLocalNames': True,
        'inventorySyncedAt': now,
    }
    if doc['sku'] and conn.execute('SELECT 1 FROM products WHERE sku = ?', (doc['sku'],)).fetchone():
        doc['sku'] = None
    products_repo.upsert(conn, doc, now, keep_stock=True)
    if row['stock']:
        stock.set_stock(conn, doc['id'], row['stock'], 'inventory_sync', ref, now)
    return doc


def run(conn, content, fmt, *, source, file_name, mapping, threshold=20.0, client=None, request_id=None):
    """Read, match and apply one export in a single transaction. Returns the run as an API object."""
    now = utcnow()
    with transaction(conn):
        run_id = inventory_runs.start(conn, source, file_name, now)
    try:
        rows, errors = read_rows(content, fmt, mapping)
    except ApiError as e:
        with transaction(conn):
            inventory_runs.finish(conn, run_id, status='failed', rows=0, matched=0, updated=0, added=0, unmatched=[], review=[],
                                  errors=[{'issue': e.message}], now=utcnow())
        raise
    try:
        return _apply(conn, run_id, rows, errors, source=source, file_name=file_name, threshold=threshold, client=client, request_id=request_id)
    except Exception as e:
        with transaction(conn):
            inventory_runs.finish(conn, run_id, status='failed', rows=len(rows), matched=0, updated=0, added=0, unmatched=[], review=[],
                                  errors=[*errors, {'issue': f'sync failed and was rolled back ({type(e).__name__})'}], now=utcnow())
        raise


def _apply(conn, run_id, rows, errors, *, source, file_name, threshold, client, request_id):
    ref = f'sync-{run_id}'
    review, added, seen = [], [], set()
    matched = updated = 0
    with transaction(conn):
        now = utcnow()
        rev = settings.bump_revision(conn, now)
        current = products_repo.rows(conn)
        m = Matcher(current)
        taken = {r['id'] for r in products_repo.rows(conn, include_archived=True)}
        for row in rows:
            pid, how = m.match(row)
            if pid:
                if pid in seen:
                    errors.append({'line': row['line'], 'name': row['name'], 'issue': f'second row for {m.rows[pid]["name"]}; ignored'})
                    continue
                seen.add(pid)
                matched += 1
                product = products_repo.get_row(conn, pid)
                changes, _held = _apply_row(conn, product, row, now, ref, review=review, threshold=threshold)
                if changes:
                    updated += 1
                    audit.add(conn, revision=rev, entity='product', entity_id=pid, action='sync',
                              before={k: v[0] for k, v in changes.items()}, after={k: v[1] for k, v in changes.items()},
                              source='sync', client=client, request_id=request_id, now=now)
                continue
            sug, score = m.suggest(row)
            if sug and sug not in seen:
                p = m.rows[sug]
                _review(review, 'match', p, row, f'"{row["name"]}" looks like {p["name"]} ({int(score * 100)}% similar). Same item?',
                        {'name': p['name'], 'sku': p['sku']}, {'name': row['name'], 'sku': row['sku']})
                continue
            doc = _add_product(conn, row, now, ref, taken)
            added.append({'product_id': doc['id'], 'name': doc['name'], 'needs_local_names': True})
            audit.add(conn, revision=rev, entity='product', entity_id=doc['id'], action='create', after=doc,
                      source='sync', client=client, request_id=request_id, now=now)
        suggested = {r['product_id'] for r in review if r['kind'] == 'match'}
        unmatched = [{'product_id': r['id'], 'name': r['name']} for r in current if r['id'] not in seen and r['id'] not in suggested]
        status = 'review' if review else 'ok'
        inventory_runs.finish(conn, run_id, status=status, rows=len(rows), matched=matched, updated=updated, added=len(added),
                              unmatched=unmatched, review=review, errors=errors, now=now)
        settings.put(conn, 'inventory_last_sync', {'run_id': run_id, 'at': now, 'source': source, 'file_name': file_name}, now)
        audit.add(conn, revision=rev, entity='inventory_sync_run', entity_id=run_id, action='sync',
                  after={'rows': len(rows), 'matched': matched, 'updated': updated, 'added': len(added), 'review': len(review)},
                  source='sync', client=client, request_id=request_id, now=now)
    out = serialize(inventory_runs.get(conn, run_id))
    out['added_items'] = added
    return out


def decide(conn, run_id, item_ids, action, *, client=None, request_id=None):
    """Accept or reject held changes. accept: apply it; reject: keep Lalia's value
    (for a suggested match, reject adds the inventory row as a new product)."""
    with transaction(conn):
        run_row = inventory_runs.get(conn, run_id)
        if not run_row:
            raise ApiError(404, 'not_found', f'Sync run {run_id} not found')
        review = json.loads(run_row['review'] or '[]')
        by_id = {r['id']: r for r in review}
        missing = [i for i in item_ids if i not in by_id]
        if missing:
            raise ApiError(404, 'not_found', 'Unknown review items', [{'field': 'items', 'issue': f'unknown id {i}'} for i in missing])
        done = [i for i in item_ids if by_id[i]['status'] != 'pending']
        if done:
            raise ApiError(422, 'business_rule', 'Some items were already decided', [{'field': 'items', 'issue': f'{i} is {by_id[i]["status"]}'} for i in done])
        now = utcnow()
        rev = settings.bump_revision(conn, now)
        ref = f'sync-{run_id}'
        taken = {r['id'] for r in products_repo.rows(conn, include_archived=True)}
        for i in item_ids:
            item = by_id[i]
            row = item['row']
            product = products_repo.get_row(conn, item['product_id']) if item['product_id'] else None
            if action == 'accept':
                if product is None:
                    raise ApiError(422, 'business_rule', f'Product {item["product_id"]} no longer exists')
                if item['kind'] == 'unit' or item['kind'] == 'match':
                    changes, _ = _apply_row(conn, product, row, now, ref, review=[], threshold=float('inf'), force=True)
                else:
                    f = item['kind']
                    products_repo.update_fields(conn, product['id'], {f: round(item['proposed'][f], 2), 'inventory_synced_at': now}, now)
                    changes = {f: [item['current'][f], item['proposed'][f]]}
                audit.add(conn, revision=rev, entity='product', entity_id=product['id'], action='accept',
                          before={k: v[0] for k, v in changes.items()}, after={k: v[1] for k, v in changes.items()},
                          source='sync', client=client, request_id=request_id, now=now)
            else:
                if item['kind'] == 'match':
                    doc = _add_product(conn, row, now, ref, taken)
                    audit.add(conn, revision=rev, entity='product', entity_id=doc['id'], action='create', after=doc,
                              source='sync', client=client, request_id=request_id, now=now)
                audit.add(conn, revision=rev, entity='inventory_review', entity_id=f'{run_id}/{i}', action='reject',
                          before=item['current'], after=item['proposed'], source='sync', client=client, request_id=request_id, now=now)
            item['status'] = 'accepted' if action == 'accept' else 'rejected'
            item['decided_at'] = now
        status = 'review' if any(r['status'] == 'pending' for r in review) else 'ok'
        inventory_runs.set_review(conn, run_id, review, status, now)
    return serialize(inventory_runs.get(conn, run_id))


def serialize(r):
    if r is None:
        return None
    review = json.loads(r['review'] or '[]')
    return {
        'id': str(r['id']), 'status': r['status'], 'source': r['source'], 'file_name': r['file_name'],
        'started_at': r['started_at'], 'finished_at': r['finished_at'],
        'rows': r['rows'], 'matched': r['matched'], 'updated': r['updated'], 'added': r['added'],
        'unmatched': json.loads(r['unmatched'] or '[]'),
        'review': [{k: v for k, v in item.items() if k != 'row'} for item in review],
        'needs_review': sum(1 for i in review if i['status'] == 'pending'),
        'errors': json.loads(r['errors'] or '[]'),
        'created_at': r['created_at'], 'updated_at': r['updated_at'],
    }


# ── Automatic sync ──────────────────────────────────────────
def start_scheduler(app):
    """Every INVENTORY_SYNC_MINUTES, sync from INVENTORY_SOURCE (skipped if another worker just did)."""
    minutes = app.config['INVENTORY_SYNC_MINUTES']
    if minutes <= 0 or not app.config['INVENTORY_SOURCE'] or app.config.get('TESTING'):
        return None

    def loop():
        from ..db import connect
        while True:
            time.sleep(minutes * 60)
            try:
                conn = connect(app.config['DATABASE_PATH'])
                try:
                    last = inventory_runs.last(conn)
                    if last and last['finished_at'] and time.time() - _epoch(last['finished_at']) < minutes * 60 * 0.9:
                        continue
                    content, fmt, name = fetch(app.config['INVENTORY_SOURCE'], app.config['INVENTORY_FORMAT'], app.config['INVENTORY_API_KEY'])
                    res = run(conn, content, fmt, source='scheduled', file_name=name, mapping=load_mapping(app.config['INVENTORY_MAPPING']),
                              threshold=app.config['INVENTORY_PRICE_REVIEW_PCT'], client='scheduler')
                    log.info('scheduled inventory sync', extra={'fields': {'run_id': res['id'], 'updated': res['updated'], 'added': res['added']}})
                finally:
                    conn.close()
            except Exception:  # noqa: BLE001 - keep the scheduler alive
                log.exception('scheduled inventory sync failed')

    t = threading.Thread(target=loop, name='inventory-sync', daemon=True)
    t.start()
    return t


def _epoch(iso):
    from datetime import datetime
    return datetime.fromisoformat(iso.replace('Z', '+00:00')).timestamp()
