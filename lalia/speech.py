"""Speech to text and translation providers for Lalia.

transcribe(): Wispr Flow API first, OpenAI Whisper as fallback (order set by
STT_PROVIDERS). Both get the catalogue and vendor slang as vocabulary hints.
translate(): an OpenAI chat model (gpt-4o-mini by default).

Item names and numbers are always parsed in the browser from the ORIGINAL
transcript; translation is for meaning and free-text replies only. The number
guard here flags a translation that dropped or changed a digit.

Settings are read from the environment on every call, so .env changes need no
code change. Keys and audio are never logged.
"""
import base64
import logging
import math
import os
import re

import requests

logger = logging.getLogger(__name__)

MAX_AUDIO_BYTES = 25 * 1024 * 1024        # Wispr and Whisper both cap uploads at 25 MB
LOW_CONFIDENCE = 0.45                      # Whisper segment probability below this: ask to repeat
NO_SPEECH = 0.6


class ProviderError(Exception):
    pass


def env(name, default=''):
    return os.environ.get(name, default).strip()


def stt_providers():
    """Providers that are both requested and configured, in order."""
    wanted = [p.strip().lower() for p in env('STT_PROVIDERS', 'wispr,whisper').split(',') if p.strip()]
    ready = {'wispr': bool(env('WISPR_API_KEY')), 'whisper': bool(env('OPENAI_API_KEY'))}
    return [p for p in wanted if ready.get(p)]


def translate_model():
    return env('TRANSLATE_MODEL', 'gpt-4o-mini') if env('OPENAI_API_KEY') else None


def _timeout():
    try:
        return float(env('STT_TIMEOUT', '30'))
    except ValueError:
        return 30.0


def _detail(r):
    try:
        return str(r.json().get('detail') or r.json().get('error') or '')[:200]
    except ValueError:
        return r.text[:200]


# ── Wispr Flow ──────────────────────────────────────────────
def wispr(audio_b64, hints, languages):
    """POST base64 16 kHz PCM16 WAV to the Wispr Flow REST API."""
    url = env('WISPR_URL', 'https://platform-api.wisprflow.ai/api/v1/dash/api')
    headers = {'Authorization': f"Bearer {env('WISPR_API_KEY')}", 'Content-Type': 'application/json'}

    def call(langs):
        body = {
            'audio': audio_b64,
            'language': langs,
            'context': {'app': {'type': 'other', 'name': 'Lalia'}, 'dictionary_context': hints},
        }
        return requests.post(url, json=body, headers=headers, timeout=_timeout())

    r = call(languages)
    if r.status_code == 400 and languages:
        # A language code may not be supported: retry once with auto-detection.
        logger.info('Wispr rejected languages %s (%s); retrying with auto-detect', languages, _detail(r))
        r = call([])
    if r.status_code != 200:
        raise ProviderError(f'Wispr Flow {r.status_code}: {_detail(r)}')
    j = r.json()
    return {
        'text': (j.get('text') or '').strip(),
        'detected_language': j.get('detected_language'),
        'segments': [],
        'confidence': None,          # Wispr returns no confidence scores
        'provider': 'wispr',
        'ms': j.get('total_time'),
    }


# ── OpenAI Whisper ──────────────────────────────────────────
def whisper(wav_bytes, hints):
    model = env('WHISPER_MODEL', 'whisper-1')
    base = env('OPENAI_BASE_URL', 'https://api.openai.com/v1').rstrip('/')
    verbose = model.startswith('whisper')   # only whisper-1 returns segments with log-probabilities
    data = {'model': model, 'response_format': 'verbose_json' if verbose else 'json'}
    prompt = ', '.join(hints)
    if prompt:
        data['prompt'] = prompt[:900]        # Whisper reads roughly the last 224 tokens of the prompt
    if env('WHISPER_LANGUAGE'):
        data['language'] = env('WHISPER_LANGUAGE')
    r = requests.post(
        f'{base}/audio/transcriptions',
        headers={'Authorization': f"Bearer {env('OPENAI_API_KEY')}"},
        files={'file': ('speech.wav', wav_bytes, 'audio/wav')},
        data=data,
        timeout=_timeout(),
    )
    if r.status_code != 200:
        raise ProviderError(f'Whisper {r.status_code}: {_detail(r)}')
    j = r.json()
    segments = []
    for s in j.get('segments') or []:
        conf = round(math.exp(s.get('avg_logprob', 0.0)), 3)
        no_speech = round(s.get('no_speech_prob', 0.0), 3)
        segments.append({
            'text': (s.get('text') or '').strip(), 'start': s.get('start'), 'end': s.get('end'),
            'confidence': conf, 'no_speech': no_speech,
            'low': conf < LOW_CONFIDENCE or no_speech > NO_SPEECH,
        })
    spoken = [s for s in segments if s['no_speech'] <= NO_SPEECH]
    overall = None
    if spoken:
        weight = sum(max(len(s['text']), 1) for s in spoken)
        overall = round(sum(s['confidence'] * max(len(s['text']), 1) for s in spoken) / weight, 3)
    text = ' '.join(s['text'] for s in spoken).strip() if segments else (j.get('text') or '').strip()
    return {
        'text': text,
        'detected_language': j.get('language'),
        'segments': segments,
        'confidence': overall,
        'provider': 'whisper',
    }


def transcribe(audio_b64, hints, languages):
    """Try each configured provider; returns the result plus what failed on the way."""
    try:
        wav = base64.b64decode(audio_b64, validate=True)
    except (ValueError, TypeError) as e:
        raise ValueError('audio is not valid base64') from e
    if len(wav) > MAX_AUDIO_BYTES:
        raise OverflowError('audio is larger than 25 MB')
    attempts = []
    for p in stt_providers():
        try:
            res = wispr(audio_b64, hints, languages) if p == 'wispr' else whisper(wav, hints)
            if res['text']:
                res['attempts'] = attempts
                return res
            attempts.append({'provider': p, 'error': 'no speech recognised'})
        except (ProviderError, requests.RequestException, ValueError, KeyError) as e:
            logger.warning('Speech provider %s failed: %s', p, str(e)[:200])
            attempts.append({'provider': p, 'error': str(e)[:200]})
    return {'text': '', 'attempts': attempts, 'provider': None}


# ── Translation ─────────────────────────────────────────────
TARGETS = {
    'en': 'English',
    'ta': 'Tamil in Tamil script',
    'tanglish': 'Tanglish (Tamil written in English letters, the way people type on WhatsApp)',
}

SYSTEM = (
    'You translate short conversations at Vel Mart, a family supermarket in Tamil Nadu: customers ordering '
    'groceries and the shopkeeper talking to vendors (rice mill, milk agent, vegetable mandi, distributor). '
    'Input may mix Tamil, Tanglish and English, with market slang ("oru moota" = one sack, "petti" = box, '
    '"kadan" = credit, "kammi" = less/discount, "seri" = okay). '
    'Translate the meaning naturally and politely. Rules: write every number as digits, exactly as said '
    '(convert number words to digits but never change a value); keep units; keep product and person names '
    'recognisable; do not add, drop or explain anything; output only the translation.'
)

_NUM = re.compile(r'\d+(?:[.,]\d+)?')


def numbers_in(text):
    return {n.replace(',', '') for n in _NUM.findall(text or '')}


def translate(text, to='en', source=None):
    model = translate_model()
    if not model:
        raise ProviderError('translation not configured')
    target = TARGETS.get(to, TARGETS['en'])
    base = env('OPENAI_BASE_URL', 'https://api.openai.com/v1').rstrip('/')
    user = f'Translate into {target}' + (f' (source: {source})' if source else '') + f':\n{text}'
    r = requests.post(
        f'{base}/chat/completions',
        headers={'Authorization': f"Bearer {env('OPENAI_API_KEY')}"},
        json={'model': model, 'temperature': 0, 'messages': [{'role': 'system', 'content': SYSTEM}, {'role': 'user', 'content': user}]},
        timeout=_timeout(),
    )
    if r.status_code != 200:
        raise ProviderError(f'Translation {r.status_code}: {_detail(r)}')
    out = (r.json()['choices'][0]['message']['content'] or '').strip().strip('"“”')
    missing = sorted(numbers_in(text) - numbers_in(out))
    return {'text': out, 'model': model, 'to': to, 'numbers_ok': not missing, 'missing_numbers': missing}
