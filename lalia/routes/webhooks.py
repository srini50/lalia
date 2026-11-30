"""WhatsApp Business and telephony (IVR) webhooks. Each checks its provider's signature.

  WhatsApp (Meta Cloud API): GET verification with hub.verify_token; POST signed with
  X-Hub-Signature-256 = "sha256=" + HMAC-SHA256(WHATSAPP_APP_SECRET, raw body).
  IVR: POST signed with X-Lalia-Signature = "sha256=" + HMAC-SHA256(IVR_WEBHOOK_SECRET, raw body).
Not configured → 501. Bad signature → 401. Accepted events → 202 (handling them is the next step).
"""
import hashlib
import hmac
import logging

from flask import Blueprint, current_app, jsonify, request

from ..errors import ApiError

log = logging.getLogger('lalia.webhooks')

bp = Blueprint('webhooks', __name__, url_prefix='/api/v1/webhooks')
legacy = Blueprint('webhooks_legacy', __name__, url_prefix='/webhook')


def _check(secret, header):
    sent = request.headers.get(header, '')
    want = 'sha256=' + hmac.new(secret.encode(), request.get_data(cache=True), hashlib.sha256).hexdigest()
    if not sent or not hmac.compare_digest(sent, want):
        raise ApiError(401, 'invalid_signature', f'Missing or wrong {header}')


@bp.get('/whatsapp')
def whatsapp_verify():
    token = current_app.config['WHATSAPP_VERIFY_TOKEN']
    if not token:
        raise ApiError(501, 'not_configured', 'WhatsApp webhook not configured (WHATSAPP_VERIFY_TOKEN).')
    if request.args.get('hub.mode') != 'subscribe' or not hmac.compare_digest(request.args.get('hub.verify_token', ''), token):
        raise ApiError(403, 'forbidden', 'Verification token does not match')
    return request.args.get('hub.challenge', ''), 200, {'Content-Type': 'text/plain'}


@bp.post('/whatsapp')
def whatsapp_event():
    secret = current_app.config['WHATSAPP_APP_SECRET']
    if not secret:
        raise ApiError(501, 'not_configured', 'WhatsApp webhook not configured (WHATSAPP_APP_SECRET).')
    _check(secret, 'X-Hub-Signature-256')
    data = request.get_json(silent=True) or {}
    n = sum(len(c.get('value', {}).get('messages', []) or []) for e in data.get('entry', []) or [] for c in e.get('changes', []) or [])
    log.info('whatsapp event', extra={'fields': {'messages': n}})
    return jsonify({'accepted': True, 'messages': n}), 202


@bp.post('/ivr')
def ivr_event():
    secret = current_app.config['IVR_WEBHOOK_SECRET']
    if not secret:
        raise ApiError(501, 'not_configured', 'IVR webhook not configured (IVR_WEBHOOK_SECRET).')
    _check(secret, 'X-Lalia-Signature')
    log.info('ivr event', extra={'fields': {'bytes': len(request.get_data(cache=True))}})
    return jsonify({'accepted': True}), 202


def _alias(view):
    def wrapper(*a, **kw):
        return view(*a, **kw)
    wrapper.__name__ = f'legacy_{view.__name__}'
    return wrapper


legacy.add_url_rule('/whatsapp', view_func=_alias(whatsapp_verify), methods=['GET'])
legacy.add_url_rule('/whatsapp', view_func=_alias(whatsapp_event), methods=['POST'])
legacy.add_url_rule('/ivr', view_func=_alias(ivr_event), methods=['POST'])


@legacy.after_request
def _deprecation(resp):
    resp.headers['Deprecation'] = 'true'
    resp.headers['Link'] = f'</api/v1/webhooks{request.path[len("/webhook"):]}>; rel="successor-version"'
    return resp
