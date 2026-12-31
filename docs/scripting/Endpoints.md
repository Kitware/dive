# GirderClient and DIVE REST Endpoints

DIVE can be interacted with programatically utizing both Girder and DIVE endpoints to upload data/download data modify annotations and run pipelines/training.

## Main DIVE Endpoints

Open `/api/v1` on your DIVE server to browse the Swagger documentation for its Girder endpoints.

### dive_dataset/

Operating directly on  DIVE datasets for higher level information about the media, attributes and configuration.

#### `dive_dataset/`
- **Method:** GET
- **Usage:** List DIVE datasets in the system that the current user has access to.  By default it uses a limit of 50 to prevent listing a large number of datasets

#### `dive_dataset/`
- **Method:** POST
- **Usage:** This endpoint is used to create a new dataset in the system, by generating a clone of an existing DIVE dataset.

#### `dive_dataset/export`
- **Method:** GET
- **Usage:** This endpoint is used to export the entire dataset, including annotations and media files, in a specified format.  It will export the data in a zip file.  The input parameter of folderIds in an array of DIVE dataset FolderIds

#### `dive_dataset/{id}/configuration`
- **Method:** GET
- **Usage:** Gets the configuration for the DIVE dataset Id and returns a JSON file for downloading that contains the configuration options/

### dive_annotation/

Operating on the Annotations for a specific DIVE Dataset Id.  These incloude getting and modification of the DIVE Dataset annotation values.

#### `dive_annotation/track`
- **Method:** GET
- **Usage:** This endpoint is used to get detailed information about specific tracks within a dataset, including their attributes and associated detections.  There are options to retrieve the annotations at specific revisions
- **Query parameters:** `revision` (optional), `set` (optional string). Omit `set` for the default annotation collection.

#### `dive_annotation/track/authors`
- **Method:** GET
- **Usage:** Lists each track visible at a revision (latest by default) with the revision that saved it and that revision's author. Each row has `id`, `begin`, `end`, `featureCount`, `rev_created`, `author_id`, `author_name`, `created` and `description`. A `description` of `save` is a manual edit in the annotator; `Import ...` is an uploaded file or pipeline output. A save rewrites the whole track, so the author is the last user to change the track, not necessarily the creator of every detection. Paged with `limit`/`offset` and returns the total in the `Girder-Total-Count` header. For ops dumps that need full history, feature frames, or image-name mapping, see the Mongo sample script in `samples/scripts/userEdits/`.
- **Query parameters:** `revision` (optional), `set` (optional string), `limit`, `offset`, `sort`.

#### `dive_annotation/group`
- **Method:** GET
- **Usage:** Same as `dive_annotation/track`, but returns group annotations. Supports `revision` and `set` query parameters.

#### `dive_annotation/sets`
- **Method:** GET
- **Usage:** Returns the list of named annotation set strings that exist for the dataset (excluding the default collection).

#### `dive_annotation/revision`
- **Method:** GET
- **Usage:** This endpoint is used to access the list of revisions for annotations.  I.E everytime a user modified the annotations through a pipeline or through saving changes
- **Query parameters:** `set` (optional string) limits the revision log to changes made while editing that set.

#### `dive_annotation/rollback`
- **Method:** POST
- **Usage:** Rolls back the Annotations to a specific revision version

#### `dive_annotation`
- **Method:** PATCH
- **Usage:** This endpoint is used to modify existing annotations, such as updating track information or adding new attributes.
- **Body:** Include optional `set` in the JSON body to target a named annotation set. Omit `set` for the default collection. See [Annotation Sets](../Annotation-Sets.md).


####  `dive_annotation/export`
- **Method:** GET
- **Description:** Exports annotations for a given dataset.
- **Usage:** This endpoint is used to export annotations in a specified format (e.g., CSV, JSON) for a dataset.  This endpint is different from dive_annotation/track because it returns a file rather than direct JSON like dive_annotation/track does.

### dive_rpc/

These are remote procedural calls to run jobs or perform actions that may be a bit longer running than simple request.  This is where pipelines and training will be run or the initial transcoding for videos/images can be kicked off.

####  `dive_rpc/postprocess/{id}`
- **Method:** POST
- **Usage:** This endpoint is used to trigger postprocessing tasks on a dataset.  It is a requirement that after new data is uploaded this endpoint is called to transcode data and process any uploaded CSV or JSON files to generate attributes and the base annotations.  After uploading any data this endpoint should be called with `skipJobs = True` to process the annotation file and update the attributes.
- **Parameters:** Optional `set` directs imported annotation files into a named set instead of default.

#### `dive_rpc/pipeline`
- **Method:** POST
- **Usage:** This endpoint is used to execute a specified pipeline on a dataset, which can include tasks like object detection, tracking, and classification. Uploaded pipelines, and `kwiverParams` that the pipeline doesn't offer, return a 403 error unless you are in the [uploaded pipelines group](../Pipeline-Import-Export.md#who-can-run-uploaded-pipelines-web).

####  `dive_rpc/train`
- **Method:** POST
- **Usage:** This endpoint is used to train a machine learning model using the annotations and media in a dataset, allowing for the creation of custom models for specific tasks.
- **Body:** `folderIds`, and optionally `labelText`, `fineTuneModel`, `trainingCameras` (`all`, `left` or `right`) and `timeLimitHours`. `timeLimitHours` must be a positive number, no larger than the server's maximum (`maxTrainingHours` from `GET dive_configuration`; `null` means no maximum). Leave it out to use the maximum. See [Time limit in hours](../Pipeline-Documentation.md#time-limit-in-hours).

#### `dive_rpc/train/{id}/stop`
- **Method:** PUT
- **Usage:** Asks a running training job to stop after its current step and keep the best model so far. `id` is the job ID. Requires write access to the job. Returns a 400 error if the job isn't running or its trainer doesn't support stopping early.

#### `dive_rpc/train/{id}/stop_supported`
- **Method:** PUT
- **Usage:** Used by the training worker, while the job's trainer can stop early, to report that and to check for a stop request. Returns `stopRequested`. It accepts only the job's own token, so it can't be called with a user login or API key.

#### `dive_rpc/train/{id}/output`
- **Method:** POST
- **Usage:** Used by the training worker to record which files the job produced, so that everyone with access can run the model. It accepts only the job's own token and key, so it can't be called with a user login or API key.

#### `dive_rpc/score`
- **Method:** POST
- **Usage:** Runs the VIAME scoring tool to compare computed annotations against ground truth. Body fields: `pairs` (array of `{ computed, truth }` sources with `datasetId` and optional `set`, `revision`, or `file`), `params` (IoU, confidence, match mode, tracking, sweep options), and optional `title`. Returns a Girder job. See [Scoring](../Scoring.md).

### dive_configuration/

Server-wide settings. Changing them requires an administrator.

#### `dive_configuration/max_training_hours`
- **Method:** PUT
- **Usage:** Sets the maximum hours a training job may run, for jobs submitted from then on. The default is 120 (5 days).
- **Body:** `{ "maxTrainingHours": 72 }`, or `null` for no maximum. Returns the new value.

### dive_scoring/

Stored scoring results (metrics JSON in each dataset's auxiliary folder).

#### `dive_scoring`
- **Method:** GET
- **Usage:** Lists scoring result summaries for all datasets the current user can read.

#### `dive_dataset/{id}/scoring`
- **Method:** GET
- **Usage:** Lists scoring results stored on one dataset.

#### `dive_dataset/{id}/scoring/{resultId}`
- **Method:** GET
- **Usage:** Loads the full scoring result JSON (metrics, matches, sweep curves).

#### `dive_dataset/{id}/scoring/{resultId}`
- **Method:** DELETE
- **Usage:** Deletes a stored scoring result.

#### `dive_dataset/{id}/scoring_sources`
- **Method:** GET
- **Usage:** Returns annotation sets, revisions, and auxiliary files available as scoring inputs for the dataset.
