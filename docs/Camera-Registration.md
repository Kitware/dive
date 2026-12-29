# Camera Registration

Camera Registration works out how the cameras of a multicamera dataset line up, so a point in one image can be placed on another. DIVE uses it for the Aligned View, for linked pan and zoom, and to copy imported detections to other cameras. It is available on Web and Desktop.

Each registration joins a **pair** of cameras. One camera, marked with a star, is the **reference**. A camera is ready when its pairs connect it to the reference.

## Open the panel

Open the right sidebar and choose **Camera Registration** from its menu. You can also hover the aligned view button next to the camera menu and click ==Camera Registration==.

![Camera Registration panel](images/CameraRegistration/Panel.png){ width=300px align=right }

At the top, each camera is green when it is ready and orange when it still needs registration. Choose the pair to work on with **Camera A** and **Camera B**. The line below shows whether the pair has a transform, and how well it fits.

You can register a pair in three ways:

* Import a registration file from the viewer's ==Import== menu.
* Run [Auto Register](#auto-register).
* [Pick points by hand](#pick-points-by-hand).

## Auto Register

Auto Register matches features between the cameras and registers every pair in one job. It needs VIAME's **ALIGN-CAMERAS** add-on, and works on datasets with two or three cameras. Its buttons are hidden when the add-on isn't installed.

1. In the **Auto** row, click ==:material-play-circle-outline:==.
2. Set the number of frames, from 1 to 50. 10 to 20 is usually right.
3. Click ==Run==. DIVE saves the registration first, then starts the job.

![Auto Register dialog](images/CameraRegistration/AutoRegister.png){ width=420px }

DIVE spreads the frames evenly over the dataset. It uses only captures that every camera has. When file names carry [timestamps](Multicamera-data.md#aligned-playback-and-timestamps), it skips captures whose cameras are more than half a second apart.

Each pair is judged separately, so a camera with little texture, such as UV over ice, doesn't stop the other pairs from registering. This needs a VIAME build from 9 December 2026 or later. Older builds drop a frame for every pair when one camera has too little texture.

To match particular frames instead, go to each frame and click ==:material-playlist-plus:== to queue it. Then click ==:material-play:== next to the queue.

## Pick points by hand

1. Turn on **Edit points**, or click ==:material-plus:== in the **Manual** row.
2. Click a feature in one camera, then the same feature in the other.
3. Repeat until the pair has enough points for its **Transform type**. More points spread across the image give a better fit.

Drag a point to move it. Select one and press ++delete++ to remove it.

## Review the frames

The fit combines the points from every checked frame, both auto and manual.

* Uncheck a frame to leave it out of the fit without deleting its points.
* Click ==:material-target:== to go to a frame.
* The **rms** value shows how far a frame's points are from the combined fit. A high value marks a frame to check.

With three cameras and all three pairs registered, **Loop closure** shows how well the pairs agree with each other.

Under **Overlay**, choose **L → R** or **R → L** to draw one camera over the other and check the result.

## Save or delete

Click ==Save registration== to save every pair. DIVE asks before it replaces a registration that was already saved.

==Delete== removes the selected pair's points and transform. Other pairs are not affected. The saved registration changes when you save.

Desktop keeps the registration as `<camera>_to_<reference>_registration.json` files in the dataset's project folder. Web stores it with the dataset. On either one, you can download a registration file for each camera from the viewer's export menu.
