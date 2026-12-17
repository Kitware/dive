import vtkActor from '@kitware/vtk.js/Rendering/Core/Actor';
import { AnnotationId } from 'vue-media-annotator/BaseAnnotation';
import { RGBColor } from './lookupTable';

export type FrameNumber = number;

export type Position = [number, number, number];

export type TrackTracker = {
  trackActor: vtkActor;
  hidden: boolean; // true if the track should remain hidden whatever happens
  detectionsMap: Map<FrameNumber, Position>;
  trackColor: RGBColor;
  trackType: string;
};

export type TracksMap = Map<AnnotationId, TrackTracker>;

export type FramesMap = Map<FrameNumber, {
  trackIds: AnnotationId[];
  positions: Position[];
}>;

/** A detection drawn on the current frame. */
export type ShownDetection = {
  trackId: AnnotationId;
  position: Position;
};

export default class TrackManager {
  tracksMap: TracksMap;

  framesMap: FramesMap;

  /** Detections drawn for the current frame, used to place their labels. */
  shownDetections: ShownDetection[];

  constructor() {
    this.tracksMap = new Map();
    this.framesMap = new Map();
    this.shownDetections = [];
  }

  registerTrack(
    trackId: AnnotationId,
    trackActor: vtkActor,
    frameDetections: Array<[FrameNumber, Position]>,
    trackColor: RGBColor,
    trackType: string,
  ) {
    const detectionsMap = new Map<FrameNumber, Position>();

    frameDetections.forEach(([frameNumber, position]) => {
      detectionsMap.set(frameNumber, position);

      const frameTracker = this.framesMap.get(frameNumber);

      if (frameTracker) {
        frameTracker.trackIds.push(trackId);
        frameTracker.positions.push(position);
      } else {
        this.framesMap.set(frameNumber, {
          trackIds: [trackId],
          positions: [position],
        });
      }
    });

    this.tracksMap.set(trackId, {
      trackActor,
      detectionsMap,
      hidden: false, // track should not be hidden by default
      trackColor,
      trackType,
    });
  }

  /** Forget a track and its detections; returns it so its actor can be deleted. */
  removeTrack(trackId: AnnotationId) {
    const trackTracker = this.tracksMap.get(trackId);
    if (!trackTracker) {
      return undefined;
    }
    trackTracker.detectionsMap.forEach((_, frameNumber) => {
      const frameTracker = this.framesMap.get(frameNumber);
      if (!frameTracker) return;
      const idx = frameTracker.trackIds.indexOf(trackId);
      if (idx >= 0) {
        frameTracker.trackIds.splice(idx, 1);
        frameTracker.positions.splice(idx, 1);
      }
      if (frameTracker.trackIds.length === 0) {
        this.framesMap.delete(frameNumber);
      }
    });
    this.tracksMap.delete(trackId);
    return trackTracker;
  }

  getFrameTracker(frameNumber: FrameNumber) {
    return this.framesMap.get(frameNumber);
  }

  forEachTrack(cb: (track: TrackTracker, trackId: AnnotationId) => void) {
    this.tracksMap.forEach(cb);
  }

  getTrack(trackId: AnnotationId) {
    return this.tracksMap.get(trackId);
  }
}
