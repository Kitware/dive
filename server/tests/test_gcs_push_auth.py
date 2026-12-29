"""Only the configured Pub/Sub subscription may post bucket notifications."""

import time

from girder.exceptions import RestException
import pytest
import requests

from bucket_notifications import push_auth, views

ACCOUNT = 'push@project.iam.gserviceaccount.com'
AUDIENCE = 'https://dive.example/api/v1/bucket_notifications/gcs'


@pytest.fixture
def google(monkeypatch):
    """Google's token endpoint, answering with ``claims``, and the calls made to it."""

    class Google:
        status = 200
        calls = 0
        claims = {
            'iss': 'https://accounts.google.com',
            'aud': AUDIENCE,
            'email': ACCOUNT,
            'email_verified': 'true',
            'exp': str(int(time.time()) + 3600),
        }

    google = Google()
    google.claims = dict(Google.claims)

    def post(url, data, timeout):
        google.calls += 1
        response = requests.Response()
        response.status_code = google.status
        response.json = lambda: google.claims
        return response

    monkeypatch.setattr(push_auth.requests, 'post', post)
    monkeypatch.setattr(push_auth, '_verified', {})
    monkeypatch.setenv('GCS_PUSH_SERVICE_ACCOUNT', ACCOUNT)
    monkeypatch.setenv('GCS_PUSH_AUDIENCE', AUDIENCE)
    return google


def test_a_valid_token_is_verified_with_google_once(google):
    push_auth.verify_push('Bearer good')
    push_auth.verify_push('Bearer good')
    assert google.calls == 1


def test_an_expired_token_is_not_served_from_the_cache(google):
    push_auth._verified['old'] = time.time() - 1
    google.status = 400
    with pytest.raises(push_auth.PushAuthError):
        push_auth.verify_push('Bearer old')


@pytest.mark.parametrize('header', [None, '', 'Bearer', 'Bearer ', 'Basic abc'])
def test_a_missing_token_is_refused_without_asking_google(google, header):
    with pytest.raises(push_auth.PushAuthError):
        push_auth.verify_push(header)
    assert google.calls == 0


@pytest.mark.parametrize(
    'claim,value',
    [
        ('iss', 'https://evil.example'),
        ('aud', 'https://other.example'),
        ('email', 'someone@else.iam.gserviceaccount.com'),
        ('email_verified', 'false'),
        ('exp', '1'),
    ],
)
def test_a_token_of_someone_else_is_refused(google, claim, value):
    google.claims[claim] = value
    with pytest.raises(push_auth.PushAuthError):
        push_auth.verify_push('Bearer foreign')
    assert push_auth._verified == {}


@pytest.mark.parametrize('name', ['GCS_PUSH_SERVICE_ACCOUNT', 'GCS_PUSH_AUDIENCE'])
def test_everything_is_refused_until_configured(google, monkeypatch, name):
    monkeypatch.delenv(name)
    with pytest.raises(push_auth.PushAuthError):
        push_auth.verify_push('Bearer good')


def test_a_refused_notification_is_not_recorded(google, monkeypatch):
    monkeypatch.setattr(views, 'GCSNotificationRecord', lambda: pytest.fail('was recorded'))
    save = views.BucketNotification.gcs_save_record
    while hasattr(save, '__wrapped__'):
        save = save.__wrapped__
    with pytest.raises(RestException) as refused:
        save(None, data={})
    assert refused.value.code == 403
