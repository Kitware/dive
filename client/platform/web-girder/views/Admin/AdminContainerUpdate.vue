<script lang="ts">
import {
  computed, defineComponent, onBeforeUnmount, onMounted, ref, watch,
} from 'vue';
import { isAxiosError } from 'axios';
import moment from 'moment';
import {
  cancelContainerUpdate,
  checkContainerUpdates,
  ContainerUpdateChecks,
  ContainerUpdateStatus,
  ContainerVersion,
  getContainerUpdate,
  startContainerUpdate,
} from 'platform/web-girder/api/configuration.service';
import { versionUpdate } from './containerUpdateChecks';

/** While an update is pending its progress is followed closely; otherwise only the job list changes. */
const PendingPollMs = 5_000;
const IdlePollMs = 30_000;

/** Statuses a proxy answers with while the Girder container behind it is being replaced. */
const RestartStatuses = [404, 502, 503, 504];

export default defineComponent({
  name: 'AdminContainerUpdate',
  emits: {
    /** Whether an update is waiting or running. */
    pending: (value: boolean) => typeof value === 'boolean',
  },
  setup(_, { emit }) {
    const status = ref<ContainerUpdateStatus | null>(null);
    const error = ref('');
    const restarting = ref(false);
    const sending = ref(false);
    const confirming = ref(false);
    /** An update ended while this page was open, so the page may be older than the server. */
    const finishedHere = ref(false);
    /** Whether newer images exist. Null while that is being looked up. */
    const checks = ref<ContainerUpdateChecks | null>(null);
    const checkError = ref('');
    let timer: number | undefined;
    let unmounted = false;

    const phase = computed(() => status.value?.phase ?? 'idle');
    const pending = computed(() => phase.value !== 'idle');
    const runningJobs = computed(() => status.value?.runningJobs ?? []);
    const queuedJobs = computed(() => status.value?.queuedJobs ?? 0);
    const result = computed(() => (pending.value ? null : status.value?.lastResult ?? null));

    function describeError(err: unknown): string {
      if (isAxiosError(err)) {
        return err.response?.data?.message || err.message;
      }
      return String(err);
    }

    function setStatus(value: ContainerUpdateStatus) {
      if (pending.value && value.phase === 'idle') {
        finishedHere.value = true;
      }
      status.value = value;
      error.value = '';
      restarting.value = false;
    }

    async function refresh() {
      try {
        setStatus((await getContainerUpdate()).data);
      } catch (err) {
        const code = isAxiosError(err) ? err.response?.status : undefined;
        // The update replaces the server that answers these requests
        if (phase.value === 'updating' && isAxiosError(err) && (!code || RestartStatuses.includes(code))) {
          restarting.value = true;
        } else {
          error.value = describeError(err);
        }
      }
    }

    /** Separate from the status, because the registry takes seconds to answer. */
    async function check() {
      checks.value = null;
      checkError.value = '';
      try {
        checks.value = (await checkContainerUpdates()).data;
      } catch (err) {
        checkError.value = describeError(err);
      }
    }

    async function poll() {
      window.clearTimeout(timer);
      await refresh();
      if (!unmounted) {
        window.clearTimeout(timer);
        timer = window.setTimeout(poll, pending.value ? PendingPollMs : IdlePollMs);
      }
    }

    async function send(request: () => Promise<{ data: ContainerUpdateStatus }>) {
      sending.value = true;
      confirming.value = false;
      try {
        setStatus((await request()).data);
        finishedHere.value = false;
        window.clearTimeout(timer);
        timer = window.setTimeout(poll, PendingPollMs);
      } catch (err) {
        error.value = describeError(err);
      } finally {
        sending.value = false;
      }
    }

    const start = (force: boolean) => send(() => startContainerUpdate(force));
    const cancel = () => send(cancelContainerUpdate);

    /** Ask first when jobs are running, going by the current jobs rather than the last poll. */
    async function requestUpdate() {
      sending.value = true;
      await refresh();
      sending.value = false;
      if (error.value || pending.value) {
        return;
      }
      if (runningJobs.value.length) {
        confirming.value = true;
      } else {
        await start(false);
      }
    }

    const shortHash = (version: ContainerVersion) => version.hash.replace('sha256:', '').slice(0, 12);
    /** Null while not known yet. */
    function updateOf(version: ContainerVersion) {
      if (checkError.value) {
        return { state: 'unknown', reason: checkError.value };
      }
      return checks.value && versionUpdate(version, checks.value);
    }
    const formatDate = (date: string) => moment(date).format('MMM D, YYYY h:mm a');
    const reload = () => window.location.reload();

    watch(pending, (value) => emit('pending', value));
    // The status is known: look for newer images, and again once an update has ended
    watch(() => !!status.value && !status.value.problem && !pending.value, (ready) => {
      if (ready) {
        check();
      }
    });
    // What the open dialog asks about no longer applies
    watch(phase, () => { confirming.value = false; });
    watch(() => runningJobs.value.length === 0, (none) => {
      if (none) {
        confirming.value = false;
      }
    });
    onMounted(poll);
    onBeforeUnmount(() => {
      unmounted = true;
      window.clearTimeout(timer);
    });

    return {
      status,
      error,
      restarting,
      sending,
      confirming,
      finishedHere,
      phase,
      pending,
      runningJobs,
      queuedJobs,
      result,
      start,
      cancel,
      requestUpdate,
      shortHash,
      updateOf,
      formatDate,
      reload,
    };
  },
});
</script>

<template>
  <v-card data-testid="girder-admin-container-update">
    <v-card-title> Update </v-card-title>
    <v-card-text>
      <p class="mb-4">
        Pulls the latest images from the Docker repository and restarts the
        containers that have a newer one. If jobs are running, the update can
        wait for them. The server stops for a short time while it restarts.
      </p>

      <v-progress-linear
        v-if="!status && !error"
        indeterminate
        class="mb-4"
      />
      <v-table
        v-if="status && status.versions.length"
        density="compact"
        class="mb-4"
        data-testid="container-versions"
      >
        <thead>
          <tr>
            <th>Container</th>
            <th>Image</th>
            <th>Hash</th>
            <th>Built</th>
            <th v-if="!pending && !status.problem">
              Update
            </th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="version in status.versions"
            :key="`${version.service}-${version.hash}`"
          >
            <td :title="version.containers.join(', ')">
              {{ version.service }}
            </td>
            <td>{{ version.image }}</td>
            <td :title="version.hash">
              <code>{{ shortHash(version) }}</code>
            </td>
            <td>
              <template v-if="version.built">
                {{ formatDate(version.built) }}
              </template>
              <template v-else-if="version.local">
                Built on this server
              </template>
              <template v-else>
                Unknown
              </template>
            </td>
            <td v-if="!pending && !status.problem">
              <span
                v-if="!updateOf(version)"
                class="text-medium-emphasis"
              >
                Checking…
              </span>
              <v-chip
                v-else-if="updateOf(version)?.state === 'available'"
                color="info"
                size="small"
              >
                Update available
              </v-chip>
              <template v-else-if="updateOf(version)?.state === 'current'">
                Up to date
              </template>
              <span
                v-else
                class="text-medium-emphasis"
                :title="updateOf(version)?.reason"
              >
                Could not check
              </span>
            </td>
          </tr>
        </tbody>
      </v-table>

      <v-alert
        v-if="status && status.problem && !pending"
        type="warning"
        class="mb-4"
        title="Updates are not available"
        :text="status.problem"
      />

      <v-alert
        v-if="phase === 'waiting'"
        type="info"
        class="mb-4"
        data-testid="container-update-waiting"
        :title="runningJobs.length
          ? `Update queued: waiting for ${runningJobs.length} running job${runningJobs.length === 1 ? '' : 's'}`
          : 'Update queued: waiting for the workers to stop taking jobs'"
      >
        <ul
          v-if="runningJobs.length"
          class="ml-4 my-2"
        >
          <li
            v-for="job in runningJobs"
            :key="job.id"
          >
            {{ job.title }}
          </li>
        </ul>
        <p>
          Requested by {{ status?.requestedBy }}. New pipeline and training jobs
          are disabled until the update has finished.
          <template v-if="queuedJobs">
            {{ queuedJobs }} queued job{{ queuedJobs === 1 ? '' : 's' }} will run
            after it.
          </template>
        </p>
      </v-alert>

      <v-alert
        v-if="phase === 'updating'"
        type="info"
        class="mb-4"
        data-testid="container-update-updating"
        :title="restarting ? 'Updating: the server is restarting' : 'Updating: pulling images and restarting containers'"
      >
        <v-progress-linear
          indeterminate
          class="my-2"
        />
        <p>
          This can take a while when the GPU worker has a new image. You can leave
          this page; the update continues.
        </p>
      </v-alert>

      <v-alert
        v-if="result"
        :type="result.status === 'failed' ? 'error' : 'success'"
        class="mb-4"
        data-testid="container-update-result"
        :title="{
          updated: 'Update finished',
          current: 'Already up to date',
          failed: result.updated.length ? 'Update finished with problems' : 'Update failed',
        }[result.status]"
      >
        <p v-if="result.updated.length">
          Updated: {{ result.updated.join(', ') }}
        </p>
        <ul
          v-if="result.errors.length"
          class="ml-4 my-2"
        >
          <li
            v-for="message in result.errors"
            :key="message"
            style="overflow-wrap: anywhere"
          >
            {{ message }}
          </li>
        </ul>
        <p>{{ formatDate(result.finishedAt) }}</p>
        <v-btn
          v-if="finishedHere && result.updated.length"
          class="mt-2"
          variant="outlined"
          @click="reload"
        >
          Reload page
        </v-btn>
      </v-alert>

      <v-alert
        v-if="error"
        type="error"
        data-testid="container-update-error"
        :text="error"
      />
    </v-card-text>
    <v-card-actions v-if="status">
      <v-spacer />
      <v-btn
        v-if="phase === 'updating'"
        :loading="sending"
        title="Lets jobs run again if the update does not finish. Containers may still be replaced."
        @click="cancel"
      >
        Stop following
      </v-btn>
      <template v-if="phase === 'waiting'">
        <v-btn
          :loading="sending"
          @click="cancel"
        >
          Cancel Update
        </v-btn>
        <v-btn
          color="warning"
          :loading="sending"
          @click="runningJobs.length ? confirming = true : start(true)"
        >
          Update Now
        </v-btn>
      </template>
      <v-btn
        v-if="!pending && !status.problem"
        color="primary"
        :loading="sending"
        data-testid="container-update-button"
        @click="requestUpdate"
      >
        Update
      </v-btn>
    </v-card-actions>

    <v-dialog
      v-model="confirming"
      max-width="600"
    >
      <v-card data-testid="container-update-confirm">
        <v-card-title>
          {{ runningJobs.length }} job{{ runningJobs.length === 1 ? ' is' : 's are' }} running
        </v-card-title>
        <v-card-text>
          <ul class="ml-4 mb-4">
            <li
              v-for="job in runningJobs"
              :key="job.id"
            >
              {{ job.title }}
            </li>
          </ul>
          <p
            v-if="!pending"
            class="mb-2"
          >
            <b>Wait for jobs</b> disables new jobs and updates when the running
            ones have finished. Queued jobs run after the update.
          </p>
          <p>
            <b>Update now</b> interrupts running jobs whose worker has a new
            image. They start over from the beginning after the update.
          </p>
        </v-card-text>
        <v-card-actions>
          <v-btn @click="confirming = false">
            Close
          </v-btn>
          <v-spacer />
          <v-btn
            color="warning"
            @click="start(true)"
          >
            Update Now
          </v-btn>
          <v-btn
            v-if="!pending"
            color="primary"
            @click="start(false)"
          >
            Wait for Jobs
          </v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>
  </v-card>
</template>
