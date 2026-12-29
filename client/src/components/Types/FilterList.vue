<script lang="ts">
import {
  computed, defineComponent, onBeforeUnmount, onMounted, PropType, reactive, ref, Ref,
  watch,
} from 'vue';
import {
  debounce, difference, union,
} from 'lodash';

import { clientSettings } from 'dive-common/store/settings';
import { parentDatasetId } from 'dive-common/compositeDatasetId';
import { compileHierarchy } from 'dive-common/typeHierarchy';
import { typeListViewStore } from './typeListViewState';
import {
  useCameraStore, useDatasetId, useHandler, useReadOnlyMode, useTime,
  usePendingSaveCount,
} from '../../provides';
import TooltipBtn from '../TooltipButton.vue';
import TypeEditor from './TypeEditor.vue';
import TypeItem from './TypeItem.vue';
import BaseFilterControls, { AnnotationWithContext } from '../../BaseFilterControls';
import type { AnnotationId } from '../../BaseAnnotation';
import TrackFilterControls from '../../TrackFilterControls';
import Track from '../../track';
import Group from '../../Group';
import StyleManager from '../../StyleManager';
import {
  createRegionSuppressionTester, getSuppressedTrackIds, hasSuppressionAttribute,
  suppressionTypeResolver,
} from '../../use/suppression';
import {
  buildTypeListModel, countResolvedTypes, TypeListModel, TypeListRow,
  updateHierarchyCheckedTypes,
} from './typeListHierarchy';

/* Row height shared by the type rows, the shared-lineage breadcrumb, and the
   scroller's height accounting. Mirrored by `$row-height` in the style block. */
const ROW_HEIGHT = 30;
const EMPTY_HIERARCHY_INDEX = compileHierarchy({});

interface VirtualTypeItem extends TypeListRow {
  confidenceFilterNum: number;
  displayText: string;
  displayTooltip: string;
  color: string;
  tree: boolean;
  isSuppressionType: boolean;
  suppressionThreshold: number;
}

function countPair(frame: string, total: string, showFrame: boolean, showTotal: boolean): string {
  return [showFrame ? frame : '', showTotal ? total : ''].filter((part) => part).join(' / ');
}

function typeRowLabels(
  type: string,
  total: number,
  frame: number,
  showTotal: boolean,
  showFrame: boolean,
): { displayText: string; displayTooltip: string } {
  const counts = countPair(`${frame}`, `${total}`, showFrame, showTotal);
  const displayText = counts ? `${counts}\u00A0 ${type}` : type;
  if (showTotal && !showFrame) {
    return { displayText, displayTooltip: `${type} - ${total} in the dataset` };
  }
  if (showFrame && !showTotal) {
    return { displayText, displayTooltip: `${type} - ${frame} on this frame` };
  }
  return { displayText, displayTooltip: displayText };
}

export default defineComponent({
  name: 'FilterList',

  components: { TypeEditor, TooltipBtn, TypeItem },

  props: {
    showEmptyTypes: {
      type: Boolean,
      default: false,
    },
    height: {
      type: Number,
      default: 200,
    },
    width: {
      type: Number,
      default: 300,
    },
    /* Sidebar (~80) vs bottom bar (~50) header chrome */
    headerHeight: {
      type: Number,
      default: 80,
    },
    filterControls: {
      type: Object as PropType<BaseFilterControls<Track | Group>>,
      required: true,
    },
    styleManager: {
      type: Object as PropType<StyleManager>,
      required: true,
    },
    group: {
      type: Boolean,
      default: false,
    },
  },

  setup(props) {
    const handler = useHandler();
    const readOnlyMode = useReadOnlyMode();
    const datasetId = useDatasetId();
    const cameraStore = useCameraStore();
    const { frame } = useTime();
    // Bumped on every annotation edit (add/move/delete); read in the frame
    // counts so they re-evaluate suppression when a region is moved, since a
    // track's geometry is not itself a reactive dependency.
    const pendingSaveCount = usePendingSaveCount();
    // Ordering of these lists should match
    const sortingMethods: ('a-z' | 'count' | 'frame count')[] = ['a-z', 'count', 'frame count'];
    const sortingMethodIcons = ['mdi-sort-alphabetical-ascending', 'mdi-sort-numeric-ascending', 'mdi-sort-clock-ascending-outline'];

    const data = reactive({
      showPicker: false,
      selectedColor: '',
      selectedType: '',
      editingType: '',
      editingColor: '',
      editingThickness: 5,
      editingFill: false,
      editingOpacity: 1.0,
      valid: true,
      sortingMethod: sortingMethods.findIndex((item) => item === clientSettings.typeSettings.trackSortDir), // index into sortingMethods
      filterText: '',
    });
    const trackFilters = props.filterControls;
    const suppressionResolutionRef = computed(() => (
      trackFilters instanceof TrackFilterControls ? suppressionTypeResolver(trackFilters) : undefined
    ));
    const checkedTypesRef = trackFilters.checkedTypes;
    const allTypesRef = trackFilters.allTypes;
    const usedTypesRef = trackFilters.usedTypes;
    const typeStylingRef = props.styleManager.typeStyling;
    const filteredTracksRef = trackFilters.filteredAnnotations;
    const confidenceFiltersRef = trackFilters.confidenceFilters;
    const viewKey = computed(() => (datasetId.value
      ? JSON.stringify([parentDatasetId(datasetId.value), props.group ? 'groups' : 'tracks']) : ''));
    const initialView = typeListViewStore.read(viewKey.value);
    const collapsedTypes: Ref<Set<string>> = ref(new Set(initialView.collapsed));
    const compactSharedLineage = ref(initialView.compact);
    function saveView() {
      typeListViewStore.write(viewKey.value, {
        compact: compactSharedLineage.value, collapsed: [...collapsedTypes.value],
      });
    }
    // Restore before a render, including when the dataset ID arrives before its
    // hierarchy. Metadata hydration must not reset the user's presentation.
    watch(viewKey, (key) => {
      const saved = typeListViewStore.read(key);
      collapsedTypes.value = new Set(saved.collapsed);
      compactSharedLineage.value = saved.compact;
    }, { flush: 'sync' });
    const hierarchyIndexRef = computed(() => (
      !props.group && trackFilters instanceof TrackFilterControls
        ? trackFilters.hierarchyIndex.value
        : undefined
    ));
    const hierarchyActive = computed(() => hierarchyIndexRef.value !== undefined);
    watch(datasetId, () => {
      data.showPicker = false;
      data.selectedType = '';
    });

    function clickEdit(type: string) {
      data.selectedType = type;
      data.editingType = data.selectedType;
      data.showPicker = true;
      data.editingColor = typeStylingRef.value.color(type);
      data.editingThickness = typeStylingRef.value.strokeWidth(type);
      data.editingFill = typeStylingRef.value.fill(type);
      data.editingOpacity = typeStylingRef.value.opacity(type);
    }

    function clickSortToggle() {
      data.sortingMethod = (data.sortingMethod + 1) % sortingMethods.length;
      clientSettings.typeSettings.trackSortDir = sortingMethods[data.sortingMethod];
    }

    /**
     * Ids of tracks whose every keyframe detection is suppressed - covered by
     * a region on each frame it appears, or flagged with the suppression
     * attribute - across all cameras. These are excluded from the
     * dataset-wide type totals. This walks every keyframe of every track, so
     * it is recomputed on a debounce rather than on every save-counter bump:
     * dragging a region's corner fires an edit per mouse move, and
     * recomputing the whole dataset per move froze the resize.
     */
    const fullySuppressedIds: Ref<Set<number>> = ref(new Set<number>());
    /**
     * The resolver only matters for finding region tracks, and a region track has to
     * list the suppression type. With no track listing it, this stays null, so moving a
     * confidence threshold (which rebuilds the resolver) does not rescan every track.
     * usedTypes lists only the canonical (first) camera's classifications, while the
     * scan below reads every camera's own copy of a track, so with more than one camera
     * the resolver always stays.
     */
    const regionResolverRef = computed(() => {
      const suppType = clientSettings.typeSettings.suppressionType;
      if (!suppType) {
        return null;
      }
      if (cameraStore.camMap.value.size <= 1 && !usedTypesRef.value.includes(suppType)) {
        return null;
      }
      return suppressionResolutionRef.value;
    });
    function computeFullySuppressedIds() {
      const editRevision = pendingSaveCount.value;
      const suppType = clientSettings.typeSettings.suppressionType;
      const suppThreshold = clientSettings.typeSettings.suppressionThreshold;
      const suppressionResolver = regionResolverRef.value ?? suppressionResolutionRef.value;
      const excluded = new Set<number>();
      if (!suppType || editRevision < 0) {
        fullySuppressedIds.value = excluded;
        return;
      }
      cameraStore.camMap.value.forEach(({ trackStore: store }) => {
        // Inclusive [begin, end] spans of suppression-region tracks. Regions
        // interpolate between keyframes, so a keyframe-only set would miss
        // detections whose keyframes fall on interpolated-only region frames.
        const regionRanges: [number, number][] = [];
        store.annotationMap.forEach((annotation) => {
          const track = annotation as Track;
          // The displayed type is always one of the track's own pairs, so only tracks
          // listing the suppression type need the (costlier) display resolution.
          if (!track.confidencePairs?.some(([type]) => type === suppType)) {
            return;
          }
          if ((suppressionResolver
            ? suppressionResolver.displayType(track)
            : track.confidencePairs?.[0]?.[0]) === suppType) {
            regionRanges.push([track.begin, track.end]);
          }
        });
        const hasRegionAt = (f: number) => regionRanges.some(([b, e]) => f >= b && f <= e);
        const suppressedAt = (f: number) => getSuppressedTrackIds(
          store,
          f,
          suppType,
          suppThreshold,
          { revision: editRevision, resolver: suppressionResolver },
        );
        store.annotationMap.forEach((annotation) => {
          const track = annotation as Track;
          if (typeof track.getFeature !== 'function') {
            return;
          }
          // featureIndex lists the keyframes. Walking it, rather than filtering the
          // frame-indexed (sparse) feature array, stops at the first unsuppressed one.
          const keyframes = track.featureIndex;
          if (keyframes.length > 0
            && keyframes.every((frame) => (hasRegionAt(frame)
                && suppressedAt(frame).has(track.id))
              || hasSuppressionAttribute(track, frame, suppType))) {
            excluded.add(track.id);
          }
        });
      });
      fullySuppressedIds.value = excluded;
    }
    const debouncedFullySuppressed = debounce(computeFullySuppressedIds, 500);
    watch(pendingSaveCount, () => debouncedFullySuppressed());
    watch(
      [
        () => clientSettings.typeSettings.suppressionType,
        () => clientSettings.typeSettings.suppressionThreshold,
        cameraStore.camMap,
        regionResolverRef,
      ],
      () => computeFullySuppressedIds(),
      { immediate: true },
    );
    onBeforeUnmount(() => debouncedFullySuppressed.cancel());

    /**
     * Tally displayed types. With a hierarchy installed each track also counts
     * toward its ancestors, and a track spanning several cameras counts once.
     */
    function countTypes(tracks: readonly AnnotationWithContext<Track | Group>[]) {
      const entries = tracks.map(({ annotation, context }) => ({
        id: annotation.id,
        type: annotation.getType(context.confidencePairIndex),
      }));
      const hierarchyIndex = hierarchyIndexRef.value;
      if (hierarchyIndex) {
        return countResolvedTypes(entries, hierarchyIndex);
      }
      return entries.reduce(
        (acc, { type }) => acc.set(type, (acc.get(type) || 0) + 1),
        new Map<string, number>(),
      );
    }

    const typeCounts = computed(() => {
      const excluded = fullySuppressedIds.value;
      return countTypes(filteredTracksRef.value
        .filter(({ annotation }) => !excluded.has(annotation.id)));
    });

    function countedTracksForFrame(targetFrame: number) {
      // Depend on the edit counter so moving/resizing a suppression region
      // (which mutates geometry, not the reactive track set) re-runs the count.
      // It is always >= 0, so this reads the dependency without changing logic.
      const editRevision = pendingSaveCount.value;
      const camMap = cameraStore.camMap.value;
      if (camMap.size === 0) {
        return [];
      }
      // Union across cameras: a logical track counts if any camera has an
      // unsuppressed keyframe on this frame (multicam lists are shared).
      const idsOnFrame = new Set<number>();
      const suppType = clientSettings.typeSettings.suppressionType;
      const suppThreshold = clientSettings.typeSettings.suppressionThreshold;
      const suppressionResolver = suppressionResolutionRef.value;
      camMap.forEach(({ trackStore: store }) => {
        const trackIdsForFrame = store.intervalTree
          .search([targetFrame, targetFrame])
          .map((str) => parseInt(str, 10));
        // Detections suppressed by a region on this frame are dropped so the
        // per-frame type counts read off the interface exclude them, and
        // attribute-suppressed detections (visible, real type retained) don't
        // count toward their own type either.
        const suppressedIds = editRevision >= 0
          ? getSuppressedTrackIds(
            store,
            targetFrame,
            suppType,
            suppThreshold,
            { revision: editRevision, resolver: suppressionResolver },
          )
          : new Set<number>();
        trackIdsForFrame.forEach((id) => {
          if (suppressedIds.has(id)) {
            return;
          }
          const realTrack = store.getPossible(id);
          if (realTrack && hasSuppressionAttribute(realTrack, targetFrame, suppType)) {
            return;
          }
          const keyframe = realTrack?.getFeature(targetFrame)[0];
          if (keyframe?.keyframe) {
            idsOnFrame.add(id);
          }
        });
      });
      return filteredTracksRef.value.filter(
        (track) => idsOnFrame.has(track.annotation.id),
      );
    }

    const filteredTracksForFrame = computed(() => countedTracksForFrame(frame.value));

    const currentFrameTrackTypes = computed(() => countTypes(filteredTracksForFrame.value));

    const filterTypesByFrame = ref(clientSettings.typeSettings.filterTypesByFrame);

    watch(() => clientSettings.typeSettings.filterTypesByFrame, (newValue) => {
      filterTypesByFrame.value = newValue;
    });
    const noFrameCounts = new Map<string, number>();
    const showTotalCount = computed(() => clientSettings.typeSettings.showTotalCount ?? true);
    const showFrameCount = computed(() => clientSettings.typeSettings.showFrameCount ?? true);
    // Avoid interval-tree and suppression passes unless a consumer needs frame counts.
    const frameCountsRef = computed(() => {
      const needed = filterTypesByFrame.value
        || sortingMethods[data.sortingMethod] === 'frame count'
        || showFrameCount.value;
      return needed ? currentFrameTrackTypes.value : noFrameCounts;
    });
    const typeListModel: Ref<TypeListModel> = computed(() => {
      const sort = sortingMethods[data.sortingMethod];
      const byFrame = filterTypesByFrame.value ?? false;
      return buildTypeListModel({
        hierarchyIndex: hierarchyIndexRef.value || EMPTY_HIERARCHY_INDEX,
        allTypes: allTypesRef.value,
        usedTypes: usedTypesRef.value,
        configuredTypes: trackFilters.configuredTypes.value,
        checkedTypes: checkedTypesRef.value,
        counts: typeCounts.value,
        frameCounts: frameCountsRef.value,
        showEmpty: props.showEmptyTypes,
        query: data.filterText,
        filterTypesByFrame: byFrame,
        sort,
        collapsed: collapsedTypes.value,
        compactSharedLineage: compactSharedLineage.value,
      });
    });
    const sharedLineage = computed(() => typeListModel.value.sharedLineage);
    const sharedLineageText = computed(() => sharedLineage.value.join(' › '));
    const visibleTypes = computed(() => typeListModel.value.actionableTypes);
    /* The delete button carries out what the header selected, so it reads the
       same displayed rows rather than every type that happens to be checked. */
    const deletableTypes = computed(() => typeListModel.value.actionableCheckedTypes);
    /* Track filters can also remove type definitions; group types are left alone. */
    const canDeleteTypeDefinitions = computed(() => !props.group && trackFilters instanceof TrackFilterControls);
    type KeptAction = 'keep' | 'unknown' | 'delete';
    const deleteDialog = reactive({
      open: false,
      types: [] as string[],
      /** What happens to each visible track: strip the label, delete the track, or nothing. */
      visibleAction: 'label' as 'label' | 'track' | 'none',
      definitions: false,
      keptAction: 'keep' as KeptAction,
      notice: '',
      error: '',
    });
    function clickDelete() {
      if (readOnlyMode.value || !deletableTypes.value.length) return;
      deleteDialog.types = [...deletableTypes.value];
      deleteDialog.visibleAction = 'label';
      deleteDialog.definitions = false;
      deleteDialog.keptAction = 'keep';
      deleteDialog.notice = '';
      deleteDialog.error = '';
      deleteDialog.open = true;
    }
    /** IDs whose labels the visible-track removal would strip, mirroring `removeTypeAnnotations`. */
    function visibleTrackIds(types: readonly string[]) {
      const wanted = new Set(types);
      const ids = new Set<AnnotationId>();
      const seen = new Set<AnnotationId>();
      filteredTracksRef.value.forEach(({ annotation, context }) => {
        if (seen.has(annotation.id)) return;
        seen.add(annotation.id);
        const type = annotation.getType(context.confidencePairIndex);
        if (type && wanted.has(type)) ids.add(annotation.id);
      });
      return ids;
    }
    /** Visible tracks the first choice acts on, shown as a count beside it. */
    const visibleCount = computed(() => (deleteDialog.open ? visibleTrackIds(deleteDialog.types).size : 0));
    /**
     * Selected types that tracks would still use after the first option runs: these cannot be
     * deleted unless the user also picks what happens to those tracks.
     */
    const keptPreview = computed(() => {
      // Re-evaluate after annotation edits, which are not otherwise reactive here.
      const revision = pendingSaveCount.value;
      if (!deleteDialog.open || !deleteDialog.definitions || !(trackFilters instanceof TrackFilterControls)
        || props.group || revision < 0) {
        return { kept: [] as { type: string; tracks: number }[], trackCount: 0 };
      }
      const usage = trackFilters.typeTrackIds();
      const stripped = deleteDialog.visibleAction !== 'none' ? visibleTrackIds(deleteDialog.types) : new Set<AnnotationId>();
      const all = new Set<AnnotationId>();
      const kept = deleteDialog.types.flatMap((type) => {
        const remaining = [...(usage.get(type) ?? [])].filter((id) => !stripped.has(id));
        remaining.forEach((id) => all.add(id));
        return remaining.length ? [{ type, tracks: remaining.length }] : [];
      });
      return { kept, trackCount: all.size };
    });
    /** `unknown` cannot absorb itself, so relabeling is only offered when it is not kept. */
    const canRelabelKept = computed(() => !keptPreview.value.kept.some(({ type }) => type === 'unknown'));
    const canConfirmDelete = computed(() => !readOnlyMode.value && deleteDialog.types.length > 0
      && (deleteDialog.visibleAction !== 'none' || (deleteDialog.definitions && canDeleteTypeDefinitions.value))
      && !(deleteDialog.keptAction === 'unknown' && keptPreview.value.kept.length && !canRelabelKept.value));
    const confirmDeleteLabel = computed(() => {
      const deletingTracks = deleteDialog.visibleAction === 'track';
      if (!deleteDialog.definitions) return deletingTracks ? 'Delete tracks' : 'Delete';
      if (keptPreview.value.kept.length && deleteDialog.keptAction === 'unknown') return 'Relabel and delete';
      if (keptPreview.value.kept.length && deleteDialog.keptAction === 'delete') return 'Delete tracks and types';
      return 'Delete';
    });
    /**
     * One confirmation: strip visible labels, delete unused types, then apply the chosen action to
     * types still in use. If more types remain in use than the preview showed, stay open and say so.
     */
    function confirmDelete() {
      if (!canConfirmDelete.value) return;
      const types = [...deleteDialog.types];
      const expected = new Set(keptPreview.value.kept.map(({ type }) => type));
      deleteDialog.notice = '';
      deleteDialog.error = '';
      if (deleteDialog.visibleAction === 'track') {
        trackFilters.removeMany([...visibleTrackIds(types)]);
      } else if (deleteDialog.visibleAction === 'label') {
        trackFilters.removeTypeAnnotations(types);
      }
      if (deleteDialog.definitions && trackFilters instanceof TrackFilterControls && !props.group) {
        const usage = trackFilters.typeTrackIds();
        const unused = types.filter((type) => !usage.has(type));
        const remaining = types.filter((type) => usage.has(type));
        if (unused.length) trackFilters.deleteTypesWithTracks(unused, 'unused');
        const action = deleteDialog.keptAction;
        const surprise = remaining.filter((type) => !expected.has(type));
        if (remaining.length && surprise.length === 0 && action !== 'keep') {
          if (!trackFilters.deleteTypesWithTracks(remaining, action)) {
            deleteDialog.error = 'Some types could not be deleted. Open Manage Types to review their tracks.';
            return;
          }
        } else if (surprise.length) {
          // Nothing irreversible happens to tracks the user was not shown.
          deleteDialog.types = remaining;
          deleteDialog.visibleAction = 'none';
          deleteDialog.keptAction = 'keep';
          deleteDialog.notice = `More tracks than expected still use: ${surprise.join(', ')}. `
            + 'Review the choices below and confirm again, or close to keep them.';
          return;
        }
      }
      deleteDialog.open = false;
    }

    const virtualTypes: Ref<readonly VirtualTypeItem[]> = computed(() => {
      const confidenceFiltersDeRef = confidenceFiltersRef.value;
      const typeCountsDeRef = typeCounts.value;
      const typeStylingDeRef = typeStylingRef.value;
      const frameTrackTypesDeRef = frameCountsRef.value;
      const showTotalDeRef = showTotalCount.value;
      const showFrameDeRef = showFrameCount.value;
      const { suppressionType, suppressionThreshold } = clientSettings.typeSettings;
      const { rows } = typeListModel.value;
      return rows.map(({ type, ...row }) => ({
        ...row,
        type,
        confidenceFilterNum: confidenceFiltersDeRef[type] || 0,
        ...typeRowLabels(
          type,
          typeCountsDeRef.get(type) || 0,
          frameTrackTypesDeRef.get(type) || 0,
          showTotalDeRef,
          showFrameDeRef,
        ),
        color: typeStylingDeRef.color(type),
        tree: hierarchyActive.value,
        isSuppressionType: !!suppressionType && type === suppressionType,
        suppressionThreshold: suppressionThreshold ?? 99,
      }));
    });
    /* An empty list is ambiguous on its own: the dataset may define nothing, or
       the filters may have excluded everything it does define. */
    const emptyListText = computed(() => {
      const model = typeListModel.value;
      if (model.rows.length > 0) return '';
      return model.hasDefinedTypes ? 'No types match the current filters' : 'No types yet';
    });
    const headCheckState = computed(() => {
      /* An empty list lands here too: nothing to act on reads as unchecked. */
      if (deletableTypes.value.length === 0) {
        return 0;
      }
      return deletableTypes.value.length === visibleTypes.value.length ? 1 : -1;
    });

    /* Checked types the list is not showing are left alone by the header. */
    const offscreenCheckedTypes = computed(
      () => difference(checkedTypesRef.value, visibleTypes.value),
    );

    function headCheckClicked() {
      trackFilters.updateCheckedTypes(headCheckState.value === 0
        ? union(offscreenCheckedTypes.value, visibleTypes.value)
        : offscreenCheckedTypes.value);
    }

    function updateCheckedType(type: string) {
      const model = typeListModel.value;
      const shouldCheck = model.checkState.get(type) !== 'checked';
      trackFilters.updateCheckedTypes(updateHierarchyCheckedTypes(
        checkedTypesRef.value,
        model.subtree,
        type,
        shouldCheck,
      ));
    }

    function toggleExpanded(type: string) {
      if (data.filterText.length > 0) {
        return;
      }
      const next = new Set(collapsedTypes.value);
      if (next.has(type)) {
        next.delete(type);
      } else {
        next.add(type);
      }
      collapsedTypes.value = next;
      saveView();
    }

    function toggleSharedLineage() {
      compactSharedLineage.value = !compactSharedLineage.value;
      saveView();
    }

    const showSharedLineageControl = computed(() => (
      sharedLineage.value.length > 0 && data.filterText.length === 0
    ));
    const virtualScrollWrapper = ref<HTMLElement | null>(null);
    const measuredVirtualHeight = ref<number | null>(null);
    let resizeObserver: ResizeObserver | null = null;

    onMounted(() => {
      if (typeof ResizeObserver !== 'undefined' && virtualScrollWrapper.value) {
        resizeObserver = new ResizeObserver(([entry]) => {
          measuredVirtualHeight.value = Math.max(0, Math.floor(entry.contentRect.height));
        });
        resizeObserver.observe(virtualScrollWrapper.value);
      }
    });
    onBeforeUnmount(() => resizeObserver?.disconnect());
    const virtualHeight = computed(() => (
      measuredVirtualHeight.value
      ?? props.height - props.headerHeight - (showSharedLineageControl.value ? ROW_HEIGHT : 0)
    ));

    const goToPeakTrackFrame = (trackType: string) => {
      const subtreeSet = new Set(
        hierarchyActive.value ? typeListModel.value.subtree.get(trackType) : [trackType],
      );
      const tracksFilteredByType = filteredTracksRef.value.filter(({ annotation, context }) => (
        subtreeSet.has(annotation.getType(context.confidencePairIndex))
      ));
      const camMap = cameraStore.camMap.value;
      if (camMap.size === 0) {
        handler.seekFrame(-1);
        return;
      }
      /* Peak matches displayed frame counts: union of unsuppressed keyframes across cameras. */
      const suppType = clientSettings.typeSettings.suppressionType;
      const suppThreshold = clientSettings.typeSettings.suppressionThreshold;
      const suppressionResolver = suppressionResolutionRef.value;
      const regionTesters = new Map<string, ReturnType<typeof createRegionSuppressionTester>>();
      camMap.forEach(({ trackStore: store }, cameraName) => {
        regionTesters.set(
          cameraName,
          createRegionSuppressionTester(store, suppType, suppThreshold, suppressionResolver),
        );
      });
      const countByFrame = new Map<number, number>();
      tracksFilteredByType.forEach(({ annotation }) => {
        // One credit per logical track per frame, even if several cameras share it.
        const framesForTrack = new Set<number>();
        camMap.forEach(({ trackStore: store }, cameraName) => {
          const realTrack = store.getPossible(annotation.id);
          const isRegionSuppressed = regionTesters.get(cameraName);
          realTrack?.features
            .filter((item) => item?.keyframe)
            .forEach((item) => {
              if (hasSuppressionAttribute(realTrack, item.frame, suppType)
                || isRegionSuppressed?.(realTrack, item.frame)) {
                return;
              }
              framesForTrack.add(item.frame);
            });
        });
        framesForTrack.forEach((candidateFrame) => {
          countByFrame.set(candidateFrame, (countByFrame.get(candidateFrame) || 0) + 1);
        });
      });

      let maxFrame = -1;
      let maxCount = 0;
      countByFrame.forEach((count, candidateFrame) => {
        if (count > maxCount) {
          maxCount = count;
          maxFrame = candidateFrame;
        }
      });
      handler.seekFrame(maxFrame);
    };

    const showMaxFrameButton = computed(() => clientSettings.typeSettings.maxCountButton);

    const headerTooltip = computed(() => {
      const counts = countPair('FrameCount', 'TotalCount', showFrameCount.value, showTotalCount.value);
      return `Toggle Type. Rows read ${counts && `${counts} `}Type Name`;
    });

    const disableAnnotationFilters = computed({
      get: () => props.filterControls.disableAnnotationFilters.value,
      set: (val: boolean) => {
        // eslint-disable-next-line no-param-reassign
        props.filterControls.disableAnnotationFilters.value = val;
      },
    });

    return {
      data,
      hierarchyActive,
      compactSharedLineage,
      sharedLineage,
      sharedLineageText,
      showSharedLineageControl,
      virtualScrollWrapper,
      headCheckState,
      headerTooltip,
      visibleTypes,
      deletableTypes,
      emptyListText,
      usedTypesRef,
      checkedTypesRef,
      confidenceFiltersRef,
      typeStylingRef,
      typeCounts,
      sortingMethods,
      sortingMethodIcons,
      virtualHeight,
      virtualTypes,
      rowHeight: ROW_HEIGHT,
      readOnlyMode,
      filteredTracksRef,
      disableAnnotationFilters,
      /* methods */
      clickDelete,
      confirmDelete,
      canConfirmDelete,
      canRelabelKept,
      keptPreview,
      visibleCount,
      confirmDeleteLabel,
      canDeleteTypeDefinitions,
      deleteDialog,
      clickEdit,
      clickSortToggle,
      headCheckClicked,
      setCheckedTypes: trackFilters.updateCheckedTypes,
      updateCheckedType,
      toggleExpanded,
      toggleSharedLineage,
      goToPeakTrackFrame,
      showMaxFrameButton,
    };
  },
});
</script>

<template>
  <div :data-testid="`${group ? 'typelist-group' : 'typelist'}`" class="type-list-root d-flex flex-column">
    <v-container class="pa-3">
      <v-row
        :data-testid="`${group ? 'typelist-group' : 'typelist'}-header`"
        class="border-highlight align-center"
      >
        <v-col
          id="type-header"
          class="d-flex flex-row align-center py-0 pr-2"
        >
          <v-checkbox
            :model-value="headCheckState === 1"
            :indeterminate="headCheckState === -1"
            :disabled="disableAnnotationFilters || visibleTypes.length === 0"
            density="compact"
            hide-details
            color="white"
            class="type-checkbox my-0 mb-1"
            @update:model-value="headCheckClicked"
          />
          <v-tooltip
            open-delay="100"
            location="bottom"
          >
            <template #activator="{ props }">
              <v-icon
                size="small"
                class="mr-1 hover-show-child"
                :color="disableAnnotationFilters ? 'primary' : ''"
                v-bind="props"
                @click="disableAnnotationFilters = !disableAnnotationFilters"
              >
                mdi-filter-off-outline
              </v-icon>
            </template>
            <span>Disable Filters and Show All Annotations</span>
          </v-tooltip>
          <v-tooltip
            open-delay="100"
            location="bottom"
          >
            <template #activator="{ props }">
              <b v-bind="props">Type Filter</b>
            </template>
            <span>{{ headerTooltip }}</span>
          </v-tooltip>
          <div :data-testid="`${group ? 'typelist-group' : 'typelist'}-header-actions`" class="type-header-actions d-flex align-center ml-auto">
            <tooltip-btn
              :icon="sortingMethodIcons[data.sortingMethod]"
              :tooltip-text="`Sort types by Total Count, Alphabetically or Frame Count, current: ${sortingMethods[data.sortingMethod]}`"
              @click="clickSortToggle"
            />
            <slot name="settings" />
            <v-tooltip
              open-delay="100"
              location="bottom"
            >
              <template #activator="{ props }">
                <v-btn
                  :data-testid="`${group ? 'typelist-group' : 'typelist'}-delete-btn`"
                  class="hover-show-child"
                  :disabled="deletableTypes.length === 0 || readOnlyMode"
                  icon
                  variant="text"
                  size="small"
                  v-bind="props"
                  @click="clickDelete()"
                >
                  <v-icon
                    size="small"
                    color="error"
                  >
                    mdi-delete
                  </v-icon>
                </v-btn>
              </template>
              <span>{{ group
                ? 'Delete visible groups of the listed types'
                : 'Delete the listed types, their visible tracks, or both' }}</span>
            </v-tooltip>
            <slot name="header-trailing" />
          </div>
        </v-col>
      </v-row>
    </v-container>
    <input
      id="search-types"
      v-model="data.filterText"
      :data-testid="`${group ? 'typelist-group' : 'typelist'}-search`"
      type="text"
      placeholder="Search types"
      class="mx-2 mt-2 flex-grow-0 flex-shrink-1 input-box"
    >
    <div
      v-if="showSharedLineageControl"
      :data-testid="`${group ? 'typelist-group' : 'typelist'}-shared-lineage`"
      class="shared-lineage d-flex align-center mx-2"
    >
      <span
        v-if="compactSharedLineage"
        class="shared-lineage-text text-body-medium text-grey-lighten-1"
        :title="sharedLineageText"
      ><span class="shared-lineage-text-inner">{{ sharedLineageText }}</span></span>
      <v-btn
        variant="text"
        size="small"
        class="shared-lineage-action ml-auto flex-shrink-0"
        :aria-label="compactSharedLineage ? 'Expand parents' : 'Compact parents'"
        @click="toggleSharedLineage"
      >
        {{ compactSharedLineage ? 'Expand Parents' : 'Compact Parents' }}
      </v-btn>
    </div>
    <div
      ref="virtualScrollWrapper"
      :data-testid="`${group ? 'typelist-group' : 'typelist'}-viewport`"
      class="type-list-viewport pb-2 overflow-y-hidden"
    >
      <div
        v-if="emptyListText"
        :data-testid="`${group ? 'typelist-group' : 'typelist'}-empty`"
        class="empty-list text-body-medium text-grey-lighten-1 mx-2 mt-2"
      >
        {{ emptyListText }}
      </div>
      <v-virtual-scroll
        v-else
        :data-testid="`${group ? 'typelist-group' : 'typelist'}-rows`"
        class="tracks"
        :items="virtualTypes"
        :item-height="rowHeight"
        :height="virtualHeight"
        :role="hierarchyActive ? 'list' : undefined"
        :aria-label="hierarchyActive ? 'Track type hierarchy' : undefined"
      >
        <template #default="{ item, index }">
          <type-item
            :data-testid="`${group ? 'typelist-group' : 'typelist'}-row-${index}`"
            :type="item.type"
            :checked="item.checked"
            :indeterminate="item.indeterminate"
            :tree="item.tree"
            :depth="item.depth"
            :has-children="item.hasChildren"
            :expanded="item.expanded"
            :disclosure-visible="data.filterText.length === 0"
            :color="item.color"
            :display-text="item.displayText"
            :display-tooltip="item.displayTooltip"
            :confidence-filter-num="item.confidenceFilterNum"
            :width="width"
            :display-max-button="showMaxFrameButton"
            :disabled="disableAnnotationFilters"
            :is-suppression-type="item.isSuppressionType"
            :suppression-threshold="item.suppressionThreshold"
            @set-checked-types="updateCheckedType(item.type)"
            @toggle-expanded="toggleExpanded(item.type)"
            @go-to-max-frame="goToPeakTrackFrame($event)"
            @click-edit="clickEdit"
          />
        </template>
      </v-virtual-scroll>
    </div>
    <v-dialog
      v-model="data.showPicker"
      width="350"
    >
      <TypeEditor
        v-if="data.showPicker"
        :selected-type="data.selectedType"
        :filter-controls="filterControls"
        :style-manager="styleManager"
        :group="group"
        @close="data.showPicker = false"
      />
    </v-dialog>
    <v-dialog
      v-model="deleteDialog.open"
      max-width="520"
    >
      <v-card :data-testid="`${group ? 'typelist-group' : 'typelist'}-delete-dialog`">
        <v-card-title>Delete {{ group ? 'groups' : 'types' }}</v-card-title>
        <v-card-text>
          <p class="mb-2">
            Selected {{ group ? 'group types' : 'types' }} shown in the list:
          </p>
          <ul class="mb-3 delete-type-list">
            <li
              v-for="type in deleteDialog.types"
              :key="type"
            >
              {{ type }}
            </li>
          </ul>
          <v-alert
            v-if="deleteDialog.notice"
            type="warning"
            density="compact"
          >
            {{ deleteDialog.notice }}
          </v-alert>
          <p class="mb-0 font-weight-medium">
            Visible {{ group ? 'groups' : 'tracks' }} of these types ({{ visibleCount }}):
          </p>
          <p class="mb-1 text-body-small">
            A {{ group ? 'group' : 'track' }} counts when it passes the current filters and the
            {{ group ? 'type' : 'label' }} it is showing is one of these types.
          </p>
          <v-radio-group
            v-model="deleteDialog.visibleAction"
            density="compact"
            hide-details
            class="mt-0 mb-3"
          >
            <v-radio
              value="label"
              :label="group
                ? 'Remove the group type: groups with no type left are deleted; groups with other types are kept.'
                : 'Remove the label: tracks with no label left are deleted; tracks with other labels are kept.'"
            />
            <v-radio
              value="track"
              color="error"
              :label="group
                ? 'Delete the whole group, including any other types it has.'
                : 'Delete the whole track, including any other labels it has.'"
            />
            <v-radio
              value="none"
              label="Leave unchanged"
            />
          </v-radio-group>
          <v-checkbox
            v-if="canDeleteTypeDefinitions"
            v-model="deleteDialog.definitions"
            density="compact"
            hide-details
            label="Delete these types from the type list (child types move to the deleted type's parent)"
          />
          <div
            v-if="canDeleteTypeDefinitions && deleteDialog.definitions"
            class="ml-8 mt-2"
          >
            <p
              v-if="keptPreview.kept.length === 0"
              class="mb-0 text-body-small"
            >
              No other tracks use these types, so all of them will be deleted.
            </p>
            <template v-else>
              <p class="mb-1 text-body-medium">
                {{ keptPreview.trackCount }} track(s) not covered by the option above still use
                some of these types. They may be hidden by filters, outside the time range, or on
                another camera:
              </p>
              <ul class="mb-2 delete-type-list text-body-medium">
                <li
                  v-for="item in keptPreview.kept"
                  :key="item.type"
                >
                  {{ item.type }} ({{ item.tracks }} track(s))
                </li>
              </ul>
              <p class="mb-1 text-body-medium">
                What should happen to those tracks?
              </p>
              <v-radio-group
                v-model="deleteDialog.keptAction"
                density="compact"
                hide-details
                class="mt-0"
              >
                <v-radio
                  value="keep"
                  label="Keep them: leave those tracks unchanged and keep the types they use."
                />
                <v-radio
                  value="unknown"
                  :disabled="!canRelabelKept"
                  label="Relabel as unknown: replace these types with &quot;unknown&quot; on those tracks, then delete the types. Tracks, their geometry, and their other labels are kept."
                />
                <v-radio
                  value="delete"
                  color="error"
                  label="Delete tracks: delete every one of those tracks on every camera, including any other labels they carry, then delete the types."
                />
              </v-radio-group>
              <p
                v-if="!canRelabelKept"
                class="mt-2 mb-0 text-body-small"
              >
                Relabeling is unavailable because "unknown" is one of these types.
              </p>
            </template>
          </div>
          <v-alert
            v-if="deleteDialog.error"
            type="error"
            density="compact"
            class="mt-2 mb-0"
          >
            {{ deleteDialog.error }}
          </v-alert>
        </v-card-text>
        <v-card-actions>
          <v-spacer />
          <v-btn
            variant="text"
            @click="deleteDialog.open = false"
          >
            Cancel
          </v-btn>
          <v-btn
            color="error"
            :disabled="!canConfirmDelete"
            @click="confirmDelete"
          >
            {{ confirmDeleteLabel }}
          </v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>
  </div>
</template>

<style scoped lang='scss'>
@import 'src/components/styles/common.scss';

$row-height: 30px;

.type-list-root {
  min-height: 0;
  overflow: hidden;
}

.type-list-root > .v-container,
.type-list-root > .input-box,
.type-list-root > .shared-lineage {
  flex-shrink: 0;
}

.delete-type-list {
  max-height: 12rem;
  overflow-y: auto;
}

.type-list-viewport {
  flex: 1 1 0;
  min-height: 0;
}

.border-highlight {
   border-bottom: 1px solid gray;
 }

.type-checkbox {
  max-width: 80%;
  overflow-wrap: anywhere;
  /* v2 dense checkbox: 28px control, so the header row stays 32px with mb-1. */
  --v-input-control-height: 28px;
}

.type-header-actions {
  flex-shrink: 0;
}

.shared-lineage {
  height: $row-height;
  min-width: 0;
}

.shared-lineage-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  /* Preserve the most specific end when the breadcrumb overflows. */
  direction: rtl;
}

/* Keep names in logical order under the RTL wrapper. */
.shared-lineage-text-inner {
  direction: ltr;
  unicode-bidi: bidi-override;
}

.outlined {
  background-color: gray;
  color: #222;
  font-weight: 600;
  border-radius: 6px;
  padding: 0 5px;
  font-size: 12px;
}
</style>
