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

const IN_XMAS_WINDOW_MS = Date.parse('2026-12-25T12:00:00+08:00');

async function api(db, env, method, path, { body, token, adminKey, nowMs = IN_XMAS_WINDOW_MS } = {}) {
  const headers = new Headers();
  if (body !== undefined) headers.set('Content-Type', 'application/json');
  if (token) headers.set('Authorization', `Bearer ${token}`);
  if (adminKey) headers.set('X-Admin-Key', adminKey);

  const req = new Request(`https://api.test${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  const res = await handleApiRequest(req, env, db, { nowMs });
  const contentType = res.headers.get('Content-Type') || '';
  const json = contentType.includes('application/json') ? await res.json() : null;
  return { status: res.status, headers: res.headers, json };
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

  // 1. /api/time and /api/init (tested during 2026-12-24 Taiwan time window)
  const timeRes = await api(db, env, 'GET', '/api/time');
  assert.equal(timeRes.status, 200);
  assert.ok(timeRes.json.serverTime > 1700000000);

  const initRes = await api(db, env, 'GET', '/api/init');
  assert.equal(initRes.status, 200);
  assert.equal(initRes.json.events.length, 2);
  assert.equal(initRes.json.events[0].id, 'xmas_2026');
  assert.equal(initRes.json.events[0].name, '2026 年終活動抽獎');
  assert.equal(initRes.json.events[0].status, 'OPEN');
  assert.equal(initRes.json.events[1].id, 'cny_2027');
  assert.equal(initRes.json.events[1].name, '2027 新春卡池');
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

  // 5. Locked event (cny_2027) cannot be drawn
  const lockedDraw = await api(db, env, 'POST', '/api/events/cny_2027/draw', { token });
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
  const now = Math.floor(IN_XMAS_WINDOW_MS / 1000);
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

  // 10. Verify cross-event festival inheritance when cny_2027 opens
  const unlockCny = await api(db, env, 'PATCH', '/api/admin/events/cny_2027', {
    adminKey: env.ADMIN_API_KEY,
    body: { status: 'OPEN' }
  });
  assert.equal(unlockCny.status, 200);

  const meAfterCny = await api(db, env, 'GET', '/api/me', { token });
  // Preserves 3 unused festival tickets + grants 1 one-time free ticket for the newly opened cny_2027 event = 4
  assert.equal(meAfterCny.json.pool_states.festival.tickets, 4);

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

test('Taiwan time (+08:00) 12/24 22:00 ~ 12/25 23:59:59 window, no midnight refill, 12/26 00:00 lock & 00:15 dispatch', async () => {
  const { db, env } = createTestEnv();
  await ensureInitialized(db);

  const preOpenMs = Date.parse('2026-12-24T21:59:59+08:00');
  const exactOpenMs = Date.parse('2026-12-24T22:00:00+08:00');
  const afterMidnightMs = Date.parse('2026-12-25T00:05:00+08:00');
  const exactLastSecMs = Date.parse('2026-12-25T23:59:59+08:00');
  const profileLockMs = Date.parse('2026-12-26T00:00:00+08:00');
  const beforeDispatchMs = Date.parse('2026-12-26T00:14:59+08:00');
  const exactDispatchMs = Date.parse('2026-12-26T00:15:00+08:00');

  // 1. Before 12/24 22:00+08:00 -> UPCOMING, draw blocked, registration/binding & 1-time ticket grant allowed
  const initPre = await api(db, env, 'GET', '/api/init', { nowMs: preOpenMs });
  assert.equal(initPre.json.events[0].status, 'UPCOMING');
  assert.equal(initPre.json.events[0].draw_open, false);
  assert.equal(initPre.json.events[0].profile_lock_at, Math.floor(profileLockMs / 1000));
  assert.equal(initPre.json.events[0].email_dispatch_at, Math.floor(exactDispatchMs / 1000));

  const reg = await api(db, env, 'POST', '/api/auth/register', {
    nowMs: preOpenMs,
    body: { dc_id: 'early_bird', email: 'early@example.com', password: 'Password123!' }
  });
  assert.equal(reg.status, 201);
  assert.equal(reg.json.pool_states.festival.tickets, 1);

  const preDraw = await api(db, env, 'POST', '/api/events/xmas_2026/draw', {
    token: reg.json.token,
    nowMs: preOpenMs
  });
  assert.equal(preDraw.status, 403);

  // 2. Exact 2026-12-24T22:00:00+08:00 -> OPEN and draw consumes the 1 fixed free ticket!
  const initOpen = await api(db, env, 'GET', '/api/init', { nowMs: exactOpenMs });
  assert.equal(initOpen.json.events[0].status, 'OPEN');
  assert.equal(initOpen.json.events[0].draw_open, true);

  const drawAtOpen = await api(db, env, 'POST', '/api/events/xmas_2026/draw', {
    token: reg.json.token,
    nowMs: exactOpenMs
  });
  assert.equal(drawAtOpen.status, 200);
  assert.equal(drawAtOpen.json.pool_state.tickets, 0);

  // 3. Cross midnight to 2026-12-25T00:05:00+08:00 -> MUST NOT auto-refill! Tickets stay 0!
  const meAfterMidnight = await api(db, env, 'GET', '/api/me', {
    token: reg.json.token,
    nowMs: afterMidnightMs
  });
  assert.equal(meAfterMidnight.json.pool_states.festival.tickets, 0, 'No daily 00:00 refill allowed');

  const drawNoTicket = await api(db, env, 'POST', '/api/events/xmas_2026/draw', {
    token: reg.json.token,
    nowMs: afterMidnightMs
  });
  assert.equal(drawNoTicket.status, 400);

  // 4. Extra tickets ONLY via 16-char code redemption; draw succeeds on exact last second 12/25 23:59:59+08:00
  const redeem = await api(db, env, 'POST', '/api/tickets/redeem', {
    token: reg.json.token,
    nowMs: afterMidnightMs,
    body: { code: 'FEST-2026-LUCK-STAR' }
  });
  assert.equal(redeem.status, 200);
  assert.equal(redeem.json.pool_states.festival.tickets, 1);

  const drawAtLastSec = await api(db, env, 'POST', '/api/events/xmas_2026/draw', {
    token: reg.json.token,
    nowMs: exactLastSecMs
  });
  assert.equal(drawAtLastSec.status, 200);

  // 5. At 2026-12-26T00:00:00+08:00 -> COOLDOWN, draw blocked, AND email/profile edit locked (423)!
  const initLock = await api(db, env, 'GET', '/api/init', { nowMs: profileLockMs });
  assert.equal(initLock.json.events[0].status, 'COOLDOWN');
  assert.equal(initLock.json.events[0].draw_open, false);

  const drawAfterClose = await api(db, env, 'POST', '/api/events/xmas_2026/draw', {
    token: reg.json.token,
    nowMs: profileLockMs
  });
  assert.equal(drawAfterClose.status, 403);

  const lockEmailEdit = await api(db, env, 'PATCH', '/api/me/profile', {
    token: reg.json.token,
    nowMs: profileLockMs,
    body: { email: 'latechange@example.com', current_password: 'Password123!' }
  });
  assert.equal(lockEmailEdit.status, 423);

  // 6. Verify Resend dispatch does NOT send at 00:14:59+08:00, and DOES send at 00:15:00+08:00 with reply_to
  const codeRow = await db.first(`SELECT id FROM prize_codes WHERE prize_id = 'xmas26_r_711_50' AND status = 'AVAILABLE' LIMIT 1`);
  await db.run(`UPDATE prize_codes SET status = 'RESERVED', winner_user_id = ? WHERE id = ?`, [reg.json.user.id, codeRow.id]);
  await db.run(
    `INSERT INTO draws (id, user_id, event_id, prize_id, prize_code_id, email_status, created_at)
     VALUES (?, ?, 'xmas_2026', 'xmas26_r_711_50', ?, 'PENDING_SEND', ?)`,
    ['schedule-dispatch-draw', reg.json.user.id, codeRow.id, Math.floor(exactOpenMs / 1000)]
  );

  const origFetch = globalThis.fetch;
  let capturedReplyTo = null;
  globalThis.fetch = async (url, opts) => {
    const payload = JSON.parse(opts.body);
    capturedReplyTo = payload.reply_to;
    return new Response(JSON.stringify({ id: 'resend-sched-1' }), { status: 200 });
  };
  try {
    const tooEarly = await dispatchPendingEmails(
      db,
      { ...env, RESEND_API_KEY: 're_test_123' },
      Math.floor(beforeDispatchMs / 1000)
    );
    assert.equal(tooEarly.processed, 0, 'Must not dispatch before 2026-12-26T00:15:00+08:00');

    const onTime = await dispatchPendingEmails(
      db,
      { ...env, RESEND_API_KEY: 're_test_123' },
      Math.floor(exactDispatchMs / 1000)
    );
    assert.ok(onTime.sent >= 1);
    assert.equal(capturedReplyTo, 'x778888778@gmail.com');
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('POST /api/admin/reset-event wipes draws/queue/luck/grants/tickets, restores stock, and requires force:true after draw_start_at', async () => {
  const { db, env } = createTestEnv();
  await ensureInitialized(db);

  const preOpenMs = Date.parse('2026-12-20T12:00:00+08:00');
  const afterStartMs = Date.parse('2026-12-24T22:30:00+08:00');

  // Create test user, redeem code, and draw limited prize
  const reg = await api(db, env, 'POST', '/api/auth/register', {
    nowMs: afterStartMs,
    body: { dc_id: 'qa_tester', email: 'qa@example.com', password: 'Password123!' }
  });
  const token = reg.json.token;

  await api(db, env, 'POST', '/api/tickets/redeem', {
    token,
    nowMs: afterStartMs,
    body: { code: 'XMAS-2026-LIVE-GIFT' }
  });
  await db.run(`UPDATE prizes SET base_weight = 100000 WHERE id = 'xmas26_ssr_toshiba_microwave'`);
  await api(db, env, 'POST', '/api/events/xmas_2026/draw', { token, nowMs: afterStartMs });
  await api(db, env, 'POST', '/api/events/xmas_2026/draw', { token, nowMs: afterStartMs });

  const poolBeforeReset = await api(db, env, 'GET', '/api/events/xmas_2026/pool', { nowMs: afterStartMs });
  const mwBefore = poolBeforeReset.json.prizes.find((p) => p.id === 'xmas26_ssr_toshiba_microwave');
  assert.equal(mwBefore.remaining_stock, 0);

  // 1. Unauthorized without admin key
  const unauth = await api(db, env, 'POST', '/api/admin/reset-event', {
    nowMs: preOpenMs,
    body: { event_id: 'xmas_2026' }
  });
  assert.equal(unauth.status, 401);

  // 2. After draw_start_at WITHOUT force: true -> 409 Conflict!
  const blockedReset = await api(db, env, 'POST', '/api/admin/reset-event', {
    adminKey: env.ADMIN_API_KEY,
    nowMs: afterStartMs,
    body: { event_id: 'xmas_2026' }
  });
  assert.equal(blockedReset.status, 409);
  assert.equal(blockedReset.json.code, 'RESET_REQUIRES_FORCE');

  // 3. Before draw_start_at WITHOUT force -> succeeds and clears grants too!
  const preReset = await api(db, env, 'POST', '/api/admin/reset-event', {
    adminKey: env.ADMIN_API_KEY,
    nowMs: preOpenMs,
    body: { event_id: 'xmas_2026' }
  });
  assert.equal(preReset.status, 200);
  assert.equal(preReset.json.ok, true);
  assert.equal(preReset.json.draws_deleted, 2);
  assert.equal(preReset.json.ticket_grants_cleared, 1);

  // Verify stock restored to 1, draws empty, grants cleared, pool states cleared
  const poolAfterReset = await api(db, env, 'GET', '/api/events/xmas_2026/pool', { nowMs: preOpenMs });
  const mwAfter = poolAfterReset.json.prizes.find((p) => p.id === 'xmas26_ssr_toshiba_microwave');
  assert.equal(mwAfter.remaining_stock, 1);

  const grantsLeft = await db.first(`SELECT COUNT(*) AS cnt FROM user_event_ticket_grants WHERE event_id = 'xmas_2026'`);
  assert.equal(Number(grantsLeft.cnt), 0);

  // 4. After draw_start_at WITH force: true -> succeeds!
  const forcedReset = await api(db, env, 'POST', '/api/admin/reset-event', {
    adminKey: env.ADMIN_API_KEY,
    nowMs: afterStartMs,
    body: { event_id: 'xmas_2026', force: true }
  });
  assert.equal(forcedReset.status, 200);
  assert.equal(forcedReset.json.forced, true);
});

test('Discord OAuth2 login, dual-guild (404/403 fallback) & joined_at verification, and binding flow', async () => {
  const { db, env } = createTestEnv();
  await ensureInitialized(db);

  const discordEnv = {
    ...env,
    FRONTEND_URL: 'https://festive-gacha.pages.dev',
    DISCORD_CLIENT_ID: '1194833583823663177',
    DISCORD_CLIENT_SECRET: 'mock-discord-secret',
    DISCORD_BOT_TOKEN: 'mock-discord-bot-token',
    DISCORD_REDIRECT_URI: 'https://festive-gacha-api.zhtttttt.workers.dev/api/auth/discord/callback',
    DISCORD_GUILD_IDS: '1022940604461756546,1404112164343779358',
    DISCORD_JOINED_BEFORE: '2026-12-20T23:59:59+08:00'
  };

  const preOpenMs = Date.parse('2026-12-18T10:00:00+08:00');

  // 1. Direct manual register blocked when Discord OAuth2 is active
  const directReg = await api(db, discordEnv, 'POST', '/api/auth/register', {
    nowMs: preOpenMs,
    body: { dc_id: 'bypass_user', email: 'bypass@example.com', password: 'Password123!' }
  });
  assert.equal(directReg.status, 403);

  // 2. GET /api/auth/discord/login redirects to Discord with scope=identify ONLY
  const loginRedirect = await api(db, discordEnv, 'GET', '/api/auth/discord/login', { nowMs: preOpenMs });
  assert.equal(loginRedirect.status, 302);
  const authUrl = new URL(loginRedirect.headers.get('Location'));
  assert.equal(authUrl.origin, 'https://discord.com');
  assert.equal(authUrl.searchParams.get('client_id'), '1194833583823663177');
  assert.equal(authUrl.searchParams.get('scope'), 'identify');
  const validState = authUrl.searchParams.get('state');
  assert.ok(validState);

  const origFetch = globalThis.fetch;
  let mockScenario = 'NOT_IN_GUILD';

  globalThis.fetch = async (url) => {
    const s = String(url);
    if (s.endsWith('/oauth2/token')) {
      return new Response(JSON.stringify({ access_token: 'mock-access-token' }), { status: 200 });
    }
    if (s.endsWith('/users/@me')) {
      return new Response(
        JSON.stringify({ id: '998877665544332211', username: 'festive_fan', global_name: '聖誕小精靈' }),
        { status: 200 }
      );
    }
    if (s.includes('/guilds/1022940604461756546/members/998877665544332211')) {
      if (mockScenario === 'TOO_LATE') {
        return new Response(JSON.stringify({ joined_at: '2026-12-21T00:00:01+08:00' }), { status: 200 });
      }
      if (mockScenario === 'GUILD1_403_GUILD2_OK' || mockScenario === 'GUILD1_403_GUILD2_404') {
        return new Response('Missing Access', { status: 403 });
      }
      return new Response('Not Found', { status: 404 });
    }
    if (s.includes('/guilds/1404112164343779358/members/998877665544332211')) {
      if (mockScenario === 'GUILD1_403_GUILD2_OK') {
        return new Response(JSON.stringify({ joined_at: '2026-12-10T08:00:00+08:00', nick: '跨年小精靈' }), {
          status: 200
        });
      }
      return new Response('Not Found', { status: 404 });
    }
    return new Response('Unexpected URL', { status: 500 });
  };

  try {
    // Case A: 403 on guild 1 + 404 on guild 2 -> cleanly continues and rejects with NOT_IN_GUILD message
    mockScenario = 'GUILD1_403_GUILD2_404';
    const cbNotInGuild = await api(
      db,
      discordEnv,
      'GET',
      `/api/auth/discord/callback?code=abc&state=${encodeURIComponent(validState)}`,
      { nowMs: preOpenMs }
    );
    assert.equal(cbNotInGuild.status, 302);
    const hashA = new URLSearchParams(new URL(cbNotInGuild.headers.get('Location')).hash.slice(1));
    assert.equal(hashA.get('discord_error'), '僅限指定 Discord 社群成員參加');

    // Case B: Found in guild 1, but joined_at after threshold -> rejected with exact message
    mockScenario = 'TOO_LATE';
    const cbTooLate = await api(
      db,
      discordEnv,
      'GET',
      `/api/auth/discord/callback?code=abc&state=${encodeURIComponent(validState)}`,
      { nowMs: preOpenMs }
    );
    assert.equal(cbTooLate.status, 302);
    const hashB = new URLSearchParams(new URL(cbTooLate.headers.get('Location')).hash.slice(1));
    assert.equal(hashB.get('discord_error'), '入群時間未達活動門檻');

    // Case C: 403 on guild 1 -> continues to guild 2 and qualifies!
    mockScenario = 'GUILD1_403_GUILD2_OK';
    const cbOk = await api(
      db,
      discordEnv,
      'GET',
      `/api/auth/discord/callback?code=abc&state=${encodeURIComponent(validState)}`,
      { nowMs: preOpenMs }
    );
    assert.equal(cbOk.status, 302);
    const hashC = new URLSearchParams(new URL(cbOk.headers.get('Location')).hash.slice(1));
    const bindToken = hashC.get('discord_bind');
    assert.ok(bindToken);
    assert.equal(hashC.get('dc_id'), '998877665544332211');
    assert.equal(hashC.get('dc_name'), '跨年小精靈');

    // Case D: Complete binding before 12/24 -> creates account & grants 1 free ticket
    const completeRes = await api(db, discordEnv, 'POST', '/api/auth/discord/complete', {
      nowMs: preOpenMs,
      body: { bind_token: bindToken, email: 'member.real@gmail.com', password: 'MySecretPassword!' }
    });
    assert.equal(completeRes.status, 201);
    assert.equal(completeRes.json.user.dc_id, '998877665544332211');
    assert.equal(completeRes.json.user.dc_username, '跨年小精靈');
    assert.equal(completeRes.json.pool_states.festival.tickets, 1);

    // Case E: Already bound user returns via Discord OAuth2 -> directly logs in with session token!
    const cbReturning = await api(
      db,
      discordEnv,
      'GET',
      `/api/auth/discord/callback?code=abc&state=${encodeURIComponent(validState)}`,
      { nowMs: preOpenMs }
    );
    assert.equal(cbReturning.status, 302);
    const hashE = new URLSearchParams(new URL(cbReturning.headers.get('Location')).hash.slice(1));
    assert.ok(hashE.get('discord_token'));
    assert.equal(hashE.get('discord_bind'), null);
  } finally {
    globalThis.fetch = origFetch;
  }
});



