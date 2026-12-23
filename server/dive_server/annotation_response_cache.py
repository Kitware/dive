"""
Gzip-compressed bodies of whole-dataset annotation list responses.

Decoding a large dataset's annotations from Mongo into Python objects and
encoding them as JSON takes seconds (about 3.5 s for 50k tracks), while the
result for a given revision never changes: a save writes a new revision and a
rollback removes revisions. Bodies are therefore cached by the revision log
entry they were read at, whose ObjectId is never reused, and kept compressed
(about 7x smaller), so a cached response is served as-is to clients that accept
gzip.
"""

from collections import OrderedDict
import gzip
import json
import os
import threading
from typing import Callable, Hashable, Iterable

from girder.utility import JsonEncoder

# Compression level 1 is about 3x faster than the default for a slightly larger
# body; it is still about 7x smaller than the raw JSON.
GZIP_LEVEL = 1

DEFAULT_MAX_MEGABYTES = 256


def encode_json_gzip(documents: Iterable[dict]) -> bytes:
    """Compact JSON array of documents, gzip-compressed."""
    body = json.dumps(
        list(documents), allow_nan=False, separators=(',', ':'), cls=JsonEncoder
    ).encode('utf8')
    return gzip.compress(body, compresslevel=GZIP_LEVEL, mtime=0)


class ResponseCache:
    """Least recently used cache of byte strings, bounded by their total size."""

    def __init__(self, max_bytes: int):
        self.max_bytes = max_bytes
        self._entries: 'OrderedDict[Hashable, bytes]' = OrderedDict()
        self._size = 0
        self._lock = threading.Lock()

    def get_or_create(self, key: Hashable, create: Callable[[], bytes]) -> bytes:
        with self._lock:
            body = self._entries.get(key)
            if body is not None:
                self._entries.move_to_end(key)
                return body
        # Built outside the lock: concurrent misses for one key may both build it,
        # which is cheaper than serializing every request behind a slow one.
        body = create()
        if len(body) > self.max_bytes:
            return body
        with self._lock:
            if key not in self._entries:
                self._entries[key] = body
                self._size += len(body)
                while self._size > self.max_bytes:
                    _, evicted = self._entries.popitem(last=False)
                    self._size -= len(evicted)
        return body

    def clear(self):
        with self._lock:
            self._entries.clear()
            self._size = 0


def _max_bytes_from_env() -> int:
    try:
        megabytes = float(os.environ.get('DIVE_ANNOTATION_CACHE_MB', DEFAULT_MAX_MEGABYTES))
    except ValueError:
        megabytes = DEFAULT_MAX_MEGABYTES
    return max(0, int(megabytes * 1024 * 1024))


annotation_response_cache = ResponseCache(_max_bytes_from_env())
