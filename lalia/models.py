"""Typed records and how each is shown by the API.

The browser keeps camelCase objects with millisecond timestamps; the API speaks snake_case,
ISO 8601 UTC timestamps, money as rupees with 2 decimals and string IDs. These dataclasses
are that API shape; `from_*` builds them from repository rows/documents.
"""
from dataclasses import asdict, dataclass, field
from typing import Any, Optional

from .db import iso, loads


def money(v):
    return None if v is None else round(float(v) + 0.0, 2)


def qty(v):
    return None if v is None else round(float(v), 3)


@dataclass
class Product:
    id: str
    sku: Optional[str]
    name: str
    ta: str
    category: str
    unit: str
    price: float
    cost: Optional[float]
    stock: float
    low_at: Optional[float]
    pack_size: Optional[float]
    pack_unit: Optional[str]
    sack_qty: Optional[float]
    box_qty: Optional[float]
    max_discount: Optional[float]
    min_price: Optional[float]
    auto_pct: Optional[float]
    synonyms: list
    discount_rules: list
    source: str
    needs_local_names: bool
    inventory_synced_at: Optional[str]
    revision: int
    created_at: str
    updated_at: str

    @classmethod
    def from_row(cls, r):
        return cls(id=r['id'], sku=r['sku'], name=r['name'], ta=r['ta'], category=r['category'], unit=r['unit'],
                   price=money(r['price']), cost=money(r['cost']), stock=qty(r['stock']), low_at=r['low_at'],
                   pack_size=r['pack_size'], pack_unit=r['pack_unit'], sack_qty=r['sack_qty'], box_qty=r['box_qty'],
                   max_discount=r['max_discount'], min_price=money(r['min_price']), auto_pct=r['auto_pct'],
                   synonyms=loads(r['synonyms'], []), discount_rules=loads(r['discount_rules'], []), source=r['source'],
                   needs_local_names=bool(r['needs_local_names']), inventory_synced_at=r['inventory_synced_at'],
                   revision=r['row_version'], created_at=r['created_at'], updated_at=r['updated_at'])


@dataclass
class StockMovement:
    id: str
    product_id: str
    delta: float
    stock_after: float
    reason: str
    ref: Optional[str]
    note: Optional[str]
    ts: str

    @classmethod
    def from_row(cls, r):
        return cls(id=str(r['id']), product_id=r['product_id'], delta=qty(r['delta']), stock_after=qty(r['stock_after']),
                   reason=r['reason'], ref=r['ref'], note=r['note'], ts=r['ts'])


@dataclass
class Customer:
    id: str
    name: str
    ta: Optional[str]
    kind: Optional[str]
    area: Optional[str]
    phone_last4: Optional[str]       # full numbers are not exposed by the API
    created_at: str
    updated_at: str

    @classmethod
    def from_row(cls, r):
        d = loads(r['doc'], {})
        phone = ''.join(ch for ch in str(d.get('phone') or '') if ch.isdigit())
        return cls(id=r['id'], name=d.get('name', ''), ta=d.get('ta'), kind=d.get('kind'), area=d.get('area'),
                   phone_last4=phone[-4:] or None, created_at=r['created_at'], updated_at=r['updated_at'])


@dataclass
class Vendor:
    id: str
    name: str
    kind: Optional[str]
    place: Optional[str]
    credit_days: Optional[int]
    items: list
    phone_last4: Optional[str]
    created_at: str
    updated_at: str

    @classmethod
    def from_row(cls, r):
        d = loads(r['doc'], {})
        phone = ''.join(ch for ch in str(d.get('phone') or '') if ch.isdigit())
        return cls(id=r['id'], name=d.get('name', ''), kind=d.get('kind'), place=d.get('place'), credit_days=d.get('creditDays'),
                   items=list(d.get('items') or []), phone_last4=phone[-4:] or None, created_at=r['created_at'], updated_at=r['updated_at'])


@dataclass
class OrderLine:
    product_id: str
    name: str
    qty: float
    unit: str
    price: float
    discount_pct: float
    gross: float
    discount: float
    net: float


@dataclass
class Order:
    id: str
    customer_id: str
    status: str
    channel: Optional[str]
    lines: list
    subtotal: float
    discount: float
    total: float
    payment_method: Optional[str]
    ordered_at: Optional[str]
    created_at: Optional[str] = None
    updated_at: Optional[str] = None

    @classmethod
    def from_doc(cls, d, row=None):
        lines = [asdict(OrderLine(product_id=i.get('productId'), name=i.get('name', ''), qty=qty(i.get('qty')), unit=i.get('unit', ''),
                                  price=money(i.get('price')), discount_pct=float(i.get('discountPct') or 0), gross=money(i.get('gross')),
                                  discount=money(i.get('disc') or 0), net=money(i.get('net')))) for i in d.get('items') or []]
        return cls(id=str(d['id']), customer_id=d.get('customerId'), status=d.get('status'), channel=d.get('channel'), lines=lines,
                   subtotal=money(d.get('subtotal')), discount=money(d.get('discount') or 0), total=money(d.get('total')),
                   payment_method=(d.get('payment') or {}).get('method'), ordered_at=iso(d.get('ts')),
                   created_at=row['created_at'] if row else None, updated_at=row['updated_at'] if row else None)


@dataclass
class PurchaseOrder:
    id: str
    vendor_id: str
    status: str
    version: int
    lines: list
    total: float
    delivery: Optional[dict]
    versions: list
    ack_status: Optional[str]
    created_at: Optional[str]
    updated_at: Optional[str]

    @classmethod
    def from_doc(cls, d, row=None):
        lines = [{'line_id': str(l.get('lid')), 'product_id': l.get('productId'), 'said': l.get('raw'), 'qty': qty(l.get('qty')),
                  'unit': l.get('unit'), 'rate': money(l.get('rate')), 'level': l.get('level')}
                 for l in d.get('lines') or [] if not l.get('removed')]
        versions = [{'version': v.get('v'), 'total': money(v.get('total')), 'reason': v.get('reason'), 'locked_at': iso(v.get('ts')),
                     'lines': [{'product_id': x.get('productId'), 'qty': qty(x.get('qty')), 'unit': x.get('unit'), 'rate': money(x.get('rate'))}
                               for x in v.get('lines') or []]} for v in d.get('versions') or []]
        total = sum((l['qty'] or 0) * (l['rate'] or 0) for l in lines)
        return cls(id=str(d['id']), vendor_id=d.get('vendorId'), status=d.get('status'), version=int(d.get('version') or 0),
                   lines=lines, total=money(total), delivery=d.get('delivery'), versions=versions,
                   ack_status=(d.get('ack') or {}).get('status'), created_at=iso(d.get('createdTs')),
                   updated_at=row['updated_at'] if row else iso(d.get('updatedTs')))


@dataclass
class LedgerEntry:
    id: str
    party: str
    party_id: str
    type: str
    amount: float
    ref: Optional[str]
    note: Optional[str]
    method: Optional[str]
    due_at: Optional[str]
    proof_text: Optional[str]
    entry_at: Optional[str]
    created_at: Optional[str] = None
    updated_at: Optional[str] = None

    @classmethod
    def from_doc(cls, d, row=None):
        proof = d.get('proof') if isinstance(d.get('proof'), dict) else {}
        return cls(id=str(d['id']), party=d.get('party'), party_id=str(d.get('partyId')), type=d.get('type'), amount=money(d.get('amount')),
                   ref=d.get('ref') or None, note=d.get('note') or None, method=d.get('method'), due_at=iso(d.get('due')),
                   proof_text=proof.get('text'), entry_at=iso(d.get('ts')),
                   created_at=row['created_at'] if row else None, updated_at=row['updated_at'] if row else None)


@dataclass
class InventorySyncRun:
    id: str
    status: str
    source: str
    file_name: Optional[str]
    rows: int
    matched: int
    updated: int
    added: int
    unmatched: list = field(default_factory=list)
    review: list = field(default_factory=list)
    errors: list = field(default_factory=list)


def out(obj: Any):
    return asdict(obj)
