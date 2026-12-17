import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createNodeSqliteAdapter } from '../src/db.js';
import { ensureInitialized } from '../src/schema.js';
import { handleApiRequest } from '../src/handlers.js';
import { normalizeEmail, maskEmail, normalizeTicketCode } from '../src/auth.js';
import { dispatchPendingEmails } from '../src/email.js';

function createTestEnv() {
  const sqlite = new DatabaseSync(':memory:');
  const db = createNodeSqliteAdapter(sqlite);
  const env = {
    JWT_SECRET: 'test-jwt-secret-123456',
    ADMIN_API_KEY: 'test-admin-secret',
    MAIL_FROM: '節慶活動派獎中心 <santa@mail.x778888778.com>',
    MAIL_REPLY_TO: 'x778888778@gmail.com',
    SUPPORT_EMAIL: 'x778888778@gmail.com'
  };
  return { sqlite, db, env };
}

async function api(db, env, method, path, { body, token, adminKey } = {}) {
  const headers = new Headers();
  if (body !== undefined) headers.set('Content-Type', 'application/json');
  if (token) headers.set('Authorization', `Bearer ${token}`);
  if (adminKey) headers.set('X-Admin-Key', adminKey);

  const req = new Request(`https://api.test${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  const res = await handleApiRequest(req, env, db);
  const json = await res.json();
  return { status: res.status, json };
}

test('auth utilities: email normalization, masking, and 16-char code formatting', () => {
  assert.equal(normalizeEmail('A.B+promo@gmail.com'), 'ab@gmail.com');
  assert.equal(normalizeEmail('a.b+2@googlemail.com'), 'ab@gmail.com');
  assert.equal(normalizeEmail('User+tag@example.com'), 'user@example.com');
  assert.equal(maskEmail('x778888778@gmail.com'), 'x77***@gmail.com');
  assert.equal(normalizeTicketCode('xmas2026livegift'), 'XMAS-2026-LIVE-GIFT');
  assert.equal(normalizeTicketCode('short-code'), null);
});

test('end-to-end gacha platform workflow: init, lazy auth, anti-smurf, redeem, draw, luck, dispatch lock, and cron email', async () => {
  const { db, env } = createTestEnv();
  await ensureInitialized(db);

  // 1. /api/time and /api/init
  const timeRes = await api(db, env, 'GET', '/api/time');
  assert.equal(timeRes.status, 200);
  assert.ok(timeRes.json.serverTime > 1700000000);

  const initRes = await api(db, env, 'GET', '/api/init');
  assert.equal(initRes.status, 200);
  assert.equal(initRes.json.events.length, 2);
  assert.equal(initRes.json.events[0].id, 'xmas_2026');
  assert.equal(initRes.json.events[0].status, 'OPEN');
  assert.equal(initRes.json.events[1].id, 'nye_2027');
  assert.equal(initRes.json.events[1].status, 'LOCKED');

  // 2. Public pool browsing without auth
  const poolRes = await api(db, env, 'GET', '/api/events/xmas_2026/pool');
  assert.equal(poolRes.status, 200);
  assert.equal(poolRes.json.prizes.length, 6);
  const stockById = Object.fromEntries(poolRes.json.prizes.map((p) => [p.id, p.remaining_stock]));
  assert.equal(stockById.xmas26_ssr_toshiba_microwave, 1);
  assert.equal(stockById.xmas26_ssr_cookware_set, 1);
  assert.equal(stockById.xmas26_ssr_nitro_basic_1y, 1);
  assert.equal(stockById.xmas26_sr_point_card_300, 5);
  assert.equal(stockById.xmas26_r_711_50, 40);
  assert.equal(stockById.xmas26_n_fortune, null);
  const sumProb = poolRes.json.prizes.reduce((s, p) => s + p.effective_probability, 0);
  assert.ok(Math.abs(sumProb - 100) < 0.1, `Expected ~100% total odds, got ${sumProb}`);

  // 3. Register + Gmail anti-smurf check
  const reg1 = await api(db, env, 'POST', '/api/auth/register', {
    body: {
      dc_id: 'santa_helper#0001',
      email: 'a.b.c+test@gmail.com',
      password: 'MyStrongPassword!'
    }
  });
  assert.equal(reg1.status, 201);
  assert.ok(reg1.json.token);
  assert.equal(reg1.json.pool_states.festival.tickets, 1, 'Auto-refill gives 1 initial ticket');
  assert.equal(reg1.json.user.masked_email, 'a.b***@gmail.com');

  const smurfReg = await api(db, env, 'POST', '/api/auth/register', {
    body: {
      dc_id: 'smurf_user',
      email: 'abc+clone@googlemail.com',
      password: 'AnotherPassword!'
    }
  });
  assert.equal(smurfReg.status, 409, 'Gmail alias smurf must be rejected');

  // 4. Login via Discord ID AND via Email
  const loginDc = await api(db, env, 'POST', '/api/auth/login', {
    body: {
      identifier: 'santa_helper#0001',
      password: 'MyStrongPassword!'
    }
  });
  assert.equal(loginDc.status, 200);

  const loginEmail = await api(db, env, 'POST', '/api/auth/login', {
    body: {
      identifier: 'abc@gmail.com',
      password: 'MyStrongPassword!'
    }
  });
  assert.equal(loginEmail.status, 200);
  const token = loginEmail.json.token;

  // 5. Locked event cannot be drawn
  const lockedDraw = await api(db, env, 'POST', '/api/events/nye_2027/draw', { token });
  assert.equal(lockedDraw.status, 403);

  // 6. Redeem 16-char code (lowercase, no hyphens)
  const redeem1 = await api(db, env, 'POST', '/api/tickets/redeem', {
    token,
    body: { code: 'xmas2026livegift' }
  });
  assert.equal(redeem1.status, 200);
  assert.equal(redeem1.json.tickets_added, 2);
  assert.equal(redeem1.json.pool_states.festival.tickets, 3);

  // Duplicate redemption by same user fails
  const redeemDup = await api(db, env, 'POST', '/api/tickets/redeem', {
    token,
    body: { code: 'XMAS-2026-LIVE-GIFT' }
  });
  assert.equal(redeemDup.status, 409);

  // Single-use code works once, fails for second user
  const redeemSingle = await api(db, env, 'POST', '/api/tickets/redeem', {
    token,
    body: { code: 'VIP1-XMAS-2026-ONLY' }
  });
  assert.equal(redeemSingle.status, 200);
  assert.equal(redeemSingle.json.pool_states.festival.tickets, 6);

  const reg2 = await api(db, env, 'POST', '/api/auth/register', {
    body: {
      dc_id: 'second_player',
      email: 'player2@example.com',
      password: 'Password222!'
    }
  });
  assert.equal(reg2.status, 201);
  const redeemSingle2 = await api(db, env, 'POST', '/api/tickets/redeem', {
    token: reg2.json.token,
    body: { code: 'VIP1-XMAS-2026-ONLY' }
  });
  assert.equal(redeemSingle2.status, 409);

  // 7. Draw 3 times on xmas_2026
  for (let i = 0; i < 3; i++) {
    const drawRes = await api(db, env, 'POST', '/api/events/xmas_2026/draw', { token });
    assert.equal(drawRes.status, 200);
    assert.ok(drawRes.json.draw.id);
    assert.equal(drawRes.json.pool_state.tickets, 6 - (i + 1));
  }

  // 8. Email update works before dispatch lock (with password verification)
  const badPwdPatch = await api(db, env, 'PATCH', '/api/me/email', {
    token,
    body: { email: 'newmail@example.com', password: 'WrongPassword' }
  });
  assert.equal(badPwdPatch.status, 401);

  const goodPatch = await api(db, env, 'PATCH', '/api/me/email', {
    token,
    body: { email: 'winner.real@example.com', password: 'MyStrongPassword!' }
  });
  assert.equal(goodPatch.status, 200);
  assert.equal(goodPatch.json.user.masked_email, 'win***@example.com');

  // 9. Enter dispatch lock window -> PATCH /api/me/email must return 423 Locked!
  const now = Math.floor(Date.now() / 1000);
  const adminLock = await api(db, env, 'PATCH', '/api/admin/events/xmas_2026', {
    adminKey: env.ADMIN_API_KEY,
    body: { status: 'COOLDOWN', dispatch_lock_at: now - 60, dispatch_at: now + 240 }
  });
  assert.equal(adminLock.status, 200);

  const meLocked = await api(db, env, 'GET', '/api/me', { token });
  assert.equal(meLocked.status, 200);
  assert.equal(meLocked.json.profile_locked, true);
  assert.match(meLocked.json.profile_lock_message, /x778888778@gmail\.com/);

  const patchLocked = await api(db, env, 'PATCH', '/api/me/email', {
    token,
    body: { email: 'blocked@example.com', password: 'MyStrongPassword!' }
  });
  assert.equal(patchLocked.status, 423);
  assert.match(patchLocked.json.error, /派信作業中暫停修改/);

  // 10. Verify cross-event festival inheritance when nye_2027 opens
  const unlockNye = await api(db, env, 'PATCH', '/api/admin/events/nye_2027', {
    adminKey: env.ADMIN_API_KEY,
    body: { status: 'OPEN' }
  });
  assert.equal(unlockNye.status, 200);

  const meAfterNye = await api(db, env, 'GET', '/api/me', { token });
  // User already had 3 tickets >= auto_refill_cap(1), so tickets stay 3!
  assert.equal(meAfterNye.json.pool_states.festival.tickets, 3);

  // 11. Verify cooldown email dispatcher skips gracefully without RESEND_API_KEY
  await db.run(`UPDATE events SET dispatch_at = ? WHERE id = 'xmas_2026'`, [now - 10]);
  // Ensure at least one PENDING_SEND draw exists for dispatch test
  const codeRow = await db.first(`SELECT id FROM prize_codes WHERE prize_id = 'xmas26_sr_point_card_300' AND status = 'AVAILABLE' LIMIT 1`);
  await db.run(`UPDATE prize_codes SET status = 'RESERVED', winner_user_id = ? WHERE id = ?`, [reg1.json.user.id, codeRow.id]);
  await db.run(
    `INSERT INTO draws (id, user_id, event_id, prize_id, prize_code_id, email_status, created_at)
     VALUES (?, ?, 'xmas_2026', 'xmas26_sr_point_card_300', ?, 'PENDING_SEND', ?)`,
    ['test-pending-draw', reg1.json.user.id, codeRow.id, now - 100]
  );

  const skipRes = await dispatchPendingEmails(db, env, now);
  assert.equal(skipRes.skipped, true);
  assert.ok(skipRes.pendingCount >= 1);

  // Mock fetch to verify Resend API integration marks SENT
  const origFetch = globalThis.fetch;
  let capturedPayload = null;
  globalThis.fetch = async (url, opts) => {
    capturedPayload = JSON.parse(opts.body);
    return new Response(JSON.stringify({ id: 'resend-msg-1' }), { status: 200 });
  };
  try {
    const sendRes = await dispatchPendingEmails(db, { ...env, RESEND_API_KEY: 're_test_123' }, now);
    assert.equal(sendRes.skipped, false);
    assert.ok(sendRes.sent >= 1);
    assert.equal(sendRes.failed, 0);
    assert.equal(capturedPayload.reply_to, 'x778888778@gmail.com');
    assert.match(capturedPayload.from, /santa@mail\.x778888778\.com/);
    assert.match(capturedPayload.html, /x778888778@gmail\.com/);

    const updatedDraw = await db.first(`SELECT email_status FROM draws WHERE id = 'test-pending-draw'`);
    assert.equal(updatedDraw.email_status, 'SENT');
    const updatedCode = await db.first(`SELECT status FROM prize_codes WHERE id = ?`, [codeRow.id]);
    assert.equal(updatedCode.status, 'SENT');
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('dynamic probability redistribution and atomic zero-oversell when limited prize depletes', async () => {
  const { db, env } = createTestEnv();
  await ensureInitialized(db);

  // xmas26_ssr_toshiba_microwave has stock=1; boost its weight to force selection
  await db.run(`UPDATE prizes SET base_weight = 100000 WHERE id = 'xmas26_ssr_toshiba_microwave'`);

  const reg = await api(db, env, 'POST', '/api/auth/register', {
    body: { dc_id: 'lucky_tester', email: 'lucky@example.com', password: 'Password123!' }
  });
  const token = reg.json.token;

  // Give user 5 tickets
  await db.run(`UPDATE user_pool_states SET tickets = 5 WHERE user_id = ?`, [reg.json.user.id]);

  // Draw 4 times: Microwave (stock=1) must be awarded at most ONCE, and then its effective_probability becomes 0%
  let ssrCount = 0;
  for (let i = 0; i < 4; i++) {
    const res = await api(db, env, 'POST', '/api/events/xmas_2026/draw', { token });
    assert.equal(res.status, 200);
    if (res.json.draw.prize_id === 'xmas26_ssr_toshiba_microwave') ssrCount++;
  }

  assert.equal(ssrCount, 1, 'Limited prize with stock=1 must never oversell');

  const poolAfter = await api(db, env, 'GET', '/api/events/xmas_2026/pool');
  const ssr = poolAfter.json.prizes.find((p) => p.id === 'xmas26_ssr_toshiba_microwave');
  assert.equal(ssr.in_stock, false);
  assert.equal(ssr.stock_status, 'SOLD_OUT');
  assert.equal(ssr.effective_probability, 0);

  const remainingSum = poolAfter.json.prizes.reduce((s, p) => s + p.effective_probability, 0);
  assert.ok(Math.abs(remainingSum - 100) < 0.1, `Remaining prizes should redistribute to 100%, got ${remainingSum}`);
});

test('PATCH /api/me/profile supports updating Discord ID, email, and password with verification', async () => {
  const { db, env } = createTestEnv();
  await ensureInitialized(db);

  const reg1 = await api(db, env, 'POST', '/api/auth/register', {
    body: { dc_id: 'origin_dc', email: 'origin@example.com', password: 'OldPassword1!' }
  });
  assert.equal(reg1.status, 201);
  let token = reg1.json.token;

  const reg2 = await api(db, env, 'POST', '/api/auth/register', {
    body: { dc_id: 'taken_dc', email: 'taken@example.com', password: 'Password2!' }
  });
  assert.equal(reg2.status, 201);

  // Reject duplicate Discord ID
  const dupDc = await api(db, env, 'PATCH', '/api/me/profile', {
    token,
    body: { dc_id: 'taken_dc', current_password: 'OldPassword1!' }
  });
  assert.equal(dupDc.status, 409);

  // Update Discord ID + Email + Password in profile endpoint
  const upd = await api(db, env, 'PATCH', '/api/me/profile', {
    token,
    body: {
      dc_id: 'renamed_dc',
      email: 'renamed.mail@example.com',
      new_password: 'NewPassword2!',
      current_password: 'OldPassword1!'
    }
  });
  assert.equal(upd.status, 200);
  assert.equal(upd.json.user.dc_id, 'renamed_dc');
  assert.equal(upd.json.user.masked_email, 'ren***@example.com');
  assert.ok(upd.json.token);

  // Old password should no longer work
  const oldLogin = await api(db, env, 'POST', '/api/auth/login', {
    body: { identifier: 'renamed_dc', password: 'OldPassword1!' }
  });
  assert.equal(oldLogin.status, 401);

  // New Discord ID + New password works
  const newLogin = await api(db, env, 'POST', '/api/auth/login', {
    body: { identifier: 'renamed_dc', password: 'NewPassword2!' }
  });
  assert.equal(newLogin.status, 200);
});


