"""Reader for VIAME TXT and CSV species lists.

Mirrors the TXT/CSV half of client/dive-common/categoryImport.ts, so a list that the viewer's
Types dialog accepts reads the same when an assetstore import finds it beside the media.
"""

import re
from typing import Dict, List, NamedTuple, Optional, Tuple

from dive_utils.type_hierarchy import normalize_type_hierarchy

PARENT_PREFIX = ':parent='
SYNONYM_WARNING = (
    'Synonyms resolve parent references during import. '
    'DIVE stores canonical category names, not synonym aliases.'
)
_WHITESPACE = re.compile('[\\s\ufeff]')


class SpeciesList(NamedTuple):
    names: List[str]
    hierarchy: Optional[Dict[str, str]]
    warnings: List[str]


def _label(value: str) -> str:
    if not _WHITESPACE.sub('', value):
        raise ValueError('Category names and parents must be nonempty strings.')
    return value


def _label_rows(text: str, csv: bool) -> List[List[str]]:
    """Split VIAME label rows: TXT fields are separated by whitespace, CSV fields by commas.

    The csv module does not fit: TXT quotes may open after ``:parent=``, and unquoted CSV
    fields are trimmed while quoted ones are kept exactly.
    """
    rows: List[List[str]] = []
    row: List[str] = []
    field = ''
    quote = ''
    started = closed = quoted = False

    def finish_field():
        nonlocal field, started, closed, quoted
        if csv and not quoted:
            field = field.rstrip(' \t')
        if started:
            row.append(_label(field))
        field = ''
        started = closed = quoted = False

    def finish_row():
        nonlocal row
        finish_field()
        if row:
            rows.append(row)
        row = []

    i = 0
    while i < len(text):
        char = text[i]
        following = text[i + 1] if i + 1 < len(text) else ''
        if quote:
            if char == quote:
                if following == quote:
                    field += char
                    i += 1
                else:
                    quote = ''
                    closed = True
            elif not csv and char == '\\' and following in (quote, '\\'):
                field += following
                i += 1
            elif not csv and char in '\r\n':
                raise ValueError('Unterminated quoted label.')
            else:
                field += char
        elif char in '\r\n':
            finish_row()
        elif not csv and char == '#':
            while i + 1 < len(text) and text[i + 1] not in '\r\n':
                i += 1
            finish_row()
        elif csv and char == ',':
            if not started and not row:
                raise ValueError('Empty category name.')
            finish_field()
        elif _WHITESPACE.match(char):
            if not csv:
                finish_field()
            elif started and not closed:
                field += char
        elif (char == '"' or (not csv and char == "'")) and (
            not started or (not csv and field == PARENT_PREFIX)
        ):
            quote = char
            started = quoted = True
        else:
            if closed:
                raise ValueError('Expected a separator after quoted label.')
            field += char
            started = True
        i += 1
    if quote:
        raise ValueError('Unterminated quoted label.')
    finish_row()
    return rows


def load_species_text(contents: str, csv: bool) -> SpeciesList:
    """Parse a species list: one category per row, then optional synonyms and ``:parent=``.

    :raises ValueError: the file is empty, malformed, or ambiguous
    :raises TypeHierarchyError: the parents form a cycle or a self edge
    """
    names: Dict[str, None] = {}
    aliases: Dict[str, str] = {}
    edges: List[Tuple[str, str]] = []
    for name, *extras in _label_rows(contents.lstrip('\ufeff'), csv):
        names[name] = None
        for extra in extras:
            if extra.startswith(PARENT_PREFIX):
                edges.append((name, _label(extra[len(PARENT_PREFIX) :])))
            elif aliases.setdefault(extra, name) != name:
                raise ValueError(f'Synonym "{extra}" refers to multiple categories.')
    if not names:
        raise ValueError('The file contains no categories.')
    for alias, name in aliases.items():
        if alias in names and alias != name:
            raise ValueError(f'Synonym "{alias}" is also a category name.')

    hierarchy: Dict[str, str] = {}
    for child, raw_parent in edges:
        parent = aliases.get(raw_parent, raw_parent)
        if hierarchy.setdefault(child, parent) != parent:
            raise ValueError(
                f'Category "{child}" has multiple parents. DIVE supports one parent per type.'
            )
    return SpeciesList(
        names=list(names),
        hierarchy=normalize_type_hierarchy(hierarchy),
        warnings=[SYNONYM_WARNING] if aliases else [],
    )
