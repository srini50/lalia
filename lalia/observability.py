"""Request IDs, structured access logs and in-process metrics.

Logs never contain request bodies (audio, phone numbers, proofs) or API keys: only
method, route, status, duration, client name and request id.
"""
import json
import logging
import re
import threading
import time
import uuid

from flask import g, request

ID_OK = re.compile(r'^[A-Za-z0-9._-]{8,64}$')
access = logging.getLogger('lalia.access')

_lock = threading.Lock()
_metrics = {}     # (method, route) -> {count, errors, total_ms, max_ms}
_started = time.time()


class JsonFormatter(logging.Formatter):
    def format(self, record):
        out = {'ts': self.formatTime(record, '%Y-%m-%dT%H:%M:%S'), 'level': record.levelname, 'logger': record.name, 'msg': record.getMessage()}
        out.update(getattr(record, 'fields', {}) or {})
        if record.exc_info:
            out['exc'] = self.formatException(record.exc_info)
        return json.dumps(out, ensure_ascii=False)


def configure_logging(fmt):
    root = logging.getLogger()
    if getattr(root, '_lalia_configured', False):
        return
    handler = logging.StreamHandler()
    handler.setFormatter(JsonFormatter() if fmt == 'json' else logging.Formatter('%(asctime)s %(levelname)s %(name)s: %(message)s'))
    root.handlers = [handler]
    root.setLevel(logging.INFO)
    logging.getLogger('werkzeug').setLevel(logging.WARNING)
    root._lalia_configured = True


def before():
    rid = request.headers.get('X-Request-ID', '')
    g.request_id = rid if ID_OK.match(rid) else uuid.uuid4().hex
    g.t0 = time.perf_counter()


def after(resp):
    resp.headers['X-Request-ID'] = g.get('request_id', '')
    if not (request.path.startswith('/api/') or request.path.startswith('/webhook/')):
        return resp
    ms = (time.perf_counter() - g.get('t0', time.perf_counter())) * 1000
    route = request.url_rule.rule if request.url_rule else '(unmatched)'
    with _lock:
        m = _metrics.setdefault((request.method, route), {'count': 0, 'errors': 0, 'total_ms': 0.0, 'max_ms': 0.0})
        m['count'] += 1
        m['errors'] += resp.status_code >= 500
        m['total_ms'] += ms
        m['max_ms'] = max(m['max_ms'], ms)
    access.info('request', extra={'fields': {
        'method': request.method, 'route': route, 'status': resp.status_code, 'ms': round(ms, 1),
        'client': g.get('client'), 'request_id': g.get('request_id'),
    }})
    return resp


def snapshot():
    with _lock:
        routes = [{'method': k[0], 'route': k[1], 'count': v['count'], 'errors': v['errors'],
                   'avg_ms': round(v['total_ms'] / v['count'], 1) if v['count'] else 0, 'max_ms': round(v['max_ms'], 1)}
                  for k, v in sorted(_metrics.items(), key=lambda kv: (kv[0][1], kv[0][0]))]
    return {'uptime_s': int(time.time() - _started), 'routes': routes}


def init_app(app):
    configure_logging(app.config['LOG_FORMAT'])
    app.before_request(before)
    app.after_request(after)
