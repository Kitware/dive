"""The VIAME add-on catalog, and how installed add-on zips compare to it."""

import csv
import hashlib
from pathlib import Path
from typing import Dict, List, NamedTuple


class CatalogAddon(NamedTuple):
    name: str
    url: str
    description: str
    md5: str


def parse_addon_catalog(text: str) -> List[CatalogAddon]:
    """Read ``download_viame_addons.csv``, leaving out add-ons DIVE does not use."""
    rows = csv.reader(text.splitlines(), delimiter=',', skipinitialspace=True)
    return [
        CatalogAddon(row[0].strip(), row[1].strip(), row[2].strip(), row[3].strip().lower())
        for row in rows
        if len(row) >= 5 and row[4].strip() != 'ALL-EXCEPT-DIVE'
    ]


def file_md5(path: Path) -> str:
    digest = hashlib.md5()
    with open(path, 'rb') as f:
        for chunk in iter(lambda: f.read(1 << 20), b''):
            digest.update(chunk)
    return digest.hexdigest()


def addon_update_available(addon: CatalogAddon, zip_name: str, installed: Dict) -> bool:
    """
    Whether the catalog lists different contents than the zip the worker holds.

    ``installed`` is the installed add-ons setting. Its ``zips`` list is absent until
    an upgrade job has recorded hashes, in which case nothing is reported as outdated.
    """
    zips = installed.get('zips') or []
    if zip_name in installed.get('downloaded', []):
        return any(
            item['file'] == zip_name
            and bool(item['md5'])
            and bool(addon.md5)
            and item['md5'] != addon.md5
            for item in zips
        )
    # A new release usually gets a new URL, and so a new zip name.
    return any(item['name'] == addon.name for item in zips)
