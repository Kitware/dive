import {
  afterEach, beforeEach, describe, expect, it, vi,
} from 'vitest';

class FakeWebSocket {
  static OPEN = 1;

  static instances: FakeWebSocket[] = [];

  readyState = 0;

  onopen: (() => void) | null = null;

  onmessage: ((event: { data: string }) => void) | null = null;

  onclose: ((event: { code: number }) => void) | null = null;

  onerror: ((event: unknown) => void) | null = null;

  constructor(public url: string) {
    FakeWebSocket.instances.push(this);
  }

  open() {
    this.readyState = FakeWebSocket.OPEN;
    this.onopen?.();
  }

  close() {
    this.readyState = 3;
  }
}

describe('web-girder notification bus', () => {
  beforeEach(() => {
    vi.resetModules();
    FakeWebSocket.instances = [];
    vi.stubGlobal('WebSocket', FakeWebSocket);
    window.localStorage.setItem('girderToken', 'tok en');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    window.localStorage.clear();
  });

  it('connects to /notifications/me at the site root with the token', async () => {
    const { default: bus } = await import('./notifications');
    bus.connect();
    expect(FakeWebSocket.instances).toHaveLength(1);
    const { protocol, host } = window.location;
    const ws = protocol === 'https:' ? 'wss:' : 'ws:';
    expect(FakeWebSocket.instances[0].url).toBe(`${ws}//${host}/notifications/me?token=tok%20en`);
  });

  it('emits start on open and message:<type> for each type prefix', async () => {
    const { default: bus } = await import('./notifications');
    const start = vi.fn();
    const jobStatus = vi.fn();
    const job = vi.fn();
    bus.on('start', start);
    bus.on('message:job_status', jobStatus);
    bus.on('message:job', job);
    bus.connect();
    const socket = FakeWebSocket.instances[0];
    socket.open();
    expect(start).toHaveBeenCalledTimes(1);
    const note = { type: 'job_status', updated: '2026-01-10T09:30:00Z', data: { _id: 'j1', status: 3 } };
    socket.onmessage?.({ data: JSON.stringify(note) });
    expect(jobStatus).toHaveBeenCalledWith(note);
    expect(job).not.toHaveBeenCalled();
  });

  it('reconnects after a clean (1000) close from the server', async () => {
    vi.useFakeTimers();
    try {
      const { default: bus } = await import('./notifications');
      bus.connect();
      const first = FakeWebSocket.instances[0];
      first.open();
      first.onclose?.({ code: 1000 });
      expect(bus.connected).toBe(false);
      vi.advanceTimersByTime(5000);
      expect(FakeWebSocket.instances).toHaveLength(2);
      bus.disconnect();
    } finally {
      vi.useRealTimers();
    }
  });

  it('ignores a late close from a socket that was already replaced', async () => {
    vi.useFakeTimers();
    try {
      const { default: bus } = await import('./notifications');
      bus.connect();
      const old = FakeWebSocket.instances[0];
      old.open();
      // Logout, then a quick login: the old socket's close arrives after the new one opens.
      bus.disconnect();
      bus.connect();
      const current = FakeWebSocket.instances[1];
      current.open();
      old.onclose?.({ code: 1000 });
      expect(bus.connected).toBe(true);
      vi.advanceTimersByTime(5000);
      expect(FakeWebSocket.instances).toHaveLength(2);
      bus.disconnect();
    } finally {
      vi.useRealTimers();
    }
  });
});
