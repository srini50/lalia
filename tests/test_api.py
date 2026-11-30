"""Server tests for /api/transcribe and /api/translate (network calls mocked).

Run:  .venv\\Scripts\\python.exe -m unittest tests.test_api -v
"""
import base64
import io
import os
import struct
import sys
import unittest
import wave
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import app as server  # noqa: E402

KEYS = ('WISPR_API_KEY', 'OPENAI_API_KEY', 'STT_PROVIDERS', 'STT_LANGUAGES', 'WHISPER_MODEL', 'TRANSLATE_MODEL', 'WHISPER_LANGUAGE')


def wav_b64(seconds=0.5):
    buf = io.BytesIO()
    with wave.open(buf, 'wb') as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(16000)
        w.writeframes(struct.pack('<h', 0) * int(16000 * seconds))
    return base64.b64encode(buf.getvalue()).decode()


class Resp:
    def __init__(self, status, body):
        self.status_code = status
        self._body = body
        self.text = str(body)

    def json(self):
        return self._body


class ApiTest(unittest.TestCase):
    def setUp(self):
        self.saved = {k: os.environ.get(k) for k in KEYS}
        for k in KEYS:
            os.environ.pop(k, None)
        self.client = server.app.test_client()

    def tearDown(self):
        for k, v in self.saved.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v

    def post(self, path, body):
        return self.client.post(path, json=body)

    # ── health / not configured ──
    def test_no_keys_means_browser_fallback(self):
        h = self.client.get('/api/health').get_json()
        self.assertEqual(h['stt'], [])
        self.assertIsNone(h['translate'])
        r = self.post('/api/transcribe', {'audio': wav_b64()})
        self.assertEqual(r.status_code, 501)
        self.assertEqual(r.get_json()['fallback'], 'browser')
        self.assertEqual(self.post('/api/translate', {'text': 'seri'}).status_code, 501)

    def test_health_lists_configured_providers_in_order(self):
        os.environ.update(WISPR_API_KEY='w', OPENAI_API_KEY='o')
        h = self.client.get('/api/health').get_json()
        self.assertEqual(h['stt'], ['wispr', 'whisper'])
        self.assertEqual(h['translate'], 'gpt-4o-mini')
        os.environ['STT_PROVIDERS'] = 'whisper,wispr'
        self.assertEqual(self.client.get('/api/health').get_json()['stt'], ['whisper', 'wispr'])

    # ── Wispr Flow ──
    def test_wispr_request_contract_and_hints(self):
        os.environ.update(WISPR_API_KEY='secret-w')
        audio = wav_b64()
        with mock.patch('speech.requests.post', return_value=Resp(200, {'id': 'x', 'text': 'Rendu kilo thakkali', 'detected_language': 'ta', 'total_time': 400})) as p:
            r = self.post('/api/transcribe', {'audio': audio, 'hints': ['thakkali', 'vengayam', 'moota']})
        self.assertEqual(r.status_code, 200)
        j = r.get_json()
        self.assertEqual((j['text'], j['provider'], j['detected_language']), ('Rendu kilo thakkali', 'wispr', 'ta'))
        url = p.call_args.args[0]
        kw = p.call_args.kwargs
        self.assertEqual(url, 'https://platform-api.wisprflow.ai/api/v1/dash/api')
        self.assertEqual(kw['headers']['Authorization'], 'Bearer secret-w')
        self.assertEqual(kw['json']['audio'], audio)
        self.assertEqual(kw['json']['language'], ['ta', 'en'])
        self.assertEqual(kw['json']['context']['dictionary_context'], ['thakkali', 'vengayam', 'moota'])

    def test_wispr_rejects_language_then_autodetects(self):
        os.environ.update(WISPR_API_KEY='w')
        replies = [Resp(400, {'detail': 'Unsupported language'}), Resp(200, {'text': 'Seri confirm', 'detected_language': 'ta'})]
        with mock.patch('speech.requests.post', side_effect=replies) as p:
            j = self.post('/api/transcribe', {'audio': wav_b64()}).get_json()
        self.assertEqual(j['text'], 'Seri confirm')
        self.assertEqual(p.call_args_list[1].kwargs['json']['language'], [])

    # ── Whisper fallback ──
    def test_wispr_down_falls_back_to_whisper_with_confidence(self):
        os.environ.update(WISPR_API_KEY='w', OPENAI_API_KEY='o')
        whisper_body = {'language': 'tamil', 'text': '...', 'segments': [
            {'text': ' Vengayam 38 kilo dhaan vandhuchu,', 'start': 0, 'end': 2.1, 'avg_logprob': -0.15, 'no_speech_prob': 0.01},
            {'text': ' oru moota azhugi', 'start': 2.1, 'end': 3.0, 'avg_logprob': -1.4, 'no_speech_prob': 0.05},
            {'text': ' [traffic]', 'start': 3.0, 'end': 4.0, 'avg_logprob': -2.0, 'no_speech_prob': 0.9},
        ]}
        with mock.patch('speech.requests.post', side_effect=[Resp(500, {'detail': 'Error running inference'}), Resp(200, whisper_body)]) as p:
            j = self.post('/api/transcribe', {'audio': wav_b64(), 'hints': ['vengayam', 'moota']}).get_json()
        self.assertEqual(j['provider'], 'whisper')
        self.assertEqual(j['text'], 'Vengayam 38 kilo dhaan vandhuchu, oru moota azhugi')   # no-speech segment dropped
        self.assertEqual(j['attempts'][0]['provider'], 'wispr')
        self.assertEqual([s['low'] for s in j['segments']], [False, True, True])
        whisper_call = p.call_args_list[1]
        self.assertTrue(whisper_call.args[0].endswith('/audio/transcriptions'))
        self.assertEqual(whisper_call.kwargs['data']['model'], 'whisper-1')
        self.assertEqual(whisper_call.kwargs['data']['response_format'], 'verbose_json')
        self.assertIn('vengayam', whisper_call.kwargs['data']['prompt'])
        self.assertEqual(whisper_call.kwargs['headers']['Authorization'], 'Bearer o')

    def test_all_providers_fail(self):
        os.environ.update(WISPR_API_KEY='w', OPENAI_API_KEY='o')
        with mock.patch('speech.requests.post', side_effect=[Resp(401, {}), Resp(500, {'error': {'message': 'x'}})]):
            r = self.post('/api/transcribe', {'audio': wav_b64()})
        self.assertEqual(r.status_code, 502)
        self.assertEqual(len(r.get_json()['attempts']), 2)

    def test_bad_audio(self):
        os.environ.update(WISPR_API_KEY='w')
        self.assertEqual(self.post('/api/transcribe', {}).status_code, 400)
        self.assertEqual(self.post('/api/transcribe', {'audio': '%%%not-base64'}).status_code, 400)

    # ── Translation ──
    def test_translate_uses_model_and_checks_numbers(self):
        os.environ.update(OPENAI_API_KEY='o')
        good = {'choices': [{'message': {'content': 'I need 25 kg of rice, can you reduce the price?'}}]}
        with mock.patch('speech.requests.post', return_value=Resp(200, good)) as p:
            j = self.post('/api/translate', {'text': '25 kilo arisi edutha konjam kammi pannuveengala?', 'to': 'en'}).get_json()
        self.assertTrue(j['numbers_ok'])
        self.assertEqual(p.call_args.kwargs['json']['model'], 'gpt-4o-mini')
        self.assertEqual(p.call_args.kwargs['json']['temperature'], 0)
        bad = {'choices': [{'message': {'content': 'I need 20 kg of rice.'}}]}
        with mock.patch('speech.requests.post', return_value=Resp(200, bad)):
            j = self.post('/api/translate', {'text': '25 kilo arisi', 'to': 'en'}).get_json()
        self.assertFalse(j['numbers_ok'])
        self.assertEqual(j['missing_numbers'], ['25'])

    def test_translate_model_is_configurable(self):
        os.environ.update(OPENAI_API_KEY='o', TRANSLATE_MODEL='gpt-4.1-mini')
        with mock.patch('speech.requests.post', return_value=Resp(200, {'choices': [{'message': {'content': 'சரி'}}]})) as p:
            j = self.post('/api/translate', {'text': 'Okay', 'to': 'ta'}).get_json()
        self.assertEqual(j['model'], 'gpt-4.1-mini')
        self.assertIn('Tamil script', p.call_args.kwargs['json']['messages'][1]['content'])


if __name__ == '__main__':
    unittest.main()
