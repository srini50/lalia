"""OpenAPI document, docs page, metrics and database backup."""
import functools
import os
import sqlite3
import tempfile

import yaml
from flask import Blueprint, Response, after_this_request, current_app, jsonify, send_file

from .. import observability
from ..db import get_db, utcnow
from ..errors import ApiError

bp = Blueprint('api_admin', __name__)

SPEC = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'openapi.yaml')


@functools.lru_cache(maxsize=1)
def _spec(mtime):
    with open(SPEC, encoding='utf-8') as f:
        return yaml.safe_load(f)


def spec():
    return _spec(os.path.getmtime(SPEC))


@bp.get('/api/v1/openapi.json')
def openapi():
    return jsonify(spec())


DOCS = """<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Lalia API v1</title><link rel="icon" href="/static/img/favicon.svg" type="image/svg+xml">
<style>body{margin:0}</style></head>
<body><redoc spec-url="/api/v1/openapi.json" hide-download-button></redoc>
<script src="https://cdn.redoc.ly/redoc/v2.1.5/bundles/redoc.standalone.js"></script></body></html>"""


@bp.get('/api/docs')
def docs():
    return Response(DOCS, mimetype='text/html')


@bp.get('/api/v1/metrics')
def metrics():
    if not current_app.config['METRICS_ENABLED']:
        raise ApiError(404, 'not_found', 'Metrics are turned off (METRICS_ENABLED=false).')
    return jsonify(observability.snapshot())


@bp.get('/api/v1/admin/backup')
def backup():
    """A consistent copy of the SQLite database (sqlite3 online backup), as a download."""
    fd, path = tempfile.mkstemp(suffix='.db', prefix='lalia-backup-')
    os.close(fd)
    dest = sqlite3.connect(path)
    try:
        get_db().backup(dest)
    finally:
        dest.close()

    @after_this_request
    def _cleanup(resp):
        try:
            os.remove(path)
        except OSError:
            pass
        return resp

    name = 'lalia-' + utcnow()[:19].replace(':', '').replace('-', '') + '.db'
    return send_file(path, mimetype='application/vnd.sqlite3', as_attachment=True, download_name=name)
