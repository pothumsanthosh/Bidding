import type http from 'node:http';
import type { DatabaseSync } from 'node:sqlite';
import { WebSocketServer, WebSocket } from 'ws';
import { verifyToken } from '../auth/crypto.js';
import { mapUserRow } from '../middleware/auth.js';
import { getEventAccess } from '../middleware/eventAccess.js';

export interface RealtimeHubAttachOptions {
  db?: DatabaseSync;
  jwtSecret?: string;
  corsOrigins?: string[] | true;
}

export class RealtimeHub {
  private wss: WebSocketServer | null = null;
  private rooms = new Map<string, Set<WebSocket>>();

  attach(server: http.Server, options: RealtimeHubAttachOptions = {}) {
    const allowedOrigins = Array.isArray(options.corsOrigins)
      ? new Set(options.corsOrigins.map((origin) => origin.trim()))
      : null;

    this.wss = new WebSocketServer({
      server,
      path: '/ws',
      maxPayload: 16 * 1024,
      verifyClient: (info, done) => {
        if (!allowedOrigins) {
          done(true);
          return;
        }
        const origin = info.origin;
        if (!origin || !allowedOrigins.has(origin)) {
          done(false, 403, 'Origin not allowed');
          return;
        }
        done(true);
      },
    });

    this.wss.on('connection', (ws, req) => {
      const url = new URL(req.url ?? '/ws', 'http://localhost');
      const eventId = url.searchParams.get('eventId');
      if (!eventId) {
        ws.close(1008, 'eventId required');
        return;
      }

      if (options.db) {
        const eventRow = options.db
          .prepare(`SELECT id, visibility FROM events WHERE id = ?`)
          .get(eventId) as { id: string; visibility: string } | undefined;
        if (!eventRow) {
          ws.close(1008, 'Unknown event');
          return;
        }

        const rawToken = url.searchParams.get('token')?.trim();
        let user;
        if (rawToken && options.jwtSecret) {
          const payload = verifyToken(rawToken, options.jwtSecret);
          if (payload) {
            const userRow = options.db
              .prepare(
                `SELECT id, email, display_name, avatar_url, platform_role, status, preferred_theme, reduced_motion, created_at, updated_at
                 FROM users WHERE id = ?`,
              )
              .get(payload.sub) as Parameters<typeof mapUserRow>[0] | undefined;
            if (userRow && userRow.status !== 'SUSPENDED') {
              user = mapUserRow(userRow);
            }
          }
        }

        if (eventRow.visibility === 'PRIVATE') {
          const access = getEventAccess(options.db, eventId, user);
          if (!access?.canView) {
            ws.close(1008, 'Unauthorized');
            return;
          }
        }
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

  async close(): Promise<void> {
    for (const clients of this.rooms.values()) {
      for (const client of clients) {
        try {
          client.close(1001, 'Server shutting down');
        } catch {
          // ignore close errors
        }
      }
    }
    this.rooms.clear();

    if (!this.wss) return;
    const wss = this.wss;
    this.wss = null;
    await new Promise<void>((resolve) => {
      wss.close(() => resolve());
    });
  }
}
