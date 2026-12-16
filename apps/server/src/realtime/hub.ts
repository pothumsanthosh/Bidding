import type http from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';

export class RealtimeHub {
  private wss: WebSocketServer | null = null;
  private rooms = new Map<string, Set<WebSocket>>();

  attach(server: http.Server) {
    this.wss = new WebSocketServer({ server, path: '/ws' });
    this.wss.on('connection', (ws, req) => {
      const url = new URL(req.url ?? '/ws', 'http://localhost');
      const eventId = url.searchParams.get('eventId');
      if (!eventId) {
        ws.close(1008, 'eventId required');
        return;
      }

      if (!this.rooms.has(eventId)) {
        this.rooms.set(eventId, new Set());
      }
      this.rooms.get(eventId)!.add(ws);

      ws.send(
        JSON.stringify({
          type: 'CONNECTED',
          eventId,
          timestamp: new Date().toISOString(),
        }),
      );

      ws.on('message', (raw) => {
        try {
          const msg = JSON.parse(raw.toString()) as { type?: string };
          if (msg.type === 'PING') {
            ws.send(JSON.stringify({ type: 'PONG', timestamp: new Date().toISOString() }));
          }
        } catch {
          // ignore malformed messages
        }
      });

      ws.on('close', () => {
        const set = this.rooms.get(eventId);
        if (set) {
          set.delete(ws);
          if (set.size === 0) {
            this.rooms.delete(eventId);
          }
        }
      });
    });
  }

  broadcastEventSync(eventId: string, reason = 'STATE_UPDATED') {
    const set = this.rooms.get(eventId);
    if (!set) return;
    const payload = JSON.stringify({
      type: 'EVENT_SYNC',
      eventId,
      reason,
      timestamp: new Date().toISOString(),
    });
    for (const client of set) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(payload);
      }
    }
  }
}
