import {
  ref, Ref, computed, shallowReactive,
} from 'vue';
import IntervalTree from '@flatten-js/interval-tree';
import type Track from './track';
import type Group from './Group';
import type { AnnotationId, ConfidencePair, NotifierFuncParams } from './BaseAnnotation';

export type MarkChangesPending = ({
  action,
  track,
  group,
  cameraName,
}: {
  action: 'upsert' | 'delete';
    track?: Track;
    group?: Group;
    cameraName: string;
}) => void;

export interface InsertArgs {
  imported?: boolean;
  afterId?: AnnotationId;
}

//A subset of Track so copies of full track aren't passed around
// eslint-disable-next-line @typescript-eslint/no-unused-vars
export interface SortedAnnotation<T> {
  id: AnnotationId;
  begin: number;
  end: number;
  confidencePairs: ConfidencePair[];
  getType: (index?: number) => string;
}

function isTrack(value: Track | Group): value is Track {
  return (value as Track).features !== undefined;
}

/**
 * BaseAnnotationStore performs operations on a collection of annotations, such as
 * add and remove.  Operations on individual annotations, such as setting
 * and deleting detections, should be performed directly on the annotation
 * object.  BaseAnnotationStore will observe these changes and react if necessary.
 */
export default abstract class BaseAnnotationStore<T extends Track | Group> {
  markChangesPending: MarkChangesPending;

  /* Non-reactive state
   *
   * AnnotationMap is provided for lookup by computed functions and templates.
   * Note that an annotation class instance must NEVER be returned in its entirety by
   * a computed function.
   */
  annotationMap: Map<AnnotationId, OneOf<T, [Group, Track]>>;

  intervalTree: IntervalTree<string>;

  /* Reactive state
   *
   * annotationIds is a list of ID keys into annotationMap.  Used to watch for add and remove
   * events that change the quantity of annotations
   *
   * members holds the same IDs as annotationIds.  Use members.has(id) to depend on whether
   * one annotation exists without depending on the rest of the list.
   *
   * canary is updated whenever an annotation being watched changes.  Used to watch for
   * update events on existing annotations.  If your computed function relies on a property
   * of an annotation, it must depend() on the canary.
   */
  annotationIds: Ref<AnnotationId[]>;

  members: Set<AnnotationId>;

  sorted: Ref<SortedAnnotation<Track | Group>[]>;

  cameraName: string;

  private canary: Ref<number>;

  enableSorting: Ref<boolean>; //Sorting is false to start with

  constructor({ markChangesPending, cameraName }:
    { markChangesPending: MarkChangesPending; cameraName: string }) {
    this.markChangesPending = markChangesPending;
    this.cameraName = cameraName;
    this.annotationMap = new Map();
    this.annotationIds = ref([]);
    this.members = shallowReactive(new Set<AnnotationId>());
    this.intervalTree = new IntervalTree<string>();
    this.canary = ref(0);
    this.enableSorting = ref(false);
    this.sorted = computed(() => {
      this.depend();
      // Prevent sorting when loading data
      if (!this.enableSorting.value) {
        return [];
      }
      return this.annotationIds.value
        .map((trackId) => {
          const track = this.get(trackId);
          return {
            begin: track.begin,
            end: track.end,
            id: track.id,
            confidencePairs: track.confidencePairs,
            getType: (index?: number) => ((track.confidencePairs[index || 0][0]) || 'unknown'),
          };
        })
        .sort((a, b) => a.begin - b.begin);
    });
  }

  /**
   * By accessing the canary.value, depend sets up a dependency
   * on the notifier, allowing dependants to re-compute.
   *
   * Using Vue reactivity hooks naturally debounces updates to the canary.
   */
  private depend() {
    return this.canary.value;
  }

  setEnableSorting() {
    this.enableSorting.value = true;
  }

  get(annotationId: AnnotationId) {
    const value = this.annotationMap.get(annotationId);
    if (value === undefined) {
      throw new Error(`Annotation ID ${annotationId} not found in annotationMap.`);
    }
    return value;
  }

  /**
   * Some instances require returning the undefined value for checking purposes
   * That requires setting the error value to false
   */
  getPossible(annotationId: AnnotationId) {
    return this.annotationMap.get(annotationId);
  }

  getNewId() {
    if (this.annotationIds.value.length) {
      return this.annotationIds.value.reduce((prev, current) => Math.max(prev, current)) + 1;
    }
    return 0;
  }

  notify(
    { item, event, oldValue }: {
      item: OneOf<T, [Group, Track]>;
      event: string;
      oldValue: unknown;
    },
  ) {
    if (event === 'bounds') {
      const oldInterval = oldValue as [number, number];
      this.intervalTree.remove(oldInterval, item.id.toString());
      this.intervalTree.insert([item.begin, item.end], item.id.toString());
    }
    this.canary.value += 1;
    if (isTrack(item)) {
      this.markChangesPending({ action: 'upsert', track: item, cameraName: this.cameraName });
    } else {
      this.markChangesPending({ action: 'upsert', group: item, cameraName: this.cameraName });
    }
  }

  insert(value: OneOf<T, [Group, Track]>, args?: InsertArgs) {
    value.setNotifier((params: NotifierFuncParams<OneOf<T, [Group, Track]>>) => {
      this.notify(params);
    });
    this.annotationMap.set(value.id, value);
    this.members.add(value.id);
    this.intervalTree.insert([value.begin, value.end], value.id.toString());
    if (args && args.afterId) {
      /* Insert specifically after another annotationId */
      const insertIndex = this.annotationIds.value.indexOf(args.afterId) + 1;
      this.annotationIds.value.splice(insertIndex, 0, value.id);
    } else {
      this.annotationIds.value.push(value.id);
    }
    if (!args?.imported) {
      if (isTrack(value)) {
        this.markChangesPending({ action: 'upsert', track: value, cameraName: this.cameraName });
      } else {
        this.markChangesPending({ action: 'upsert', group: value, cameraName: this.cameraName });
      }
    }
  }

  remove(annotationId: AnnotationId, disableNotifications = false): void {
    this.removeMany([annotationId], disableNotifications);
  }

  /**
   * Remove a set of annotations with a single annotationIds update.  Splicing the reactive
   * array instead would notify everything that reads the list once per shifted index, for
   * every removed ID, which can hang the browser on a large set.
   *
   * Throws before changing anything if an annotation is missing from one of the indexes.
   */
  removeMany(annotationIds: readonly AnnotationId[], disableNotifications = false): void {
    const removed = new Set(annotationIds);
    if (removed.size === 0) {
      return;
    }
    const values = Array.from(removed, (id) => this.get(id));
    const remaining = this.annotationIds.value.filter((id) => !removed.has(id));
    if (this.annotationIds.value.length - remaining.length !== removed.size) {
      throw new Error(`Some of AnnotationIds ${Array.from(removed)} not found in annotationIds.`);
    }
    values.forEach(({ id, begin, end }) => {
      if (!this.intervalTree.exist([begin, end], id.toString())) {
        throw new Error(`AnnotationId ${id} with range ${begin},${end} not found in tree.`);
      }
    });
    // Update the list before the map so that it never refers to a missing annotation.
    this.annotationIds.value = remaining;
    values.forEach((value) => this.detach(value, disableNotifications));
  }

  /** Drop an annotation already taken out of annotationIds from the remaining indexes. */
  protected detach(value: OneOf<T, [Group, Track]>, disableNotifications: boolean): void {
    this.intervalTree.remove([value.begin, value.end], value.id.toString());
    value.setNotifier(undefined);
    this.annotationMap.delete(value.id);
    this.members.delete(value.id);
    if (!disableNotifications) {
      if (isTrack(value)) {
        this.markChangesPending({ action: 'delete', track: value, cameraName: this.cameraName });
      } else {
        this.markChangesPending({ action: 'delete', group: value, cameraName: this.cameraName });
      }
    }
  }

  clearAll() {
    this.annotationMap.clear();
    this.members.clear();
    this.intervalTree.clear();
    this.annotationIds.value = [];
  }
}
