# Multicamera and Stereo Data

DIVE supports **multicamera** and **stereo** datasets on both the [web version](Web-Version.md) and [DIVE Desktop](Dive-Desktop.md). A multicam dataset groups two or three synchronized camera views under one parent dataset. Stereo datasets are a special two-camera case that also require a calibration file (`.npz`, `.json`, `.cam`, `.yml`, or `.zip`). For measuring lengths on a stereo dataset, see [Stereo Length Measurement](Stereo-Measurement.md).

| Capability | Web | Desktop |
|------------|-----|---------|
| Import stereo (2 cameras + calibration) | ✔️ | ✔️ |
| Import multicam (2 or 3 cameras) | ✔️ | ✔️ |
| Batch multicam import (collect folders) | ✔️ | ✔️ |
| Timestamp-aligned multicam playback | ✔️ | ✔️ |
| View and annotate across cameras | ✔️ | ✔️ |
| MultiCamera Tools (link/unlink tracks) | ✔️ | ✔️ |
| [Camera Registration](Camera-Registration.md) and Aligned View | ✔️ | ✔️ |
| Run stereo / multicam VIAME pipelines | ✔️ | ✔️ |
| Run single-camera pipelines on one view | ✔️ | ✔️ |
| Glob / keyword pattern import | ❌ | ✔️ |
| Stitched stereo import | ✔️ (split on upload) | ✔️ (read in place) |
| Export full multicam dataset as one `.zip` | ✔️ | ✔️ |
| Interactive stereo (auto-warp, length recompute) | ✔️ (runs in the browser) | ✔️ |
| Interactive point-click segmentation | ❌ | ✔️ |

See [Loading MultiCamera data](#loading-multicamera-data) below for platform-specific import steps. The rest of this page describes behavior that is shared between web and desktop.

## Loading MultiCamera data

### Web version

Multicam import is available from the standard upload dialog on [viame.kitware.com](https://viame.kitware.com) or any self-hosted DIVE web deployment.

1. Open the DIVE Homepage and navigate to the ==:material-database: Data== tab.
2. Open your ==:material-folder: Public== or ==:material-folder-lock: Private== folder (or create a new folder).
3. Click ==:material-file-upload: Upload== in the toolbar.
4. Click the ==:material-chevron-down:== dropdown on either ==Add Image Sequence== or ==Add Video==.
5. Choose one of:
    * ==:material-binoculars: Stereoscopic== — exactly 2 cameras and a calibration file.
    * ==:material-camera-burst: MultiCam== — 2 or 3 cameras; no calibration file required.
    * ==:material-folder-multiple-image: MultiCam Batch== — import many multicam datasets at once from a folder of **collect** subfolders (image sequences only). See [Batch multicam import](#batch-multicam-import).
6. In the import dialog, assign a source folder or video file to each camera. All cameras must use the same media type (all image sequences or all videos). By default, every camera must have the same number of frames (or matching video duration). For **image-sequence** imports with capture timestamps in filenames, enable **Infer frame index from filename** to allow unequal per-camera counts — see [Infer frame index from filename](#infer-frame-index-from-filename).
7. Optionally attach a per-camera annotation file during import.
8. Optionally attach a **Metadata File** (`.json`, `.txt`, or `.csv`) — for example a flight log used by registration pipelines. This is **not** stereo-only and is independent of the calibration file; matching CSV/TXT rows are also shown as [Frame Metadata](Frame-Metadata.md) for image-sequence and video cameras. See [Metadata File vs Configuration File](Pipeline-Import-Export.md#metadata-file-vs-configuration-file).
9. After selecting each camera source, check the suggested dataset name (for example, `left_right` for two web folders). You can edit it before importing. Choose the default display camera, and click ==Begin Import==.
10. On Desktop, ==Begin Import== opens the import dialog, whose advanced options hold the
    Configuration File, [Species List](DataFormats.md#kwcoco-species-list), and Metadata File
    fields. A file named to end in `species.json`, `.species.txt`, or `.species.csv` in the folder the cameras share (or beside
    one camera) is pre-filled there; a species list is stored on the dataset, so every camera
    shares the declared types.
11. When file upload finishes, the upload dialog closes and you return to the data browser. A server job waits for camera postprocess (transcode, stitched split, image conversion) then links the multicam parent. The folder shows a **Processing** state until that job finishes; then **Launch Annotator** appears. Inside the dataset folder, click **Launch Annotator (all cameras)** in the folder actions to open the views together. The button on each camera row opens that camera alone.

    ![Folder actions for a stereo dataset](images/MultiCam/LaunchAllCameras.png){ width=270px }

!!! note

    **Web limitations:** glob/keyword pattern import (desktop's advanced folder layout options) is not supported on web yet. You can export the full multicam dataset from the dataset browser download menu, or export annotations for the currently selected camera from the viewer (see [Import/Export](#importexport) below).

For general web upload concepts (permissions, transcoding, zip import), see [Uploading data](Web-Version.md#uploading-data).

### DIVE Desktop

[DIVE Desktop](Dive-Desktop.md) documents supported dataset types under **Supported Dataset Types**. From the home screen, click ==Open Image Sequence :material-folder-open:== or ==Open Video :material-file-video:==, then use the ==:material-chevron-down:== dropdown:

* ==:material-binoculars: Stereo== — choose 2 videos or 2 image sequences and a calibration file.
* ==:material-camera-burst: Multi-Cam== — name each camera and pick its source media.
* ==:material-folder-multiple-image: MultiCam Batch== — import many multicam datasets from a folder of collect subfolders (image sequences only). See [Batch multicam import](#batch-multicam-import).

Desktop additionally supports ==:material-view-list-outline: Image List== and glob-based folder filtering for single-camera imports, and glob/keyword layout options for multicam import.

You can also open stereo and multicam datasets from the command line with repeated `--camera` flags (and optional per-camera `--annotations`, `--calibration`, and `--metadata`). See [Launching from the command line](Dive-Desktop.md#launching-from-the-command-line).

!!! info

    Stereoscopic data **requires** a calibration file. Generic multicamera data does **not**. An optional **Metadata File** (pipeline sidecar) can be attached on stereo, multicam, or single-camera imports; it is not a substitute for stereo calibration.

### Batch multicam import

Use **MultiCam Batch** when you have many synchronized multicam **collects** on disk that share the same camera layout — for example repeated survey passes where each pass is one collect folder with the same camera subfolders (`EO/`, `IR/`, `UV/`, and so on).

**Folder layout:**

```
survey/                 ← choose this root folder
  collect_001/          ← one multicam dataset
    EO/
      frame001.jpg
      frame002.jpg
    IR/
      frame001.jpg
      frame002.jpg
  collect_002/
    EO/
    IR/
```

Each immediate child of the root is a **collect** folder. Inside every collect, the same **2 or 3 camera subfolders** must appear, each holding that camera's image frames for that collect.

**Requirements:**

* **Image sequences only** — not video or stereo.
* **2 or 3 cameras** shared across all collects (same subfolder names in every collect).
* **Camera folder names** must use letters, numbers, and underscores only (no spaces).
* **Frame counts** should match across cameras within a collect; mismatches are flagged as warnings in the review table.
* Supported image formats match standard DIVE image-sequence import (PNG, JPEG, TIFF, and others).

**Workflow (Web and Desktop):**

1. Open ==Add Image Sequence== and choose ==MultiCam Batch== from the ==:material-chevron-down:== dropdown.
2. Select the **root folder** whose subfolders are collects.
3. Review the scan summary: detected cameras, per-collect frame counts, and any blocking issues.
4. Edit the **dataset name** for each collect you plan to import (defaults to the collect folder name).
5. Select which valid collects to import, then start the batch. DIVE creates **one multicam parent dataset per collect**.
6. If one collect fails, the batch **continues** with the remaining selected collects.

On **Web**, the folder picker uploads all files under the chosen root; scanning uses browser paths to group images by collect and camera. On **Desktop**, scanning reads the folder tree locally before import begins.

For a single multicam dataset from one parent folder (one collect, camera subfolders only), use ==MultiCam== with the **parent-folder** import mode instead of MultiCam Batch.

### Stitched stereo

Stitched stereo media holds both cameras in every frame: the left camera in the left half and the right camera in the right half, side by side. Choose ==Stereo== from the import menu, then ==Stitched== as the way to choose each camera, and pick the single folder, image list, or video. The dataset opens as an ordinary stereo dataset with `left` and `right` cameras; annotations are in each camera's own half-frame pixel coordinates. A frame with an odd width drops its middle column so both cameras have the same size.

* **DIVE Desktop** does **not** run an ingestion pipeline that writes separate left/right files. Import records one shared source path on both cameras and marks each with `stitchedSide` (`left` or `right`). The side-by-side file on disk is unchanged.
* **DIVE Web** uploads the full stitched media into **each** camera folder, then a **background worker job** (`split_stitched_media`) crops that folder to the camera's half and replaces the uploaded items. Postprocess skips the usual transcode jobs for that folder because the split job transcodes as it crops. After the job finishes, the dataset is ordinary stereo (per-camera files only); nothing is cropped live in the browser.

!!! note "Where each half is produced (desktop vs web)"

    | Stage | DIVE Desktop | DIVE Web |
    |-------|--------------|----------|
    | **After import** | One native file (or folder) referenced by both `left` and `right` | One half-width file (or sequence) per camera folder |
    | **Annotator** | Crops the shared media in the viewer (geojs quad `crop`) | Uses the stored half-frame media as-is |
    | **Review chips** | Crops when decoding frames (same geometry as the annotator) | Uses stored half-frame media as-is |
    | **VIAME pipelines / search** | Same paths as import; DIVE sets `crop_left` / `crop_right` on VIAME's image-list and video readers so VIAME reads one half per input | Same as any other stereo dataset (already split on the server) |
    | **Interactive tools** (desktop only) | Same shared paths; VIAME loads the requested half | N/A |

    On desktop, cropping is **on demand** at display or read time, not by copying or re-encoding at import. That requires a VIAME build whose readers support the crop options DIVE enables for stitched inputs.

### Flat multi-modality view folders

Both multicam import modes automatically recognize **flat view folders**: a single folder holding the images for up to three modalities side by side, distinguished by a filename suffix (`_rgb`, `_ir`, `_uv`), plus optional sidecar metadata files. Aerial survey systems commonly write each view (swathe) this way, using folder names like `left_view/`, `center_view/`, `right_view/` or `PORT/`, `CENT/`, `STBD/`:

```
fl09/                    ← choose this root folder for MultiCam Batch
  center_view/           ← or choose one view folder for parent-folder import
    fl09_..._20240612_204107.625730_rgb.jpg
    fl09_..._20240612_204107.625730_ir.tif
    fl09_..._20240612_204107.625730_uv.jpg
    metadata.json
  left_view/
  right_view/
```

A folder is treated as a flat view folder when it has no camera subfolders and every image carries a modality suffix (`_rgb`, `_ir`, `_uv`) plus a filename timestamp. DIVE then creates **one dataset per view folder** with **one camera per modality present** (`rgb`, `ir`, `uv`), selecting each camera's images by suffix. Sidecar files such as `metadata.json` are ignored.

* In **MultiCam Batch**, select the folder containing the view folders (e.g. `fl09/`); each view folder becomes a collect. Dataset names default to `<parent>_<view>` (e.g. `fl09_center_view`). A view folder with only one modality imports as a single-camera dataset with a warning.
* In the single **MultiCam** parent-folder mode, select one view folder directly. When the folder has a recognized view name (`center_view`, `CENT`, `PORT`, …), the dataset name is prefixed with the parent folder. **Infer frame index from filename** is enabled automatically, since modalities may legitimately drop frames independently and are aligned by capture timestamp.

### Infer frame index from filename

At the bottom of the multicam import dialog (image sequences only), **Infer frame index from filename** relaxes the equal-frame-count requirement when filenames encode capture time. Enable it for datasets where cameras may have different numbers of frames — for example when one camera dropped occasional shots but each surviving frame still carries a parseable timestamp.

When enabled, DIVE skips the import-time check that every camera has the same image count. During playback, frames are aligned by those filename timestamps rather than by positional index (see [Aligned playback and timestamps](#aligned-playback-and-timestamps)).

Example filename (datestamp convention):

```
test_seattle_2020_fl09_C_20200830_020814.141365_rgb.jpg
```

This option is available on both Web and Desktop for ==MultiCam== imports. It does not apply to video or stereo imports.

### Aligned playback and timestamps

On multicam **image-sequence** datasets, DIVE can synchronize playback across cameras using capture timestamps parsed from each frame's filename. When alignment is active, scrubbing and playback use a single **global timeline** whose slots group frames that share the same capture instant across cameras.

**When alignment activates:**

* The dataset has **two or three** cameras.
* **Every** frame on **every** camera has a parseable timestamp in its filename.

If any frame on any camera lacks a timestamp, DIVE falls back to **positional alignment** — each camera advances by its own local frame index, as in earlier DIVE versions.

**Supported filename conventions** (first match wins):

| Pattern | Example |
|---------|---------|
| Datestamp `YYYYMMDD[_-]HHMMSS` with optional fractional seconds | `fl02_C_20240407_130757.206341_ir.tif` |
| Epoch milliseconds (13 digits) | `img_1719843225123.tif` |
| Epoch seconds (10 digits) | `img_1719843225.tif` |

Timestamps are parsed automatically when media loads; no import setting is required beyond having recognizable filenames (and, if counts differ, enabling **Infer frame index from filename** at import time).

**What you see in the viewer:**

* The timeline **frame counter** reflects the global aligned slot index, not an individual camera's local index.
* When the current slot has no frame for a camera, that camera's pane **blanks** and its annotation overlay clears until you scrub to a slot where that camera has data.
* Red bands on the [timeline scrubber](UI-Timeline.md#multicam-gap-indicators) mark slots where at least one camera is missing a frame.

Identical capture timestamps on every camera (common in synchronized rigs) are grouped into the same slot. If one camera has extra frames at the same timestamp, the surplus frames spill into later slots rather than overwriting the first match.

## Data/Track Organization

Data is loaded amongst multiple folders to create a multicamera dataset. In these cases trackIds will be linked if they are the same across the cameras. Selection of a trackId that exists across multiple cameras will be linked together in the [Track List](UI-Track-List.md).

> **Example:** If Camera 1 and Camera 2 both have annotation files with TrackId 1 they will be automatically linked together and selecting one will select them in both cameras.

### Different types on each camera

A track has one type, but imported annotations can give the same track ID a different type or confidence on each camera. DIVE then shows a **Divergent Track Classifications** warning when the dataset opens, listing what each camera holds. The track list shows the type from the first camera listed, and the labels on each image show that camera's own type.

![Divergent Track Classifications warning](images/MultiCam/DivergentClassifications.png)

To reconcile a track, select it and set a different type in the track list, which writes that type to every camera. To keep the type already in the track list, set another type first, then set it back.

## Camera Selection

Editing and interacting with a camera requires that you select the camera first. There is a dropdown in the upper right of the screen which contains the name of the currently selected camera. Also the currently selected camera will contain a dashed light blue outline. Left or right clicking within a camera will cause that camera to be selected.

## Creating Tracks/Detections

Track creation for a single camera works much in the same way it does for single camera datasets. Using the New Track button or ++n++ key to create a new track and draw. To quickly create a track on another camera and have it link to the current cameras can be done using the "MultiCamera Tools" or by selecting the desired base track and right clicking on the new camera to add the track. This will put the annotation tool into creation mode for the current TrackId on a new camera. Alternatively the MultiCamera Tools panel can simplify this by clicking on the Edit button.

You can also start a new linked detection from **any camera view** without first switching cameras manually — DIVE keeps the multicam track link intact as you draw.

### Cross-camera selection and editing

Selecting a track that exists on multiple cameras selects it on **all** camera views at once. A single click on a linked detection in any camera enters edit mode for that track across the dataset.

![Cross-camera edit](images/MultiCam/CrossCameraEdit.png)

## MultiCamera Tools

Next to the dropdown for the camera selection is a camera settings icon. Clicking on that will open the context menu. Within this menu is a dropdown menu entry for MultiCam Tools. These tools provide a quick view of the selected track across all cameras.
When a track is selected it will easily show the existing detections and tracks across multiple cameras.

![MultiCam Tools](images/MultiCam/MultiCamTools.png){ width=260px align=right }

* **Editing** — Clicking on the ==:material-pencil-box-outline:== or ==:material-shape-square-plus:== edit button for any camera will select that camera and edit an existing track or allow for the creation of a new track which is linked to existing tracks.
* **Deleting (Detection/Track)** — ==:material-delete:== deleting the detection will leave the track for the camera (if it exists on multiple frames) or will remove only the detection for the current frame. If it is the only detection left on that camera a prompt will ask if you want to delete the track. If you delete the track it will remove all detections associated with that TrackId across all of the frames.
* **Unlinking** — ==:material-link-variant-minus:== will split off the track for the camera into a new trackId.
* **Linking** — ==:material-link-variant-plus:== will select the new camera and place it into Linking Mode. This requires selecting a track that is only on that camera to link to the currently selected track. Attempting to link a track that exists across multiple cameras will prompt to split off the track before linking. To exit linking mode use the ++escape++ key.

## Import/Export

Importing and exporting of data works similarly to a single dataset except that it occurs on the currently selected camera. Selecting the "Starboard" camera and clicking export will only export the annotations for the "Starboard" camera. Before importing annotations, check the camera named in the Import menu. Other cameras keep their existing annotations unless you select **Copy to other cameras**. Reopen the menu to see the last file imported into that camera and annotation set. Web checks the 50 most recent revisions. Desktop remembers imports during the current viewer session.

On web, a full dataset export zip (from **Download → Everything**) can be re-imported with the standard zip upload flow; DIVE detects `multiCam.json` and restores each camera folder before finalizing the multicam parent dataset.

On web, use the data browser **Download** menu on a multicam parent dataset:

- **VIAME CSV**, **DIVE JSON**, and **COCO JSON** each download a zip with that format for every camera (plus `multiCam.json` at the dataset root).
- **Everything** downloads all camera media, all camera annotations, calibration (stereo), and metadata in one zip.

Per-camera export from the viewer still exports only the active camera.

## Running Pipelines

### Single Camera Pipelines

Single camera pipelines can be used by selecting the camera and then running the pipeline from the pipeline menu.

When other cameras already have detections, DIVE prompts before launch:

- **No** / **Continue** (separate) — remaps new TrackIds above every ID on the other cameras so IDs do not collide.
- **Yes** (associate) — only offered for calibrated stereo with interactive stereo features enabled. Runs VIAME association and **replaces annotations on both cameras** with the paired result. Pairing works the way VIAME's stereo track-and-measure pipelines pair cameras: by head/tail keypoints where both cameras have them, and by box position against the stereo geometry otherwise; a track's classes are kept as its own camera's pipeline produced them.

When association is unavailable (plain multicam, missing calibration, or stereo features off), the dialog explains why and only offers separate-ID remapping.

### MultiCamera/Stereo Pipelines

There are specific pipelines that can be used on multi-camera or stereo datasets. These pipelines are related to the type of dataset (multicamera vs stereo) and the number of cameras that exist. On web, run these from the ==Run Pipeline== menu in the viewer; the menu filters available pipelines based on dataset type and camera count.

| Pipeline | Category | Type | Cameras | Description |
| -------- | -------- | ---- | ------- | ----------- |
| <pre>measure current annots …</pre> | stereo | stereoscopic | 2 | Compute lengths from annotations you have already drawn. |
| <pre>detect and measure …</pre>, <pre>track and measure …</pre> | stereo | stereoscopic | 2 | Detect (and optionally track) fish on both cameras, then compute their lengths. |
| <pre>X-cam</pre> | X-cam | multicamera | 2 or 3 | Multiple pipelines that can act on either 2 or 3 camera datasets. |

Which stereo pipelines are listed depends on the VIAME add-ons installed. [Stereo Length Measurement](Stereo-Measurement.md#measurement-pipelines) describes what each one needs as input and what it produces.

## Track 3D Viewer

When a stereo dataset's detections carry 3D positions, in the numeric detection attributes `stereo3d_x`, `stereo3d_y` and `stereo3d_z` (from an imported annotation file, for example) or in the `midpoint_x/y/z` that stereo measurement writes, the ==:material-axis-arrow: 3D== button opens the [Track 3D Viewer](UI-Track-3D-Viewer.md), which plots each track's path in 3D above the camera panes, with the stereo rig drawn from the dataset's calibration.

## Interactive Stereo (Desktop)

[DIVE Desktop](Dive-Desktop.md) provides **interactive stereo** tools for real-time annotation assistance on calibrated stereo datasets. These are separate from the batch VIAME pipelines above — they run inside the annotator while you work. DIVE Web offers the same settings on stereo datasets, with the matching done in the browser instead of by a local VIAME service.

Open the ==:material-cog:== creation settings menu in the [Track List](UI-Track-List.md) (or bottom panel) and scroll to **Stereo Settings**:

![Stereo settings](images/CreationMode/StereoSettings.png)

| Setting | What it does |
|---------|--------------|
| **Update lengths when modified** | Recomputes stereo length measurements when you edit a head/tail line on a detection linked across both cameras. |
| **Auto-compute location on other camera** | Warps a new annotation drawn on one camera to the other camera when no detection exists there yet. With **Synchronize camera controls** also on, panning or zooming one camera recentres the other on the same object: the point at the centre of the moved view is matched on the other camera with the loaded stereo method, and the other view is recentred there once the motion settles. Where no match is found the views keep moving together as before. |

Enabling either option loads the interactive stereo service (shared with [interactive segmentation](Interactive-Annotation.md)). Warped head/tail lines become normal editable line annotations; manual edits are preserved and not overwritten by later auto-warping.

On stereo datasets, [interactive segmentation](Interactive-Annotation.md#interactive-segmentation) can also warp confirmed polygon masks to the paired camera when auto-compute is enabled. With [auto-populate](Interactive-Annotation.md#auto-populate-from-a-new-box-or-line) enabled, the stereo-mapped copy of a new box or line receives the same mask and/or head/tail pass after the transfer succeeds.

Full details: [Interactive Annotation](Interactive-Annotation.md).
