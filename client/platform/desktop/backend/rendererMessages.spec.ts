import { expect, it, vi } from 'vitest';

import { registerRendererSender, sendToRenderer } from './rendererMessages';

it('drops messages until a sender is registered, then forwards them', () => {
  expect(() => sendToRenderer('filter-complete', { id: 'early' })).not.toThrow();

  const sender = vi.fn();
  registerRendererSender(sender);
  sendToRenderer('filter-complete', { id: 'dataset' });

  expect(sender.mock.calls).toEqual([['filter-complete', { id: 'dataset' }]]);
});
