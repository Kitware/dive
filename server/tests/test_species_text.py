"""VIAME TXT/CSV species lists; cases mirror client/dive-common/categoryImport.spec.ts."""

import pytest

from dive_utils import constants
from dive_utils.serializers.species import load_species_text
from dive_utils.type_hierarchy import TypeHierarchyError


def test_txt_comments_quotes_synonyms_bom_crlf_and_parents():
    result = load_species_text(
        '\ufeff# labels\r\n"sea life" marine\r\n"red fish" rf :parent=marine # comment\r\n'
        'shark :parent="sea life"',
        csv=False,
    )
    assert result.names == ['sea life', 'red fish', 'shark']
    assert result.hierarchy == {'red fish': 'sea life', 'shark': 'sea life'}
    assert len(result.warnings) == 1


def test_csv_quoted_commas_escaped_quotes_newlines_and_multiword_names():
    result = load_species_text(
        'sea life,marine\r\n"fish, red",rf,:parent=marine\r\n'
        '"a ""quoted"" fish",,:parent=sea life\n"multi\nline"',
        csv=True,
    )
    assert result.names == ['sea life', 'fish, red', 'a "quoted" fish', 'multi\nline']
    assert result.hierarchy == {'fish, red': 'sea life', 'a "quoted" fish': 'sea life'}


def test_txt_escaped_and_single_quotes():
    result = load_species_text("'fish species'\n\"a \\\"fish\\\"\"", csv=False)
    assert result.names == ['fish species', 'a "fish"']


def test_flat_list_has_no_hierarchy_or_warnings():
    assert load_species_text('ehu\nonaga\nehu\n', csv=True) == (['ehu', 'onaga'], None, [])


@pytest.mark.parametrize(
    'text,csv',
    [
        ('"unterminated', False),
        ('"unterminated', True),
        ('"fish"x', True),
        (',fish', True),
        ('fish :parent=', False),
        ('# only comments', False),
        ('', True),
        ('fish :parent=a :parent=b', False),
        ('fish,shark\nshark', True),
        ('fish,f\nshark,f', True),
    ],
)
def test_rejects_malformed_or_ambiguous_lists(text, csv):
    with pytest.raises(ValueError):
        load_species_text(text, csv=csv)


@pytest.mark.parametrize('text', ['a :parent=a', 'a :parent=b\nb :parent=a'])
def test_rejects_unusable_hierarchy(text):
    with pytest.raises(TypeHierarchyError):
        load_species_text(text, csv=False)


@pytest.mark.parametrize(
    'name,expected',
    [
        ('reef.species.txt', True),
        ('reef.SPECIES.CSV', True),
        ('species.csv', True),
        ('allspecies.csv', False),
        ('reef_species.csv', False),
        ('reef.csv', False),
        ('reef.species.json', False),
    ],
)
def test_species_text_name(name, expected):
    assert bool(constants.speciesTextRegex.search(name)) is expected
