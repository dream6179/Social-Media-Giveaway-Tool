// SQLite-backed Durable Object ensuring serialized atomic access for high-concurrency gacha draws

import { DurableObject } from 'cloudflare:workers';
import { createDoSqlAdapter } from './db.js';
import { ensureInitialized } from './schema.js';
import { handleApiRequest, jsonResponse } from './handlers.js';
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

      // Serialize state-mutating requests to prevent any interleaving across async PBKDF2 / fetch calls
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        return await this.enqueue(() => handleApiRequest(request, this.env, this.db));
      }

      return await handleApiRequest(request, this.env, this.db);
    } catch (err) {
      console.error('[GachaStoreDO] Unhandled error:', err);
      return jsonResponse({ error: '系統暫時忙碌中，請稍後再試' }, 500);
    }
  }
}
