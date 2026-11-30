"""Request bodies (pydantic v2). Every model rejects unknown fields and checks types, ranges,
enums, string lengths and list sizes before any service runs."""
from typing import Annotated, Any, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field, field_validator

UNITS = ('kg', 'g', 'L', 'ml', 'nos', 'packet', 'dozen', 'bunch', 'box', 'sack')
Unit = Literal['kg', 'g', 'L', 'ml', 'nos', 'packet', 'dozen', 'bunch', 'box', 'sack']
Id = Annotated[str, Field(min_length=1, max_length=64, pattern=r'^[A-Za-z0-9_.:-]+$')]
Text = Annotated[str, Field(max_length=2000)]
Short = Annotated[str, Field(max_length=200)]


class Strict(BaseModel):
    model_config = ConfigDict(extra='forbid', str_strip_whitespace=True)


class Loose(BaseModel):
    """Objects the browser owns: known fields checked, other fields kept as they are."""
    model_config = ConfigDict(extra='allow')


# ── State ───────────────────────────────────────────────────
class ProductDoc(Loose):
    id: Id
    name: Annotated[str, Field(min_length=1, max_length=200)]
    unit: Annotated[str, Field(min_length=1, max_length=20)]
    price: Annotated[float, Field(ge=0)]
    stock: float = 0
    synonyms: Annotated[list[Short], Field(max_length=200)] = []


class Record(Loose):
    id: Annotated[str, Field(min_length=1, max_length=80)]

    @field_validator('id', mode='before')
    @classmethod
    def _id_str(cls, v):
        return str(v) if isinstance(v, (int, float)) else v


Records = Annotated[list[Record], Field(max_length=20000)]


class StateDoc(Strict):
    version: int
    products: Annotated[list[ProductDoc], Field(max_length=10000)]
    customers: Records
    suppliers: Records
    orders: Records
    complaints: Records
    threads: Records
    pos: Records
    calls: Records
    ledger: Records
    notifyList: Records
    sessions: dict[str, dict[str, Any]]
    seq: dict[str, Annotated[float, Field(ge=0)]]
    settings: dict[str, Any]

    @field_validator('products', 'customers', 'suppliers', 'orders', 'complaints', 'threads', 'pos', 'calls', 'ledger', 'notifyList')
    @classmethod
    def _unique_ids(cls, v):
        ids = [x.id for x in v]
        if len(ids) != len(set(ids)):
            raise ValueError('ids must be unique')
        return v


class StatePut(Strict):
    revision: Annotated[int, Field(ge=0)]
    state: StateDoc
    source: Literal['voice', 'tap', 'api'] = 'tap'


class Empty(Strict):
    pass


# ── Products, stock ─────────────────────────────────────────
class DiscountRule(Strict):
    minQty: Annotated[float, Field(gt=0)]
    pct: Annotated[float, Field(ge=0, le=90)]


class ProductPatch(Strict):
    revision: Optional[int] = None
    name: Optional[Annotated[str, Field(min_length=1, max_length=200)]] = None
    ta: Optional[Annotated[str, Field(max_length=200)]] = None
    category: Optional[Annotated[str, Field(max_length=100)]] = None
    unit: Optional[Unit] = None
    price: Optional[Annotated[float, Field(ge=0)]] = None
    cost: Optional[Annotated[float, Field(ge=0)]] = None
    low_at: Optional[Annotated[float, Field(ge=0)]] = None
    max_discount: Optional[Annotated[float, Field(ge=0, le=90)]] = None
    min_price: Optional[Annotated[float, Field(ge=0)]] = None
    auto_pct: Optional[Annotated[float, Field(ge=0, le=90)]] = None
    synonyms: Optional[Annotated[list[Annotated[str, Field(min_length=1, max_length=80)]], Field(max_length=100)]] = None
    discount_rules: Optional[Annotated[list[DiscountRule], Field(max_length=20)]] = None
    sku: Optional[Annotated[str, Field(min_length=1, max_length=64)]] = None


class StockMovementCreate(Strict):
    product_id: Id
    delta: float
    reason: Literal['grn', 'return', 'adjust']
    ref: Optional[Short] = None
    note: Optional[Short] = None

    @field_validator('delta')
    @classmethod
    def _nonzero(cls, v):
        if v == 0:
            raise ValueError('must not be 0')
        if abs(v) > 1_000_000:
            raise ValueError('is too large')
        return v


# ── Orders ──────────────────────────────────────────────────
class OrderLineIn(Strict):
    product_id: Id
    qty: Annotated[float, Field(gt=0, le=100000)]
    price: Optional[Annotated[float, Field(ge=0)]] = None     # agreed price per unit (defaults to the catalogue price)


class OrderCreate(Strict):
    customer_id: Id
    lines: Annotated[list[OrderLineIn], Field(min_length=1, max_length=100)]
    channel: Literal['api', 'whatsapp', 'ivr', 'voice', 'tap'] = 'api'
    payment_method: Optional[Literal['cash', 'upi', 'credit']] = None
    note: Optional[Short] = None


# ── Ledger ──────────────────────────────────────────────────
LEDGER_TYPES = {'customer': ('sale', 'receipt'), 'vendor': ('purchase', 'payment', 'credit-note')}


class LedgerCreate(Strict):
    party: Literal['customer', 'vendor']
    party_id: Id
    type: Literal['sale', 'receipt', 'purchase', 'payment', 'credit-note']
    amount: Annotated[float, Field(gt=0, le=10_000_000)]
    ref: Optional[Short] = None
    note: Optional[Short] = None
    method: Optional[Literal['cash', 'upi', 'bank', 'cheque', 'credit']] = None
    due_days: Optional[Annotated[int, Field(ge=0, le=365)]] = None
    proof_text: Optional[Text] = None


# ── Inventory ───────────────────────────────────────────────
class ReviewDecision(Strict):
    items: Annotated[list[Annotated[str, Field(min_length=1, max_length=40)]], Field(min_length=1, max_length=1000)]
    action: Literal['accept', 'reject'] = 'accept'


# ── Speech ──────────────────────────────────────────────────
class TranscribeIn(Strict):
    audio: Annotated[str, Field(min_length=1, max_length=36 * 1024 * 1024)]
    hints: Annotated[list[Annotated[str, Field(max_length=80)]], Field(max_length=300)] = []
    languages: Optional[Annotated[list[Annotated[str, Field(min_length=2, max_length=5)]], Field(max_length=5)]] = None


class TranslateIn(Strict):
    model_config = ConfigDict(extra='forbid', populate_by_name=True)
    text: Annotated[str, Field(min_length=1, max_length=2000)]
    to: Literal['en', 'ta', 'tanglish'] = 'en'
    from_: Optional[Annotated[str, Field(max_length=20)]] = Field(default=None, alias='from')


class CatalogueItem(Loose):
    id: Id


class UnderstandIn(Strict):
    text: Annotated[str, Field(min_length=1, max_length=2000)]
    lang: Optional[Annotated[str, Field(max_length=20)]] = None
    catalogue: Annotated[list[CatalogueItem], Field(max_length=5000)] = []
