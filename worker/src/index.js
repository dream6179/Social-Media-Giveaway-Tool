// Cloudflare Worker entrypoint: CORS, D1 / SQLite DO routing, and Cron email dispatcher

import { createD1Adapter } from './db.js';
import { ensureInitialized } from './schema.js';
import { handleApiRequest, jsonResponse } from './handlers.js';
import { dispatchPendingEmails } from './email.js';

export { GachaStoreDO } from './storage_do.js';

function buildCorsHeaders(request) {
  const origin = request.headers.get('Origin') || '*';
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, POST, PATCH, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Admin-Key',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin'
  };
}

function attachCors(response, corsHeaders) {
  const headers = new Headers(response.headers);
  for (const [k, v] of Object.entries(corsHeaders)) {
    headers.set(k, v);
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers
  });
}

let d1Initialized = false;

export default {
  async fetch(request, env, ctx) {
    const corsHeaders = buildCorsHeaders(request);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    const url = new URL(request.url);
    if (url.pathname === '/' || url.pathname === '/health') {
      return attachCors(
        jsonResponse({
          service: 'festive-gacha-api',
          status: 'ok',
          storage: env.DB ? 'd1' : 'do-sqlite',
          serverTime: Math.floor(Date.now() / 1000)
        }),
        corsHeaders
      );
    }

    try {
      let response;
      if (env.DB) {
        const db = createD1Adapter(env.DB);
        if (!d1Initialized) {
          await ensureInitialized(db);
          d1Initialized = true;
        }
        response = await handleApiRequest(request, env, db);
      } else if (env.GACHA_STORE) {
        const id = env.GACHA_STORE.idFromName('global-gacha-store');
        const stub = env.GACHA_STORE.get(id);
        response = await stub.fetch(request);
      } else {
        response = jsonResponse({ error: 'Database binding not configured' }, 500);
      }
      return attachCors(response, corsHeaders);
    } catch (err) {
      console.error('[Worker] Unhandled error:', err);
      return attachCors(jsonResponse({ error: '伺服器發生預期外錯誤' }, 500), corsHeaders);
    }
  },

  async scheduled(controller, env, ctx) {
    ctx.waitUntil(
      (async () => {
        if (env.DB) {
          const db = createD1Adapter(env.DB);
          if (!d1Initialized) {
            await ensureInitialized(db);
            d1Initialized = true;
          }
          const result = await dispatchPendingEmails(db, env);
          console.log('[Cron][D1] dispatch result:', JSON.stringify(result));
        } else if (env.GACHA_STORE) {
          const id = env.GACHA_STORE.idFromName('global-gacha-store');
          const stub = env.GACHA_STORE.get(id);
          const resp = await stub.fetch('https://internal/__internal/cron-dispatch', { method: 'POST' });
          const text = await resp.text();
          console.log('[Cron][DO-SQLite] dispatch result:', text);
        }
      })()
    );
  }
};
