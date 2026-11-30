"""Shared test setup: a fresh app on a temporary SQLite database."""
import os
import shutil
import sys
import tempfile
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
os.environ.setdefault('LOG_FORMAT', 'text')

import logging  # noqa: E402

logging.disable(logging.CRITICAL)

from lalia import create_app  # noqa: E402
from lalia.limits import limiter  # noqa: E402

SPEECH_ENV = ('WISPR_API_KEY', 'OPENAI_API_KEY', 'STT_PROVIDERS', 'TRANSLATE_MODEL')


class AppTest(unittest.TestCase):
    config = {}

    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix='lalia-test-')
        self.saved_env = {k: os.environ.pop(k, None) for k in SPEECH_ENV}
        cfg = {'DATABASE_URL': 'sqlite:///' + os.path.join(self.tmp, 'test.db').replace('\\', '/'),
               'DATA_DIR': self.tmp, 'TESTING': True, 'SECRET_KEY': 'test', 'INVENTORY_SOURCE': '',
               'INVENTORY_SYNC_MINUTES': 0, 'API_KEYS': {}}
        cfg.update(self.config)
        self.app = create_app(cfg)
        limiter.reset()
        self.client = self.app.test_client()

    def tearDown(self):
        for k, v in self.saved_env.items():
            if v is not None:
                os.environ[k] = v
        shutil.rmtree(self.tmp, ignore_errors=True)

    def db(self):
        from lalia.db import connect
        return connect(self.app.config['DATABASE_PATH'])

    def state(self):
        r = self.client.get('/api/v1/state')
        self.assertEqual(r.status_code, 200, r.get_json())
        return r.get_json()
