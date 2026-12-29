/**
 * Tells this browser's other tabs which dataset's annotations were just saved, so a page
 * holding its own copy (Review) can reload it instead of writing the old tracks back.
 */
const CHANNEL = 'dive.annotations.saved';
let channel: BroadcastChannel | null = null;

/** One channel per tab: a channel never hears its own messages, so a tab ignores its own saves. */
function getChannel(): BroadcastChannel | null {
  if (!channel && typeof BroadcastChannel !== 'undefined') channel = new BroadcastChannel(CHANNEL);
  return channel;
}

export function announceSave(datasetId: string) {
  getChannel()?.postMessage(datasetId);
}

/** Call back with each dataset (`rig/camera` for one camera) saved in another tab; returns the unsubscribe. */
export function onSavedInAnotherTab(callback: (datasetId: string) => void): () => void {
  const listening = getChannel();
  const listener = ({ data }: MessageEvent) => { if (typeof data === 'string') callback(data); };
  listening?.addEventListener('message', listener);
  return () => listening?.removeEventListener('message', listener);
}
