# Stereo Length Measurement

On a calibrated [stereo dataset](Multicamera-data.md), DIVE can turn a head-to-tail line drawn on the left and right camera views into a length. This page describes three ways of getting there, from fully manual to fully automatic, and what each measurement pipeline needs as input.

| Workflow | You draw | DIVE or VIAME does |
|----------|----------|--------------------|
| [Manual](#manual-measurement) | A head/tail line on both cameras | Computes the length from the two lines |
| [Semi-manual](#semi-manual-measurement) | A head/tail line on one camera | Finds the line on the other camera, then computes the length |
| [Automatic](#automatic-measurement) | Nothing | Detects the fish on both cameras, places head and tail, and computes the length |

Lengths are reported in the units of the calibration file.

## Before you start

* The dataset must be imported as ==:material-binoculars: Stereoscopic== (web) or ==:material-binoculars: Stereo== (desktop) with a calibration file. See [Loading MultiCamera data](Multicamera-data.md#loading-multicamera-data).
* Open **both** cameras together. On web, the ==Launch Annotator== button on the row of the stereo dataset opens the two views side by side. Once you browse *into* that dataset's folder, the `left` and `right` rows each have their own ==Launch Annotator== button, and those open one camera only.
* The camera you are working on has a dashed light blue outline. Click inside a view to select it, or use the camera dropdown at the top right. See [Camera Selection](Multicamera-data.md#camera-selection).

## Manual measurement

1. Select the left camera and create a detection (++n++), then choose the line tool (edit type ++3++) and click the head and then the tail of the animal.
2. With that detection still selected, right-click in the right camera view and draw the head/tail line on the same animal there. The two lines now belong to the same track, which is what links them for measurement. See [Creating Tracks/Detections](Multicamera-data.md#creating-tracksdetections).
3. With **Update lengths when modified** on (the default, under **Stereo** in the ==:material-cog:== [creation settings](UI-Track-List.md#track-list-controls)), the length is computed as soon as both lines exist and recomputed whenever you move either one.

!!! info "The box that appears around a line"

    Every detection in DIVE has a bounding box. If you draw a line on a detection that has no box yet, DIVE creates one from the line's extent with some padding. It is an ordinary box: to adjust it, for example because the annotations will also be used to train a detector, switch to the rectangle tool (edit type ++1++) and drag its corners. If the detection already had a box, the box only grows where needed to contain the line.

!!! tip "Deleting a length without deleting the detection"

    Select the detection, choose the line tool (edit type ++3++), and click the ==DEL== button in the editing bar. This removes the line, its head and tail points, and the length. The detection and its box stay.

If you move a head or tail point while **Update lengths when modified** is off, the stored length is cleared on both cameras rather than left showing an out-of-date value, and its label reads **line moved, re-run measurement**. Turn the setting back on and adjust the line, or run one of the [measure current annots pipelines](#measurement-pipelines), to compute it again.

![A length label that reads line moved, re-run measurement](images/StereoMeasurement/LineMoved.png)

## Semi-manual measurement

Draw the head/tail line on one camera only, and let the other camera be filled in for you. There are two ways to do this.

**While annotating.** Turn on **Auto-compute location on other camera** in the same **Stereo** settings. Each new line or box you draw is then located on the other camera automatically, and the length is computed. **Stereo point matching** selects how the match is made; the higher quality option needs an additional model, as its help text explains. If the match fails DIVE shows an error and leaves the other camera empty, and you can draw that line by hand instead.

**Afterwards, as a batch.** Draw lines on the left camera for the whole dataset, save, then run a **measure current annots** pipeline from ==Run Pipeline== → ==Stereo==. See the table below for which one to use.

## Automatic measurement

The **detect and measure** and **track and measure** pipelines need no annotations. They run a detector on both cameras, place head and tail points, pair the detections between the cameras, and compute lengths. **Detect and measure** treats every frame independently; **track and measure** also follows each animal across frames. These pipelines are trained for particular kinds of imagery, so check the results on a few frames before relying on them.

## Measurement pipelines

Stereo pipelines are listed under ==Stereo== in the ==Run Pipeline== menu, on stereo datasets; a pipeline that requires calibration is disabled when the dataset has none. Which ones appear depends on the VIAME add-ons that are installed; on desktop, see [Add-Ons](Dive-Desktop.md#add-ons). Hover over a pipeline in the menu to read its description.

| Pipeline | Annotations it needs | What it produces | Add-on |
|----------|----------------------|------------------|--------|
| `measure current annots default` | A head/tail line on the left camera. The right camera is optional. | A matching line on the right camera where there was none, and a length. | None. See the note below. |
| `measure current annots sgbm` | A head/tail line on **both** cameras, on the same track. | A length. It does **not** create right-camera annotations. | None |
| `measure current annots ncc dino` | A head/tail line on the left camera. | A matching right-camera line, and a length. | DINO3 |
| `measure current annots fast fdn stereo` | A head/tail line on the left camera. | A matching right-camera line, and a length. | FAST-FDN-STEREO |
| `measure current annots spline generic` | A box, a polygon with head/tail, or a drawn multi-point line. | A curved centerline on both cameras, and a curved length. | FAST-FDN-STEREO |
| `measure current annots spline fish` | A box is enough. | A mask, head/tail and curved centerline for each fish, and a curved length. | DEFAULT-FISH **and** FAST-FDN-STEREO |
| `detect and measure default fish` | None | Detections with head/tail on both cameras, and lengths. | DEFAULT-FISH |
| `track and measure default fish` | None | Tracks with head/tail on both cameras, and lengths. | DEFAULT-FISH |
| `track and measure gfit groups v3 …` (`measure gfit groups v3 …` in older add-on packs) | None | Tracks with species groups, head/tail on both cameras, and lengths. | GFIT |

!!! warning "Boxes alone do not produce a length"

    Except for the two `spline` pipelines, the **measure current annots** pipelines measure between the head and tail points of a line. A detection that has only a box is skipped without an error.

!!! note "The default pipeline depends on the installed add-ons"

    `measure current annots default` matches points between the cameras by template matching when no stereo add-on is installed. Installing a stereo-model add-on such as FAST-FDN-STEREO replaces it with a version that uses that add-on's stereo model instead. The inputs and outputs are the same, but results can differ between two installations.

### After a pipeline finishes

DIVE shows a **Pipeline Finished** prompt. Click ==Reload== to load the result; there is no output file to choose. The reloaded annotations **replace** the current annotations on both cameras, so save and, if in doubt, [export](Multicamera-data.md#importexport) your work first.

### When a run finishes with few or no lengths

A pipeline can finish successfully and still measure nothing. When a measurement pipeline finishes and the dataset has no lengths at all after you click ==Reload==, DIVE shows a **No Lengths Measured** prompt. It does not appear when the dataset already had lengths, or when only some detections were measured. In each case, check the following.

![The No Lengths Measured prompt](images/StereoMeasurement/NoLengthsMeasured.png)

* **Do the detections have lines?** Boxes without head/tail lines are skipped by every pipeline except the two `spline` pipelines.
* **Were the lines on the camera the pipeline expects?** Draw them on the left camera. For `sgbm`, both cameras need a line on the same track.
* **Was the animal found on the other camera?** A detection is left without a length when its head or tail could not be matched in the other view, for example when it is at the edge of the frame, hidden in one view, or on a featureless background. Draw the second line by hand for those.
* **Is the calibration the right one for this camera pair?** A calibration from a different deployment, or with left and right swapped, gives poor matches.

If a pipeline fails instead of finishing, open the ==Jobs== tab and read the job's log. A missing model file usually means the add-on the pipeline depends on is not installed.

## Related annotation questions

### Which camera does an imported annotation file go to?

The one that is selected when you import. Importing works on the [currently selected camera](Multicamera-data.md#importexport) regardless of the file's name, so select `left` before importing a left-camera file. The import menu also offers to copy detections to the other camera; on a stereo dataset it is available when the dataset has a calibration and the interactive stereo settings are enabled.

### Detections and tracks

The **Mode** in the ==:material-cog:== [creation settings](UI-Track-List.md#track-list-controls) chooses between **Detection** (one frame) and **Track** (many frames). To keep detections separate, press ++n++ for each new animal. With **Continuous** enabled in Detection mode, every shape starts a new detection.

To remove an unwanted keyframe, select the track on that frame and use the controls in the [track list](UI-Track-List.md#multi-frame-track). For stereo and multicamera data, select the camera first. [MultiCamera Tools](Multicamera-data.md#multicamera-tools) also provides a per-camera **Delete detection** action.

The ==:material-delete:=={ .error } button in the track list removes the **whole** track, on every frame.
