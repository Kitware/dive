import { getRouteFromLocation } from './utils';
import type { LocationType } from './store/types';

/**
 * The page last shown for each browsed location, so that returning to one (from the
 * annotator, or from a subfolder) shows the same rows. Kept until the app reloads.
 */
const pages = new Map<string, number>();

export function getBrowserPage(location: LocationType | null): number {
  return (location && pages.get(getRouteFromLocation(location))) || 1;
}

export function setBrowserPage(location: LocationType | null, page: number): void {
  if (location) {
    pages.set(getRouteFromLocation(location), page);
  }
}

/** The nearest page that exists, for a remembered page of a list that has since shrunk. */
export function clampPage(page: number, itemsPerPage: number, total: number): number {
  const pageCount = itemsPerPage > 0 ? Math.ceil(total / itemsPerPage) : 1;
  return Math.min(page, Math.max(pageCount, 1));
}
