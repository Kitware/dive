import { announceSave, onSavedInAnotherTab } from './annotationSaves';

it('hears saves from other tabs but not its own, until unsubscribed', async () => {
  const otherTab = new BroadcastChannel('dive.annotations.saved');
  const heard: string[] = [];
  const received = vi.fn();
  otherTab.onmessage = ({ data }) => received(data);
  const stop = onSavedInAnotherTab((id) => heard.push(id));

  announceSave('mine');
  otherTab.postMessage('rig/left');
  await vi.waitFor(() => expect(heard).toEqual(['rig/left']));
  await vi.waitFor(() => expect(received).toHaveBeenCalledWith('mine'));

  stop();
  otherTab.postMessage('later');
  await new Promise((resolve) => { setTimeout(resolve, 50); });
  expect(heard).toEqual(['rig/left']);
  otherTab.close();
});
