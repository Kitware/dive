/**
 * Whether a finished measurement pipeline actually measured anything.
 *
 * A stereo measurement pipeline exits successfully even when it skipped every
 * detection (no head/tail line, no match on the other camera, ...), so the
 * "Pipeline Finished" prompt alone reads as success. After the result has been
 * loaded these helpers let the viewer say that it holds no lengths.
 */

interface MeasuredFeature {
  fishLength?: number;
  attributes?: Record<string, unknown>;
}

interface MeasuredTrack {
  features: readonly (MeasuredFeature | undefined)[];
}

/** Job titles look like "Running measure current annots default on <dataset>". */
export function isMeasurementPipelineTitle(title: string | undefined): boolean {
  const pipeline = (title ?? '').split(/\s+on\s+/i, 1)[0];
  return /(?:^|[\s_-])measure(?:ment)?(?:$|[\s_-])/i.test(pipeline);
}

function hasLength(feature: MeasuredFeature | undefined): boolean {
  if (!feature) return false;
  if (typeof feature.fishLength === 'number' && Number.isFinite(feature.fishLength) && feature.fishLength > 0) {
    return true;
  }
  const length = feature.attributes?.length;
  return (typeof length === 'string' || typeof length === 'number')
    && Number.isFinite(Number(length)) && Number(length) > 0;
}

/** Number of detections that carry a length, across the given tracks. */
export function countMeasuredDetections(tracks: Iterable<MeasuredTrack>): number {
  let count = 0;
  Array.from(tracks).forEach((track) => {
    track.features.forEach((feature) => {
      if (hasLength(feature)) count += 1;
    });
  });
  return count;
}

/**
 * Prompt text for a measurement pipeline whose loaded result has no lengths,
 * or null when there is nothing to say.
 */
export function noLengthsNotice(title: string | undefined, measuredCount: () => number): string[] | null {
  if (!isMeasurementPipelineTitle(title) || measuredCount() > 0) {
    return null;
  }
  return [
    `Pipeline: ${title}`,
    'The loaded result has no length measurements.',
    'Check the pipeline description for the required inputs. Some pipelines need a head/tail line on one or both cameras. Also check that the dataset has the correct stereo calibration.',
  ];
}
