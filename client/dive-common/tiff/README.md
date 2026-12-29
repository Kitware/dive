# TIFF classification

Decides whether a TIFF is a plain image frame or needs the tiled (large-image) viewer, from
its header tags only. Used by the web Upload dialog and the desktop importer.

| File | Role |
| --- | --- |
| `tiffKind.ts` | `classifyTiffBlob` (browser), `classifyTiffPath` (Node), and `decideTiffBatch`, the batch rule |
| `tiffUploadArgs.ts` | Browser upload: reads every picked TIFF (cached per `File`) for `dive_dataset/validate_files`, and the **TIFF handling** options |

The server twin is `server/dive_utils/tiff_kind.py`. `validate_files` (web upload and zip
import) and the S3-import tiling job use it. **Keep the two in step**: both are tested against
the fixtures in `testutils/tiff` (`expected.json`), regenerated with
`uv run testutils/tiff/generate_fixtures.py`.

## Kinds

| Kind | Means |
| --- | --- |
| `frame` | Plain single image, 8 bits per sample |
| `deep-frame` | Plain single image with more than 8 bits per sample, or float |
| `tiled` | Georeferenced, has overviews (reduced-resolution IFDs or SubIFDs), multi-page, larger than 8192² px or 16384 px a side, or unreadable |

## Batch rule (`decideTiffBatch` / `decide_tiff_batch`)

- `frames` override: every TIFF is a frame. `tiled` override: every TIFF is a large image.
- `auto` with regular images (png/jpg/...): `frame` and `deep-frame` TIFFs join the sequence and
  `tiled` ones are conflicts (the upload is rejected with the reason). TIFFs nobody inspected
  are taken to be frames.
- `auto`, TIFFs only: an image sequence only if every TIFF is an inspected `frame`; otherwise
  all of them stay large images, which keeps 16-bit data for percentile stretch.

User docs: `docs/TIFF-Files.md`.
