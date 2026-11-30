"""Speech: transcribe (Wispr Flow → Whisper), translate (gpt-4o-mini), understand (LLM parser hook), health.

The pre-v1 paths (/api/transcribe, /api/translate, /api/understand, /api/health) stay as
aliases of their v1 versions and answer with a Deprecation header pointing at the v1 path.
"""
import logging
import os

from flask import Blueprint, current_app, jsonify, request

from .. import speech
from ..db import get_db
from ..errors import ApiError
from ..http import body
from ..limits import limiter, speech_limit
from ..repositories import inventory_runs, settings
from ..schemas import TranscribeIn, TranslateIn, UnderstandIn

log = logging.getLogger('lalia.speech')

bp = Blueprint('api_speech', __name__, url_prefix='/api/v1')
# One bucket for every paid speech call (v1 and the old aliases), per client.
speech_limited = limiter.shared_limit(speech_limit, scope='speech')
legacy = Blueprint('api_legacy', __name__, url_prefix='/api')


def stt_languages():
    return [x.strip() for x in os.environ.get('STT_LANGUAGES', 'ta,en').split(',') if x.strip()]


@bp.get('/health')
def health():
    db = {'ok': False}
    try:
        conn = get_db()
        conn.execute('SELECT 1').fetchone()
        last = inventory_runs.last(conn)
        db = {'ok': True, 'migration': conn.execute('SELECT MAX(version) AS v FROM schema_version').fetchone()['v'],
              'revision': settings.revision(conn)}
        sync = {'configured': bool(current_app.config['INVENTORY_SOURCE']), 'every_minutes': current_app.config['INVENTORY_SYNC_MINUTES'] or None,
                'last_run_id': str(last['id']) if last else None, 'last_status': last['status'] if last else None,
                'last_at': last['finished_at'] if last else None}
    except Exception:  # noqa: BLE001 - health must answer
        log.exception('health check: database')
        sync = None
    from .. import __version__
    resp = jsonify({
        'status': 'ok' if db['ok'] else 'degraded',
        'version': __version__,
        'database': db,
        'inventory_sync': sync,
        'llm_parser': bool(current_app.config['LLM_PARSER_URL']),
        'stt': speech.stt_providers(),              # e.g. ["wispr", "whisper"]; empty = browser speech recognition only
        'stt_languages': stt_languages(),
        'translate': speech.translate_model(),      # e.g. "gpt-4o-mini"; null = key not set
        'auth': {'api_keys': bool(current_app.config['API_KEYS'])},
    })
    resp.status_code = 200 if db['ok'] else 503
    return resp


@bp.post('/transcribe')
@speech_limited
def transcribe():
    """Body: {audio: base64 16 kHz mono PCM16 WAV, hints?: [str], languages?: [str]}."""
    data = body(TranscribeIn, max_bytes=current_app.config['MAX_CONTENT_LENGTH'])
    if not speech.stt_providers():
        raise ApiError(501, 'not_configured', 'No speech-to-text key set (WISPR_API_KEY / OPENAI_API_KEY): the browser uses its own recognition.',
                       extra={'fallback': 'browser'})
    hints = [h for h in data.hints if h.strip()]
    langs = data.languages or stt_languages()
    try:
        res = speech.transcribe(data.audio, hints, langs)
    except ValueError as e:
        raise ApiError(400, 'validation_error', str(e), [{'field': 'audio', 'issue': str(e)}]) from None
    except OverflowError as e:
        raise ApiError(413, 'payload_too_large', str(e)) from None
    if not res['text']:
        raise ApiError(502, 'provider_failed', 'No speech provider returned text.', extra={'attempts': res['attempts'], 'fallback': 'browser'})
    return jsonify(res)


@bp.post('/translate')
@speech_limited
def translate():
    """Body: {text, to: 'en'|'ta'|'tanglish', from?}. For meaning and free-text replies only."""
    data = body(TranslateIn)
    if not speech.translate_model():
        raise ApiError(501, 'not_configured', 'Translation key not set (OPENAI_API_KEY).')
    try:
        return jsonify(speech.translate(data.text, data.to, data.from_))
    except (speech.ProviderError, speech.requests.RequestException, KeyError, IndexError, ValueError) as e:
        log.warning('translation failed: %s', type(e).__name__)
        raise ApiError(502, 'provider_failed', 'Translation failed.') from None


@bp.post('/understand')
@speech_limited
def understand():
    """LLM order-understanding hook: {text, lang, catalogue:[{id,name,synonyms,unit}]} →
    {items:[{productId, qty, unit, conf, raw}], intent}. 501 → the browser uses its rule parser."""
    data = body(UnderstandIn, max_bytes=2 * 1024 * 1024)
    log.info('LLM parse requested', extra={'fields': {'chars': len(data.text)}})
    raise ApiError(501, 'not_configured', 'LLM parser not configured (LLM_PARSER_URL).', extra={'fallback': 'rules'})


# ── Pre-v1 aliases ──────────────────────────────────────────
LEGACY = {'/api/health': '/api/v1/health', '/api/transcribe': '/api/v1/transcribe',
          '/api/translate': '/api/v1/translate', '/api/understand': '/api/v1/understand'}


def _alias(view, limited=True):
    def wrapper(*a, **kw):
        return view(*a, **kw)
    wrapper.__name__ = f'legacy_{view.__name__}'
    return speech_limited(wrapper) if limited else wrapper


legacy.add_url_rule('/health', view_func=_alias(health, limited=False), methods=['GET'])
legacy.add_url_rule('/transcribe', view_func=_alias(transcribe), methods=['POST'])
legacy.add_url_rule('/translate', view_func=_alias(translate), methods=['POST'])
legacy.add_url_rule('/understand', view_func=_alias(understand), methods=['POST'])


@legacy.after_request
def _deprecation(resp):
    """Every answer on an old path (errors included) points at its v1 successor."""
    succ = LEGACY.get(request.path)
    if succ:
        resp.headers['Deprecation'] = 'true'
        resp.headers['Link'] = f'<{succ}>; rel="successor-version"'
    return resp
