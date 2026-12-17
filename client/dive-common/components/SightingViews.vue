<script lang="ts">
import { computed, defineComponent, PropType } from 'vue';
import {
  useCameraStore, useHandler, usePendingSaveCount, useSelectedCamera, useTime,
  useTrackStyleManager,
} from 'vue-media-annotator/provides';
import type Track from 'vue-media-annotator/track';
import {
  getSuppressedTrackIds, hasSuppressionAttribute,
} from 'vue-media-annotator/use/suppression';
import { clientSettings } from 'dive-common/store/settings';
import { collectSightingMembers, sightingIdOf } from 'dive-common/sightings';

/**
 * The other views of the selected detection's sighting: the same animal in
 * other frames and cameras (detections sharing its `sighting_id`). Each row
 * names the camera and frame, the type and confidence that view got, and
 * whether it is the view that is counted; clicking a row goes there. Renders
 * nothing for a detection without a sighting or with no other view.
 */
export default defineComponent({
  name: 'SightingViews',
  props: {
    track: {
      type: Object as PropType<Track>,
      required: true,
    },
  },
  setup(props) {
    const cameraStore = useCameraStore();
    const selectedCamera = useSelectedCamera();
    const pendingSaveCount = usePendingSaveCount();
    const { frame: frameRef } = useTime();
    const typeStylingRef = useTrackStyleManager().typeStyling;
    const { selectCamera, seekFrame, trackSelect } = useHandler();

    const sightingId = computed(() => {
      // Attribute edits bump the pending counter; read it so the list follows them.
      // eslint-disable-next-line @typescript-eslint/no-unused-expressions
      pendingSaveCount.value;
      const { track } = props;
      return sightingIdOf(
        track,
        track.getFeature(frameRef.value)[0] ?? track.getFeature(track.begin)[0],
      );
    });

    const multiCam = computed(() => cameraStore.camMap.value.size > 1);

    const views = computed(() => {
      const id = sightingId.value;
      if (id === null) return [];
      const revision = pendingSaveCount.value;
      const { suppressionType, suppressionThreshold } = clientSettings.typeSettings;
      const cameras = Array.from(cameraStore.camMap.value.entries()).map(
        ([camera, { trackStore }]) => [
          camera, Array.from(trackStore.annotationMap.values()) as Track[],
        ] as const,
      );
      return collectSightingMembers(cameras, id).map((member) => {
        const store = cameraStore.camMap.value.get(member.camera)?.trackStore;
        const track = store?.getPossible(member.trackId);
        const suppressed = !!store && !!track && !!suppressionType && (
          getSuppressedTrackIds(store, member.frame, suppressionType, suppressionThreshold, { revision })
            .has(member.trackId)
          || hasSuppressionAttribute(track, member.frame, suppressionType)
        );
        return {
          ...member,
          key: `${member.camera}#${member.trackId}@${member.frame}`,
          counted: !suppressed,
          current: member.camera === selectedCamera.value
            && member.trackId === props.track.id && member.frame === frameRef.value,
          color: typeStylingRef.value.color(member.type),
        };
      });
    });

    const countedViews = computed(() => views.value.filter((view) => view.counted).length);
    const typesDisagree = computed(() => new Set(views.value.map((view) => view.type)).size > 1);

    function goTo(view: { camera: string; trackId: number; frame: number }) {
      if (view.camera !== selectedCamera.value) selectCamera(view.camera, false);
      seekFrame(view.frame);
      trackSelect(view.trackId, false);
    }

    return {
      sightingId, views, multiCam, countedViews, typesDisagree, goTo,
    };
  },
});
</script>

<template>
  <v-card
    v-if="sightingId !== null && views.length > 1"
    data-testid="sighting-views"
    border
    flat
    class="sighting-views"
  >
    <div class="sighting-header d-flex align-center px-2">
      <span>Sighting {{ sightingId }} · {{ views.length }} views</span>
      <v-spacer />
      <v-icon
        v-if="typesDisagree"
        size="small"
        color="warning"
        title="The views of this animal have different types"
      >
        mdi-alert
      </v-icon>
      <v-icon
        v-if="countedViews !== 1"
        size="small"
        color="error"
        class="ml-1"
        :title="countedViews === 0 ? 'No view of this animal is counted' : `${countedViews} views of this animal are counted`"
      >
        mdi-counter
      </v-icon>
    </div>
    <div
      v-for="view in views"
      :key="view.key"
      :data-testid="'sighting-view-' + view.key"
      class="sighting-row d-flex align-center px-2"
      :class="{ 'sighting-current': view.current, 'sighting-uncounted': !view.counted }"
      :title="view.counted ? 'Counted here. Click to go to this view.' : 'Not counted here (suppressed). Click to go to this view.'"
      @click="goTo(view)"
    >
      <span
        class="sighting-swatch mr-2"
        :style="{ backgroundColor: view.color }"
      />
      <span class="sighting-where text-no-wrap mr-2">
        <template v-if="multiCam">{{ view.camera }} · </template>frame {{ view.frame }}
      </span>
      <span class="sighting-type flex-grow-1">{{ view.type }} {{ view.confidence.toFixed(2) }}</span>
      <span
        v-if="view.offset !== null"
        class="text-grey mr-1"
        title="Pixels between this detection and the earlier one it was matched to"
      >{{ Math.round(view.offset) }} px</span>
      <v-icon
        size="x-small"
        :color="view.counted ? 'success' : 'grey'"
      >
        {{ view.counted ? 'mdi-check-circle' : 'mdi-eye-off' }}
      </v-icon>
    </div>
  </v-card>
</template>

<style scoped lang="scss">
.sighting-views {
  font-size: 0.75rem;
}

.sighting-header {
  font-weight: bold;
  min-height: 24px;
  border-bottom: 1px solid #444;
}

.sighting-row {
  min-height: 22px;
  cursor: pointer;

  &:hover {
    background: #333;
  }

  &.sighting-current {
    background: #2a3a4a;
  }

  &.sighting-uncounted .sighting-type {
    opacity: 0.6;
  }
}

.sighting-swatch {
  flex: 0 0 auto;
  width: 8px;
  height: 8px;
  border-radius: 2px;
}

.sighting-type {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
