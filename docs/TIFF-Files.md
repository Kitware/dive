# TIFF Files

A `.tif` / `.tiff` file can be an ordinary photo-like frame, or a tiled, georeferenced or very
large image. DIVE reads each TIFF's header (its tags, not its pixels) to tell which, then picks
how to open it:

* **Image frames** join an [image sequence](Web-Version.md#uploading-individual-files). Each
  one is shown and annotated like a `.jpg` or `.png` frame.
* **Tiled images** open in the [large-image](Large-Image-Support.md) viewer, which reads tiles
  on demand and keeps 16-bit data for [percentile stretch](UI-Image-Enhancements.md).

Both platforms read TIFFs; how they show them differs:

| | Web | Desktop |
| --- | --- | --- |
| TIFF frames in an image sequence | Converted to 8-bit PNG for display. The original TIFF stays in the dataset | Converted to PNG on import; percentile stretch reads the original |
| TIFFs mixed with `.jpg` / `.png` | Supported. Only the TIFFs are converted | Supported. Only the TIFFs are converted |
| A single tiled or georeferenced TIFF | Large image | Large image (import the file, not a folder) |

## What counts as a frame

| The TIFF is… | It is treated as |
| --- | --- |
| A plain single image, 8 bits per sample | Frame |
| A plain single image with more than 8 bits per sample (e.g. 16-bit IR), or float samples | Frame when mixed with other images (scaled to 8 bits); a tiled image when the upload is TIFF only, so the full range stays available |
| Georeferenced (GeoTIFF tags) | Tiled image |
| Has overviews (a pyramid or Cloud-Optimized GeoTIFF) | Tiled image |
| Has several pages | Tiled image |
| Larger than 8192 × 8192 pixels, or wider or taller than 16384 | Tiled image |
| Unreadable header | Tiled image |

Tiling inside the file (TIFF tiles without overviews) doesn't make a TIFF a tiled image on
its own: plenty of small, plain TIFFs are written that way.

## Web uploads

When you add files in the ==:material-file-upload: Upload== dialog, DIVE reads the header of
every TIFF you picked before the upload starts.

* An upload of plain 8-bit TIFFs only becomes an **image sequence**. Uploads with a 16-bit,
  tiled or georeferenced TIFF stay a **large-image** dataset, as before.
* An upload that mixes `.jpg` / `.png` with TIFFs becomes an **image sequence**. Its TIFFs are
  converted to PNG after the upload; the original TIFFs are kept in the dataset folder and can
  still be downloaded.
* A tiled or georeferenced TIFF can't be mixed with regular images. The row shows which file
  is the problem and why. Upload it as its own dataset, or change **TIFF handling**.

### TIFF handling

A row that has TIFFs shows a **TIFF handling** menu:

* ==Detect automatically== (the default): the rules above.
* ==Image frames==: convert every TIFF to an 8-bit PNG frame, including GeoTIFFs and 16-bit
  files. Use it when you want an image sequence regardless.
* ==Tiled images==: open every TIFF in the large-image viewer. This is the default when you
  start from ==Add Tiled Image==.

The hint under the menu says how many TIFFs will be converted.

### Zip files and bucket imports

* **Zip uploads** follow the same rules: the server reads each TIFF's header after extracting
  the archive. There is no override for zips.
* **Bucket (S3/GCS) and assetstore imports** don't read files while importing. A folder with
  any `.jpg` / `.png` becomes an image sequence and its TIFFs are converted. A TIFF-only folder
  is checked when it is first processed: DIVE reads the first, middle and last TIFF and makes
  the folder an image sequence only if all three are plain 8-bit frames.

### Converting to 8 bits

A TIFF with more than 8 bits per sample is scaled to 8 bits by the smallest power-of-two range
that holds its values, so 12-bit data stored in 16 bits uses 0–4095 rather than 0–65535 and the
frames of one camera stay comparable. Float samples are stretched between their own minimum and
maximum. Only the first page of a TIFF is used.

## Desktop imports

A desktop image-sequence folder may mix TIFFs with `.jpg` / `.png`; only the files the viewer
can't show directly are converted. A folder that mixes regular images with a tiled,
georeferenced or multi-page TIFF is rejected with the file name and the reason: import that
TIFF on its own as a large image. A TIFF-only folder imports as an image sequence, as before.

## Annotations after conversion

An annotation file uploaded with TIFFs that need converting is imported when the conversion
job finishes, so its frames exist by then. Until that job is done the dataset can't be opened.

Converting a TIFF keeps its file name and only changes the extension (`img_0001.tif` becomes
`img_0001.png`), so annotation files still line up:

* **VIAME CSV** matches images by name without the extension.
* **COCO / KWCOCO JSON** matches images by their order, sorted by `file_name`.
