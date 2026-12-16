import type http from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';
import { verifyToken } from '../auth/crypto.js';
import { COLLECTIONS, type FirestoreDb } from '../db/firestoreTypes.js';
import { mapUserDoc } from '../middleware/auth.js';
import { getEventAccess } from '../middleware/eventAccess.js';

export interface RealtimeHubAttachOptions {
  db?: FirestoreDb;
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

    this.wss.on('connection', async (ws, req) => {
      const url = new URL(req.url ?? '/ws', 'http://localhost');
      const eventId = url.searchParams.get('eventId');
      if (!eventId) {
        ws.close(1008, 'eventId required');
        return;
      }

      if (options.db) {
        try {
          const eventSnap = await options.db.collection(COLLECTIONS.events).doc(eventId).get();
          if (!eventSnap.exists) {
            ws.close(1008, 'Unknown event');
            return;
          }
          const eventData = eventSnap.data()!;
          const rawToken = url.searchParams.get('token')?.trim();
          let user;
          if (rawToken && options.jwtSecret) {
            const payload = verifyToken(rawToken, options.jwtSecret);
            if (payload) {
              const userSnap = await options.db.collection(COLLECTIONS.users).doc(payload.sub).get();
              if (userSnap.exists && userSnap.data()?.status !== 'SUSPENDED') {
                user = mapUserDoc(userSnap.data()!, userSnap.id);
              }
            }
          }
          if (eventData.visibility === 'PRIVATE') {
            const access = await getEventAccess(options.db, eventId, user);
            if (!access?.canView) {
              ws.close(1008, 'Unauthorized');
              return;
            }
          }
        } catch {
          ws.close(1011, 'Authorization check failed');
          return;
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
        if (!set) return;
        set.delete(ws);
        if (set.size === 0) {
          this.rooms.delete(eventId);
        }
      });
    });
  }

  broadcastEventSync(eventId: string, reason: string, payload?: unknown) {
    const clients = this.rooms.get(eventId);
    if (!clients) return;
    const message = JSON.stringify({
      type: 'EVENT_SYNC',
      eventId,
      reason,
      payload: payload ?? null,
      timestamp: new Date().toISOString(),
    });
    for (const client of clients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(message);
      }
    }
  }

  async close(): Promise<void> {
    if (!this.wss) return;
    const wss = this.wss;
    this.wss = null;
    for (const set of this.rooms.values()) {
      for (const client of set) {
        try {
          client.close(1001, 'Server shutting down');
        } catch {
          // ignore close errors
        }
      }
    }
    this.rooms.clear();
    await new Promise<void>((resolve) => {
      wss.close(() => resolve());
    });
  }
}
