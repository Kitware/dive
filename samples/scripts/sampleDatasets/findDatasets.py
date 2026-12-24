# /// script
# requires-python = ">=3.10"
# dependencies = [
#     "click",
# ]
# ///
"""Find the hosted sample dataset that fits a task. Needs no login and no network.

WORDS describe what is being tested, e.g. "stereo length measurement". Prints the best matches
first, with where each is hosted, its credit, and the command that imports it. With no WORDS, every
dataset is listed.
"""
import json
from pathlib import Path
import re

import click

MANIFEST = Path(__file__).resolve().parent / "datasets.json"
# Words people use, mapped to the word the manifest uses.
ALIASES = {
    "calibrated": "calibration",
    "camera": "multicam",
    "infrared": "thermal",
    "ir": "thermal",
    "mask": "polygon",
    "measure": "measurement",
    "measuring": "measurement",
    "movie": "video",
    "multicamera": "multicam",
    "orthomosaic": "geotiff",
    "sync": "synced",
    "tif": "geotiff",
    "tiff": "geotiff",
}
IGNORED = {"a", "an", "and", "data", "dataset", "for", "in", "of", "on", "or", "the", "to", "with"}


def words_in(text):
    """Lowercase words with plurals and known synonyms folded together."""
    found = set()
    for word in re.findall(r"[a-z0-9]+", text.lower()):
        if len(word) > 3 and word.endswith("s") and not word.endswith("ss"):
            word = word[:-1]
        found.add(ALIASES.get(word, word))
    return found - IGNORED


def score(entry, wanted):
    """Count matched words; a tag or type match outweighs one in the description."""
    tags = words_in(" ".join([*entry["tasks"], entry["type"], entry.get("subType", "")]))
    prose = words_in(" ".join([entry["name"], entry["title"], entry["description"]]))
    return sum(3 if word in tags else 1 if word in prose else 0 for word in wanted)


@click.command(help=__doc__)
@click.argument("words", nargs=-1)
@click.option("--json", "as_json", is_flag=True, help="Print the matching manifest entries.")
def main(words, as_json):
    document = json.loads(MANIFEST.read_text())
    entries = document["datasets"]
    wanted = words_in(" ".join(words))
    if words:
        scores = {entry["name"]: score(entry, wanted) for entry in entries}
        entries = [entry for entry in entries if scores[entry["name"]]]
        # On a tie, the simpler single-camera dataset comes first.
        entries.sort(key=lambda entry: (-scores[entry["name"]], "subType" in entry))
    if not entries:
        tags = sorted({tag for entry in document["datasets"] for tag in entry["tasks"]})
        raise click.ClickException(f"No sample dataset matches. Known tasks: {', '.join(tags)}")
    if as_json:
        click.echo(json.dumps(entries, indent=2))
        return
    if not words:
        click.echo(f"{document['description']}\nCollection: {document['collection']}\n")
    for entry in entries:
        kind = f"{entry['subType']} {entry['type']}" if "subType" in entry else entry["type"]
        click.echo(
            f"{entry['name']} ({kind}, {entry['bytes'] / 1e6:.1f} MB)\n"
            f"  {entry['description']}\n"
            f"  Tasks:    {', '.join(entry['tasks'])}\n"
            f"  Folder:   {entry['page']}\n"
            f"  Download: {entry['url']}\n"
            f"  Credit:   {entry['attribution']} License: {entry['license']}\n"
            f"  Import:   uv run --script samples/scripts/sampleDatasets/loadDatasets.py "
            f"{entry['name']}\n"
        )


if __name__ == "__main__":
    main()
