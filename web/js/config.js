// Runtime API endpoint configuration
// Automatically targets local Worker during local development and deployed Cloudflare Worker in production.

const DEFAULT_PROD_API = 'https://festive-gacha-api.zhtttttt.workers.dev';

function resolveApiBase() {
  if (typeof window === 'undefined') return DEFAULT_PROD_API;
  if (window.__FESTIVE_API_BASE__) return window.__FESTIVE_API_BASE__;

  const host = window.location.hostname;
  if (host === 'localhost' || host === '127.0.0.1') {
    const params = new URLSearchParams(window.location.search);
    if (params.get('api')) return params.get('api').replace(/\/$/, '');
    return 'http://127.0.0.1:8787';
  }
  return DEFAULT_PROD_API;
}

export const API_BASE = resolveApiBase();
export const SUPPORT_EMAIL = 'x778888778@gmail.com';
