/**
 * Sightings: detections of one animal in several frames and cameras.
 *
 * A survey that overlaps its own imagery sees most animals more than once.
 * The VIAME multi-camera suppressor (link_sightings_radius) writes a
 * `sighting_id` attribute shared by every detection it takes to be the same
 * animal, and `sighting_offset`, the distance in pixels between a detection
 * and the earlier one its id came from. Which of those detections is counted
 * is decided elsewhere (suppression regions, the suppression attribute, and
 * `best_view`, which keeps a detection counted inside a region); the id only
 * says which detections belong together, so a reviewer can look at every
 * view of an animal at once.
 *
 * Attributes are read from the track first and then from the detection, the
 * way the suppression attribute is.
 */
import type { StringKeyObject } from 'vue-media-annotator/BaseAnnotation';

export const SIGHTING_ATTRIBUTE = 'sighting_id';
export const SIGHTING_OFFSET_ATTRIBUTE = 'sighting_offset';
/** Set by the suppressor on a detection that is counted although a region covers it. */
export const BEST_VIEW_ATTRIBUTE = 'best_view';

interface AttributeCarrier { attributes?: StringKeyObject }

/** True, a nonzero number, or 'true'/'yes'/'on'/'1' in any case. */
export function isTruthyAttribute(value: unknown): boolean {
  if (value === true) return true;
  if (typeof value === 'number') return value !== 0;
  if (typeof value === 'string') {
    return ['true', 'yes', 'on', '1'].includes(value.trim().toLowerCase());
  }
  return false;
}

/** An attribute of a detection: the track's value when it has one, else the detection's. */
export function detectionAttribute(
  track: AttributeCarrier | undefined | null,
  feature: AttributeCarrier | undefined | null,
  key: string,
): unknown {
  const onTrack = track?.attributes?.[key];
  if (onTrack !== undefined && onTrack !== null && onTrack !== '') return onTrack;
  return feature?.attributes?.[key];
}

/** The sighting a detection belongs to, as text, or null when it has none. */
export function sightingIdOf(
  track: AttributeCarrier | undefined | null,
  feature: AttributeCarrier | undefined | null,
): string | null {
  const value = detectionAttribute(track, feature, SIGHTING_ATTRIBUTE);
  if (value === undefined || value === null) return null;
  const text = String(value).trim();
  return text === '' ? null : text;
}

/** Pixels between the detection and the one its sighting id came from, or null. */
export function sightingOffsetOf(
  track: AttributeCarrier | undefined | null,
  feature: AttributeCarrier | undefined | null,
): number | null {
  const value = Number(detectionAttribute(track, feature, SIGHTING_OFFSET_ATTRIBUTE));
  return Number.isFinite(value) ? value : null;
}

export function isBestView(
  track: AttributeCarrier | undefined | null,
  feature: AttributeCarrier | undefined | null,
): boolean {
  return isTruthyAttribute(detectionAttribute(track, feature, BEST_VIEW_ATTRIBUTE));
}

/** One view of a sighting, as far as agreement between views is concerned. */
export interface SightingView {
  type: string;
  confidence: number;
  counted: boolean;
}

/**
 * How much the views of a sighting need a person: higher sorts first.
 * Views naming different types come before everything else, then animals
 * counted more than once or not at all (a lone detection hidden by a
 * suppression region included), then the least confident ones.
 */
export function sightingConcern(views: readonly SightingView[]): number {
  if (views.length === 0) return 0;
  const types = new Set(views.map((view) => view.type));
  const counted = views.filter((view) => view.counted).length;
  const weakest = Math.min(...views.map((view) => view.confidence));
  return (types.size > 1 ? 4 : 0) + (counted !== 1 ? 2 : 0) + (1 - Math.min(1, Math.max(0, weakest)));
}

/** A sighting id no detection in `existing` carries, for a view split off its sighting. */
export function freshSightingId(existing: Iterable<string>): string {
  let highest = 0;
  Array.from(existing).forEach((id) => {
    const numeric = Number(id);
    if (Number.isFinite(numeric)) highest = Math.max(highest, Math.floor(numeric));
  });
  return String(highest + 1);
}

/** What `collectSightingMembers` needs of a track: a stored track or the annotator's. */
export interface SightingTrack extends AttributeCarrier {
  id: number;
  begin: number;
  confidencePairs: readonly (readonly [string, number])[];
  /** May be sparse (the annotator indexes keyframes by frame). */
  features: readonly ((AttributeCarrier & { frame: number }) | undefined)[];
}

/** One detection of a sighting. */
export interface SightingMember {
  camera: string;
  trackId: number;
  frame: number;
  type: string;
  confidence: number;
  bestView: boolean;
  /** Pixels to the detection its id came from; null for the first view. */
  offset: number | null;
}

/**
 * Every detection carrying `sightingId`, over the given cameras, in camera
 * then frame order. A track-level id yields the track's first frame; ids on
 * detections yield one member per detection.
 */
export function collectSightingMembers(
  cameras: Iterable<readonly [string, Iterable<SightingTrack>]>,
  sightingId: string,
): SightingMember[] {
  const members: SightingMember[] = [];
  Array.from(cameras).forEach(([camera, tracks]) => {
    Array.from(tracks).forEach((track) => {
      const top = track.confidencePairs.reduce<readonly [string, number] | null>(
        (best, pair) => (best === null || pair[1] > best[1] ? pair : best),
        null,
      );
      const base = {
        camera, trackId: track.id, type: top ? top[0] : '', confidence: top ? top[1] : 0,
      };
      if (sightingIdOf(track, null) === sightingId) {
        const first = track.features.find((feature) => feature && feature.frame === track.begin);
        members.push({
          ...base,
          frame: track.begin,
          bestView: isBestView(track, first),
          offset: sightingOffsetOf(track, first),
        });
        return;
      }
      // forEach skips the holes of a sparse keyframe array.
      track.features.forEach((feature) => {
        if (feature && sightingIdOf(null, feature) === sightingId) {
          members.push({
            ...base,
            frame: feature.frame,
            bestView: isBestView(track, feature),
            offset: sightingOffsetOf(track, feature),
          });
        }
      });
    });
  });
  return members.sort((a, b) => a.frame - b.frame);
}
