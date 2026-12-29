<script lang="ts">
import {
  defineComponent, onBeforeMount, ref, computed, watch,
} from 'vue';

import { useRequest } from 'dive-common/use';
import { NvidiaSmiReply } from 'platform/desktop/constants';
import { windowsDataPathWarning } from 'platform/desktop/pathLength';
import { cloneDeep, isEqual } from 'lodash';
import { autoDiscover } from '../store/dataset';
import { settings, updateSettings, validateSettings } from '../store/settings';
import { nvidiaSmi } from '../api';

import BrowserLink from './BrowserLink.vue';
import NavigationBar from './NavigationBar.vue';

export default defineComponent({
  components: {
    BrowserLink,
    NavigationBar,
  },
  setup() {
    const { arch, platform } = window.diveDesktop.runtime;
    const version = window.diveDesktop.runtime.versions.node;
    const gitHash = window.diveDesktop.runtime.env.VUE_APP_GIT_HASH;
    const appversion = window.diveDesktop.getAppVersionSync();

    // local copy of the global settings
    const localSettings = ref(cloneDeep(settings.value));

    // null values indicate initialization has not completed
    const smi = ref(null as NvidiaSmiReply | null);
    const settingsAreValid = ref(false as boolean | string);
    const viameOverride = computed(() => settings.value?.overrides?.viamePath);
    const readonlyMode = computed(() => settings.value?.readonlyMode);
    const pendingChanges = computed(() => isEqual(localSettings.value, settings.value));
    const dataPathLengthWarning = computed(() => (
      windowsDataPathWarning(localSettings.value?.dataPath ?? '', platform)
    ));
    const autoDiscoverState = useRequest();
    const doAutodiscover = () => autoDiscoverState.request(autoDiscover);

    onBeforeMount(async () => {
      settingsAreValid.value = await validateSettings(localSettings.value);
      smi.value = await nvidiaSmi();
    });

    // save() gets the validation result from updateSettings, so skip re-validating here.
    let saving = false;
    watch([settings], async () => {
      localSettings.value = cloneDeep(settings.value);
      if (saving) return;
      settingsAreValid.value = await validateSettings(localSettings.value);
    });

    async function openPath(name: 'viamePath' | 'dataPath') {
      const defaultPath = localSettings.value?.[name];
      const result = await window.diveDesktop.showOpenDialog({
        properties: ['openDirectory'],
        defaultPath,
      });
      if (localSettings.value === null) {
        throw new Error('Local settings not yet initialized.');
      }
      if (!result.canceled && defaultPath !== undefined) {
        [localSettings.value[name]] = result.filePaths;
      }
    }
    async function save() {
      if (localSettings.value !== null) {
        settingsAreValid.value = false;
        saving = true;
        try {
          settingsAreValid.value = await updateSettings(localSettings.value);
        } finally {
          saving = false;
        }
      }
    }

    return {
      appversion,
      arch,
      autoDiscoverState,
      gitHash,
      platform,
      settings,
      localSettings,
      settingsAreValid,
      smi,
      version,
      viameOverride,
      readonlyMode,
      pendingChanges,
      dataPathLengthWarning,
      doAutodiscover,
      openPath,
      save,
    };
  },
});
</script>

<template>
  <v-main>
    <navigation-bar />
    <v-container>
      <v-card
        v-if="localSettings"
        data-testid="desktop-settings-card"
      >
        <v-card-title>Folder Settings</v-card-title>

        <v-card-text>
          <v-row>
            <v-col
              cols="9"
              data-testid="desktop-settings-viame-path"
            >
              <v-text-field
                v-model="localSettings.viamePath"
                label="VIAME Install Base Path"
                hint="download from https://viametoolkit.com"
                density="compact"
                variant="outlined"
                :disabled="!!viameOverride"
                persistent-hint
              />
            </v-col>

            <v-col cols="3">
              <v-btn
                block
                color="primary"
                :disabled="!!viameOverride"
                @click="openPath('viamePath')"
              >
                Choose
                <v-icon class="ml-2">
                  mdi-folder-open
                </v-icon>
              </v-btn>
            </v-col>
          </v-row>

          <v-row>
            <v-col
              cols="9"
              data-testid="desktop-settings-data-path"
            >
              <v-text-field
                v-model="localSettings.dataPath"
                label="Project Data Storage Path"
                hint="project annotation and metadata goes here."
                density="compact"
                variant="outlined"
                persistent-hint
              />
            </v-col>

            <v-col class="my-0">
              <v-btn
                block
                color="primary"
                @click="openPath('dataPath')"
              >
                Choose
                <v-icon class="ml-2">
                  mdi-folder-open
                </v-icon>
              </v-btn>
            </v-col>
          </v-row>

          <v-alert
            v-if="dataPathLengthWarning"
            density="compact"
            variant="tonal"
            type="warning"
            class="mb-4"
            data-testid="desktop-settings-datapath-length-alert"
          >
            {{ dataPathLengthWarning }}
          </v-alert>

          <v-row>
            <v-col data-testid="desktop-settings-readonly-switch">
              <v-switch
                v-model="localSettings.readonlyMode"
                :disabled="!settingsAreValid"
                color="primary"
                :label="'Read only mode'"
                hide-details
                class="my-0"
              />
            </v-col>
          </v-row>

          <v-row>
            <v-col>
              <v-switch
                v-model="localSettings.nativeVideoPlayback"
                color="primary"
                label="Native video playback (experimental)"
                hide-details
                class="my-0"
              />
              <div class="text-body-small text-grey mt-1">
                When enabled, videos that would otherwise need transcoding are played by
                extracting frames on demand instead. This saves disk space and makes them
                available right away, but playback is slower and the dataset depends on the
                original video staying in place. Videos the app can already play are not
                affected. Best for frame-by-frame annotation work.
              </div>
            </v-col>
          </v-row>
        </v-card-text>

        <v-card-text>
          <v-btn
            color="primary"
            :disabled="pendingChanges || !settingsAreValid"
            data-testid="desktop-settings-save-btn"
            @click="save"
          >
            <v-icon class="mr-2">
              mdi-content-save
            </v-icon>
            Save
          </v-btn>
        </v-card-text>

        <v-card-title>Platform support</v-card-title>
        <v-card-subtitle>
          Not all checks must pass in order to use this application.
          Warnings are intended to help with debugging.
        </v-card-subtitle>

        <v-alert
          v-if="!!viameOverride"
          density="compact"
          variant="tonal"
          class="mx-4"
          :type="'info'"
        >
          VIAME install path environment variable detected, locking changes
        </v-alert>

        <v-alert
          density="compact"
          variant="tonal"
          :type="smi === null ? 'info' : smi.exitCode === 0 ? 'success' : 'warning'"
          class="mx-4"
          data-testid="desktop-settings-gpu-alert"
        >
          <span v-if="smi === null">
            Checking GPU compatibility:
            <v-progress-linear
              indeterminate
              color="yellow-darken-2"
            />
          </span>
          <span v-else-if="smi.exitCode === 0">
            You are using a supported GPU configuration
          </span>
          <span v-else>
            Could not determine your GPU compatibility: {{ smi.error }}
          </span>
        </v-alert>

        <v-alert
          density="compact"
          variant="tonal"
          class="mx-4"
          data-testid="desktop-settings-viame-alert"
          :type="settingsAreValid
            === false ? 'info' : settingsAreValid === true ? 'success' : 'warning'"
        >
          <span v-if="settingsAreValid === false">
            Checking for VIAME
            <v-progress-linear
              indeterminate
              color="yellow-darken-2"
            />
          </span>
          <span v-else-if="settingsAreValid === true">
            VIAME initialization succeeded
          </span>
          <span v-else>
            Could not initialize VIAME: {{ settingsAreValid }}
          </span>
        </v-alert>

        <v-alert
          v-if="readonlyMode"
          density="compact"
          variant="tonal"
          class="mx-4"
          :type="'warning'"
        >
          Read only mode is on
        </v-alert>

        <v-card-title>Synchronize Recents</v-card-title>
        <v-card-subtitle v-if="settings">
          Scan project directory (<b><u>{{ settings.dataPath }}</u></b>) to rediscover
          datasets and update Recents. Missing or invalid project folders are removed from
          Recents; existing access times are preserved. Useful if you've manually deleted or
          moved dataset folders. DIVE Desktop stores annotation files, metadata, and possibly
          trancoded copies of your source media here.
          <browser-link
            display="inline"
            href="https://kitware.github.io/dive/Dive-Desktop"
          >
            Check the docs for more info about the Project Data Storage Path.
          </browser-link>
        </v-card-subtitle>
        <v-btn
          variant="outlined"
          class="mx-4"
          data-testid="desktop-settings-sync-btn"
          :disabled="autoDiscoverState.loading.value"
          @click="doAutodiscover"
        >
          <v-icon
            v-if="autoDiscoverState.loading.value || autoDiscoverState.count.value === 0"
            class="pr-2"
            :class="{ 'mdi-spin': autoDiscoverState.loading.value }"
          >
            mdi-autorenew
          </v-icon>
          <v-icon
            v-else-if="autoDiscoverState.count.value > 0"
            color="success"
            class="pr-2"
          >
            mdi-check-circle
          </v-icon>
          Sync library with Project Data
        </v-btn>

        <v-card-text>
          <div>
            Application Version:
            <browser-link
              href="https://github.com/Kitware/dive/releases"
              display="inline"
            >
              {{ appversion }}
            </browser-link>
          </div>
          <div>
            Build Commit:
            <browser-link
              :href="`https://github.com/Kitware/dive/commit/${gitHash}`"
              display="inline"
            >
              {{ gitHash }}
            </browser-link>
          </div>
          <div>Architecture: {{ arch }}</div>
          <div>Platform: {{ platform }}</div>
          <div>Node Version: {{ version }}</div>
          <template v-if="smi !== null && smi.output !== null">
            <div>
              NVIDIA Driver Version:
              {{ smi.output.nvidia_smi_log.driver_version._text }}
            </div>
            <div>
              CUDA Version:
              {{ smi.output.nvidia_smi_log.cuda_version._text }}
            </div>
            <div>
              Detected GPUs:
              {{ smi.output.nvidia_smi_log.attached_gpus._text }}
            </div>
          </template>
        </v-card-text>
      </v-card>
      <div
        class="d-flex flex-row justify-end"
        data-testid="desktop-settings-links"
      >
        <browser-link
          href="https://github.com/Kitware/dive/issues/new?labels=bug&template=bug-report.md&title=%5BBUG%5D"
          class="ma-2"
        >
          🐛 Report a bug
        </browser-link>
        <browser-link
          href="https://github.com/Kitware/dive/issues/new?labels=enhancement&template=feature-request.md&title=%5BFEATURE%5D"
          class="ma-2"
        >
          🚧 Feature Request
        </browser-link>
      </div>
    </v-container>
  </v-main>
</template>
