import type { VideoSearchResult } from 'dive-common/apispec';
import girderRest from 'platform/web-girder/plugins/girder';

export interface QueryHit extends VideoSearchResult {
  datasetId: string;
  key: string;
}
export interface QueryArtifact {
  id: string;
  operation: 'index' | 'search';
  name: string;
  datasetIds: string[];
  jobId?: string;
  ready: boolean;
  method?: string;
  created?: string;
  response?: { results: QueryHit[] };
}
export interface QueryFeedback { positive: string[]; negative: string[] }
export interface SearchRequest {
  operation: 'search';
  indexIds: string[];
  image: string;
  boxes: number[][];
  feedback: QueryFeedback[];
}
export async function listQueryIndexes() {
  return (await girderRest.get<QueryArtifact[]>('dive_query')).data;
}
export async function loadQuery(id: string) {
  return (await girderRest.get<QueryArtifact>(`dive_query/${id}`)).data;
}
export async function loadQueryRequest(id: string) {
  return (await girderRest.get<SearchRequest>(`dive_query/${id}/request`)).data;
}
export async function submitQuery(request: SearchRequest | {
  operation: 'index'; datasetId: string; method: string;
}) {
  return (await girderRest.post<QueryArtifact>('dive_query', request)).data;
}
export async function removeQuery(id: string) {
  await girderRest.delete(`dive_query/${id}`);
}
export async function queryJobStatus(jobId: string) {
  return (await girderRest.get<{ status: number }>(`job/${jobId}`)).data.status;
}

/** The server rejects a larger decoded PNG. */
const MAX_EXEMPLAR_BYTES = 10 * 1024 * 1024;
type QueryBox = [number, number, number, number];

function dataUrlBytes(dataUrl: string): number {
  return Math.floor(((dataUrl.length - dataUrl.indexOf(',') - 1) * 3) / 4);
}

function decodeImage(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('Cannot read the exemplar image.'));
    image.src = dataUrl;
  });
}

/**
 * Keep an exemplar under the upload limit: crop to the drawn box plus some
 * context, then scale down if that is still too large. The box follows.
 */
export async function fitQueryImage(
  dataUrl: string,
  box: QueryBox | null,
  maxBytes = MAX_EXEMPLAR_BYTES,
): Promise<{ image: string; box: QueryBox | null }> {
  if (dataUrlBytes(dataUrl) <= maxBytes) return { image: dataUrl, box };
  const source = await decodeImage(dataUrl);
  let [left, top, right, bottom] = [0, 0, source.naturalWidth, source.naturalHeight];
  if (box) {
    const padX = Math.round((box[2] - box[0]) / 2);
    const padY = Math.round((box[3] - box[1]) / 2);
    left = Math.max(0, Math.floor(box[0]) - padX);
    top = Math.max(0, Math.floor(box[1]) - padY);
    right = Math.min(right, Math.ceil(box[2]) + padX);
    bottom = Math.min(bottom, Math.ceil(box[3]) + padY);
  }
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Cannot create the exemplar image.');
  let scale = 1;
  for (let attempt = 0; attempt < 6; attempt += 1) {
    canvas.width = Math.max(1, Math.round((right - left) * scale));
    canvas.height = Math.max(1, Math.round((bottom - top) * scale));
    context.drawImage(source, left, top, right - left, bottom - top, 0, 0, canvas.width, canvas.height);
    const image = canvas.toDataURL('image/png');
    const bytes = dataUrlBytes(image);
    if (bytes <= maxBytes) {
      const scaleX = canvas.width / (right - left);
      const scaleY = canvas.height / (bottom - top);
      return {
        image,
        box: box && [
          (box[0] - left) * scaleX, (box[1] - top) * scaleY,
          (box[2] - left) * scaleX, (box[3] - top) * scaleY,
        ],
      };
    }
    scale *= 0.9 * Math.sqrt(maxBytes / bytes);
  }
  throw new Error('The exemplar image is too large; choose a smaller image.');
}

/** Decode in the browser and send only the selected still frame to the worker. */
export function captureQueryImage(source: HTMLImageElement | HTMLVideoElement): string {
  const video = source instanceof HTMLVideoElement;
  const width = video ? source.videoWidth : source.naturalWidth;
  const height = video ? source.videoHeight : source.naturalHeight;
  if (!width || !height) throw new Error('Wait for the image or video frame to load.');
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Cannot create the exemplar image.');
  context.drawImage(source, 0, 0);
  return canvas.toDataURL('image/png');
}
