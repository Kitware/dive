import {
  afterEach, describe, expect, it, vi,
} from 'vitest';

import { createEventBus } from './eventBus';

describe('EventBus', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('calls handlers with the emitted arguments until they are removed', () => {
    const bus = createEventBus();
    const handler = vi.fn();

    bus.$on('test', handler);
    bus.$emit('test', 1, 'two');
    bus.$off('test', handler);
    bus.$emit('test', 3);

    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledWith(1, 'two');
  });

  it('runs every handler for an event in registration order', () => {
    const bus = createEventBus();
    const calls: string[] = [];

    bus.$on('multi', () => calls.push('first'));
    bus.$on('multi', () => calls.push('second'));
    bus.$on('other', () => calls.push('other'));
    bus.$emit('multi');

    expect(calls).toEqual(['first', 'second']);
  });

  it('runs a $once handler a single time', () => {
    const bus = createEventBus();
    const handler = vi.fn();

    bus.$once('ready', handler);
    bus.$emit('ready', 'a');
    bus.$emit('ready', 'b');

    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledWith('a');
  });

  it('removes a $once handler with $off before it fires', () => {
    const bus = createEventBus();
    const handler = vi.fn();

    bus.$once('ready', handler);
    bus.$off('ready', handler);
    bus.$emit('ready');

    expect(handler).not.toHaveBeenCalled();
  });

  it('removes one registration per $off when a handler was added twice', () => {
    const bus = createEventBus();
    const handler = vi.fn();

    bus.$on('twice', handler);
    bus.$on('twice', handler);
    bus.$off('twice', handler);
    bus.$emit('twice');

    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('removes all handlers for an event, or for every event', () => {
    const bus = createEventBus();
    const a = vi.fn();
    const b = vi.fn();

    bus.$on('a', a);
    bus.$on('b', b);
    bus.$off('a');
    bus.$emit('a');
    bus.$emit('b');
    expect(a).not.toHaveBeenCalled();
    expect(b).toHaveBeenCalledTimes(1);

    bus.$off();
    bus.$emit('b');
    expect(b).toHaveBeenCalledTimes(1);
  });

  it('ignores $off for unknown events and handlers', () => {
    const bus = createEventBus();
    const handler = vi.fn();

    bus.$on('known', handler);
    bus.$off('unknown', handler);
    bus.$off('known', () => undefined);
    bus.$emit('known');

    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('does not let handlers added or removed during an emit change that emit', () => {
    const bus = createEventBus();
    const late = vi.fn();
    const second = vi.fn();

    bus.$on('evt', () => {
      bus.$off('evt', second);
      bus.$on('evt', late);
    });
    bus.$on('evt', second);
    bus.$emit('evt');

    expect(second).toHaveBeenCalledTimes(1);
    expect(late).not.toHaveBeenCalled();

    bus.$emit('evt');
    expect(second).toHaveBeenCalledTimes(1);
    expect(late).toHaveBeenCalledTimes(1);
  });

  it('logs a throwing handler and still runs the others', () => {
    const bus = createEventBus();
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const after = vi.fn();
    const failure = new Error('boom');

    bus.$on('evt', () => { throw failure; });
    bus.$on('evt', after);

    expect(() => bus.$emit('evt')).not.toThrow();
    expect(after).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalledWith('Error in event handler for "evt":', failure);
  });

  it('logs a rejected promise from an async handler', async () => {
    const bus = createEventBus();
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const failure = new Error('async boom');

    bus.$on('evt', async () => { throw failure; });
    bus.$emit('evt');
    await Promise.resolve();
    await Promise.resolve();

    expect(error).toHaveBeenCalledWith('Error in event handler for "evt":', failure);
  });

  it('keeps separate handler lists per bus', () => {
    const first = createEventBus();
    const second = createEventBus();
    const handler = vi.fn();

    first.$on('evt', handler);
    second.$emit('evt');

    expect(handler).not.toHaveBeenCalled();
  });

  it('returns the bus for chaining', () => {
    const bus = createEventBus<{ ping: [number] }>();
    const handler = vi.fn();

    bus.$on('ping', handler).$emit('ping', 1).$off('ping', handler).$emit('ping', 2);

    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledWith(1);
  });
});
