<script lang="ts">
import {
  computed, nextTick, defineComponent, onBeforeUnmount, onMounted, PropType, ref, watch,
} from 'vue';
import { onBeforeRouteLeave } from 'vue-router';
import { debounce } from 'lodash';
import { clientSettings } from 'dive-common/store/settings';
import { useApi } from 'dive-common/apispec';
import { usePrompt } from 'dive-common/vue-utilities/prompt-service';
import { createReviewService, provideReview } from 'dive-common/use/useReview';
import { useReviewGrid } from 'dive-common/review/useReviewGrid';
import { cellScaleFor } from 'dive-common/review/gridSettings';
import { chipCycleIntervalMs, sortTypeCounts } from 'dive-common/review/reviewItems';
import {
  holdReviewSession, sessionKey, shouldResume, takeReviewSession,
} from 'dive-common/review/reviewSession';
import { ReviewEntry, ReviewSortOrder } from 'dive-common/review/types';
import type { ViewerFocus } from 'dive-common/review/viewerNavigation';
import UserSettingsDialog from 'dive-common/components/UserSettingsDialog.vue';
import ReviewStatisticsPanel from './ReviewStatisticsPanel.vue';
import ReviewDatasetsPanel from './ReviewDatasetsPanel.vue';
import ReviewGrid from './ReviewGrid.vue';
import ReviewGridControls from './ReviewGridControls.vue';
import ReviewCell, { ReviewCellGeometryEdit, ReviewCellView } from './ReviewCell.vue';

const TYPE_LIST_ID = 'reviewTypeOptions';

/** Base footer height of a cell at scale 1 (type field plus caption). */
const CELL_FOOTER_BASE_PX = 48;

type ReviewView = 'results' | 'datasets' | 'statistics';

const SORT_OPTIONS: { value: ReviewSortOrder; text: string }[] = [
  { value: 'confidence-desc', text: 'Confidence, high first' },
  { value: 'confidence-asc', text: 'Confidence, low first' },
  { value: 'dataset', text: 'Dataset, track id' },
  { value: 'frame', text: 'Frame' },
];

const SCOPE_OPTIONS = [
  { value: 'any', text: 'Track or detection' },
  { value: 'track', text: 'Track attributes' },
  { value: 'detection', text: 'Detection attributes' },
];

/**
 * The review page: pick datasets, then page through every annotation of a
 * type (above a confidence) or carrying an attribute as a grid of cropped
 * chips, correcting types in place. Platform shells own routing; this emits
 * `open-viewer` with a dataset id, a {@link ViewerFocus}, and true when the
 * viewer should open in a new tab where the platform has them.
 */
export default defineComponent({
  name: 'ReviewPage',
  components: {
    ReviewStatisticsPanel, ReviewDatasetsPanel, ReviewGrid, ReviewGridControls, ReviewCell, UserSettingsDialog,
  },
  props: {
    sessionOwner: { type: String, default: '' },
    /** Current viewer dataset, used whenever the Review selection is empty. */
    fallbackDatasetId: { type: String, default: '' },
    retainSession: { type: Boolean, default: true },
    /** Ask the browser to confirm unloading with pending edits (off where the host prompts itself). */
    unloadGuard: { type: Boolean, default: true },
    /** The host opens datasets from Statistics in a new tab, so this page stays open behind them. */
    viewerTabs: { type: Boolean, default: false },
    /** Subscribes to datasets saved in the host's other tabs; returns the unsubscribe. */
    watchOtherSaves: {
      type: Function as PropType<(callback: (datasetId: string) => void) => () => void>,
      default: undefined,
    },
    initialDatasetIds: {
      type: Array as PropType<string[]>,
      default: () => [],
    },
  },
  emits: ['open-viewer'],
  setup(props, { emit }) {
    const api = useApi();
    // Coming back to the page resumes where it was left, unless the library
    // sent a new selection (and nothing is unsaved).
    const held = takeReviewSession();
    const resumed = held && (held.owner || '') === props.sessionOwner && shouldResume(held, props.initialDatasetIds) ? held : null;
    if (held && !resumed) held.review.dispose();
    const review = resumed ? resumed.review : createReviewService({ api });
    let initialIds = props.initialDatasetIds;
    if (!initialIds.length && review.datasets.value.length === 0 && props.fallbackDatasetId) {
      initialIds = [props.fallbackDatasetId];
    }
    const datasetKey = resumed ? resumed.datasetKey : sessionKey(initialIds);
    provideReview(review);
    const { prompt } = usePrompt();

    // Only an empty first visit opens Datasets; a library selection or
    // loaded data opens Results.
    const hasReady = review.datasets.value.some((d) => d.status === 'ready');
    const view = ref<ReviewView>(hasReady || initialIds.length > 0 ? 'results' : 'datasets');
    if (resumed?.view === 'statistics') view.value = 'statistics';
    const resuming = ref(!!resumed);
    // Covers the gap before the initial selection starts loading.
    const opening = ref(!hasReady && initialIds.length > 0);
    const pageTypeInput = ref('');
    const showSettings = ref(false);
    const hoveredEntryKeys = ref(new Set<string>());
    const gridActive = computed(() => view.value === 'results' && !resuming.value);
    const cellScale = computed(() => cellScaleFor(review.grid.columns, review.grid.rows));
    const footerPx = computed(() => Math.round(CELL_FOOTER_BASE_PX * cellScale.value));
    const grid = useReviewGrid<ReviewEntry>({
      items: review.entries,
      chipItemsOf: (entry) => entry.items,
      grid: review.grid,
      chipStore: review.chipStore,
      active: gridActive,
      footerPx,
      // The box is drawn over the chip (and follows edits), not into it.
      outline: '',
      // Deleting or editing an entry keeps the page; only a new query resets it.
      retainPage: true,
      activateOnHover: computed(() => review.settings.activateOnHover),
      hoverEntryKeys: hoveredEntryKeys,
      entryKeyOf: (entry) => entry.key,
    });

    function setEntryHovered(key: string, hovered: boolean) {
      const next = new Set(hoveredEntryKeys.value);
      if (hovered) next.add(key);
      else next.delete(key);
      hoveredEntryKeys.value = next;
      grid.ensureVisible();
    }
    watch(review.queryGeneration, () => grid.goToPage(0));

    const showDatasetNames = computed(() => review.datasets.value.length > 1);
    const readyDatasets = computed(() => review.datasets.value.filter((d) => d.status === 'ready').length);

    /** Per-cell display data; carries dataRevision so edits re-render. */
    const cells = computed(() => {
      if (resuming.value) return [];
      const revision = review.dataRevision.value;
      const { chipStore } = review;
      return grid.pageItems.value.map((entry) => {
        const [item] = entry.items;
        const current = review.currentType(item);
        const attribute = item.matchedAttribute;
        const attributeText = attribute
          ? `${attribute.key}${attribute.value === true ? '' : ` = ${String(attribute.value)}`}`
          : '';
        const fps = review.datasetFps(item.datasetId);
        const parent = review.parentOf(item.datasetId);
        const subtitleBits = [];
        if (showDatasetNames.value) subtitleBits.push(review.datasetName(parent));
        subtitleBits.push(`#${item.trackId}`);
        subtitleBits.push(item.frames.length > 1 ? `${item.keyframeCount} frames` : `frame ${item.primary.frame}`);
        const views: ReviewCellView[] = entry.items.map((view, index) => ({
          key: view.key,
          src: chipStore.chips.value[view.key] || null,
          srcs: chipStore.sequences.value[view.key] || null,
          transform: chipStore.transforms.value[view.key] || null,
          transforms: chipStore.sequenceTransforms.value[view.key] || null,
          frames: view.frames,
          failure: chipStore.failures.value[view.key] || null,
          frameCount: view.keyframeCount,
          label: entry.labels[index],
        }));
        return {
          entry,
          item,
          revision,
          views,
          type: current.type,
          confidence: current.confidence,
          pending: entry.items.some((view) => review.isPending(view)),
          title: `${review.datasetName(parent)} · track ${item.trackId} · frame ${item.primary.frame}`,
          subtitle: subtitleBits.join(' · '),
          attributeText,
          cycleIntervalMs: chipCycleIntervalMs(
            item.frames,
            fps,
            review.settings.playbackFps,
            review.grid.cycleIntervalMs,
          ),
        };
      });
    });

    const typeItems = computed(() => [
      ...sortTypeCounts(review.typeCounts.value, review.settings.typeSort)
        .map(({ type, count }) => ({ value: type, text: type || 'Any type', count })),
    ]);
    /** Datasets whose tracks are not in the counts yet. */
    const loadingCount = computed(() => review.datasets.value
      .filter(({ status }) => status === 'loading' || status === 'queued').length);

    const countLabel = computed(() => {
      const count = review.entries.value.length;
      return `${count} entr${count === 1 ? 'y' : 'ies'}`;
    });

    function setView(next: ReviewView) {
      view.value = next;
      // Datasets picked on the Datasets view load only now, when results are wanted.
      if (next !== 'datasets') review.loadQueued();
    }

    /** Open the viewer on the frame the chip is showing (its first frame otherwise). */
    function openItem(entry: ReviewEntry, frame?: number, viewIndex = 0) {
      const item = entry.items[viewIndex] ?? entry.items[0];
      const focus: ViewerFocus = { frame: frame ?? item.primary.frame, trackId: item.trackId };
      // A camera of a rig opens as the rig, which shows every camera.
      emit('open-viewer', review.parentOf(item.datasetId), focus);
    }

    function applyGeometry(entry: ReviewEntry, edit: ReviewCellGeometryEdit, viewIndex = 0) {
      const item = entry.items[viewIndex];
      if (!item) return;
      review.updateGeometry(item, edit.frame, {
        bounds: edit.bounds ?? undefined,
        polygons: edit.polygons,
        head: edit.head,
        tail: edit.tail,
      });
      grid.ensureVisible();
    }

    function addBox(entry: ReviewEntry, added: { frame: number; bounds: [number, number, number, number] }, viewIndex = 0) {
      const item = entry.items[viewIndex];
      if (!item) return;
      review.addKeyframe(item, added.frame, added.bounds);
      grid.ensureVisible();
    }

    /** Type edits apply to the track in every camera of the entry. */
    function assignEntryType(entry: ReviewEntry, type: string) {
      entry.items.forEach((item) => review.assignType(item, type));
    }

    function acceptEntry(entry: ReviewEntry) {
      entry.items.forEach((item) => review.acceptType(item));
    }

    function deleteEntry(entry: ReviewEntry) {
      entry.items.forEach((item) => review.deleteTrack(item));
    }

    function openDataset(datasetId: string, frame?: number) {
      emit('open-viewer', datasetId, frame === undefined ? {} : { frame });
    }

    /**
     * Statistics keeps its place: hosts with browser tabs open the sequence in another one,
     * which reads the saved annotations, so unsaved edits are settled first.
     */
    async function openFromStatistics(datasetId: string, frame?: number) {
      if (props.viewerTabs && !await settlePending('Open')) return;
      emit('open-viewer', datasetId, frame === undefined ? {} : { frame }, true);
    }

    function applyTypeToPage() {
      const type = pageTypeInput.value.trim();
      if (!type) return;
      grid.pageItems.value.forEach((entry) => assignEntryType(entry, type));
    }

    function acceptPage() {
      grid.pageItems.value.forEach((entry) => acceptEntry(entry));
    }

    async function discard() {
      if (review.pendingCount.value === 0) return;
      const ok = await prompt({
        title: 'Discard changes',
        text: `Throw away ${review.pendingCount.value} unsaved type change${review.pendingCount.value === 1 ? '' : 's'}?`,
        confirm: true,
      });
      if (ok) await review.discardChanges();
    }

    const saveTooltipText = computed(() => {
      if (review.saving.value) return 'Saving changes...';
      const count = review.pendingCount.value;
      if (count === 0) return 'No unsaved changes';
      const changeLabel = count === 1 ? 'change' : 'changes';
      let tooltip = `Save ${count} ${changeLabel}`;
      if (clientSettings.autoSaveSettings.enabled) {
        tooltip += `. Auto-save is on (delay: ${clientSettings.autoSaveSettings.delaySeconds} seconds)`;
      }
      return tooltip;
    });

    // Three-way leave prompt: save, discard, or stay. The shared prompt service
    // is only two-button, so this dialog lives on the page.
    const leaveDialog = ref(false);
    const leavePendingCount = ref(0);
    /** What follows the prompt, as its buttons say it. */
    const leaveAction = ref<'Leave' | 'Open'>('Leave');
    let leaveResolve: ((choice: 'save' | 'discard' | 'cancel') => void) | null = null;

    function askLeaveUnsaved(count: number): Promise<'save' | 'discard' | 'cancel'> {
      leavePendingCount.value = count;
      leaveDialog.value = true;
      return new Promise((resolve) => {
        leaveResolve = resolve;
      });
    }

    function resolveLeave(choice: 'save' | 'discard' | 'cancel') {
      const resolve = leaveResolve;
      leaveResolve = null;
      leaveDialog.value = false;
      resolve?.(choice);
    }

    function onLeaveDialogInput(show: boolean) {
      if (!show) resolveLeave('cancel');
      else leaveDialog.value = true;
    }

    function onKeydown(event: KeyboardEvent) {
      grid.handleKeydown(event);
    }

    // Auto-save follows the annotator's setting: edits are written after the
    // configured delay, so leaving the page rarely finds anything unsaved.
    const autoSaveDelayMs = () => Math.max(1, Number(clientSettings.autoSaveSettings.delaySeconds) || 60) * 1000;
    /** Datasets another tab has saved since they were read here. */
    const savedElsewhere = ref(new Set<string>());
    // Never write over another tab's changes without the user choosing to.
    const canAutoSave = () => review.pendingCount.value > 0 && !review.saving.value && !savedElsewhere.value.size;
    let autoSave = debounce(() => {
      if (canAutoSave()) review.save();
    }, autoSaveDelayMs());
    watch(() => clientSettings.autoSaveSettings.delaySeconds, () => {
      autoSave.cancel();
      autoSave = debounce(() => {
        if (canAutoSave()) review.save();
      }, autoSaveDelayMs());
    });
    watch(review.pendingCount, (count, previous) => {
      if (clientSettings.autoSaveSettings.enabled && count > previous) autoSave();
    });
    watch(review.saving, (saving, wasSaving) => {
      if (wasSaving && !saving && clientSettings.autoSaveSettings.enabled && review.pendingCount.value > 0) autoSave();
    });

    /** Drop a scheduled auto-save so leave/close prompts are not raced by a write. */
    function cancelAutoSave() {
      autoSave.cancel();
    }

    /** Re-arm auto-save after the user stays on the page with pending edits. */
    function resumeAutoSave() {
      if (clientSettings.autoSaveSettings.enabled && review.pendingCount.value > 0) {
        autoSave();
      }
    }

    function onBeforeUnload(event: BeforeUnloadEvent) {
      if (review.pendingCount.value > 0) {
        event.preventDefault();
        // eslint-disable-next-line no-param-reassign
        event.returnValue = '';
      }
    }

    function holdSession() {
      if (!props.retainSession) return;
      holdReviewSession({
        review, view: view.value, page: grid.page.value, datasetKey, owner: props.sessionOwner,
      });
    }

    /** Have the user save or discard pending edits; false when they stay or it failed (the page shows why). */
    async function settlePending(action: 'Leave' | 'Open'): Promise<boolean> {
      const pending = review.pendingCount.value;
      if (pending === 0) return true;
      // Cancel any pending auto-save so it does not race the user's choice.
      cancelAutoSave();
      leaveAction.value = action;
      const choice = await askLeaveUnsaved(pending);
      if (choice === 'cancel') {
        resumeAutoSave();
        return false;
      }
      if (choice === 'discard') return review.discardChanges();
      await review.save();
      return review.pendingCount.value === 0;
    }

    /** Reload what other tabs saved, once it is visible and has no edits of its own to lose. */
    const refreshSavedElsewhere = debounce(async () => {
      if (!savedElsewhere.value.size || review.pendingCount.value > 0 || review.saving.value
        || document.visibilityState === 'hidden') return;
      const ids = [...savedElsewhere.value].filter((id) => review.isRead(id));
      savedElsewhere.value = new Set();
      if (!ids.length) return;
      const page = grid.page.value;
      await review.refreshDatasets(ids);
      await nextTick();
      grid.goToPage(page);
    }, 300);
    const stopWatchingSaves = props.watchOtherSaves?.((id) => {
      if (!review.isRead(id)) return;
      savedElsewhere.value = new Set([...savedElsewhere.value, id]);
      refreshSavedElsewhere();
    });
    watch([review.pendingCount, review.saving], () => refreshSavedElsewhere());

    onBeforeRouteLeave(async (_to, _from, next) => {
      if (!props.retainSession) { next(); return; }
      const pending = review.pendingCount.value;
      if (pending === 0) {
        holdSession();
        next();
        return;
      }
      if (!await settlePending('Leave')) {
        next(false);
        return;
      }
      holdSession();
      next();
    });

    async function applyInitial(ids: string[]) {
      if (ids.length === 0) return;
      view.value = 'results';
      await review.addDatasets(ids);
    }

    onMounted(async () => {
      window.addEventListener('keydown', onKeydown);
      document.addEventListener('visibilitychange', refreshSavedElsewhere);
      if (props.unloadGuard) window.addEventListener('beforeunload', onBeforeUnload);
      if (resumed) {
        await review.refreshOnResume();
        await review.loadQueued();
        resuming.value = false;
        await nextTick();
        grid.goToPage(resumed.page);
      }
      await review.refreshAvailable();
      // A resumed session still takes a new library selection in when the
      // held key differs (pending edits are resolved on leave nowadays).
      if (!resumed || datasetKey !== sessionKey(initialIds) || review.datasets.value.length === 0) {
        await applyInitial(initialIds);
      }
      opening.value = false;
    });
    watch(() => props.initialDatasetIds, (ids) => { applyInitial(ids); });
    onBeforeUnmount(() => {
      window.removeEventListener('keydown', onKeydown);
      document.removeEventListener('visibilitychange', refreshSavedElsewhere);
      stopWatchingSaves?.();
      refreshSavedElsewhere.cancel();
      window.removeEventListener('beforeunload', onBeforeUnload);
      cancelAutoSave();
      grid.dispose();
      // Disposed here only when not handed over to the next visit.
      const parked = takeReviewSession();
      if (!props.retainSession || !parked) review.dispose();
      else {
        holdReviewSession({
          review, view: view.value, page: grid.page.value, datasetKey, owner: props.sessionOwner,
        });
      }
    });

    return {
      review,
      view,
      opening,
      grid,
      cells,
      cellScale,
      typeItems,
      loadingCount,
      typeListId: TYPE_LIST_ID,
      sortOptions: SORT_OPTIONS,
      scopeOptions: SCOPE_OPTIONS,
      readyDatasets,
      countLabel,
      pageTypeInput,
      showSettings,
      setEntryHovered,
      setView,
      openItem,
      openDataset,
      openFromStatistics,
      applyGeometry,
      addBox,
      assignEntryType,
      acceptEntry,
      deleteEntry,
      applyTypeToPage,
      acceptPage,
      discard,
      saveTooltipText,
      leaveDialog,
      leavePendingCount,
      leaveAction,
      savedElsewhere,
      resolveLeave,
      onLeaveDialogInput,
      cancelAutoSave,
      resumeAutoSave,
      clientSettings,
    };
  },
});
</script>

<template>
  <div data-testid="review-page" class="review-page">
    <div data-testid="review-toolbar" class="review-toolbar d-flex align-center flex-wrap px-2 pt-2">
      <v-btn-toggle
        data-testid="review-view-toggle"
        :model-value="view"
        mandatory
        density="compact"
        class="mr-3"
        @update:model-value="setView"
      >
        <v-btn
          size="small"
          height="28"
          value="results"
        >
          <v-icon
            size="small"
            start
          >
            mdi-view-grid
          </v-icon>
          Results
        </v-btn>
        <v-btn
          size="small"
          height="28"
          value="statistics"
        >
          <v-icon
            size="small"
            start
          >
            mdi-chart-timeline-variant
          </v-icon>
          Statistics
        </v-btn>
        <v-btn
          size="small"
          height="28"
          value="datasets"
        >
          <v-icon
            size="small"
            start
          >
            mdi-database
          </v-icon>
          Datasets
          <span class="ml-1 text-grey">({{ review.datasets.value.length }})</span>
        </v-btn>
      </v-btn-toggle>

      <template v-if="view === 'results' && readyDatasets > 0">
        <v-btn-toggle
          data-testid="review-query-mode-toggle"
          :model-value="review.query.mode"
          mandatory
          density="compact"
          class="mr-2"
          @update:model-value="review.query.mode = $event"
        >
          <v-btn
            size="small"
            height="28"
            value="type"
          >
            Type
          </v-btn>
          <v-btn
            size="small"
            height="28"
            value="attribute"
          >
            Attribute
          </v-btn>
        </v-btn-toggle>

        <template v-if="review.query.mode === 'type'">
          <v-autocomplete
            :model-value="review.query.type"
            :items="typeItems"
            item-title="text"
            density="compact"
            variant="outlined"
            hide-details
            class="query-field type-field mr-2"
            data-testid="review-type-query"
            @update:model-value="review.query.type = $event || ''"
          >
            <template #prepend-item>
              <div
                class="type-sort-header d-flex align-center px-4 py-2"
                @mousedown.prevent
              >
                <div class="text-body-small text-grey mr-4">
                  Entries at confidence ≥ {{ review.query.threshold }}
                  <div v-if="loadingCount">
                    {{ loadingCount }} still loading
                  </div>
                </div>
                <v-spacer />
                <v-btn-toggle
                  v-model="review.settings.typeSort"
                  mandatory
                  density="compact"
                  aria-label="Sort types"
                >
                  <v-btn
                    size="small"
                    height="28"
                    value="count"
                    title="Most entries first"
                  >
                    Count
                  </v-btn>
                  <v-btn
                    size="small"
                    height="28"
                    value="name"
                    title="Alphabetical"
                  >
                    Name
                  </v-btn>
                </v-btn-toggle>
              </div>
            </template>
            <template #item="{ props, item }">
              <v-list-item v-bind="props">
                <template #append>
                  <span class="text-grey ml-4">{{ item.count.toLocaleString() }}</span>
                </template>
              </v-list-item>
            </template>
          </v-autocomplete>
          <div class="d-flex align-center threshold-field mr-2">
            <span class="text-body-small text-grey mr-2 text-no-wrap">Min confidence</span>
            <v-slider
              :model-value="review.query.threshold"
              min="0"
              max="1"
              step="0.01"
              hide-details
              class="threshold-slider"
              @update:model-value="review.query.threshold = Number($event)"
            />
            <v-text-field
              :model-value="review.query.threshold"
              type="number"
              min="0"
              max="1"
              step="0.05"
              density="compact"
              variant="outlined"
              hide-details
              class="threshold-number ml-2"
              @change="review.query.threshold = Math.min(1, Math.max(0, Number(($event.target as HTMLInputElement).value) || 0))"
            />
          </div>
        </template>
        <template v-else>
          <v-combobox
            :model-value="review.query.attributeKey"
            :items="review.attributeKeys.value"
            label="Attribute"
            density="compact"
            variant="outlined"
            hide-details
            class="query-field mr-2"
            @update:model-value="review.query.attributeKey = $event || ''"
          />
          <v-text-field
            :model-value="review.query.attributeValue"
            label="Value (any when empty)"
            density="compact"
            variant="outlined"
            hide-details
            clearable
            class="query-field mr-2"
            @update:model-value="review.query.attributeValue = $event || ''"
          />
          <v-select
            :model-value="review.query.attributeScope"
            :items="scopeOptions"
            item-title="text"
            density="compact"
            variant="outlined"
            hide-details
            class="query-field scope-field mr-2"
            @update:model-value="review.query.attributeScope = $event"
          />
        </template>
      </template>

      <v-spacer />

      <v-btn
        size="small"
        variant="text"
        :disabled="review.pendingCount.value === 0 || review.saving.value"
        class="mr-1"
        @click="discard"
      >
        Discard
      </v-btn>
      <v-btn
        icon
        size="small"
        class="mr-1"
        title="Settings (auto-save and more)"
        @click="showSettings = true"
      >
        <v-icon>mdi-cog</v-icon>
      </v-btn>
      <v-tooltip location="bottom">
        <template #activator="{ props }">
          <v-badge
            floating
            location="bottom end"
            color="primary"
            :content="review.pendingCount.value"
            :model-value="review.pendingCount.value > 0"
            offset-x="14"
            offset-y="12"
          >
            <v-btn
              size="small"
              variant="flat"
              color="primary"
              :disabled="review.pendingCount.value === 0"
              :loading="review.saving.value"
              v-bind="props"
              @click="review.save()"
            >
              <v-icon
                size="small"
                start
              >
                {{
                  clientSettings.autoSaveSettings.enabled
                    ? 'mdi-content-save-cog'
                    : 'mdi-content-save'
                }}
              </v-icon>
              Save
            </v-btn>
          </v-badge>
        </template>
        <span>{{ saveTooltipText }}</span>
      </v-tooltip>
    </div>

    <ReviewGridControls
      v-if="view === 'results' && readyDatasets > 0"
      :grid="review.grid"
      :page="grid.page.value"
      :page-count="grid.pageCount.value"
      :count-label="countLabel"
      :can-zoom-in="grid.canZoomIn.value"
      :can-zoom-out="grid.canZoomOut.value"
      @update:page="grid.goToPage"
      @set-columns="grid.setColumns"
      @set-rows="grid.setRows"
      @set-padding="grid.setPadding"
      @zoom="grid.zoom"
    >
      <template #before>
        <v-select
          :model-value="review.sort.value"
          :items="sortOptions"
          item-title="text"
          density="compact"
          variant="outlined"
          hide-details
          class="sort-field mr-3"
          prepend-inner-icon="mdi-sort"
          @update:model-value="review.sort.value = $event"
        />
      </template>
      <v-menu
        location="bottom"
        :close-on-content-click="false"
      >
        <template #activator="{ props }">
          <v-btn
            size="small"
            variant="text"
            :disabled="grid.pageItems.value.length === 0"
            v-bind="props"
          >
            <v-icon
              size="small"
              start
            >
              mdi-select-all
            </v-icon>
            Page actions
          </v-btn>
        </template>
        <v-card data-testid="review-page-actions-menu" class="pa-3 page-actions">
          <div class="text-body-small text-grey mb-2">
            Applies to the {{ grid.pageItems.value.length }} entries on this page.
          </div>
          <div class="d-flex align-center mb-2">
            <input
              v-model="pageTypeInput"
              type="text"
              class="page-type-input mr-2"
              placeholder="Type"
              :list="typeListId"
              @keydown.enter="applyTypeToPage"
            >
            <v-btn
              size="small"
              variant="flat"
              :disabled="!pageTypeInput.trim()"
              @click="applyTypeToPage"
            >
              Set type
            </v-btn>
          </div>
          <v-btn
            size="small"
            variant="outlined"
            block
            @click="acceptPage"
          >
            <v-icon
              size="small"
              start
            >
              mdi-check-all
            </v-icon>
            Mark all correct
          </v-btn>
        </v-card>
      </v-menu>
    </ReviewGridControls>

    <v-alert
      v-if="review.error.value"
      density="compact"
      closable
      type="error"
      class="mx-2 my-1"
      @update:model-value="review.clearError()"
    >
      {{ review.error.value }}
    </v-alert>

    <v-alert
      v-if="savedElsewhere.size && review.pendingCount.value > 0"
      density="compact"
      type="warning"
      class="mx-2 my-1"
      data-testid="review-saved-elsewhere"
    >
      A dataset you are reviewing was changed in another tab. Saving here replaces any changes made
      there to the same tracks; discard to load them instead.
    </v-alert>

    <div data-testid="review-body" class="review-body px-2 pb-2">
      <ReviewDatasetsPanel
        v-if="view === 'datasets'"
        @open-dataset="openDataset"
      />
      <ReviewStatisticsPanel
        v-else-if="view === 'statistics'"
        @open-dataset="openFromStatistics"
      />
      <template v-else>
        <div
          v-if="readyDatasets === 0"
          class="d-flex flex-column align-center justify-center fill-height text-grey"
        >
          <v-icon
            size="large"
            color="grey-darken-1"
            class="mb-2"
          >
            mdi-database-outline
          </v-icon>
          <div v-if="opening || review.loading.value">
            Loading annotations…
          </div>
          <template v-else>
            <div class="mb-3">
              No datasets are selected. Select one or more on the Datasets panel.
            </div>
            <v-btn
              size="small"
              variant="outlined"
              @click="setView('datasets')"
            >
              <v-icon
                size="small"
                start
              >
                mdi-database
              </v-icon>
              Datasets
            </v-btn>
          </template>
        </div>
        <div
          v-else-if="review.items.value.length === 0"
          class="d-flex flex-column align-center justify-center fill-height text-grey"
        >
          <v-icon
            size="large"
            color="grey-darken-1"
            class="mb-2"
          >
            mdi-image-search-outline
          </v-icon>
          <div v-if="review.loading.value">
            Loading annotations…
          </div>
          <div v-else-if="review.query.mode === 'type'">
            No annotations of {{ review.query.type ? `type "${review.query.type}"` : 'any type' }}
            at or above confidence {{ review.query.threshold }}.
          </div>
          <div v-else-if="!review.query.attributeKey">
            Pick an attribute to look for.
          </div>
          <div v-else>
            No annotations carry attribute "{{ review.query.attributeKey }}"{{ review.query.attributeValue ? ` = ${review.query.attributeValue}` : '' }}.
          </div>
        </div>
        <ReviewGrid
          v-else
          :columns="review.grid.columns"
          :rows="review.grid.rows"
          @cell-size="grid.cellSize.value = $event"
        >
          <ReviewCell
            v-for="(cell, index) in cells"
            :key="cell.entry.key"
            :data-testid="'review-cell-' + index"
            :views="cell.views"
            :animate="true"
            :activate-on-hover="review.settings.activateOnHover"
            :cycle-interval-ms="cell.cycleIntervalMs"
            :scale="cellScale"
            :color="review.colorFor(cell.type)"
            :type="cell.type"
            :confidence="cell.confidence"
            :pending="cell.pending"
            :title="cell.title"
            :subtitle="cell.subtitle"
            :attribute-text="cell.attributeText"
            :type-options="review.knownTypes.value"
            @hover-change="setEntryHovered(cell.entry.key, $event)"
            @assign="assignEntryType(cell.entry, $event)"
            @accept="acceptEntry(cell.entry)"
            @delete="deleteEntry(cell.entry)"
            @open="(frame, index) => openItem(cell.entry, frame, index)"
            @edit-geometry="(edit, index) => applyGeometry(cell.entry, edit, index)"
            @add-box="(added, index) => addBox(cell.entry, added, index)"
          />
        </ReviewGrid>
      </template>
    </div>

    <UserSettingsDialog
      :model-value="showSettings"
      :review-settings="review.settings"
      @update:model-value="showSettings = $event"
    />

    <v-dialog
      :model-value="leaveDialog"
      max-width="560"
      persistent
      @update:model-value="onLeaveDialogInput"
    >
      <v-card data-testid="dialog-review-unsaved-changes">
        <v-card-title style="word-break: normal;">
          Unsaved changes
        </v-card-title>
        <v-card-text>
          You have {{ leavePendingCount }} unsaved
          change{{ leavePendingCount === 1 ? '' : 's' }}.
          Save them {{ leaveAction === 'Open' ? 'before opening the dataset' : 'before leaving' }}, or discard them?
        </v-card-text>
        <v-card-actions>
          <v-btn
            variant="text"
            @click="resolveLeave('cancel')"
          >
            Stay
          </v-btn>
          <v-spacer />
          <v-btn
            variant="text"
            @click="resolveLeave('discard')"
          >
            Discard and {{ leaveAction }}
          </v-btn>
          <v-btn
            color="primary"
            variant="text"
            :loading="review.saving.value"
            @click="resolveLeave('save')"
          >
            Save and {{ leaveAction }}
          </v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>

    <datalist :id="typeListId">
      <option
        v-for="type in review.knownTypes.value"
        :key="type"
        :value="type"
      />
    </datalist>
  </div>
</template>

<style lang="scss" scoped>
// Every query control reads at the same size as the Results / Datasets
// buttons, whatever it currently shows.
$toolbar-font: 0.75rem;

.review-page {
  // v2 filled the positioned .v-main__wrap; v3's v-main is unpositioned and
  // offsets its content by padding, so inset by the same layout variables.
  position: absolute;
  inset: var(--v-layout-top, 0) var(--v-layout-right, 0) var(--v-layout-bottom, 0) var(--v-layout-left, 0);
  display: flex;
  flex-direction: column;
  min-height: 0;
  min-width: 0;
}

.review-toolbar {
  flex: 0 0 auto;
  gap: 4px 0;
}

// v2's dense v-btn-toggle padded its buttons 0 8px; v3 groups keep v-btn's 12px.
.review-toolbar .v-btn-group .v-btn {
  padding: 0 8px;
}

.review-body {
  flex: 1 1 auto;
  min-height: 0;
  position: relative;
  overflow: auto;
}

.query-field,
.threshold-number,
.sort-field {
  font-size: $toolbar-font;

  :deep(input),
  :deep(.v-select__selection-text),
  :deep(.v-autocomplete__selection-text),
  :deep(.v-combobox__selection-text),
  :deep(.v-label) {
    font-size: $toolbar-font;
    font-weight: 500;
    letter-spacing: 0.0892857143em;
  }
}

.query-field {
  max-width: 240px;
}

.type-field {
  max-width: 220px;
}

// Stays in view above a long list of types; the offset covers the list's own top padding.
.type-sort-header {
  position: sticky;
  top: -8px;
  z-index: 1;
  background: rgb(var(--v-theme-surface));
  border-bottom: thin solid rgba(var(--v-border-color), var(--v-border-opacity));
}

.scope-field {
  max-width: 200px;
}

.threshold-field {
  min-width: 320px;
}

.threshold-slider {
  min-width: 170px;
}

.threshold-number {
  max-width: 90px;
}

.sort-field {
  max-width: 240px;
}

.page-actions {
  min-width: 260px;
}

.page-type-input {
  flex: 1 1 auto;
  min-width: 0;
  padding: 3px 6px;
  font-size: 13px;
  color: #eee;
  background: #2a2a2a;
  border: 1px solid #555;
  border-radius: 3px;
  outline: none;

  &:focus {
    border-color: #90caf9;
  }
}
</style>
