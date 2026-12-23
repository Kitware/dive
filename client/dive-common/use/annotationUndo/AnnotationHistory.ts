import { computed, ref, toRaw } from 'vue';
import { cloneDeep, isEqual } from 'lodash';
import type CameraStore from 'vue-media-annotator/CameraStore';
import type { MarkChangesPending } from 'vue-media-annotator/BaseAnnotationStore';
import type TrackStore from 'vue-media-annotator/TrackStore';
import type GroupStore from 'vue-media-annotator/GroupStore';
import Track, { Feature, TrackData } from 'vue-media-annotator/track';
import Group, { GroupData } from 'vue-media-annotator/Group';

/** Max undo steps retained per session when no limit is passed to the constructor. */
export const DEFAULT_ANNOTATION_UNDO_LIMIT = 20;

type Location = { camera: string; kind: 'track' | 'group'; id: number };
type Snapshot = { index: number } & (
  { kind: 'track'; data: TrackData; set?: string }
  | { kind: 'group'; data: GroupData }
);
type Change = { location: Location; before?: Snapshot };
/** `group` marks a step built up from several background writes. */
type Step = { changes: Change[]; group?: object };

/**
 * Deep copy of serialized annotation data. structuredClone is several times faster than
 * lodash's cloneDeep, which matters when the baseline copies every annotation at load;
 * data that cannot be structured-cloned (a reactive proxy, say) falls back to cloneDeep.
 */
function deepCopy<T>(value: T): T {
  if (typeof structuredClone === 'function') {
    try {
      return structuredClone(value);
    } catch {
      // fall through
    }
  }
  return cloneDeep(value);
}

function locationKey(location: Location) {
  return JSON.stringify([location.camera, location.kind, location.id]);
}

/** Session-local, bounded undo history. Only changed annotations are copied per edit. */
export default class AnnotationHistory {
  private baseline = new Map<string, Snapshot>();

  private pending = new Map<string, Location>();

  private steps: Step[] = [];

  private active = false;

  private restoring = false;

  private generation = 0;

  private count = ref(0);

  readonly busy = ref(0);

  readonly canUndo = computed(() => this.count.value > 0 && this.active && !this.busy.value);

  constructor(
    private cameras: CameraStore,
    private limit = DEFAULT_ANNOTATION_UNDO_LIMIT,
  ) {
    if (limit < 1) throw new Error('Undo history must retain at least one edit');
  }

  /**
   * Copy an annotation's current state. `knownIndex` skips the position lookup, which
   * scans the whole ID list and so made capturing every annotation quadratic.
   */
  private capture(location: Location, knownIndex?: number): Snapshot | undefined {
    const camera = this.cameras.camMap.value.get(location.camera);
    if (location.kind === 'track') {
      const track = camera?.trackStore.getPossible(location.id);
      // Starting a tool creates an empty track; the first real shape is the edit.
      if (!track || !track.featureIndex.length) return undefined;
      return {
        kind: 'track',
        data: deepCopy(track.serialize()),
        set: track.set,
        index: knownIndex ?? camera!.trackStore.annotationIds.value.indexOf(location.id),
      };
    }
    const group = camera?.groupStore.getPossible(location.id);
    return group ? {
      kind: 'group',
      data: deepCopy(group.serialize()),
      index: knownIndex ?? camera!.groupStore.annotationIds.value.indexOf(location.id),
    } : undefined;
  }

  private refreshPositions(locations: Location[]) {
    const stores = new Set<string>();
    locations.forEach(({ camera, kind }) => {
      const key = JSON.stringify([camera, kind]);
      if (stores.has(key)) return;
      stores.add(key);
      const store = this.cameras.camMap.value.get(camera)?.[kind === 'track' ? 'trackStore' : 'groupStore'];
      store?.annotationIds.value.forEach((id, index) => {
        const itemKey = locationKey({ camera, kind, id });
        const snapshot = this.baseline.get(itemKey);
        if (snapshot && snapshot.index !== index) {
          this.baseline.set(itemKey, { ...snapshot, index });
        }
      });
    });
  }

  /** Establish a baseline after loading; imported data is never an undo step. */
  start() {
    this.reset();
    this.cameras.camMap.value.forEach((camera, name) => {
      (['track', 'group'] as const).forEach((kind) => {
        const store = kind === 'track' ? camera.trackStore : camera.groupStore;
        // Read the raw list: the reactive one tracks every element read.
        toRaw(store.annotationIds.value).forEach((id, index) => {
          const location = { camera: name, kind, id };
          const snapshot = this.capture(location, index);
          if (snapshot) this.baseline.set(locationKey(location), snapshot);
        });
      });
    });
    this.active = true;
  }

  reset() {
    this.active = false;
    this.generation += 1;
    this.baseline.clear();
    this.pending.clear();
    this.steps = [];
    this.count.value = 0;
    this.busy.value = 0;
  }

  record(change: Parameters<MarkChangesPending>[0]) {
    if (!this.active || this.restoring) return;
    const item = change.track ?? change.group;
    if (!item) return;
    const location: Location = {
      camera: change.cameraName, kind: change.track ? 'track' : 'group', id: item.id,
    };
    const alreadyScheduled = this.pending.size > 0;
    this.pending.set(locationKey(location), location);
    if (alreadyScheduled) return;
    // A single gesture can update bounds, geometry, attributes and both cameras.
    // Wait for all synchronous notifications before capturing its final state.
    const { generation } = this;
    Promise.resolve().then(() => {
      if (generation === this.generation) this.flush();
    });
  }

  flush(group?: object) {
    if (this.busy.value || !this.active || this.restoring) return;
    const step: Change[] = [];
    this.pending.forEach((location, key) => {
      const before = this.baseline.get(key);
      const after = this.capture(location);
      if (!isEqual(before, after)) step.push({ location, before });
      if (after) this.baseline.set(key, after);
      else this.baseline.delete(key);
    });
    this.refreshPositions([...this.pending.values()]);
    this.pending.clear();
    if (step.length) {
      const last = this.steps[this.steps.length - 1];
      if (group && last?.group === group) {
        // Keep the oldest snapshot: that is what undoing the whole step restores.
        const known = new Set(last.changes.map(({ location }) => locationKey(location)));
        last.changes.push(...step.filter(({ location }) => !known.has(locationKey(location))));
      } else this.steps.push({ changes: step, group });
      if (this.steps.length > this.limit) this.steps.shift();
    }
    this.count.value = this.steps.length;
  }

  /**
   * Apply one write of a long background task. Its writes share an undo step,
   * apart from edits the user makes meanwhile: an edit in between starts a new
   * step, so steps always undo in the order they happened. Unlike run(), undo
   * stays available between writes.
   */
  grouped(group: object, write: () => void) {
    this.flush();
    write();
    this.flush(group);
  }

  /** Keep asynchronous stereo results with the gesture that requested them. */
  async run<T>(operation: () => Promise<T>): Promise<T> {
    const { generation } = this;
    this.busy.value += 1;
    try {
      return await operation();
    } finally {
      if (generation === this.generation) {
        this.busy.value -= 1;
        this.flush();
      }
    }
  }

  undo(prepare?: () => void): boolean {
    this.flush();
    if (!this.canUndo.value) return false;
    const step = this.steps.pop()!.changes;
    this.restoring = true;
    try {
      prepare?.();
      const storeFor = ({ camera, kind }: Location) => (
        this.cameras.camMap.value.get(camera)![kind === 'track' ? 'trackStore' : 'groupStore']
      );
      // Remove all affected entries before restoring them in their original order.
      const affected = new Map<TrackStore | GroupStore, number[]>();
      step.forEach(({ location }) => {
        const store = storeFor(location);
        if (!affected.has(store)) affected.set(store, []);
        if (store.getPossible(location.id)) affected.get(store)!.push(location.id);
      });
      // Restored order, built on plain arrays and assigned once per store: splicing the
      // reactive lists for each entry can hang the browser when undoing a bulk deletion.
      const restoredIds = new Map<TrackStore | GroupStore, number[]>();
      affected.forEach((ids, store) => {
        store.removeMany(ids);
        restoredIds.set(store, [...store.annotationIds.value]);
      });
      step.sort((a, b) => (a.before?.index ?? 0) - (b.before?.index ?? 0));
      step.forEach(({ location, before }) => {
        const key = locationKey(location);
        if (!before) {
          this.baseline.delete(key);
          return;
        }
        const camera = this.cameras.camMap.value.get(location.camera)!;
        const snapshot = cloneDeep(before);
        if (snapshot.kind === 'track') {
          const features: Feature[] = [];
          snapshot.data.features.forEach((feature) => { features[feature.frame] = feature; });
          // Do not use the import path, which normalizes/discards some geometry.
          camera.trackStore.insert(new Track(location.id, {
            ...snapshot.data, features, set: snapshot.set,
          }));
        } else {
          camera.groupStore.insert(Group.fromJSON(snapshot.data));
        }
        // An index past the end of the list appends.
        restoredIds.get(storeFor(location))!.splice(snapshot.index, 0, location.id);
        this.baseline.set(key, before);
      });
      restoredIds.forEach((ids, store) => {
        // eslint-disable-next-line no-param-reassign
        store.annotationIds.value = ids;
      });
      this.refreshPositions(step.map(({ location }) => location));
    } finally {
      this.restoring = false;
      this.count.value = this.steps.length;
    }
    return true;
  }
}
