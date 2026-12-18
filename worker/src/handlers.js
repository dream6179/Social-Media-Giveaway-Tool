// HTTP API route handlers for public, authenticated, and admin endpoints

import {
  hashPassword,
  verifyPassword,
  normalizeEmail,
  isValidEmail,
  isValidDiscordId,
  maskEmail,
  signJwt,
  verifyJwt,
  normalizeTicketCode
} from './auth.js';
import {
  LUCK_MAX,
  getLuckMultiplier,
  getEventPrizesWithStock,
  resolveEventRuntimeStatus,
  ensureAutoRefillForOpenEvents,
  isEventInDispatchLock,
  getUserDispatchLockInfo,
  resetEventTestData,
  performGachaDraw
} from './gacha.js';
import {
  getDiscordConfig,
  isDiscordOAuthEnabled,
  isDiscordOAuthFullyConfigured,
  sanitizeReturnTo,
  buildDiscordAuthorizeUrl,
  exchangeDiscordCode,
  fetchDiscordUser,
  verifyDiscordGuildMembership
} from './discord.js';
import { dispatchPendingEmails } from './email.js';

export function jsonResponse(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...extraHeaders
    }
  });
}

async function readJsonBody(request) {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

function getJwtSecret(env) {
  return env.JWT_SECRET || 'dev-festive-gacha-jwt-secret-change-in-production';
}

function getSupportEmail(env) {
  return env.SUPPORT_EMAIL || env.MAIL_REPLY_TO || 'x778888778@gmail.com';
}

async function authenticateRequest(request, env, db) {
  const authHeader = request.headers.get('Authorization') || '';
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!match) return null;

  const payload = await verifyJwt(match[1].trim(), getJwtSecret(env));
  if (!payload || !payload.sub) return null;

  const user = await db.first(`SELECT * FROM users WHERE id = ?`, [payload.sub]);
  return user || null;
}

function checkAdminAuth(request, env) {
  const configuredKey = env.ADMIN_API_KEY;
  if (!configuredKey) return false;
  const provided = request.headers.get('X-Admin-Key') || '';
  return provided.length > 0 && provided === configuredKey;
}

async function buildUserProfilePayload(db, user, now, supportEmail) {
  await ensureAutoRefillForOpenEvents(db, user.id, now);

  const states = await db.query(
    `SELECT pool_category, tickets, luck_points, last_refill_event_id, updated_at
     FROM user_pool_states
     WHERE user_id = ?`,
    [user.id]
  );

  const poolStates = {};
  for (const s of states) {
    poolStates[s.pool_category] = {
      pool_category: s.pool_category,
      tickets: Number(s.tickets || 0),
      luck_points: Number(s.luck_points || 0),
      luck_max: LUCK_MAX,
      luck_multiplier: getLuckMultiplier(s.luck_points),
      last_refill_event_id: s.last_refill_event_id,
      updated_at: Number(s.updated_at || 0)
    };
  }

  const draws = await db.query(
    `SELECT
       d.id,
       d.event_id,
       e.name AS event_name,
       d.prize_id,
       p.tier,
       p.name AS prize_name,
       p.description AS prize_description,
       p.is_grand_prize,
       p.is_unlimited,
       d.email_status,
       d.sent_at,
       d.created_at,
       pc.code AS prize_code
     FROM draws d
     JOIN events e ON e.id = d.event_id
     JOIN prizes p ON p.id = d.prize_id
     LEFT JOIN prize_codes pc ON pc.id = d.prize_code_id
     WHERE d.user_id = ?
     ORDER BY d.created_at DESC
     LIMIT 100`,
    [user.id]
  );

  const lockInfo = await getUserDispatchLockInfo(db, user.id, now, supportEmail);

  return {
    user: {
      id: user.id,
      dc_id: user.dc_id,
      dc_username: user.dc_username || null,
      dc_avatar: user.dc_avatar || null,
      dc_verified: Boolean(user.dc_verified_guild_id),
      masked_email: maskEmail(user.email),
      created_at: Number(user.created_at)
    },
    pool_states: poolStates,
    draws: draws.map((d) => ({
      id: d.id,
      event_id: d.event_id,
      event_name: d.event_name,
      prize_id: d.prize_id,
      tier: d.tier,
      prize_name: d.prize_name,
      prize_description: d.prize_description || '',
      is_grand_prize: Number(d.is_grand_prize) === 1,
      is_unlimited: Number(d.is_unlimited) === 1,
      email_status: d.email_status,
      prize_code: d.email_status === 'SENT' ? (d.prize_code || null) : null,
      sent_at: d.sent_at ? Number(d.sent_at) : null,
      created_at: Number(d.created_at)
    })),
    profile_locked: lockInfo.locked,
    profile_lock_events: lockInfo.events,
    profile_lock_message: lockInfo.message
  };
}

function serializeEvent(ev, dispatchLocked, now) {
  const runtime = resolveEventRuntimeStatus(ev, now);
  const lockAt = ev.dispatch_lock_at != null ? Number(ev.dispatch_lock_at) : null;
  const dispatchAt = ev.dispatch_at != null ? Number(ev.dispatch_at) : null;
  return {
    id: ev.id,
    name: ev.name,
    pool_category: ev.pool_category,
    theme_key: ev.theme_key,
    status: runtime.effectiveStatus,
    raw_status: ev.status,
    phase: runtime.phase,
    draw_open: runtime.drawOpen,
    auto_refill_cap: Number(ev.auto_refill_cap || 0),
    draw_start_at: ev.draw_start_at != null ? Number(ev.draw_start_at) : null,
    draw_end_at: ev.draw_end_at != null ? Number(ev.draw_end_at) : null,
    dispatch_lock_at: lockAt,
    profile_lock_at: lockAt,
    dispatch_at: dispatchAt,
    email_dispatch_at: dispatchAt,
    dispatch_locked: dispatchLocked,
    sort_order: Number(ev.sort_order || 0)
  };
}

function redirectToFrontend(returnTo, hashParams) {
  const hash = new URLSearchParams(hashParams).toString();
  return new Response(null, {
    status: 302,
    headers: {
      Location: `${returnTo}/#${hash}`,
      'Cache-Control': 'no-store'
    }
  });
}

export async function handleApiRequest(request, env, db, options = {}) {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method.toUpperCase();
  const nowMs = options.nowMs !== undefined ? Number(options.nowMs) : Date.now();
  const now = Math.floor(nowMs / 1000);
  const supportEmail = getSupportEmail(env);

  // 1. GET /api/time — lightweight server time sync
  if (method === 'GET' && path === '/api/time') {
    return jsonResponse({
      serverTime: now,
      serverTimeMs: nowMs
    });
  }

  // 2. GET /api/init — server time + all events & lock status
  if (method === 'GET' && path === '/api/init') {
    const events = await db.query(`SELECT * FROM events ORDER BY sort_order ASC, id ASC`);
    const resultEvents = [];
    for (const ev of events) {
      const dispatchLocked = await isEventInDispatchLock(db, ev, now);
      resultEvents.push(serializeEvent(ev, dispatchLocked, now));
    }
    return jsonResponse({
      serverTime: now,
      serverTimeMs: nowMs,
      supportEmail,
      discord_oauth_enabled: isDiscordOAuthEnabled(env),
      discord_oauth_required: isDiscordOAuthFullyConfigured(env),
      events: resultEvents
    });
  }

  // 3. GET /api/events/:eventId/pool — public prize pool with dynamic odds & stock status
  const poolMatch = path.match(/^\/api\/events\/([^/]+)\/pool$/);
  if (method === 'GET' && poolMatch) {
    const eventId = decodeURIComponent(poolMatch[1]);
    const event = await db.first(`SELECT * FROM events WHERE id = ?`, [eventId]);
    if (!event) {
      return jsonResponse({ error: '找不到指定的活動卡池' }, 404);
    }

    let luckPoints = 0;
    const maybeUser = await authenticateRequest(request, env, db);
    if (maybeUser) {
      const state = await db.first(
        `SELECT luck_points FROM user_pool_states WHERE user_id = ? AND pool_category = ?`,
        [maybeUser.id, event.pool_category]
      );
      luckPoints = Number(state?.luck_points || 0);
    }

    const prizes = await getEventPrizesWithStock(db, event.id, luckPoints);
    const dispatchLocked = await isEventInDispatchLock(db, event, now);

    return jsonResponse({
      serverTime: now,
      event: serializeEvent(event, dispatchLocked, now),
      prizes
    });
  }

  // 3b. GET /api/auth/discord/login — redirect user to Discord OAuth2 (scope: identify only)
  if (method === 'GET' && path === '/api/auth/discord/login') {
    if (!isDiscordOAuthEnabled(env)) {
      return jsonResponse({ error: 'Discord OAuth2 尚未設定 DISCORD_CLIENT_ID 或 DISCORD_REDIRECT_URI' }, 503);
    }

    const returnTo = sanitizeReturnTo(url.searchParams.get('return_to'), env);
    const stateToken = await signJwt(
      {
        purpose: 'discord_oauth_state',
        nonce: crypto.randomUUID(),
        return_to: returnTo
      },
      getJwtSecret(env),
      60 * 10
    );

    const authorizeUrl = buildDiscordAuthorizeUrl(env, stateToken);
    return new Response(null, {
      status: 302,
      headers: {
        Location: authorizeUrl,
        'Cache-Control': 'no-store'
      }
    });
  }

  // 3c. GET /api/auth/discord/callback — exchange code, verify guild membership & joined_at, redirect to frontend
  if (method === 'GET' && path === '/api/auth/discord/callback') {
    const cfg = getDiscordConfig(env);
    const rawState = url.searchParams.get('state') || '';
    const statePayload = await verifyJwt(rawState, getJwtSecret(env));
    const returnTo =
      statePayload && statePayload.purpose === 'discord_oauth_state'
        ? sanitizeReturnTo(statePayload.return_to, env)
        : cfg.frontendUrl;

    if (!statePayload || statePayload.purpose !== 'discord_oauth_state') {
      return redirectToFrontend(returnTo, { discord_error: 'Discord 授權驗證已逾時或無效，請重新登入' });
    }

    const oauthError = url.searchParams.get('error');
    const code = url.searchParams.get('code');
    if (oauthError || !code) {
      return redirectToFrontend(returnTo, { discord_error: '已取消 Discord 授權登入' });
    }

    if (!isDiscordOAuthFullyConfigured(env)) {
      return redirectToFrontend(returnTo, {
        discord_error: '伺服器尚未完成 Discord OAuth2 金鑰設定，請聯繫管理員'
      });
    }

    let discordUser;
    try {
      const tokenData = await exchangeDiscordCode(env, code);
      if (!tokenData || !tokenData.access_token) {
        return redirectToFrontend(returnTo, { discord_error: '無法取得 Discord 授權憑證，請重新登入' });
      }
      discordUser = await fetchDiscordUser(tokenData.access_token);
    } catch (err) {
      console.error('[Discord OAuth Callback] Exchange/user error:', err);
      return redirectToFrontend(returnTo, { discord_error: '與 Discord 驗證連線失敗，請稍後再試' });
    }

    const discordUserId = String(discordUser?.id || '').trim();
    if (!discordUserId) {
      return redirectToFrontend(returnTo, { discord_error: '無法讀取你的 Discord 使用者 ID' });
    }

    // Verify membership across allowed guilds & joined_at threshold
    const membership = await verifyDiscordGuildMembership(env, discordUserId);
    if (!membership.ok) {
      return redirectToFrontend(returnTo, { discord_error: membership.message });
    }

    const displayName =
      membership.nick ||
      discordUser.global_name ||
      discordUser.username ||
      discordUserId;
    const avatarUrl = discordUser.avatar
      ? `https://cdn.discordapp.com/avatars/${discordUserId}/${discordUser.avatar}.png`
      : null;

    // Check if this Discord user is already bound to an account
    const existingUser = await db.first(`SELECT * FROM users WHERE dc_id = ? LIMIT 1`, [discordUserId]);
    if (existingUser) {
      await db.run(
        `UPDATE users
         SET dc_username = ?, dc_avatar = ?, dc_verified_guild_id = ?, dc_joined_at = ?, updated_at = ?
         WHERE id = ?`,
        [displayName, avatarUrl, membership.guildId, membership.joinedAt, now, existingUser.id]
      );
      await ensureAutoRefillForOpenEvents(db, existingUser.id, now);
      const sessionToken = await signJwt({ sub: existingUser.id, dc_id: existingUser.dc_id }, getJwtSecret(env));
      return redirectToFrontend(returnTo, { discord_token: sessionToken });
    }

    // Verified new member -> issue 15-min bind token to complete email + password binding
    const bindToken = await signJwt(
      {
        purpose: 'discord_bind',
        dc_id: discordUserId,
        dc_username: displayName,
        dc_avatar: avatarUrl,
        dc_verified_guild_id: membership.guildId,
        dc_joined_at: membership.joinedAt
      },
      getJwtSecret(env),
      60 * 15
    );

    return redirectToFrontend(returnTo, {
      discord_bind: bindToken,
      dc_id: discordUserId,
      dc_name: displayName
    });
  }

  // 3d. POST /api/auth/discord/complete — complete email + custom password binding after Discord guild verification
  if (method === 'POST' && path === '/api/auth/discord/complete') {
    const body = await readJsonBody(request);
    if (!body) return jsonResponse({ error: '請提供正確的 JSON 格式' }, 400);

    const bindToken = String(body.bind_token || '').trim();
    const email = String(body.email || '').trim().toLowerCase();
    const password = String(body.password || '');

    const bindPayload = await verifyJwt(bindToken, getJwtSecret(env));
    if (!bindPayload || bindPayload.purpose !== 'discord_bind' || !bindPayload.dc_id) {
      return jsonResponse({ error: 'Discord 綁定憑證已逾時或無效，請重新使用 Discord 登入' }, 401);
    }

    if (!isValidEmail(email)) {
      return jsonResponse({ error: '請輸入有效的收件用電子信箱' }, 400);
    }
    if (password.length < 6 || password.length > 128) {
      return jsonResponse({ error: '自訂密碼長度須介於 6 至 128 字元之間' }, 400);
    }

    const dcId = String(bindPayload.dc_id).trim();
    const normalizedEmail = normalizeEmail(email);

    const dupDc = await db.first(`SELECT id FROM users WHERE LOWER(dc_id) = LOWER(?)`, [dcId]);
    if (dupDc) {
      return jsonResponse({ error: '此 Discord 帳號已完成綁定，請直接使用 Discord 登入' }, 409);
    }

    const dupEmail = await db.first(
      `SELECT id FROM users WHERE email = ? OR normalized_email = ?`,
      [email, normalizedEmail]
    );
    if (dupEmail) {
      return jsonResponse({ error: '此信箱（或其 Gmail 別名）已註冊過帳號，為維護抽獎公平禁止重複綁定' }, 409);
    }

    const { hash, salt } = await hashPassword(password);
    const userId = crypto.randomUUID();

    try {
      await db.run(
        `INSERT INTO users (
           id, dc_id, dc_username, dc_avatar, dc_verified_guild_id, dc_joined_at,
           email, normalized_email, password_hash, password_salt, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          userId,
          dcId,
          bindPayload.dc_username || null,
          bindPayload.dc_avatar || null,
          bindPayload.dc_verified_guild_id || null,
          bindPayload.dc_joined_at || null,
          email,
          normalizedEmail,
          hash,
          salt,
          now,
          now
        ]
      );
    } catch {
      return jsonResponse({ error: '帳號或信箱已被使用，請直接登入' }, 409);
    }

    const user = await db.first(`SELECT * FROM users WHERE id = ?`, [userId]);
    const token = await signJwt({ sub: userId, dc_id: dcId }, getJwtSecret(env));
    const profile = await buildUserProfilePayload(db, user, now, supportEmail);

    return jsonResponse({ token, message: 'Discord 資格驗證與信箱綁定完成！', ...profile }, 201);
  }

  // 4. POST /api/auth/register
  if (method === 'POST' && path === '/api/auth/register') {
    if (isDiscordOAuthFullyConfigured(env)) {
      return jsonResponse(
        {
          error: '本活動已啟用 Discord 社群資格驗證，請點擊「使用 Discord 帳號登入」完成驗證並綁定信箱！',
          code: 'DISCORD_OAUTH_REQUIRED'
        },
        403
      );
    }

    const body = await readJsonBody(request);
    if (!body) return jsonResponse({ error: '請提供正確的 JSON 格式' }, 400);

    const dcId = String(body.dc_id || '').trim();
    const email = String(body.email || '').trim().toLowerCase();
    const password = String(body.password || '');

    if (!isValidDiscordId(dcId)) {
      return jsonResponse({ error: '請輸入有效的 Discord ID（2 至 64 字元，不可含空白）' }, 400);
    }
    if (!isValidEmail(email)) {
      return jsonResponse({ error: '請輸入有效的收件用電子信箱' }, 400);
    }
    if (password.length < 6 || password.length > 128) {
      return jsonResponse({ error: '自訂密碼長度須介於 6 至 128 字元之間' }, 400);
    }

    const normalizedEmail = normalizeEmail(email);

    // Anti-smurf uniqueness check (dc_id, email, normalized_email)
    const dupDc = await db.first(`SELECT id FROM users WHERE LOWER(dc_id) = LOWER(?)`, [dcId]);
    if (dupDc) {
      return jsonResponse({ error: '此 Discord ID 已被註冊，請直接登入或確認帳號' }, 409);
    }

    const dupEmail = await db.first(
      `SELECT id FROM users WHERE email = ? OR normalized_email = ?`,
      [email, normalizedEmail]
    );
    if (dupEmail) {
      return jsonResponse({ error: '此信箱（或其 Gmail 別名）已註冊過帳號，為維護抽獎公平禁止重複註冊' }, 409);
    }

    const { hash, salt } = await hashPassword(password);
    const userId = crypto.randomUUID();

    try {
      await db.run(
        `INSERT INTO users (id, dc_id, email, normalized_email, password_hash, password_salt, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [userId, dcId, email, normalizedEmail, hash, salt, now, now]
      );
    } catch (err) {
      return jsonResponse({ error: '帳號或信箱已被使用，請直接登入' }, 409);
    }

    const user = await db.first(`SELECT * FROM users WHERE id = ?`, [userId]);
    const token = await signJwt({ sub: userId, dc_id: dcId }, getJwtSecret(env));
    const profile = await buildUserProfilePayload(db, user, now, supportEmail);

    return jsonResponse({ token, ...profile }, 201);
  }

  // 5. POST /api/auth/login (accepts Discord ID OR Email + password)
  if (method === 'POST' && path === '/api/auth/login') {
    const body = await readJsonBody(request);
    if (!body) return jsonResponse({ error: '請提供正確的 JSON 格式' }, 400);

    const identifier = String(body.identifier || '').trim();
    const password = String(body.password || '');

    if (!identifier || !password) {
      return jsonResponse({ error: '請輸入 Discord ID 或信箱，以及密碼' }, 400);
    }

    let user = null;
    if (identifier.includes('@')) {
      const lower = identifier.toLowerCase();
      const norm = normalizeEmail(lower);
      user = await db.first(
        `SELECT * FROM users WHERE email = ? OR normalized_email = ? LIMIT 1`,
        [lower, norm]
      );
    } else {
      user = await db.first(
        `SELECT * FROM users WHERE LOWER(dc_id) = LOWER(?) LIMIT 1`,
        [identifier]
      );
    }

    if (!user) {
      return jsonResponse({ error: '帳號或密碼錯誤，請重新確認' }, 401);
    }

    const ok = await verifyPassword(password, user.password_hash, user.password_salt);
    if (!ok) {
      return jsonResponse({ error: '帳號或密碼錯誤，請重新確認' }, 401);
    }

    const token = await signJwt({ sub: user.id, dc_id: user.dc_id }, getJwtSecret(env));
    const profile = await buildUserProfilePayload(db, user, now, supportEmail);

    return jsonResponse({ token, ...profile }, 200);
  }

  // 6. GET /api/me
  if (method === 'GET' && path === '/api/me') {
    const user = await authenticateRequest(request, env, db);
    if (!user) return jsonResponse({ error: '請先登入帳號' }, 401);

    const profile = await buildUserProfilePayload(db, user, now, supportEmail);
    return jsonResponse(profile, 200);
  }

  // 7. PATCH /api/me/email
  if (method === 'PATCH' && path === '/api/me/email') {
    const user = await authenticateRequest(request, env, db);
    if (!user) return jsonResponse({ error: '請先登入帳號' }, 401);

    // Check dispatch lock window first
    const lockInfo = await getUserDispatchLockInfo(db, user.id, now, supportEmail);
    if (lockInfo.locked) {
      return jsonResponse(
        {
          error: lockInfo.message,
          code: 'DISPATCH_LOCKED',
          locked_events: lockInfo.events
        },
        423
      );
    }

    const body = await readJsonBody(request);
    if (!body) return jsonResponse({ error: '請提供正確的 JSON 格式' }, 400);

    const newEmail = String(body.email || '').trim().toLowerCase();
    const password = String(body.password || '');

    if (!isValidEmail(newEmail)) {
      return jsonResponse({ error: '請輸入有效的新收件信箱' }, 400);
    }
    if (!password) {
      return jsonResponse({ error: '修改信箱須重新輸入密碼驗證' }, 400);
    }

    const validPwd = await verifyPassword(password, user.password_hash, user.password_salt);
    if (!validPwd) {
      return jsonResponse({ error: '密碼驗證失敗，請重新輸入' }, 401);
    }

    const newNorm = normalizeEmail(newEmail);
    const conflict = await db.first(
      `SELECT id FROM users WHERE (email = ? OR normalized_email = ?) AND id != ?`,
      [newEmail, newNorm, user.id]
    );
    if (conflict) {
      return jsonResponse({ error: '此信箱（或其 Gmail 別名）已被其他帳號綁定' }, 409);
    }

    await db.run(
      `UPDATE users SET email = ?, normalized_email = ?, updated_at = ? WHERE id = ?`,
      [newEmail, newNorm, now, user.id]
    );

    const updatedUser = await db.first(`SELECT * FROM users WHERE id = ?`, [user.id]);
    const profile = await buildUserProfilePayload(db, updatedUser, now, supportEmail);
    return jsonResponse({ message: '收件信箱已成功更新！', ...profile }, 200);
  }

  // 7b. PATCH /api/me/profile — update Discord ID, Email, and/or Password (requires current_password)
  if (method === 'PATCH' && path === '/api/me/profile') {
    const user = await authenticateRequest(request, env, db);
    if (!user) return jsonResponse({ error: '請先登入帳號' }, 401);

    const body = await readJsonBody(request);
    if (!body) return jsonResponse({ error: '請提供正確的 JSON 格式' }, 400);

    const hasDcId = body.dc_id !== undefined && String(body.dc_id).trim() !== '';
    const hasEmail = body.email !== undefined && String(body.email).trim() !== '';
    const hasNewPassword = body.new_password !== undefined && String(body.new_password) !== '';
    const currentPassword = String(body.current_password ?? body.password ?? '');

    if (!hasDcId && !hasEmail && !hasNewPassword) {
      return jsonResponse({ error: '請至少填寫一項要變更的欄位（Discord ID、信箱或新密碼）' }, 400);
    }

    // During dispatch lock window, block profile edits to prevent recipient mismatches
    const lockInfo = await getUserDispatchLockInfo(db, user.id, now, supportEmail);
    if (lockInfo.locked) {
      return jsonResponse(
        {
          error: lockInfo.message,
          code: 'DISPATCH_LOCKED',
          locked_events: lockInfo.events
        },
        423
      );
    }

    if (!currentPassword) {
      return jsonResponse({ error: '變更個人資料須先輸入目前密碼進行驗證' }, 400);
    }

    const validPwd = await verifyPassword(currentPassword, user.password_hash, user.password_salt);
    if (!validPwd) {
      return jsonResponse({ error: '目前密碼驗證失敗，請重新輸入' }, 401);
    }

    let nextDcId = user.dc_id;
    let nextEmail = user.email;
    let nextNormEmail = user.normalized_email;
    let nextPwdHash = user.password_hash;
    let nextPwdSalt = user.password_salt;
    const changedLabels = [];

    if (hasDcId) {
      const candidateDc = String(body.dc_id).trim();
      if (!isValidDiscordId(candidateDc)) {
        return jsonResponse({ error: '請輸入有效的 Discord ID（2 至 64 字元，不可含空白）' }, 400);
      }
      const dupDc = await db.first(
        `SELECT id FROM users WHERE LOWER(dc_id) = LOWER(?) AND id != ?`,
        [candidateDc, user.id]
      );
      if (dupDc) {
        return jsonResponse({ error: '此 Discord ID 已被其他帳號使用' }, 409);
      }
      nextDcId = candidateDc;
      changedLabels.push('Discord ID');
    }

    if (hasEmail) {
      const candidateEmail = String(body.email).trim().toLowerCase();
      if (!isValidEmail(candidateEmail)) {
        return jsonResponse({ error: '請輸入有效的新收件信箱' }, 400);
      }
      const candidateNorm = normalizeEmail(candidateEmail);
      const conflict = await db.first(
        `SELECT id FROM users WHERE (email = ? OR normalized_email = ?) AND id != ?`,
        [candidateEmail, candidateNorm, user.id]
      );
      if (conflict) {
        return jsonResponse({ error: '此信箱（或其 Gmail 別名）已被其他帳號綁定' }, 409);
      }
      nextEmail = candidateEmail;
      nextNormEmail = candidateNorm;
      changedLabels.push('收件信箱');
    }

    if (hasNewPassword) {
      const candidatePwd = String(body.new_password);
      if (candidatePwd.length < 6 || candidatePwd.length > 128) {
        return jsonResponse({ error: '新密碼長度須介於 6 至 128 字元之間' }, 400);
      }
      const hashed = await hashPassword(candidatePwd);
      nextPwdHash = hashed.hash;
      nextPwdSalt = hashed.salt;
      changedLabels.push('登入密碼');
    }

    await db.run(
      `UPDATE users
       SET dc_id = ?, email = ?, normalized_email = ?, password_hash = ?, password_salt = ?, updated_at = ?
       WHERE id = ?`,
      [nextDcId, nextEmail, nextNormEmail, nextPwdHash, nextPwdSalt, now, user.id]
    );

    const updatedUser = await db.first(`SELECT * FROM users WHERE id = ?`, [user.id]);
    const token = await signJwt({ sub: updatedUser.id, dc_id: updatedUser.dc_id }, getJwtSecret(env));
    const profile = await buildUserProfilePayload(db, updatedUser, now, supportEmail);

    return jsonResponse(
      {
        message: `已成功更新：${changedLabels.join('、')}！`,
        token,
        ...profile
      },
      200
    );
  }

  // 8. POST /api/events/:eventId/draw
  const drawMatch = path.match(/^\/api\/events\/([^/]+)\/draw$/);
  if (method === 'POST' && drawMatch) {
    const user = await authenticateRequest(request, env, db);
    if (!user) return jsonResponse({ error: '請先登入帳號後再進行抽卡' }, 401);

    const eventId = decodeURIComponent(drawMatch[1]);
    const result = await performGachaDraw(db, user.id, eventId, now);
    if (!result.ok) {
      return jsonResponse({ error: result.error }, result.status);
    }
    return jsonResponse(result.data, 200);
  }

  // 9. POST /api/tickets/redeem — 16-char code redemption (xxxx-xxxx-xxxx-xxxx)
  if (method === 'POST' && path === '/api/tickets/redeem') {
    const user = await authenticateRequest(request, env, db);
    if (!user) return jsonResponse({ error: '請先登入帳號後再兌換序號' }, 401);

    const body = await readJsonBody(request);
    if (!body) return jsonResponse({ error: '請提供正確的 JSON 格式' }, 400);

    const formattedCode = normalizeTicketCode(body.code);
    if (!formattedCode) {
      return jsonResponse({ error: '序號格式不正確，請輸入 16 碼英數字序號（xxxx-xxxx-xxxx-xxxx）' }, 400);
    }

    const codeRow = await db.first(`SELECT * FROM ticket_codes WHERE code = ?`, [formattedCode]);
    if (!codeRow) {
      return jsonResponse({ error: '查無此序號，請確認是否輸入有誤' }, 404);
    }

    if (codeRow.expires_at && now > Number(codeRow.expires_at)) {
      return jsonResponse({ error: '此序號已超過兌換期限' }, 410);
    }

    // Check if this user already redeemed this code
    const alreadyRedeemed = await db.first(
      `SELECT 1 AS redeemed FROM ticket_code_redemptions WHERE code = ? AND user_id = ?`,
      [formattedCode, user.id]
    );
    if (alreadyRedeemed) {
      return jsonResponse({ error: '你已經兌換過此序號，每位玩家限領取一次！' }, 409);
    }

    // Atomically increment current_uses if still under max_uses
    const claim = await db.run(
      `UPDATE ticket_codes
       SET current_uses = current_uses + 1
       WHERE code = ? AND current_uses < max_uses`,
      [formattedCode]
    );
    if (!claim || claim.changes === 0) {
      return jsonResponse({ error: '此序號已被領取完畢，下次直播動作要更快喔！' }, 409);
    }

    // Record per-user redemption
    try {
      await db.run(
        `INSERT INTO ticket_code_redemptions (code, user_id, redeemed_at) VALUES (?, ?, ?)`,
        [formattedCode, user.id, now]
      );
    } catch {
      // Roll back usage increment if duplicate insert race occurred
      await db.run(`UPDATE ticket_codes SET current_uses = current_uses - 1 WHERE code = ?`, [formattedCode]);
      return jsonResponse({ error: '你已經兌換過此序號！' }, 409);
    }

    // Grant tickets to the code's pool_category
    const amount = Number(codeRow.tickets_amount || 1);
    const poolCategory = codeRow.pool_category;

    const existingState = await db.first(
      `SELECT tickets FROM user_pool_states WHERE user_id = ? AND pool_category = ?`,
      [user.id, poolCategory]
    );

    if (!existingState) {
      await db.run(
        `INSERT INTO user_pool_states (user_id, pool_category, tickets, luck_points, last_refill_event_id, updated_at)
         VALUES (?, ?, ?, 0, NULL, ?)`,
        [user.id, poolCategory, amount, now]
      );
    } else {
      await db.run(
        `UPDATE user_pool_states SET tickets = tickets + ?, updated_at = ? WHERE user_id = ? AND pool_category = ?`,
        [amount, now, user.id, poolCategory]
      );
    }

    const profile = await buildUserProfilePayload(db, user, now, supportEmail);
    return jsonResponse(
      {
        message: `兌換成功！已為【${poolCategory}】卡池增加 ${amount} 張抽獎券。`,
        code: formattedCode,
        pool_category: poolCategory,
        tickets_added: amount,
        ...profile
      },
      200
    );
  }

  // ==================== ADMIN ENDPOINTS (protected by X-Admin-Key) ====================
  if (path.startsWith('/api/admin/')) {
    if (!checkAdminAuth(request, env)) {
      return jsonResponse({ error: 'Unauthorized admin request' }, 401);
    }

    // POST /api/admin/reset-event — wipe test draws, email queue, luck, tickets, and restore prize stock/codes
    if (method === 'POST' && path === '/api/admin/reset-event') {
      const body = await readJsonBody(request);
      if (!body || !body.event_id) {
        return jsonResponse({ error: '請提供要重置的 event_id（例如 "xmas_2026"）' }, 400);
      }
      const eventId = String(body.event_id).trim();
      const force = body.force === true;

      const result = await resetEventTestData(db, eventId, { force, now });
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
    }

    // PATCH /api/admin/events/:eventId — update status, draw window, dispatch_lock_at, dispatch_at, auto_refill_cap
    const adminEventMatch = path.match(/^\/api\/admin\/events\/([^/]+)$/);
    if (method === 'PATCH' && adminEventMatch) {
      const eventId = decodeURIComponent(adminEventMatch[1]);
      const body = await readJsonBody(request);
      if (!body) return jsonResponse({ error: 'Invalid JSON' }, 400);

      const existing = await db.first(`SELECT * FROM events WHERE id = ?`, [eventId]);
      if (!existing) return jsonResponse({ error: 'Event not found' }, 404);

      const nextStatus = body.status ?? existing.status;
      const nextDrawStartAt = body.draw_start_at !== undefined ? body.draw_start_at : existing.draw_start_at;
      const nextDrawEndAt = body.draw_end_at !== undefined ? body.draw_end_at : existing.draw_end_at;
      const lockInput = body.profile_lock_at !== undefined ? body.profile_lock_at : body.dispatch_lock_at;
      const dispatchInput = body.email_dispatch_at !== undefined ? body.email_dispatch_at : body.dispatch_at;
      const nextLockAt = lockInput !== undefined ? lockInput : existing.dispatch_lock_at;
      const nextDispatchAt = dispatchInput !== undefined ? dispatchInput : existing.dispatch_at;
      const nextCap = body.auto_refill_cap !== undefined ? body.auto_refill_cap : existing.auto_refill_cap;

      await db.run(
        `UPDATE events
         SET status = ?, draw_start_at = ?, draw_end_at = ?, dispatch_lock_at = ?, dispatch_at = ?, auto_refill_cap = ?
         WHERE id = ?`,
        [nextStatus, nextDrawStartAt, nextDrawEndAt, nextLockAt, nextDispatchAt, nextCap, eventId]
      );

      const updated = await db.first(`SELECT * FROM events WHERE id = ?`, [eventId]);
      return jsonResponse({ event: updated }, 200);
    }

    // POST /api/admin/ticket-codes — create a 16-char redemption code
    if (method === 'POST' && path === '/api/admin/ticket-codes') {
      const body = await readJsonBody(request);
      if (!body) return jsonResponse({ error: 'Invalid JSON' }, 400);

      const formatted = normalizeTicketCode(body.code);
      if (!formatted) return jsonResponse({ error: 'Code must be 16 alphanumeric chars' }, 400);

      const poolCategory = String(body.pool_category || 'festival');
      const ticketsAmount = Math.max(1, Number(body.tickets_amount || 1));
      const maxUses = Math.max(1, Number(body.max_uses || 1));
      const expiresAt = body.expires_at ? Number(body.expires_at) : null;

      await db.run(
        `INSERT INTO ticket_codes (code, pool_category, tickets_amount, max_uses, current_uses, expires_at, created_at)
         VALUES (?, ?, ?, ?, 0, ?, ?)`,
        [formatted, poolCategory, ticketsAmount, maxUses, expiresAt, now]
      );

      return jsonResponse({ code: formatted, pool_category: poolCategory, tickets_amount: ticketsAmount, max_uses: maxUses }, 201);
    }

    // POST /api/admin/prize-codes — batch import limited prize codes
    if (method === 'POST' && path === '/api/admin/prize-codes') {
      const body = await readJsonBody(request);
      if (!body || !body.prize_id || !Array.isArray(body.codes)) {
        return jsonResponse({ error: 'Provide prize_id and codes[]' }, 400);
      }
      let added = 0;
      for (const raw of body.codes) {
        const code = String(raw || '').trim();
        if (!code) continue;
        await db.run(`INSERT INTO prize_codes (prize_id, code, status) VALUES (?, ?, 'AVAILABLE')`, [body.prize_id, code]);
        added++;
      }
      await db.run(`UPDATE prizes SET total_stock = total_stock + ? WHERE id = ?`, [added, body.prize_id]);
      return jsonResponse({ prize_id: body.prize_id, added }, 201);
    }

    // POST /api/admin/dispatch-now — manually invoke Resend dispatch batch
    if (method === 'POST' && path === '/api/admin/dispatch-now') {
      const summary = await dispatchPendingEmails(db, env, now, 20);
      return jsonResponse(summary, 200);
    }

    // GET /api/admin/stats — quick operational overview
    if (method === 'GET' && path === '/api/admin/stats') {
      const users = await db.first(`SELECT COUNT(*) AS cnt FROM users`);
      const draws = await db.first(`SELECT COUNT(*) AS cnt FROM draws`);
      const pending = await db.first(`SELECT COUNT(*) AS cnt FROM draws WHERE email_status = 'PENDING_SEND'`);
      return jsonResponse({
        users: Number(users?.cnt || 0),
        draws: Number(draws?.cnt || 0),
        pending_emails: Number(pending?.cnt || 0),
        driver: db.driver
      });
    }
  }

  return jsonResponse({ error: 'Not Found' }, 404);
}
