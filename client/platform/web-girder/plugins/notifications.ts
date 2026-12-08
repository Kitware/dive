import { NotificationBus } from '@girder/components';

import girderRest from './girder';

/**
 * Girder 5 WebSocket notifications through girder_web_components' NotificationBus
 * (`useWebSocket`). It connects on `userLoggedIn`, disconnects on `userLoggedOut`
 * and reconnects after an abnormal close, and emits:
 * - `message:<type>` for each type prefix (`message:job`, `message:job_status`), and `message`
 * - `start` when the socket opens (notifications aren't replayed, so listeners re-sync then)
 */
class DiveNotificationBus extends NotificationBus {
  /**
   * The socket is served at the site root (`/notifications/me`), as before. GWC derives
   * it from `apiRoot`, which only works for an absolute one: DIVE's is relative
   * (`api/v1`), which GWC turns into `ws://hostapi/v1/...`.
   */
  // eslint-disable-next-line no-underscore-dangle, class-methods-use-this
  _getWebSocketUrl(): string {
    const { token } = girderRest;
    if (!token) {
      throw new Error('No authentication token available');
    }
    const { protocol, host } = window.location;
    const wsProtocol = protocol === 'https:' ? 'wss:' : 'ws:';
    return `${wsProtocol}//${host}/notifications/me?token=${encodeURIComponent(token)}`;
  }
}

const notificationBus = new DiveNotificationBus(girderRest, { useWebSocket: true });

export function useNotificationBus() {
  return notificationBus;
}

export default notificationBus;
