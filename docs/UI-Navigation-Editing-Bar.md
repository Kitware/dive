![Navigation Bar Highlighted](images/UIView/NavBarHighlight.png)

## Navigation Bar

The navigation bar is the row of controls at the very top of the window.

* ==:material-database: Data== navigates to the folder that contains the current dataset.
* ==:material-pipe: Run Pipeline== will launch a pipeline dropdown menu.
    * **NOTE** Current annotations will be replaced by the pipeline output when it is complete.  You should not perform annotations while a pipeline is running.
* ==:material-application-import: Import== allows the upload of several kinds of files
    * overwrite the current annotations with a `.json` or `.csv` annotation file.
    * overwrite the style and attribute configuration with a config `.json` file.
* ==:material-download: Download== (Web) or ==:material-application-export: Export== (Desktop) allows for exporting all or part of the current dataset.
    * **Exclude Tracks** - this allows you to remove tracks below a specific confidence threshold when exporting the CSV.  It is how you can export only the higher detections/tracks after running a pipeline.
    * **Checked Types Only** - filters stored confidence pairs by their raw type names and removes
      unchecked pairs from exported tracks. This export boundary intentionally does not substitute
      the hierarchy-resolved display type.
    * **Skipped detections** (Desktop) - VIAME CSV and COCO need a box for every detection. If any exported track has
      detections without one, the export leaves them out and shows a warning with their count and track IDs. DIVE JSON keeps them.
    * **Web-specific options** are documented in the [web download section](Web-Version.md#download-or-export-data)
* ==:material-content-copy: Clone== is documented in the [web clone section](Web-Version.md#dataset-clones).
* ==:material-help-circle: Help== provides mouse/keyboard shortcuts as well as a link to this documentation.
* ==:material-cog:== opens **User Settings**:
    * **Type color scope** — reuse type/group colors across all datasets (**Shared**, the default) or keep them **Per dataset**. See [Type color scope and Saved Styles](UI-Type-List.md#type-color-scope-and-saved-styles).
    * **Saved Styles** — browse, add, edit, and delete the shared type and group style overrides used when scope is Shared.
    * **Auto-save annotations** — optionally save annotation changes after a delay.
    * **Show multi-camera toolbar** (Desktop) — show multi-camera tools in the top toolbar when a track is selected.
* ==:material-content-save:== is used to save outstanding annotation changes and any custom styles applied to the different types.  Changes are not immediately committed and will instead update the save icon with a number badge indicating how many changes are outstanding.  Clicking this button will commit your changes and reset the count to zero.  When type color scope is **Shared**, style edits are also mirrored to the shared style store (separately from this dataset save).

## Editing Bar

The editing bar is the second row below navigation.

### Context sidebar (Web)

On the right side of the editing bar, ==:material-chevron-left-box:== (or ==:material-chevron-right-box:== when open) toggles the **context sidebar** — advanced tools and settings panels on the right side of the viewer.

Use the dropdown at the top of that panel to switch tools, including [Dataset Info](UI-DatasetInfo.md), [Revision History](Web-Version.md#revision-history), [Image Adjustments](UI-Image-Enhancements.md), Group Manager, threshold controls, and (when applicable) [Annotation Sets](Annotation-Sets.md).

### Editing Status Indicator

![Editing Status Indicator](images/EditBar/StatusIndicator.png)

On the far left, the editing mode status indicator shows you what mode you're in, what input is expected, and usually reminds you to press ++escape++ to cancel.

### Edit Mode Toggles

Editing mode toggles control the type of geometry being created or edited during annotation.  See the [Annotation Quickstart](Annotation-QuickStart.md) for an in-depth guide to annotation.

Standard geometry modes:

* ==:material-vector-square:== **Rectangle** (++1++)
* ==:material-vector-polygon:== **Polygon** (++2++)
* ==:material-vector-line:== **Head/tail line** (++3++)

#### Segment mode

An additional ==Segment== toggle (magic-wand icon, ++s++ hotkey) activates [interactive point-click segmentation](Interactive-Annotation.md#interactive-segmentation). On [DIVE Desktop](Dive-Desktop.md) it uses the VIAME segmentation service; in DIVE Web it runs a SAM2 model in the browser, except on large-image datasets (see [Web segmentation](Interactive-Annotation.md#web-segmentation)).

![Segmentation editing bar](images/CreationMode/SegmentationMode.png)

While segmentation is active:

* The status indicator shows **Creating Segment** or **Editing Segment** with click instructions.
* A **Reset Points** button appears to clear prompt points without leaving segmentation mode.
* A **Confirm** button next to it keeps the polygon and exits segmentation mode.
* Green and red dots show foreground and background prompt points on the image.
* A loading spinner appears while the model loads or a prediction is in progress.

Hovering over the wand opens a **Segment across frames** menu with [Segment gap](Interactive-Annotation.md#segment-interpolated-frames) and [Segment ahead](Interactive-Annotation.md#segment-ahead) when a track is selected. A blue ==:material-fast-forward:== badge on the wand means one of them can run on the current frame.

### Visibility Toggles

The **:material-eye: visibility** section contains toggle buttons that control the different types of annotation data can be hidden or shown.

* ==:material-vector-rectangle:== toggles **rectangle** visibility
* ==:material-vector-polygon:== toggles **polygon** visibility
* ==:material-vector-line:== toggles **head/tail line** visibility
* ==:material-format-text:== toggles annotation type & confidence **text** visibility
    * **Show user created/modified** — when text is on, optionally show a pencil glyph on annotations you created or edited.
    * **Show suppressed tags** — when text is on, show an ==:material-eye-off:== glyph on [attribute-suppressed](UI-Suppression.md#attribute-suppression) detections in labels and hover tooltips.
* ==:material-comment-text-outline:== toggles a **cursor hover tooltip**, helpful for reviewing very dense scenes with lots of overlap.
* ==:material-navigation:== toggles **track trail** visibility.  The track trail is configurable to show up to 100 frames both ahead and behind each bounding box.  The trail line is made of bounding box midpoints.
* ==:material-eye-off:== toggles **suppression** styling for attribute-suppressed detections (dashed outline, outline/fill opacity, optional fill color). Region-suppressed detections stay hidden regardless. See [Suppression](UI-Suppression.md#visibility-and-styling).
