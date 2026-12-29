<script lang="ts">
import { computed, defineComponent, PropType } from 'vue';
import { useReview } from 'dive-common/use/useReview';
import { sequenceTimeline, SequenceTracks } from 'dive-common/review/statistics';
import ScoringLineChart from 'dive-common/components/Scoring/charts/ScoringLineChart.vue';
import type { ChartHover, ChartSeries } from 'dive-common/components/Scoring/charts/chartTypes';

/** Tracks visible over one dataset, per type; mounted (and computed) only while its row is open. */
export default defineComponent({
  name: 'ReviewDatasetTimeline',
  components: { ScoringLineChart },
  props: {
    sequence: { type: Object as PropType<SequenceTracks>, required: true },
    types: { type: Array as PropType<string[]>, required: true },
  },
  emits: ['open-frame'],
  setup(props, { emit }) {
    const review = useReview();
    const seconds = computed(() => props.sequence.unit === 's');
    const series = computed<ChartSeries[]>(() => sequenceTimeline(props.sequence, props.types)
      .map((line) => ({ ...line, color: review.colorFor(line.name) })));
    const xDomain = computed((): [number, number] => [0, props.sequence.duration]);
    const xFormat = (value: number) => String(Number(value.toFixed(2)));

    function tooltip({ series: line, point }: ChartHover) {
      const { frame, lastFrame } = point.meta as { frame: number; lastFrame: number };
      const several = lastFrame > frame;
      return [
        line.name,
        `${several ? 'Most tracks at once' : 'Tracks'}: ${point.y}`,
        `${several ? `Frames ${frame}\u2013${lastFrame}` : `Frame ${frame}`}${seconds.value ? ` (${point.x.toFixed(2)} s)` : ''}`,
      ];
    }
    return {
      series,
      xDomain,
      xFormat,
      seconds,
      tooltip,
      openAt: ({ point }: ChartHover) => emit('open-frame', Number(point.meta?.frame ?? 0)),
    };
  },
});
</script>

<template>
  <div class="py-2" data-testid="statistics-timeline">
    <p v-if="!series.length" class="text-grey">
      No matching annotations to plot.
    </p>
    <template v-else>
      <ScoringLineChart
        :series="series"
        :x-label="seconds ? 'Time (s)' : 'Frame'"
        y-label="Tracks visible"
        :x-domain="xDomain"
        :x-format="xFormat"
        :y-format="String"
        :tooltip="tooltip"
        :height="220"
        integer-y
        step
        highlight-hover
        @click="openAt"
      />
      <div v-if="sequence.annotatedExtent" class="text-body-small text-grey">
        The video's length is not known here, so the plot ends at the last annotation.
      </div>
    </template>
  </div>
</template>
