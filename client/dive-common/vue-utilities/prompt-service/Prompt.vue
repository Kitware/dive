<script lang="ts">
import {
  ref, Ref, watch, nextTick, defineComponent,
} from 'vue';

export default defineComponent({
  name: 'Prompt',
  props: {},
  setup() {
    const show = ref(false);
    const title = ref('');
    const text: Ref<string | string[]> = ref('');
    const positiveButton = ref('Confirm');
    const negativeButton = ref('Cancel');
    const selected = ref('positive');
    const confirm = ref(false);

    /**
     * Placeholder resolver function.  Wrapped in object so that
     * its reference isn't changed on reassign.
     */
    const functions = {
      resolve(val: boolean) {
        return val;
      },
    };

    const positive: Ref<HTMLFormElement | null> = ref(null);
    const negative: Ref<HTMLFormElement | null> = ref(null);

    async function clickPositive() {
      show.value = false;
      functions.resolve(true);
    }

    async function clickNegative() {
      show.value = false;
      functions.resolve(false);
    }

    async function select() {
      if (selected.value === 'positive') {
        clickPositive();
      } else {
        clickNegative();
      }
    }

    async function focusPositive() {
      if (positive.value) {
        // the ref is the VBtn component; focus its root <button>
        positive.value.$el.focus();
        selected.value = 'positive';
      }
    }

    async function focusNegative() {
      if (negative.value) {
        // the ref is the VBtn component; focus its root <button>
        negative.value.$el.focus();
        selected.value = 'negative';
      }
    }

    watch(show, async (value) => {
      if (!value) {
        functions.resolve(false);
      } else if (positive.value) {
        selected.value = 'positive';
        // Needs to mount and then dialog transition, single tick doesn't work
        await nextTick();
        await nextTick();
        // the ref is the VBtn component; focus its root <button>
        positive.value.$el.focus();
      }
    });

    return {
      show,
      title,
      text,
      positiveButton,
      negativeButton,
      selected,
      confirm,
      functions,
      clickPositive,
      clickNegative,
      select,
      positive,
      negative,
      focusPositive,
      focusNegative,
    };
  },
});
</script>

<template>
  <v-dialog
    v-model="show"
    max-width="560"
    :z-index="1000"
    scrim="#212121"
    :opacity="0.46"
  >
    <v-card class="prompt-card">
      <!-- Vuetify's v-card-title is nowrap + ellipsis; text-wrap lets long titles
        (e.g. pipeline names) wrap, and word-break: normal keeps words whole. -->
      <v-card-title
        v-if="title"
        v-mousetrap="[
          { bind: 'left', handler: () => focusNegative(), disable: !show },
          { bind: 'right', handler: () => focusPositive(), disable: !show },
          { bind: 'enter', handler: () => select(), disable: !show },
        ]"
        class="text-title-large text-wrap"
        style="word-break: normal;"
      >
        {{ title }}
      </v-card-title>
      <v-card-text v-if="Array.isArray(text)">
        <div
          v-for="(item, key) in text"
          :key="key"
          :class="{ 'prompt-blank-line': !item }"
        >
          {{ item }}
        </div>
      </v-card-text>
      <v-card-text v-else>
        {{ text }}
      </v-card-text>
      <v-card-actions>
        <v-spacer />
        <v-btn
          v-if="confirm && negativeButton && negativeButton.length"
          ref="negative"
          variant="text"
          @click="clickNegative"
        >
          {{ negativeButton }}
        </v-btn>
        <v-btn
          ref="positive"
          color="primary"
          variant="text"
          @click="clickPositive"
        >
          {{ positiveButton }}
        </v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>
</template>

<style scoped>
.prompt-blank-line {
  height: 1em;
}

/* Vuetify 2 dialog card spacing and text style (v4 uses 8px/16px title padding,
  16px full-opacity text and 16px top padding on the text). */
.prompt-card > .v-card-title {
  padding: 16px 24px 10px;
}

.prompt-card > .v-card-text {
  padding: 0 24px 20px;
  font-size: 0.875rem;
  line-height: 1.375rem;
  letter-spacing: 0.0071428571em;
  color: rgba(var(--v-theme-on-surface), var(--v-medium-emphasis-opacity));
}

.prompt-card > .v-card-text:first-child {
  padding-top: 20px;
}

.prompt-card > .v-card-actions {
  padding: 8px 16px;
}
</style>
