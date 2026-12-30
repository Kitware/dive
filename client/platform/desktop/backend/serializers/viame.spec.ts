import { AnnotationSchema, MultiTrackRecord } from 'dive-common/apispec';
import { parse as parseSync } from 'csv-parse/sync';
import fs from 'fs-extra';
import mockfs from 'mock-fs';
import { Readable, Writable } from 'stream';
import { AnnotationsCurrentVersion, JsonConfig } from 'platform/desktop/constants';
import {
  serialize, serializeFile, parse, parseFile,
} from 'platform/desktop/backend/serializers/viame';
import { Attribute } from 'vue-media-annotator/use/AttributeTypes';
import type { Feature, TrackData } from 'vue-media-annotator/track';
import processTrackAttributes from 'platform/desktop/backend/native/attributeProcessor';
import { Console } from 'console';

type testPairs = [string[], MultiTrackRecord, Record<string, Attribute>];

const testData: testPairs[] = fs.readJSONSync('../testutils/viame.spec.json');

const imageFilenameTests = [
  {
    pass: false,
    error: 'A subsampling of images were used with the CSV but they were not sequential',
    csv: [
      '0,       ,1,884.66,510,1219.66,737.66,1,-1,ignored,0.98',
      '1,2.png,0,111,222,3333,444,1,-1,typestring,0.55',
    ],
  },
  {
    pass: false,
    error: 'A subsampling of images were used with the CSV but they were not sequential',
    csv: [
      '0,1.png,1,884.66,510,1219.66,737.66,1,-1,ignored,0.98',
      '1,invalid,0,111,222,3333,444,1,-1,typestring,0.55',
    ],
  },
  {
    pass: true,
    csv: [
      '0,invalid1,1,884.66,510,1219.66,737.66,1,-1,ignored,0.98',
      '',
      '1,invalid2,0,111,222,3333,444,1,-1,typestring,0.55',
    ],
  },
  {
    pass: true,
    csv: [
      '0,       ,1,884.66,510,1219.66,737.66,1,-1,ignored,0.98',
      '',
      '1,,0,111,222,3333,444,1,-1,typestring,0.55',
    ],
  },
  {
    pass: true,
    csv: [
      '0,1.png,1,884.66,510,1219.66,737.66,1,-1,ignored,0.98',
      '',
      '1,1.png,0,111,222,3333,444,1,-1,typestring,0.55',
    ],
  },
  {
    pass: false,
    error: 'Error: Images were provided in an unexpected order and dataset contains multi-frame tracks.',
    csv: [
      '99,1.png,0,884.66,510,1219.66,737.66,1,-1,ignored,0.98',
      '99,3.png,1,111,222,3333,444,1,-1,typestring,0.55',
    ],
  },
  {
    pass: true,
    csv: [
      '99,unknown1,2,884.66,510,1219.66,737.66,1,-1,ignored,0.98',
      '99,unknown2,2,111,222,3333,444,1,-1,typestring,0.55',
    ],
  },
];

const trackMap: MultiTrackRecord = {
  1: {
    begin: 0,
    end: 5,
    id: 1,
    features: [
      {
        frame: 0,
        bounds: [
          670,
          183,
          968,
          433,
        ],
      },
      {
        frame: 1,
        bounds: [
          670,
          183,
          968,
          433,
        ],
      },
      {
        frame: 2,
        bounds: [
          670,
          183,
          968,
          433,
        ],
      },
      {
        frame: 3,
        bounds: [
          670,
          183,
          968,
          433,
        ],
      },
      {
        frame: 4,
        bounds: [
          670,
          183,
          968,
          433,
        ],
      },
    ],
    confidencePairs: [
      [
        'second_type',
        0.7,
      ],
      [
        'fifth_type',
        0.3,
      ],
      [
        'first_type',
        0.9,
      ],
      [
        'fourth_type',
        0.5,
      ],
      [
        'third_type',
        0.6,
      ],

    ],
    attributes: {},
    meta: {},
  },
};

const data: AnnotationSchema = {
  tracks: trackMap,
  groups: {},
  version: AnnotationsCurrentVersion,
};

const meta = {
  version: 1,
  id: 'projectid1',
  type: 'video',
  name: 'project1',
  createdAt: 'now',
  originalFps: 5,
  originalVideoFile: '',
  transcodedVideoFile: '',
  transcodedImageFiles: [],
  fps: 5,
  originalBasePath: '/home/user/media/projectid1data',
  originalImageFiles: [
    'foo.png',
    'bar.png',
  ],
  confidenceFilters: {
    default: 0.65,
  },
  multiCam: null,
  subType: null,
} as JsonConfig;
const testFiles: Record<string, string> = { };
testData.forEach((item, index) => {
  testFiles[`${index}.csv`] = item[0].join('\n');
});
const imageOrderFiles: Record<string, string> = { };
imageFilenameTests.forEach((item, index) => {
  imageOrderFiles[`${index}.csv`] = item.csv.join('\n');
});

// https://github.com/tschaub/mock-fs/issues/234
// eslint-disable-next-line @typescript-eslint/no-unused-vars
const console = new Console(process.stdout, process.stderr);

beforeEach(() => {
  mockfs({
    '/home': {},
    'home/user/media/projectid1data': {
      'foo.png': '',
      'bar.png': '',
    },
    '/imageorder': imageOrderFiles,
    '/csv': testFiles,
  });
});

// Returns first confidence pairs output of CSV that isn't a comment
function checkConfidenceOutput(output: string[]) {
  for (let i = 0; i < output.length; i += 1) {
    const line = output[i];
    if (line[0] !== '#' && line.length > 0) {
      const split = line.split(',');
      return split.slice(9);
    }
  }
  return [];
}

function getCSVTiming(output: string[]) {
  const timings = [];
  for (let i = 0; i < output.length; i += 1) {
    const line = output[i];
    if (line[0] !== '#' && line.length > 0) {
      const split = line.split(',');
      timings.push(split.slice(1, 2).toString());
    }
  }
  return timings;
}

describe('VIAME Python Compatibility Check', () => {
  it('testing import and convert', async () => {
    for (let i = 0; i < testData.length; i += 1) {
      const trackData = testData[i][1];
      const testAttributes = testData[i][2];
      const testPath = `/csv/${i}.csv`;
      const csvStream = fs.createReadStream(testPath);
      const trackArray = Object.values(trackData);
      // eslint-disable-next-line no-await-in-loop
      const results = await parse(csvStream);
      expect(Object.values(results[0].tracks)).toEqual(trackArray);
      const attData = processTrackAttributes(Object.values(results[0].tracks));
      expect(testAttributes).toEqual(attData.attributes);
    }
  });
});

describe('Detection length import', () => {
  [0, -1, -2.5, 12.5].forEach((columnLength) => {
    [undefined, 0, -1, -2.5, 7.5].forEach((attributeLength) => {
      it(`imports positive lengths from column ${columnLength} and attribute ${attributeLength}`, async () => {
        let csv = `0,1.png,0,10,10,20,20,1,${columnLength},fish,0.9,(atr) other 3`;
        if (attributeLength !== undefined) {
          csv += `,(atr) length ${attributeLength}`;
        }
        const [data] = await parse(Readable.from([csv]));
        const track = Object.values(data.tracks)[0];
        const feature = track.features[0];
        const expected = attributeLength !== undefined && attributeLength > 0
          ? attributeLength : columnLength;
        expect(feature.attributes?.other).toBe(3);
        const { attributes } = processTrackAttributes([track]);
        if (expected > 0) {
          expect(feature.attributes?.length).toBe(expected);
          expect(feature.fishLength).toBe(expected);
          expect(attributes).toHaveProperty('detection_length');
        } else {
          expect(feature.attributes).not.toHaveProperty('length');
          expect(feature).not.toHaveProperty('fishLength');
          expect(attributes).not.toHaveProperty('detection_length');
        }
      });
    });
  });
});

describe('Attribute value parsing', () => {
  it('keeps filename-like attribute values as full strings', async () => {
    const csv = [
      '0,1.png,0,10,10,20,20,1,-1,seal,0.9,'
      + '(atr) source_image 0123ABC456,'
      + '(atr) other_file 20240624_120000_C0_0042.jpg,'
      + '(atr) score 12.5,(atr) flag true',
    ].join('\n');
    const results = await parse(Readable.from([csv]));
    const track = Object.values(results[0].tracks)[0];
    const attrs = track.features[0].attributes || {};
    expect(attrs.source_image).toBe('0123ABC456');
    expect(attrs.other_file).toBe('20240624_120000_C0_0042.jpg');
    expect(attrs.score).toBe(12.5);
    expect(attrs.flag).toBe(true);
    const attData = processTrackAttributes(Object.values(results[0].tracks));
    expect(attData.attributes.detection_source_image.datatype).toBe('text');
    expect(attData.attributes.detection_other_file.datatype).toBe('text');
    expect(attData.attributes.detection_score.datatype).toBe('number');
    expect(attData.attributes.detection_flag.datatype).toBe('boolean');
  });
});

describe('VIAME serialize testing', () => {
  it('testing exporting with viame CSV and proper order', async () => {
    const path = '/home/test.json';
    const stream = fs.createWriteStream(path);
    const typeFilter = new Set<string>();
    const options = {
      excludeBelowThreshold: false,
      header: true,
    };
    await serialize(stream, data, meta, typeFilter, options);
    const output = fs.readFileSync(path).toString().split('\n');
    const expectedOutput = ['first_type', '0.9', 'second_type', '0.7', 'third_type', '0.6', 'fourth_type', '0.5', 'fifth_type', '0.3'];
    expect(checkConfidenceOutput(output)).toEqual(expectedOutput);
    expect(getCSVTiming(output)).toEqual(['00:00:00.000000', '00:00:00.200000', '00:00:00.400000', '00:00:00.600000', '00:00:00.800000']);
  });
  it('testing exporting with viame CSV with type filter', async () => {
    const path = '/home/test.json';
    const stream = fs.createWriteStream(path);
    const typeFilter = new Set<string>();
    typeFilter.add('first_type');
    typeFilter.add('third_type');
    typeFilter.add('fifth_type');
    const options = {
      excludeBelowThreshold: false,
      header: true,
    };
    await serialize(stream, data, meta, typeFilter, options);
    const output = fs.readFileSync(path).toString().split('\n');
    const expectedOutput = ['first_type', '0.9', 'third_type', '0.6', 'fifth_type', '0.3'];
    expect(checkConfidenceOutput(output)).toEqual(expectedOutput);
  });
  it('testing exporting with viame CSV with excluded confidence', async () => {
    const path = '/home/test.json';
    const stream = fs.createWriteStream(path);
    const typeFilter = new Set<string>();
    const options = {
      excludeBelowThreshold: true,
      header: true,
    };
    await serialize(stream, data, meta, typeFilter, options);
    const output = fs.readFileSync(path).toString().split('\n');
    const expectedOutput = ['first_type', '0.9', 'second_type', '0.7'];
    expect(checkConfidenceOutput(output)).toEqual(expectedOutput);
  });
  it('keeps an explicit zero score when its type threshold is zero', async () => {
    const path = '/home/zero-threshold.csv';
    const stream = fs.createWriteStream(path);
    const zeroData = JSON.parse(JSON.stringify(data)) as AnnotationSchema;
    const [zeroTrack] = Object.values(zeroData.tracks);
    zeroTrack.confidencePairs.push(['zero_type', 0]);
    await serialize(stream, zeroData, {
      ...meta,
      confidenceFilters: { default: 0.65, zero_type: 0 },
    } as JsonConfig, new Set<string>(), {
      excludeBelowThreshold: true,
      header: true,
    });
    const output = fs.readFileSync(path).toString().split('\n');
    expect(checkConfidenceOutput(output)).toContain('zero_type');
    expect(checkConfidenceOutput(output)).toContain('0');
  });
});

describe('VIAME export of tracks the viewer tolerates', () => {
  const outPath = '/home/export.csv';
  const videoMeta = { ...meta, type: 'video', fps: 5 } as JsonConfig;

  const box: Feature['bounds'] = [0, 0, 10, 10];
  const keyframes = (frames: number[]): Feature[] => frames.map((frame) => ({
    frame, bounds: box, keyframe: true, interpolate: true,
  }));

  /** Three tracks, the middle one changed as given. */
  function makeData(changes: Partial<TrackData>): AnnotationSchema {
    const tracks: MultiTrackRecord = {};
    [1, 2, 3].forEach((id) => {
      tracks[id] = {
        id,
        begin: 0,
        end: 4,
        attributes: {},
        confidencePairs: [[`species_${id}`, 1]],
        features: keyframes([0, 2, 4]),
        ...(id === 2 ? changes : {}),
      };
    });
    return { version: AnnotationsCurrentVersion, tracks, groups: {} };
  }

  async function exportedFrames(source: AnnotationSchema) {
    await serializeFile(outPath, source, videoMeta);
    const rows = parseSync(fs.readFileSync(outPath), { comment: '#', relaxColumnCount: true }) as string[][];
    return (id: number) => rows.filter((row) => Number(row[0]) === id).map((row) => Number(row[2]));
  }

  const all = [0, 1, 2, 3, 4];

  const [first, , last] = keyframes([0, 2, 4]);
  it.each<[string, Partial<TrackData>, number[]]>([
    ['ends after its last keyframe', { end: 9 }, all],
    ['ends before its last keyframe', { end: 0 }, all],
    ['has a null feature', { features: [first, null as unknown as Feature, last] }, all],
    ['has a feature without a box', { features: [first, { frame: 2 }, last] }, all],
    ['has no features', { features: [] }, []],
  ])('exports every track when one %s', async (_, changes, expected) => {
    const frames = await exportedFrames(makeData(changes));
    expect(frames(1)).toEqual(all);
    expect(frames(2)).toEqual(expected);
    expect(frames(3)).toEqual(all);
  });

  it('names the track and keeps the previous file when an export fails', async () => {
    fs.writeFileSync(outPath, 'previous export');
    const before = fs.readdirSync('/home');
    const broken = makeData({
      features: [{ frame: 0, keyframe: true, bounds: 5 as unknown as Feature['bounds'] }],
    });
    await expect(serializeFile(outPath, broken, videoMeta)).rejects.toThrow('Could not export track 2');
    expect(fs.readFileSync(outPath, 'utf8')).toBe('previous export');
    expect(fs.readdirSync('/home')).toEqual(before);
  });
});

// Returns the entries of the `# metadata` row (without the leading marker), or null if absent
function getMetadataFields(output: string[]): string[] | null {
  const metadataLine = output.find((line) => line.startsWith('# metadata'));
  if (metadataLine === undefined) {
    return null;
  }
  return (parseSync(metadataLine) as string[][])[0].slice(1);
}

function getDatasetInfoEntry(output: string[]): Record<string, unknown> | null {
  const fields = getMetadataFields(output);
  if (fields === null) {
    return null;
  }
  const entry = fields.find((field) => field.startsWith('dataset_info: '));
  return entry ? JSON.parse(entry.slice('dataset_info: '.length)) : null;
}

describe('VIAME datasetInfo passthrough', () => {
  const datasetInfo = {
    gfishsite_id: '2024TXN012',
    cruise: 2403,
    sta_lat: 26.8195,
    year: 2024,
  };

  it('writes a populated datasetInfo as one nested JSON entry on the # metadata line', async () => {
    const path = '/home/test.json';
    const stream = fs.createWriteStream(path);
    await serialize(stream, data, { ...meta, datasetInfo } as JsonConfig, new Set<string>(), {
      excludeBelowThreshold: false,
      header: true,
    });
    const output = fs.readFileSync(path).toString().split('\n');
    const parsed = getDatasetInfoEntry(output);
    // round-trips as a single key with numeric fields preserved and ids kept as strings
    expect(parsed).toEqual(datasetInfo);
    expect(typeof parsed?.cruise).toBe('number');
    expect(typeof parsed?.sta_lat).toBe('number');
    expect(typeof parsed?.gfishsite_id).toBe('string');
  });

  it('omits the datasetInfo entry entirely when datasetInfo is empty', async () => {
    const path = '/home/test.json';
    const stream = fs.createWriteStream(path);
    await serialize(stream, data, { ...meta, datasetInfo: {} } as JsonConfig, new Set<string>(), {
      excludeBelowThreshold: false,
      header: true,
    });
    const output = fs.readFileSync(path).toString().split('\n');
    const fields = getMetadataFields(output);
    expect(fields).not.toBeNull();
    expect(fields?.some((field) => field.startsWith('dataset_info'))).toBe(false);
  });

  it('restores datasetInfo from the # metadata line on parse', async () => {
    const path = '/home/test.json';
    const stream = fs.createWriteStream(path);
    await serialize(stream, data, { ...meta, datasetInfo } as JsonConfig, new Set<string>(), {
      excludeBelowThreshold: false,
      header: true,
    });
    const [parsedData] = await parseFile(path);
    expect(parsedData.datasetInfo).toEqual(datasetInfo);
  });

  // Drive an unusable dataset_info field straight into parse via a # metadata row.
  // Each case should be skipped with a warning rather than aborting the import.
  it.each([
    ['malformed JSON', 'dataset_info: {bad json}', /malformed dataset_info/],
    ['a JSON number', 'dataset_info: 42', /expected a JSON object but got number/],
    ['a JSON array', 'dataset_info: [1]', /expected a JSON object but got array/],
    ['JSON null', 'dataset_info: null', /expected a JSON object but got null/],
  ])('skips %s with a warning and no datasetInfo', async (_label, field, pattern) => {
    const [parsedData, warnings] = await parse(Readable.from(`# metadata,fps: 30,${field}`));
    expect(parsedData.datasetInfo).toBeUndefined();
    expect(warnings.some((w) => pattern.test(w))).toBe(true);
  });
});

describe('VIAME metadata quoting', () => {
  it('loads a file whose metadata line quotes only the value of an entry', async () => {
    const csv = [
      '# metadata, exec_time: 6, exported_by: write_object_track_set_viame_csv, exported_at: "Tue Apr 29 09:56:04 2025"',
      '1,input_list.txt,0,176,259,396,343,0.969113,0',
      '1,input_list.txt,1,217,143,380,201,0.590733,0',
    ].join('\n');
    const [data, warnings] = await parse(Readable.from([csv]));
    expect(data.execTime).toBe(6);
    expect(data.tracks[1].features.map((f) => f.frame)).toEqual([0, 1]);
    expect(warnings).toEqual([]);
  });
});

describe('Test Image Filenames', () => {
  it('testing image filenames', async () => {
    const imageMap = new Map([
      ['1', 0],
      ['2', 1],
      ['3', 2],
    ]);
    for (let i = 0; i < imageFilenameTests.length; i += 1) {
      const testPath = `/imageorder/${i}.csv`;
      const imageOrderData = imageFilenameTests[i];
      if (!imageOrderData.pass) {
        try {
        // eslint-disable-next-line no-await-in-loop
          await parseFile(testPath, imageMap);
        } catch (err) {
          expect((err as Error).toString()).toBe(imageOrderData.error);
        }
      } else {
        // eslint-disable-next-line no-await-in-loop
        const result = await parseFile(testPath, imageMap);
        expect(Object.values(result[0].tracks).length).toBeGreaterThan(0);
      }
    }
  });
});

describe('Images missing from the dataset', () => {
  const rows = [
    '0,1.png,0,10,10,20,20,1,-1,fish,0.9',
    '0,2.png,1,11,11,21,21,1,-1,fish,0.9',
    '0,3.png,2,12,12,22,22,1,-1,fish,0.9',
    '1,2.png,1,30,30,40,40,1,-1,crab,0.8',
  ].join('\n');

  it('skips detections on an image missing mid-sequence and warns', async () => {
    const [data, warnings] = await parse(Readable.from(rows), new Map([['1', 0], ['3', 1]]));
    expect(Object.keys(data.tracks)).toEqual(['0']);
    expect(data.tracks[0].features.map((f) => f.frame)).toEqual([0, 1]);
    expect([data.tracks[0].begin, data.tracks[0].end]).toEqual([0, 1]);
    expect(warnings.some((w) => w.includes('2.png') && w.includes('2 detection(s)'))).toBe(true);
  });

  it('keeps CSV frames and warns when no image matches', async () => {
    const [data, warnings] = await parse(Readable.from(rows), new Map([['a', 0], ['b', 1], ['c', 2]]));
    expect(data.tracks[0].features.map((f) => f.frame)).toEqual([0, 1, 2]);
    expect(warnings.some((w) => w.startsWith('None of the 3 image(s)') && w.includes('3.png'))).toBe(true);
  });

  it('does not warn when the image column is blank', async () => {
    const blank = rows.replace(/\d\.png/g, '');
    const [, warnings] = await parse(Readable.from(blank), new Map([['a', 0]]));
    expect(warnings).toEqual([]);
  });
});

afterEach(() => {
  mockfs.restore();
});

it('imports ordered subpixel centerlines and unrelated keypoints', async () => {
  const csv = '1,img.png,0,0,0,100,100,1,-1,fish,1,(kp) tail 90 10,(kp) spine_010 60.123456789 40,(kp) head 10 10,(kp) spine_002 40 30,(kp) eye 12 11';
  const [data] = await parse(Readable.from([csv]));
  const feature = Object.values(data.tracks)[0].features[0];
  const line = feature.geometry!.features.find((g) => g.geometry.type === 'LineString');
  expect(line?.geometry.coordinates).toEqual([[10, 10], [40, 30], [60.123456789, 40], [90, 10]]);
  expect(feature.geometry!.features.some((g) => g.properties?.key === 'eye')).toBe(true);
});

it('round-trips line-only JSON through CSV without rounding vertices', async () => {
  const coordinates = [[10.123456789, 20], [20, 30.987654321], [30, 20]];
  const annotation = {
    ...data,
    tracks: {
      1: {
        ...Object.values(data.tracks)[0],
        id: 1,
        begin: 0,
        end: 0,
        features: [{
          frame: 0,
          keyframe: true,
          bounds: [0, 0, 100, 100],
          geometry: {
            type: 'FeatureCollection',
            features: [{
              type: 'Feature',
              properties: { key: 'HeadTails' },
              geometry: { type: 'LineString', coordinates },
            }],
          },
        }],
      },
    },
  } as AnnotationSchema;
  let output = '';
  const stream = new Writable({ write(chunk, encoding, callback) { output += chunk.toString(); callback(); } });
  await serialize(stream, annotation, meta, new Set(), { excludeBelowThreshold: false, header: false });
  const [loaded] = await parse(Readable.from([output]));
  const geometry = Object.values(loaded.tracks)[0].features[0].geometry!;
  expect(geometry.features.find((f) => f.geometry.type === 'LineString')?.geometry.coordinates).toEqual(coordinates);
  expect(output).toContain('(kp) spine_001 20 30.987654321');
});
