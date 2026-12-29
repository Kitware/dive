# /// script
# requires-python = ">=3.10"
# dependencies = [
#     "click",
#     "girder-client",
#     "pillow",
# ]
# ///
"""Generate datasets with known track counts and MaxN for Review > Statistics. See README.md."""
from collections import defaultdict
import json
import os
from pathlib import Path
import subprocess
import sys

import click
from PIL import Image, ImageDraw

HERE = Path(__file__).resolve().parent
FPS = 5
WIDTH, HEIGHT = 640, 360
COLORS = {"rockfish": "#e4572e", "lingcod": "#29a0b1", "sea star": "#f3a712", "crab": "#a8c686"}
RARE = [
    "anemone", "basket star", "brittle star", "eelpout", "flatfish", "greenling", "hagfish",
    "kelp", "octopus", "perch", "sculpin", "skate", "sponge", "urchin",
]


def track(kind, *spans, confidence=0.9):
    """A track drawn on each (first, last) frame span and hidden between them."""
    return {"type": kind, "spans": spans, "confidence": confidence}


# A dataset has either `tracks` or `cameras`; a track's position is its ID.
DATASETS = [
    {
        "name": "reef_transect_20260603_091500",
        "frames": 200,
        # Rockfish build up to seven at once on frames 120-139; every rare type appears once.
        "tracks": [track("rockfish", (20 * i, 139 + 5 * i)) for i in range(7)]
        + [track("lingcod", (60, 90)), track("lingcod", (80, 110)), track("crab", (150, 199))]
        + [track(kind, (10 * i, 10 * i + 14)) for i, kind in enumerate(RARE)],
    },
    {
        "name": "kelp_edge_20260610_143000",
        "frames": 120,
        # The lingcod take turns in each other's gaps, so only one is ever visible.
        "tracks": [
            track("lingcod", (0, 19), (60, 79)), track("lingcod", (30, 49), (90, 109)),
            track("rockfish", (10, 40)), track("rockfish", (35, 70)),
        ],
    },
    {
        "name": "crab_pot_camera",
        "frames": 80,
        "tracks": [track("crab", (5 * i, 60 + i)) for i in range(9)],
    },
    {
        "name": "rov_dive_20260622_080000",
        "frames": 100,
        "video": True,
        "tracks": [track("sea star", (10 * i, 10 * i + 25)) for i in range(5)]
        + [track("rockfish", (30, 50))],
    },
    {
        "name": "stereo_survey_20260618_101500",
        "frames": 60,
        # Tracks 0 and 1 are in both cameras; track 2 is in the right one only.
        "cameras": {
            "left": {0: track("rockfish", (0, 30)), 1: track("lingcod", (20, 50))},
            "right": {
                0: track("rockfish", (0, 30)), 1: track("lingcod", (20, 50)),
                2: track("rockfish", (25, 40)),
            },
        },
    },
    {"name": "blue_water_20260605_120000", "frames": 30, "tracks": []},
    {
        "name": "low_confidence_detections",
        "frames": 30,
        "tracks": [track("rockfish", (0, 20), confidence=0.05)],
    },
]


def box(track_id):
    left = 10 + (track_id % 8) * 76
    top = 20 + (track_id // 8) * 80
    return [left, top, left + 50, top + 40]


def cameras_of(dataset):
    return dataset.get("cameras") or {"": dict(enumerate(dataset["tracks"]))}


def visible(item, frame):
    return any(first <= frame <= last for first, last in item["spans"])


def write_camera(dataset, tracks, media, annotations):
    media.mkdir(parents=True, exist_ok=True)
    frames = media.parent / f".{media.name}-frames" if dataset.get("video") else media
    frames.mkdir(exist_ok=True)
    for frame in range(dataset["frames"]):
        image = Image.new("RGB", (WIDTH, HEIGHT), "#12303f")
        draw = ImageDraw.Draw(image)
        draw.text((10, HEIGHT - 20), f"{dataset['name']}  frame {frame}", fill="white")
        for track_id, item in tracks.items():
            if visible(item, frame):
                bounds = box(track_id)
                draw.ellipse(bounds, fill=COLORS.get(item["type"], "#8888aa"))
                draw.text((bounds[0] + 4, bounds[1] + 14), item["type"][:8], fill="black")
        image.save(frames / f"frame_{frame:04d}.jpg", quality=80)
    if dataset.get("video"):
        subprocess.run(
            ["ffmpeg", "-y", "-loglevel", "error", "-framerate", str(FPS),
             "-i", str(frames / "frame_%04d.jpg"), "-c:v", "libx264", "-pix_fmt", "yuv420p",
             str(media / f"{dataset['name']}.mp4")],
            check=True,
        )
        for path in frames.iterdir():
            path.unlink()
        frames.rmdir()
    result = {}
    for track_id, item in tracks.items():
        features = []
        for first, last in item["spans"]:
            for frame, interpolate in ((first, True), (last, False)):
                features.append({
                    "frame": frame, "keyframe": True, "interpolate": interpolate,
                    "bounds": box(track_id),
                })
        result[str(track_id)] = {
            "id": track_id, "begin": features[0]["frame"], "end": features[-1]["frame"],
            "confidencePairs": [[item["type"], item["confidence"]]],
            "attributes": {}, "features": features, "meta": {},
        }
    annotations.write_text(json.dumps({"tracks": result, "groups": {}, "version": 2}))


def expected(dataset):
    """Count by brute force, frame by frame, independently of how DIVE does it."""
    seen, most = defaultdict(set), defaultdict(lambda: (0, 0))
    for frame in range(dataset["frames"]):
        now = defaultdict(set)
        for tracks in cameras_of(dataset).values():
            for track_id, item in tracks.items():
                if item["confidence"] >= 0.1 and visible(item, frame):
                    now[item["type"]].add(track_id)
        for kind, ids in now.items():
            seen[kind] |= ids
            if len(ids) > most[kind][0]:
                most[kind] = (len(ids), frame)
    return {
        kind: {"tracks": len(ids), "maxN": most[kind][0], "frame": most[kind][1]}
        for kind, ids in sorted(seen.items(), key=lambda row: (-len(row[1]), row[0]))
    }


def upload(api_url, username, password, folder, output):
    """Import into Girder the way the sample datasets are."""
    sys.path.insert(0, str(HERE.parent / "sampleDatasets"))
    import girder_client
    from loadDatasets import import_dataset

    client = girder_client.GirderClient(apiUrl=api_url)
    if api_key := os.environ.get("GIRDER_API_KEY"):
        client.authenticate(apiKey=api_key)
    else:
        client.authenticate(username, password, interactive=not (username and password))
    parent = client.loadOrCreateFolder(folder, client.get("user/me")["_id"], "user")
    for dataset in DATASETS:
        name = dataset["name"]
        if list(client.listFolder(parent["_id"], name=name)):
            click.echo(f"{name}: already on the server, left as it is")
            continue
        entry = {"type": "video" if dataset.get("video") else "image-sequence", "fps": FPS}
        if "cameras" in dataset:
            entry |= {"subType": "stereo", "defaultDisplay": "left", "cameras": {
                camera: {"media": camera, "annotations": f"{camera}.json"}
                for camera in dataset["cameras"]
            }}
        else:
            entry["annotations"] = "annotations.json"
        dataset_id = import_dataset(client, output / name, entry, parent["_id"], name)
        click.echo(f"{name}: {dataset_id}")


@click.command(help=__doc__)
@click.option(
    "--output", "-o", type=click.Path(path_type=Path), default=HERE / "sample",
    help="Where to write the datasets.  [default: ./sample]",
)
@click.option("--upload", "do_upload", is_flag=True, help="Also import into a local Girder.")
@click.option("--api-url", default="http://localhost:8010/api/v1", show_default=True)
@click.option("--username", envvar="GIRDER_USERNAME")
@click.option("--password", envvar="GIRDER_PASSWORD")
@click.option("--folder", default="Review Statistics", show_default=True)
def main(output, do_upload, api_url, username, password, folder):
    for dataset in DATASETS:
        root = output / dataset["name"]
        for camera, tracks in cameras_of(dataset).items():
            write_camera(
                dataset, tracks, root / (camera or "media"),
                root / f"{camera or 'annotations'}.json",
            )
    if do_upload:
        upload(api_url, username, password, folder, output)
    click.echo(f"\nWritten to {output}. Expected in Review > Statistics > By dataset:")
    for dataset in DATASETS:
        click.echo(f"\n{dataset['name']}")
        for kind, row in expected(dataset).items():
            click.echo(f"  {kind}: {row['tracks']} : {row['maxN']}  (frame {row['frame']})")


if __name__ == "__main__":
    main()
