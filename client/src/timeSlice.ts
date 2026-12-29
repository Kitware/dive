/**
 * Cooperative time slicing for long synchronous loops, such as inserting a
 * large annotation file into the stores.
 *
 * Call the returned function once per item. It resolves immediately until
 * `budgetMs` of work has gone by since the last yield; then it gives the
 * browser one macrotask (so progress bars paint and input is handled) and
 * starts a new slice. A fixed sleep every N items would instead idle for the
 * sleep no matter how fast the items were.
 */
export function createTimeSlicer(budgetMs: number, onYield?: () => void) {
  let sliceStart = performance.now();
  return function sliceIfDue(): Promise<void> | undefined {
    if (performance.now() - sliceStart < budgetMs) {
      return undefined;
    }
    onYield?.();
    return new Promise<void>((resolve) => {
      setTimeout(() => {
        sliceStart = performance.now();
        resolve();
      }, 0);
    });
  };
}

export default createTimeSlicer;
