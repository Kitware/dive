# Query

Query finds objects across many datasets without annotating them first. There are two ways to search:

* **Search by example.** Show DIVE one example of what you are looking for, such as a box drawn around a fish, and it returns the most similar objects from your datasets, best matches first. Marking results as correct or incorrect improves the ranking, and the result can be saved as a simple model that finds the same kind of object in new data.
* **Text queries.** Type a description such as "crab" or "fish swimming near coral", and a model that understands words finds matching objects. Nothing needs to be prepared first.

Either way, the results can be saved as annotations, corrected, and used to [train a detector](Pipeline-Documentation.md#training).

| | DIVE Desktop | DIVE Web |
|----|----|----|
| Search by example, with refinement | Yes | Yes |
| Save a search model | Yes | No |
| Save results as annotations | Yes | No |
| Text queries | Yes | As pipelines only |

## Before you start

* **Desktop.** Search by example uses the video search tools included in a full VIAME install. If the Query page says that video search tools were not found, check the VIAME installation path in [Settings](Dive-Desktop.md#desktop-settings). Text queries need either the **SAM3** add-on, installed from the Add-Ons page, or a vision-language model served by [Ollama](https://ollama.com/download); the [text queries](#text-queries) section describes both.
* **Web.** Search must be enabled on the server by an administrator. See [notes for administrators](#notes-for-administrators). The SAM3 text query pipelines need the SAM3 add-on installed on the server, and the vision-language model ones need the server to reach an Ollama server.

## Search by example

Searching by example happens in four steps on the **Query** page. Open it from the **Query** tab at the top of DIVE Desktop.

### 1. Build an index

Before a dataset can be searched, DIVE has to look through it once and record what every object looks like. This record is called the **index**. Building it takes a while, but it only has to be done once per dataset, and every later search is fast.

1. Click **Index** at the top of the Query page. (Alternatively, select datasets in the **Library** and click **Index**.)
2. Add the datasets you want to search. You can search the library, add datasets one at a time or with **Select all**, and clear the list with **Remove all**. Each row shows whether that dataset is already indexed.
3. Choose how the index is made:

    | Choice | What it does | Use it when |
    |----|----|----|
    | *Around generic detections* | Finds objects with a general-purpose detector and records each one | **Start here if unsure.** Best for finding individual objects |
    | *Detection and tracking* | Finds objects and follows them from frame to frame, recording each track | Video where the same object appears over many frames |
    | *Around existing annotations* | Records the annotations the dataset already has | The dataset is already annotated and you want to search those annotations |
    | *Whole frames* | Records each frame as a whole, with no detector | Finding scenes or frames rather than objects, such as "frames with sand", or when the detector misses your objects |

4. Click **Build index**, or the build button on a single row. **Build index for N not indexed** builds every dataset on the list that is not indexed yet.

Builds run in the background and appear on the **Jobs** page, and the rows update as they finish. You can keep working while they run.

All datasets share one index. A dataset indexed here can also be searched from the [annotation viewer](#searching-from-the-annotation-viewer), and the other way round.

### 2. Run a search

Click **Query** at the top of the page and choose what to search from:

* **Image.** Click **Choose image…** and pick an image file. Drag a box around the object you want, or leave the image without a box to search for the whole image. Click **Search**.
* **Video.** Choose one of the datasets or a video file, enter a frame number and click **Show frame**. Drag a box around the object, or leave it without a box to search for the whole frame. Click **Search**.
* **An existing annotation.** Open a dataset in the annotation viewer and use its **Image Query** panel. See [searching from the annotation viewer](#searching-from-the-annotation-viewer).

By default only the datasets on the list are searched. Turn off **Only results from the listed datasets** to search everything in the index.

Results appear on the right as a grid of small pictures, with the closest matches first.

### 3. Refine the results

The first results are usually a mix of good and bad matches. To improve them:

1. Mark results as correct or incorrect with the buttons on each picture. Mark a few of each, including some from further down the list.
2. Click **Refine**. DIVE learns from your marks and re-orders the results.
3. Repeat until most of the top results are correct. A few rounds is usually enough.

**Hide reviewed** hides the results you have already marked, so you only see new ones.

Double click any result to open its dataset in the viewer at that frame. When you come back to the Query page, everything is as you left it: the example, the results, your marks and any unsaved edits.

### 4. Save a model or annotations

* **Save a model.** **Save model** keeps what DIVE learned from your marks as a model. The model then appears in the *trained* category of the pipeline menu (the **Run pipeline** button in the annotation viewer), so you can run it on other datasets like any detector. A saved model can also start a new search: click **Start from a saved model…** before searching.
* **Save annotations.** Click **Save** on the results toolbar to write the results to their datasets as annotations. This saves the results you marked correct, and any result you gave a type or whose box you edited. Results marked incorrect are only saved if you gave them a type. If the results overlap annotations a dataset already has, DIVE asks whether to keep the existing annotations, replace the overlapped ones, replace every annotation in those datasets, or discard the results. The [Review](Review.md) page explains these choices in more detail.

Saved annotations can be corrected in the viewer and used to [train a detector](Pipeline-Documentation.md#training), which is usually more accurate than a search model once enough annotations exist.

### Searching from the annotation viewer

Inside a dataset, the **Image Query** panel searches for objects like one you have already annotated. Open the context sidebar on the right of the viewer and choose **Image Query** from the panel dropdown.

1. Under **Search Index**, choose which indexed dataset to search, or search all of them. If nothing is indexed yet, click **Create index** (or **Build a new index**) to open the Index panel of the Query page with this dataset selected.
2. Select an annotation, then click one of the search buttons:
    * **Search from selected annotation** searches with the object as it looks on the current frame.
    * **Search from selected track** searches with up to six frames sampled along the whole track, which often finds more matches. On the Query page, redrawing the box or choosing **Use this frame only** goes back to a single frame.
    * **Search from image file...** and **Search with saved model (.svm)...** start the same searches as on the Query page.

The search opens on the Query page, where you refine and save the results as described above. Choosing a different dataset to search clears the previous results and marks so the next search starts fresh.

### Managing the index

The top of the **Index** panel lists everything in the shared index, one entry per video or image sequence. Rebuilding a dataset replaces its entry.

* **Remove from index** deletes one dataset's search data.
* **Delete entire index** removes the whole index.

Both ask for confirmation first, and neither touches your media or annotations. Deleting is disabled while index builds are waiting or running. The Index list is remembered when you leave the page, including builds still running and builds that failed.

### The 3D view

The cube button on the results toolbar switches from the grid to a **3D view** (off by default). It places the top results in space around your example: the example is in the centre, and results that look alike cluster together, with the closest matches nearest the centre. This can show at a glance whether the results fall into a few distinct groups.

* Drag to rotate, drag with the middle mouse button to move the view, and use the wheel to zoom. The reset button brings the example back to the centre.
* Choose how many top results to show, up to 1000.
* Click a result to mark it correct or incorrect, and double click to open it.
* To work on several results at once, hold Shift and drag a box over them (or turn on the box tool), then mark them all correct or incorrect, give them all a type, or delete them. Shift click adds or removes a single result.

Results are shown cropped to their box. Their positions come from projecting how each result's description differs from the example onto the three directions in which the shown results differ most.

## Text queries

A text query finds objects from a description in words. It needs no index, no examples and no annotations, which makes it a quick way to get a first set of annotations on new imagery. The Query page and the annotation viewer's text query tools are in DIVE Desktop; on the web, text queries are run as [pipelines](#text-query-pipelines).

Two kinds of model can answer a text query:

| Model | Gives | Good for | Needs |
|----|----|----|----|
| **SAM3** | Boxes, outlines (masks) and tracks, each with a confidence score | Objects with a simple name, such as "fish" or "crab" | The SAM3 add-on, installed from the Add-Ons page, and an NVIDIA GPU |
| **Vision-language model** | Boxes only, with no confidence score | Longer, more specific descriptions, such as "fish partly hidden behind coral" | [Ollama](https://ollama.com/download) running on this computer, with a model downloaded |

If a model is not installed, DIVE shows how to install it when you choose it. For a vision-language model this means installing Ollama, then downloading the model in a terminal with the `ollama pull` command DIVE shows (a download of several GB). Click **Check again** when it finishes.

### Text queries on the Query page

Choose **Text** on the Query page and type what to find, such as "fish, diver, net". DIVE looks at sampled frames of every listed dataset with SAM3 and shows each object it finds in the grid, with its label and score. You can change how often frames are sampled (**Every N frames**), the most frames looked at per dataset, the most objects kept per frame, and the lowest score shown.

Each result offers **Search the index for objects like this one**, which turns it into a [search by example](#2-run-a-search), and **Open in the annotation viewer**.

### Text queries in the annotation viewer

There are two ways to run a text query on the dataset you have open:

* **The Text Query button** in the editing toolbar (or the ++q++ key) opens a dialog. Choose the model, type a description, and click **Search**. With SAM3, the **Confidence threshold** slider sets how sure the model has to be before an object is kept. **Apply to all frames** runs the query on the whole dataset as a background job instead of only the current frame, and **Replace existing annotations** removes the annotations already there before adding the results.
* **The Text Query panel** in the context sidebar (choose **Text Query** from the panel dropdown) has the same choices, plus **Track results across frames** when applied to all frames. With a vision-language model it also has an **Ask** mode, described below.

The results are ordinary annotations: correct them, give them the types you want, and use them to [train a detector](Pipeline-Documentation.md#training). Results from a vision-language model have no confidence score, so there is no threshold to adjust, and they should be reviewed before use.

### Text query pipelines

The text query pipelines are in the *utilities* category of the pipeline menu, in both DIVE Desktop and DIVE Web. Choosing one asks for the description to search for, then runs it on the whole dataset as a job.

| Pipeline | What it does |
|----|----|
| `text query sam3 tracking` | Finds objects with SAM3 and follows them across frames, giving tracks with outlines |
| `text query sam3 no tracking` | Finds objects with SAM3 on each frame separately |
| `text query sam3 gridded` | Like the above, but looks at large images in overlapping pieces, which finds small objects better |
| `text query ollama vlm tracking` | Finds objects with a vision-language model and links them into tracks |
| `text query ollama vlm no tracking` | Finds objects with a vision-language model on each frame separately |

The SAM3 pipelines are only listed when the SAM3 add-on is installed (on the web, on the server). The vision-language model pipelines need an Ollama server with the model downloaded. How to word the description differs between the two: SAM3 expects short names of things, separated by commas for several kinds, while a vision-language model reads the whole description as written. [Writing a text query](https://viame.github.io/VIAME/sections/text_query_and_vlm.html#writing-a-text-query) explains both, and the rest of the [VIAME text query documentation](https://viame.github.io/VIAME/sections/text_query_and_vlm.html) describes their settings.

### Asking questions about an image

With a vision-language model chosen in the Text Query panel, **Ask** answers a written question, such as "What species is this?" or "Is it tagged?". Under **Ask about**, choose the current frame, the selected track on this frame, or the selected track over four sampled frames. Turn on **Extra thinking before answering** for harder questions; answers then take longer.

An answer can be saved on the track or detection as an attribute. Give the attribute a name (it starts as `vlm_answer`) and save the answer. An answer about several frames of a track can only be saved on the track.

## Search on the web

The web version's **Query** tab searches by example, with refinement. Saving models and saving results as annotations are only in DIVE Desktop. Text queries can be run on the web as [pipelines](#text-query-pipelines).

1. Choose an **Index method** (the same choices as on [desktop](#1-build-an-index)) and click **Choose dataset and build index**. Pick a video or image sequence; for multicamera data, pick one camera. Builds appear on the **Jobs** page, where you can follow their progress, read their logs or cancel them.
2. Select one or more finished indexes. Rebuilding a dataset makes a new version of its index rather than replacing the old one, so select the version you want to search. Your indexes are private to you, and building them does not change your media or annotations.
3. Choose an image or video file. For a video, move to the frame you want and click **Use current video frame**. Alternatively, **Use a dataset frame** picks a frame from data already in DIVE. Drag a box around the object, or search the whole image.
4. Click **Search**. The search runs as a job, and the results show as pictures with their scores and links to the matching frame of their dataset.
5. Mark results **Correct** or **Incorrect** and click **Refine using feedback** to run another round.

Returning from a result's viewer restores the search, the example, your marks and the results page in the same browser tab. Example images can be up to 10 MB, a search can use up to 32 indexes, and a search can be refined up to 20 times.

Each search stores its files in a private folder named `Query …` in your account. Delete the folders you no longer need in the Data browser to free their storage. A search that has been refined needs the indexes it started with: if one of them is deleted, start a new search.

## Reference

### Stereo and multicamera datasets

Selecting a stereo or multicamera dataset on the desktop Query page uses its first camera, in the configured display order. Query shows that camera by name and indexes its media and, for the *Around existing annotations* choice, its annotations. The other cameras are not indexed automatically. Results refer to the indexed camera, so their pictures and frame numbers match its media.

### Jobs and logs

Index builds appear on the **Jobs** page while they are preparing and running, with their dataset, indexing choice, live output and final result. If a build fails, expand its output to see why; the log is also saved as `runlog.txt` in the job's working folder. Builds waiting for the GPU appear under **Queued Jobs**. Builds that failed to start stay in the job history.

### Notes for administrators

Web search needs a pipeline worker with a VIAME that includes `configs/index.py`, file-based search index support and `viame.core.query_service`, along with the query and descriptor models. Older workers need to be upgraded before the page can be used.

All model work runs in the existing pipeline job queue, with the worker's GPU: building indexes, describing examples, searching and refining. The browser only decodes media and captures still frames. Users with private worker queues use those queues.

Each job downloads the selected indexes into its own temporary folder and starts its own query process. No process, GPU, PostgreSQL server or writable index is shared between users or kept between jobs. A refinement replays the original search and all earlier feedback against the same indexes, matching feedback by result rather than by process-local IDs. This adds start-up work to each round, but lets other jobs run between rounds and lets later rounds run on another worker.

Read permission on the source data is checked when a search is submitted, when its job starts, and before its results are published.
