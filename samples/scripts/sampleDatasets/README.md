# Sample datasets

A small, fixed collection of datasets for testing DIVE and demonstrating features. Unlike the
random generators elsewhere in `samples/scripts/`, these are realistic and the same every time.

| Dataset | Contents | Good for |
|---|---|---|
| `video-gym-activities` | 20 s video, 14 tracks, 9 groups | Playback, track editing, groups, timeline |
| `images-nearshore-fish` | 40 images at 5 fps, 370 boxes, VIAME CSV | Image sequences, detections, merging, image enhancement |
| `polygons-reef-fish` | 24 images, one polygon each | Polygon display and editing, segmentation |
| `multicam-seals-rgb-ir` | 9 color and thermal pairs, 279 linked seals | Multicamera, linked tracks, thermal, small objects |
| `multicam-video-bus-stop` | 20 s from three cameras | Synced playback, linking tracks |
| `large-image-harbour` | 12967x9609 GeoTIFF, 18 boxes | Tiled large images |
| `stereo-fish-synthetic` | 30 stereo pairs, calibration, 3 measured fish | Length measurement |

`datasets.json` is the manifest: tasks, license, size, checksum and download address for each
dataset. Every archive has a `CREDITS.txt` with its license, source and changes. Keep that file
with the data wherever it is copied, and credit the source wherever the footage is shown.

## Find a dataset

`findDatasets.py` matches a few words against the manifest and prints the best datasets first, with
their hosted location, credit and import command. It needs no login. With no words it lists
everything; `--json` prints the manifest entries.

## Import into a local DIVE

With the Docker Compose stack running:

```bash
uv run --script findDatasets.py stereo length measurement
uv run --script loadDatasets.py stereo-fish-synthetic
uv run --script loadDatasets.py --task multicam
```

Datasets go into a `DIVE Samples` folder in your user space, and one JSON line per dataset gives
its id, viewer address, license and attribution. The credit also appears in the Dataset Info panel.
Archives are downloaded when there is no local copy. A dataset that is already there is reused; pass
`--suffix` for a clean copy. Set `GIRDER_API_KEY`, or `GIRDER_USERNAME` and `GIRDER_PASSWORD`, to
skip the login prompt. The script refuses to import into viame.kitware.com.

## Hosting

The archives are in a [collection on viame.kitware.com](https://viame.kitware.com/girder/#collection/6b2d5cc1efc6b3d69785c9de),
one public folder per dataset, with the credits in each folder's description and metadata.

Never replace a hosted archive, because older branches check its checksum. Upload a changed dataset
as a new version and update its entry in `datasets.json`.
