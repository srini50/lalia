"""The app's whole state: GET / PUT with a revision number, cheap revision poll, demo reset."""
from flask import Blueprint, current_app, g, jsonify, request

from ..db import get_db
from ..http import body, expected_revision
from ..schemas import Empty, StatePut
from ..services import state as state_service

bp = Blueprint('api_state', __name__, url_prefix='/api/v1')

MAX_STATE = 8 * 1024 * 1024


def _with_etag(payload, rev, status=200):
    resp = jsonify(payload)
    resp.status_code = status
    resp.headers['ETag'] = f'"{rev}"'
    return resp


@bp.get('/state')
def get_state():
    env = state_service.envelope(get_db())
    return _with_etag(env, env['revision'])


@bp.get('/state/revision')
def get_revision():
    rev = state_service.revision(get_db())
    return _with_etag({'revision': rev}, rev)


@bp.put('/state')
def put_state():
    data = body(StatePut, max_bytes=MAX_STATE)
    base = expected_revision(data.revision)
    raw = request.get_json()['state']           # validated above; saved exactly as the app sent it
    rev, changes = state_service.save(get_db(), raw, base, source=data.source, client=g.get('client'), request_id=g.get('request_id'))
    return _with_etag({'revision': rev, 'changes': changes}, rev)


@bp.post('/state/reset')
def reset_state():
    body(Empty)
    conn = get_db()
    state_service.reset(conn, current_app.config['SEED_DIR'], current_app.config['SHOP_UTC_OFFSET_MINUTES'],
                        source='tap', client=g.get('client'), request_id=g.get('request_id'))
    env = state_service.envelope(conn)
    return _with_etag(env, env['revision'])
