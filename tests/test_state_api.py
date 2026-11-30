"""State API: GET / PUT with revisions, 409 on a stale revision, audit rows, stock movements."""
import json
import unittest

from helpers import AppTest


class StateApiTest(AppTest):
    def put(self, rev, state, **kw):
        return self.client.put('/api/v1/state', json={'revision': rev, 'state': state, **kw})

    def test_get_has_revision_and_shape(self):
        r = self.client.get('/api/v1/state')
        j = r.get_json()
        self.assertEqual(r.headers['ETag'], f'"{j["revision"]}"')
        for k in ('products', 'customers', 'suppliers', 'orders', 'pos', 'calls', 'ledger', 'threads', 'complaints', 'notifyList',
                  'sessions', 'seq', 'settings'):
            self.assertIn(k, j['state'])
        self.assertEqual(self.client.get('/api/v1/state/revision').get_json()['revision'], j['revision'])

    def test_put_saves_only_changes_with_audit(self):
        s = self.state()
        st = s['state']
        st['customers'][0]['area'] = 'Anna Nagar'
        st['settings']['lang'] = 'en'
        st['sessions']['lakshmi'] = {'messages': [{'id': 'm1', 'from': 'customer', 'text': 'Rendu kilo thakkali'}], 'draft': None}
        r = self.put(s['revision'], st, source='voice')
        self.assertEqual(r.status_code, 200, r.get_json())
        self.assertEqual(r.get_json()['revision'], s['revision'] + 1)
        again = self.state()
        self.assertEqual(again['state']['customers'][0]['area'], 'Anna Nagar')
        self.assertEqual(again['state']['sessions']['lakshmi']['messages'][0]['text'], 'Rendu kilo thakkali')
        self.assertNotIn('id', again['state']['sessions']['lakshmi'])
        conn = self.db()
        row = conn.execute("SELECT * FROM audit_log WHERE entity = 'customer' AND entity_id = 'lakshmi'").fetchone()
        self.assertEqual((row['action'], row['source']), ('update', 'voice'))
        self.assertEqual(json.loads(row['before']), {'area': 'Gandhi Nagar'})
        self.assertEqual(json.loads(row['after']), {'area': 'Anna Nagar'})
        self.assertEqual(conn.execute("SELECT COUNT(*) FROM audit_log WHERE entity = 'order'").fetchone()[0], 0)   # unchanged → not written

    def test_stale_revision_is_409_with_current_state(self):
        s = self.state()
        st = s['state']
        st['customers'][0]['area'] = 'X'
        self.assertEqual(self.put(s['revision'], st).status_code, 200)
        st['customers'][1]['area'] = 'Y'
        r = self.put(s['revision'], st)                      # the other tab still has the old revision
        self.assertEqual(r.status_code, 409)
        j = r.get_json()
        self.assertEqual(j['error']['code'], 'revision_conflict')
        self.assertEqual(j['revision'], s['revision'] + 1)
        self.assertEqual(j['state']['customers'][0]['area'], 'X')
        self.assertNotEqual(j['state']['customers'][1]['area'], 'Y')

    def test_if_match_header_wins(self):
        s = self.state()
        r = self.client.put('/api/v1/state', json={'revision': s['revision'], 'state': s['state']}, headers={'If-Match': '"999"'})
        self.assertEqual(r.status_code, 409)

    def test_new_order_reduces_stock_with_order_movement(self):
        s = self.state()
        st = s['state']
        tomato = next(p for p in st['products'] if p['id'] == 'tomato')
        tomato['stock'] = tomato['stock'] - 2
        st['orders'].append({'id': 'VM-1001', 'customerId': 'lakshmi', 'items': [{'productId': 'tomato', 'qty': 2, 'price': 40, 'net': 80}],
                             'subtotal': 80, 'discount': 0, 'total': 80, 'status': 'New', 'ts': 1, 'channel': 'voice', 'history': []})
        self.assertEqual(self.put(s['revision'], st).status_code, 200)
        conn = self.db()
        mv = conn.execute("SELECT * FROM stock_movements WHERE product_id = 'tomato' ORDER BY id DESC").fetchone()
        self.assertEqual((mv['delta'], mv['reason'], mv['ref']), (-2, 'order', 'VM-1001'))
        self.assertEqual(conn.execute("SELECT COUNT(*) FROM order_lines WHERE order_id = 'VM-1001'").fetchone()[0], 1)

    def test_removed_records_are_archived_not_deleted(self):
        s = self.state()
        st = s['state']
        gone = st['ledger'].pop()
        self.assertEqual(self.put(s['revision'], st).status_code, 200)
        conn = self.db()
        row = conn.execute('SELECT archived FROM ledger_entries WHERE id = ?', (gone['id'],)).fetchone()
        self.assertEqual(row['archived'], 1)
        self.assertNotIn(gone['id'], [e['id'] for e in self.state()['state']['ledger']])

    def test_invalid_state_is_rejected_with_details(self):
        s = self.state()
        st = s['state']
        st['products'][2]['price'] = -5
        st['surprise'] = 1
        r = self.put(s['revision'], st)
        self.assertEqual(r.status_code, 400)
        fields = {d['field'] for d in r.get_json()['error']['details']}
        self.assertIn('state.products[2].price', fields)
        self.assertIn('state.surprise', fields)


if __name__ == '__main__':
    unittest.main()
