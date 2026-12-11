<script lang="ts">
import {
  computed, defineComponent, onMounted, ref, watch,
} from 'vue';
import {
  useCameraStore,
  useSelectedCamera,
  useSelectedTrackId,
  useTime,
} from 'vue-media-annotator/provides';
import type { VideoSearchIndexInfo } from 'dive-common/apispec';
import { isNavigationFailure, useRouter } from 'vue-router';
import { videoSearchListIndexes } from 'platform/desktop/frontend/api';
import { runningJobs } from 'platform/desktop/frontend/store/jobs';
import { useVideoSearch } from 'platform/desktop/frontend/useVideoSearch';
import { QueryDocs } from 'dive-common/docsLinks';
import DocsHelpButton from './DocsHelpButton.vue';
import { holdQueryLaunch, takeQueryLaunch, QueryLaunch } from '../queryLaunch';

type Box = [number, number, number, number];

/** Frames sampled along a track; each costs one descriptor pass. */
const TRACK_QUERY_FRAMES = 6;

export default defineComponent({
  name: 'VideoSearchContext',
  description: 'Image Query',
  components: { DocsHelpButton },
  setup() {
    const search = useVideoSearch();
    const router = useRouter();
    const launching = ref(false);
    const { frame } = useTime();
    const selectedTrackId = useSelectedTrackId();
    const selectedCamera = useSelectedCamera();
    const cameraStore = useCameraStore();

    const indexes = ref<VideoSearchIndexInfo[]>([]);
    const indexChoices = computed(() => [
      { title: 'All indexed sequences', value: '' },
      ...indexes.value.map((index) => ({ title: index.name, value: index.streamName })),
    ]);
    const buildLocation = computed(() => ({
      name: 'query', query: { datasetIds: search?.datasetId || '', view: 'datasets' },
    }));
    async function refreshIndexes() {
      if (!search) return;
      await search.refreshStatus();
      try {
        indexes.value = search.state.status?.datasetCount ? await videoSearchListIndexes() : [];
        if (search.state.selectedStream && !indexes.value.some((index) => index.streamName === search.state.selectedStream)) {
          search.selectIndex(null);
        }
      } catch (err) { search.state.error = (err as Error).message; }
    }
    const state = computed(() => search?.state ?? null);

    /** Any completed index build can add a new choice to the shared database. */
    watch(runningJobs, (current, previous) => {
      if (!search) return;
      const finished = previous.some((item) => (
        /search index/i.test(item.job.title)
        && !current.some((c) => c.job.key === item.job.key)
      ));
      if (finished) {
        refreshIndexes();
      }
    });

    // Note there is deliberately no unmount cleanup: the session stays open
    // because re-opening (postgres + descriptor load) is expensive and the
    // panel may just be toggled. The session closes with the app or when
    // another dataset's index opens.
    onMounted(() => {
      if (search) {
        refreshIndexes();
      }
    });

    /** The selected track's bounding box on the current frame, if any. */
    const selectedTrackBox = computed(() => {
      if (!search || selectedTrackId.value === null) return null;
      try {
        const track = cameraStore.getTrack(selectedTrackId.value, selectedCamera.value);
        const [real] = track.getFeature(frame.value);
        if (real && real.bounds) {
          return real.bounds as [number, number, number, number];
        }
      } catch {
        return null;
      }
      return null;
    });

    async function queryFromSelectedTrack() {
      if (!search || !selectedTrackBox.value) return;
      launching.value = true;
      try {
        const box = [...selectedTrackBox.value] as [number, number, number, number];
        const imagePath = await search.exemplarImageForFrame(frame.value);
        await launchQuery({ imagePath, box, streamName: search.state.selectedStream });
      } catch (err) { search.state.error = (err as Error).message; } finally { launching.value = false; }
    }

    /** Frames of the selected track that have a box, sampled evenly along it. */
    const selectedTrackFrames = computed((): { frame: number; box: Box }[] => {
      if (!search || selectedTrackId.value === null) return [];
      let track;
      try {
        track = cameraStore.getTrack(selectedTrackId.value, selectedCamera.value);
      } catch {
        return [];
      }
      const boxed = track.featureIndex.flatMap((f) => {
        const [real] = track.getFeature(f);
        return real?.bounds ? [{ frame: f, box: [...real.bounds] as Box }] : [];
      });
      if (boxed.length <= TRACK_QUERY_FRAMES) return boxed;
      const step = (boxed.length - 1) / (TRACK_QUERY_FRAMES - 1);
      return Array.from({ length: TRACK_QUERY_FRAMES }, (_, i) => boxed[Math.round(i * step)]);
    });

    async function queryFromWholeTrack() {
      const trackFrames = selectedTrackFrames.value;
      const shownFrame = frame.value;
      if (!search || trackFrames.length < 2) return;
      launching.value = true;
      try {
        const exemplars = await Promise.all(trackFrames.map(
          async ({ frame: f, box }) => ({ imagePath: await search.exemplarImageForFrame(f), box }),
        ));
        const shown = exemplars.find((_, i) => trackFrames[i].frame === shownFrame)
          ?? exemplars[0];
        await launchQuery({
          imagePath: shown.imagePath,
          box: shown.box,
          exemplars,
          streamName: search.state.selectedStream,
        });
      } catch (err) { search.state.error = (err as Error).message; } finally { launching.value = false; }
    }

    async function queryFromImageFile(warmStart = false) {
      if (!search) return;
      let modelPath: string | undefined;
      if (warmStart) {
        const modelRet = await window.diveDesktop.showOpenDialog({
          properties: ['openFile'],
          filters: [
            { name: 'SVM Models', extensions: ['svm'] },
            { name: 'All Files', extensions: ['*'] },
          ],
        });
        if (modelRet.canceled || !modelRet.filePaths?.length) return;
        [modelPath] = modelRet.filePaths;
      }
      const ret = await window.diveDesktop.showOpenDialog({
        properties: ['openFile'],
        filters: [
          { name: 'Images', extensions: ['jpg', 'jpeg', 'png', 'bmp', 'tif', 'tiff'] },
          { name: 'All Files', extensions: ['*'] },
        ],
      });
      if (ret.canceled || !ret.filePaths?.length) return;
      await launchQuery({ imagePath: ret.filePaths[0], modelPath, streamName: search.state.selectedStream });
    }

    async function launchQuery(launch: QueryLaunch) {
      launching.value = true;
      const key = holdQueryLaunch(launch);
      try {
        await router.push({ name: 'query', query: { launch: key } });
      } catch (err) {
        takeQueryLaunch(key);
        if (search && !isNavigationFailure(err)) search.state.error = (err as Error).message;
      } finally { launching.value = false; }
    }

    return {
      QueryDocs,
      search,
      state,
      indexes,
      indexChoices,
      buildLocation,
      selectedTrackBox,
      launching,
      queryFromSelectedTrack,
      selectedTrackFrames,
      queryFromWholeTrack,
      queryFromImageFile,

    };
  },
});
</script>

<template>
  <div class="video-search-context pa-2">
    <div v-if="!search || !state">
      <v-alert type="info" density="compact" variant="tonal">
        Video search is unavailable for this dataset.
      </v-alert>
    </div>
    <div v-else-if="state.installed === false">
      <v-alert type="warning" density="compact" variant="tonal">
        This VIAME install does not include the video search components
        (query pipeline and database tools).
      </v-alert>
    </div>
    <div v-else>
      <div class="d-flex align-center mb-2">
        <div class="text-title-small">
          Search Index
        </div>
        <v-spacer />
        <DocsHelpButton
          :href="QueryDocs.annotationViewer"
          title="How to search from an annotation (user guide)"
        />
      </div>
      <v-select
        v-if="indexes.length"
        :model-value="state.selectedStream || ''"
        :items="indexChoices"
        :disabled="!!state.busy"
        density="compact"
        variant="outlined"
        hide-details
        label="Index to search"
        class="mb-2"
        @update:model-value="search.selectIndex($event || null)"
      />
      <div v-else class="text-body-small mb-2">
        No search index is available yet.
      </div>
      <v-btn size="small" variant="text" color="primary" :to="buildLocation" class="mb-3">
        {{ indexes.length ? 'Build a new index' : 'Create index' }}
      </v-btn>
      <v-divider class="mb-2" />

      <!-- Query formulation -->
      <div class="text-title-small mb-1">
        Query
      </div>
      <div class="mb-3">
        <v-btn
          size="large"
          block
          class="query-launch-button mb-3"
          color="primary"
          :disabled="!indexes.length || selectedTrackBox === null || !!state.busy || launching"
          @click="queryFromSelectedTrack"
        >
          Search from<br>selected annotation
        </v-btn>
        <v-btn
          size="large"
          block
          class="query-launch-button mb-3"
          color="primary"
          :disabled="!indexes.length || selectedTrackFrames.length < 2 || !!state.busy || launching"
          @click="queryFromWholeTrack"
        >
          Search from<br>selected track
        </v-btn>
        <v-btn
          size="large"
          block
          class="query-launch-button mb-3"
          :disabled="!indexes.length || !!state.busy || launching"
          @click="queryFromImageFile(false)"
        >
          Search from<br>image file...
        </v-btn>
        <v-btn
          size="large"
          block
          class="query-launch-button mb-3"
          :disabled="!indexes.length || !!state.busy || launching"
          @click="queryFromImageFile(true)"
        >
          Search with<br>saved model (.svm)...
        </v-btn>
      </div>

      <v-progress-linear
        v-if="state.busy"
        indeterminate
        class="mb-2"
      />
      <div v-if="state.busy" class="text-body-small mb-2">
        {{ state.busy }}
      </div>
      <v-alert
        v-if="state.error"
        type="error"
        density="compact"
        variant="tonal"
        class="text-body-small"
      >
        {{ state.error }}
      </v-alert>
    </div>
  </div>
</template>

<style scoped>
.query-launch-button {
  min-height: 64px;
  height: auto !important;
  padding: 12px 8px !important;
  font-size: 12.5px;
  letter-spacing: 0.02em;
}
.query-launch-button :deep(.v-btn__content) {
  display: block;
  text-align: center;
  white-space: normal;
  line-height: 1.4;
}
</style>
