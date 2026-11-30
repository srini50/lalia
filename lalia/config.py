"""Settings from the environment (.env). Every value has a default, so the app starts with no .env.

Speech keys (WISPR_API_KEY, OPENAI_API_KEY, …) are read by lalia.speech on each call,
so they can change without a restart; everything else is read once in create_app().
"""
import os
import secrets

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA_DIR = os.path.join(ROOT, 'data')


def _bool(v, default=False):
    if v is None or v == '':
        return default
    return str(v).strip().lower() in ('1', 'true', 'yes', 'on')


def parse_api_keys(raw):
    """API_KEYS="pos:abc123,whatsapp:def456" (or bare keys) → {key: client_id}."""
    keys = {}
    for i, part in enumerate(x.strip() for x in (raw or '').split(',')):
        if not part:
            continue
        name, _, key = part.partition(':') if ':' in part else (f'key{i + 1}', '', part)
        if key:
            keys[key.strip()] = name.strip() or f'key{i + 1}'
    return keys


def secret_key(data_dir):
    """SECRET_KEY from .env, else one generated once and kept in data/ (shared by all workers)."""
    if os.environ.get('SECRET_KEY'):
        return os.environ['SECRET_KEY']
    path = os.path.join(data_dir, '.secret_key')
    try:
        with open(path, encoding='utf-8') as f:
            key = f.read().strip()
            if key:
                return key
    except OSError:
        pass
    key = secrets.token_hex(32)
    try:
        os.makedirs(data_dir, exist_ok=True)
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, 'w', encoding='utf-8') as f:
            f.write(key)
    except FileExistsError:
        with open(path, encoding='utf-8') as f:
            return f.read().strip()
    except OSError:
        pass
    return key


def load(overrides=None):
    env = os.environ.get
    data_dir = (overrides or {}).get('DATA_DIR') or env('DATA_DIR') or DATA_DIR
    cfg = {
        'DATA_DIR': data_dir,
        'DATABASE_URL': env('DATABASE_URL') or 'sqlite:///data/lalia.db',
        'SEED_DIR': env('SEED_DIR') or DATA_DIR,
        # Inventory / billing software (Tally, Vyapar, Marg, GoFrugal …) export
        'INVENTORY_SOURCE': env('INVENTORY_SOURCE', ''),          # path to CSV/XLSX/JSON, or https:// endpoint
        'INVENTORY_FORMAT': env('INVENTORY_FORMAT', ''),          # csv | xlsx | json (blank = from the extension)
        'INVENTORY_API_KEY': env('INVENTORY_API_KEY', ''),
        'INVENTORY_SYNC_MINUTES': int(env('INVENTORY_SYNC_MINUTES') or 0),
        'INVENTORY_MAPPING': env('INVENTORY_MAPPING') or os.path.join(DATA_DIR, 'inventory_mapping.json'),
        'INVENTORY_PRICE_REVIEW_PCT': float(env('INVENTORY_PRICE_REVIEW_PCT') or 20),
        # API
        'API_KEYS': parse_api_keys(env('API_KEYS', '')),
        'CORS_ORIGINS': [o.strip() for o in env('CORS_ORIGINS', '').split(',') if o.strip()],
        'RATE_LIMIT_ENABLED': _bool(env('RATE_LIMIT_ENABLED'), True),
        'RATE_LIMIT_DEFAULT': env('RATE_LIMIT_DEFAULT') or '600 per minute',
        'RATE_LIMIT_SPEECH': env('RATE_LIMIT_SPEECH') or '30 per minute',
        'RATE_LIMIT_STORAGE': env('RATE_LIMIT_STORAGE') or 'memory://',
        'METRICS_ENABLED': _bool(env('METRICS_ENABLED'), True),
        'TRUST_PROXY': _bool(env('TRUST_PROXY'), False),
        # Webhooks
        'WHATSAPP_APP_SECRET': env('WHATSAPP_APP_SECRET', ''),
        'WHATSAPP_VERIFY_TOKEN': env('WHATSAPP_VERIFY_TOKEN', ''),
        'IVR_WEBHOOK_SECRET': env('IVR_WEBHOOK_SECRET', ''),
        'LLM_PARSER_URL': env('LLM_PARSER_URL', ''),
        # The shop's clock (the demo seed is relative to the shop's midnight). India: +05:30.
        'SHOP_UTC_OFFSET_MINUTES': int(env('SHOP_UTC_OFFSET_MINUTES') or 330),
        'MAX_CONTENT_LENGTH': 36 * 1024 * 1024,      # 25 MB of audio, base64-encoded
        'LOG_FORMAT': (env('LOG_FORMAT') or 'json').lower(),     # json | text
        'TESTING': False,
    }
    cfg.update(overrides or {})
    if not cfg.get('SECRET_KEY'):
        cfg['SECRET_KEY'] = secret_key(cfg['DATA_DIR'])
    return cfg


def database_path(url, root=ROOT):
    """sqlite:///data/lalia.db (relative to the project) or sqlite:////abs/path.db."""
    if not url.startswith('sqlite:///'):
        raise ValueError('Only sqlite:/// URLs are supported (DATABASE_URL)')
    path = url[len('sqlite:///'):]
    if path == ':memory:':
        raise ValueError('Use a file database; each request opens its own connection')
    return path if os.path.isabs(path) else os.path.join(root, path)
