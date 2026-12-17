# Track 3D Viewer

The Track 3D Viewer plots where each detection is in 3D space, so you can follow a track's path through the water column instead of only its position in the image. It is mostly used with stereo datasets, where a measurement pipeline works out each detection's 3D position from the two cameras.

![Track 3D Viewer](images/Track3DViewer/Track3DViewer.png)

## Requirements

The viewer reads three **numeric detection attributes** (see [Reserved Attribute Names](UI-Attributes.md#reserved-attribute-names)):

| Attribute | Meaning |
| --------- | ------- |
| `stereo3d_x` | X position of the detection |
| `stereo3d_y` | Y position of the detection |
| `stereo3d_z` | Z position of the detection |

The ==:material-axis-arrow: 3D== button only appears when the dataset defines all three. This works for any dataset type, single camera or multi-camera.

* **Imported annotations with 3D values**: when an annotation file you import carries `stereo3d_x/y/z` values, DIVE defines the three attributes for you, like any attribute found in a [VIAME CSV](DataFormats.md#viame-csv). On a stereo dataset the definitions are added to the stereo dataset itself, so the button appears there too.
* **Otherwise** (for example a dataset whose 3D values will come from a pipeline run later): add the three attributes yourself in [Attributes](UI-AttributeConfiguration.md). Set **Datatype** to `Number` and make them detection attributes.

Datasets with no 3D values don't show the button.

Defining the attributes is enough to show the button. Only detections with values for all three attributes are plotted. If none have values yet, the viewer shows only the axes.

## Where the 3D values come from

DIVE does not compute 3D positions itself. The values come from one of these sources:

* **A stereo measurement pipeline** that writes `stereo3d_x/y/z` onto each detection.
* **An annotation file you import.** In VIAME CSV, add them as detection attribute columns:

    ```text
    1,left_0000.png,0,405.7,214.3,520.0,265.7,1.0,200,salmon,1.0,(atr) stereo3d_x 0.25,(atr) stereo3d_y 0.0,(atr) stereo3d_z 1.4
    ```

    In DIVE JSON, put them in each feature's `attributes` object. See [Data Formats](DataFormats.md).
* **Manual entry**, in the [Track Details](UI-AttributeDetails.md) attribute editor.

DIVE plots the numbers as given and does no unit conversion. Pipelines usually write metres in the left camera's frame. On a multi-camera dataset, a point can be stored on any camera's detection. If more than one camera has a complete set for the same frame, the first camera in the dataset's camera order is used.

## Opening the viewer

Click ==:material-axis-arrow: 3D== in the editing bar, next to the camera selector. The viewer opens above the camera panes, and the camera panes shrink to make room. Click the button again to close it.

## What it shows

* **Track paths**: each track is a line through its 3D points, ordered by frame and drawn in the track's type color. Only the last 10 frames up to the current frame are drawn, fading out with age, so paths read as trails that follow playback.
* **Current detections**: the current frame's detections are drawn as spheres, labeled with their track ID.
* **Selected track**: drawn with a thicker line in the selection color.
* **Filters**: only tracks that pass the current type and confidence filters are plotted.
* **Axes**: a grid box around the visible points. Its ranges are set automatically, with the same range on all three axes so distances aren't distorted. You can also set the ranges yourself (see Settings).
* **Orientation marker** (bottom left): shows which way the axes point. Click one of its faces to snap the view to look along that axis.

### Mouse controls

| Action | Control |
| ------ | ------- |
| Rotate | Left-drag |
| Pan | ++shift++ + left-drag |
| Zoom | Scroll wheel, or ++shift+ctrl++ + left-drag |
| Roll | ++ctrl++ + left-drag |

## Settings

Open the [context sidebar](UI-Navigation-Editing-Bar.md#context-sidebar-web) with ==:material-chevron-left-box:==, then choose **Track Viewer Settings** from the panel dropdown. This entry is only listed for datasets that define the three attributes.

![Track Viewer Settings](images/Track3DViewer/TrackViewerSettings.png){ width=240px align=right }

| Setting | What it does |
| ------- | ------------ |
| **Only show selected track** | Hides every track except the selected one. With nothing selected, the view is empty apart from the axes. |
| **Parallel projection** | On (default): orthographic view, so the same length looks the same size at any depth. Off: perspective view. |
| **Detection glyph size** | Radius of the current-frame spheres, in the same units as the 3D values (default `0.003`). Increase it if the points are hard to see. |
| **Set axes range manually** | Replaces the automatic axis ranges with the min and max you enter for X, Y and Z. |

Settings are not saved; they reset when the dataset is reopened.

## Notes

* The viewer reads each track's 3D values the first time it draws that track. If you edit `stereo3d_*` values, close and reopen the viewer to see the change.
* The viewer is read-only. Editing a track's 3D position means editing its attribute values.
