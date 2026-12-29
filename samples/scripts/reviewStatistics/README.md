# Review statistics datasets

Seven small datasets with known track counts and MaxN, for checking **Review > Statistics > By dataset**.
The script prints the expected numbers, counted frame by frame.

| Dataset | Checks |
|---|---|
| `reef_transect_...` | Many types (chip overflow), a rockfish peak of 7 at frame 120 |
| `kelp_edge_...` | Tracks with gaps: two lingcod, Max N 1 |
| `crab_pot_camera` | No capture date, one type |
| `rov_dive_...` | Video |
| `stereo_survey_...` | Track IDs shared by two cameras count once |
| `blue_water_...`, `low_confidence_detections` | Empty: no tracks, and none above the threshold |

Needs [uv](https://docs.astral.sh/uv/) and `ffmpeg`.

```bash
uv run --script generateReviewStatistics.py            # files only, in ./sample
uv run --script generateReviewStatistics.py --upload   # and into a local web DIVE
```

`--upload` puts them in a `Review Statistics` folder in your user space. Set `GIRDER_API_KEY`, or
`GIRDER_USERNAME` and `GIRDER_PASSWORD`, to skip the login prompt.

On Desktop, import each dataset's `media` folder (the `.mp4` for the video) with its
`annotations.json`, and the stereo one as cameras `left` and `right` with `left.json` and `right.json`.
