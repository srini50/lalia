"""One error format for every /api response:

    {"error": {"code": "validation_error", "message": "…", "details": [{"field": "lines[2].qty", "issue": "must be > 0"}],
               "request_id": "…"}}

Stack traces are never returned; they are logged with the request_id.
"""
import logging

from flask import g, jsonify, request
from pydantic import ValidationError
from werkzeug.exceptions import HTTPException

log = logging.getLogger('lalia')

CODES = {
    400: 'bad_request', 401: 'unauthorized', 403: 'forbidden', 404: 'not_found', 405: 'method_not_allowed',
    409: 'conflict', 412: 'precondition_failed', 413: 'payload_too_large', 415: 'unsupported_media_type',
    422: 'business_rule', 428: 'precondition_required', 429: 'rate_limited', 500: 'internal_error',
    501: 'not_configured', 502: 'provider_failed', 503: 'unavailable',
}


class ApiError(Exception):
    def __init__(self, status, code=None, message='', details=None, extra=None, headers=None):
        super().__init__(message)
        self.status = status
        self.code = code or CODES.get(status, 'error')
        self.message = message or self.code.replace('_', ' ')
        self.details = details or []
        self.extra = extra or {}
        self.headers = headers or {}


def error_body(status, code, message, details=None, extra=None):
    body = {'error': {'code': code, 'message': message, 'details': details or [], 'request_id': getattr(g, 'request_id', None)}}
    body.update(extra or {})
    return body


def error_response(status, code, message, details=None, extra=None, headers=None):
    resp = jsonify(error_body(status, code, message, details, extra))
    resp.status_code = status
    for k, v in (headers or {}).items():
        resp.headers[k] = v
    return resp


def field_path(loc):
    out = ''
    for part in loc:
        if isinstance(part, int):
            out += f'[{part}]'
        else:
            out += ('.' if out else '') + str(part)
    return out or 'body'


def _n(v):
    return f'{v:g}' if isinstance(v, float) else v


def issue_text(err):
    t = err.get('type', '')
    ctx = {k: _n(v) for k, v in (err.get('ctx') or {}).items()}
    if t == 'extra_forbidden':
        return 'unknown field'
    if t == 'missing':
        return 'is required'
    if t == 'greater_than':
        return f"must be > {ctx.get('gt')}"
    if t == 'greater_than_equal':
        return f"must be >= {ctx.get('ge')}"
    if t == 'less_than_equal':
        return f"must be <= {ctx.get('le')}"
    if t == 'literal_error' or t == 'enum':
        return f"must be one of {ctx.get('expected')}"
    if t in ('too_long', 'string_too_long'):
        return f"too long (max {ctx.get('max_length')})"
    if t in ('too_short', 'string_too_short'):
        return f"too short (min {ctx.get('min_length')})"
    return err.get('msg', 'invalid')


def validation_details(exc):
    return [{'field': field_path(e.get('loc', ())), 'issue': issue_text(e)} for e in exc.errors()]


def is_api():
    p = request.path
    return p.startswith('/api/') or p.startswith('/webhook/')


def register(app):
    @app.errorhandler(ApiError)
    def _api_error(e):
        return error_response(e.status, e.code, e.message, e.details, e.extra, e.headers)

    @app.errorhandler(ValidationError)
    def _validation(e):
        return error_response(400, 'validation_error', 'The request body is not valid.', validation_details(e))

    @app.errorhandler(HTTPException)
    def _http(e):
        if not is_api():
            return e
        status = e.code or 500
        headers = {}
        if status == 429:
            headers['Retry-After'] = '60'
            msg = f'Too many requests ({e.description}). Try again shortly.'
        elif status == 413:
            msg = 'The request is too large.'
        else:
            msg = e.description or CODES.get(status, 'error')
        if status == 405 and getattr(e, 'valid_methods', None):
            headers['Allow'] = ', '.join(e.valid_methods)
        return error_response(status, CODES.get(status, 'error'), msg, headers=headers)

    @app.errorhandler(Exception)
    def _unhandled(e):
        log.exception('unhandled error (request_id=%s)', getattr(g, 'request_id', None))
        if not is_api():
            return 'Something went wrong. Request ID: ' + str(getattr(g, 'request_id', '')), 500
        return error_response(500, 'internal_error', 'Something went wrong on the server. Quote the request_id when reporting it.')
