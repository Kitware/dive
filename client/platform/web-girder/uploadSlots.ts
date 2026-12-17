import isFrameMetadataSourceName from 'dive-common/frameMetadata/naming';
import { JsonConfigRegEx, isSpeciesListName, speciesListFileTypes } from 'dive-common/constants';
import type { IgnoredUploadFile } from './api/dataset.service';

export interface SuggestedUploadSlots {
  mediaList: File[];
  annotationFile: File | null;
  configFile: File | null;
  speciesFile: File | null;
  metadataFile: File | null;
  /**
   * Picked files no slot can hold, each with the reason. A dataset takes at most one
   * annotation source, one species list, and one metadata attachment, so the extras are
   * reported to the user instead of being placed in a slot that would make the whole
   * selection fail validation.
   */
  unslotted: IgnoredUploadFile[];
}

const ONE_ANNOTATION_REASON = 'Only one annotation file can be uploaded per dataset';
const ONE_CONFIG_REASON = 'Only one configuration file can be uploaded per dataset';
const ONE_METADATA_REASON = 'Only one metadata file can be uploaded per dataset';
const ONE_SPECIES_REASON = 'Only one species list can be uploaded per dataset';

/** Files the server classifies as annotation sources, in the order this split prefers them. */
function annotationCandidates(files: File[], configurationFiles: File[]): File[] {
  const matching = (test: (name: string) => boolean) => files.filter(
    (file) => !configurationFiles.includes(file) && test(file.name),
  );
  return [
    ...matching((name) => name.includes('.csv')),
    ...matching((name) => name.includes('.yml') || name.includes('.yaml')),
    ...matching((name) => name.includes('.json')),
  ];
}

/**
 * The file to upload from the species slot. The slot says what the file is, but the server only
 * sees its name, so one with any other name is sent as `{name}.species.{ext}`.
 */
export function namedSpeciesFile(file: File): File {
  const [, stem, extension] = /^(.*)\.([^.]*)$/.exec(file.name) ?? [];
  if (isSpeciesListName(file.name) || !speciesListFileTypes.includes(extension?.toLowerCase())) {
    return file;
  }
  const name = `${stem.replace(/[-_ ]species$/i, '')}.species.${extension}`;
  return new File([file], name, { type: file.type, lastModified: file.lastModified });
}

/**
 * Auto-suggest a picked selection into the per-role upload slots.
 *
 * Only a reserved-name attachment is assigned to the metadata slot here;
 * media/annotation/config placement is a convenience split the server re-validates at upload.
 * Every input file lands in exactly one slot or in `unslotted`, so nothing the user picked is
 * ever silently dropped.
 */
export default function suggestUploadSlots(fileList: File[]): SuggestedUploadSlots {
  const isMetadata = (file: File) => isFrameMetadataSourceName(file.name);
  const rest = fileList.filter((file) => !isMetadata(file));
  const [metadataFile = null, ...extraMetadata] = fileList.filter(isMetadata);
  const configFiles = rest.filter((f) => JsonConfigRegEx.test(f.name));
  const [configFile = null, ...extraConfigs] = configFiles;
  // A species list is configuration with its own slot, so it never competes with the
  // dataset's own config.json or with its annotations for a place in the upload.
  const speciesFiles = rest.filter(
    (f) => !configFiles.includes(f) && isSpeciesListName(f.name),
  );
  const [speciesFile = null, ...extraSpecies] = speciesFiles;
  const nonAnnotation = [...configFiles, ...speciesFiles];
  const [annotationFile = null, ...extraAnnotations] = annotationCandidates(rest, nonAnnotation);
  const claimed = new Set<File>([
    ...nonAnnotation,
    ...(annotationFile ? [annotationFile] : []),
    ...extraAnnotations,
  ]);
  return {
    mediaList: rest.filter((f) => !claimed.has(f)),
    annotationFile,
    configFile,
    speciesFile,
    metadataFile,
    unslotted: [
      ...extraAnnotations.map((f) => ({ name: f.name, reason: ONE_ANNOTATION_REASON })),
      ...extraConfigs.map((f) => ({ name: f.name, reason: ONE_CONFIG_REASON })),
      ...extraSpecies.map((f) => ({ name: f.name, reason: ONE_SPECIES_REASON })),
      ...extraMetadata.map((f) => ({ name: f.name, reason: ONE_METADATA_REASON })),
    ],
  };
}
