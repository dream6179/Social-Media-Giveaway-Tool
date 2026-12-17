// API client with JWT session storage and server time synchronization

import { API_BASE } from './config.js';

const TOKEN_STORAGE_KEY = 'festive_gacha_token_v1';

let serverOffsetMs = 0;

export function getAuthToken() {
  try {
    return localStorage.getItem(TOKEN_STORAGE_KEY) || '';
  } catch {
    return '';
  }
}

export function setAuthToken(token) {
  try {
    if (token) {
      localStorage.setItem(TOKEN_STORAGE_KEY, token);
    } else {
      localStorage.removeItem(TOKEN_STORAGE_KEY);
    }
  } catch {
    // Ignore storage restriction errors in restricted WebViews
  }
}

export function getSyncedNowMs() {
  return Date.now() + serverOffsetMs;
}

export function getSyncedNowSec() {
  return Math.floor(getSyncedNowMs() / 1000);
}

export function updateServerOffset(serverTimeMs, requestStartMs, responseEndMs) {
  if (!serverTimeMs) return;
  const rttHalf = Math.max(0, (responseEndMs - requestStartMs) / 2);
  serverOffsetMs = Math.round(serverTimeMs + rttHalf - responseEndMs);
}

async function requestJson(path, { method = 'GET', body, auth = false } = {}) {
  const headers = { Accept: 'application/json' };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  const token = getAuthToken();
  if (token && (auth || path.includes('/pool'))) {
    headers.Authorization = `Bearer ${token}`;
  }

  const startMs = Date.now();
  const res = await fetch(`${API_BASE}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  const endMs = Date.now();

  let data = null;
  try {
    data = await res.json();
  } catch {
    data = { error: '伺服器回應格式異常' };
  }

  if (data && data.serverTimeMs) {
    updateServerOffset(data.serverTimeMs, startMs, endMs);
  } else if (data && data.serverTime) {
    updateServerOffset(data.serverTime * 1000, startMs, endMs);
  }

  if (!res.ok) {
    const err = new Error(data?.error || `請求失敗 (${res.status})`);
    err.status = res.status;
    err.data = data;
    throw err;
  }

  return data;
}

export const api = {
  syncTime: () => requestJson('/api/time'),
  init: () => requestJson('/api/init'),
  getPool: (eventId) => requestJson(`/api/events/${encodeURIComponent(eventId)}/pool`),
  register: ({ dc_id, email, password }) =>
    requestJson('/api/auth/register', { method: 'POST', body: { dc_id, email, password } }),
  login: ({ identifier, password }) =>
    requestJson('/api/auth/login', { method: 'POST', body: { identifier, password } }),
  getMe: () => requestJson('/api/me', { auth: true }),
  updateEmail: ({ email, password }) =>
    requestJson('/api/me/email', { method: 'PATCH', body: { email, password }, auth: true }),
  updateProfile: (payload) =>
    requestJson('/api/me/profile', { method: 'PATCH', body: payload, auth: true }),
  completeDiscordBinding: ({ bind_token, email, password }) =>
    requestJson('/api/auth/discord/complete', {
      method: 'POST',
      body: { bind_token, email, password }
    }),
  getDiscordLoginUrl: () => {
    const returnTo = `${window.location.origin}${window.location.pathname}`;
    return `${API_BASE}/api/auth/discord/login?return_to=${encodeURIComponent(returnTo)}`;
  },
  draw: (eventId) =>
    requestJson(`/api/events/${encodeURIComponent(eventId)}/draw`, { method: 'POST', auth: true }),
  redeemCode: (code) =>
    requestJson('/api/tickets/redeem', { method: 'POST', body: { code }, auth: true })
};
