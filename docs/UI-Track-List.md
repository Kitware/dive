# Track List

![Track List Highlighted](images/UIView/TrackListHighlight.png)

## Track List Controls

![Track List](images/TrackList.png){ width=260px align=right }

The track list allows for selecting and editing tracks.  A selected track will look different depending on whether it's a single detection or a multi-frame track.

* ==:material-cog:== opens track creation settings
* ==:material-delete:=={ .error } deletes the checked tracks in the track list. When every listed track is checked, DIVE asks whether to delete the tracks above the current confidence threshold (what the list shows), the ones below it (hidden from the list), or all of them.
* ==:material-plus: Track/Detection== begins creation of a new annotation.

Clicking a track, or stepping through the list with ++arrow-up++ and ++arrow-down++, selects it. If the track isn't drawn on the current frame, because the frame is outside the track or in a gap between keyframes without interpolation, the view jumps to the track's closest visible frame.

In the bottom layout, click a track’s type to choose from the dataset types or type a new one. The field shows the current type as a placeholder. Press Escape to keep it.

![Editing a type in the bottom track list](images/UIView/BottomTrackType.png)

Turn on **Filter detections by frame** in the ==:material-cog:== settings to list only the tracks with a box on the current frame, interpolated ones included. Deleting all listed tracks then acts on those tracks only.

When [suppression](UI-Suppression.md) is enabled, detections covered by a suppression region on the current frame are omitted from this list (attribute-flagged detections remain listed).

<div style="clear: both;"/>

## Single Detection

![Track List Selected Detection](images/TrackListSelectedDetection.png){ width=260px align=right }

A track that spans a single frame.

* ==:material-delete:=={ .error } deletes the entire detection annotation
* ==:material-map-marker:== goes to the first frame of the detection
* ==:material-pencil-box-outline:== selects the detection and toggles edit mode.

!!! warning

    The ==:material-delete:=={ .error } button will remove the whole track if it's longer than a single detection.  To remove only the annotation on the current frame, use ==:material-vector-square-remove:==.

<div style="clear: both;"/>

## Multi-frame track

![Selected track with the current-frame delete action](images/UIView/RemoveTrackFrame.png){ width=260px align=right }

A track that spans multiple frames and has more options

* ==:material-delete:=={ .error } deletes the entire track
* ==:material-vector-square-remove:== removes the current keyframe and keeps the rest of the track. An interpolated box can still appear between the remaining keyframes. In a multi-camera dataset it applies to the selected camera.
* ==:material-call-split:== splits the track into 2 smaller tracks on the current frame.
* ==:material-star:== is filled in if the current frame annotation is a keyfame.  Clicking this will either remove the keyframe if it exists or make the current interpolated annotation a keyframe.
* ==:material-vector-selection:== turns interpolation on/off for the interval between keyframes.
* ==:material-chevron-double-left:== jumps to the first frame of track
* ==:material-chevron-left:== jumps to the previous keyframe
* ==:material-chevron-right:== jumps to the next keyframe
* ==:material-chevron-double-right:== jumps to the last frame of the track
* ==:material-pencil-box-outline:== selects the detection and toggles edit mode.

<div style="clear: both;"/>
