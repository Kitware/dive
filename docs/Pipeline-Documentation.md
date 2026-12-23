---
hide:
  - navigation
---

# Pipelines and Training

Both web and desktop versions are capable of running canned pipelines and model training on your ground truth data.  This document is to help you decide which pipeline to run.

## Help me choose

[Contact our team](Support.md) if you need help choosing the right data analysis strategy.  Please upload some sample data to viame.kitware.com to allow us to better assist you.

## Detection

Best for a series of images that have no temporal relationship, such as arial photography of multiple scenes.  Also preferred if you only care about aggregate data for the dataset, such as max occurrences of an object per scene.

| Pipeline | Use case |
| -------- | -------- |
| <pre>arctic seal eo yolo</pre> | detector for color imagery |
| <pre>arctic seal ir yolo</pre>  | detector for infrared |
| <pre>em tuna</pre>  | detector for identifying individual features of tuna |
| <pre>fish without motion</pre>  | simple single-class fish detector |
| <pre>generic proposals</pre>  | generic object detector |
| <pre>motion</pre>  | detect regions of motion in video or time-series images |
| <pre>pengcam kw</pre>  | Penguin cam full-frame classifier |
| <pre>pengcam swfsc</pre>  | Penguin cam full-frame classifier |
| <pre>scallop and flatfish</pre>  | detector for benthic images |
| <pre>scallop and flatfish left</pre>  | detector for benthic images, process left half of each frame only |
| <pre>scallop netharn</pre>  | deep learning detector for benthic images |
| <pre>scallop netharn left</pre>  | deep learning detector for benthic images, process left half of each frame only |
| <pre>sea lion multi class</pre>  | detects bulls, cows, pups, etc |
| <pre>sea lion single class</pre>  | detector |

!!! note

    Some sea-lion **registration** add-on pipes expect an optional per-dataset **Metadata File** (typically a flight log) and may declare `# Metadata File:` / `# Image List Keys:` in the pipe header. Attach the sidecar at import on desktop or web; see [Pipe file headers](Pipeline-Import-Export.md#pipe-file-headers).
| <pre>sefsc bw group</pre>  | black-and-white fish detector (18 class, lower granularity) (oldest, v1) |
| <pre>sefsc bw species v2</pre>  | black-and-white fish species detector (updated, v2) |

## Tracking

Run full tracking pipelines on your data.  Appropriate for videos and image sequences that derive from a video.  Tracking involves first running a detection pipeline then performing detection linking to form connected object tracks.

> **Note** some trackers can perform differently on time-series data depending on the annotation framerate selected when you upload or import your dataset. Higher framerates take longer to process, but may produce better results.

| Pipeline | Use case |
| -------- | -------- |
| <pre>em tuna</pre>  | tracker |
| <pre>fish</pre>  | simple fish tracker |
| <pre>fish.sfd</pre>  | tracker |
| <pre>generic</pre>  | generic object tracker puts generic boxes around arbitrary objects |
| <pre>motion</pre>  | identifies moving object tracks |
| <pre>mouss</pre>  | tracker, trained with data from MOUSS (Modular Optical Underwater Survey System) |
| <pre>sefsc bw *</pre>  | same as above, but with tracking |

## Utility

An assortment of other types of utility pipelines.  Utility pipelines are named `utility_<name>.pipe` and are unique in that they _may_ take detections as inputs (but are not required to).  

| Pipeline | Use case |
| -------- | -------- |
| <pre>add segmentations watershed</pre>  | Transform existing bounding boxes into polygons |
| <pre>empty frame lbls {N}fr</pre> | Add an empty bounding box covering the whole media element for the purpose of adding full-frame classifier attributes. Unique tracks are created every N frames. |
| <pre>track user selections</pre> | Create tracks from user-initialized detection bounding boxes.  Draw a box on the first frame of a track, and the pipeline will continue tracking the selected object(s) |
| <pre>text query *</pre> | Find objects from a description in words, such as "fish" or "crab". DIVE asks for the description when the pipeline is chosen. See [text query pipelines](Query.md#text-query-pipelines) |

## Training

Run model training on ground truth annotations.  Currently, training configurations are available to do object detection, object classification, and full-frame classification.  Tracker training will be added in a future update.

* Full-frame classifiers can be trained on arbitrary multi-class labels.  It's helpful to start with `empty frame lbls` utility pipe and add type annotations to each generated frame.
* Object classifiers and detectors are trained on bounding boxes with arbitrary multi-class labels.

### Train, validation, and test splits

Datasets can optionally be labeled **Train**, **Validation**, or **Test** with the ==Split== menu in the data browser (web) after selecting them, or from the ==Split== column dropdown in the library (desktop), which applies to every selected dataset.  Labeled datasets show a colored chip in the list.  When training runs on a mix of labeled datasets, validation datasets are held out to monitor training, test datasets are excluded entirely and, once training finishes, the new model is run on them and scored; the metrics, plots and per-sequence detections land in `test_results/` inside the trained model folder.  Unlabeled datasets are used for training.  Without any labels, VIAME picks its own validation frames as before.

### Stereo and multicamera datasets

Stereo and multicamera datasets can be selected for training alongside single camera datasets.  When the selection includes one, the training menu asks which of its cameras to train on: **All cameras**, **Left camera only** or **Right camera only**.  Each camera trains as a dataset of its own, with that camera's images and annotations, and takes the split labeled on its dataset.  The left and right cameras are the ones named so (such as `left`, `leftCam` or `cam-right`); otherwise the first and last cameras in display order, never one named for the other side.  A single camera picked inside a multicamera dataset on web trains as that camera alone.  On desktop, stitched stereo (side-by-side frames) cannot be trained on until its cameras are imported as separate media.

### Overview

* SVM ([Support Vector Machine](https://en.wikipedia.org/wiki/Support-vector_machine)) configurations are usable with the smallest amount of ground-truth and train relatively quickly.
* [NetHarn](https://gitlab.kitware.com/computer-vision/netharn) is a pytorch deep learning framework that requires more input data: on the order of thousands of target examples.  There are two architectures used.  Netharn models can take up to several days to train.
    * Cascade Faster R-CNN (cfrnn) for training box detectors
    * Mask R-CNN for training pixel classification and box detection
    * ResNet (Residual Network) for training full frame or secondary object classifiers

### Options

![Training options dialog](images/TrainingMenu.png)

#### New Model Name

A recognizable name for the pipeline that results from the training run.

#### Configuration File

One of the configuration options in the table below.

#### Labels.txt file

This **optional** file controls the output classes that a newly trained model will generate.

* Use if you annotated using higher granularity labels (such as species names) and want to train a classifier using more
* Or you want to restrict your training session to only train on certain kinds of ground-truth data.

The following example `labels.txt` shows how to train a `FISH` classifier by combining `redfish` and `bluefish`, preserve the `ROCK` label, and omit every other label.

``` text
FISH redfish bluefish
ROCK
```

By default, all classes from all input datasets are preserved in the output model.

#### Use annotation frames only

By default, training runs include all frames from the chosen input datasets, and frames without annotations are considered negative examples.  If you choose to use annotated frames only, frames or images with zero annotations will be discarded.  This option is useful for trying to train on datasets that are only partially annotated.

#### Email progress reports to

This **optional** address receives reports from VIAME's training monitor while the run is in progress: a test message when training starts, validation statistics every few epochs, a notice when a possible error or deadlock is detected, and a final message saying whether the run finished normally.  A copy of the training output is kept as `train.log` in the run's output directory alongside the `monitor_status.log` trail.

Mail delivery is configured on the machine that runs training, not in DIVE.  Set `VIAME_SMTP_SERVER` (as `host:port`) and, when the server needs a login, `VIAME_SMTP_USER` and `VIAME_SMTP_PASSWORD` in the environment of DIVE Desktop or of the training worker.  On Linux a local `sendmail` is used when no server is set.  Without either, the reports are still written to the status trail in the output directory.  This option requires a VIAME build that includes the `viame monitor` tool.

#### Time limit in hours

**Optional**, on both web and desktop.  When the limit passes, training stops and keeps the best model it has so far, the same as [stopping early](#stopping-training-early).  The time counts from when training starts, not while the job waits in the queue.

* VIAME's trainer enforces the limit.  Configurations whose trainer has no timeout setting, such as the SVM and Detectron2 ones, ignore it.  A configuration that runs several trainers in a row applies the limit to each of them.
* **Web** servers have a maximum, shown in the field's label: 120 hours (5 days) unless an administrator changes it.  Larger values are refused, and jobs with an empty field get the maximum.  Because VIAME's trainer enforces it, it isn't a hard cutoff.
* Administrators set the maximum under **Admin → Jobs → Maximum Training Time**, or remove it by clearing the field.  A change applies to newly submitted jobs.
* **Desktop** has no maximum: an empty field means no limit.
* On desktop, [resuming](Dive-Desktop.md#resuming-training) an interrupted run gives it only the time its earlier runs left over.

![Maximum Training Time on the Admin page](images/StopTraining/admin-maximum.png)

### Stopping training early

A running training job can be stopped without losing its progress, on both web and desktop.  The trainer finishes its current step, keeps the best model so far, and the job then completes like any other training run.  Cancelling a job instead ends it without adding a model.

* **Web**: click ==:material-content-save-check-outline:== beside the job on the Jobs page.  Administrators can do the same for any user's job on the admin Jobs page.  The button can take about 30 seconds to appear once training starts, and the trainer about as long to receive the request.
* **Desktop**: click ==:material-content-save-check-outline: Stop and Keep Model== on the job in **Jobs → Job History**.

![Stop button on the web Jobs page](images/StopTraining/web-jobs.png)

![Stop and Keep Model in desktop Job History](images/StopTraining/desktop-job-history.png)

DIVE asks for confirmation first.  Once confirmed, a stop can't be taken back.  The button only appears when the job's trainer reports that it supports stopping early, which requires a VIAME build from December 8, 2026 or later.  Stopping before the trainer has saved its first checkpoint can leave no model to keep, and the job then fails.

### Configurations

| Configuration | Availability | Use Case |
| ------------- | ------------ | -------- |
| detector_default | both | alias: train detector netharn cfrnn |
| [detector_netharn_cfrnn](https://github.com/VIAME/VIAME/blob/master/configs/pipelines/train_detector_netharn_cfrnn.conf) | both | |
| [detector_netharn_mask_rcnn](https://github.com/VIAME/VIAME/blob/master/configs/pipelines/train_detector_netharn_mask_rcnn.conf) | both | |
| [detector_svm_over_generic_detections](https://github.com/VIAME/VIAME/blob/master/configs/pipelines/train_detector_svm_over_generic_detections.conf) | both | general purpose svm |
| [detector_svm_over_fish_detections](https://github.com/VIAME/VIAME/blob/master/configs/pipelines/train_detector_svm_over_fish_detections.conf) | both | fish svm |
| frame_classifier_default | both | alias: frame classifier netharn resnet |
| [frame_classifier_netharn_resnet](https://github.com/VIAME/VIAME/blob/master/configs/pipelines/train_frame_classifier_netharn_resnet.conf) | both | full-frame |
| [frame_classifier_svm_overn_resnet](https://github.com/VIAME/VIAME/blob/master/configs/pipelines/train_frame_classifier_svm_over_resnet.conf) | both | full-frame |
| object_classifier_default | both | alias: netharn resnet object classifier |
| [object_classifier_netharn_resnet](https://github.com/VIAME/VIAME/blob/master/configs/pipelines/train_object_classifier_netharn_resnet.conf) | both | |
| yolo | desktop only | can train, but resulting model **is not runnable with desktop** yet |

## Editing pipelines

DIVE Desktop can change a pipeline's settings and add stages to it without opening the `.pipe` file by hand.  Open the ==Pipelines== tab and click ==Edit pipelines==, or click the pencil next to one of your models in the ==Models== tab.

* **Parameters** lists each process in the pipeline with its settings.  ==Common parameters only== narrows the list to the values people usually tune, such as thresholds, scales and model files; turn it off or use the search box to reach every setting.
* A setting that comes from a shared file the pipeline includes (for example the default tracker) is changed for this pipeline only: DIVE writes an override into the pipeline's own file and leaves the shared file alone.  The small undo button next to an overridden value removes the override.
* ==Add tracker== links a detector's output into tracks, using one of VIAME's shared trackers or the tracker from one of your own pipelines.
* ==Add classifier== inserts a second model that re-scores the class of each detection, taken from an existing pipeline or from a deployed NetHarn model file you choose.
* **Text** shows the whole file for anything the form does not cover.

There are two ways to keep your edits:

* ==Save== writes over the pipeline's file.  DIVE keeps the unedited version, and ==Restore original== brings it back.  Pipelines shipped with VIAME or an add-on are replaced when VIAME or the add-on is reinstalled, which drops edits saved this way.
* ==Save as new pipeline== leaves the pipeline you started from untouched and adds the edited one to your own pipelines (the **trained** category).  This is available for detectors, trackers and your own pipelines.  Model files are not copied, so the new pipeline keeps working only while the models it refers to stay where they are.

### Stereo and multi-camera versions

==Stereo / multi-camera== turns a single-camera detector or tracker into one that runs on several cameras, and saves it as a new pipeline of yours.  Every stage of the pipeline, with the settings and any tracker or classifier you have added, is repeated for each camera.

* **Stereo pair with measurement** runs on the left and right cameras, then pairs the two cameras' results and measures them using the dataset's stereo calibration.  A detector pipeline produces one single-frame track per matched left/right detection; a tracker pipeline pairs whole tracks, either by box overlap (any detector) or by head and tail keypoints (detectors that produce them).  Lengths need head and tail keypoints when tracks are paired.  The new pipeline is listed under **Stereo** and offered for stereo datasets.
* **2 cameras** and **3 cameras** run the pipeline on each camera on its own and write one result per camera.  The cameras are kept on the same frames.  The new pipeline is listed under **2-cam** or **3-cam** and offered for multi-camera datasets with that many cameras.

The new pipeline is a single self-contained file: the shared files the original included are written into it, so later changes to those shared files do not reach it.  It can be opened in the editor like any other pipeline, where each camera's stages appear separately (`detector1`, `detector2`, ...) along with the stereo `measurer`.  Delete it from the ==Models== tab.

Pipeline editing is not available in DIVE Web.

## Pipeline Import and Export

Pipelines created outside of VIAME Web can be upload and shared with other users.  See [Pipeline Import and Export](Pipeline-Import-Export.md) for upload steps and [pipe file headers](Pipeline-Import-Export.md#pipe-file-headers) (including `# Metadata File:` and `# Image List Keys:`).

## Evaluating pipeline output

After running a detector or tracker pipeline, use [Scoring](Scoring.md) to compare the pipeline annotations against ground truth. On web, keep labels and model output in separate [annotation sets](Annotation-Sets.md) (for example `groundTruth` vs `default`) and score them from the **Scoring** tab.
