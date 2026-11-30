"""Inventory software sync: run from the configured source, import a file, list runs, decide held changes."""
from flask import Blueprint, current_app, g, jsonify, request

from ..db import get_db
from ..errors import ApiError
from ..http import body, idempotent, list_args, paged
from ..repositories import inventory_runs
from ..schemas import Empty, ReviewDecision
from ..services import inventory_sync

bp = Blueprint('api_inventory', __name__, url_prefix='/api/v1/inventory')

MAX_IMPORT = 15 * 1024 * 1024


def _mapping():
    return inventory_sync.load_mapping(current_app.config['INVENTORY_MAPPING'])


def _run(content, fmt, source, file_name):
    res = inventory_sync.run(get_db(), content, fmt, source=source, file_name=file_name, mapping=_mapping(),
                             threshold=current_app.config['INVENTORY_PRICE_REVIEW_PCT'],
                             client=g.get('client'), request_id=g.get('request_id'))
    resp = jsonify(res)
    resp.status_code = 201
    resp.headers['Location'] = f'/api/v1/inventory/sync-runs/{res["id"]}'
    return resp


@bp.get('/sync-runs')
def list_runs():
    args = list_args('status')
    return paged(lambda **a: inventory_runs.list_page(get_db(), **a), inventory_sync.serialize, args)


@bp.get('/sync-runs/<int:run_id>')
def get_run(run_id):
    r = inventory_runs.get(get_db(), run_id)
    if not r:
        raise ApiError(404, 'not_found', f'Sync run {run_id} not found')
    return jsonify(inventory_sync.serialize(r))


@bp.post('/sync-runs')
@idempotent
def sync_now():
    """Sync from INVENTORY_SOURCE (a file path or an https:// endpoint set in .env)."""
    body(Empty)
    source = current_app.config['INVENTORY_SOURCE']
    if not source:
        raise ApiError(501, 'not_configured', 'INVENTORY_SOURCE is not set: add the export path or URL in .env, or import a file.')
    content, fmt, name = inventory_sync.fetch(source, current_app.config['INVENTORY_FORMAT'], current_app.config['INVENTORY_API_KEY'])
    return _run(content, fmt, 'configured', name)


@bp.post('/imports')
@idempotent
def import_file():
    """Upload an export (multipart field "file": CSV, XLSX or JSON)."""
    if request.content_length and request.content_length > MAX_IMPORT:
        raise ApiError(413, 'payload_too_large', 'The file is larger than 15 MB.')
    f = request.files.get('file')
    if f is None or not f.filename:
        raise ApiError(400, 'validation_error', 'Send the export as multipart form field "file".', [{'field': 'file', 'issue': 'is required'}])
    unknown = set(request.form) - {'format'}
    if unknown or set(request.files) - {'file'}:
        raise ApiError(400, 'validation_error', 'Unknown form field', [{'field': k, 'issue': 'unknown field'} for k in sorted(unknown)])
    content = f.read(MAX_IMPORT + 1)
    if len(content) > MAX_IMPORT:
        raise ApiError(413, 'payload_too_large', 'The file is larger than 15 MB.')
    if not content:
        raise ApiError(400, 'validation_error', 'The file is empty.', [{'field': 'file', 'issue': 'empty'}])
    fmt = inventory_sync.detect_format(f.filename, f.mimetype, request.form.get('format') or None)
    return _run(content, fmt, 'upload', f.filename[:200])


@bp.post('/sync-runs/<int:run_id>/decisions')
def decide(run_id):
    """Accept (apply) or reject held changes: unit mismatches, big price jumps, suggested matches."""
    data = body(ReviewDecision)
    return jsonify(inventory_sync.decide(get_db(), run_id, data.items, data.action, client=g.get('client'), request_id=g.get('request_id')))
