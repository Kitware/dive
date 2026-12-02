import { GirderModel, RestClient } from '@girder/components/src';

// TODO remove after GWC types are fixed
interface AugmentedRestClient extends RestClient {
  user: GirderModel;
}

export interface GirderNotification {
  _id: string;
  type: string;
  updated: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  [key: string]: any;
}

/**
 * Based on Girder Web Components NotificationBus, but simpler.
 * Register notifications directly on the girderRest instance using
 * the WebSocket api.
 *
 * @param rc Girder RestClient
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export default function registerNotifications(_rc: any) {
  const rc: AugmentedRestClient = _rc; // TODO remove after types fixed
  const retryMsDefault = 8_000;
  let webSocketInstance: WebSocket | null = null;
  let reconnectTimer: number | null = null;

  function emitNotification(notification: GirderNotification) {
    const { type } = notification;
    for (let i = type.indexOf('.'); i !== -1; i = type.indexOf('.', i + 1)) {
      rc.$emit(`message:${type.substring(0, i)}`, notification);
    }
    rc.$emit(`message:${type}`, notification);
    rc.$emit('message', notification);
  }

  function scheduleReconnect() {
    if (reconnectTimer !== null || !rc.user) {
      return;
    }
    reconnectTimer = window.setTimeout(() => {
      reconnectTimer = null;
      // eslint-disable-next-line @typescript-eslint/no-use-before-define
      connect();
    }, retryMsDefault);
  }

  function connect() {
    if (webSocketInstance && webSocketInstance.readyState !== WebSocket.CLOSED
      && webSocketInstance.readyState !== WebSocket.CLOSING) {
      return;
    }
    if (!rc.user) {
      return;
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { token } = rc as any;
    if (!token) {
      return;
    }
    const { protocol, host } = window.location;
    const wsProtocol = protocol === 'https:' ? 'wss:' : 'ws:';
    const socket = new WebSocket(`${wsProtocol}//${host}/notifications/me?token=${token}`);
    socket.onmessage = (e: MessageEvent) => emitNotification(JSON.parse(e.data));
    // Notifications are not replayed, so listeners re-sync whatever they track.
    socket.onopen = () => rc.$emit('notifications:connected');
    // An error is always followed by close, which owns the single reconnect.
    socket.onclose = () => {
      if (webSocketInstance === socket) {
        webSocketInstance = null;
        scheduleReconnect();
      }
    };
    webSocketInstance = socket;
  }

  function disconnect() {
    if (reconnectTimer !== null) {
      window.clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    const socket = webSocketInstance;
    webSocketInstance = null;
    socket?.close();
  }

  rc.$on('login', connect);
  rc.$on('logout', disconnect);

  return { connect, disconnect };
}
