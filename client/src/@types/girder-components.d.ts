/**
 * Gaps in girder_web_components' own typings (`src/index.d.ts`, mapped in
 * tsconfig `paths` because the package's `exports` publish no types).
 * vue3: drop each member here once GWC declares it.
 */
import type { AxiosInstance } from 'axios';

declare module '@girder/components' {
  interface RestClient {
    /** The wrapped axios instance (GWC calls it `_axios`). */
    _axios: AxiosInstance;
    /** mitt-backed events: userLoggedIn, userLoggedOut, userFetched, … */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    on(event: string, handler: (payload?: any) => void): void;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    off(event: string, handler: (payload?: any) => void): void;
    emit(event: string, payload?: unknown): void;
  }

  interface NotificationBus {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    on(event: string, handler: (payload?: any) => void): void;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    off(event: string, handler: (payload?: any) => void): void;
    emit(event: string, payload?: unknown): void;
    _getWebSocketUrl(): string;
    /** The open (or opening) socket; null when disconnected. */
    _websocket: WebSocket | null;
    _reconnectAttempts: number;
    reconnectInterval: number;
    maxReconnectAttempts: number;
    $rest: RestClient;
    _connectWebSocket(): void;
  }
}
