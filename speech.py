"""Compatibility shim: the speech code moved to lalia/speech.py (behaviour unchanged).

Kept so `import speech` and tests that patch `speech.requests.post` keep working.
"""
from lalia.speech import *  # noqa: F401,F403
from lalia.speech import ProviderError, TARGETS, requests, stt_providers, transcribe, translate, translate_model  # noqa: F401
