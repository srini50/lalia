"""Inventory sync: header mapping (CSV, XLSX, JSON), matching, new / missing items, review rules, stock movements."""
import io
import json
import os
import unittest

from helpers import ROOT, AppTest

from lalia.services import inventory_sync as inv

HEAD = 'Item Code,Stock Item,Group,Closing Stock,Unit,Purchase Rate,MRP\n'


def csv_file(body, title=True):
    text = ('Vel Mart\nStock Summary\n\n' if title else '') + HEAD + body
    return io.BytesIO(text.encode('utf-8'))


class InventorySyncTest(AppTest):
    def upload(self, data, name='stock.csv', **headers):
        return self.client.post('/api/v1/inventory/imports', data={'file': (data, name)}, content_type='multipart/form-data', headers=headers)

    def product(self, pid):
        return self.client.get(f'/api/v1/products/{pid}').get_json()

    def test_sample_export_matches_catalogue(self):
        with open(os.path.join(ROOT, 'data', 'inventory_sample.csv'), 'rb') as f:
            r = self.upload(io.BytesIO(f.read()), 'inventory_sample.csv')
        self.assertEqual(r.status_code, 201, r.get_json())
        j = r.get_json()
        self.assertEqual((j['rows'], j['matched'], j['added'], j['needs_review']), (35, 35, 0, 0))
        self.assertEqual(j['unmatched'], [])
        self.assertEqual(j['status'], 'ok')

    def test_header_mapping_and_units(self):
        m = inv.load_mapping(os.path.join(ROOT, 'data', 'inventory_mapping.json'))
        rows, errors = inv.read_rows((HEAD + 'X1,Sugar,Grocery,"1,200",Kgs,40,₹45.00\nX2,Milk,Dairy,40,Ltr,48,60\nX3,Eggs,Dairy,300,Pcs,5.5,7\n').encode(), 'csv', m)
        self.assertEqual(errors, [])
        self.assertEqual([(r['unit'], r['stock'], r['price']) for r in rows], [('kg', 1200, 45), ('L', 40, 60), ('nos', 300, 7)])
        # Vyapar-style headers
        rows, _ = inv.read_rows(b'Item Name,Item Code,Category,Sale Price,Purchase Price,Stock Quantity,Unit\nSalt,S1,Grocery,25,18,80,KG\n', 'csv',
                                {**m, 'fields': {**m['fields'], 'stock': ['Stock Quantity', *m['fields']['stock']], 'price': ['Sale Price', *m['fields']['price']], 'cost': ['Purchase Price', *m['fields']['cost']]}})
        self.assertEqual((rows[0]['name'], rows[0]['price'], rows[0]['cost'], rows[0]['stock'], rows[0]['unit']), ('Salt', 25, 18, 80, 'kg'))

    def test_xlsx_import(self):
        from openpyxl import Workbook
        wb = Workbook()
        ws = wb.active
        ws.append(['Stock Summary'])
        ws.append([])
        ws.append(['Item Code', 'Stock Item', 'Group', 'Closing Stock', 'Unit', 'Purchase Rate', 'MRP'])
        ws.append(['VM1001', 'Tomato', 'Vegetables', 55, 'Kgs', 32, 42])
        ws.append([1099, 'Horlicks 500g', 'Beverages', 12, 'Nos', 220, 260])
        buf = io.BytesIO()
        wb.save(buf)
        buf.seek(0)
        r = self.upload(buf, 'stock.xlsx')
        self.assertEqual(r.status_code, 201, r.get_json())
        j = r.get_json()
        self.assertEqual((j['matched'], j['added']), (1, 1))
        t = self.product('tomato')
        self.assertEqual((t['stock'], t['price']), (55, 42))
        new = self.product(j['added_items'][0]['product_id'])
        self.assertEqual((new['sku'], new['source'], new['needs_local_names'], new['ta'], new['synonyms']), ('1099', 'inventory', True, '', ['horlicks 500g']))

    def test_matching_order_sku_name_synonym(self):
        body = ('VM1002,Big Onion,Vegetables,80,Kgs,28,35\n'     # sku wins over a different name
                ',Rice (Ponni),Grains,450,Kgs,40,46\n'            # exact name
                ',THAKKALI,Vegetables,50,Kgs,32,40\n'             # synonym after normalising
                ',Atta - Wheat Flour,Grains,70,Kgs,44,55\n')      # punctuation ignored
        j = self.upload(csv_file(body)).get_json()
        self.assertEqual(j['matched'], 4)
        self.assertEqual(self.product('onion')['stock'], 80)
        self.assertEqual(self.product('rice')['stock'], 450)
        self.assertEqual(self.product('tomato')['stock'], 50)
        self.assertEqual(self.product('atta')['stock'], 70)

    def test_lalia_fields_are_kept(self):
        self.upload(csv_file('VM1002,Onion,Vegetables,80,Kgs,29,36\n'))
        onion = self.product('onion')
        self.assertEqual((onion['price'], onion['cost'], onion['ta'], onion['sack_qty']), (36, 29, 'வெங்காயம்', 10))
        self.assertIn('vengayam', onion['synonyms'])
        self.assertEqual(onion['discount_rules'], [{'minQty': 10, 'pct': 2}])

    def test_new_item_added_missing_item_kept(self):
        j = self.upload(csv_file('VM1001,Tomato,Vegetables,60,Kgs,32,40\nNEW1,Ragi Flour,Grains,25,Kgs,45,60\n')).get_json()
        self.assertEqual(j['added'], 1)
        self.assertEqual(len(j['unmatched']), 34)                 # every other product: listed …
        self.assertIn('onion', [u['product_id'] for u in j['unmatched']])
        self.assertEqual(self.product('onion')['id'], 'onion')    # … and kept
        state = self.state()['state']
        ragi = next(p for p in state['products'] if p['name'] == 'Ragi Flour')
        self.assertTrue(ragi['needsLocalNames'])
        self.assertEqual(ragi['stock'], 25)

    def test_unit_mismatch_and_big_price_change_held_for_review(self):
        j = self.upload(csv_file('VM1012,Milk (Toned),Dairy,40,Pkt,48,30\n'      # Lalia sells milk by the litre
                                 'VM1020,Rice (Ponni),Grains,500,Kgs,40,60\n'      # 46 → 60 is +30%
                                 'VM1026,Salt,Grocery,80,Kgs,20,26\n')).get_json()   # 25 → 26 is fine
        self.assertEqual(j['status'], 'review')
        kinds = {(i['kind'], i['product_id']) for i in j['review']}
        self.assertEqual(kinds, {('unit', 'milk'), ('price', 'rice')})
        self.assertEqual(self.product('milk')['unit'], 'L')
        self.assertEqual(self.product('rice')['price'], 46)
        self.assertEqual(self.product('salt')['price'], 26)
        price_item = next(i for i in j['review'] if i['kind'] == 'price')
        r = self.client.post(f'/api/v1/inventory/sync-runs/{j["id"]}/decisions', json={'items': [price_item['id']]})
        self.assertEqual(r.status_code, 200, r.get_json())
        self.assertEqual(self.product('rice')['price'], 60)
        unit_item = next(i for i in j['review'] if i['kind'] == 'unit')
        r = self.client.post(f'/api/v1/inventory/sync-runs/{j["id"]}/decisions', json={'items': [unit_item['id']], 'action': 'reject'})
        self.assertEqual(r.get_json()['status'], 'ok')
        self.assertEqual(self.product('milk')['unit'], 'L')
        again = self.client.post(f'/api/v1/inventory/sync-runs/{j["id"]}/decisions', json={'items': [unit_item['id']]})
        self.assertEqual(again.status_code, 422)

    def test_fuzzy_match_is_only_a_suggestion(self):
        j = self.upload(csv_file(',Tomatoe,Vegetables,10,Kgs,32,40\n')).get_json()
        self.assertEqual(j['added'], 0)
        item = j['review'][0]
        self.assertEqual((item['kind'], item['product_id']), ('match', 'tomato'))
        self.assertEqual(self.product('tomato')['stock'], 60)    # nothing applied

    def test_stock_movement_written_and_revision_bumped(self):
        rev = self.client.get('/api/v1/state/revision').get_json()['revision']
        j = self.upload(csv_file('VM1001,Tomato,Vegetables,48,Kgs,32,40\n')).get_json()
        mv = self.client.get('/api/v1/stock-movements?product_id=tomato&reason=inventory_sync').get_json()['data']
        self.assertEqual((mv[-1]['delta'], mv[-1]['stock_after'], mv[-1]['ref']), (-12, 48, f'sync-{j["id"]}'))
        self.assertGreater(self.client.get('/api/v1/state/revision').get_json()['revision'], rev)
        runs = self.client.get('/api/v1/inventory/sync-runs').get_json()['data']
        self.assertEqual(runs[-1]['id'], j['id'])

    def test_bad_file_is_reported(self):
        r = self.upload(io.BytesIO(b'just,some,columns\n1,2,3\n'))
        self.assertEqual(r.status_code, 400)
        self.assertEqual(r.get_json()['error']['code'], 'invalid_file')
        runs = self.client.get('/api/v1/inventory/sync-runs?status=failed').get_json()['data']
        self.assertEqual(len(runs), 1)

    def test_json_export_and_configured_source(self):
        data = json.dumps({'items': [{'SKU': 'VM1001', 'Product': 'Tomato', 'Qty': 33, 'MRP': 40, 'Unit': 'kg'}]}).encode()
        path = os.path.join(self.tmp, 'export.json')
        with open(path, 'wb') as f:
            f.write(data)
        self.assertEqual(self.client.post('/api/v1/inventory/sync-runs', json={}).status_code, 501)   # not configured
        self.app.config['INVENTORY_SOURCE'] = path
        r = self.client.post('/api/v1/inventory/sync-runs', json={})
        self.assertEqual(r.status_code, 201, r.get_json())
        self.assertEqual(self.product('tomato')['stock'], 33)


if __name__ == '__main__':
    unittest.main()
