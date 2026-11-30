"""Contract: every route is in lalia/openapi.yaml (and the reverse), and responses match the spec."""
import base64
import io
import re
import unittest

import jsonschema
import yaml

from helpers import ROOT, AppTest

SPEC_PATH = ROOT + '/lalia/openapi.yaml'


def load_spec():
    with open(SPEC_PATH, encoding='utf-8') as f:
        return yaml.safe_load(f)


def flask_path(rule):
    return re.sub(r'<(?:[a-z]+:)?([a-z_]+)>', r'{\1}', rule)


class ContractTest(AppTest):
    @classmethod
    def setUpClass(cls):
        cls.spec = load_spec()

    def schema_for(self, path, method, status, content='application/json'):
        resp = self.spec['paths'][path][method]['responses'][str(status)]
        if '$ref' in resp:
            resp = self.spec['components']['responses'][resp['$ref'].rsplit('/', 1)[-1]]
        return resp['content'][content]['schema']

    def check(self, path, method, resp, spec_path=None):
        spec_path = spec_path or path
        self.assertIn(str(resp.status_code), self.spec['paths'][spec_path][method]['responses'],
                      f'{method.upper()} {spec_path} returned {resp.status_code}, not in the spec')
        if not resp.is_json:
            return
        schema = {**self.schema_for(spec_path, method, resp.status_code), 'components': self.spec['components']}
        jsonschema.Draft202012Validator(schema).validate(resp.get_json())

    def test_spec_is_valid_openapi_31(self):
        self.assertEqual(self.spec['openapi'], '3.1.0')
        self.assertRegex(self.spec['info']['version'], r'^\d+\.\d+\.\d+$')
        for name, schema in self.spec['components']['schemas'].items():
            jsonschema.Draft202012Validator.check_schema(schema)
        served = self.client.get('/api/v1/openapi.json').get_json()
        self.assertEqual(served['info']['version'], self.spec['info']['version'])

    def test_every_route_is_documented_and_every_documented_route_exists(self):
        routes = set()
        for rule in self.app.url_map.iter_rules():
            if rule.rule.startswith(('/api', '/webhook')):
                for m in rule.methods - {'HEAD', 'OPTIONS'}:
                    routes.add((flask_path(rule.rule), m.lower()))
        documented = {(p, m) for p, ops in self.spec['paths'].items() for m in ops if m in ('get', 'post', 'put', 'patch', 'delete')}
        self.assertEqual(routes - documented, set(), 'routes missing from openapi.yaml')
        self.assertEqual(documented - routes, set(), 'documented routes that do not exist')

    def test_v1_paths_and_deprecated_aliases(self):
        for p, ops in self.spec['paths'].items():
            if not p.startswith('/api/v1/') and p != '/api/docs':
                self.assertTrue(all(op.get('deprecated') for op in ops.values() if isinstance(op, dict)), p)

    def test_responses_match_the_spec(self):
        c = self.client
        self.check('/api/v1/health', 'get', c.get('/api/v1/health'))
        self.check('/api/health', 'get', c.get('/api/health'))
        self.check('/api/v1/metrics', 'get', c.get('/api/v1/metrics'))
        self.check('/api/v1/state', 'get', c.get('/api/v1/state'))
        self.check('/api/v1/state/revision', 'get', c.get('/api/v1/state/revision'))
        st = c.get('/api/v1/state').get_json()
        self.check('/api/v1/state', 'put', c.put('/api/v1/state', json={'revision': st['revision'], 'state': st['state']}))
        self.check('/api/v1/state', 'put', c.put('/api/v1/state', json={'revision': st['revision'], 'state': st['state']}))   # 409
        self.check('/api/v1/state', 'put', c.put('/api/v1/state', json={'state': {}}))                                          # 400
        for path in ('/api/v1/products', '/api/v1/customers', '/api/v1/vendors', '/api/v1/orders', '/api/v1/purchase-orders',
                     '/api/v1/ledger-entries', '/api/v1/stock-movements', '/api/v1/audit-log', '/api/v1/inventory/sync-runs'):
            self.check(path, 'get', c.get(path + '?limit=5'))
            self.check(path, 'get', c.get(path + '?limit=0'))
        self.check('/api/v1/products/{product_id}', 'get', c.get('/api/v1/products/rice'))
        self.check('/api/v1/products/{product_id}', 'get', c.get('/api/v1/products/none'))
        self.check('/api/v1/products/{product_id}', 'patch', c.patch('/api/v1/products/rice', json={'price': 47, 'revision': 1}))
        self.check('/api/v1/customers/{customer_id}', 'get', c.get('/api/v1/customers/lakshmi'))
        self.check('/api/v1/vendors/{vendor_id}', 'get', c.get('/api/v1/vendors/murugan'))
        self.check('/api/v1/orders/{order_id}', 'get', c.get('/api/v1/orders/VM-0001'))
        self.check('/api/v1/purchase-orders/{po_id}', 'get', c.get('/api/v1/purchase-orders/PO-001'))
        self.check('/api/v1/ledger-entries/{entry_id}', 'get', c.get('/api/v1/ledger-entries/LG-1'))
        self.check('/api/v1/orders', 'post', c.post('/api/v1/orders', json={'customer_id': 'lakshmi', 'lines': [{'product_id': 'milk', 'qty': 1}]}))
        self.check('/api/v1/orders', 'post', c.post('/api/v1/orders', json={'customer_id': 'nobody', 'lines': [{'product_id': 'milk', 'qty': 1}]}))
        self.check('/api/v1/ledger-entries', 'post', c.post('/api/v1/ledger-entries', json={'party': 'vendor', 'party_id': 'murugan', 'type': 'payment', 'amount': 100}))
        self.check('/api/v1/stock-movements', 'post', c.post('/api/v1/stock-movements', json={'product_id': 'salt', 'delta': 5, 'reason': 'return'}))
        with open(ROOT + '/data/inventory_sample.csv', 'rb') as f:
            imp = c.post('/api/v1/inventory/imports', data={'file': (io.BytesIO(f.read()), 'sample.csv')}, content_type='multipart/form-data')
        self.check('/api/v1/inventory/imports', 'post', imp)
        run_id = imp.get_json()['id']
        self.check('/api/v1/inventory/sync-runs/{run_id}', 'get', c.get(f'/api/v1/inventory/sync-runs/{run_id}'))
        self.check('/api/v1/inventory/sync-runs/{run_id}/decisions', 'post', c.post(f'/api/v1/inventory/sync-runs/{run_id}/decisions', json={'items': ['r9']}))
        self.check('/api/v1/inventory/sync-runs', 'post', c.post('/api/v1/inventory/sync-runs', json={}))
        wav = base64.b64encode(b'RIFF').decode()
        self.check('/api/v1/transcribe', 'post', c.post('/api/v1/transcribe', json={'audio': wav}))
        self.check('/api/transcribe', 'post', c.post('/api/transcribe', json={'audio': wav}))
        self.check('/api/v1/translate', 'post', c.post('/api/v1/translate', json={'text': 'seri'}))
        self.check('/api/v1/understand', 'post', c.post('/api/v1/understand', json={'text': 'rendu kilo thakkali'}))
        self.check('/api/v1/webhooks/whatsapp', 'post', c.post('/api/v1/webhooks/whatsapp', json={}))
        self.check('/api/v1/webhooks/ivr', 'post', c.post('/api/v1/webhooks/ivr', json={}))
        self.check('/api/v1/state/reset', 'post', c.post('/api/v1/state/reset', json={}))


if __name__ == '__main__':
    unittest.main()
