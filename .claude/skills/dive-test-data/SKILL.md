---
name: dive-test-data
description: Load a ready-made sample dataset, or add or extend a sample-data generator in samples/scripts/, so a DIVE feature can be tested locally (multicam/stereo, many tracks, attributes, import formats, species lists). Use when a feature or PR needs specific test data.
---

# Get DIVE test data

## Use a sample dataset

Realistic, fixed datasets cover video, image sequences, polygons, multicamera, stereo and large images. Try these first:

1. From the repo root, run `uv run --script samples/scripts/sampleDatasets/findDatasets.py <words for what you're testing>`, e.g. `stereo length measurement`. It prints the best matches with location, credit and import command.
2. Run the import command it prints. It downloads the archive if needed and prints the dataset id, viewer address, license and attribution. Use `--suffix` for a clean copy if earlier testing changed it.
3. If its footage appears in a PR, put the printed attribution and license in the PR description.

Generate data only when none of these fit.

## Generate data

1. Look for an existing generator first, and extend it rather than writing a new one:
   - `samples/scripts/assetStoreImport/generateSampleData.py`: videos and image sequences with DIVE JSON, VIAME CSV or COCO annotations, plus species lists.
   - `samples/scripts/scoring/generate_dataset.py`: scoring datasets.
   - `server/scripts/generateLargeDataset.py`: large datasets for performance checks.
2. New scripts go in `samples/scripts/<feature>/`, with a `README.md` showing the exact command.
3. Script conventions (as in `generateSampleData.py` and `uploadScript.py`):
   - Make it a standalone uv script: a PEP 723 `# /// script` header that declares `requires-python` and every dependency, so `uv run --script <file>.py` works with no other setup.
   - Use `click` for the CLI. Expose the variables reviewers will want to change (counts, formats, camera count) as options, and default to something small that runs in seconds.
   - If it uploads to Girder, use `girder-client`. Take the API URL as an option (default `http://localhost:8010/api/v1`) and the API key from `GIRDER_API_KEY`; never hard-code credentials, fall back to using the interactive login prompt if no optional API key is provided.
4. Write output to a folder the user names, defaulting to `./sample` next to the script. Add that folder to `samples/.gitignore` so generated data never gets committed.
5. Run the script once and import its output (desktop import, or web upload to a named test folder) to confirm DIVE loads it.
6. Cite the command in the PR's "How to test locally" steps.
