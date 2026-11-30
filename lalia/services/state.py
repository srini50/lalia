"""Load and save the app's whole state (what the browser's store.js works with).

Saving compares each record with the database and writes only what changed, in one
transaction: inserts, updates and archives (records are never deleted), an audit_log row
for each, and a stock_movements row for every stock change. The revision number makes a
stale save fail with 409 instead of overwriting someone else's change.
"""
from ..db import transaction, utcnow
from ..errors import ApiError
from ..repositories import audit, settings
from ..repositories import products as products_repo
from ..repositories.customers import chat_sessions, complaints, customers, notify_list
from ..repositories.ledger import ledger
from ..repositories.negotiations import threads
from ..repositories.orders import orders
from ..repositories.purchase_orders import purchase_orders
from ..repositories.vendors import calls, vendors
from . import seed as seed_data
from . import stock

# state key → repository (products are handled separately: relational + stock movements)
COLLECTIONS = {
    'customers': customers,
    'suppliers': vendors,
    'orders': orders,
    'complaints': complaints,
    'threads': threads,
    'pos': purchase_orders,
    'calls': calls,
    'ledger': ledger,
    'notifyList': notify_list,
}
STATE_KEYS = ['version', 'products', *COLLECTIONS, 'sessions', 'seq', 'settings']


def revision(conn):
    return settings.revision(conn)


def load(conn):
    state = {'version': settings.get(conn, 'client_version', 5), 'products': list(products_repo.docs(conn).values())}
    for key, repo in COLLECTIONS.items():
        state[key] = list(repo.docs(conn).values())
    state['sessions'] = sessions(conn)
    state['seq'] = settings.get(conn, 'seq', {}) or {}
    state['settings'] = settings.get(conn, 'ui', {}) or {}
    return state


def sessions(conn):
    return {cid: {k: v for k, v in doc.items() if k != 'id'} for cid, doc in chat_sessions.docs(conn).items()}


def envelope(conn):
    return {'revision': revision(conn), 'state': load(conn)}


def _changed(before, after):
    keys = set(before) | set(after)
    diff = {k for k in keys if before.get(k) != after.get(k)}
    return {k: before.get(k) for k in diff}, {k: after.get(k) for k in diff}


def _stock_reason(pid, new_state, old_orders, old_pos):
    """Why did stock change? A new or changed order for it → 'order'; a received PO → 'grn'."""
    for o in new_state.get('orders') or []:
        if o.get('id') not in old_orders or old_orders[o['id']] != o:
            if any(i.get('productId') == pid for i in o.get('items') or []):
                return 'order', o.get('id')
    for po in new_state.get('pos') or []:
        was = old_pos.get(po.get('id'))
        if po.get('status') == 'Received' and (not was or was.get('status') != 'Received'):
            if any(l.get('productId') == pid for l in po.get('lines') or []):
                return 'grn', po.get('id')
    return 'adjust', None


def save(conn, new_state, base_revision, *, source='tap', client=None, request_id=None):
    """Save the state if base_revision is current. Returns the new revision; raises 409 if stale."""
    with transaction(conn):
        current = revision(conn)
        if base_revision != current:
            raise ApiError(409, 'revision_conflict', f'State changed since revision {base_revision} (now {current}). Reload and retry.',
                           extra={'revision': current, 'state': load(conn)})
        now = utcnow()
        rev = current + 1
        n = 0

        def log(entity, eid, action, before=None, after=None):
            nonlocal n
            n += 1
            audit.add(conn, revision=rev, entity=entity, entity_id=eid, action=action, before=before, after=after,
                      source=source, client=client, request_id=request_id, now=now)

        old_orders = orders.docs(conn)
        old_pos = purchase_orders.docs(conn)

        # products: fields, then stock through movements
        old_products = products_repo.docs(conn)
        seen = set()
        for p in new_state.get('products') or []:
            pid = str(p['id'])
            seen.add(pid)
            was = old_products.get(pid)
            if was == p:
                continue
            products_repo.upsert(conn, p, now, keep_stock=True)
            new_stock = float(p.get('stock') or 0)
            old_stock = float(was.get('stock') or 0) if was else 0.0
            if abs(new_stock - old_stock) > 1e-9 or was is None:
                reason, ref = _stock_reason(pid, new_state, old_orders, old_pos) if was else ('adjust', 'new product')
                stock.set_stock(conn, pid, new_stock, reason, ref, now)
            if was is None:
                log('product', pid, 'create', after=p)
            else:
                b, a = _changed(was, p)
                log('product', pid, 'update', b, a)
        for pid in old_products.keys() - seen:
            products_repo.archive(conn, pid, now)
            log('product', pid, 'archive', before=old_products[pid])

        # document collections
        for key, repo in COLLECTIONS.items():
            old = old_orders if key == 'orders' else old_pos if key == 'pos' else repo.docs(conn)
            seen = set()
            for doc in new_state.get(key) or []:
                did = str(doc['id'])
                seen.add(did)
                was = old.get(did)
                if was == doc:
                    continue
                repo.upsert(conn, doc, now)
                if was is None:
                    log(repo.entity, did, 'create', after=doc)
                else:
                    b, a = _changed(was, doc)
                    log(repo.entity, did, 'update', b, a)
            for did in old.keys() - seen:
                repo.archive(conn, did, now)
                log(repo.entity, did, 'archive', before=old[did])

        old_sessions = sessions(conn)
        for cid, sess in (new_state.get('sessions') or {}).items():
            if old_sessions.get(cid) != sess:
                chat_sessions.upsert(conn, {**sess, 'id': cid}, now)
                log('chat_session', cid, 'update' if cid in old_sessions else 'create')
        for cid in old_sessions.keys() - set((new_state.get('sessions') or {}).keys()):
            chat_sessions.archive(conn, cid, now)
            log('chat_session', cid, 'archive')

        for key, name in (('seq', 'seq'), ('settings', 'ui'), ('version', 'client_version')):
            if key in new_state:
                was = settings.get(conn, name)
                if was != new_state[key]:
                    settings.put(conn, name, new_state[key], now)
                    if key != 'version':
                        b, a = _changed(was or {}, new_state[key] or {}) if isinstance(new_state[key], dict) else (was, new_state[key])
                        log('settings', name, 'update', b, a)

        return settings.bump_revision(conn, now), n


def reset(conn, seed_dir, offset_minutes, *, source='tap', client=None, request_id=None, now_ms=None):
    """Re-seed the demo in one transaction. audit_log and stock_movements are kept."""
    demo = seed_data.demo_state(seed_dir, offset_minutes, now_ms)
    with transaction(conn):
        now = utcnow()
        for repo in (*COLLECTIONS.values(), chat_sessions):
            repo.wipe(conn)
        keep = []
        for p in demo['products']:
            keep.append(p['id'])
            exists = products_repo.get_row(conn, p['id'], include_archived=True) is not None
            products_repo.upsert(conn, p, now, keep_stock=True)
            stock.set_stock(conn, p['id'], float(p.get('stock') or 0), 'adjust', 'seed' if not exists else 'reset', now)
        products_repo.archive_all(conn, now, keep)
        for key, repo in COLLECTIONS.items():
            for doc in demo.get(key) or []:
                repo.upsert(conn, doc, now)
        for cid, sess in (demo.get('sessions') or {}).items():
            chat_sessions.upsert(conn, {**sess, 'id': cid}, now)
        settings.put(conn, 'seq', demo.get('seq') or {}, now)
        settings.put(conn, 'ui', demo.get('settings') or {}, now)
        settings.put(conn, 'client_version', demo.get('version', 5), now)
        rev = settings.bump_revision(conn, now)
        settings.mark_seeded(conn, now)
        audit.add(conn, revision=rev, entity='state', entity_id='demo', action='reset', source=source, client=client,
                  request_id=request_id, now=now)
    return rev


def ensure_seeded(conn, seed_dir, offset_minutes):
    m = settings.meta(conn)
    if m is None or not m['seeded_at']:
        reset(conn, seed_dir, offset_minutes, source='sync', client='system')
        return True
    return False
