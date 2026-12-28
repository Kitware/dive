# Mouse and Keyboard Shortcuts

## General Interactions

| control    | description |
| ---------- | ------------|
| Left Click | select track/detection |
| ++ctrl++ + Left Click | add or remove track from multi-selection (bulk edit) |
| Right Click | toggle edit mode |
| Middle Click | pan camera |
| Scroll Wheel | zoom |
| Mouse Drag | pan |
| ++alt++ + mouse drag | lasso-select tracks for bulk edit (release mouse to confirm) |
| ++ctrl++ + ++alt++ + mouse drag | lasso-select and add tracks to the current multi-selection |
| ++alt++ + mouse drag while editing a polygon | lasso-select polygon points to delete them together (add ++ctrl++ to extend the selection) |
| ++shift++ + mouse drag | select area to zoom |
| ++arrow-up++ | select previous track in list |
| ++arrow-down++ | select next track in list     |
| ++escape++ | unselect, exit edit mode |
| ++a++ | toggle attribute / merge pane |

## Playback

| control    | description |
| ---------- | ------------|
| ++arrow-left++ or ++d++ | previous frame |
| ++arrow-right++ or ++f++ | next frame |
| ++space++ | play/pause |

## Editing

Most editing controls are available when a track or detection is selected.

| control    | description |
| ---------- | ------------|
| ++delete++ | delete entire track or detection |
| ++n++ | create new track or detection |
| ++ctrl+z++ (Mac: ++cmd+z++) | undo the last annotation change |
| ++home++ | go to first frame of selected track |
| ++end++ | go to the last frame of selected track |
| ++1++ | Enter **bounding-box** edit mode on selection |
| ++2++ | Enter **polygon** edit mode on selection  |
| ++3++ | Enter **head/tail/line** edit mode on selection |
| ++h++ or ++g++ | while in line mode, place head point next |
| ++t++ or ++y++ | while in line mode, place tail point next |
| ++escape++ | unselect, exit edit mode, exit merge mode |
| ++k++ | toggle keyframe for the current frame and selected track |
| ++i++ | toggle interpolation for the current range of the selected track |
| ++m++ | enter merge mode for on selection |
| ++shift+m++ | commit (finalize) merge for selected tracks. |
| ++g++ | create new group including the selected track |
| ++shift+enter++ | focus class select/text box on selected track in track list.  Press ++arrow-down++ to open all options.  Pres ++enter++ twice to accept an option.  Press ++escape++ to unfocus. |

The **Undo** button beside Save provides the same action in web and desktop.
Undo restores annotation creation, deletion, geometry, types, attributes, and
groups, including changes across cameras. Up to 20 edits are retained for the
current session. Saving does not clear history: undoing a saved edit creates a
new pending change to save. Loading another dataset or reloading annotations
clears history. Text fields keep their normal text undo behavior.

Stereo results are grouped with the edit that requested them. Undo is temporarily
unavailable while saving, predicting a segmentation, or completing stereo work.
Undo exits annotation editing so a pending tool preview cannot overwrite the
restored annotation. Viewer settings and camera registration are outside this history.

## Interactive Segmentation (Desktop only)

Available when a track or detection is in edit mode. See [Interactive Annotation](Interactive-Annotation.md).

| control    | description |
| ---------- | ------------|
| ++s++ | activate **Segment** (point-click segmentation) mode |
| Left Click | add foreground (include) point |
| ++shift++ + Left Click or Middle Click | add background (exclude) point |
| Right Click or ++enter++ | confirm segmentation and commit polygon |
| ++escape++ | cancel segmentation; clear points and restore previous polygon when editing |

## Adding new shortcuts

If you think a new shortcut or hotkey would be useful, [please send us feedback](Support.md).
