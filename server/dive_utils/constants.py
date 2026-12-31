import re

SETTINGS_CONST_JOBS_CONFIGS = 'jobs_configs'
BRAND_DATA_CONFIG = 'brand_data_config'
INSTALLED_ADDONS_CONFIGS = 'installed_addons'
JOBS_DISABLED_CONFIG = 'jobs_disabled_config'
# Progress of a container update; kept by dive_server.container_updates
CONTAINER_UPDATE_STATE = 'container_update_state'
DEFAULT_JOBS_DISABLED_MESSAGE = (
    'Updates will be happening soon, we are disabling jobs until after the updates'
)
# Admin setting: maximum hours a training job may run once it starts
MAX_TRAINING_HOURS_CONFIG = 'max_training_hours_config'
DEFAULT_MAX_TRAINING_HOURS = 120.0  # 5 days
# Admin setting: the group whose members may run pipelines and models that users uploaded
UPLOADED_PIPELINES_GROUP_CONFIG = 'uploaded_pipelines_group_config'
# When this server first recorded the files of earlier trained pipelines. Not shown to admins.
TRAINED_FILES_START_CONFIG = 'trained_files_start_config'
# Largest training time limit that fits a 32-bit integer in the trainer, about 68 years
MAX_TRAINING_TIMEOUT_SECONDS = 2**31 - 1

ImageSequenceType = "image-sequence"
VideoType = "video"
LargeImageType = "large-image"
MultiType = "multi"
# Media types a pipeline run feeds to KWIVER as a line-separated image list.
# Large-image datasets are ordinary image files on disk -- girder's large-image
# conversion only adds tile views alongside them, so only the viewer needs the
# tile endpoints; the runner reads the same files an image sequence would.
ImageListTypes = (ImageSequenceType, LargeImageType)
DefaultVideoFPS = -1
JsonMetaCurrentVersion = 1

# Optional per-dataset role in a training run; unlabeled datasets train.
TrainingSplits = ('train', 'validation', 'test')
SettingsCurrentVersion = 1
AnnotationsCurrentVersion = 2

webValidImageFormats = {"png", "jpg", "jpeg"}
validImageFormats = {*webValidImageFormats, "sgi", "bmp", "pgm"}
validVideoFormats = {
    "mp4",
    "webm",
    "avi",
    "mov",
    "wmv",
    "mpg",
    "mpeg",
    "mp2",
    "ogg",
    "flv",
}
validLargeImageFormats = {
    "nitf",
    "tif",
    "tiff",
    "ntf",
    "vrt",
    "r0",
    "r1",
    "r2",
    "r3",
    "r4",
    "r5",
    "r6",
}
allValidLargeImageFormats = {*validImageFormats, *validLargeImageFormats}


videoRegex = re.compile(r"(\." + r"|\.".join(validVideoFormats) + ')$', re.IGNORECASE)
imageRegex = re.compile(r"(\." + r"|\.".join(validImageFormats) + ')$', re.IGNORECASE)
largeImageRegEx = re.compile(r"(\." + r"|\.".join(validLargeImageFormats) + ')$', re.IGNORECASE)
tiffSequenceRegex = re.compile(r'\.tiff?$', re.IGNORECASE)
allLargeImageRegEx = re.compile(
    r"(\." + r"|\.".join(allValidLargeImageFormats) + ')$', re.IGNORECASE
)
safeImageRegex = re.compile(r"(\." + r"|\.".join(webValidImageFormats) + ')$', re.IGNORECASE)
csvRegex = re.compile(r"\.csv$", re.IGNORECASE)
jsonRegex = re.compile(r"\.json$", re.IGNORECASE)
ymlRegex = re.compile(r"\.ya?ml$", re.IGNORECASE)
zipRegex = re.compile(r"\.zip$", re.IGNORECASE)
npzRegex = re.compile(r"\.npz$", re.IGNORECASE)
# Stereo/multicam calibration uploads (aligned with dive-common calibrationFileTypes)
stereoCalibrationRegex = re.compile(r"\.(?:npz|json|cam|yml|zip)$", re.IGNORECASE)
# Optional per-dataset metadata file uploads (aligned with dive-common metadataFileTypes)
metadataFileRegex = re.compile(r"\.(?:json|txt|csv)$", re.IGNORECASE)
metaRegex = re.compile(r"^.*\.?(meta|config)\.json$", re.IGNORECASE)
# A KWCOCO species list travels beside the media as configuration, not as annotations.
# Kept separate from metaRegex: the zip-import meta discovery and the desktop
# exported-dataset test both key off that pattern and must not see a species list.
speciesRegex = re.compile(r"^.*\.?species\.json$", re.IGNORECASE)
# The VIAME TXT/CSV spellings of a species list. These need the ".species" to be its own name
# segment, so an annotation file such as "allspecies.csv" is never mistaken for a list.
speciesTextRegex = re.compile(r"(^|[./\\])species\.(txt|csv)$", re.IGNORECASE)
# .json or .csv file
possibleAnnotationRegex = re.compile(r"\.(json|csv)$", re.IGNORECASE)

ImageMimeTypes = {
    "image/png",
    "image/jpeg",
    "image/tiff",
    "image/bmp",
    "image/x-portable-anymap",
    "image/x-portable-bitmap",
    "image/x-portable-graymap",
    "image/x-rgb",
}

VideoMimeTypes = {
    # web-safe
    "video/webm",
    "video/mp4",
    # avi
    "video/avi",
    "video/msvideo",
    "video/x-msvideo",
    "video/x-ms-wmv",
    # mov
    "video/quicktime",
    # mpeg
    "video/mpeg",
    "video/x-mpeg",
    "video/x-mpeq2a"
    # ogg
    "video/ogg",
    # flv
    "video/x-flv",
}

LargeImageMimeTypes = {
    "image/geotiff",
    "image/tiff",
    "image/x-tiff",
    "image/nitf",
    "image/ntf",
}

# Metadata markers
DatasetMarker = "annotate"
PublishedMarker = "published"
SharedMarker = "shared"
ProcessedMarker = "processed"
ForeignMediaIdMarker = "foreign_media_id"
TrainedPipelineMarker = "trained_pipeline"
# Folder field, not metadata: the files a training job produced (dive_server.trained_pipelines)
TrainedFilesField = "dive_trained_files"
TypeMarker = "type"
SubTypeMarker = "subType"
MultiCamMarker = "multiCam"
CalibrationItemIdMarker = "calibrationItemId"
JsonCalibrationItemIdMarker = "jsonCalibrationItemId"
CalibrationOriginalNameMarker = "calibrationOriginalName"
CalibrationConversionErrorMarker = "calibrationConversionError"
# Girder item meta: original stereoscopic calibration upload (npz, yml, etc.)
CalibrationFileMarker = "calibrationFile"
# Optional per-dataset metadata file (folder marker points at a Girder item id;
# the owning folder carries the locator). Applies to single and multicam.
MetadataFileItemIdMarker = "metadataFileItemId"
MetadataFileOriginalNameMarker = "metadataFileOriginalName"
# Girder item meta: marks an item as a frame-metadata attachment for Girder UI.
FrameMetadataFileMarker = "frameMetadata"
# Girder item meta: JSON camera-rig used for calibration display
JsonCalibrationFileMarker = "jsonCalibrationFile"
AssetstoreSourceMarker = "import_source"
AssetstoreSourcePathMarker = "import_path"
MarkForPostProcess = "MarkForPostProcess"
FPSMarker = "fps"
OriginalFPSMarker = "originalFps"
OriginalFPSStringMarker = "originalFpsString"
ConfidenceFiltersMarker = "confidenceFilters"
ImageEnhancementsMarker = "imageEnhancements"
AnnotationFileFutureProcessMarker = "importAnnotationFile"

# Other constants
TrainedPipelineCategory = "trained"
StereoPipelineMarker = "stereo"
MultiCamPipelineMarkers = ("2-cam", "3-cam")

# The name of the folder where any user specific data should be stored
# (created as a folder of that user)
ViameDataFolderName = "VIAME"
# The name of the subfolder for training results
TrainingOutputFolderName = "VIAME Training Results"
# Admin annotation inventory reports (created under the running admin's user)
AnnotationStatsFolderName = "Stats"
AnnotationStatsLatestFileName = "annotation-stats-latest.json"
# The name of the source folder holding zip backups
SourceFolderName = "source"
# The name of the auxiliary folder
AuxiliaryFolderName = "auxiliary"
# the name of the configuration file (legacy meta.json is still accepted on read)
ConfigFileName = "config.json"
LegacyConfigFileName = "meta.json"
# Exported multicam datasets include this file at the dataset root (see crud_dataset export).
MultiCamJsonFileName = "multiCam.json"

# job constants
JOBCONST_DATASET_ID = 'dataset_id'
JOBCONST_PARAMS = 'params'
# Set on a running training job to make it stop and keep its best model
JOBCONST_STOP_TRAINING = 'dive_stop_training'
# Set by the worker once the job's trainer reports that it honours a stop request
JOBCONST_STOP_SUPPORTED = 'dive_stop_supported'
# Hash of the key a training job needs to record the files it produced
JOBCONST_OUTPUT_KEY_HASH = 'dive_output_key_hash'
# Task message header that carries the key itself to the worker
OUTPUT_KEY_HEADER = 'dive_output_key'
# Where `viame train` works, relative to its cwd, and the file that stops it
TrainingDirectoryName = 'deep_training'
TrainingStopFileName = 'stop_training'
# Written by trainers that watch for the stop file
TrainingStopSupportedFileName = 'stop_training_supported'
JOBCONST_CREATOR = 'creator'


AddonsListURL = 'https://github.com/VIAME/VIAME/raw/main/cmake/download_viame_addons.csv'
OnnxListURL = 'https://github.com/VIAME/VIAME/raw/main/cmake/download_viame_onnx.csv'

TrainingModelExtensions = (".zip", ".pth", ".pt", ".py", ".weights", ".wt", ".ckpt")
MISALGINED_MARKER = "VideoMisaligned"
# Worker liveness fields on a job document, written through PUT job/:id/dive_heartbeat
JOBCONST_HEARTBEAT = 'dive_heartbeat'
JOBCONST_ATTEMPTS = 'dive_attempts'
JOBCONST_REAPED = 'dive_reaped'
# A job's tokens expire this long after the job was scheduled or after its last
# heartbeat, whichever is later. It bounds how long a task can wait in a queue
# or for a redelivery, not how long it can run.
JOB_TOKEN_LEASE_DAYS = 30
# Header a worker sends its task's user token in, so a heartbeat renews it too
JOB_CLIENT_TOKEN_HEADER = 'Dive-Client-Token'
