"""Credit book: customer kadan (sale / receipt) and vendor payables (purchase / payment / credit-note)."""
from .base import DocRepository, ms, num

ledger = DocRepository('ledger_entries', 'ledger_entry', columns={
    'party': lambda d: d.get('party') if d.get('party') in ('customer', 'vendor') else 'customer',
    'party_id': lambda d: str(d.get('partyId') or ''),
    'type': lambda d: d.get('type') or '',
    'amount': lambda d: num(d.get('amount')) or 0,
    'ts': lambda d: ms(d.get('ts')),
    'due': lambda d: ms(d.get('due')),
    'ref': lambda d: d.get('ref'),
    'method': lambda d: d.get('method'),
    'proof_text': lambda d: (d.get('proof') or {}).get('text') if isinstance(d.get('proof'), dict) else None,
}, filters={'party': 'party', 'party_id': 'party_id', 'type': 'type', 'customer_id': 'party_id', 'vendor_id': 'party_id'})


def balance(conn, party, party_id):
    r = conn.execute("SELECT COALESCE(SUM(CASE WHEN type IN ('purchase','sale') THEN amount ELSE -amount END), 0) AS b "
                     'FROM ledger_entries WHERE party = ? AND party_id = ? AND archived = 0', (party, party_id)).fetchone()
    return round(r['b'], 2)
