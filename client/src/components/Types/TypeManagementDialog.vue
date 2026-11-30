<script lang="ts">
import { computed, defineComponent, ref } from 'vue';
import { compileHierarchy } from 'dive-common/typeHierarchy';
import { useReadOnlyMode, useTrackFilters, useTrackStyleManager } from '../../provides';
import { buildTypeListModel } from './typeListHierarchy';
import TypeEditor from './TypeEditor.vue';

export default defineComponent({
  name: 'TypeManagementDialog',
  components: { TypeEditor },
  props: {
    initialQuery: { type: String, default: '' },
  },
  setup(props) {
    const filters = useTrackFilters();
    const styles = useTrackStyleManager();
    const readOnly = useReadOnlyMode();
    const query = ref(props.initialQuery);
    const collapsed = ref(new Set<string>());
    const searching = computed(() => !!query.value);
    const parentTypes = computed(() => new Set(Object.values(filters.typeHierarchy.value ?? {})));
    function toggleBranch(type: string) {
      if (searching.value) return;
      const next = new Set(collapsed.value);
      if (next.has(type)) next.delete(type);
      else next.add(type);
      collapsed.value = next;
    }
    function expandAll() { collapsed.value = new Set(); }
    function collapseAll() {
      if (!searching.value) collapsed.value = new Set(parentTypes.value);
    }
    const editing = ref<string | null>(null);
    const selected = ref<string[]>([]);
    const deleting = ref<string[] | null>(null);
    const singleType = computed(() => (deleting.value?.length === 1 ? deleting.value[0] : null));
    const deleteEmptyParents = ref(false);
    const deleteEmptyChildren = ref(false);
    const hasParent = computed(() => (
      singleType.value !== null && !!filters.typeHierarchy.value?.[singleType.value]
    ));
    const hasChildren = computed(() => (
      singleType.value !== null && parentTypes.value.has(singleType.value)
    ));
    const disposition = ref<'unknown' | 'delete' | 'unused' | null>(null);
    const error = ref('');
    const usage = computed(() => filters.typeTrackIds());
    const knownTypes = computed(() => new Set([...filters.allTypes.value, ...usage.value.keys()]));
    const selectedTypes = computed(() => selected.value.filter((type) => knownTypes.value.has(type)));
    const model = computed(() => buildTypeListModel({
      hierarchyIndex: filters.hierarchyIndex.value ?? compileHierarchy({}),
      allTypes: [...knownTypes.value],
      usedTypes: [...usage.value.keys()],
      checkedTypes: [],
      counts: new Map(),
      frameCounts: new Map(),
      showEmpty: true,
      query: query.value ?? '',
      filterTypesByFrame: false,
      sort: 'a-z',
      collapsed: collapsed.value,
    }));
    function directCount(type: string) {
      return usage.value.get(type)?.size ?? 0;
    }
    const rows = computed(() => {
      const colorFor = styles.typeStyling.value.color;
      return model.value.rows.map((row) => {
        const ids = new Set<number>();
        (model.value.subtree.get(row.type) ?? [row.type]).forEach((type) => {
          usage.value.get(type)?.forEach((id) => ids.add(id));
        });
        return {
          ...row,
          color: colorFor(row.type),
          direct: directCount(row.type),
          total: ids.size,
        };
      });
    });
    const matchingRows = computed(() => {
      const matches = new Set(model.value.actionableTypes);
      return rows.value.map((row) => row.type).filter((type) => matches.has(type));
    });
    function selectMatches() {
      selected.value = [...new Set([...selectedTypes.value, ...matchingRows.value])];
    }
    const deleteCount = computed(() => {
      const ids = new Set<number>();
      deleting.value?.forEach((type) => usage.value.get(type)?.forEach((id) => ids.add(id)));
      return ids.size;
    });
    const unused = computed(() => deleting.value?.filter((type) => !usage.value.has(type)) ?? []);
    const canConfirm = computed(() => {
      if (readOnly.value || !deleting.value?.length) return false;
      if (disposition.value === 'unused') return unused.value.length > 0;
      if (deleteCount.value === 0) return true;
      return disposition.value === 'delete' || (disposition.value === 'unknown' && !deleting.value.includes('unknown'));
    });
    const childMessage = computed(() => {
      const type = singleType.value;
      const hierarchy = filters.typeHierarchy.value ?? {};
      if (type === null || !Object.values(hierarchy).includes(type)) return '';
      return hierarchy[type]
        ? `Children will move under "${hierarchy[type]}". Their types and tracks will be kept.`
        : 'Children will become top-level types. Their types and tracks will be kept.';
    });
    function requestDelete(types: string | string[]) {
      if (readOnly.value) return;
      const names = typeof types === 'string' ? [types] : [...types];
      if (!names.length) return;
      deleting.value = names;
      disposition.value = null;
      deleteEmptyParents.value = false;
      deleteEmptyChildren.value = false;
      error.value = '';
    }
    function confirmDelete() {
      if (!canConfirm.value || !deleting.value) return;
      const names = disposition.value === 'unused' ? unused.value : deleting.value;
      const action = disposition.value ?? 'unused';
      const removed = singleType.value !== null
        ? filters.deleteTypeWithTracks(singleType.value, action, deleteEmptyParents.value, deleteEmptyChildren.value)
        : filters.deleteTypesWithTracks(names, action);
      if (!removed) {
        error.value = 'Some types could not be removed. Review their remaining tracks and try again.';
        return;
      }
      if (editing.value !== null && names.includes(editing.value)) editing.value = null;
      selected.value = selectedTypes.value.filter((type) => !names.includes(type));
      deleting.value = null;
    }
    return {
      filters,
      styles,
      readOnly,
      query,
      searching,
      parentTypes,
      toggleBranch,
      expandAll,
      collapseAll,
      deleteEmptyParents,
      deleteEmptyChildren,
      hasParent,
      hasChildren,
      editing,
      deleting,
      disposition,
      error,
      rows,
      deleteCount,
      selected,
      selectedTypes,
      singleType,
      matchingRows,
      selectMatches,
      unused,
      canConfirm,
      directCount,
      childMessage,
      requestDelete,
      confirmDelete,
    };
  },
});
</script>

<template>
  <v-card>
    <v-card-title>
      Manage Types
      <v-spacer />
      <v-btn icon aria-label="Close type manager" @click="$emit('close')">
        <v-icon>mdi-close</v-icon>
      </v-btn>
    </v-card-title>
    <v-card-text>
      <p>
        Edit a type to rename it or change its parent. Clear its parent to move it to the top level.
        Changes are applied immediately and saved with the dataset.
      </p>
      <p class="text-caption">
        Counts include all tracks across cameras, regardless of visibility or confidence filters.
        Direct counts match the stored type; branch counts include descendants, counting each track once.
      </p>
      <v-text-field v-model="query" label="Search types" prepend-inner-icon="mdi-magnify" clearable />
      <div class="d-flex align-center flex-wrap mb-2">
        <v-btn small text :disabled="readOnly || !matchingRows.length" @click="selectMatches">
          {{ searching ? 'Select search results' : 'Select listed types' }}
        </v-btn>
        <v-btn small text :disabled="!selectedTypes.length" @click="selected = []">
          Clear selection
        </v-btn>
        <v-spacer />
        <v-btn small outlined color="error" :disabled="readOnly || !selectedTypes.length" @click="requestDelete(selectedTypes)">
          Delete selected types ({{ selectedTypes.length }})
        </v-btn>
      </div>
      <div v-if="parentTypes.size" class="d-flex align-center mb-2">
        <v-btn small text @click="expandAll">
          Expand All
        </v-btn>
        <v-btn small text :disabled="searching" @click="collapseAll">
          Collapse All
        </v-btn>
        <span v-if="searching" class="text-caption ml-2">
          Matching branches expand while searching.
        </span>
      </div>
      <v-simple-table fixed-header height="450">
        <thead>
          <tr>
            <th>Select</th>
            <th>Type / hierarchy</th>
            <th class="text-right">
              Direct tracks
            </th>
            <th class="text-right">
              Branch tracks
            </th>
            <th class="text-right">
              Actions
            </th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="row in rows" :key="row.type">
            <td>
              <input
                v-model="selected"
                type="checkbox"
                :value="row.type"
                :aria-label="`Select ${row.type} for deletion`"
                :disabled="readOnly"
              >
            </td>
            <td :style="{ paddingLeft: `${16 + row.depth * 20}px` }">
              <div class="d-flex align-center type-row-label">
                <v-btn
                  v-if="row.hasChildren"
                  icon
                  small
                  :disabled="searching"
                  :aria-label="`${row.expanded ? 'Collapse' : 'Expand'} ${row.type}`"
                  :aria-expanded="String(row.expanded)"
                  @click="toggleBranch(row.type)"
                >
                  <v-icon small>
                    {{ row.expanded ? 'mdi-chevron-down' : 'mdi-chevron-right' }}
                  </v-icon>
                </v-btn>
                <span v-else class="tree-leaf-spacer" aria-hidden="true" />
                <div
                  class="type-color-swatch mx-2"
                  :style="{ backgroundColor: row.color }"
                  :title="`Annotation color for ${row.type}`"
                  role="img"
                  :aria-label="`Annotation color for ${row.type}`"
                />
                {{ row.type }}
              </div>
            </td>
            <td class="text-right">
              {{ row.direct }}
            </td>
            <td class="text-right">
              {{ row.total }}
            </td>
            <td class="text-right text-no-wrap">
              <v-btn
                icon
                :disabled="readOnly"
                :aria-label="`Edit ${row.type}`"
                :title="`Edit ${row.type} or change parent`"
                @click="editing = row.type"
              >
                <v-icon small>
                  mdi-pencil
                </v-icon>
              </v-btn>
              <v-btn
                icon
                :disabled="readOnly"
                :aria-label="`Delete ${row.type}`"
                :title="`Delete ${row.type}`"
                @click="requestDelete(row.type)"
              >
                <v-icon small>
                  mdi-delete
                </v-icon>
              </v-btn>
            </td>
          </tr>
          <tr v-if="!rows.length">
            <td colspan="5" class="text-center">
              No types found.
            </td>
          </tr>
        </tbody>
      </v-simple-table>
    </v-card-text>
    <v-card-actions>
      <v-spacer />
      <v-btn text @click="$emit('close')">
        Done
      </v-btn>
    </v-card-actions>
    <v-dialog :value="editing !== null" max-width="550" @input="!$event && (editing = null)">
      <TypeEditor
        v-if="editing !== null"
        :selected-type="editing"
        :filter-controls="filters"
        :style-manager="styles"
        @close="editing = null"
      />
    </v-dialog>
    <v-dialog :value="deleting !== null" max-width="600" @input="!$event && (deleting = null)">
      <v-card>
        <v-card-title>
          {{ singleType !== null ? `Delete type “${singleType}”?` : `Delete ${deleting ? deleting.length : 0} selected types?` }}
        </v-card-title>
        <v-card-text>
          <template v-if="deleting && deleting.length > 1">
            <ul class="mb-3 deletion-list">
              <li v-for="type in deleting" :key="type">
                {{ type }} ({{ directCount(type) }} direct tracks)
              </li>
            </ul>
            <p>Unselected child types move to their nearest surviving parent or to the top level.</p>
          </template>
          <p v-if="childMessage">
            {{ childMessage }}
          </p>
          <v-checkbox
            v-if="hasParent"
            v-model="deleteEmptyParents"
            label="Delete empty parents too"
            hint="Also remove ancestors left with no child types or directly assigned tracks. Parents still in use are kept."
            persistent-hint
            class="mb-4"
          />
          <v-checkbox
            v-if="hasChildren"
            v-model="deleteEmptyChildren"
            label="Delete empty children too"
            hint="Also remove descendant types left with no child types or directly assigned tracks. Descendants still in use are kept."
            persistent-hint
            class="mb-4"
          />
          <template v-if="deleteCount">
            <p>
              {{ deleteCount }} track(s) use {{ singleType !== null ? 'this type' : 'these types' }} across all cameras, including hidden tracks.
              Choose what to do with them.
            </p>
            <v-radio-group v-model="disposition">
              <v-radio
                v-if="unused.length"
                :label="`Delete only the ${unused.length} unused selected types`"
                value="unused"
              />
              <v-radio
                v-if="deleting && !deleting.includes('unknown')"
                label="Transfer selected labels to unknown and keep tracks and their other labels"
                value="unknown"
              />
              <v-radio
                label="Delete these entire tracks from every camera, including their annotations"
                value="delete"
                color="error"
              />
            </v-radio-group>
            <p v-if="deleting && deleting.includes('unknown')">
              To transfer labels to unknown, remove unknown from your selection.
            </p>
          </template>
          <p v-else>
            No tracks use {{ singleType !== null ? 'this type' : 'these types' }} directly.
          </p>
          <v-alert v-if="error" type="error" dense>
            {{ error }}
          </v-alert>
        </v-card-text>
        <v-card-actions>
          <v-spacer />
          <v-btn text @click="deleting = null">
            Cancel
          </v-btn>
          <v-btn color="error" :disabled="!canConfirm" @click="confirmDelete">
            <template v-if="disposition === 'unused'">
              Delete unused types
            </template>
            <template v-else-if="disposition === 'delete' && deleteCount">
              Delete types and tracks
            </template>
            <template v-else>
              {{ singleType !== null ? 'Delete type' : 'Delete types' }}
            </template>
          </v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>
  </v-card>
</template>

<style lang="scss" scoped>
.deletion-list {
  max-height: 12rem;
  overflow-y: auto;
}

.tree-leaf-spacer {
  display: inline-block;
  width: 36px;
  flex-shrink: 0;
}

.type-color-swatch {
  width: 14px;
  height: 14px;
  flex-shrink: 0;
  border-radius: 3px;
  border: 1px solid rgba(255, 255, 255, 0.35);
}

.type-row-label {
  min-height: 36px;
}
</style>
