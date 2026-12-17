/**
 * Lets backend code message the renderer without importing Electron, because the
 * backend also runs under plain Node (see cli.ts). The Electron main process
 * registers the real sender; without one, messages are dropped.
 */
export type RendererSender = (channel: string, payload?: unknown) => void;

let sender: RendererSender | null = null;

export function registerRendererSender(newSender: RendererSender) {
  sender = newSender;
}

export function sendToRenderer(channel: string, payload?: unknown) {
  sender?.(channel, payload);
}
