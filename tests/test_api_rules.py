"""API rules: one error format, auth, revisions, idempotency, rate limits, pagination, deprecated aliases."""
import unittest

from helpers import AppTest

ERROR_KEYS = {'code', 'message', 'details', 'request_id'}


class ValidationTest(AppTest):
    def test_validation_errors_use_one_format(self):
        r = self.client.post('/api/v1/orders', json={'customer_id': 'lakshmi', 'lines': [{'product_id': 'rice', 'qty': 1},
                                                                                         {'product_id': 'oil', 'qty': 2},
                                                                                         {'product_id': 'milk', 'qty': 0}], 'colour': 'red'})
        self.assertEqual(r.status_code, 400)
        err = r.get_json()['error']
        self.assertEqual(set(err), ERROR_KEYS)
        self.assertEqual(err['code'], 'validation_error')
        self.assertIn({'field': 'lines[2].qty', 'issue': 'must be > 0'}, err['details'])
        self.assertIn({'field': 'colour', 'issue': 'unknown field'}, err['details'])
        self.assertEqual(err['request_id'], r.headers['X-Request-ID'])

    def test_enums_and_ranges(self):
        r = self.client.post('/api/v1/ledger-entries', json={'party': 'friend', 'party_id': 'x', 'type': 'sale', 'amount': -1})
        fields = {d['field'] for d in r.get_json()['error']['details']}
        self.assertEqual(fields, {'party', 'amount'})
        r = self.client.patch('/api/v1/products/rice', json={'price': -1, 'unit': 'bag', 'revision': 1})
        self.assertEqual({d['field'] for d in r.get_json()['error']['details']}, {'price', 'unit'})

    def test_business_rule_is_422(self):
        r = self.client.post('/api/v1/orders', json={'customer_id': 'lakshmi', 'lines': [{'product_id': 'aavin-milk', 'qty': 1}]})
        self.assertEqual(r.status_code, 422)
        self.assertEqual(r.get_json()['error']['details'][0]['field'], 'lines[0].qty')
        r = self.client.post('/api/v1/ledger-entries', json={'party': 'customer', 'party_id': 'lakshmi', 'type': 'payment', 'amount': 10})
        self.assertEqual(r.status_code, 422)

    def test_not_found_and_method_errors_are_json(self):
        r = self.client.get('/api/v1/orders/NOPE')
        self.assertEqual((r.status_code, r.get_json()['error']['code']), (404, 'not_found'))
        r = self.client.get('/api/v1/nothing-here')
        self.assertEqual(r.get_json()['error']['code'], 'not_found')
        r = self.client.delete('/api/v1/ledger-entries/LG-1')        # history is never deleted
        self.assertEqual((r.status_code, r.get_json()['error']['code']), (405, 'method_not_allowed'))

    def test_never_returns_a_stack_trace(self):
        from unittest import mock
        with mock.patch('lalia.services.state.load', side_effect=RuntimeError('secret detail')):
            r = self.client.get('/api/v1/state')
        self.assertEqual(r.status_code, 500)
        self.assertNotIn('secret detail', r.get_data(as_text=True))
        self.assertNotIn('Traceback', r.get_data(as_text=True))
        self.assertEqual(r.get_json()['error']['code'], 'internal_error')


class AuthTest(AppTest):
    config = {'API_KEYS': {'k-pos-123': 'pos'}}

    def test_api_key_required(self):
        r = self.client.get('/api/v1/products')
        self.assertEqual(r.status_code, 401)
        self.assertEqual(set(r.get_json()['error']), ERROR_KEYS)
        self.assertEqual(self.client.get('/api/v1/products', headers={'Authorization': 'Bearer wrong'}).status_code, 401)
        self.assertEqual(self.client.get('/api/v1/products', headers={'Authorization': 'Bearer k-pos-123'}).status_code, 200)

    def test_public_endpoints(self):
        self.assertEqual(self.client.get('/api/v1/health').status_code, 200)
        self.assertEqual(self.client.get('/api/v1/openapi.json').status_code, 200)
        self.assertEqual(self.client.get('/api/docs').status_code, 200)

    def test_shop_page_session_needs_csrf_on_writes(self):
        self.client.get('/orders')                                     # opening a page starts the session
        self.assertEqual(self.client.get('/api/v1/state').status_code, 200)
        r = self.client.post('/api/v1/state/reset', json={})
        self.assertEqual((r.status_code, r.get_json()['error']['code']), (403, 'csrf_failed'))
        token = self.client.get_cookie('lalia_csrf').value
        self.assertEqual(self.client.post('/api/v1/state/reset', json={}, headers={'X-CSRF-Token': token}).status_code, 200)


class ConcurrencyTest(AppTest):
    def test_patch_needs_current_revision(self):
        r = self.client.get('/api/v1/products/rice')
        etag = r.headers['ETag']
        self.assertEqual(self.client.patch('/api/v1/products/rice', json={'price': 47}).status_code, 428)
        r = self.client.patch('/api/v1/products/rice', json={'price': 47}, headers={'If-Match': etag})
        self.assertEqual(r.status_code, 200, r.get_json())
        self.assertEqual(r.get_json()['price'], 47)
        stale = self.client.patch('/api/v1/products/rice', json={'price': 48}, headers={'If-Match': etag})
        self.assertEqual((stale.status_code, stale.get_json()['error']['code']), (409, 'revision_conflict'))
        ok = self.client.patch('/api/v1/products/rice', json={'price': 48, 'revision': r.get_json()['revision']})
        self.assertEqual(ok.status_code, 200)

    def test_idempotency_key_returns_first_result(self):
        body = {'customer_id': 'hostel', 'lines': [{'product_id': 'rice', 'qty': 25}], 'payment_method': 'credit'}
        h = {'Idempotency-Key': 'order-abc-1'}
        first = self.client.post('/api/v1/orders', json=body, headers=h)
        self.assertEqual(first.status_code, 201, first.get_json())
        second = self.client.post('/api/v1/orders', json=body, headers=h)
        self.assertEqual(second.status_code, 201)
        self.assertEqual(second.get_json()['id'], first.get_json()['id'])
        self.assertEqual(second.headers.get('Idempotent-Replayed'), 'true')
        orders = self.client.get('/api/v1/orders?channel=api').get_json()['data']
        self.assertEqual(len(orders), 1)
        sales = self.client.get(f'/api/v1/ledger-entries?type=sale&customer_id=hostel').get_json()['data']
        self.assertEqual(sum(1 for e in sales if e['ref'] == first.get_json()['id']), 1)
        rice = self.client.get('/api/v1/products/rice').get_json()
        self.assertEqual(rice['stock'], 475)                          # reduced once
        self.assertEqual(first.get_json()['lines'][0]['discount_pct'], 5)   # 25 kg bulk rule
        other = self.client.post('/api/v1/orders', json={**body, 'lines': [{'product_id': 'rice', 'qty': 1}]}, headers=h)
        self.assertEqual(other.status_code, 422)

    def test_ledger_and_stock_posts(self):
        r = self.client.post('/api/v1/ledger-entries', json={'party': 'customer', 'party_id': 'hostel', 'type': 'receipt', 'amount': 500,
                                                             'method': 'upi', 'proof_text': 'Warden UPI-la anuppinaanga'},
                             headers={'Idempotency-Key': 'pay-1'})
        self.assertEqual(r.status_code, 201, r.get_json())
        self.assertEqual(r.get_json()['proof_text'], 'Warden UPI-la anuppinaanga')
        r2 = self.client.post('/api/v1/ledger-entries', json={'party': 'customer', 'party_id': 'hostel', 'type': 'receipt', 'amount': 500,
                                                              'method': 'upi', 'proof_text': 'Warden UPI-la anuppinaanga'},
                              headers={'Idempotency-Key': 'pay-1'})
        self.assertEqual(r2.get_json()['id'], r.get_json()['id'])
        m = self.client.post('/api/v1/stock-movements', json={'product_id': 'onion', 'delta': 50, 'reason': 'grn', 'ref': 'PO-099'})
        self.assertEqual(m.status_code, 201, m.get_json())
        self.assertEqual(m.get_json()['stock_after'], 140)
        under = self.client.post('/api/v1/stock-movements', json={'product_id': 'onion', 'delta': -1000, 'reason': 'adjust'})
        self.assertEqual(under.status_code, 422)


class RateLimitTest(AppTest):
    config = {'RATE_LIMIT_SPEECH': '3 per minute'}

    def test_speech_rate_limited(self):
        codes = [self.client.post('/api/v1/translate', json={'text': 'seri'}).status_code for _ in range(4)]
        self.assertEqual(codes[:3], [501, 501, 501])
        self.assertEqual(codes[3], 429)
        r = self.client.post('/api/translate', json={'text': 'seri'})      # the alias shares the limit
        self.assertEqual((r.status_code, r.get_json()['error']['code']), (429, 'rate_limited'))
        self.assertIn('Retry-After', r.headers)
        self.assertEqual(self.client.get('/api/v1/products').status_code, 200)   # other routes unaffected


class PaginationTest(AppTest):
    def test_cursor_pages_cover_everything_once(self):
        seen, cursor, pages = [], None, 0
        while True:
            url = '/api/v1/orders?limit=40' + (f'&cursor={cursor}' if cursor else '')
            j = self.client.get(url).get_json()
            seen += [o['id'] for o in j['data']]
            pages += 1
            cursor = j['next_cursor']
            if not cursor:
                break
        self.assertEqual(pages, 3)
        self.assertEqual(len(seen), 106)
        self.assertEqual(len(set(seen)), 106)

    def test_filters_and_bad_params(self):
        j = self.client.get('/api/v1/orders?customer_id=hostel&limit=200').get_json()
        self.assertTrue(j['data'] and all(o['customer_id'] == 'hostel' for o in j['data']))
        j = self.client.get('/api/v1/orders?product_id=coffee').get_json()
        self.assertTrue(all(any(l['product_id'] == 'coffee' for l in o['lines']) for o in j['data']))
        self.assertEqual(self.client.get('/api/v1/orders?limit=0').status_code, 400)
        self.assertEqual(self.client.get('/api/v1/orders?cursor=%%%').status_code, 400)
        self.assertEqual(self.client.get('/api/v1/orders?colour=red').status_code, 400)
        self.assertEqual(self.client.get('/api/v1/orders?updated_since=2099-01-01T00:00:00Z').get_json()['data'], [])
        o = self.client.get('/api/v1/orders?limit=1').get_json()['data'][0]
        self.assertTrue(o['ordered_at'].endswith('Z'))
        self.assertIsInstance(o['id'], str)


class AliasTest(AppTest):
    def test_old_paths_work_with_deprecation_header(self):
        r = self.client.get('/api/health')
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.headers['Deprecation'], 'true')
        self.assertIn('</api/v1/health>', r.headers['Link'])
        self.assertIn('stt', r.get_json())
        r = self.client.post('/api/transcribe', json={'audio': 'UklGRg=='})
        self.assertEqual(r.status_code, 501)
        self.assertEqual(r.get_json()['fallback'], 'browser')
        self.assertEqual(r.headers['Deprecation'], 'true')
        self.assertNotIn('Deprecation', self.client.get('/api/v1/health').headers)


class WebhookTest(AppTest):
    config = {'WHATSAPP_APP_SECRET': 'shh', 'WHATSAPP_VERIFY_TOKEN': 'tok', 'IVR_WEBHOOK_SECRET': 'ivr'}

    def test_signatures_checked(self):
        import hashlib
        import hmac
        body = b'{"entry": [{"changes": [{"value": {"messages": [{"id": "m1"}]}}]}]}'
        good = 'sha256=' + hmac.new(b'shh', body, hashlib.sha256).hexdigest()
        r = self.client.post('/api/v1/webhooks/whatsapp', data=body, content_type='application/json', headers={'X-Hub-Signature-256': good})
        self.assertEqual((r.status_code, r.get_json()['messages']), (202, 1))
        r = self.client.post('/api/v1/webhooks/whatsapp', data=body, content_type='application/json', headers={'X-Hub-Signature-256': 'sha256=bad'})
        self.assertEqual(r.status_code, 401)
        r = self.client.get('/api/v1/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=tok&hub.challenge=42')
        self.assertEqual(r.get_data(as_text=True), '42')
        self.assertEqual(self.client.post('/api/v1/webhooks/ivr', data=b'{}', content_type='application/json').status_code, 401)


if __name__ == '__main__':
    unittest.main()
