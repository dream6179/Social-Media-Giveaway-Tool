// SQLite-backed Durable Object ensuring serialized atomic access for high-concurrency gacha draws
// and clean test-data reset via POST /api/admin/reset-event or /__internal/reset-event

import { DurableObject } from 'cloudflare:workers';
import { createDoSqlAdapter } from './db.js';
import { ensureInitialized } from './schema.js';
import { handleApiRequest, jsonResponse } from './handlers.js';
import { resetEventTestData } from './gacha.js';
import { dispatchPendingEmails } from './email.js';

export class GachaStoreDO extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.db = createDoSqlAdapter(ctx.storage.sql);
    this.initialized = false;
    this.writeQueue = Promise.resolve();
  }

  async ensureReady() {
    if (!this.initialized) {
      await ensureInitialized(this.db);
      this.initialized = true;
    }
  }

  enqueue(fn) {
    const run = this.writeQueue.then(fn, fn);
    this.writeQueue = run.catch(() => {});
    return run;
  }

  async fetch(request) {
    try {
      await this.ensureReady();

      const url = new URL(request.url);

      // Internal cron trigger dispatch hook
      if (request.method === 'POST' && url.pathname === '/__internal/cron-dispatch') {
        return await this.enqueue(async () => {
          const result = await dispatchPendingEmails(this.db, this.env);
          return jsonResponse(result, 200);
        });
      }

      // Internal coordinated reset hook (invoked by Worker entrypoint when both D1 & DO are bound)
      if (request.method === 'POST' && url.pathname === '/__internal/reset-event') {
        return await this.enqueue(async () => {
          const body = await request.json().catch(() => null);
          if (!body || !body.event_id) {
            return jsonResponse({ error: 'Missing event_id' }, 400);
          }
          const now = Math.floor(Date.now() / 1000);
          const result = await resetEventTestData(this.db, String(body.event_id), {
            force: body.force === true,
            now
          });
          if (!result.ok) {
            return jsonResponse(
              {
                error: result.error,
                code: result.code || 'RESET_FAILED',
                draw_start_at: result.draw_start_at ?? null
              },
              result.status
            );
          }
          return jsonResponse({ ok: true, ...result.data }, 200);
        });
      }

      // Serialize state-mutating requests (including OAuth callback which updates user metadata)
      const isMutating =
        (request.method !== 'GET' && request.method !== 'HEAD') ||
        url.pathname === '/api/auth/discord/callback';

      if (isMutating) {
        return await this.enqueue(() => handleApiRequest(request, this.env, this.db));
      }

      return await handleApiRequest(request, this.env, this.db);
    } catch (err) {
      console.error('[GachaStoreDO] Unhandled error:', err);
      return jsonResponse({ error: '系統暫時忙碌中，請稍後再試' }, 500);
    }
  }
}
