"""Who is calling: API keys, the shop's browser session (with CSRF), local development; and CORS.

/api/* rules, in order:
  1. Authorization: Bearer <key> matching API_KEYS → that client.
  2. The shop's own pages: a signed session cookie set when a page is opened.
     Writes must also send X-CSRF-Token (the page reads it from the lalia_csrf cookie).
  3. Public: health, the OpenAPI document and docs page.
  4. No API_KEYS configured: requests from this machine only (development), with a warning.
  Anything else → 401.
"""
import hmac
import logging
import secrets

from flask import current_app, g, request, session

from .errors import ApiError

logger = logging.getLogger(__name__)

SAFE_METHODS = {'GET', 'HEAD', 'OPTIONS'}
PUBLIC = {'/api/v1/health', '/api/health', '/api/v1/openapi.json', '/api/docs'}
LOOPBACK = {'127.0.0.1', '::1', 'localhost'}
CORS_HEADERS = 'Authorization, Content-Type, Idempotency-Key, If-Match, X-Request-ID, X-CSRF-Token'
EXPOSE_HEADERS = 'ETag, X-Request-ID, Deprecation, Link, Sunset, Retry-After, X-RateLimit-Limit, X-RateLimit-Remaining, X-RateLimit-Reset, Idempotent-Replayed'


def start_ui_session():
    """Called when a page is rendered (or after login): marks this browser as the shop's UI."""
    session.permanent = True
    session['ui'] = True
    session.setdefault('sid', secrets.token_hex(8))
    session.setdefault('csrf', secrets.token_urlsafe(32))
    return session['csrf']


def ui_session_ok():
    return bool(session.get('ui'))


def csrf_cookie(resp):
    """Give the page its CSRF token in a readable cookie (double-submit; checked against the session)."""
    token = session.get('csrf')
    if token and request.cookies.get('lalia_csrf') != token:
        resp.set_cookie('lalia_csrf', token, samesite='Strict', secure=request.is_secure, httponly=False)
    return resp


def _api_key_client(token):
    for key, name in current_app.config['API_KEYS'].items():
        if hmac.compare_digest(token, key):
            return name
    return None


def authenticate():
    g.client, g.auth = 'anonymous', None
    if not request.path.startswith('/api/') or request.method == 'OPTIONS':
        return
    auth = request.headers.get('Authorization', '')
    if auth.lower().startswith('bearer '):
        name = _api_key_client(auth[7:].strip())
        if not name:
            raise ApiError(401, 'invalid_api_key', 'The API key is not valid', headers={'WWW-Authenticate': 'Bearer'})
        g.client, g.auth = 'key:' + name, 'key'
        return
    if ui_session_ok():
        g.client, g.auth = 'ui:' + session.get('sid', '-'), 'session'
        if request.method not in SAFE_METHODS:
            sent = request.headers.get('X-CSRF-Token', '')
            if not sent or not hmac.compare_digest(sent, session.get('csrf', '')):
                raise ApiError(403, 'csrf_failed', 'Missing or wrong X-CSRF-Token header (reload the page)')
        return
    if request.path in PUBLIC:
        g.client, g.auth = 'public', 'public'
        return
    if not current_app.config['API_KEYS'] and request.remote_addr in LOOPBACK:
        g.client, g.auth = 'local-dev', 'local'
        return
    raise ApiError(401, 'unauthorized', 'Send an API key (Authorization: Bearer …), or open the app in a browser first',
                   headers={'WWW-Authenticate': 'Bearer'})


def cors(resp):
    origin = request.headers.get('Origin')
    if origin and origin in current_app.config['CORS_ORIGINS'] and request.path.startswith('/api/'):
        resp.headers['Access-Control-Allow-Origin'] = origin
        resp.headers['Access-Control-Allow-Headers'] = CORS_HEADERS
        resp.headers['Access-Control-Allow-Methods'] = 'GET, POST, PATCH, PUT, OPTIONS'
        resp.headers['Access-Control-Expose-Headers'] = EXPOSE_HEADERS
        resp.headers['Access-Control-Max-Age'] = '600'
        resp.headers.add('Vary', 'Origin')
    return resp


def security_headers(resp):
    resp.headers.setdefault('X-Content-Type-Options', 'nosniff')
    resp.headers.setdefault('Referrer-Policy', 'same-origin')
    if request.path.startswith('/api/'):
        resp.headers.setdefault('Cache-Control', 'no-store')
    return resp


def startup_warnings(app):
    if not app.config['API_KEYS'] and not app.config.get('TESTING'):
        logger.warning('API_KEYS is not set: the API accepts requests from this machine and from the app\'s own pages only')


def init_app(app):
    app.before_request(authenticate)
    app.after_request(cors)
    app.after_request(security_headers)
    app.after_request(csrf_cookie)
    startup_warnings(app)
