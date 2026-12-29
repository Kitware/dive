<script lang="ts">
import {
  computed, defineComponent, PropType, ref, watch,
} from 'vue';
import type { DataTableHeader } from 'vuetify';
import { useScoring } from 'dive-common/use/useScoring';
import { perFrameErrorCounts, ScoringMatch } from 'dive-common/scoring/metrics';
import ScoringLineChart from './charts/ScoringLineChart.vue';
import type { ChartHover, ChartSeries } from './charts/chartTypes';

export interface ErrorFilter {
  status: 'tp' | 'fp' | 'fn' | null;
  gtClass: string | null;
  computedClass: string | null;
}

const STATUS_LABEL: Record<string, string> = { tp: 'Match', fp: 'False positive', fn: 'Missed' };
const STATUS_COLOR: Record<string, string> = { tp: '#4caf50', fp: '#e53935', fn: '#ff9800' };

export default defineComponent({
  name: 'ScoringErrors',
  components: { ScoringLineChart },
  props: {
    filter: {
      type: Object as PropType<ErrorFilter | null>,
      default: null,
    },
  },
  emits: ['open-viewer'],
  setup(props, { emit }) {
    const scoring = useScoring();

    const status = ref<'all' | 'tp' | 'fp' | 'fn'>('all');
    const klass = ref<string>('');
    const sequence = ref<number>(0);
    const showMatches = ref(false);

    watch(() => props.filter, (f) => {
      if (!f) return;
      status.value = f.status || 'all';
      klass.value = f.gtClass || f.computedClass || '';
    });

    const pairs = computed(() => scoring.result.value?.pairs || []);
    const sequenceItems = computed(() => pairs.value.map((p, i) => ({
      value: i,
      text: scoring.datasetName(p.computed.datasetId),
    })));
    watch(pairs, () => { sequence.value = 0; });

    const matches = computed(() => scoring.matches.value);
    const classes = computed(() => {
      const names = new Set<string>();
      matches.value.forEach((m) => {
        if (m.gtClass) names.add(m.gtClass);
        if (m.computedClass) names.add(m.computedClass);
      });
      return Array.from(names).sort();
    });

    const filtered = computed(() => matches.value.filter((m) => {
      if (status.value !== 'all' && m.status !== status.value) return false;
      if (status.value === 'all' && !showMatches.value && m.status === 'tp') return false;
      if (klass.value && m.gtClass !== klass.value && m.computedClass !== klass.value) return false;
      if (props.filter && props.filter.status === 'tp' && props.filter.gtClass && props.filter.computedClass
        && status.value === 'tp') {
        return m.gtClass === props.filter.gtClass && m.computedClass === props.filter.computedClass;
      }
      return true;
    }));

    const counts = computed(() => {
      const out = { tp: 0, fp: 0, fn: 0 };
      matches.value.forEach((m) => { out[m.status] += 1; });
      return out;
    });

    const frameSeries = computed<ChartSeries[]>(() => {
      const perFrame = perFrameErrorCounts(matches.value.filter((m) => m.sequence === sequence.value
        && (!klass.value || m.gtClass === klass.value || m.computedClass === klass.value)));
      if (!perFrame.length) return [];
      const build = (key: 'tp' | 'fp' | 'fn') => ({
        name: STATUS_LABEL[key],
        color: STATUS_COLOR[key],
        points: perFrame.map((f) => ({ x: f.frame, y: f[key] })),
      });
      const series = [build('fp'), build('fn')];
      if (showMatches.value) series.unshift(build('tp'));
      return series;
    });

    function frameTooltip(h: ChartHover): string[] {
      return [`frame ${h.point.x}`, `${h.series.name}: ${h.point.y}`];
    }

    function datasetFor(m: ScoringMatch) {
      return pairs.value[m.sequence]?.computed.datasetId || '';
    }

    function sequenceName(m: ScoringMatch) {
      const id = datasetFor(m);
      return id ? scoring.datasetName(id) : `#${m.sequence}`;
    }

    function openSource(m: ScoringMatch) {
      const source = pairs.value[m.sequence]?.computed;
      if (source) emit('open-viewer', source);
    }

    const headers = computed<DataTableHeader[]>(() => [
      ...(pairs.value.length > 1 ? [{ title: 'Sequence', key: 'sequence' }] : []),
      { title: 'Frame', key: 'frame', align: 'end' },
      { title: 'Status', key: 'status' },
      { title: 'Computed', key: 'computedId', align: 'end' },
      { title: 'Truth', key: 'gtId', align: 'end' },
      { title: 'Computed class', key: 'computedClass' },
      { title: 'Truth class', key: 'gtClass' },
      { title: 'Conf', key: 'confidence', align: 'end' },
      { title: 'IoU', key: 'iou', align: 'end' },
      {
        title: '', key: 'open', sortable: false, width: 32,
      },
    ]);

    const statusItems = [
      { value: 'all', text: 'Errors only' },
      { value: 'fp', text: 'False positives' },
      { value: 'fn', text: 'Missed' },
      { value: 'tp', text: 'Matches' },
    ];

    return {
      status,
      klass,
      sequence,
      sequenceItems,
      showMatches,
      classes,
      filtered,
      counts,
      frameSeries,
      frameTooltip,
      sequenceName,
      openSource,
      headers,
      statusItems,
      STATUS_LABEL,
      STATUS_COLOR,
    };
  },
});
</script>

<template>
  <div class="px-2 scoring-errors">
    <div
      v-if="counts.fp + counts.fn + counts.tp === 0"
      class="text-body-small text-grey pa-2"
    >
      No per-object matches were stored for this result.
    </div>
    <template v-else>
      <div class="d-flex align-center flex-wrap controls">
        <v-select
          v-model="status"
          :items="statusItems"
          item-title="text"
          density="compact"
          variant="outlined"
          hide-details
          class="status-select"
        />
        <v-select
          v-model="klass"
          :items="[{ value: '', text: 'All classes' }, ...classes.map((c) => ({ value: c, text: c }))]"
          item-title="text"
          density="compact"
          variant="outlined"
          hide-details
          class="class-select"
        />
        <v-select
          v-if="sequenceItems.length > 1"
          v-model="sequence"
          :items="sequenceItems"
          item-title="text"
          density="compact"
          variant="outlined"
          hide-details
          label="Chart sequence"
          class="class-select"
        />
        <v-checkbox
          v-model="showMatches"
          density="compact"
          hide-details
          label="Show matches"
          class="mt-0 ml-2"
        />
        <v-spacer />
        <span class="text-body-small">
          <span :style="{ color: STATUS_COLOR.tp }">{{ counts.tp }} matched</span> ·
          <span :style="{ color: STATUS_COLOR.fp }">{{ counts.fp }} false positives</span> ·
          <span :style="{ color: STATUS_COLOR.fn }">{{ counts.fn }} missed</span>
        </span>
      </div>
      <div class="chart-col">
        <ScoringLineChart
          :series="frameSeries"
          x-label="Frame"
          y-label="Objects"
          :tooltip="frameTooltip"
          :x-format="(v) => String(Math.round(v))"
          :y-format="(v) => String(Math.round(v))"
          integer-y
          :height="150"
          step
        />
      </div>
      <v-data-table
        :headers="headers"
        :items="filtered"
        density="compact"
        :items-per-page="10"
        :items-per-page-options="[10, 25, 100]"
        class="error-table"
      >
        <template #[`item.sequence`]="{ item }">
          {{ sequenceName(item) }}
        </template>
        <template #[`item.status`]="{ item }">
          <span :style="{ color: STATUS_COLOR[item.status] }">{{ STATUS_LABEL[item.status] }}</span>
        </template>
        <template #[`item.computedId`]="{ item }">
          {{ item.computedId === null ? '—' : item.computedId }}
        </template>
        <template #[`item.gtId`]="{ item }">
          {{ item.gtId === null ? '—' : item.gtId }}
        </template>
        <template #[`item.confidence`]="{ item }">
          {{ item.status === 'fn' ? '—' : item.confidence.toFixed(3) }}
        </template>
        <template #[`item.iou`]="{ item }">
          {{ item.status === 'tp' ? item.iou.toFixed(3) : '—' }}
        </template>
        <template #[`item.open`]="{ item }">
          <v-tooltip location="bottom">
            <template #activator="{ props }">
              <v-btn
                icon
                size="x-small"
                v-bind="props"
                @click="openSource(item)"
              >
                <v-icon size="small">
                  mdi-open-in-new
                </v-icon>
              </v-btn>
            </template>
            <span>Open this sequence in the viewer</span>
          </v-tooltip>
        </template>
      </v-data-table>
    </template>
  </div>
</template>

<style lang="scss" scoped>
.controls {
  gap: 8px;
}

.status-select,
.class-select {
  max-width: 200px;
}

.chart-col {
  max-width: 720px;
}

.error-table :deep(td),
.error-table :deep(th) {
  font-size: 12px !important;
  height: 24px !important;
}
</style>
