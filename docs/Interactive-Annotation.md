# Interactive Annotation

DIVE Desktop can run **interactive point-click segmentation** and **interactive stereo** tools backed by a local VIAME Python service. The desktop implementation requires a working [VIAME installation](Dive-Desktop.md#desktop-settings). DIVE Web runs point-prompt segmentation and stereo correspondence in the browser using ONNX models (see [Web segmentation](#web-segmentation)).

| Feature | Description |
|---------|-------------|
| **Interactive segmentation** | Click foreground/background points to generate polygon masks (SAM-style models when available). |
| **Interactive stereo** | Warp annotations between stereo camera views and recompute length measurements from head/tail lines. |

See also: [Multicamera and Stereo Data](Multicamera-data.md#interactive-stereo-desktop), [Annotation Quickstart](Annotation-QuickStart.md#interactive-segmentation-desktop), [Keyboard shortcuts](Mouse-Keyboard-Shortcuts.md).

## Desktop requirements

* [DIVE Desktop](Dive-Desktop.md) with a valid **VIAME Install Path**
* For stereo features: a **stereo dataset** imported with a calibration `.npz` file
* GPU recommended for model load times; CPU fallback may be available depending on VIAME build

On first use, DIVE spawns a single persistent `viame.core.interactive_service` subprocess that loads segmentation and stereo models lazily.

## Interactive Segmentation

![Segmentation mode](images/CreationMode/SegmentationMode.png)

Point-click segmentation helps you draw precise polygon regions faster than placing vertices by hand. It is available on single-camera and multicamera datasets.

### Activating segmentation

1. Create or select a track/detection and enter edit mode (**right-click** the annotation).
2. Click the ==Segment== button (magic-wand icon) in the [editing bar](UI-Navigation-Editing-Bar.md), or press ++s++.
3. On first activation, DIVE loads the segmentation model. A loading indicator appears in the status area.

The status indicator shows instructions while segmentation is active:

* **Left click** — add a foreground (include) point
* **Shift+click** or **middle click** — add a background (exclude) point
* **Right click** or ++enter++ — confirm and commit the polygon
* ++escape++ — cancel and clear points (restores the previous polygon if you were editing)

Green dots are foreground points; red dots are background points.

### Resetting points

While in Point (segmentation) mode, click ==Reset Points :material-undo:== in the editing bar to clear prompt points and revert to the pre-segmentation polygon without leaving segmentation mode.

### Confirming and leaving segmentation mode

Click ==Confirm :material-check:== next to the reset button to keep the polygon and exit segmentation mode. The detection stays selected, and further clicks on the image no longer add points. Right-click also commits the polygon, but leaves segmentation ready for the next detection.

### Multi-frame and video

In **Track** mode, or when editing a track that already spans several frames:

* Points are tracked **per frame**. Switching frames saves the current frame's points and shows only the active frame's prompt dots.
* Confirming commits all frames that have valid polygons.

In **Detection** mode a new detection stays on the frame it was drawn on. Changing frame keeps its mask, even if you have not confirmed it, and turns the segmentation tool off. Pick the tool again to segment an object on the new frame.

On video datasets, the service receives the frame timestamp so models can seek the correct frame.

### Continuous detection mode

In **Detection** mode with **Continuous** enabled, each foreground click can start a new detection. Background clicks do not spawn new detections.

### Auto-populate from a new box or line

Instead of (or in addition to) point-click Segment mode, you can have DIVE segment each **newly drawn** box or head/tail line automatically. Open the ==:material-cog:== [creation settings](UI-Track-List.md) menu and enable either toggle (both need the interactive segmentation service on Desktop, or the in-browser model on Web):

| Setting | Behavior |
|---------|----------|
| **Auto-populate mask** | After you draw a new box or head/tail line, DIVE runs the segmentation model and stores the resulting polygon(s) on the detection. A box is sent as the prompt and the mask is confined to it; a line is prompted with points along the line. |
| **Auto-populate points** | After a new box (or a confirmed point-click mask on a brand-new detection), DIVE derives head/tail keypoints from the segmentation the way VIAME keypoint pipelines do. After a new line, it tightens the bounding box to the mask. When an existing detection is point-segmented again, head/tail points that are still the automatic ones follow the new mask; a line you placed, moved or added points to is kept. On a stereo pair the other camera follows as described under [Interactive Stereo](#interactive-stereo). |

Manual edits made while auto-populate is still running are kept; DIVE does not overwrite geometry you changed. Failures are reported in the UI; a successful mask is kept even if head/tail extraction fails.

With [interactive stereo](#interactive-stereo) **Auto-compute location on other camera** enabled, the stereo-mapped copy of a new box or line gets the same auto-populate pass once the transfer succeeds. When auto-populate mask is on, a new box is preferably mapped through its mask rather than by warping box corners alone.

### Segment interpolated frames

Auto-populate only segments the frame you draw on. To segment the [interpolated](Annotation-QuickStart.md#interpolation-mode) frames between two keyframes:

1. Select the track and move to a frame in the gap, or to the keyframe at either end. On a keyframe with a gap on both sides, the gap before it is used.
2. Hover over the ==:material-auto-fix: wand== in the [editing bar](UI-Navigation-Editing-Bar.md). When a gap can be segmented, the wand shows a blue ==:material-fast-forward:== badge.
3. Click **:material-vector-selection: Segment gap…** in the menu that opens. It names the keyframes either side and how many frames are between them.

![Segment gap and Segment ahead on the wand's hover menu](images/SegmentAhead/WandMenu.png)

Segment gap is only offered where interpolation is on; ++i++ turns it on while you are between the two keyframes. If it cannot run, for example while a [Segment ahead](#segment-ahead) run is in progress or on video in DIVE Web, the button is greyed out with the reason.

Before anything runs, DIVE shows how many frames will be segmented and, once it has timed a few segmentations in this session, about how long that takes. Raise **Segment every N frames** to cover a long gap faster; the frames left out keep their interpolated box. Click ==Segment== to start.

![Segment gap confirmation](images/SegmentGap/Dialog.png){ width=48% }

The editing bar then shows the progress, the time left, ==Unlock view== and ==Cancel==.

![Segment gap running: progress, time left, Unlock view and Cancel](images/SegmentGap/Running.png)

* **The segmented frames become keyframes.** Moving the keyframes at either end afterwards no longer moves them, so correct the track before segmenting it.
* Frames get a mask and/or head/tail points according to the **Auto-populate** settings; with both off, a mask.
* The view follows the run, showing each frame as it is segmented. Click ==Unlock view==, click the image, go to another frame or select another track to look elsewhere while it continues, and ==Follow== to catch up again.
* You can keep working during a run. Frames you draw on are left alone, and frames whose box changes are segmented with their new box. Failed frames are reported at the end.
* ==Cancel== stops the run and keeps the frames already segmented. Undo removes what the run added separately from your own edits; undoing during a run also stops it.
* On stereo and multicamera datasets only the selected camera is segmented.
* In DIVE Web this works on image sequences only, because video frames that are not displayed cannot be read in the browser. [Segment ahead](#segment-ahead) works on video too.

### Segment ahead

Segment ahead follows an annotation forward through the frames after it, segmenting one frame at a time. It works like interpolation, except that the next frame is found by segmentation rather than by drawing a box between keyframes.

**How it works:** the center point of the annotation on one frame is used as the seed for the next frame. That is the center of its mask, moved inside the mask when the shape is curved, or the center of its box when it has no mask. Segmentation is attempted around that point. The resulting mask becomes the annotation on the new frame, and its center seeds the frame after it. Because the seed is read just before each frame is segmented, any correction you make along the way steers the rest of the run.

#### Starting a run

1. Select a track and go to a frame where it has an annotation; a mask from the wand works best.
2. Hover over the ==:material-auto-fix: wand== in the editing bar. When Segment ahead can run, the wand shows a blue ==:material-fast-forward:== badge.
3. Click **:material-fast-forward: Segment ahead…** in the menu that opens. The same menu offers [Segment gap](#segment-interpolated-frames) when the frame is between two keyframes.

If something prevents it, such as a Segment gap run in progress, the button is greyed out with the reason.

![Segment gap and Segment ahead on the wand's hover menu](images/SegmentAhead/WandMenu.png)

The settings dialog explains the seeding and offers:

* **Run until frame**: the last frame to segment, set with the number field or the slider. It defaults to 100 frames ahead, and never goes past the end of the dataset.
* **Preview**: the frame you would stop at is shown below the slider for image sequences, and for video in DIVE Web. ==:material-eye: View frame X in the player== hides the dialog and shows that frame in the viewer at full size; ==Back to settings== returns to the dialog and the start frame.
* **Segment every N frames**: segment every Nth frame only. The frames in between are interpolated between the segmented ones.
* **Wait between frames (seconds)**: a pause after each frame, giving you time to check the result and pause the run before the next frame is seeded from it.

DIVE shows how many frames will be segmented and, once it has timed a few segmentations in this session, about how long that takes, wait included.

![Segment ahead settings, top](images/SegmentAhead/SettingsTop.png){ width=48% }
![Segment ahead settings, bottom](images/SegmentAhead/SettingsBottom.png){ width=48% }

#### While it runs

The editing bar shows progress and the frame being segmented, with these controls:

* ==:material-pause: Pause== stops after the frame being segmented. Fix the annotation on that frame by editing the box, redrawing the mask with the wand, and so on, then ==:material-play: Resume==: the next frame is seeded from your correction.
* ==Unlock view== / ==Follow== works as it does for Segment gap: the view follows each frame as it is segmented until you unlock it, click the image or go to another frame.
* ==Cancel== stops the run and keeps the frames already segmented.

![A run paused after frame 3](images/SegmentAhead/Paused.png)

* Frames get a mask and/or head/tail points according to the **Auto-populate** settings; with both off, a mask. Each segmented frame becomes a keyframe.
* A frame that already has an annotation of yours is kept as it is and followed from there; if it has a box but no mask, it is segmented from its box.
* A frame that fails is skipped, and the next one is seeded from the last good frame. The run stops after five failures in a row, which usually means the object has left the view, or if the annotation it is following is deleted. Failures are reported at the end.
* Undo removes the whole run as one step, separately from your own edits; undoing during a run also stops it.
* On stereo and multicamera datasets only the selected camera is segmented.
* In DIVE Web, video frames have to be on screen to be read, so the view moves to each frame as it is segmented and ==Unlock view== is not offered.
* Seeding from a single point works best when the object is clearly separated from its surroundings. When it latches onto something else, such as a neighbouring fish or part of the object, pause, correct the frame and resume, or use a short wait between frames so you can catch drift early.

### Stereo datasets

On stereo datasets, confirming a segmentation on one camera can warp the resulting polygon to the paired camera when [interactive stereo](#interactive-stereo) auto-compute is enabled.

!!! note

    If the primary segmentation model fails to load, DIVE may fall back to a GrabCut-based method with reduced accuracy. Check the desktop debug console (++ctrl+shift+i++) for details.

## Interactive Stereo

Interactive stereo assists annotation on **two-camera stereo datasets** with a calibration file. It is controlled from the **Stereo Settings** section of the [creation settings menu](UI-Track-List.md) (gear icon in the track list or bottom panel).

![Stereo settings](images/CreationMode/StereoSettings.png)

| Setting | Behavior |
|---------|----------|
| **Update lengths when modified** | When you edit a head/tail line on a detection linked across both cameras, DIVE recomputes stereo measurements (length, midpoint, range, RMS). |
| **Auto-compute location on other camera** | When you draw an annotation on one camera and the other camera has no detection yet, DIVE warps it to the other view using dense stereo disparity. Re-segmenting a detection whose automatic head/tail moves with the new mask also updates the other camera's mask and line, if that line is still automatic too. Otherwise the other camera is left as it is, and the length is cleared until it is segmented too or a line is edited. |

Enabling either toggle loads the interactive stereo service. A loading dialog appears while models initialize.

### Warped annotations

Stereo-warped head/tail lines become **normal editable line annotations**. If you manually edit a warped line, DIVE locks it from automatic re-warping so your corrections are preserved.

Auto-created head/tail connector lines use the standard head/tail line key and behave like manually drawn lines.

### Multicamera workflow improvements

* **One-click cross-camera edit** — selecting a linked track on one camera selects it on all camera views and enables editing.

![Cross-camera edit](images/MultiCam/CrossCameraEdit.png)

* **Create on any camera** — start a new linked detection from any camera view without breaking the multicam workflow.
* **Line aspect ratio** — auto-warped line bounding boxes are capped at a 6:1 aspect ratio for readability.

### Measurements and export

Computed lengths are stored as detection attributes (for example `length`) and round-trip through [VIAME CSV export](DataFormats.md#viame-csv-polygons-and-length). The legacy VIAME length column is also populated when a length value is present.

## Troubleshooting

> **Unable to load the interactive service**

Verify your **VIAME Install Path** in Desktop Settings. Ensure VIAME is installed with interactive segmentation/stereo support (see [VIAME installation docs](https://github.com/viame/VIAME#installations)). Open the debug console (++ctrl+shift+i++) and look for stderr from the interactive subprocess.

> **Segmentation button missing or disabled**

On DIVE Desktop, check the VIAME install as above. In DIVE Web, the wand is not offered on large-image datasets, and it is disabled while the model downloads and loads (see [Web segmentation](#web-segmentation)).

> **Stereo settings not visible**

Stereo settings appear only on stereo datasets (two cameras + calibration) in DIVE Desktop.

> **Stereo warp did not appear on the other camera**

Confirm **Auto-compute location on other camera** is enabled, the track is linked across cameras, and the other camera has no existing detection at that frame. Human-edited lines are not overwritten.

### Curved head/tail lines

Use the existing head/tail line tool: place the two endpoints as usual, then
right-click the detection to edit its existing line. Click a new location on a
line segment to insert an interior vertex, or drag its small midpoint handle. Drag vertices to adjust the centerline, or select an interior
vertex and use the existing Delete point action to remove it. Removing the final
interior vertex restores a two-point line. Deleting a vertex keeps the remaining
line in edit mode. An existing detection box stays unchanged while all vertices
are inside it; moving a vertex outside expands only the necessary box edges.
No additional annotation mode is needed.

The displayed line is an open polyline, ordered head to tail. Intermediate points
are saved as `spine_001`, `spine_002`, etc.; insertion and deletion renumber them.
These names describe order within a detection, not anatomical landmarks or stereo
correspondences. Other keypoints and segmentation polygons remain separate.

With stereo length updates enabled, edits clear derived measurements and trigger
fresh correspondence along the curve. Failed matches leave the measurement stale
instead of keeping an old length. Explicit `user_set` lengths stay locked. Curved
measurement reports `curved_length`, `straight_length`, and `curvature_ratio` in
addition to the usual length field; this ratio is a bend indicator, not local
curvature. Computation follows the editable polyline, retaining its corners.

Desktop dense stereo transfers points and curved lines in either direction.
Right-camera edits use a separately computed, cached right-reference disparity map.
The web stereo matcher also supports edits from either camera.

With automatic mapping enabled, placing or moving a named keypoint maps it to
the other camera, including when that camera already has a detection. Inserting
an interior line vertex maps that vertex into the nearest segment of the other
line, preserving its existing vertices. Automatically mapped points can follow
subsequent edits; manually edited target points are protected. Failed matches
and results that arrive after either affected annotation changes are discarded.
These behaviors use the existing automatic mapping option in desktop and web.
Browser ONNX matching supports transfers in either direction. Both implementations
rematch image locations rather than pairing equally numbered intermediate points.


## Web segmentation

In **Track Settings → New Track/Detection Settings**, choose **SAM2.1 Tiny**
(the default) or **SAM2.1 Small** under **Segmentation model**. Activate **Segment** in
edit mode, or press **S**, and use the same positive/negative clicks and
confirm/cancel controls described above. Both choices are point/box-prompt
SAM2 models; Small is more accurate but needs more GPU memory.

The first use downloads the selected model from Hugging Face. Browser caching
avoids downloading it again when cached files remain available. Models run
locally in the browser: image pixels are not uploaded to Hugging Face. WebGPU
on HTTPS or localhost is preferred; the loader tries CPU/WASM if GPU model
initialization fails, and uses CPU directly for software GPU adapters.
Initial encoding can be slow, especially on software graphics. Subsequent
clicks reuse image embeddings; only two camera frames are retained in memory.

Both SAM2 sizes share a small bundled ONNX post-processing graph that selects the
highest-scoring candidate, resizes and unpads its logits, and returns a binary
mask at the original image size. Selecting first avoids upscaling all three
alternatives. This graph runs through ONNX Runtime/WASM and can also be used by
a desktop ONNX host; it has no DIVE or model-weight dependency. Its reproducible
exporter is [VIAME’s `plugins/onnx/export_sam_postprocess.py`](https://github.com/VIAME/VIAME/blob/main/plugins/onnx/export_sam_postprocess.py) (`--check` validates against
an OpenCV reference). DIVE converts the resulting mask into editable polygons
and manages annotation state and stereo transfer.

**Auto-populate mask** segments newly drawn boxes and lines. **Auto-populate
points / tighten box** derives head/tail from masks, or fits a drawn line's
box to its mask. Generated head/tail uses the minimum-area convex-hull
rectangle and clips its short-edge midpoints to mask boundaries, following
VIAME's `hull_extremes` method. Multiple components and holes are retained.
Browser contours can differ slightly from native OpenCV contours.

For calibrated stereo datasets, enable automatic other-camera computation and
length updates. DIVE uses the desktop mask-transfer rules with the selected stereo correspondence
method, then runs SAM on the other camera. Each mask component supplies deep,
spread-out interior points (five overall, with at least two per component).
Matches with offsets inconsistent with their component are discarded. Original
clicks and their positive/negative labels provide a fallback if no interior
matches survive. Boxes with auto-population enabled transfer through their masks. Both cameras' geometry is
finished before length is updated. Transfers with no matched prompts are rejected, as are masks whose area
is more than 2.5 times larger or smaller than the source (subtracting holes). Manually edited counterparts are
preserved. Reset/cancel removes the generated counterpart preview; confirming
keeps it.

Fast-FoundationStereo caches one dense disparity map per frame pair/direction.
Like desktop, it samples the 90th-percentile disparity in a 7×7 neighbourhood,
using original-image pixel spacing even when the ONNX model has lower resolution.
This sampling now runs in the bundled `stereo_sample.onnx` graph: interpolation,
finite/positive-value filtering, border clipping, percentile selection and valid
fractions are shared numerical operations rather than DIVE-specific code. The
weight-free exporter is [VIAME’s `plugins/onnx/export_stereo_sampler.py`](https://github.com/VIAME/VIAME/blob/main/plugins/onnx/export_stereo_sampler.py) (`--check`
validates its reference behavior). It gathers only 49 neighbours per point and
batches a line's eleven samples into one ONNX Runtime/WASM call, reusing cached
dense disparity without rerunning the network or resizing the full map. The
same graph can be used by desktop ONNX hosts; the desktop service still uses its
native sampler. Float32 arithmetic can introduce small numerical differences.
Straight measurement lines use an 11-sample disparity fit, allowing three outliers
and a 10-pixel residual; failed fits fall back to endpoint matching. Curves keep
individually transferred vertices. NCC retains its own correspondence search.
The transfer rules follow desktop defaults, but browser rectification, model
exports, and polygon rasterization can still produce different results.

Image sequences and loaded video frames are supported. Video pixels are
captured at the annotation event so model loading cannot accidentally use a
later frame. Tiled large-image datasets are not supported by this browser SAM
path. Model switching finalizes an existing preview and discards unfinished
predictions; the next click starts a fresh prompt set. Frame changes, resets,
and later edits also prevent stale predictions from overwriting annotations.
