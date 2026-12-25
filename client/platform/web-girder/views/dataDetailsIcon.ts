import type { LocationType } from '../store/types';

/** Root pages (e.g. the list of all collections) have a `type` instead of a `_modelType`. */
const rootIcons = {
  collections: '$collection',
  users: '$user',
  root: '$globe',
};

/** Icon alias for the details title. `datum` is empty when several rows are selected. */
export default function dataDetailsIcon(datum?: LocationType | null): string {
  if (!datum) {
    return '$fileMultiple';
  }
  return '_modelType' in datum ? `$${datum._modelType}` : rootIcons[datum.type];
}
