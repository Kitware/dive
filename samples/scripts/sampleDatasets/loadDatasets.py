# /// script
# requires-python = ">=3.10"
# dependencies = [
#     "click",
#     "girder-client",
# ]
# ///
"""Import DIVE sample datasets into a development DIVE server. See README.md.

NAMES are datasets from datasets.json; with none given, every dataset is imported. Prints one
JSON line per dataset with its id and viewer address. Use findDatasets.py to choose one.
"""
import hashlib
import json
import os
from pathlib import Path
import time
import urllib.request
from urllib.parse import urlsplit
import zipfile

import click
import girder_client

HERE = Path(__file__).resolve().parent
MANIFEST = HERE / "datasets.json"
JOB_TIMEOUT_SECONDS = 300
JOB_SUCCESS, JOB_ERROR, JOB_CANCELED = 3, 4, 5


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def obtain(entry, cache):
    """Return the unpacked dataset folder, downloading the archive when it isn't cached."""
    archive = cache / entry["file"]
    if not archive.exists() or digest(archive) != entry["sha256"]:
        cache.mkdir(parents=True, exist_ok=True)
        partial = archive.with_name(archive.name + ".part")
        click.echo(f"Downloading {entry['file']} ({entry['bytes'] / 1e6:.1f} MB)", err=True)
        with urllib.request.urlopen(entry["url"], timeout=300) as response:
            with open(partial, "wb") as out:
                while chunk := response.read(1 << 20):
                    out.write(chunk)
        if digest(partial) != entry["sha256"]:
            raise click.ClickException(f"{entry['url']} does not match its checksum")
        partial.replace(archive)
    unpacked = cache / "unpacked" / entry["sha256"][:12]
    if not (unpacked / entry["name"] / "dataset.json").exists():
        with zipfile.ZipFile(archive) as source:
            source.extractall(unpacked)
    return unpacked / entry["name"]


def wait_for_jobs(client, job_ids):
    deadline = time.monotonic() + JOB_TIMEOUT_SECONDS
    for job_id in job_ids:
        while (status := client.get(f"job/{job_id}")["status"]) != JOB_SUCCESS:
            if status in (JOB_ERROR, JOB_CANCELED):
                raise click.ClickException(f"Job {job_id} did not succeed (status {status})")
            if time.monotonic() > deadline:
                raise click.ClickException(f"Job {job_id} did not finish in time")
            time.sleep(1)


def upload(client, folder, media, annotations):
    """Upload one camera or single-camera dataset, and return its processing jobs."""
    for path in [*sorted(media.iterdir()), annotations]:
        client.uploadFileToFolder(folder["_id"], str(path))
    result = client.post(f"dive_rpc/postprocess/{folder['_id']}")
    return result.get("job_ids", [])


def import_dataset(client, root, entry, parent_id, name):
    metadata = {"type": entry["type"], "fps": entry["fps"]}
    if "cameras" not in entry:
        folder = client.createFolder(parent_id, name, metadata=metadata)
        wait_for_jobs(
            client, upload(client, folder, root / "media", root / entry["annotations"])
        )
        return folder["_id"]

    folder = client.createFolder(parent_id, name)
    cameras, jobs = {}, []
    for camera, files in entry["cameras"].items():
        child = client.createFolder(folder["_id"], camera, metadata=metadata)
        jobs += upload(client, child, root / files["media"], root / files["annotations"])
        cameras[camera] = {"folderId": child["_id"], "type": entry["type"]}
    request = {
        "name": name,
        "fps": entry["fps"],
        "type": entry["type"],
        "subType": entry["subType"],
        "defaultDisplay": entry["defaultDisplay"],
        "cameras": cameras,
        "cameraOrder": list(cameras),
        "waitJobIds": jobs,
    }
    if "calibration" in entry:
        calibration = client.uploadFileToFolder(folder["_id"], str(root / entry["calibration"]))
        request["calibrationFileId"] = calibration["itemId"]
    job = client.post(
        "dive_dataset/multicam_finalize",
        parameters={"parentFolderId": folder["_id"]},
        json=request,
    )
    wait_for_jobs(client, [job["_id"]])
    return folder["_id"]


@click.command(help=__doc__)
@click.argument("names", nargs=-1)
@click.option("--task", help="Only datasets tagged with this task, e.g. stereo.")
@click.option("--api-url", default="http://localhost:8010/api/v1", show_default=True)
@click.option("--username", envvar="GIRDER_USERNAME")
@click.option("--password", envvar="GIRDER_PASSWORD")
@click.option("--folder", default="DIVE Samples", show_default=True)
@click.option("--suffix", default="", help="Added to dataset names, to import a clean copy.")
@click.option(
    "--cache", type=click.Path(path_type=Path), default=HERE / "sample", show_default=False
)
def main(names, task, api_url, username, password, folder, suffix, cache):
    entries = json.loads(MANIFEST.read_text())["datasets"]
    unknown = set(names) - {e["name"] for e in entries}
    if unknown:
        raise click.ClickException(f"Unknown dataset: {', '.join(sorted(unknown))}")
    entries = [
        e for e in entries if (not names or e["name"] in names) and (not task or task in e["tasks"])
    ]
    server = urlsplit(api_url)
    if (server.hostname or "").endswith("viame.kitware.com"):
        raise click.ClickException("Import samples into a development server, not production.")

    client = girder_client.GirderClient(apiUrl=api_url)
    if api_key := os.environ.get("GIRDER_API_KEY"):
        client.authenticate(apiKey=api_key)
    else:
        client.authenticate(username, password, interactive=not (username and password))
    parent = client.loadOrCreateFolder(folder, client.get("user/me")["_id"], "user")
    for entry in entries:
        name = entry["name"] + suffix
        existing = list(client.listFolder(parent["_id"], name=name))
        if existing:
            dataset_id = existing[0]["_id"]
        else:
            dataset_id = import_dataset(client, obtain(entry, cache), entry, parent["_id"], name)
            # Shown in DIVE's Dataset Info panel and carried into its exports.
            info = {key: entry[key] for key in ("description", "attribution", "license")}
            client.addMetadataToFolder(dataset_id, {"datasetInfo": info})
        if not client.getFolder(dataset_id).get("meta", {}).get("annotate"):
            raise click.ClickException(f"{name} ({dataset_id}) was imported but is not ready")
        viewer = f"{server.scheme}://{server.netloc}/#/viewer/{dataset_id}"
        result = {"name": name, "id": dataset_id, "viewer": viewer, "new": not existing}
        credit = {"license": entry["license"], "attribution": entry["attribution"]}
        click.echo(json.dumps({**result, **credit}))


if __name__ == "__main__":
    main()
