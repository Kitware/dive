import { createTimeSlicer } from './timeSlice';

describe('createTimeSlicer', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('runs on without yielding until the budget is spent', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'performance'] });
    const onYield = vi.fn();
    const sliceIfDue = createTimeSlicer(50, onYield);
    expect(sliceIfDue()).toBeUndefined();
    vi.advanceTimersByTime(49);
    expect(sliceIfDue()).toBeUndefined();
    expect(onYield).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    const pause = sliceIfDue();
    expect(pause).toBeInstanceOf(Promise);
    expect(onYield).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(0);
    await pause;
    // A new slice starts once the yield has run.
    expect(sliceIfDue()).toBeUndefined();
  });
});
