import { mount, VueWrapper } from '@vue/test-utils';
import { defineComponent, h, ref } from 'vue';

import girderRest from 'platform/web-girder/plugins/girder';
import notificationBus from 'platform/web-girder/plugins/notifications';
import {
  fetchJobLogTail, lastLogLines, LogTailLines, OtherUserStaleLogMs, StaleLogMs, tailStart, useJobLog,
} from './useJobLog';

type LogState = ReturnType<typeof useJobLog>;

function mountLog(): { wrapper: VueWrapper; state: LogState } {
  let state!: LogState;
  const wrapper = mount(defineComponent({
    setup() {
      state = useJobLog(ref('job1'));
      return {};
    },
    render: () => h('div'),
  }));
  return { wrapper, state };
}

function serverJob(status: number, log: string[]) {
  return {
    data: {
      _id: 'job1', status, title: 'Train', updated: '2026-12-01T00:00:00Z', log,
    },
  };
}

const flush = () => new Promise((resolve) => { setTimeout(resolve, 0); });

describe('tailStart', () => {
  it('returns the start of the last N lines', () => {
    const text = 'a\nb\nc\nd\n';
    expect(text.slice(tailStart(text, 2))).toBe('c\nd\n');
  });

  it('returns 0 when the text is shorter than N lines', () => {
    expect(tailStart('a\nb', 5)).toBe(0);
  });

  it('counts a final line without a newline', () => {
    expect('a\nb\nc'.slice(tailStart('a\nb\nc', 1))).toBe('c');
  });
});

describe('lastLogLines', () => {
  it('keeps the last non-blank lines', () => {
    expect(lastLogLines('a\n\nb  \n   \nc\n', 2)).toEqual(['b', 'c']);
  });

  it('cuts very long lines', () => {
    const [line] = lastLogLines('x'.repeat(1000), 1);
    expect(line.length).toBe(301);
    expect(line.endsWith('…')).toBe(true);
  });
});

describe('fetchJobLogTail', () => {
  it('returns the end of the job log', async () => {
    const get = vi.spyOn(girderRest, 'get').mockResolvedValue({
      data: { _id: 'j1', status: 4, log: ['step 1\nstep 2\n', 'RuntimeError: no calibration\n'] },
    } as never);
    expect(await fetchJobLogTail('j1', 2)).toEqual(['step 2', 'RuntimeError: no calibration']);
    expect(get).toHaveBeenCalledWith('job/j1');
  });

  it('returns nothing when the job cannot be read', async () => {
    vi.spyOn(girderRest, 'get').mockRejectedValue(new Error('offline'));
    expect(await fetchJobLogTail('j1')).toEqual([]);
  });
});

describe('useJobLog', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('loads the job and appends live log events', async () => {
    vi.spyOn(girderRest, 'get').mockResolvedValue(serverJob(2, ['one\n', 'two\n']) as never);
    const { wrapper, state } = mountLog();
    await flush();
    expect(state.log.value).toBe('one\ntwo\n');
    expect(state.job.value).not.toHaveProperty('log');
    expect(state.running.value).toBe(true);

    notificationBus.emit('message:job_log', { data: { _id: 'job1', text: 'three\n', overwrite: false } });
    notificationBus.emit('message:job_log', { data: { _id: 'other', text: 'nope\n', overwrite: false } });
    expect(state.log.value).toBe('one\ntwo\nthree\n');
    wrapper.unmount();
  });

  it('applies live progress notifications for this job only', async () => {
    vi.spyOn(girderRest, 'get').mockResolvedValue(serverJob(2, []) as never);
    const { wrapper, state } = mountLog();
    await flush();
    notificationBus.emit('message:progress', {
      data: {
        total: 10, current: 4, message: 'Frames', resource: { _id: 'job1' },
      },
    });
    notificationBus.emit('message:progress', {
      data: { total: 99, current: 1, resource: { _id: 'other' } },
    });
    expect(state.job.value?.progress).toEqual({ total: 10, current: 4, message: 'Frames' });
    wrapper.unmount();
  });

  it('re-fetches the full log when the job finishes', async () => {
    const get = vi.spyOn(girderRest, 'get')
      .mockResolvedValueOnce(serverJob(2, ['start\n']) as never)
      .mockResolvedValueOnce(serverJob(3, ['start\n', 'missed\n', 'done\n']) as never);
    const { wrapper, state } = mountLog();
    await flush();
    notificationBus.emit('message:job_status', { data: { _id: 'job1', status: 3 } });
    await flush();
    expect(get).toHaveBeenCalledTimes(2);
    expect(state.log.value).toBe('start\nmissed\ndone\n');
    expect(state.running.value).toBe(false);
    wrapper.unmount();
  });

  it('polls a running job whose log has gone quiet', async () => {
    vi.useFakeTimers();
    const get = vi.spyOn(girderRest, 'get').mockResolvedValue(serverJob(2, ['x\n']) as never);
    const { wrapper } = mountLog();
    await vi.advanceTimersByTimeAsync(0);
    expect(get).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(StaleLogMs + 10_000);
    expect(get.mock.calls.length).toBeGreaterThan(1);
    wrapper.unmount();
  });

  it('recovers after the initial snapshot fails temporarily', async () => {
    vi.useFakeTimers();
    vi.spyOn(girderRest, 'get').mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(serverJob(2, ['recovered']) as never);
    const { wrapper, state } = mountLog();
    await vi.advanceTimersByTimeAsync(6_000);
    expect(state.log.value).toBe('recovered');
    wrapper.unmount();
  });

  it('backs off between retries while the snapshot keeps failing', async () => {
    vi.useFakeTimers();
    const get = vi.spyOn(girderRest, 'get').mockRejectedValue(new Error('offline'));
    const { wrapper } = mountLog();
    await vi.advanceTimersByTimeAsync(36_000);
    expect(get).toHaveBeenCalledTimes(4);
    wrapper.unmount();
  });

  it('stops polling a running job after a permanent error', async () => {
    vi.useFakeTimers();
    const get = vi.spyOn(girderRest, 'get')
      .mockResolvedValueOnce(serverJob(2, ['x\n']) as never)
      .mockRejectedValue(Object.assign(new Error('gone'), { response: { status: 404 } }));
    const { wrapper, state } = mountLog();
    await vi.advanceTimersByTimeAsync(StaleLogMs * 4);
    expect(get).toHaveBeenCalledTimes(2);
    await state.refresh();
    expect(get).toHaveBeenCalledTimes(3);
    wrapper.unmount();
  });

  it('does not poll a finished job', async () => {
    vi.useFakeTimers();
    const get = vi.spyOn(girderRest, 'get').mockResolvedValue(serverJob(3, ['x\n']) as never);
    const { wrapper } = mountLog();
    await vi.advanceTimersByTimeAsync(StaleLogMs * 3);
    expect(get).toHaveBeenCalledTimes(1);
    wrapper.unmount();
  });

  it('keeps log events that arrive during a fetch without duplicating them', async () => {
    let finishFetch!: (value: unknown) => void;
    vi.spyOn(girderRest, 'get')
      .mockResolvedValueOnce(serverJob(2, ['one\n']) as never)
      .mockReturnValueOnce(new Promise((resolve) => { finishFetch = resolve; }) as never);
    const { wrapper, state } = mountLog();
    await flush();
    const pending = state.refresh();
    notificationBus.emit('message:job_log', { data: { _id: 'job1', text: 'two\n', overwrite: false } });
    notificationBus.emit('message:job_log', { data: { _id: 'job1', text: 'three\n', overwrite: false } });
    finishFetch(serverJob(2, ['one\n', 'two\n']));
    await pending;
    expect(state.log.value).toBe('one\ntwo\nthree\n');
    wrapper.unmount();
  });

  it.each([false, true])('preserves a repeated append or overwrite during refresh (%s)', async (overwrite) => {
    const get = vi.spyOn(girderRest, 'get').mockResolvedValue(serverJob(2, ['repeat', 'old']) as never);
    const { wrapper, state } = mountLog();
    await flush();
    const pending = state.refresh();
    notificationBus.emit('message:job_log', { data: { _id: 'job1', text: 'repeat', overwrite } });
    await pending;
    expect(state.log.value).toBe(overwrite ? 'repeat' : 'repeatoldrepeat');
    notificationBus.emit('start');
    expect(get).toHaveBeenCalledTimes(3);
    wrapper.unmount();
  });

  it("polls another user's running job sooner, since its log events are not delivered", async () => {
    vi.useFakeTimers();
    const job = serverJob(2, ['x\n']);
    (job.data as Record<string, unknown>).userId = 'someone-else';
    const get = vi.spyOn(girderRest, 'get').mockResolvedValue(job as never);
    const { wrapper } = mountLog();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(OtherUserStaleLogMs + 6_000);
    expect(get.mock.calls.length).toBeGreaterThan(1);
    wrapper.unmount();
  });

  it('shows only the tail of a long log until asked for all of it', async () => {
    const lines = Array.from({ length: LogTailLines + 10 }, (_, i) => `line${i}\n`);
    vi.spyOn(girderRest, 'get').mockResolvedValue(serverJob(3, lines) as never);
    const { wrapper, state } = mountLog();
    await flush();
    expect(state.visibleLog.value.startsWith('line10\n')).toBe(true);
    expect(state.hiddenChars.value).toBeGreaterThan(0);
    state.showFullLog.value = true;
    expect(state.visibleLog.value.startsWith('line0\n')).toBe(true);
    wrapper.unmount();
  });

  it('keeps the start of the tail in place while it is held', async () => {
    const lines = Array.from({ length: LogTailLines + 10 }, (_, i) => `line${i}\n`);
    vi.spyOn(girderRest, 'get').mockResolvedValue(serverJob(2, lines) as never);
    const { wrapper, state } = mountLog();
    await flush();
    state.holdTail.value = true;
    await flush();
    notificationBus.emit('message:job_log', { data: { _id: 'job1', text: 'more\n', overwrite: false } });
    expect(state.visibleLog.value.startsWith('line10\n')).toBe(true);
    expect(state.visibleLog.value.endsWith('more\n')).toBe(true);
    state.holdTail.value = false;
    await flush();
    expect(state.visibleLog.value.startsWith('line11\n')).toBe(true);
    notificationBus.emit('message:job_log', { data: { _id: 'job1', text: 'short\n', overwrite: true } });
    state.holdTail.value = true;
    await flush();
    expect(state.visibleLog.value).toBe('short\n');
    wrapper.unmount();
  });

  it('stops listening once unmounted', async () => {
    vi.spyOn(girderRest, 'get').mockResolvedValue(serverJob(2, []) as never);
    const { wrapper, state } = mountLog();
    await flush();
    wrapper.unmount();
    notificationBus.emit('message:job_log', { data: { _id: 'job1', text: 'late\n', overwrite: false } });
    expect(state.log.value).toBe('');
  });
});
