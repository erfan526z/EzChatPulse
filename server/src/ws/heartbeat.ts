import { WebSocket, type WebSocketServer } from 'ws';

/**
 * A phone can lose its network without ever sending a close frame. Leaving
 * that socket in the hub suppresses offline notifications indefinitely.
 * Ping/pong is handled by the browser, even when page timers are suspended.
 */
export function createHeartbeat(server: WebSocketServer): () => void {
  const pending = new WeakSet<WebSocket>();
  return () => {
    for (const socket of server.clients) {
      if (socket.readyState !== WebSocket.OPEN) continue;
      if (pending.has(socket)) {
        socket.terminate(); // the existing close handler updates presence on the last device
        continue;
      }
      pending.add(socket);
      socket.once('pong', () => pending.delete(socket));
      socket.ping();
    }
  };
}
