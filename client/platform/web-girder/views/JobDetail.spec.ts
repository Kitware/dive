import { computed, nextTick, ref } from 'vue';
import { enableAutoUnmount, mount } from 'vue-media-annotator/testing/testUtils';

import girderRest from 'platform/web-girder/plugins/girder';
import JobDetail from './JobDetail.vue';

/** The useJobLog state the view reads, driven directly by each test. */
const state = vi.hoisted(() => ({ current: null as null | ReturnType<typeof makeState> }));

function makeState() {
  const job = ref<Record<string, unknown> | null>(null);
  const log = ref('');
  const hiddenChars = ref(0);
  const showFullLog = ref(false);
  const holdTail = ref(false);
  return {
    job,
    log,
    hiddenChars,
    showFullLog,
    holdTail,
    visibleLog: computed(() => log.value.slice(hiddenChars.value)),
    loading: ref(false),
    error: ref<string | null>(null),
    running: computed(() => !!job.value && [0, 1, 2, 824].includes(job.value.status as number)),
    refresh: vi.fn(),
  };
}

vi.mock('platform/web-girder/store/useJobLog', () => ({
  LogTailLines: 5000,
  useJobLog: () => state.current,
}));
enableAutoUnmount(afterEach);

const user = { _id: 'me', admin: false };

function mountJob(job: Record<string, unknown>, log = '', attach = false) {
  state.current = makeState();
  state.current.job.value = {
    _id: 'job1', title: 'Run tracker', updated: new Date().toISOString(), ...job,
  };
  state.current.log.value = log;
  return mount(JobDetail, { props: { jobId: 'job1' }, attachTo: attach ? document.body : undefined });
}

function findButton(wrapper: ReturnType<typeof mount>, text: string) {
  return wrapper.findAll('button').find((button) => button.text().includes(text));
}

beforeEach(() => {
  (girderRest as unknown as { user: unknown }).user = user;
});
afterEach(() => {
  (girderRest as unknown as { user: unknown }).user = null;
  vi.restoreAllMocks();
});

describe('JobDetail cancel', () => {
  it('offers cancel to anyone with write access to the running job', () => {
    expect(findButton(mountJob({ status: 2, userId: 'other', _accessLevel: 1 }), 'Cancel job')).toBeTruthy();
  });

  it('hides cancel with read access only, even for the owner', () => {
    expect(findButton(mountJob({ status: 2, userId: 'me', _accessLevel: 0 }), 'Cancel job')).toBeUndefined();
  });

  it('falls back to owner or admin when the access level is missing', () => {
    expect(findButton(mountJob({ status: 2, userId: 'me' }), 'Cancel job')).toBeTruthy();
    expect(findButton(mountJob({ status: 2, userId: 'other' }), 'Cancel job')).toBeUndefined();
  });

  it('hides cancel once the job finished', () => {
    expect(findButton(mountJob({ status: 3, userId: 'me', _accessLevel: 2 }), 'Cancel job')).toBeUndefined();
  });

  it('sends the cancel request and refreshes', async () => {
    const put = vi.spyOn(girderRest, 'put').mockResolvedValue({} as never);
    const wrapper = mountJob({ status: 2, userId: 'me', _accessLevel: 2 });
    await findButton(wrapper, 'Cancel job')!.trigger('click');
    await nextTick();
    expect(put).toHaveBeenCalledWith('job/job1/cancel');
    expect(state.current!.refresh).toHaveBeenCalled();
  });
});

describe('JobDetail log scrolling', () => {
  function setScroll(el: HTMLElement, { top, height, client }: Record<string, number>) {
    Object.defineProperty(el, 'scrollHeight', { configurable: true, value: height });
    Object.defineProperty(el, 'clientHeight', { configurable: true, value: client });
    Object.defineProperty(el, 'scrollTop', { configurable: true, writable: true, value: top });
  }

  it('holds the tail while scrolled up and follows again on jump to end', async () => {
    const wrapper = mountJob({ status: 2, userId: 'me' }, 'a\nb\nc\n');
    const pre = wrapper.find('pre.log');
    expect(wrapper.text()).toContain('Following');

    setScroll(pre.element as HTMLElement, { top: 0, height: 1000, client: 200 });
    await pre.trigger('scroll');
    expect(state.current!.holdTail.value).toBe(true);
    expect(wrapper.text()).toContain('Paused');

    await findButton(wrapper, 'Jump to end')!.trigger('click');
    await nextTick();
    expect(state.current!.holdTail.value).toBe(false);
    expect(wrapper.text()).toContain('Following');
  });

  it('keeps following when scrolled to the bottom', async () => {
    const wrapper = mountJob({ status: 2, userId: 'me' }, 'a\n');
    const pre = wrapper.find('pre.log');
    setScroll(pre.element as HTMLElement, { top: 800, height: 1000, client: 200 });
    await pre.trigger('scroll');
    expect(state.current!.holdTail.value).toBe(false);
  });
});

describe('JobDetail first error', () => {
  const log = 'setup\nTraceback (most recent call last):\n  File "x.py"\nValueError: bad\n';

  it('shows the first error of a failed job', () => {
    const wrapper = mountJob({ status: 4 }, log);
    expect(wrapper.text()).toContain('First error in the log');
    expect(wrapper.find('pre.error-excerpt').text()).toContain('ValueError: bad');
  });

  it('shows no error box while the job runs', () => {
    expect(mountJob({ status: 2 }, log).text()).not.toContain('First error in the log');
  });

  it('loads the full log when the error is above the tail', async () => {
    // jsdom has no layout, so Range has no getBoundingClientRect.
    const proto = Range.prototype as unknown as Record<string, unknown>;
    proto.getBoundingClientRect = () => ({ top: 0 });
    try {
      const wrapper = mountJob({ status: 4 }, log);
      state.current!.hiddenChars.value = log.length - 4;
      await findButton(wrapper, 'Show in log')!.trigger('click');
      await nextTick();
      expect(state.current!.showFullLog.value).toBe(true);
      expect(state.current!.holdTail.value).toBe(true);
    } finally {
      delete proto.getBoundingClientRect;
    }
  });

  it('selects the error for manual copy when the clipboard is unavailable', async () => {
    const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
    try {
      const wrapper = mountJob({ status: 4 }, log, true);
      await findButton(wrapper, 'Copy error')!.trigger('click');
      await nextTick();
      expect(wrapper.text()).toContain("Couldn't copy to the clipboard");
      expect(window.getSelection()?.toString()).toContain('ValueError: bad');
    } finally {
      if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard);
      else delete (navigator as unknown as Record<string, unknown>).clipboard;
    }
  });
});

describe('JobDetail download', () => {
  it('downloads the job header and input parameters before the log', async () => {
    let blob: Blob | undefined;
    URL.createObjectURL = vi.fn((value: Blob) => { blob = value; return 'blob:x'; });
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const wrapper = mountJob({ status: 3, params: { pipeline: { name: 'tracker' } } }, 'the log\n');
    await findButton(wrapper, 'Download log')!.trigger('click');
    const text = await blob!.text();
    expect(text).toContain('Job: Run tracker');
    expect(text).toContain('"name": "tracker"');
    expect(text.endsWith('==== Log ====\nthe log\n')).toBe(true);
  });
});
