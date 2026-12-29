"""Look up when a published container image was built."""

import logging
import time
from typing import Dict, Optional, Tuple

import requests

logger = logging.getLogger(__name__)

REGISTRY = 'https://registry-1.docker.io/v2'
TOKEN_URL = 'https://auth.docker.io/token'
MANIFEST_TYPES = ', '.join(
    [
        'application/vnd.oci.image.index.v1+json',
        'application/vnd.docker.distribution.manifest.list.v2+json',
        'application/vnd.oci.image.manifest.v1+json',
        'application/vnd.docker.distribution.manifest.v2+json',
    ]
)
TIMEOUT = 3
RETRY_SECONDS = 10 * 60

# A digest always names the same image, so a date found once stays valid. A failed lookup
# is kept for a while too, so a server without internet access is not slowed down each time.
_cache: Dict[str, Tuple[Optional[str], float]] = {}


def _docker_hub_repository(image: str) -> Optional[str]:
    """``owner/name`` of an image on Docker Hub, or None for another registry."""
    name = image.partition('@')[0]
    parts = name.split('/')
    if parts[0] == 'docker.io':
        parts = parts[1:]
    if len(parts) != 2 or '.' in parts[0] or ':' in parts[0] or parts[0] == 'localhost':
        return None
    return f'{parts[0]}/{parts[1].partition(":")[0]}'


def _fetch_build_date(repository: str, digest: str) -> Optional[str]:
    with requests.Session() as session:

        def get(url: str, **kwargs) -> dict:
            response = session.get(url, timeout=TIMEOUT, **kwargs)
            response.raise_for_status()
            return response.json()

        token = get(
            TOKEN_URL,
            params={'service': 'registry.docker.io', 'scope': f'repository:{repository}:pull'},
        )['token']
        headers = {'Authorization': f'Bearer {token}', 'Accept': MANIFEST_TYPES}
        manifest = get(f'{REGISTRY}/{repository}/manifests/{digest}', headers=headers)
        if 'manifests' in manifest:
            # Built for several platforms, together
            digest = manifest['manifests'][0]['digest']
            manifest = get(f'{REGISTRY}/{repository}/manifests/{digest}', headers=headers)
        config = get(
            f'{REGISTRY}/{repository}/blobs/{manifest["config"]["digest"]}', headers=headers
        )
        # Not the org.opencontainers.image.created label, which viame-web gets from its base image
        return config.get('created')


def get_build_date(image: str, digest: str) -> Optional[str]:
    """ISO date an image on Docker Hub was built, or None when it cannot be found out."""
    repository = _docker_hub_repository(image)
    if repository is None:
        return None
    digest = digest.rpartition('@')[2]
    built, retry_at = _cache.get(digest, (None, 0))
    if built is None and time.monotonic() >= retry_at:
        try:
            built = _fetch_build_date(repository, digest)
        except (requests.RequestException, ValueError, KeyError, IndexError) as err:
            logger.warning('Could not look up the build date of %s: %s', image, err)
        _cache[digest] = (built, time.monotonic() + RETRY_SECONDS)
    return built
