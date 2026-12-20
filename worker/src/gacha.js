// Core Gacha logic: dynamic odds redistribution, luck/pity weighting, auto-refill, and atomic draw

export const LUCK_STEP = 10;
export const LUCK_MAX = 100;

export const TIER_ORDER = { SSR: 1, SR: 2, R: 3, N: 4 };

const FESTIVE_FORTUNES = [
  '大吉・星光垂青！今年冬天的好運正在向你靠攏，下一次翻牌歐氣滿滿。',
  '中吉・暖爐祝福！在寒冷的節慶夜裡，一杯熱飲與好心情就是最好的魔法。',
  '小吉・雪花奇蹟！每一點累積的好運值，都是為了迎接最閃耀的大獎。',
  '大吉・鈴鐺報喜！聖誕老人的雪橇剛剛經過你的頻道，幸運正加速抵達！',
  '吉・冬日暖陽！保持微笑與好手氣，新春卡池的好運將延續給同一個你。'
];

export function getLuckMultiplier(luckPoints) {
  const clamped = Math.max(0, Math.min(LUCK_MAX, Number(luckPoints) || 0));
  return Number((1 + clamped * 0.05).toFixed(2));
}

export function pickRandomIndexByWeights(weights) {
  const total = weights.reduce((acc, w) => acc + w, 0);
  if (total <= 0) return -1;

  // Cryptographically strong uniform float in [0, 1)
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  const rand = (buf[0] / 4294967296) * total;

  let cumulative = 0;
  for (let i = 0; i < weights.length; i++) {
    cumulative += weights[i];
    if (rand < cumulative) {
      return i;
    }
  }
  return weights.length - 1;
}

export async function getEventPrizesWithStock(db, eventId, luckPoints = 0) {
  const rows = await db.query(
    `SELECT
       p.id,
       p.event_id,
       p.tier,
       p.name,
       p.description,
       p.base_weight,
       p.is_grand_prize,
       p.is_unlimited,
       p.total_stock,
       (
         SELECT COUNT(*)
         FROM prize_codes pc
         WHERE pc.prize_id = p.id AND pc.status = 'AVAILABLE'
       ) AS remaining_stock
     FROM prizes p
     WHERE p.event_id = ?`,
    [eventId]
  );

  rows.sort((a, b) => {
    const ta = TIER_ORDER[a.tier] ?? 99;
    const tb = TIER_ORDER[b.tier] ?? 99;
    if (ta !== tb) return ta - tb;
    return Number(a.base_weight) - Number(b.base_weight);
  });

  const multiplier = getLuckMultiplier(luckPoints);
  const totalBaseWeight = rows.reduce((sum, r) => sum + Number(r.base_weight), 0);

  const enriched = rows.map((r) => {
    const isUnlimited = Number(r.is_unlimited) === 1;
    const remaining = isUnlimited ? null : Number(r.remaining_stock || 0);
    const inStock = isUnlimited || remaining > 0;
    const baseWeight = Number(r.base_weight);
    const isGrand = Number(r.is_grand_prize) === 1;
    const dynamicWeight = inStock ? baseWeight : 0;
    const luckWeight = inStock ? (isGrand ? baseWeight * multiplier : baseWeight) : 0;

    return {
      id: r.id,
      event_id: r.event_id,
      tier: r.tier,
      name: r.name,
      description: r.description || '',
      base_weight: baseWeight,
      is_grand_prize: isGrand,
      is_unlimited: isUnlimited,
      total_stock: Number(r.total_stock || 0),
      remaining_stock: remaining,
      in_stock: inStock,
      stock_status: isUnlimited ? 'UNLIMITED' : inStock ? 'AVAILABLE' : 'SOLD_OUT',
      _dynamicWeight: dynamicWeight,
      _luckWeight: luckWeight
    };
  });

  const totalDynamicWeight = enriched.reduce((sum, r) => sum + r._dynamicWeight, 0);
  const totalLuckWeight = enriched.reduce((sum, r) => sum + r._luckWeight, 0);

  return enriched.map((r) => {
    const baseRate = totalBaseWeight > 0 ? (r.base_weight / totalBaseWeight) * 100 : 0;
    const effectiveRate = totalDynamicWeight > 0 ? (r._dynamicWeight / totalDynamicWeight) * 100 : 0;
    const luckAdjustedRate = totalLuckWeight > 0 ? (r._luckWeight / totalLuckWeight) * 100 : 0;

    return {
      id: r.id,
      event_id: r.event_id,
      tier: r.tier,
      name: r.name,
      description: r.description,
      base_weight: r.base_weight,
      is_grand_prize: r.is_grand_prize,
      is_unlimited: r.is_unlimited,
      total_stock: r.total_stock,
      remaining_stock: r.remaining_stock,
      in_stock: r.in_stock,
      stock_status: r.stock_status,
      base_probability: Number(baseRate.toFixed(2)),
      effective_probability: Number(effectiveRate.toFixed(2)),
      luck_probability: Number(luckAdjustedRate.toFixed(2))
    };
  });
}

export function resolveEventRuntimeStatus(event, now) {
  if (!event) {
    return { effectiveStatus: 'LOCKED', drawOpen: false, phase: 'LOCKED' };
  }
  const rawStatus = event.status || 'LOCKED';
  if (rawStatus === 'LOCKED') {
    return { effectiveStatus: 'LOCKED', drawOpen: false, phase: 'LOCKED' };
  }
  if (rawStatus === 'ENDED') {
    return { effectiveStatus: 'ENDED', drawOpen: false, phase: 'ENDED' };
  }

  const startAt = event.draw_start_at != null ? Number(event.draw_start_at) : null;
  const endAt = event.draw_end_at != null ? Number(event.draw_end_at) : null;

  if (rawStatus === 'COOLDOWN') {
    return { effectiveStatus: 'COOLDOWN', drawOpen: false, phase: 'COOLDOWN' };
  }

  if (startAt !== null && now < startAt) {
    return { effectiveStatus: 'UPCOMING', drawOpen: false, phase: 'PRE_OPEN' };
  }

  if (endAt !== null && now > endAt) {
    return { effectiveStatus: 'COOLDOWN', drawOpen: false, phase: 'COOLDOWN' };
  }

  return { effectiveStatus: 'OPEN', drawOpen: true, phase: 'OPEN' };
}

export async function ensureAutoRefillForOpenEvents(db, userId, now) {
  const activeEvents = await db.query(
    `SELECT id, pool_category, status, auto_refill_cap, draw_start_at, draw_end_at
     FROM events
     WHERE status = 'OPEN' AND auto_refill_cap > 0
     ORDER BY sort_order ASC`
  );

  for (const ev of activeEvents) {
    const runtime = resolveEventRuntimeStatus(ev, now);
    // Grant strictly ONCE per (user_id, event_id) for UPCOMING (early binding) or OPEN events — never refills daily!
    if (runtime.effectiveStatus !== 'OPEN' && runtime.effectiveStatus !== 'UPCOMING') {
      continue;
    }

    const grantAmount = Number(ev.auto_refill_cap || 0);
    if (grantAmount <= 0) continue;

    // Atomically record first-time grant for this specific event_id
    const grantRes = await db.run(
      `INSERT OR IGNORE INTO user_event_ticket_grants (user_id, event_id, granted_amount, granted_at)
       VALUES (?, ?, ?, ?)`,
      [userId, ev.id, grantAmount, now]
    );
    if (!grantRes || grantRes.changes === 0) {
      // User already received their one-time free ticket for this event_id
      continue;
    }

    const existing = await db.first(
      `SELECT tickets FROM user_pool_states WHERE user_id = ? AND pool_category = ?`,
      [userId, ev.pool_category]
    );

    if (!existing) {
      await db.run(
        `INSERT INTO user_pool_states (user_id, pool_category, tickets, luck_points, last_refill_event_id, updated_at)
         VALUES (?, ?, ?, 0, ?, ?)`,
        [userId, ev.pool_category, grantAmount, ev.id, now]
      );
    } else {
      // Preserve unused extra tickets from promo codes / prior events in the same pool_category, plus this event's 1 free ticket
      await db.run(
        `UPDATE user_pool_states
         SET tickets = tickets + ?, last_refill_event_id = ?, updated_at = ?
         WHERE user_id = ? AND pool_category = ?`,
        [grantAmount, ev.id, now, userId, ev.pool_category]
      );
    }
  }
}

export async function isEventInDispatchLock(db, event, now) {
  if (!event || !event.dispatch_lock_at) return false;
  const lockAt = Number(event.dispatch_lock_at);
  if (now < lockAt) return false;

  const runtime = resolveEventRuntimeStatus(event, now);
  if (runtime.effectiveStatus === 'ENDED') return false;

  // Locked from dispatch_lock_at until all pending emails in this event are sent (or while COOLDOWN)
  if (runtime.effectiveStatus === 'COOLDOWN') return true;

  const pending = await db.first(
    `SELECT COUNT(*) AS cnt FROM draws WHERE event_id = ? AND email_status = 'PENDING_SEND'`,
    [event.id]
  );
  if (pending && Number(pending.cnt) > 0) return true;

  if (event.dispatch_at && now <= Number(event.dispatch_at)) {
    return true;
  }
  return false;
}

export async function getUserDispatchLockInfo(db, userId, now, supportEmail = 'x778888778@gmail.com') {
  const events = await db.query(`SELECT * FROM events ORDER BY sort_order ASC`);
  const lockedEventNames = [];

  for (const ev of events) {
    const evLocked = await isEventInDispatchLock(db, ev, now);
    if (!evLocked) continue;

    const runtime = resolveEventRuntimeStatus(ev, now);
    const participated = await db.first(
      `SELECT 1 AS has_draw FROM draws WHERE user_id = ? AND event_id = ? LIMIT 1`,
      [userId, ev.id]
    );
    if (participated || runtime.effectiveStatus === 'COOLDOWN') {
      lockedEventNames.push(ev.name);
    }
  }

  if (lockedEventNames.length > 0) {
    return {
      locked: true,
      events: lockedEventNames,
      message: `派信作業中暫停修改，急件請聯繫 ${supportEmail}`
    };
  }

  return {
    locked: false,
    events: [],
    message: null
  };
}

export async function resetEventTestData(db, eventId, { force = false, now }) {
  const event = await db.first(`SELECT * FROM events WHERE id = ?`, [eventId]);
  if (!event) {
    return { ok: false, status: 404, error: `找不到指定的活動卡池：${eventId}` };
  }

  const drawStartAt = event.draw_start_at != null ? Number(event.draw_start_at) : null;
  if (drawStartAt !== null && now >= drawStartAt && !force) {
    return {
      ok: false,
      status: 409,
      code: 'RESET_REQUIRES_FORCE',
      draw_start_at: drawStartAt,
      error: '活動已超過正式開抽時間，為防止誤刪正式資料，請帶入 force: true 才允許重置'
    };
  }

  // 1. Delete draws (including pending email dispatch queue) for this event
  const delDraws = await db.run(`DELETE FROM draws WHERE event_id = ?`, [event.id]);

  // 2. Restore all limited prize codes & stock for this event back to AVAILABLE
  const restoreCodes = await db.run(
    `UPDATE prize_codes
     SET status = 'AVAILABLE', winner_user_id = NULL, reserved_at = NULL
     WHERE prize_id IN (SELECT id FROM prizes WHERE event_id = ?)`,
    [event.id]
  );

  // 3. Clear per-event free ticket grant records for this event_id
  const clearGrants = await db.run(
    `DELETE FROM user_event_ticket_grants WHERE event_id = ?`,
    [event.id]
  );

  // 4. Clear luck points & ticket states for this event's pool_category
  const clearStates = await db.run(
    `DELETE FROM user_pool_states WHERE pool_category = ?`,
    [event.pool_category]
  );

  // 5. Clear test ticket code redemptions & usage counts for this pool_category
  const clearRedemptions = await db.run(
    `DELETE FROM ticket_code_redemptions
     WHERE code IN (SELECT code FROM ticket_codes WHERE pool_category = ?)`,
    [event.pool_category]
  );
  const resetCodes = await db.run(
    `UPDATE ticket_codes SET current_uses = 0 WHERE pool_category = ?`,
    [event.pool_category]
  );

  return {
    ok: true,
    status: 200,
    data: {
      event_id: event.id,
      pool_category: event.pool_category,
      driver: db.driver,
      forced: Boolean(force),
      draws_deleted: delDraws.changes ?? 0,
      prize_codes_restored: restoreCodes.changes ?? 0,
      ticket_grants_cleared: clearGrants.changes ?? 0,
      pool_states_cleared: clearStates.changes ?? 0,
      redemptions_cleared: clearRedemptions.changes ?? 0,
      ticket_codes_reset: resetCodes.changes ?? 0,
      reset_at: now
    }
  };
}

export async function performGachaDraw(db, userId, eventId, now) {
  const event = await db.first(`SELECT * FROM events WHERE id = ?`, [eventId]);
  if (!event) {
    return { ok: false, status: 404, error: '找不到指定的活動卡池' };
  }

  const runtime = resolveEventRuntimeStatus(event, now);
  if (!runtime.drawOpen) {
    if (runtime.phase === 'PRE_OPEN') {
      return {
        ok: false,
        status: 403,
        code: 'EVENT_NOT_STARTED',
        error: `【${event.name}】尚未到正式開抽時間，目前僅開放提前登入與綁定信箱，敬請期待開抽倒數！`
      };
    }
    if (runtime.phase === 'COOLDOWN') {
      return {
        ok: false,
        status: 403,
        code: 'EVENT_COOLDOWN',
        error: `【${event.name}】抽卡已截止，目前已進入冷卻期等待統一派信！`
      };
    }
    return {
      ok: false,
      status: 403,
      error: runtime.effectiveStatus === 'LOCKED' ? '此活動尚未開放，敬請期待！' : '此活動目前已停止抽卡'
    };
  }

  // Ensure auto-refill is applied before deducting ticket
  await ensureAutoRefillForOpenEvents(db, userId, now);

  // Atomically deduct 1 ticket from the event's pool_category
  const deduct = await db.run(
    `UPDATE user_pool_states
     SET tickets = tickets - 1, updated_at = ?
     WHERE user_id = ? AND pool_category = ? AND tickets >= 1`,
    [now, userId, event.pool_category]
  );

  if (!deduct || deduct.changes === 0) {
    return { ok: false, status: 400, error: '抽獎券不足！可輸入直播 16 字序號兌換更多抽獎券。' };
  }

  const stateRow = await db.first(
    `SELECT tickets, luck_points FROM user_pool_states WHERE user_id = ? AND pool_category = ?`,
    [userId, event.pool_category]
  );
  const currentLuck = Number(stateRow?.luck_points || 0);
  const multiplier = getLuckMultiplier(currentLuck);

  let wonPrize = null;
  let reservedCodeId = null;

  for (let attempt = 0; attempt < 10; attempt++) {
    const pool = await getEventPrizesWithStock(db, event.id, currentLuck);
    const available = pool.filter((p) => p.in_stock);

    if (available.length === 0) {
      // Refund ticket if entire pool is somehow exhausted
      await db.run(
        `UPDATE user_pool_states SET tickets = tickets + 1, updated_at = ? WHERE user_id = ? AND pool_category = ?`,
        [now, userId, event.pool_category]
      );
      return { ok: false, status: 409, error: '本活動卡池獎品已全數抽出，已自動退還您的抽獎券。' };
    }

    // Hard pity at LUCK_MAX: if any grand prize is in stock, select among grand prizes
    const grandInStock = available.filter((p) => p.is_grand_prize);
    let candidates = available;
    let weights;
    if (currentLuck >= LUCK_MAX && grandInStock.length > 0) {
      candidates = grandInStock;
      weights = candidates.map((p) => p.base_weight);
    } else {
      weights = candidates.map((p) => (p.is_grand_prize ? p.base_weight * multiplier : p.base_weight));
    }

    const pickedIdx = pickRandomIndexByWeights(weights);
    const selected = candidates[pickedIdx >= 0 ? pickedIdx : 0];

    if (selected.is_unlimited) {
      wonPrize = selected;
      reservedCodeId = null;
      break;
    }

    // Atomic reservation of a single limited prize code (prevents overselling under concurrency)
    const reserveRes = await db.run(
      `UPDATE prize_codes
       SET status = 'RESERVED', winner_user_id = ?, reserved_at = ?
       WHERE id = (
         SELECT id FROM prize_codes
         WHERE prize_id = ? AND status = 'AVAILABLE'
         LIMIT 1
       )
       RETURNING id, code`,
      [userId, now, selected.id]
    );

    if (reserveRes.rows && reserveRes.rows.length > 0) {
      wonPrize = selected;
      reservedCodeId = reserveRes.rows[0].id;
      break;
    }
    // Race condition: prize just ran out between read and update; loop and re-roll remaining stock!
  }

  if (!wonPrize) {
    // Extremely unlikely fallback: refund ticket
    await db.run(
      `UPDATE user_pool_states SET tickets = tickets + 1, updated_at = ? WHERE user_id = ? AND pool_category = ?`,
      [now, userId, event.pool_category]
    );
    return { ok: false, status: 409, error: '抽卡瞬間獎池庫存變動，已退還抽獎券，請再試一次！' };
  }

  const drawId = crypto.randomUUID();
  const emailStatus = wonPrize.is_unlimited ? 'NONE' : 'PENDING_SEND';

  await db.run(
    `INSERT INTO draws (id, user_id, event_id, prize_id, prize_code_id, email_status, sent_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, NULL, ?)`,
    [drawId, userId, event.id, wonPrize.id, reservedCodeId, emailStatus, now]
  );

  // Update luck points: reset to 0 on grand prize, else +LUCK_STEP (capped at LUCK_MAX)
  const nextLuck = wonPrize.is_grand_prize ? 0 : Math.min(LUCK_MAX, currentLuck + LUCK_STEP);
  await db.run(
    `UPDATE user_pool_states
     SET luck_points = ?, updated_at = ?
     WHERE user_id = ? AND pool_category = ?`,
    [nextLuck, now, userId, event.pool_category]
  );

  const updatedPool = await getEventPrizesWithStock(db, event.id, nextLuck);
  const fortune = wonPrize.is_unlimited
    ? FESTIVE_FORTUNES[Math.floor(Math.random() * FESTIVE_FORTUNES.length)]
    : null;

  return {
    ok: true,
    status: 200,
    data: {
      draw: {
        id: drawId,
        event_id: event.id,
        event_name: event.name,
        prize_id: wonPrize.id,
        tier: wonPrize.tier,
        name: wonPrize.name,
        description: wonPrize.description,
        is_grand_prize: wonPrize.is_grand_prize,
        is_unlimited: wonPrize.is_unlimited,
        email_status: emailStatus,
        fortune,
        created_at: now
      },
      pool_state: {
        pool_category: event.pool_category,
        tickets: Number(stateRow?.tickets || 0),
        luck_points: nextLuck,
        luck_max: LUCK_MAX,
        luck_multiplier: getLuckMultiplier(nextLuck),
        luck_delta: wonPrize.is_grand_prize ? -currentLuck : nextLuck - currentLuck
      },
      prizes: updatedPool
    }
  };
}
