import type { Pipe } from 'dive-common/apispec';
import { isDisparityImagePipeline } from 'dive-common/pipelineCreatesDataset';

/* Matches _PIPELINE_INPUT_PATTERN in server/dive_tasks/multicam_pipeline.py. */
const PIPELINE_INPUT_PATTERN = /utility_|filter_|transcode_|stereo_/;

/**
 * True when a pipeline reads the dataset's saved annotations as input.
 *
 * The web server reports `requiresInput` for trained packs, where it comes from
 * the pack folder's `requires_input` metadata. Every other pipe is recognized
 * by its filename.
 */
export default function pipelineRequiresInput(
  pipeline: Pick<Pipe, 'pipe' | 'requiresInput'>,
): boolean {
  if (pipeline.requiresInput !== undefined) {
    return pipeline.requiresInput;
  }
  // The disparity pipe is stereo_* but only needs stereo media + calibration.
  return !isDisparityImagePipeline(pipeline) && PIPELINE_INPUT_PATTERN.test(pipeline.pipe);
}
