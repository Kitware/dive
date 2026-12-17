import { ref, computed } from 'vue';
import { Settings } from 'platform/desktop/constants';
import { cloneDeep } from 'lodash';
import * as semver from 'semver';
import { invoke as ipcInvoke, send as ipcSend } from 'platform/desktop/frontend/ipc';

const SettingsKey = 'desktop.settings';
const VersionKey = 'desktop.currentVersion';

const settings = ref(null as Settings | null);
/** True when the configured VIAME install path validates (setup script + binary). */
const viamePathValid = ref(false);
/** Installed VIAME version, or null when VIAME is missing or its version is unknown. */
const viameVersion = ref(null as string | null);
const currentVersion = window.diveDesktop.getAppVersionSync();
const knownVersion = ref(window.localStorage.getItem(VersionKey));

/**
 * upgradedVersion indicates that the currently launched instance
 * is an upgrade since the last time the user acknowledged an instnace of dive.
 */
const upgradedVersion = computed(() => {
  const known = knownVersion.value;
  if (known === null) {
    // all versions are greater than null
    return currentVersion;
  }
  if (known && semver.gt(currentVersion, known)) {
    return currentVersion;
  }
  return null;
});

/**
 * downgradedVersion indicates that the currently launched instance
 * is a downgrade of a previously acknowledged instance of dive.
 */
const downgradedVersion = computed(() => {
  const known = knownVersion.value;
  if (known && semver.lt(currentVersion, known)) {
    return currentVersion;
  }
  return null;
});

function getDefaultSettings(): Promise<Settings> {
  return ipcInvoke<Settings>('default-settings');
}

function validateSettings(s: Settings | null): Promise<string | boolean> {
  if (s === null) {
    return Promise.resolve(false);
  }
  return ipcInvoke<string | boolean>('validate-settings', s);
}

let refreshRequest = 0;

/**
 * Re-validate the VIAME install and look up its version.
 * Overlapping calls are possible (startup check + a Settings save), so only
 * the most recent call writes its results.
 * Returns the validation result for the current settings.
 */
async function refreshViamePathValid(): Promise<string | boolean> {
  refreshRequest += 1;
  const request = refreshRequest;
  const s = settings.value;
  const validation = await validateSettings(s);
  const valid = validation === true;
  const version = valid && s
    ? await ipcInvoke<string | null>('desktop:get-viame-version', s)
    : null;
  if (request === refreshRequest) {
    viamePathValid.value = valid;
    viameVersion.value = version;
  }
  return validation;
}

// Type Guard https://www.typescriptlang.org/docs/handbook/advanced-types.html
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function isSettings(s: any): s is Settings {
  if (!s.version || typeof s.version !== 'number') {
    return false;
  }
  if (!s.viamePath || typeof s.viamePath !== 'string') {
    return false;
  }
  return true;
}

// Settings initialization involves a handoff between renderer and background.
// This function should be called at application startup.
async function init() {
  // Client asks for default settings and external force overrides from background
  let settingsValue = await getDefaultSettings();
  try {
    // Client applies user-configured settings from localstorage
    const settingsStr = window.localStorage.getItem(SettingsKey) || '{}';
    const maybeSettings = JSON.parse(settingsStr);
    // Remove any previously saved overrides so environment variables apply
    delete maybeSettings.overrides;

    if (isSettings(maybeSettings)) {
      settingsValue = {
        // Populate from defaults to include any missing properties
        ...settingsValue,
        // Overwrite with explicitly persisted settings
        ...maybeSettings,
      };
    }
  } catch {
    // pass
  }
  // Client applies external force overrides
  if (settingsValue.overrides.viamePath !== undefined) {
    settingsValue.viamePath = settingsValue.overrides.viamePath;
  }
  if (settingsValue.overrides.readonlyMode !== undefined) {
    settingsValue.readonlyMode = settingsValue.overrides.readonlyMode;
  }
  settings.value = settingsValue;
  ipcSend('update-settings', settings.value);
  await refreshViamePathValid();
  return settings.value;
}

/** Save settings and return the VIAME validation result for them. */
async function updateSettings(s: Settings): Promise<string | boolean> {
  window.localStorage.setItem(SettingsKey, JSON.stringify(s));
  settings.value = cloneDeep(s);
  ipcSend('update-settings', settings.value);
  return refreshViamePathValid();
}

async function acknowledgeVersion() {
  window.localStorage.setItem(VersionKey, currentVersion);
  knownVersion.value = currentVersion;
}

// Will be initialized on first import
const initializedSettings = init();

export {
  settings,
  viamePathValid,
  viameVersion,
  currentVersion,
  initializedSettings,
  upgradedVersion,
  downgradedVersion,
  knownVersion,
  acknowledgeVersion,
  updateSettings,
  validateSettings,
};
