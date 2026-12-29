"""
Check that a push request was sent by the Pub/Sub subscription this server expects.

Pub/Sub signs each push with a Google identity token for the subscription's service account
https://cloud.google.com/pubsub/docs/authenticate-push-subscriptions
"""

import threading
import time
from typing import Dict, Optional

from pydantic_settings import BaseSettings, SettingsConfigDict
import requests

# Google checks the signature and expiry of the token
TOKEN_INFO_URL = 'https://oauth2.googleapis.com/tokeninfo'
TOKEN_ISSUERS = ('accounts.google.com', 'https://accounts.google.com')
MAX_CACHED_TOKENS = 100


class PushAuthError(Exception):
    """The request is not a push from the configured subscription."""


class PushSettings(BaseSettings):
    """Both are required for the server to accept notifications."""

    service_account: str = ''
    audience: str = ''

    model_config = SettingsConfigDict(case_sensitive=False, env_prefix='gcs_push_')


# Pub/Sub reuses a token for up to an hour, so each is verified with Google only once.
_verified: Dict[str, float] = {}
_lock = threading.Lock()


def _remember(token: str, expires: float) -> None:
    with _lock:
        now = time.time()
        for known in [known for known, end in _verified.items() if end <= now]:
            del _verified[known]
        if len(_verified) < MAX_CACHED_TOKENS:
            _verified[token] = expires


def verify_push(authorization: Optional[str]) -> None:
    """Raise PushAuthError unless the header carries a valid token of the subscription."""
    settings = PushSettings()
    if not settings.service_account or not settings.audience:
        raise PushAuthError('GCS_PUSH_SERVICE_ACCOUNT and GCS_PUSH_AUDIENCE are not configured')
    scheme, _, token = (authorization or '').partition(' ')
    token = token.strip()
    if scheme.lower() != 'bearer' or not token:
        raise PushAuthError('no bearer token')
    if _verified.get(token, 0) > time.time():
        return

    try:
        response = requests.post(TOKEN_INFO_URL, data={'id_token': token}, timeout=10)
        claims = response.json()
    except (requests.RequestException, ValueError) as err:
        raise PushAuthError(f'could not verify the token with Google: {type(err).__name__}')
    if response.status_code != 200:
        raise PushAuthError('Google rejected the token')
    if (
        claims.get('iss') not in TOKEN_ISSUERS
        or claims.get('aud') != settings.audience
        or claims.get('email') != settings.service_account
        or str(claims.get('email_verified')).lower() != 'true'
    ):
        raise PushAuthError('the token belongs to another account or audience')
    expires = float(claims.get('exp') or 0)
    if expires <= time.time():
        raise PushAuthError('the token has expired')
    _remember(token, expires)
