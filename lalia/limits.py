"""Rate limits per client (API key, browser session or IP). Only /api/* is limited.

The default limit applies to every API route; speech and translation have a stricter
one because each call costs money with the provider.
"""
from flask import current_app, g, request
from flask_limiter import Limiter
from flask_limiter.util import get_remote_address

UNLIMITED = {'/api/v1/health', '/api/health'}


def client_key():
    c = g.get('client')
    return c if c and c not in ('anonymous', 'public', 'local-dev') else get_remote_address()


def default_limit():
    return current_app.config['RATE_LIMIT_DEFAULT']


def speech_limit():
    return current_app.config['RATE_LIMIT_SPEECH']


limiter = Limiter(key_func=client_key, default_limits=[default_limit])


@limiter.request_filter
def _not_api():
    return not request.path.startswith('/api/') or request.path in UNLIMITED or request.method == 'OPTIONS'
