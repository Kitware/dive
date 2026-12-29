# Track 3D Viewer

The Track 3D Viewer plots where each detection is in 3D space, so you can follow a track's path through the water column instead of only its position in the image. It is mostly used with stereo datasets, where a measurement pipeline works out each detection's 3D position from the two cameras.

![Track 3D Viewer](images/Track3DViewer/Track3DViewer.png)

## Requirements

The viewer plots each detection at the first complete set of these **numeric detection attributes** it finds (see [Reserved Attribute Names](UI-Attributes.md#reserved-attribute-names)):

| Attributes | Written by |
| ---------- | ---------- |
| `stereo3d_x`, `stereo3d_y`, `stereo3d_z` | Pipelines or annotation files that store the position under these names |
| `midpoint_x`, `midpoint_y`, `midpoint_z` | DIVE's stereo measurement and VIAME's stereo measurement processes |
| `head_x/y/z` and `tail_x/y/z` | VIAME measurement with `record_head_tail_locations` on; the middle of head and tail is plotted, and the body is drawn between them |

The ==:material-axis-arrow: 3D== button appears when either:

* the dataset defines all three `stereo3d_*` attributes, or
* any detection carries one of the position sets above when the dataset is loaded.

This works for any dataset type, single camera or multi-camera.

* **Imported annotations with 3D values**: when an annotation file you import carries `stereo3d_x/y/z` values, DIVE defines the three attributes for you, like any attribute found in a [VIAME CSV](DataFormats.md#viame-csv). On a stereo dataset the definitions are added to the stereo dataset itself.
* **Values added later**: a stereo measurement or attribute edit in the annotator shows the button straight away. Values written by a pipeline run show it when the dataset reloads with the results. To have it before any values exist, add the three `stereo3d_*` attributes yourself in [Attributes](UI-AttributeConfiguration.md), with **Datatype** `Number`, as detection attributes.

Only detections with a complete position are plotted. If none have one yet, the viewer shows only the grid and the cameras.

## Where the 3D values come from

* **Stereo measurement**: DIVE's stereo measurement, and VIAME's measurement pipelines, write `midpoint_x/y/z` (and with VIAME, optionally `head_*`/`tail_*`) onto each detection they measure.
* **A pipeline** that writes `stereo3d_x/y/z` onto each detection.
* **An annotation file you import.** In VIAME CSV, add them as detection attribute columns:

    ```text
    1,left_0000.png,0,405.7,214.3,520.0,265.7,1.0,200,salmon,1.0,(atr) stereo3d_x 0.25,(atr) stereo3d_y 0.0,(atr) stereo3d_z 1.4
    ```

    In DIVE JSON, put them in each feature's `attributes` object. See [Data Formats](DataFormats.md).
* **Manual entry**, in the [Track Details](UI-AttributeDetails.md) attribute editor.

DIVE plots the numbers as given and does no unit conversion. Positions are expected in the left camera's frame (x right, y down, z forward), in the calibration's units (often metres or millimetres). On a multi-camera dataset, a point can be stored on any camera's detection. If more than one camera has a complete set for the same frame, the first camera in the dataset's camera order is used.

## Opening the viewer

Click ==:material-axis-arrow: 3D== in the editing bar, next to the camera selector. By default the viewer opens above the camera panes, and the camera panes shrink to make room. Click the button again to close it.

The ==:material-menu-down:== arrow beside the button chooses the layout, and opens the viewer in it:

* **All cameras, 3D above**: the default.
* **All cameras, 3D beside**: the viewer is one more pane in the row of cameras.
* **One camera + 3D**: only the selected camera is shown, with the viewer beside it. Switch cameras with the camera selector. All cameras are shown while the Camera Registration panel is open.

On a single camera dataset the choices are **3D above** and **3D beside**. DIVE remembers the layout for the next time the viewer is opened.

## What it shows

* **Floor grid and axes**: a grid under the data, reaching from the cameras to the farthest position, with labelled X (red), Y (yellow, marked upward) and Z depth (green) axes. The grid sizes itself to the data and ignores outliers, so a few mistriangulated detections far away don't shrink everything else to a dot.
* **Stereo rig**: on a stereo dataset with a calibration, the left and right cameras are drawn at depth 0, the right one where the calibration places it. Without a calibration only the left camera is drawn, at the origin.
* **Track paths**: each track is a line through its 3D points, ordered by frame and drawn in the track's type color. Only the last 10 frames up to the current frame are drawn, fading out with age, so paths read as trails that follow playback.
* **Current detections**: the current frame's detections are drawn as spheres in their type color, labeled with their track ID just above the sphere.
* **Head and tail**: a detection that records both is also drawn as a body line from tail to head, with a cone at the head pointing the way it faces.
* **Selected track**: drawn with a thicker line, and its sphere, body, cone and a larger label in the selection color.
* **Filters**: only tracks that pass the current type and confidence filters are plotted.
* **Orientation marker** (top left): shows which way the axes point. Click one of its faces to snap the view to look along that axis.

The view opens looking down the depth axis from just behind and above the cameras.

### Mouse controls

| Action | Control |
| ------ | ------- |
| Rotate | Left-drag |
| Pan | ++shift++ + left-drag |
| Zoom | Scroll wheel, or ++shift+ctrl++ + left-drag |
| Roll | ++ctrl++ + left-drag |
| Select a track | Click its sphere |
| Clear the selection | Click empty space |
| Reset the view | ==:material-image-filter-center-focus:== (top right) |
| Turn the view around the selected track | ==:material-lock-open-variant-outline:== (top right, beside reset); it turns blue ==:material-lock:== while locked. The view then follows the track's detection as frames change, and stays put on frames where the track has none |
| Turn the view 15° | ==:material-rotate-left:== / ==:material-rotate-right:== (bottom corners) |

## Settings

Open the [context sidebar](UI-Navigation-Editing-Bar.md#context-sidebar-web) with ==:material-chevron-left-box:==, then choose **Track Viewer Settings** from the panel dropdown. This entry is only listed for datasets that offer the viewer.

![Track Viewer Settings](images/Track3DViewer/TrackViewerSettings.png){ width=240px align=right }

| Setting | What it does |
| ------- | ------------ |
| **Only show selected track** | Hides every track except the selected one. With nothing selected, the view is empty apart from the axes. |
| **Parallel projection** | Off (default): perspective view. On: orthographic view, so the same length looks the same size at any depth. |
| **Detection glyph size (% of scene)** | Radius of the current-frame spheres as a percentage of the scene's size (default `2`), so it suits any units. Increase it if the points are hard to see. |
| **Show axes box** | Adds a box with numbered axes around the data (off by default). |
| **Set axes range manually** | With the axes box shown: replaces its automatic ranges with the min and max you enter for X, Y and Z. |

Settings are not saved; they reset when the dataset is reopened.

## Notes

* Edited 3D values are redrawn as you edit them.
* The viewer is read-only. Editing a track's 3D position means editing its attribute values.
