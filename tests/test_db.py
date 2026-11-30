"""Database: migrations on an empty file, the seed matches the browser's demo data, reset, history rules.

Run:  .venv\\Scripts\\python.exe -m unittest discover -s tests -p "test_*.py"
"""
import json
import os
import sqlite3
import unittest

from helpers import ROOT, AppTest

from lalia import db
from lalia.services import seed as seed_data
from lalia.services import stock


class DbTest(AppTest):
    def test_migrations_create_schema_once(self):
        conn = self.db()
        tables = {r['name'] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        for t in ('products', 'stock_movements', 'customers', 'vendors', 'vendor_items', 'orders', 'order_lines', 'purchase_orders',
                  'po_versions', 'po_lines', 'ledger_entries', 'negotiation_threads', 'negotiation_messages', 'complaints',
                  'notify_list', 'settings', 'audit_log', 'inventory_sync_runs', 'schema_version', 'idempotency_keys'):
            self.assertIn(t, tables)
        self.assertEqual(db.schema_version(conn), len(db.migration_files()))
        self.assertEqual(db.migrate(conn), [])          # running again applies nothing
        for t in ('products', 'orders', 'audit_log', 'stock_movements', 'customers'):
            cols = {r['name'] for r in conn.execute(f'PRAGMA table_info({t})')}
            self.assertTrue({'created_at', 'updated_at'} <= cols, t)
        self.assertEqual(conn.execute('PRAGMA foreign_keys').fetchone()[0], 1)

    def test_seed_matches_demo_data(self):
        s = self.state()['state']
        with open(os.path.join(ROOT, 'data', 'catalogue.json'), encoding='utf-8') as f:
            catalogue = json.load(f)['products']
        self.assertEqual([p['id'] for p in s['products']], [p['id'] for p in catalogue])
        onion = next(p for p in s['products'] if p['id'] == 'onion')
        self.assertEqual((onion['ta'], onion['sackQty'], onion['price'], onion['stock']), ('வெங்காயம்', 10, 35, 90))
        self.assertIn('vengayam', onion['synonyms'])
        rice = next(p for p in s['products'] if p['id'] == 'rice')
        self.assertEqual(rice['discountRules'], [{'minQty': 10, 'pct': 3}, {'minQty': 25, 'pct': 5}])
        self.assertEqual([c['id'] for c in s['customers']], ['lakshmi', 'hostel', 'annapoorna'])
        self.assertEqual([v['id'] for v in s['suppliers']], ['murugan', 'kaveri', 'selvam', 'balaji'])
        self.assertEqual(len(s['pos']), 14)
        self.assertEqual(len([t for t in s['threads'] if t['kind'] == 'supplier']), 1)
        # Times are relative to now: Murugan's counter-offer is still 40 minutes old, onion last paid ₹28.
        sup = next(t for t in s['threads'] if t['kind'] == 'supplier')
        import time
        self.assertAlmostEqual((time.time() * 1000 - sup['waitingSince']) / 60000, 40, delta=2)
        last_onion = max((po for po in s['pos'] if any(l['productId'] == 'onion' for l in po['lines'])), key=lambda p: p['receivedTs'])
        self.assertEqual(next(l['rate'] for l in last_onion['lines'] if l['productId'] == 'onion'), 28)

    def test_seed_template_resolves_dates(self):
        state = seed_data.demo_state(os.path.join(ROOT, 'data'), 330, now_ms=1_800_000_000_000)
        dates = [po['delivery']['date'] for po in state['pos']]
        self.assertTrue(all(seed_data.is_date(d) for d in dates))
        flat = json.dumps(state)
        self.assertNotIn('"$now"', flat)
        self.assertNotIn('"$day"', flat)

    def test_stock_equals_sum_of_movements(self):
        conn = self.db()
        for (pid,) in conn.execute('SELECT id FROM products'):
            self.assertTrue(stock.consistent(conn, pid), pid)

    def test_reset_reseeds_and_keeps_history(self):
        s = self.state()
        s['state']['orders'] = s['state']['orders'][:3]
        s['state']['products'][0]['stock'] = 1
        r = self.client.put('/api/v1/state', json={'revision': s['revision'], 'state': s['state']})
        self.assertEqual(r.status_code, 200, r.get_json())
        conn = self.db()
        audit_before = conn.execute('SELECT COUNT(*) FROM audit_log').fetchone()[0]
        r = self.client.post('/api/v1/state/reset', json={})
        self.assertEqual(r.status_code, 200)
        fresh = r.get_json()['state']
        self.assertEqual(len(fresh['orders']), 106)
        self.assertEqual(fresh['products'][0]['stock'], 60)
        self.assertGreater(conn.execute('SELECT COUNT(*) FROM audit_log').fetchone()[0], audit_before)
        self.assertTrue(stock.consistent(conn, fresh['products'][0]['id']))

    def test_history_tables_are_append_only(self):
        conn = self.db()
        with self.assertRaises(sqlite3.IntegrityError):
            conn.execute('DELETE FROM audit_log')
        with self.assertRaises(sqlite3.IntegrityError):
            conn.execute('UPDATE stock_movements SET delta = 0')


if __name__ == '__main__':
    unittest.main()
