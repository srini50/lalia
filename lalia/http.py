"""Helpers every API route uses: body validation, pagination, revisions (If-Match) and idempotency."""
import functools
import hashlib
import json

from flask import current_app, g, jsonify, request

from .db import get_db, transaction, utcnow
from .errors import ApiError
from .repositories import idempotency


def body(model, *, max_bytes=1024 * 1024):
    """Parse and validate the JSON body with a pydantic model (unknown fields rejected)."""
    size = request.content_length
    if size is not None and size > max_bytes:
        raise ApiError(413, 'payload_too_large', f'The request body is larger than {max_bytes // 1024} KB.')
    if not request.is_json:
        raw = request.get_data(cache=True)
        if raw:
            raise ApiError(415, 'unsupported_media_type', 'Send JSON with Content-Type: application/json.')
        data = {}
    else:
        data = request.get_json(silent=True)
        if data is None:
            raise ApiError(400, 'bad_request', 'The body is not valid JSON.')
    return model.model_validate(data)


def list_args(*filters):
    """?limit (1..200, default 50), ?cursor, ?updated_since and the named filters."""
    args = request.args
    try:
        limit = int(args.get('limit', 50))
    except ValueError:
        raise ApiError(400, 'validation_error', 'limit must be a number', [{'field': 'limit', 'issue': 'must be an integer'}]) from None
    if not 1 <= limit <= 200:
        raise ApiError(400, 'validation_error', 'limit must be between 1 and 200', [{'field': 'limit', 'issue': 'must be between 1 and 200'}])
    since = args.get('updated_since')
    if since and not _is_iso(since):
        raise ApiError(400, 'validation_error', 'updated_since must be an ISO 8601 time', [{'field': 'updated_since', 'issue': 'must be ISO 8601'}])
    unknown = set(args) - {'limit', 'cursor', 'updated_since', *filters}
    if unknown:
        raise ApiError(400, 'validation_error', 'Unknown query parameter', [{'field': k, 'issue': 'unknown parameter'} for k in sorted(unknown)])
    out = {'limit': limit, 'cursor': args.get('cursor') or None, 'updated_since': _norm_iso(since) if since else None}
    for f in filters:
        out[f] = args.get(f) or None
    return out


def _is_iso(s):
    from datetime import datetime
    try:
        datetime.fromisoformat(s.replace('Z', '+00:00'))
        return True
    except ValueError:
        return False


def _norm_iso(s):
    from datetime import datetime, timezone
    d = datetime.fromisoformat(s.replace('Z', '+00:00'))
    if d.tzinfo is None:
        d = d.replace(tzinfo=timezone.utc)
    return d.astimezone(timezone.utc).strftime('%Y-%m-%dT%H:%M:%S.%f')[:-3] + 'Z'


def paged(fetch, serialize, args):
    try:
        rows, nxt = fetch(**args)
    except ValueError as e:
        raise ApiError(400, 'validation_error', str(e), [{'field': 'cursor', 'issue': str(e)}]) from None
    return jsonify({'data': [serialize(r) for r in rows], 'next_cursor': nxt})


def money(v):
    return None if v is None else round(float(v) + 0.0, 2)


def etag(version):
    return f'"{version}"'


def expected_revision(body_revision=None):
    """The revision the client says it is changing: If-Match header or "revision" in the body (428 if neither)."""
    header = request.headers.get('If-Match')
    if header:
        v = header.strip().removeprefix('W/').strip('"')
        try:
            return int(v)
        except ValueError:
            raise ApiError(400, 'bad_request', 'If-Match must be an ETag returned by this API.') from None
    if body_revision is not None:
        return int(body_revision)
    raise ApiError(428, 'precondition_required', 'Send the current revision (If-Match header or "revision" in the body).')


def idempotent(view):
    """POST with an Idempotency-Key header: the first response is stored and replayed for retries.

    The same key with a different body is a 422 (a key belongs to one request)."""
    @functools.wraps(view)
    def wrapper(*a, **kw):
        key = request.headers.get('Idempotency-Key', '').strip()
        if not key:
            return view(*a, **kw)
        if len(key) > 200:
            raise ApiError(400, 'bad_request', 'Idempotency-Key is too long (max 200 characters).')
        client = getattr(g, 'client', None) or 'anonymous'
        digest = hashlib.sha256(request.get_data(cache=True) or b'').hexdigest()
        conn = get_db()
        row = idempotency.get(conn, client, key)
        if row:
            if row['request_hash'] != digest or row['path'] != request.path:
                raise ApiError(422, 'idempotency_key_reused', 'This Idempotency-Key was already used for a different request.')
            resp = jsonify(idempotency.body(row))
            resp.status_code = row['status']
            resp.headers['Idempotent-Replayed'] = 'true'
            return resp
        resp = view(*a, **kw)
        resp = current_app.make_response(resp)
        if resp.status_code < 500 and resp.is_json:
            with transaction(conn):
                idempotency.save(conn, client=client, key=key, method=request.method, path=request.path, request_hash=digest,
                                 status=resp.status_code, body=json.loads(resp.get_data(as_text=True)), now=utcnow())
        return resp
    return wrapper
