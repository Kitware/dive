<script lang="ts">
import {
  computed, defineComponent, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch,
} from 'vue';
import { onBeforeRouteLeave, useRoute, useRouter } from 'vue-router';
import { useApi } from 'dive-common/apispec';
import { usePrompt } from 'dive-common/vue-utilities/prompt-service';
import { createReviewService, provideReview } from 'dive-common/use/useReview';
import { getMediaUrl } from 'platform/desktop/frontend/api';
import { createQueryPage } from 'platform/desktop/frontend/useQueryPage';
import { provideVideoSearch } from 'platform/desktop/frontend/useVideoSearch';
import { createItemChips, createSearchChips } from 'platform/desktop/frontend/useSearchChips';
import { createSearchReview, OverlapChoice, OverlapSummary } from 'platform/desktop/frontend/useSearchReview';
import { holdQuerySession, takeQuerySession } from 'platform/desktop/frontend/querySession';
import { usePersistentGridSettings } from 'dive-common/review/gridSettings';
import { useReviewGrid } from 'dive-common/review/useReviewGrid';
import { reviewViewerLocation } from 'dive-common/review/viewerNavigation';
import type { ReviewItem } from 'dive-common/review/types';
import ReviewGrid from 'dive-common/components/Review/ReviewGrid.vue';
import ReviewGridControls from 'dive-common/components/Review/ReviewGridControls.vue';
import ReviewCell from 'dive-common/components/Review/ReviewCell.vue';
import QueryExemplar from 'dive-common/components/QueryExemplar.vue';
import { QueryDocs } from 'dive-common/docsLinks';
import DocsHelpButton from './DocsHelpButton.vue';
import NavigationBar from './NavigationBar.vue';
import QueryDatasetsPanel from './QueryDatasetsPanel.vue';
import VideoSearchResultsGrid from './VideoSearchResultsGrid.vue';
import { takeQueryLaunch } from '../queryLaunch';
import { unsavedChangesCloseGuard, useDesktopCloseGuard } from '../store/closeGuard';

type QueryView = 'query' | 'datasets';

/** The overlap dialog's choices, laid out left to right, top to bottom. */
const OverlapOptions: { choice: OverlapChoice; label: string; hint: string }[] = [
  { choice: 'overwrite-overlapping', label: 'Replace Overlapping', hint: 'Delete only the existing annotations these results overlap, then save every result.' },
  { choice: 'overwrite-all', label: 'Replace All Existing', hint: 'Delete every existing annotation in these sequences, then save the results.' },
  { choice: 'keep-originals', label: 'Save Non-Overlapping Only', hint: 'Keep the existing annotations and save just the results that do not overlap them.' },
  { choice: 'discard', label: 'Discard All Results', hint: 'Save nothing and drop every result change.' },
];

/** Footer height of a text-hit cell (label and frame line), for the chip aspect. */
const TextCellFooterPx = 44;

/**
 * The Query page: choose datasets and index them, then search across them
 * from an image, a video frame or a text prompt, reviewing the ranked hits
 * in the chip grid.
 */
export default defineComponent({
  name: 'QueryPage',
  components: {
    NavigationBar,
    QueryDatasetsPanel,
    VideoSearchResultsGrid,
    QueryExemplar,
    ReviewGrid,
    ReviewGridControls,
    ReviewCell,
    DocsHelpButton,
  },
  setup() {
    const route = useRoute();
    const router = useRouter();
    // Coming back (e.g. from a result opened in the viewer) resumes the
    // session that was parked on leaving: exemplar, results, marks, edits.
    const resumed = takeQuerySession();
    const page = resumed?.page ?? createQueryPage();
    provideVideoSearch(page.search);
    // Results edited as annotations are held (and saved) by a review service.
    const review = resumed?.review ?? createReviewService({ api: useApi() });
    provideReview(review);
    const { prompt } = usePrompt();

    // Results that overlap annotations a dataset already has: the user
    // picks how to save them in a four-way dialog owned by this page.
    const overlapDialog = ref<OverlapSummary | null>(null);
    let overlapResolve: ((choice: OverlapChoice) => void) | null = null;
    function resolveOverlap(summary: OverlapSummary): Promise<OverlapChoice> {
      overlapDialog.value = summary;
      return new Promise((resolve) => { overlapResolve = resolve; });
    }
    function chooseOverlap(choice: OverlapChoice) {
      const resolve = overlapResolve;
      overlapResolve = null;
      overlapDialog.value = null;
      resolve?.(choice);
    }
    const searchReview = resumed?.searchReview ?? createSearchReview(page.search, review, {
      resolveOverlap,
      results: page.results,
    });
    const view = ref<QueryView>(route.query.view === 'datasets' ? 'datasets' : (resumed?.view ?? 'query'));
    const searchChips = resumed?.searchChips ?? createSearchChips(page.search, {
      results: page.results,
      itemFor: (result) => searchReview.itemOf(result),
      hidden: (result) => searchReview.isRemoved(result),
    });
    const textChips = resumed?.textChips ?? createItemChips(page.textItems);
    const resultsMemory = resumed?.results ?? reactive({
      page: 0, hideReviewed: false, space: false, spaceCount: 25,
    });
    const gridSettings = usePersistentGridSettings();
    const textGridActive = computed(() => view.value === 'query' && page.mode.value === 'text');
    const textGrid = useReviewGrid({
      items: page.textItems,
      grid: gridSettings,
      chipStore: textChips.store,
      active: textGridActive,
      footerPx: TextCellFooterPx,
      outline: '',
    });

    const imageUrl = ref('');
    watch(page.imagePath, async (path) => {
      imageUrl.value = path ? await getMediaUrl(path) : '';
    }, { immediate: true });
    const videoFrameUrl = ref('');
    watch(page.videoFramePath, async (path) => {
      videoFrameUrl.value = path ? await getMediaUrl(path) : '';
    }, { immediate: true });

    const datasetChoices = computed(() => page.datasets.value.map((d) => ({ value: d.id, title: d.name })));
    /** The controls-and-results layout is up; its left column then carries the view and mode toggles. */
    const showLayout = computed(() => view.value === 'query' && page.installed.value !== false
      && (page.indexedIds.value.length > 0 || page.mode.value === 'text'));

    /** Dataset ids handed off by the library selection. */
    const initialDatasetIds = computed(() => {
      const query = route.query.datasetIds;
      const values = Array.isArray(query) ? query : [query];
      return values.flatMap((value) => (value || '').split(',')).filter(Boolean);
    });

    async function pickImage() {
      const ret = await window.diveDesktop.showOpenDialog({
        properties: ['openFile'],
        filters: [
          { name: 'Images', extensions: ['jpg', 'jpeg', 'png', 'bmp', 'tif', 'tiff'] },
          { name: 'All Files', extensions: ['*'] },
        ],
      });
      if (ret.canceled || !ret.filePaths?.length) return;
      [page.imagePath.value] = ret.filePaths;
      page.imageBox.value = null;
      page.imageExemplars.value = null;
    }

    async function pickVideoFile() {
      const ret = await window.diveDesktop.showOpenDialog({
        properties: ['openFile'],
        filters: [
          { name: 'Videos', extensions: ['mp4', 'avi', 'mov', 'mkv', 'mpg', 'mpeg', 'webm'] },
          { name: 'All Files', extensions: ['*'] },
        ],
      });
      if (ret.canceled || !ret.filePaths?.length) return;
      [page.video.filePath] = ret.filePaths;
      page.video.kind = 'file';
      page.videoFramePath.value = '';
      page.videoFrameBox.value = null;
    }

    async function pickModel() {
      const ret = await window.diveDesktop.showOpenDialog({
        properties: ['openFile'],
        filters: [
          { name: 'SVM Models', extensions: ['svm'] },
          { name: 'All Files', extensions: ['*'] },
        ],
      });
      if (ret.canceled || !ret.filePaths?.length) return;
      [page.warmStartModel.value] = ret.filePaths;
    }

    function openViewer(datasetId: string, frame?: number, trackId?: number) {
      router.push(reviewViewerLocation(datasetId, {
        ...(frame === undefined ? {} : { frame }),
        ...(trackId === undefined ? {} : { trackId }),
      }));
    }

    // The window's close button asks through the native prompt; a beforeunload
    // handler would only make Electron cancel the close silently.
    useDesktopCloseGuard(unsavedChangesCloseGuard({
      unsaved: () => searchReview.hasChanges.value,
      save: async () => (await searchReview.save()) !== 'failed',
    }));

    onBeforeRouteLeave(async (_to, _from, next) => {
      if (!searchReview.hasChanges.value) { next(); return; }
      const pending = searchReview.changeCount.value;
      const ok = await prompt({
        title: 'Unsaved annotation changes',
        text: [
          `${pending} result${pending === 1 ? '' : 's'} would be saved as annotation${pending === 1 ? '' : 's'}.`,
          'Save before leaving? Use Discard on the results toolbar to drop them instead.',
        ],
        confirm: true,
        positiveButton: 'Save and leave',
        negativeButton: 'Stay',
      });
      if (!ok) { next(false); return; }
      const outcome = await searchReview.save();
      // A failed save leaves its error on the page; stay put.
      next(outcome === 'failed' ? false : undefined);
    });

    const textCells = computed(() => textGrid.pageItems.value.map((item) => {
      const hit = page.hitOf(item.key);
      return {
        item,
        hit,
        subtitle: `${page.datasetName(item.datasetId)} · frame ${item.primary.frame}`,
        title: `${page.datasetName(item.datasetId)} · frame ${item.primary.frame}`,
      };
    }));

    const textCountLabel = computed(() => {
      const count = page.textHits.value.length;
      return `${count} hit${count === 1 ? '' : 's'}`;
    });

    function onKeydown(event: KeyboardEvent) {
      textGrid.handleKeydown(event);
    }

    onMounted(async () => {
      const launch = typeof route.query.launch === 'string' ? takeQueryLaunch(route.query.launch) : undefined;
      window.addEventListener('keydown', onKeydown);
      if (resumed) {
        await nextTick();
        textGrid.goToPage(resumed.textPage);
      }
      await page.refreshAvailable();
      if (initialDatasetIds.value.length) {
        await page.addDatasets(initialDatasetIds.value);
        if (page.datasets.value.every((d) => d.index !== 'indexed')) view.value = 'datasets';
      } else if (page.datasets.value.length === 0) {
        view.value = 'datasets';
      }
      if (launch) {
        view.value = 'query';
        page.mode.value = 'image';
        page.imagePath.value = launch.imagePath;
        page.imageBox.value = launch.box || null;
        page.imageExemplars.value = launch.exemplars?.length ? launch.exemplars : null;
        page.warmStartModel.value = launch.modelPath || '';
        page.onlySelected.value = false;
        page.search.selectIndex(launch.streamName);
        await page.runImageQuery();
      }
    });
    onBeforeUnmount(() => {
      window.removeEventListener('keydown', onKeydown);
      page.cancelTextQuery();
      const textPage = textGrid.page.value;
      textGrid.dispose();
      // Parked for the next visit rather than disposed; chips stay cached.
      holdQuerySession({
        page, review, searchReview, searchChips, textChips, view: view.value, results: resultsMemory, textPage,
      });
    });

    // Electron does not support window.prompt; collect the name in-app.
    const saveModelDialog = ref(false);
    const saveModelName = ref('');
    const saveModelSaving = ref(false);

    function openSaveModel() {
      saveModelName.value = '';
      saveModelDialog.value = true;
    }

    function cancelSaveModel() {
      if (saveModelSaving.value) return;
      saveModelDialog.value = false;
    }

    async function confirmSaveModel() {
      const name = saveModelName.value.trim();
      if (!name || saveModelSaving.value) return;
      saveModelSaving.value = true;
      try {
        const dir = await page.search.saveModel(name);
        if (dir) {
          saveModelDialog.value = false;
          await prompt({
            title: 'Model saved',
            text: `Saved trained model to ${dir}.`,
            positiveButton: 'OK',
          });
        } else if (page.search.state.error) {
          await prompt({
            title: 'Save model failed',
            text: page.search.state.error,
            positiveButton: 'OK',
          });
        }
      } finally {
        saveModelSaving.value = false;
      }
    }

    function searchSimilar(item: ReviewItem) {
      const hit = page.hitOf(item.key);
      if (hit) {
        page.mode.value = 'image';
        page.searchSimilarTo(hit);
      }
    }

    /** The user guide section for what is on screen. */
    const helpHref = computed(() => (view.value === 'query' && page.mode.value === 'text'
      ? QueryDocs.textQueries : QueryDocs.searchByExample));

    return {
      helpHref,
      page,
      view,
      showLayout,
      searchChips,
      searchReview,
      resultsMemory,
      overlapDialog,
      overlapOptions: OverlapOptions,
      chooseOverlap,
      textChips,
      gridSettings,
      textGrid,
      textCells,
      textCountLabel,
      imageUrl,
      videoFrameUrl,
      datasetChoices,
      pickImage,
      pickVideoFile,
      pickModel,
      openViewer,
      openSaveModel,
      saveModelDialog,
      saveModelName,
      saveModelSaving,
      cancelSaveModel,
      confirmSaveModel,
      searchSimilar,
    };
  },
});
</script>

<template>
  <v-main>
    <navigation-bar />
    <div class="query-page">
      <div
        v-if="!showLayout"
        class="query-toolbar d-flex align-center flex-wrap px-2 pt-2"
        data-testid="desktop-query-toolbar"
      >
        <v-btn-toggle
          :model-value="view"
          mandatory
          density="compact"
          class="mr-3"
          @update:model-value="view = $event"
        >
          <v-btn
            size="small"
            value="query"
          >
            <v-icon
              size="small"
              start
            >
              mdi-image-search-outline
            </v-icon>
            Query
          </v-btn>
          <v-btn
            size="small"
            value="datasets"
          >
            <v-icon
              size="small"
              start
            >
              mdi-database
            </v-icon>
            Index
            <span class="ml-1 text-grey">({{ page.datasets.value.length }})</span>
          </v-btn>
        </v-btn-toggle>
        <v-spacer />
        <DocsHelpButton
          :href="helpHref"
          title="How to search, index and refine (user guide)"
        />
      </div>

      <v-alert
        v-if="page.error.value"
        density="compact"
        closable
        type="error"
        class="mx-2 my-1"
        data-testid="desktop-query-error"
        @update:model-value="page.clearError()"
      >
        {{ page.error.value }}
      </v-alert>

      <div
        class="query-body px-2 pb-2 pt-2"
        data-testid="desktop-query-body"
      >
        <QueryDatasetsPanel
          v-if="view === 'datasets'"
          data-testid="desktop-query-datasets-panel"
          :page="page"
          @open-dataset="openViewer"
        />
        <template v-else>
          <div
            v-if="page.installed.value === false"
            class="d-flex flex-column align-center justify-center fill-height text-grey"
          >
            Video search tools were not found in the VIAME install.
          </div>
          <div
            v-else-if="page.indexedIds.value.length === 0 && page.mode.value !== 'text'"
            class="d-flex flex-column align-center justify-center fill-height text-grey"
            data-testid="desktop-query-empty"
          >
            <div class="mb-3">
              No searchable indices are available. Select one or more on the Index panel.
            </div>
            <v-btn
              size="small"
              variant="outlined"
              @click="view = 'datasets'"
            >
              Index
            </v-btn>
          </div>
          <div
            v-else
            class="query-layout"
          >
            <!-- Query controls -->
            <div
              class="query-controls"
              data-testid="desktop-query-controls"
            >
              <div class="d-flex align-center mb-2">
                <v-btn-toggle
                  :model-value="view"
                  mandatory
                  density="compact"
                  class="mr-3"
                  @update:model-value="view = $event"
                >
                  <v-btn
                    size="small"
                    value="query"
                  >
                    <v-icon
                      size="small"
                      start
                    >
                      mdi-image-search-outline
                    </v-icon>
                    Query
                  </v-btn>
                  <v-btn
                    size="small"
                    value="datasets"
                  >
                    <v-icon
                      size="small"
                      start
                    >
                      mdi-database
                    </v-icon>
                    Index
                    <span class="ml-1 text-grey">({{ page.datasets.value.length }})</span>
                  </v-btn>
                </v-btn-toggle>
                <v-spacer />
                <DocsHelpButton
                  :href="helpHref"
                  title="How to search, index and refine (user guide)"
                />
              </div>
              <div
                class="d-flex align-center flex-wrap mb-3 mode-row"
                data-testid="desktop-query-mode-row"
              >
                <v-btn-toggle
                  :model-value="page.mode.value"
                  mandatory
                  density="compact"
                  class="mr-3"
                  @update:model-value="page.mode.value = $event"
                >
                  <v-btn
                    size="small"
                    value="image"
                  >
                    Image
                  </v-btn>
                  <v-btn
                    size="small"
                    value="video"
                  >
                    Video
                  </v-btn>
                  <v-btn
                    size="small"
                    value="text"
                  >
                    Text
                  </v-btn>
                </v-btn-toggle>
                <span class="text-body-small text-grey">
                  {{ page.indexedIds.value.length }} of {{ page.datasets.value.length }} indexed
                </span>
              </div>
              <template v-if="page.mode.value === 'image'">
                <div class="text-title-small mb-1">
                  Search from an image
                </div>
                <div class="text-body-small text-grey mb-2">
                  Pick an exemplar image; drag a box on it to search for one object, or leave it to search for the whole image.
                </div>
                <v-btn
                  size="small"
                  variant="outlined"
                  class="mb-2"
                  @click="pickImage"
                >
                  <v-icon
                    size="small"
                    start
                  >
                    mdi-image
                  </v-icon>
                  {{ page.imagePath.value ? 'Change image' : 'Choose image…' }}
                </v-btn>
                <QueryExemplar
                  v-if="imageUrl"
                  :src="imageUrl"
                  :box="page.imageBox.value"
                  @update:box="page.imageBox.value = $event; page.imageExemplars.value = null"
                />
                <div
                  v-if="page.imageExemplars.value"
                  class="text-body-small mt-1"
                >
                  Searching with {{ page.imageExemplars.value.length }} frames of the track.
                  <a @click.prevent="page.imageExemplars.value = null">Use this frame only</a>
                </div>
                <div class="text-body-small text-truncate text-grey mt-1">
                  {{ page.imagePath.value }}
                </div>
                <v-btn
                  size="small"
                  variant="flat"
                  color="primary"
                  class="mt-2"
                  :disabled="!page.imagePath.value || !page.canSearch.value"
                  :loading="!!page.search.state.busy"
                  @click="page.runImageQuery()"
                >
                  <v-icon
                    size="small"
                    start
                  >
                    mdi-magnify
                  </v-icon>
                  Search {{ page.indexedIds.value.length }} indexed datasets
                </v-btn>
              </template>

              <template v-else-if="page.mode.value === 'video'">
                <div class="text-title-small mb-1">
                  Search from a video frame
                </div>
                <v-btn-toggle
                  :model-value="page.video.kind"
                  mandatory
                  density="compact"
                  class="mb-2"
                  @update:model-value="page.video.kind = $event; page.videoFramePath.value = ''; page.videoFrameBox.value = null"
                >
                  <v-btn
                    size="small"
                    value="dataset"
                  >
                    A dataset
                  </v-btn>
                  <v-btn
                    size="small"
                    value="file"
                  >
                    A video file
                  </v-btn>
                </v-btn-toggle>
                <v-select
                  v-if="page.video.kind === 'dataset'"
                  :model-value="page.video.datasetId"
                  :items="datasetChoices"
                  label="Dataset"
                  density="compact"
                  variant="outlined"
                  hide-details
                  class="mb-2"
                  @update:model-value="page.video.datasetId = $event; page.videoFramePath.value = ''; page.videoFrameBox.value = null"
                />
                <div
                  v-else
                  class="mb-2"
                >
                  <v-btn
                    size="small"
                    variant="outlined"
                    @click="pickVideoFile"
                  >
                    <v-icon
                      size="small"
                      start
                    >
                      mdi-video
                    </v-icon>
                    {{ page.video.filePath ? 'Change video' : 'Choose video…' }}
                  </v-btn>
                  <div class="text-body-small text-truncate text-grey mt-1">
                    {{ page.video.filePath }}
                  </div>
                </div>
                <div class="d-flex align-center mb-2">
                  <v-text-field
                    :model-value="page.video.frame"
                    type="number"
                    min="0"
                    step="1"
                    label="Frame"
                    density="compact"
                    variant="outlined"
                    hide-details
                    class="frame-field mr-2"
                    @change="page.video.frame = Math.max(0, Number(($event.target as HTMLInputElement).value) || 0); page.videoFramePath.value = ''; page.videoFrameBox.value = null"
                  />
                  <v-btn
                    size="small"
                    variant="outlined"
                    @click="page.previewVideoFrame()"
                  >
                    Show frame
                  </v-btn>
                </div>
                <QueryExemplar
                  v-if="videoFrameUrl"
                  :src="videoFrameUrl"
                  :box="page.videoFrameBox.value"
                  @update:box="page.videoFrameBox.value = $event"
                />
                <div
                  v-else
                  class="text-body-small text-grey"
                >
                  Show the frame, then drag a box on it to search for one object (or search the whole frame).
                </div>
                <v-btn
                  size="small"
                  variant="flat"
                  color="primary"
                  class="mt-2"
                  :disabled="!page.canSearch.value || (page.video.kind === 'dataset' ? !page.video.datasetId : !page.video.filePath)"
                  :loading="!!page.search.state.busy"
                  @click="page.runVideoQuery()"
                >
                  <v-icon
                    size="small"
                    start
                  >
                    mdi-magnify
                  </v-icon>
                  Search {{ page.indexedIds.value.length }} indexed datasets
                </v-btn>
              </template>

              <template v-else>
                <div class="text-title-small mb-1">
                  Search by text
                </div>
                <div class="text-body-small text-grey mb-2">
                  Describe what to find. Sampled frames of every listed dataset are searched with the SAM3 text model;
                  hits can then seed a similarity search over the index.
                </div>
                <v-alert
                  v-if="page.sam3Installed.value === false"
                  density="compact"
                  variant="tonal"
                  type="warning"
                  class="mb-2"
                >
                  The SAM3 add-on was not found in the VIAME install; text queries need it.
                </v-alert>
                <v-text-field
                  v-model="page.text.prompt"
                  label="What to find (e.g. fish, diver, net)"
                  density="compact"
                  variant="outlined"
                  hide-details
                  class="mb-2"
                  @keydown.enter="page.runTextQuery()"
                />
                <div class="d-flex flex-wrap text-fields mb-2">
                  <v-text-field
                    v-model.number="page.text.threshold"
                    type="number"
                    min="0"
                    max="1"
                    step="0.05"
                    label="Min score"
                    density="compact"
                    variant="outlined"
                    hide-details
                  />
                  <v-text-field
                    v-model.number="page.text.maxPerFrame"
                    type="number"
                    min="1"
                    step="1"
                    label="Hits per frame"
                    density="compact"
                    variant="outlined"
                    hide-details
                  />
                  <v-text-field
                    v-model.number="page.text.stride"
                    type="number"
                    min="1"
                    step="1"
                    label="Every N frames"
                    density="compact"
                    variant="outlined"
                    hide-details
                  />
                  <v-text-field
                    v-model.number="page.text.maxFrames"
                    type="number"
                    min="1"
                    step="1"
                    label="Frames per dataset"
                    density="compact"
                    variant="outlined"
                    hide-details
                  />
                </div>
                <v-btn
                  size="small"
                  variant="flat"
                  color="primary"
                  :disabled="!page.text.prompt.trim() || page.textProgress.running || page.sam3Installed.value === false"
                  :loading="page.textProgress.running"
                  @click="page.runTextQuery()"
                >
                  <v-icon
                    size="small"
                    start
                  >
                    mdi-text-search
                  </v-icon>
                  Search {{ page.datasets.value.length }} datasets
                </v-btn>
              </template>

              <div class="mt-4">
                <v-switch
                  v-if="page.mode.value !== 'text'"
                  v-model="page.onlySelected.value"
                  density="compact"
                  hide-details
                  label="Only results from the listed datasets"
                  class="mt-0"
                />
                <div
                  v-if="page.mode.value !== 'text'"
                  class="text-body-small text-grey mt-2"
                >
                  <span v-if="page.warmStartModel.value">Warm start model: {{ page.warmStartModel.value }}</span>
                  <a
                    class="ml-1"
                    @click="pickModel"
                  >{{ page.warmStartModel.value ? 'change' : 'Start from a saved model…' }}</a>
                  <a
                    v-if="page.warmStartModel.value"
                    class="ml-1"
                    @click="page.warmStartModel.value = ''"
                  >clear</a>
                </div>
              </div>
            </div>

            <!-- Results -->
            <div
              class="query-results"
              data-testid="desktop-query-results"
            >
              <VideoSearchResultsGrid
                v-if="page.mode.value !== 'text'"
                inline
                :search-chips="searchChips"
                :search-review="searchReview"
                :memory="resultsMemory"
                :exemplar-url="page.mode.value === 'video' ? videoFrameUrl : imageUrl"
                :exemplar-box="page.mode.value === 'video'
                  ? page.videoFrameBox.value : page.imageBox.value"
                @open-result="openViewer"
                @save-model="openSaveModel"
              />
              <v-card
                v-else
                flat
                class="text-results d-flex flex-column"
              >
                <v-toolbar
                  density="compact"
                  flat
                  color="grey-darken-4"
                  class="flex-grow-0"
                >
                  <v-toolbar-title class="text-title-medium">
                    Text Query Hits
                  </v-toolbar-title>
                  <v-spacer />
                  <span
                    v-if="page.textProgress.running"
                    class="text-body-small mr-3"
                  >
                    {{ page.textProgress.done }} / {{ page.textProgress.total }} frames
                  </span>
                  <v-btn
                    size="small"
                    variant="outlined"
                    :disabled="!page.textProgress.running"
                    @click="page.cancelTextQuery()"
                  >
                    Stop
                  </v-btn>
                </v-toolbar>
                <ReviewGridControls
                  :grid="gridSettings"
                  :page="textGrid.page.value"
                  :page-count="textGrid.pageCount.value"
                  :count-label="textCountLabel"
                  :can-zoom-in="textGrid.canZoomIn.value"
                  :can-zoom-out="textGrid.canZoomOut.value"
                  @update:page="textGrid.goToPage"
                  @set-columns="textGrid.setColumns"
                  @set-rows="textGrid.setRows"
                  @set-padding="textGrid.setPadding"
                  @zoom="textGrid.zoom"
                />
                <v-progress-linear
                  v-if="page.textProgress.running"
                  :model-value="page.textProgress.total ? (100 * page.textProgress.done) / page.textProgress.total : 0"
                  class="flex-grow-0"
                />
                <div
                  v-if="page.textHits.value.length === 0"
                  class="d-flex align-center justify-center flex-grow-1 text-grey"
                >
                  {{ page.textProgress.running ? 'Searching…' : 'No text query hits to review.' }}
                </div>
                <div
                  v-else
                  class="text-results-body flex-grow-1 pa-2"
                >
                  <ReviewGrid
                    :columns="gridSettings.columns"
                    :rows="gridSettings.rows"
                    @cell-size="textGrid.cellSize.value = $event"
                  >
                    <ReviewCell
                      v-for="cell in textCells"
                      :key="cell.item.key"
                      :src="textChips.chips.value[cell.item.key] || null"
                      :transform="textChips.store.transforms.value[cell.item.key] || null"
                      :frames="cell.item.frames"
                      :failure="textChips.store.failures.value[cell.item.key] || null"
                      :animate="false"
                      :type="cell.item.type"
                      :confidence="cell.item.confidence"
                      :title="cell.title"
                      :subtitle="cell.subtitle"
                      :editable="false"
                      :deletable="false"
                      @open="openViewer(cell.item.datasetId, cell.item.primary.frame)"
                    >
                      <template #actions>
                        <v-btn
                          icon
                          size="small"
                          class="cell-action"
                          title="Search the index for objects like this one"
                          :disabled="!page.canSearch.value"
                          @click.stop="searchSimilar(cell.item)"
                        >
                          <v-icon color="grey-lighten-1">
                            mdi-magnify-scan
                          </v-icon>
                        </v-btn>
                        <v-btn
                          icon
                          size="small"
                          class="cell-action"
                          title="Open in the annotation viewer at this frame"
                          @click.stop="openViewer(cell.item.datasetId, cell.item.primary.frame)"
                        >
                          <v-icon color="grey-lighten-1">
                            mdi-open-in-new
                          </v-icon>
                        </v-btn>
                      </template>
                    </ReviewCell>
                  </ReviewGrid>
                </div>
              </v-card>
            </div>
          </div>
        </template>
      </div>
    </div>
    <v-dialog
      :model-value="overlapDialog !== null"
      max-width="640"
      persistent
    >
      <v-card v-if="overlapDialog">
        <v-card-title style="word-break: normal;">
          Results overlap existing annotations
        </v-card-title>
        <v-card-text>
          {{ overlapDialog.overlapping }} of the {{ overlapDialog.total }} result{{ overlapDialog.total === 1 ? '' : 's' }}
          to save overlap{{ overlapDialog.overlapping === 1 ? 's' : '' }} annotations already in
          {{ overlapDialog.datasetIds.map((id) => page.datasetName(id)).join(', ') }}. How should they be saved?
        </v-card-text>
        <div class="overlap-grid pa-4">
          <div
            v-for="option in overlapOptions"
            :key="option.choice"
            class="overlap-option text-center"
          >
            <v-btn
              variant="flat"
              block
              :color="option.choice === 'discard' ? 'error' : 'primary'"
              @click="chooseOverlap(option.choice)"
            >
              {{ option.label }}
            </v-btn>
            <div class="text-body-small text-grey mt-1">
              {{ option.hint }}
            </div>
          </div>
        </div>
      </v-card>
    </v-dialog>
    <v-dialog
      :model-value="saveModelDialog"
      max-width="480"
      persistent
      @keydown.esc="cancelSaveModel"
    >
      <v-card>
        <v-card-title style="word-break: normal;">
          Save trained model
        </v-card-title>
        <v-card-text>
          <v-text-field
            v-model="saveModelName"
            label="Model name"
            hint="Saved under DIVE_Pipelines as a trained pipeline"
            persistent-hint
            autofocus
            :disabled="saveModelSaving"
            @keydown.enter.prevent="confirmSaveModel"
          />
        </v-card-text>
        <v-card-actions>
          <v-spacer />
          <v-btn
            variant="text"
            :disabled="saveModelSaving"
            @click="cancelSaveModel"
          >
            Cancel
          </v-btn>
          <v-btn
            color="primary"
            variant="text"
            :disabled="!saveModelName.trim()"
            :loading="saveModelSaving"
            @click="confirmSaveModel"
          >
            Save
          </v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>
  </v-main>
</template>

<style lang="scss" scoped>
.query-page {
  position: absolute;
  /* v2 positioned this inside .v-main__wrap, below the app bar; v4 has no wrap. */
  inset: var(--v-layout-top, 0) var(--v-layout-right, 0) var(--v-layout-bottom, 0) var(--v-layout-left, 0);
  display: flex;
  flex-direction: column;
  min-height: 0;
  min-width: 0;
}

.query-toolbar {
  flex: 0 0 auto;
  gap: 4px 0;
}

.mode-row {
  gap: 4px 0;
}

.query-body {
  flex: 1 1 auto;
  min-height: 0;
  position: relative;
  overflow: auto;
}

.query-layout {
  display: flex;
  height: 100%;
  min-height: 0;
  gap: 12px;
}

.query-controls {
  flex: 0 0 340px;
  min-width: 0;
  overflow: auto;
  padding: 8px;
  border: 1px solid #333;
  border-radius: 4px;
}

.query-results {
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  border: 1px solid #333;
  border-radius: 4px;
  overflow: hidden;
}

.text-results {
  height: 100%;
  min-height: 0;
}

.text-results-body {
  min-height: 0;
  overflow: hidden;
}

.frame-field {
  max-width: 140px;
}

.overlap-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px 16px;
  justify-items: center;
}

.overlap-option {
  width: 100%;
  max-width: 280px;
}

.text-fields {
  gap: 8px;

  .v-input {
    flex: 1 1 120px;
  }
}
</style>
