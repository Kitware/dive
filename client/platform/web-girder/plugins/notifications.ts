import { NotificationBus } from '@girder/components';

import girderRest from './girder';

/**
 * Girder 5 WebSocket notifications through girder_web_components' NotificationBus
 * (`useWebSocket`). It connects on `userLoggedIn`, disconnects on `userLoggedOut`
 * and reconnects after the server closes the socket, and emits:
 * - `message:<type>` for each type prefix (`message:job`, `message:job_status`), and `message`
 * - `start` when the socket opens (notifications aren't replayed, so listeners re-sync then)
 */
class DiveNotificationBus extends NotificationBus {
  /**
   * The socket is served at the site root (`/notifications/me`), as before. GWC derives
   * it from `apiRoot`, which only works for an absolute one: DIVE's is relative
   * (`api/v1`), which GWC turns into `ws://hostapi/v1/...`.
   */
  // eslint-disable-next-line class-methods-use-this
  _getWebSocketUrl(): string {
    const { token } = girderRest;
    if (!token) {
      throw new Error('No authentication token available');
    }
    const { protocol, host } = window.location;
    const wsProtocol = protocol === 'https:' ? 'wss:' : 'ws:';
    return `${wsProtocol}//${host}/notifications/me?token=${encodeURIComponent(token)}`;
  }

  private reconnectTimer: number | null = null;

  /**
   * GWC's close handler clears `_websocket` for whichever socket closed, and only
   * reconnects when the close code isn't 1000. So a late close from a socket that
   * disconnect() already dropped (logout, then a quick login) clears the new socket
   * and leads to a duplicate one, and a clean server or proxy close is never
   * retried. Replace the handler on each socket: ignore closes from sockets that
   * are no longer current, and reconnect after any close of the current one while
   * signed in, as DIVE's Vue 2 bus did.
   */
  _connectWebSocket(): void {
    super._connectWebSocket();
    const socket = this._websocket;
    if (socket) {
      socket.onclose = () => this.onSocketClose(socket);
    }
  }

  disconnect(): void {
    this.clearReconnect();
    super.disconnect();
  }

  private onSocketClose(socket: WebSocket) {
    // disconnect() clears _websocket before the close arrives, and a newer socket
    // may have replaced this one: either way this close is not ours to handle.
    if (this._websocket !== socket) {
      return;
    }
    this._websocket = null;
    this.emit('stop', this);
    if (this._reconnectAttempts >= this.maxReconnectAttempts) {
      this.emit('error', new Error('Maximum reconnection attempts reached'));
      return;
    }
    if (this.reconnectTimer !== null) {
      return;
    }
    this._reconnectAttempts += 1;
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      if (this.$rest.token) {
        this.connect();
      }
    }, this.reconnectInterval);
  }

  private clearReconnect() {
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }
}

const notificationBus = new DiveNotificationBus(girderRest, { useWebSocket: true });

export function useNotificationBus() {
  return notificationBus;
}

export default notificationBus;
