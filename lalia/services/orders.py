"""Orders created through the API (WhatsApp, IVR, other clients). Same shape the app creates:
priced from the catalogue, best bulk discount rule applied, stock reduced through movements."""
import time

from ..db import transaction, utcnow
from ..errors import ApiError
from ..repositories import audit, settings
from ..repositories import products as products_repo
from ..repositories.customers import customers
from ..repositories.ledger import ledger
from ..repositories.orders import orders
from . import stock


def _r2(x):
    return round(x + 1e-9, 2)


def _rule_pct(product_doc, qty):
    best = 0
    for r in product_doc.get('discountRules') or []:
        if qty >= float(r.get('minQty') or 0):
            best = max(best, float(r.get('pct') or 0))
    return best


def create(conn, body, *, client=None, request_id=None, source='api'):
    with transaction(conn):
        cust = customers.get(conn, body.customer_id)
        if not cust:
            raise ApiError(422, 'business_rule', f'Unknown customer {body.customer_id}', [{'field': 'customer_id', 'issue': 'not found'}])
        items, problems = [], []
        seen = set()
        for i, line in enumerate(body.lines):
            p = products_repo.get(conn, line.product_id)
            if not p:
                problems.append({'field': f'lines[{i}].product_id', 'issue': 'unknown product'})
                continue
            if p['id'] in seen:
                problems.append({'field': f'lines[{i}].product_id', 'issue': 'listed twice'})
                continue
            seen.add(p['id'])
            if line.qty > float(p.get('stock') or 0):
                problems.append({'field': f'lines[{i}].qty', 'issue': f'only {p.get("stock")} {p["unit"]} in stock'})
                continue
            price = line.price if line.price is not None else float(p['price'])
            floor = p.get('minPrice')
            if floor is None and p.get('maxDiscount'):
                floor = float(p['price']) * (1 - float(p['maxDiscount']) / 100)
            if line.price is not None and floor is not None and price < float(floor) - 0.005:
                problems.append({'field': f'lines[{i}].price', 'issue': f'below the lowest allowed price ₹{float(floor):.2f}'})
                continue
            gross = _r2(line.qty * float(p['price']))
            pct = _rule_pct(p, line.qty) if line.price is None else round((1 - price / float(p['price'])) * 100, 2) if p['price'] else 0
            net = _r2(line.qty * price) if line.price is not None else _r2(gross * (1 - pct / 100))
            items.append({'productId': p['id'], 'name': p['name'], 'ta': p.get('ta', ''), 'raw': p['name'], 'qty': line.qty,
                          'unit': p['unit'], 'price': float(p['price']), 'discountPct': pct, 'gross': gross, 'disc': _r2(gross - net), 'net': net})
        if problems:
            raise ApiError(422, 'business_rule', 'The order cannot be placed as sent.', problems)
        now = utcnow()
        ms = int(time.time() * 1000)
        n = settings.next_seq(conn, 'order', now, start=1000)
        subtotal = _r2(sum(i['gross'] for i in items))
        total = _r2(sum(i['net'] for i in items))
        order = {'id': f'VM-{n}', 'customerId': cust['id'], 'items': items, 'subtotal': subtotal, 'discount': _r2(subtotal - total),
                 'total': total, 'status': 'New', 'ts': ms, 'channel': body.channel, 'history': [{'status': 'New', 'ts': ms}]}
        if body.note:
            order['note'] = body.note
        if body.payment_method:
            order['payment'] = {'method': body.payment_method, 'ts': ms}
        orders.upsert(conn, order, now)
        for it in items:
            stock.move(conn, it['productId'], -it['qty'], 'order', order['id'], now)
        rev = settings.bump_revision(conn, now)
        if body.payment_method == 'credit':
            lid = settings.next_seq(conn, 'ledger', now)
            ledger.upsert(conn, {'id': f'LG-{lid}', 'party': 'customer', 'partyId': cust['id'], 'type': 'sale', 'amount': total, 'ts': ms,
                                 'due': ms + 15 * 86400000, 'ref': order['id'], 'note': f'Kadan · {order["id"]}', 'proof': None}, now)
        audit.add(conn, revision=rev, entity='order', entity_id=order['id'], action='create', after=order, source=source,
                  client=client, request_id=request_id, now=now)
    return order


def create_ledger(conn, body, *, client=None, request_id=None, source='api'):
    from ..repositories.vendors import vendors
    from ..schemas import LEDGER_TYPES
    with transaction(conn):
        if body.type not in LEDGER_TYPES[body.party]:
            raise ApiError(422, 'business_rule', f'A {body.party} entry must be one of {", ".join(LEDGER_TYPES[body.party])}',
                           [{'field': 'type', 'issue': f'not allowed for {body.party}'}])
        party = (customers if body.party == 'customer' else vendors).get(conn, body.party_id)
        if not party:
            raise ApiError(422, 'business_rule', f'Unknown {body.party} {body.party_id}', [{'field': 'party_id', 'issue': 'not found'}])
        now = utcnow()
        ms = int(time.time() * 1000)
        n = settings.next_seq(conn, 'ledger', now)
        days = body.due_days if body.due_days is not None else (party.get('creditDays') if body.party == 'vendor' else 15)
        due = ms + int(days or 0) * 86400000 if body.type in ('sale', 'purchase') else None
        entry = {'id': f'LG-{n}', 'party': body.party, 'partyId': body.party_id, 'type': body.type, 'amount': _r2(body.amount),
                 'ts': ms, 'due': due, 'ref': body.ref or '', 'note': body.note or '', 'proof': {'text': body.proof_text, 'via': 'api'} if body.proof_text else None}
        if body.method:
            entry['method'] = body.method.upper() if body.method == 'upi' else body.method
        ledger.upsert(conn, entry, now)
        rev = settings.bump_revision(conn, now)
        audit.add(conn, revision=rev, entity='ledger_entry', entity_id=entry['id'], action='create', after=entry, source=source,
                  client=client, request_id=request_id, now=now)
    return entry
