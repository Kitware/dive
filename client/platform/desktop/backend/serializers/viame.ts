/**
 * VIAME CSV parser/serializer copied logically from
 * dive_utils.serializers.viame python module
 */

import { parse as csvparser } from 'csv-parse';
import { stringify as csvstringify } from 'csv-stringify';
import fs from 'fs-extra';
import moment from 'moment';
import { cloneDeep, flattenDeep, isEmpty } from 'lodash';
import { pipeline, Readable, Writable } from 'stream';

import {
  AnnotationSchema, DatasetInfoFields, MultiGroupRecord, MultiTrackRecord,
} from 'dive-common/apispec';
import { JsonConfig } from 'platform/desktop/constants';
import { splitExt, writeFileAtomic } from 'platform/desktop/backend/native/utils';
// Imports that involve actual code require relative imports because ts-node barely works
// https://github.com/TypeStrong/ts-node/issues/422
import Track, {
  TrackData, Feature, TrackSupportedFeature,
} from 'vue-media-annotator/track';
import { orderedHeadTail, syncHeadTail } from 'vue-media-annotator/headTail';
import { ConfidencePair, StringKeyObject } from 'vue-media-annotator/BaseAnnotation';

const CommentRegex = /^\s*#/g;
const AttrRegex = /^\(atr\) (.*?)\s(.+)/g;
const TrackAttrRegex = /^\(trk-atr\) (.*?)\s(.+)/g;
// Polygon format: (poly) coordinates
const PolyRegex = /^\(poly\)\s*((?:-?[0-9]+\.*-?[0-9]*\s*)+)/g;
// Hole format: (hole) coordinates
const HoleRegex = /^\(hole\)\s*((?:-?[0-9]+\.*-?[0-9]*\s*)+)/g;
const NoteRegex = /^\(note\)\s*(.+)/g;
const FpsRegex = /fps:\s*(\d+(\.\d+)?)/ig;
const ExecTimeRegEx = /exec_time:\s*(\d+(\.\d+)?)/ig;
const AtrToken = '(atr)';
const TrackAtrToken = '(trk-atr)';
const PolyToken = '(poly)';
const KeypointToken = '(kp)';
const NoteToken = '(note)';

export interface AnnotationFileData {
  tracks: MultiTrackRecord;
  groups: MultiGroupRecord;
  fps?: number;
  execTime?: number;
  datasetInfo?: DatasetInfoFields;
}

// https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/String/matchAll
function getCaptureGroups(regexp: RegExp, str: string) {
  const iterable = str.matchAll(regexp);
  const array = [];
  let v = iterable.next();
  while (!v.done) {
    array.push(v.value);
    v = iterable.next();
  }
  if (array.length) {
    return array[0];
  }
  return null;
}

function missingImagesWarning(missing: string[], skipped: number): string | undefined {
  const names = [...new Set(missing)].filter((name) => name);
  if (names.length === 0) {
    return undefined;
  }
  const shown = names.slice(0, 10).join(', ')
    + (names.length > 10 ? `, and ${names.length - 10} more` : '');
  if (skipped) {
    return `${names.length} image(s) named in the CSV are not in this dataset, so ${skipped} `
      + `detection(s) on them were skipped. Check the image names match: ${shown}`;
  }
  return `None of the ${names.length} image(s) named in the CSV are in this dataset, so CSV `
    + `frame numbers were used as-is. Check the image names match: ${shown}`;
}

function _rowInfo(row: string[]) {
  let fps;
  if (row[0].match(CommentRegex) !== null) {
    // we have a comment, check for FPS
    let hasComment = false;
    if (row.length > 1) {
      if (row[1].startsWith('Fps:')) {
        const fpsSplit = row[1].split(':');
        if (fpsSplit.length > 1) {
          [, fps] = fpsSplit;
          hasComment = true;
        }
      }
    }
    if (!hasComment) {
      throw new Error('comment row');
    }
  }
  if (row.length < 9) {
    throw new Error('malformed row: too few columns');
  }
  return {
    fps,
    id: parseInt(row[0], 10),
    filename: row[1],
    frame: parseInt(row[2], 10),
    bounds: (
      row.slice(3, 7).map((v) => Math.round(parseFloat(v))) as
      [number, number, number, number]
    ),
    fishLength: parseFloat(row[8]),
  };
}

/** Resolve detection length from attributes.length or fishLength (either may be set). */
function resolveDetectionLength(
  fishLength?: number,
  attributes?: StringKeyObject,
): number | undefined {
  const lengthAttr = attributes?.length;
  const fromAttr = lengthAttr !== undefined && lengthAttr !== null ? Number(lengthAttr) : NaN;
  if (Number.isFinite(fromAttr)) {
    return fromAttr;
  }
  if (fishLength !== undefined && Number.isFinite(fishLength) && fishLength !== -1) {
    return fishLength;
  }
  return undefined;
}

/** Keep fishLength and attributes.length in sync when either is present. */
function syncDetectionLengthFields(feature: Feature): Feature {
  const resolved = resolveDetectionLength(feature.fishLength, feature.attributes);
  if (resolved === undefined) {
    return feature;
  }
  return {
    ...feature,
    fishLength: resolved,
    attributes: { ...(feature.attributes || {}), length: resolved },
  };
}

/**
 * Read dataset info from a `dataset_info: <json>` comment field. Returns the parsed
 * object, or a `warning` if the field is present but unusable so the import can continue.
 */
function parseDatasetInfo(row: string[]): {
  datasetInfo?: DatasetInfoFields;
  warning?: string;
} {
  const field = row.find((f) => f.trim().startsWith('dataset_info:'));
  if (!field) {
    return {};
  }
  const json = field.slice(field.indexOf(':') + 1).trim();
  try {
    const parsed = JSON.parse(json);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return { datasetInfo: parsed as DatasetInfoFields };
    }
    // eslint-disable-next-line no-nested-ternary
    const kind = parsed === null ? 'null' : Array.isArray(parsed) ? 'array' : typeof parsed;
    return { warning: `Ignored dataset_info entry: expected a JSON object but got ${kind}` };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { warning: `Ignored malformed dataset_info entry (${message})` };
  }
}

function parseCommentRow(row: string[]) {
  const fullrow = row.join(' ');
  const matches = getCaptureGroups(FpsRegex, fullrow);
  let fps: undefined | number;
  if (matches !== null && matches.length >= 2) {
    fps = Number.parseFloat(matches[1]);
  }
  let execTime: undefined | number;
  const execMatches = getCaptureGroups(ExecTimeRegEx, fullrow);
  if (execMatches !== null && execMatches.length >= 2) {
    execTime = Number.parseFloat(execMatches[1]);
  }

  const { datasetInfo, warning } = parseDatasetInfo(row);

  return {
    fps, execTime, datasetInfo, warning,
  };
}

function _deduceType(value: string): boolean | number | string {
  if (value === 'true') {
    return true;
  }
  if (value === 'false') {
    return false;
  }
  // Number() rejects partial parses — parseFloat would truncate
  // filename-like values such as '0123ABC456' to their leading digits.
  // Empty/whitespace strings coerce to 0, so they explicitly stay strings.
  if (value.trim() !== '') {
    const float = Number(value);
    if (!Number.isNaN(float)) {
      return float;
    }
  }
  return value;
}

/**
 * Get the next available polygon key for a feature collection.
 */
function _getNextPolygonKey(
  geoFeatureCollection: GeoJSON.FeatureCollection<TrackSupportedFeature, GeoJSON.GeoJsonProperties>,
): string {
  const polygonCount = geoFeatureCollection.features.filter(
    (f) => f.geometry.type === 'Polygon',
  ).length;
  return polygonCount > 0 ? String(polygonCount) : '';
}

/**
 * Simplified from python variant.  Does not handle duplicate type/key pairs
 * within a single feature.
 *
 * @param type geojson feature type
 * @param coords 2D float array
 * @param key optional feature key string
 */
function _createGeoJsonFeature(
  type: 'Point' | 'LineString' | 'Polygon',
  coords: number[][],
  key = '',
) {
  const geoFeature: GeoJSON.Feature<TrackSupportedFeature, GeoJSON.GeoJsonProperties> = {
    type: 'Feature',
    properties: { key },
    geometry: {
      type,
      coordinates: [],
    },
  };
  if (type === 'Polygon') {
    geoFeature.geometry.coordinates = [coords];
  } else if (type === 'Point') {
    [geoFeature.geometry.coordinates] = coords;
  } else {
    geoFeature.geometry.coordinates = coords;
  }
  return geoFeature;
}

/**
 * Find an existing polygon feature by key and add a hole to it.
 * @param geoFeatureCollection the feature collection to search
 * @param coords hole coordinates
 * @param key polygon key to find
 */
function _addHoleToPolygon(
  geoFeatureCollection: GeoJSON.FeatureCollection<TrackSupportedFeature, GeoJSON.GeoJsonProperties>,
  coords: number[][],
  key = '',
) {
  const matchingFeature = geoFeatureCollection.features.find(
    (feature) => feature.geometry.type === 'Polygon' && feature.properties?.key === key,
  );
  if (matchingFeature) {
    // Add hole as additional ring to the polygon coordinates
    (matchingFeature.geometry.coordinates as number[][][]).push(coords);
    return true;
  }
  return false;
}

function _parseRow(row: string[]) {
  // Create empty feature collection
  const geoFeatureCollection:
    GeoJSON.FeatureCollection<TrackSupportedFeature, GeoJSON.GeoJsonProperties> = {
      type: 'FeatureCollection',
      features: [],
    };
  let attributes: StringKeyObject | undefined;
  const trackAttributes: StringKeyObject = {};
  const notes: string[] = [];
  const cpStarti = 9; // Confidence pairs start at i=9
  const confidencePairs: ConfidencePair[] = row
    .slice(cpStarti, row.length)
    .map((_, j) => {
      if (j % 2 !== 0) {
        // Filter out ODDs
        return ['', 0] as ConfidencePair;
      }
      const i = j + cpStarti;
      if ((i + 1) < row.length && row[i] && row[i + 1] && !row[i].startsWith('(')) {
        return [row[i], parseFloat(row[i + 1])] as ConfidencePair;
      }
      return ['', 0] as ConfidencePair;
    })
    .filter((val) => val[0] !== '')
    .sort((a, b) => b[1] - a[1]);

  const start = 9 + (confidencePairs.length * 2);
  row.slice(start).forEach((value) => {
    const kp = /^\(kp\)\s+(\S+)\s+(\S+)\s+(\S+)\s*$/.exec(value);
    if (kp && Number.isFinite(Number(kp[2])) && Number.isFinite(Number(kp[3]))) {
      geoFeatureCollection.features.push(_createGeoJsonFeature('Point', [[Number(kp[2]), Number(kp[3])]], kp[1]));
    }

    /* Detection Attribute */
    const attr = getCaptureGroups(AttrRegex, value);
    if (attr !== null) {
      if (attributes === undefined) attributes = {};
      attributes[attr[1]] = _deduceType(attr[2]);
    }

    /* Track Attribute */
    const trackattr = getCaptureGroups(TrackAttrRegex, value);
    if (trackattr !== null) {
      trackAttributes[trackattr[1]] = _deduceType(trackattr[2]);
    }

    /* Polygon - format: (poly) coordinates
     * Multiple (poly) entries create separate polygons with auto-generated keys */
    const poly = getCaptureGroups(PolyRegex, value);
    if (poly !== null) {
      const coordString = poly[1];
      const coords: number[][] = [];
      const polyList = coordString.split(' ');
      polyList.forEach((coord, j) => {
        if (j % 2 === 0) {
          // Filter out ODDs
          if (polyList[j + 1]) {
            coords.push([parseFloat(coord), parseFloat(polyList[j + 1])]);
          }
        }
      });
      // Create new polygon with auto-generated key
      const newKey = _getNextPolygonKey(geoFeatureCollection);
      geoFeatureCollection.features.push(_createGeoJsonFeature('Polygon', coords, newKey));
    }

    /* Hole - format: (hole) coordinates
     * Added to the most recent polygon */
    const hole = getCaptureGroups(HoleRegex, value);
    if (hole !== null) {
      const coordString = hole[1];
      const coords: number[][] = [];
      const polyList = coordString.split(' ');
      polyList.forEach((coord, j) => {
        if (j % 2 === 0) {
          // Filter out ODDs
          if (polyList[j + 1]) {
            coords.push([parseFloat(coord), parseFloat(polyList[j + 1])]);
          }
        }
      });
      // Add as hole to the most recent polygon
      const polygons = geoFeatureCollection.features.filter((f) => f.geometry.type === 'Polygon');
      if (polygons.length > 0) {
        const lastPolyKey = polygons[polygons.length - 1].properties?.key || '';
        _addHoleToPolygon(geoFeatureCollection, coords, lastPolyKey);
      }
    }

    /* Note */
    const note = getCaptureGroups(NoteRegex, value);
    if (note !== null) {
      notes.push(note[1]);
    }
  });

  const headTail = orderedHeadTail(geoFeatureCollection.features);
  if (headTail) {
    geoFeatureCollection.features.push(_createGeoJsonFeature('LineString', headTail, 'HeadTails'));
  }

  return {
    attributes, trackAttributes, confidencePairs, geoFeatureCollection, notes,
  };
}

function _parseFeature(row: string[]) {
  const rowInfo = _rowInfo(row);
  const rowData = _parseRow(row);
  const feature: Feature = {
    frame: rowInfo.frame,
    bounds: rowInfo.bounds,
  };
  if (rowInfo.fishLength > 0 && Number.isFinite(rowInfo.fishLength)) {
    feature.fishLength = rowInfo.fishLength;
  }
  if (rowData.attributes) {
    feature.attributes = rowData.attributes;
  }
  if (feature.attributes?.length !== undefined && Number(feature.attributes.length) <= 0) {
    delete feature.attributes.length;
  }
  const syncedFeature = syncDetectionLengthFields(feature);
  if (rowData.geoFeatureCollection.features.length > 0) {
    syncedFeature.geometry = rowData.geoFeatureCollection;
  }
  if (rowData.notes.length > 0) {
    syncedFeature.notes = rowData.notes;
  }
  return {
    rowInfo,
    feature: syncedFeature,
    trackAttributes: rowData.trackAttributes,
    confidencePairs: rowData.confidencePairs,
  };
}

async function parse(input: Readable, imageMap?: Map<string, number>): Promise<[AnnotationFileData, string[]]> {
  const parser = csvparser({
    delimiter: ',',
    // comment lines may not have the correct number of columns
    relaxColumnCount: true,
    // VIAME quotes only the value of a metadata entry (exported_at: "Tue Apr 29"),
    // which puts a quote inside an unquoted field
    relaxQuotes: true,
  });
  let fps: number | undefined;
  let execTime: number | undefined;
  let datasetInfo: DatasetInfoFields | undefined;
  const dataMap = new Map<number, TrackData>();
  const missingImages: string[] = [];
  const foundImages: {image: string; frame: number; csvFrame: number}[] = [];
  const fallbackConfidence: Record<TrackData['id'], number> = {};
  let error: Error | undefined;
  let multiFrameTracks = false;
  const warnings: string[] = [];

  return new Promise<[AnnotationFileData, string[]]>((resolve, reject) => {
    pipeline([input, parser], (err) => {
      // undefined err indicates successful exit
      if (err !== undefined) {
        reject(err);
      }

      // Do a secondary pass for if we are only visualizing a subset of sequences of images
      if (missingImages.length > 0 && imageMap !== undefined && foundImages.length) {
        if (error !== undefined) { // Most likely a reorder error so reset it
          error = undefined;
        }
        // We need to find the total number of images mapped and make sure they are continuous
        // Also need to create a mapping of old frame numbers to new numbers
        // Additionall a min/max frame is required to cap tracks and remove items outside the range
        let minFrame = Infinity;
        let maxFrame = -Infinity;
        const frameMapper: Record<number, number> = {};
        const filteredImages = foundImages.filter((item) => item.frame !== -1);
        for (let i = 0; i < filteredImages.length; i += 1) {
          if (filteredImages[i].frame === -1) {
            // eslint-disable-next-line no-continue
            continue;
          }
          const k = i + 1;
          if (k < filteredImages.length) {
            const itemDifference = foundImages[k].csvFrame - filteredImages[i].csvFrame;
            if (
              foundImages[i].csvFrame + itemDifference !== filteredImages[k].csvFrame || filteredImages[i].frame + itemDifference !== filteredImages[k].frame) {
            // We have misaligned image sequences so we error out
              warnings.push(`A subsampling of images were used with the CSV but they were not sequential\n 
                ${filteredImages[i].csvFrame + 1} !== ${filteredImages[k].csvFrame} || ${filteredImages[i].frame + 1} !== ${filteredImages[k].frame}\n
                image1: ${filteredImages[i].image} image2: ${filteredImages[k].image} - these should be sequential in the CSV
              \n`);
            }
          }
          frameMapper[filteredImages[i].csvFrame] = filteredImages[i].frame;
          minFrame = Math.min(minFrame, filteredImages[i].csvFrame);
          maxFrame = Math.max(maxFrame, filteredImages[i].csvFrame);
        }
        // Now we need to remap and filter tracks that are outside the frame range
        const newDataMap: Record<TrackData['id'], TrackData> = {};
        const trackList = Object.values(Object.fromEntries(dataMap));
        let skipped = 0;
        trackList.forEach((track) => {
          if ((track.end >= minFrame)
          || (track.begin <= maxFrame)) {
            const newTrack: TrackData = {
              begin: track.begin,
              end: track.end,
              id: track.id,
              attributes: track.attributes,
              confidencePairs: track.confidencePairs,
              features: [],
            };
            track.features.forEach((feature) => {
              // A frame with no mapping belongs to an image the dataset lacks, whether
              // it falls outside the found range or in a gap inside it.
              if (frameMapper[feature.frame] === undefined) {
                skipped += 1;
              } else {
                const newFeature = cloneDeep(feature);
                newFeature.frame = frameMapper[newFeature.frame];
                newTrack.features.push(newFeature);
              }
            });
            if (newTrack.features.length) {
              // Only add the track if it has features
              newTrack.begin = Math.min(...newTrack.features.map((f) => f.frame));
              newTrack.end = Math.max(...newTrack.features.map((f) => f.frame));
              newDataMap[newTrack.id] = newTrack;
            }
          }
        });
        const missingWarning = missingImagesWarning(missingImages, skipped);
        if (missingWarning) {
          warnings.unshift(missingWarning);
        }
        // Clear the existing dataMap to add the updated data
        dataMap.clear();

        // Set the new data in the dataMap
        Object.values(newDataMap).forEach((track) => {
          dataMap.set(track.id, track);
        });
      } else if (missingImages.length > 0 && imageMap !== undefined && foundImages.length === 0) {
        const missingWarning = missingImagesWarning(missingImages, 0);
        if (missingWarning) {
          warnings.push(missingWarning);
        }
      } else if (missingImages.length === 0 && foundImages.length && multiFrameTracks) {
        foundImages.sort((a, b) => a.csvFrame - b.csvFrame); // Sort to frame
        for (let i = 0; i < foundImages.length; i += 1) {
          const k = i + 1;
          if (k < foundImages.length) {
            if (foundImages[i].csvFrame > foundImages[k].csvFrame || foundImages[i].frame > foundImages[k].frame) {
            // We have misaligned video sequences so we error out
              warnings.push(`Images were provided in an unexpected order and dataset contains multi-frame tracks.\n
              image${i}: frame: ${foundImages[i].frame} csvFrame: ${foundImages[i].csvFrame}
              image${k}: frame: ${foundImages[k].frame} csvFrame: ${foundImages[k].csvFrame}`);
            }
          }
        }
      }
      dataMap.forEach((track) => {
        if (track.confidencePairs.length === 0) {
          // eslint-disable-next-line no-param-reassign
          track.confidencePairs = [['unknown', fallbackConfidence[track.id] ?? 1.0]];
        }
      });
      const tracks = Object.fromEntries(dataMap);

      if (error !== undefined) {
        reject(error);
      }
      resolve([{
        tracks, groups: {}, fps, execTime, datasetInfo,
      }, warnings]);
    });
    parser.on('readable', () => {
      let record: string[];
      // eslint-disable-next-line no-cond-assign
      while (record = parser.read()) {
        try {
          const {
            rowInfo, feature, trackAttributes, confidencePairs,
          } = _parseFeature(record);
          if (rowInfo.fps) {
            const parsedFps = parseInt(rowInfo.fps, 10);
            if (!Number.isNaN(parsedFps)) {
              fps = parsedFps;
            }
            throw new Error('comment row with FPS');
          }
          if (imageMap !== undefined) {
            const [imageName] = splitExt(rowInfo.filename);
            const expectedFrameNumber = imageMap.get(imageName);
            // Create a foundImage to map frames if a subset of images are used
            const foundImage = {
              image: imageName,
              frame: expectedFrameNumber !== undefined ? expectedFrameNumber : -1,
              csvFrame: rowInfo.frame,
            };
            const hasImageAlready = foundImages.find(
              (item) => (item.frame === foundImage.frame && item.image === foundImage.image),
            );
            if (foundImage.frame !== -1 && hasImageAlready === undefined) {
              foundImages.push(foundImage);
            }
            if (expectedFrameNumber === undefined) {
              missingImages.push(rowInfo.filename);
            }
          }

          let track = dataMap.get(rowInfo.id);
          if (track === undefined) {
            // Create new track if not exists in map
            track = {
              begin: rowInfo.frame,
              end: rowInfo.frame,
              id: rowInfo.id,
              attributes: {},
              confidencePairs: [],
              features: [],
            };
            dataMap.set(rowInfo.id, track);
          } else {
            multiFrameTracks = true;
            let maxFeatureFrame = -Infinity;
            track.features.forEach((subFeature) => {
              maxFeatureFrame = Math.max(maxFeatureFrame, subFeature.frame);
            });
            if (rowInfo.frame < maxFeatureFrame) {
            // trackId was already in dataMap, and frame is out of order
              warnings.push(
                `annotations were provided in an unexpected order and dataset contains multi-frame tracks:
                id: ${rowInfo.id}  filename: ${rowInfo.filename}  frame: ${rowInfo.frame}
                maxFeatureFrame: ${maxFeatureFrame}`,
              );
              // eslint-disable-next-line no-continue
              continue;
            }
          }
          track.begin = Math.min(rowInfo.frame, track.begin);
          track.end = Math.max(rowInfo.frame, track.end);
          track.features.push(feature);
          // Pairs may be written on only one row of a track; rows without
          // pairs must not clobber those already seen.
          if (confidencePairs.length) {
            track.confidencePairs = confidencePairs;
          } else {
            fallbackConfidence[track.id] = parseFloat(record[7]) || 1.0;
          }
          Object.entries(trackAttributes).forEach(([key, val]) => {
            // "track is possibly undefined" seems like a bug
            if (track && track.attributes) {
              track.attributes[key] = val;
            }
          });
        } catch (err) {
          if (!(err instanceof Error)) {
            error = new Error(`Caught unexpected error ${err}`);
            // eslint-disable-next-line no-continue
            continue;
          }
          if (err.toString().includes('comment row')) {
            // parse comment row
            const parsedComment = parseCommentRow(record);
            fps = fps || parsedComment.fps;
            if (parsedComment.execTime) {
              execTime = parsedComment.execTime;
            }
            if (parsedComment.datasetInfo) {
              datasetInfo = parsedComment.datasetInfo;
            }
            if (parsedComment.warning) {
              warnings.push(parsedComment.warning);
            }
          } else if (!err.toString().includes('malformed row')) {
            // Allow malformed row errors
            error = err;
            // eslint-disable-next-line no-continue
            continue;
          }
        }
      }
    });
  });
}

async function parseFile(path: string, imageMap?: Map<string, number>):
  Promise<[AnnotationFileData, string[]]> {
  const stream = fs.createReadStream(path);
  return parse(stream, imageMap);
}

async function writeHeader(writer: Writable, meta: JsonConfig) {
  writer.write([
    '# 1: Detection or Track-id',
    '2: Video or Image Identifier',
    '3: Unique Frame Identifier',
    '4-7: Img-bbox(TL_x',
    'TL_y',
    'BR_x',
    'BR_y)',
    '8: Detection or Length Confidence',
    '9: Target Length (0 or -1 if invalid)',
    '10-11+: Repeated Species',
    'Confidence Pairs or Attributes',
  ]);
  // Omit datasetInfo when empty so existing exports stay unchanged.
  const datasetInfo = meta.datasetInfo && !isEmpty(meta.datasetInfo)
    ? meta.datasetInfo
    : undefined;
  if (meta.fps || datasetInfo) {
    const metadataRow = [
      '# metadata',
      `fps: ${meta.fps}`,
      `exported_by: ${JSON.stringify('dive:typescript')}`,
      `exported_time: ${JSON.stringify((new Date()).toLocaleString())}`,
    ];
    if (meta.execTime) {
      metadataRow.push(`exec_time: ${meta.execTime}`);
    }
    if (datasetInfo) {
      metadataRow.push(`dataset_info: ${JSON.stringify(datasetInfo)}`);
    }
    writer.write(metadataRow);
  }
}

async function serialize(
  stream: Writable,
  data: AnnotationSchema,
  meta: JsonConfig,
  typeFilter = new Set<string>(),
  options = {
    excludeBelowThreshold: false,
    header: true,
  },
): Promise<void> {
  const stringify = csvstringify();
  return new Promise((resolve, reject) => {
    pipeline(stringify, stream, (err) => {
      // undefined err indicates successful exit
      if (err !== undefined) {
        reject(err);
      }
      resolve();
    });
    const writeTrack = (track: TrackData) => {
      const filters = meta.confidenceFilters || {};
      /* Include only the pairs that exceed the threshold in CSV output */
      const confidencePairs = options.excludeBelowThreshold
        ? Track.exceedsThreshold(track.confidencePairs, filters)
        : track.confidencePairs;
      const filteredPairs = typeFilter.size > 0
        ? confidencePairs.filter((x) => typeFilter.has(x[0]))
        : confidencePairs;
      if (filteredPairs.length) {
        const sortedPairs = filteredPairs.sort((a, b) => b[1] - a[1]);
        /* The viewer opens tracks with empty or boxless entries, so skip them here too */
        const features = track.features.filter((feature) => feature?.bounds);
        features.forEach((keyframeFeature, index) => {
          const interpolatedFeatures = [keyframeFeature];

          /* If this is not the final keyframe and interpolation is enabled.
             track.end is not checked: it can be past the last keyframe. */
          const nextFeature = features[index + 1];
          if (keyframeFeature.interpolate && nextFeature) {
            /* Interpolate all features (a, b) NOT INCLUDING a or b */
            for (let f = keyframeFeature.frame + 1; f < nextFeature.frame; f += 1) {
              const interpolated = Track.interpolate(f, keyframeFeature, nextFeature);
              if (interpolated === null) {
                throw new Error('null interpolated track should be impossible here');
              }
              interpolatedFeatures.push(interpolated);
            }
          }

          /* Iterate all features (real and interpolated) */
          interpolatedFeatures.forEach((feature) => {
            /* Column 2 is timestamp in video, image name in image sequence */
            let column2 = '';
            if (meta.type === 'image-sequence') {
              column2 = meta.originalImageFiles[feature.frame];
            } else if (meta.type === 'video') {
              column2 = moment.utc((feature.frame / meta.fps) * 1000).format('HH:mm:ss.SSSSSS');
            }

            const lengthValue = resolveDetectionLength(feature.fishLength, feature.attributes);

            const row = [
              track.id,
              column2,
              feature.frame,
              ...(feature.bounds as number[]),
              sortedPairs[0][1], // always take highest confidence to be track confidence
              (lengthValue !== undefined && Number.isFinite(lengthValue)) ? lengthValue : -1,
              ...flattenDeep(sortedPairs),
            ];

            /* Feature Attributes — export length in (atr) as well as the length column */
            const exportAttributes = { ...(feature.attributes || {}) };
            if (lengthValue !== undefined && Number.isFinite(lengthValue)) {
              exportAttributes.length = lengthValue;
            }
            Object.entries(exportAttributes).forEach(([key, val]) => {
              row.push(`${AtrToken} ${key} ${val}`);
            });
            /* Track Attributes */
            Object.entries(track.attributes || {}).forEach(([key, val]) => {
              row.push(`${TrackAtrToken} ${key} ${val}`);
            });

            /* Geometry */
            if (feature.geometry && feature.geometry.type === 'FeatureCollection') {
              syncHeadTail(feature.geometry.features).forEach((geoJSONFeature) => {
                if (geoJSONFeature.geometry.type === 'Polygon') {
                  const allRings = geoJSONFeature.geometry.coordinates as number[][][];

                  // Write outer ring (first ring)
                  if (allRings.length > 0) {
                    const outerCoords = flattenDeep(allRings[0]);
                    row.push(`${PolyToken} ${outerCoords.map(Math.round).join(' ')}`);

                    // Write holes (additional rings)
                    for (let holeIdx = 0; holeIdx < allRings.length - 1; holeIdx += 1) {
                      const holeCoords = flattenDeep(allRings[holeIdx + 1]);
                      row.push(`(hole) ${holeCoords.map(Math.round).join(' ')}`);
                    }
                  }
                } else if (geoJSONFeature.geometry.type === 'Point') {
                  if (geoJSONFeature.properties) {
                    const kpname = geoJSONFeature.properties.key;
                    const { coordinates } = geoJSONFeature.geometry;
                    row.push(
                      `${KeypointToken} ${kpname} ${coordinates.join(' ')}`,
                    );
                  }
                }
              });
            }

            /* Notes */
            if (feature.notes && feature.notes.length > 0) {
              feature.notes.forEach((noteText) => {
                row.push(`${NoteToken} ${noteText}`);
              });
            }
            stringify.write(row);
          });
        });
      }
    };
    try {
      writeHeader(stringify, meta);
      Object.values(data.tracks).forEach((track) => {
        try {
          writeTrack(track);
        } catch (err) {
          throw new Error(`Could not export track ${track.id}: ${err instanceof Error ? err.message : err}`);
        }
      });
      stringify.end();
    } catch (err) {
      // Fail the pipeline, or the rows already written would end up as a file
      // that looks complete.
      stringify.destroy(err as Error);
    }
  });
}

async function serializeFile(
  path: string,
  data: AnnotationSchema,
  meta: JsonConfig,
  typeFilter = new Set<string>(),
  options = {
    excludeBelowThreshold: false,
    header: true,
  },
) {
  await writeFileAtomic(path, (tempPath) => (
    serialize(fs.createWriteStream(tempPath), data, meta, typeFilter, options)
  ));
  return path;
}

export {
  parse,
  parseFile,
  serialize,
  serializeFile,
};
