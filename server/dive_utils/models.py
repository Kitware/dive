from datetime import datetime
from typing import Any, Dict, List, Optional, Set, Tuple, Union

from bson.objectid import ObjectId
from pydantic import BeforeValidator, ConfigDict, Field, StrictStr, ValidationInfo, field_validator
from typing_extensions import Annotated, Literal

from dive_utils import constants, types
from dive_utils.base_model import DiveModel, LaxInt, LaxStr

# Accepts anything bson can read as an id and stores an ObjectId.
PydanticObjectId = Annotated[Any, BeforeValidator(ObjectId)]


class GeoJSONGeometry(DiveModel):
    type: str
    # support point, line, or polygon,
    coordinates: Union[List[float], List[List[float]], List[List[List[float]]]]


class GeoJSONFeature(DiveModel):
    type: str
    geometry: GeoJSONGeometry
    # Always stored as strings, whatever the client sent.
    properties: Dict[str, LaxStr]


class GeoJSONFeatureCollection(DiveModel):
    type: str
    features: List[GeoJSONFeature]


class Feature(DiveModel):
    """Feature represents a single detection in a track."""

    frame: LaxInt
    flick: Optional[LaxInt] = None
    bounds: List[LaxInt]
    attributes: Optional[Dict[str, Any]] = {}
    geometry: Optional[GeoJSONFeatureCollection] = None
    head: Optional[Tuple[float, float]] = None
    tail: Optional[Tuple[float, float]] = None
    fishLength: Optional[float] = None
    interpolate: Optional[bool] = None
    keyframe: Optional[bool] = None
    notes: Optional[List[str]] = None


class BaseAnnotation(DiveModel):
    begin: Optional[LaxInt] = None
    end: Optional[LaxInt] = None
    id: LaxInt
    confidencePairs: List[Tuple[LaxStr, float]] = Field(default_factory=lambda: [])
    attributes: Dict[str, Any] = Field(default_factory=lambda: {})
    meta: Optional[Dict[str, Any]] = None

    def exceeds_thresholds(self, thresholds: Dict[str, float], typeFilter: Set[str] = None) -> bool:
        defaultThresh = thresholds.get('default', 0)

        # Check if there is any confidence value that exceeds the threshold
        exceeds_default_threshold = False
        for field, confidence in self.confidencePairs:
            if confidence >= thresholds.get(field, defaultThresh):
                if (
                    typeFilter and field in typeFilter
                ):  # field is in the set and confidence > threshold
                    exceeds_default_threshold = True
                elif (
                    typeFilter
                ):  # if typeFilter has a set and the field isn't in it we return false
                    exceeds_default_threshold = False
                elif (
                    not typeFilter
                ):  # if no typeFilter we return true based on confidence > threshold
                    exceeds_default_threshold = True
            else:
                exceeds_default_threshold = False
            if exceeds_default_threshold:
                return True

        return False

    def __hash__(self):
        return self.id


class Track(BaseAnnotation):
    begin: LaxInt
    end: LaxInt
    features: List[Feature] = Field(default_factory=lambda: [])

    @field_validator('features')
    @classmethod
    def validateFeatures(cls, v: List[Feature], info: ValidationInfo):
        if len(v) > 0:
            trackId = info.data.get('id')
            begin = info.data.get('begin')
            end = info.data.get('end')
            if v[0].frame != begin:
                raise ValueError(
                    f'trackId={trackId} begin={begin} does not match features[0]={v[0].frame}'
                )
            if v[-1].frame != end:
                raise ValueError(
                    f'trackId={trackId} end={end} does not match features[-1]={v[-1].frame}'
                )
        return v


class GroupMember(DiveModel):
    ranges: List[List[LaxInt]]


class Group(BaseAnnotation):
    # Mongo keys must be strings, but the members key is an int.
    # The client is responsible for converting it.
    members: Dict[str, GroupMember]


class TrackItemSchema(Track):
    dataset: PydanticObjectId
    set: Optional[str] = None
    rev_created: LaxInt = 0
    rev_deleted: Optional[LaxInt] = None


class GroupItemSchema(Group):
    dataset: PydanticObjectId
    set: Optional[str] = None
    rev_created: LaxInt = 0
    rev_deleted: Optional[LaxInt] = None


class RevisionLog(DiveModel):
    dataset: PydanticObjectId
    author_id: PydanticObjectId
    author_name: str
    revision: LaxInt
    additions: LaxInt = 0
    deletions: LaxInt = 0
    created: datetime = Field(default_factory=datetime.utcnow)
    description: Optional[str] = None
    set: Optional[str] = None
    # Seconds the pipeline behind these annotations ran for; None when unknown.
    execTime: Optional[float] = None


class NumericAttributeOptions(DiveModel):
    type: Literal['combo', 'slider']
    range: Optional[List[float]] = None
    steps: Optional[float] = None


class StringAttributeOptions(DiveModel):
    type: Literal['locked', 'freeform']


class RenderingDisplayDimension(DiveModel):
    type: Literal['px', '%', 'auto']
    val: float


class RenderingAttributes(DiveModel):
    typeFilter: List[str]
    selected: Optional[bool] = None
    hideEmpty: Optional[bool] = None
    displayName: str
    displayColor: str
    displayTextSize: float
    valueColor: str
    valueTextSize: float
    order: LaxInt
    location: Literal['inside', 'outside']
    corner: Optional[Literal['SW', 'SE', 'NW']] = None
    box: bool
    boxColor: str
    boxThickness: float
    boxBackground: Optional[str] = None
    boxOpacity: Optional[float] = None
    layout: Literal['vertical', 'horizontal']
    displayWidth: RenderingDisplayDimension
    displayHeight: RenderingDisplayDimension


class Attribute(DiveModel):
    belongs: Literal['track', 'detection']
    datatype: Literal['text', 'number', 'boolean']
    values: Optional[List[LaxStr]] = None
    valueColors: Optional[Dict[str, str]] = None
    name: str
    key: str
    color: Optional[str] = None
    user: Optional[bool] = None
    editor: Optional[Union[NumericAttributeOptions, StringAttributeOptions]] = None
    render: Optional[RenderingAttributes] = None


class CustomStyle(DiveModel):
    color: Optional[str] = None
    strokeWidth: Optional[float] = None
    opacity: Optional[float] = None
    fill: Optional[bool] = None
    showLabel: Optional[bool] = None
    showConfidence: Optional[bool] = None


class AttributeMatch(DiveModel):
    op: Optional[
        Literal['=', '≠', '>', '<', '>=', '<=', 'range', 'in', 'rangeFilter', 'contains']
    ] = None
    val: Any = None
    userDefined: Optional[bool] = None
    range: Optional[List[float]] = None


class AttributeTrackFilter(DiveModel):
    typeFilter: Optional[List[str]] = None
    name: str
    attribute: str
    type: Literal['track', 'detection']
    ignoreUndefined: Optional[bool] = None
    filter: AttributeMatch
    enabled: Optional[bool] = None
    primaryDisplay: Optional[bool] = None


class CorrespondencePoint(DiveModel):
    id: LaxInt
    a: Tuple[float, float]
    b: Tuple[float, float]


class CameraObservation(DiveModel):
    """The correspondence points contributed by one image pair of a camera
    pair (registration format v2). The image names are the identity; ``frame``
    is a dataset-local index the client re-resolves from them at load time.
    ``source`` is the producer id ('manual' for hand-picked, else a matcher
    id like 'minima_loftr'); ``stats`` are free-form producer quality
    statistics preserved verbatim.
    """

    imageA: str
    imageB: str
    frame: Optional[LaxInt] = None
    enabled: bool = True
    source: str = 'manual'
    stats: Optional[Dict[str, Any]] = None
    points: List[CorrespondencePoint]


class PairHomography(DiveModel):
    AtoB: List[List[float]]
    BtoA: List[List[float]]


CameraTransformType = Literal['translation', 'rigid', 'similarity', 'affine', 'homography']
TypeHierarchy = Dict[StrictStr, StrictStr]

# Sensor modality of a multicam camera; see dive_tasks.multicam_pipeline.CAMERA_ROLE_ALIASES.
CameraRole = Literal['eo', 'ir', 'uv']

TrainingSplit = Literal['train', 'validation', 'test']


class TaxonomySource(DiveModel):
    aphiaId: LaxInt
    scientificName: StrictStr
    rank: StrictStr


class MetadataMutable(DiveModel):
    version: LaxInt = (
        constants.JsonMetaCurrentVersion
    )  # maintain compatibility with desktop for the subset of fields that overlap.
    customTypeStyling: Optional[Dict[str, CustomStyle]] = None
    customGroupStyling: Optional[Dict[str, CustomStyle]] = None
    confidenceFilters: Optional[Dict[str, float]] = None
    timeFilters: Optional[List[LaxInt]] = None
    imageEnhancements: Optional[Dict[str, Any]] = None
    attributes: Optional[Dict[str, Attribute]] = None
    attributeTrackFilters: Optional[Dict[str, AttributeTrackFilter]] = None
    datasetInfo: Optional[types.DatasetInfo] = None
    typeHierarchy: Optional[TypeHierarchy] = None
    taxonomySources: Optional[Dict[str, TaxonomySource]] = None
    # Per-camera-pair alignment homographies, keyed by directional "left::right".
    # Each value holds the 3x3 AtoB / BtoA matrices.
    cameraHomographies: Optional[Dict[str, PairHomography]] = None
    # The per-image-pair correspondence observations behind those homographies,
    # keyed the same way. Each entry lists the observations (image-pair
    # identity, enabled flag, producer source, stats, and points) that pool
    # into that pair's fit.
    cameraCorrespondences: Optional[Dict[str, List[CameraObservation]]] = None
    # The fit model used to compute each pair's homography (translation / rigid /
    # similarity / affine / homography), keyed the same way. Missing entries
    # default to 'similarity' client-side.
    cameraTransformTypes: Optional[Dict[str, CameraTransformType]] = None
    # Free-form producer provenance for the camera calibration (e.g. an external
    # model step's version / swathe / generation time). Never interpreted by
    # DIVE; preserved verbatim so refined calibrations can be traced back to the
    # model version they were made against.
    cameraRegistrationSource: Optional[Dict[str, Any]] = None
    # Sensor role per multicam camera name, inferred at import from the camera
    # and image names and editable afterwards; used to place cameras onto a
    # pipeline's declared camera slots. Cameras with no known role are absent.
    cameraRoles: Optional[Dict[str, CameraRole]] = None
    # Role in training runs; null clears it, absent leaves it unchanged.
    trainingSplit: Optional[TrainingSplit] = None
    fps: Optional[float] = None

    @staticmethod
    def is_dive_configuration(value: dict):
        """
        Check if value is a configuration file if at lease one of the config options is populated
        """
        # Annotation documents may carry annotation fps alongside tracks/groups.
        if 'tracks' in value or 'groups' in value:
            return False

        keys = list(MetadataMutable.model_fields.keys())

        # Remove version: its appearance is not enough to indicate that
        # the value is actually a configuration object.
        keys.remove("version")

        return 'typeHierarchy' in value or any([value.get(key, False) for key in keys])


class MediaResource(DiveModel):
    url: str
    id: str
    filename: str


class MultiCamCameraMeta(DiveModel):
    """Per-camera entry stored on the parent folder meta.multiCam.cameras."""

    folderId: str
    type: str


class MultiCamMetaStorage(DiveModel):
    """Parent-folder multiCam metadata (storage shape)."""

    defaultDisplay: str
    cameras: Dict[str, MultiCamCameraMeta]
    cameraOrder: List[str] = Field(default_factory=list)
    calibrationItemId: Optional[str] = None
    jsonCalibrationItemId: Optional[str] = None
    calibrationOriginalName: Optional[str] = None


class MultiCamMediaCamera(DiveModel):
    """Per-camera media returned to the client (matches dive-common MultiCamMedia)."""

    type: str
    imageData: List[MediaResource] = Field(default_factory=list)
    videoUrl: str = ''


class MultiCamMedia(DiveModel):
    cameras: Dict[str, MultiCamMediaCamera]
    defaultDisplay: str
    cameraOrder: List[str] = Field(default_factory=list)


class GirderMetadataStatic(MetadataMutable):
    # Reads preserve legacy malformed storage so the viewer can report and repair it.
    typeHierarchy: Optional[Any] = None
    # Required
    id: str
    name: str
    createdAt: str
    type: str
    fps: float
    annotate: bool

    # Optional
    originalFps: Optional[float] = None
    ffprobe_info: Optional[Dict[str, Any]] = None
    foreign_media_id: Optional[str] = None
    subType: Optional[Literal['stereo', 'multicam']] = None
    multiCamMedia: Optional[MultiCamMedia] = None
    # Optional per-dataset metadata file (folder meta; mirrors calibrationItemId
    # / calibrationOriginalName on multiCam). Must be declared so get_dataset
    # does not drop them when constructing from folder meta.
    metadataFileItemId: Optional[str] = None
    metadataFileOriginalName: Optional[str] = None


class DatasetSourceMedia(DiveModel):
    imageData: List[MediaResource]
    video: Optional[MediaResource] = None
    sourceVideo: Optional[MediaResource] = None


class CocoMetadata(DiveModel):
    categories: Dict[int, dict]
    keypoint_categories: Dict[int, dict]
    images: Dict[int, dict]
    videos: Dict[int, dict]
    datasetInfo: types.DatasetInfo = {}
    # KWCOCO ``prob`` arrays align positionally with the document's categories array,
    # rather than the id-keyed category lookup above.  Keep unnamed slots so that
    # vector length validation remains meaningful.
    ordered_category_names: List[Optional[str]] = Field(default_factory=list)


class BrandData(DiveModel):
    vuetify: Optional[dict] = None
    favicon: Optional[str] = None
    logo: Optional[str] = None
    name: Optional[str] = None
    loginMessage: Optional[str] = None
    alertMessage: Optional[str] = None
    trainingMessage: Optional[str] = None

    model_config = ConfigDict(extra='forbid')


class JobsDisabledConfig(DiveModel):
    disabled: bool = False
    message: Optional[str] = None

    model_config = ConfigDict(extra='forbid')


# Hours a training job may run
TrainingHours = Annotated[
    float,
    Field(gt=0, le=constants.MAX_TRAINING_TIMEOUT_SECONDS / 3600, allow_inf_nan=False),
]


class MaxTrainingHoursConfig(DiveModel):
    # Required, so that no maximum (None) is always asked for explicitly
    maxTrainingHours: Optional[TrainingHours]

    model_config = ConfigDict(extra='forbid')


class UploadedPipelinesGroupConfig(DiveModel):
    # Required, so that no group (None) is always asked for explicitly
    groupId: Optional[str]

    model_config = ConfigDict(extra='forbid')


# interpolate all features [a, b)
def interpolate(a: Feature, b: Feature) -> List[Feature]:
    if a.interpolate is False:
        raise ValueError('Cannot interpolate feature without interpolate enabled')
    if b.frame <= a.frame:
        raise ValueError('b.frame must be larger than a.frame')
    feature_list = [a]
    frame_range = b.frame - a.frame
    for frame in range(1, frame_range):
        delta = frame / frame_range
        inverse_delta = 1 - delta
        bounds: List[float] = [
            round((abox * inverse_delta) + (bbox * delta))
            for (abox, bbox) in zip(a.bounds, b.bounds)
        ]
        feature_list.append(Feature(frame=a.frame + frame, bounds=bounds, keyframe=False))
    return feature_list
