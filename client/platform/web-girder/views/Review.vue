<script lang="ts">
import { computed, defineComponent } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useGirderRest } from 'platform/web-girder/plugins/girder';
import ReviewPage from 'dive-common/components/Review/ReviewPage.vue';
import { onSavedInAnotherTab } from 'platform/web-girder/annotationSaves';
import { reviewViewerLocation, ViewerFocus } from 'dive-common/review/viewerNavigation';

export default defineComponent({
  name: 'Review',
  components: { ReviewPage },
  setup() {
    const girderRest = useGirderRest();
    const owner = girderRest.user?._id || '';
    const retainSession = computed(() => !!owner && girderRest.user?._id === owner);
    const route = useRoute();
    const router = useRouter();

    const initialDatasetIds = computed(() => {
      const raw = route.query.datasetIds;
      const joined = Array.isArray(raw) ? raw.join(',') : raw;
      return typeof joined === 'string' ? joined.split(',').filter((id) => id) : [];
    });

    const fallbackDatasetId = computed(() => (typeof route.query.fromDataset === 'string' ? route.query.fromDataset : ''));

    function openViewer(datasetId: string, focus: ViewerFocus, newTab = false) {
      const location = reviewViewerLocation(datasetId, focus);
      if (newTab) window.open(router.resolve(location).href, '_blank', 'noopener');
      else router.push(location);
    }

    return {
      initialDatasetIds, fallbackDatasetId, openViewer, onSavedInAnotherTab, owner, retainSession,
    };
  },
});
</script>

<template>
  <ReviewPage
    :initial-dataset-ids="initialDatasetIds"
    :fallback-dataset-id="fallbackDatasetId"
    :session-owner="owner"
    :retain-session="retainSession"
    viewer-tabs
    :watch-other-saves="onSavedInAnotherTab"
    @open-viewer="openViewer"
  />
</template>
