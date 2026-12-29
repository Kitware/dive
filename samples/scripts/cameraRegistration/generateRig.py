# /// script
# requires-python = ">=3.10"
# dependencies = [
#     "click",
#     "girder-client",
#     "numpy",
#     "pillow",
# ]
# ///
"""Generate a synthetic RGB/UV/IR image rig for testing Camera Registration. See README.md.

Every camera views the same flat scene through a known homography, so a correct
registration can be checked against the generated files. The UV camera is low contrast,
frames carry capture timestamps in their names, and each camera drops different frames.
"""
from datetime import datetime, timedelta, timezone
import json
import os
from pathlib import Path
import time
from urllib.parse import urlsplit

import click
import girder_client
import numpy as np
from PIL import Image, ImageDraw, ImageFilter

HERE = Path(__file__).resolve().parent
START = datetime(2024, 4, 7, 13, 7, 57, tzinfo=timezone.utc)
REFERENCE = "rgb"
SIZES = {"rgb": (1200, 900), "uv": (800, 600), "ir": (320, 256)}
# Pixel in this camera -> pixel in the reference camera.
TO_REFERENCE = {
    "rgb": np.eye(3),
    "uv": np.array([[1.42, 0.05, 38.0], [-0.04, 1.44, 22.0], [1.5e-5, -1.0e-5, 1.0]]),
    "ir": np.array([[3.35, -0.12, 70.0], [0.10, 3.30, 25.0], [-4.0e-5, 3.0e-5, 1.0]]),
}
PAIRS = [("rgb", "uv"), ("rgb", "ir"), ("uv", "ir")]
SOURCE = "synthetic_rig"
PAN = 45
JOB_SUCCESS, JOB_ERROR, JOB_CANCELED = 3, 4, 5


def apply(matrix, point):
    x, y, w = matrix @ np.array([*point, 1.0])
    return [float(x / w), float(y / w)]


def draw_scenes(rng, width, height):
    """The same shapes in visible color and in thermal intensity."""
    visible = Image.new("RGB", (width, height), (92, 112, 98))
    thermal = Image.new("L", (width, height), 70)
    draw_visible, draw_thermal = ImageDraw.Draw(visible), ImageDraw.Draw(thermal)
    for _ in range(width * height // 6000):
        x, y = rng.integers(0, width), rng.integers(0, height)
        radius = int(rng.integers(6, 48))
        corners = int(rng.integers(3, 8))
        angles = np.sort(rng.uniform(0, 2 * np.pi, corners))
        shape = [(x + radius * np.cos(a), y + radius * np.sin(a)) for a in angles]
        draw_visible.polygon(shape, fill=tuple(int(c) for c in rng.integers(30, 235, 3)))
        draw_thermal.polygon(shape, fill=int(rng.integers(20, 240)))
    noise = rng.normal(0, 6, (height, width, 1))
    pixels = np.clip(np.asarray(visible, dtype=float) + noise, 0, 255).astype(np.uint8)
    return Image.fromarray(pixels), thermal.filter(ImageFilter.GaussianBlur(2))


def render(camera, frame, visible, thermal):
    """One camera's view: map its pixels to the reference view, then onto the panned scene."""
    pan = np.array([[1, 0, PAN * frame], [0, 1, 40], [0, 0, 1]], dtype=float)
    to_scene = pan @ TO_REFERENCE[camera]
    coefficients = (to_scene / to_scene[2, 2]).flatten()[:8].tolist()
    scene = thermal if camera == "ir" else visible
    view = scene.transform(
        SIZES[camera], Image.Transform.PERSPECTIVE, coefficients, Image.Resampling.BILINEAR
    )
    if camera == "uv":
        # Low texture on purpose: Auto Register must still use the rgb/ir pair.
        view = view.convert("L").point(lambda value: 118 + value // 16)
    return view


def image_name(camera, frame, jitter):
    offset = jitter * list(SIZES).index(camera)
    stamp = START + timedelta(seconds=frame + offset)
    return f"survey_{stamp:%Y%m%d_%H%M%S}.{stamp.microsecond // 1000:03d}_{camera}.jpg"


def observations(left, right, names, shared, noise, rng):
    """Matched points on a few shared captures, true to the known homographies plus noise."""
    to_right = np.linalg.inv(TO_REFERENCE[right]) @ TO_REFERENCE[left]
    width, height = SIZES[left]
    right_width, right_height = SIZES[right]
    result = []
    for frame in shared:
        points = []
        while len(points) < 8:
            a = [float(rng.uniform(0, width)), float(rng.uniform(0, height))]
            b = apply(to_right, a)
            if 0 <= b[0] < right_width and 0 <= b[1] < right_height:
                b = [value + float(rng.normal(0, noise)) for value in b]
                points.append([round(value, 3) for value in (*a, *b)])
        result.append(
            {
                "imageLeft": names[left][frame],
                "imageRight": names[right][frame],
                "enabled": True,
                "source": SOURCE,
                "points": points,
            }
        )
    return result


def registration_file(left, right, rows):
    left_to_right = np.linalg.inv(TO_REFERENCE[right]) @ TO_REFERENCE[left]
    right_to_left = np.linalg.inv(left_to_right)
    return {
        "type": "dive-camera-registration",
        "version": 2,
        "pairs": [
            {
                "left": left,
                "right": right,
                "observations": rows,
                "leftToRight": (left_to_right / left_to_right[2, 2]).tolist(),
                "rightToLeft": (right_to_left / right_to_left[2, 2]).tolist(),
                "transformType": "homography",
            }
        ],
    }


def generate(output, frames, drop_every, jitter, seed):
    rng = np.random.default_rng(seed)
    visible, thermal = draw_scenes(rng, SIZES[REFERENCE][0] + PAN * frames + 200, 1100)
    names = {}
    for index, camera in enumerate(SIZES):
        folder = output / "images" / camera
        folder.mkdir(parents=True)
        # Each camera loses different captures, so local frame numbers drift apart.
        kept = [f for f in range(frames) if not drop_every or f % drop_every != index + 1]
        names[camera] = {frame: image_name(camera, frame, jitter) for frame in kept}
        for frame, name in names[camera].items():
            render(camera, frame, visible, thermal).save(folder / name, quality=88)
    shared = sorted(set.intersection(*(set(kept) for kept in names.values())))
    picks = shared[:: max(1, len(shared) // 4)][:4]
    folder = output / "registration"
    folder.mkdir()
    bodies = []
    for left, right in PAIRS:
        body = registration_file(left, right, observations(left, right, names, picks, 0.4, rng))
        (folder / f"{right}_to_{left}_registration.json").write_text(json.dumps(body, indent=2))
        bodies.append(body)
    return names, shared, bodies


def saved_registration(bodies):
    """The registration files in the shape DIVE stores with a dataset."""
    homographies, correspondences, types, point_id = {}, {}, {}, 0
    for body in bodies:
        for pair in body["pairs"]:
            key = f"{pair['left']}::{pair['right']}"
            homographies[key] = {"AtoB": pair["leftToRight"], "BtoA": pair["rightToLeft"]}
            types[key] = pair["transformType"]
            correspondences[key] = []
            for row in pair["observations"]:
                points = []
                for ax, ay, bx, by in row["points"]:
                    point_id += 1
                    points.append({"id": point_id, "a": [ax, ay], "b": [bx, by]})
                correspondences[key].append(
                    {
                        "frame": None,
                        "imageA": row["imageLeft"],
                        "imageB": row["imageRight"],
                        "enabled": row["enabled"],
                        "source": row["source"],
                        "points": points,
                    }
                )
    return {
        "cameraHomographies": homographies,
        "cameraCorrespondences": correspondences,
        "cameraTransformTypes": types,
        "cameraRegistrationSource": None,
    }


def wait_for_jobs(client, job_ids, timeout=300):
    deadline = time.monotonic() + timeout
    for job_id in job_ids:
        while (status := client.get(f"job/{job_id}")["status"]) != JOB_SUCCESS:
            if status in (JOB_ERROR, JOB_CANCELED):
                raise click.ClickException(f"Job {job_id} did not succeed (status {status})")
            if time.monotonic() > deadline:
                raise click.ClickException(f"Job {job_id} did not finish in time")
            time.sleep(1)


def upload(client, output, parent_id, name, registration):
    if next(client.listFolder(parent_id, name=name), None):
        raise click.ClickException(f"'{name}' already exists; choose another --name")
    folder = client.createFolder(parent_id, name)
    cameras, jobs = {}, []
    for camera in SIZES:
        metadata = {"type": "image-sequence", "fps": 1}
        child = client.createFolder(folder["_id"], camera, metadata=metadata)
        for path in sorted((output / "images" / camera).iterdir()):
            client.uploadFileToFolder(child["_id"], str(path))
        jobs += client.post(f"dive_rpc/postprocess/{child['_id']}").get("job_ids", [])
        cameras[camera] = {"folderId": child["_id"], "type": "image-sequence"}
    request = {
        "name": name,
        "fps": 1,
        "type": "image-sequence",
        "subType": "multicam",
        "defaultDisplay": REFERENCE,
        "cameras": cameras,
        "cameraOrder": list(SIZES),
        "waitJobIds": jobs,
    }
    if registration:
        request["registration"] = registration
    job = client.post(
        "dive_dataset/multicam_finalize",
        parameters={"parentFolderId": folder["_id"]},
        json=request,
    )
    wait_for_jobs(client, [job["_id"]])
    return folder["_id"]


@click.command(help=__doc__)
@click.option(
    "--output",
    "-o",
    type=click.Path(path_type=Path),
    default=HERE / "sample",
    show_default="./sample next to the script",
)
@click.option("--frames", "-n", default=40, show_default=True, type=click.IntRange(4))
@click.option("--drop-every", default=10, show_default=True, type=click.IntRange(0),
              help="Each camera drops one capture in this many; 0 keeps them all.")
@click.option("--jitter", default=0.0, show_default=True, type=click.FloatRange(0),
              help="Seconds between consecutive cameras' timestamps for one capture.")
@click.option("--seed", default=42, show_default=True)
@click.option("--upload", "do_upload", is_flag=True, help="Also import into a DIVE server.")
@click.option("--registered", is_flag=True, help="Upload with all three pairs registered.")
@click.option("--api-url", default="http://localhost:8010/api/v1", show_default=True)
@click.option("--username", envvar="GIRDER_USERNAME")
@click.option("--password", envvar="GIRDER_PASSWORD")
@click.option("--folder", default="Camera Registration Tests", show_default=True)
@click.option("--name", default="survey-rgb-uv-ir", show_default=True)
def main(output, frames, drop_every, jitter, seed, do_upload, registered, api_url, username,
         password, folder, name):
    if output.exists() and any(output.iterdir()):
        raise click.ClickException(f"{output} is not empty; choose another --output")
    names, shared, bodies = generate(output, frames, drop_every, jitter, seed)
    counts = ", ".join(f"{camera}: {len(kept)}" for camera, kept in names.items())
    click.echo(f"Wrote {output} ({counts}; {len(shared)} captures on every camera)")
    if not do_upload:
        return
    server = urlsplit(api_url)
    if (server.hostname or "").endswith("viame.kitware.com"):
        raise click.ClickException("Upload to a development server, not production.")
    client = girder_client.GirderClient(apiUrl=api_url)
    if api_key := os.environ.get("GIRDER_API_KEY"):
        client.authenticate(apiKey=api_key)
    else:
        client.authenticate(username, password, interactive=not (username and password))
    parent = client.loadOrCreateFolder(folder, client.get("user/me")["_id"], "user")
    registration = saved_registration(bodies) if registered else None
    dataset_id = upload(client, output, parent["_id"], name, registration)
    click.echo(f"{name}: {server.scheme}://{server.netloc}/#/viewer/{dataset_id}")


if __name__ == "__main__":
    main()
