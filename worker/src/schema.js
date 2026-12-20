// Canonical SQLite schema & festive initial seed (mirrors migrations/0001_init.sql)

// Explicit Taiwan Time (UTC+8) timestamps for 2026 Christmas draw window, profile lock, & Resend batch dispatch
export const XMAS_2026_DRAW_START_ISO = '2026-12-24T22:00:00+08:00';
export const XMAS_2026_DRAW_END_ISO = '2026-12-25T23:59:59+08:00';
export const XMAS_2026_PROFILE_LOCK_ISO = '2026-12-26T00:00:00+08:00';
export const XMAS_2026_DISPATCH_ISO = '2026-12-26T00:15:00+08:00';

export const XMAS_2026_DRAW_START_AT = Math.floor(Date.parse(XMAS_2026_DRAW_START_ISO) / 1000);
export const XMAS_2026_DRAW_END_AT = Math.floor(Date.parse(XMAS_2026_DRAW_END_ISO) / 1000);
export const XMAS_2026_DISPATCH_LOCK_AT = Math.floor(Date.parse(XMAS_2026_PROFILE_LOCK_ISO) / 1000);
export const XMAS_2026_DISPATCH_AT = Math.floor(Date.parse(XMAS_2026_DISPATCH_ISO) / 1000);

export const SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS events (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    pool_category TEXT NOT NULL,
    theme_key TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'LOCKED',
    auto_refill_cap INTEGER DEFAULT 1,
    draw_start_at INTEGER,
    draw_end_at INTEGER,
    dispatch_lock_at INTEGER,
    dispatch_at INTEGER,
    sort_order INTEGER DEFAULT 0
  )`,
  `CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    dc_id TEXT NOT NULL UNIQUE,
    dc_username TEXT,
    dc_avatar TEXT,
    dc_verified_guild_id TEXT,
    dc_joined_at TEXT,
    email TEXT NOT NULL UNIQUE,
    normalized_email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    password_salt TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS user_pool_states (
    user_id TEXT NOT NULL,
    pool_category TEXT NOT NULL,
    tickets INTEGER NOT NULL DEFAULT 0,
    luck_points INTEGER NOT NULL DEFAULT 0,
    last_refill_event_id TEXT,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, pool_category)
  )`,
  `CREATE TABLE IF NOT EXISTS prizes (
    id TEXT PRIMARY KEY,
    event_id TEXT NOT NULL,
    tier TEXT NOT NULL,
    name TEXT NOT NULL,
    description TEXT,
    base_weight INTEGER NOT NULL,
    is_grand_prize INTEGER DEFAULT 0,
    is_unlimited INTEGER DEFAULT 0,
    total_stock INTEGER DEFAULT 0
  )`,
  `CREATE TABLE IF NOT EXISTS prize_codes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    prize_id TEXT NOT NULL,
    code TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'AVAILABLE',
    winner_user_id TEXT,
    reserved_at INTEGER
  )`,
  `CREATE TABLE IF NOT EXISTS draws (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    event_id TEXT NOT NULL,
    prize_id TEXT NOT NULL,
    prize_code_id INTEGER,
    email_status TEXT NOT NULL DEFAULT 'PENDING_SEND',
    sent_at INTEGER,
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS ticket_codes (
    code TEXT PRIMARY KEY,
    pool_category TEXT NOT NULL,
    tickets_amount INTEGER NOT NULL DEFAULT 1,
    max_uses INTEGER NOT NULL DEFAULT 1,
    current_uses INTEGER NOT NULL DEFAULT 0,
    expires_at INTEGER,
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS ticket_code_redemptions (
    code TEXT NOT NULL,
    user_id TEXT NOT NULL,
    redeemed_at INTEGER NOT NULL,
    PRIMARY KEY (code, user_id)
  )`,
  `CREATE TABLE IF NOT EXISTS user_event_ticket_grants (
    user_id TEXT NOT NULL,
    event_id TEXT NOT NULL,
    granted_amount INTEGER NOT NULL DEFAULT 1,
    granted_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, event_id)
  )`,
  `CREATE TABLE IF NOT EXISTS schema_migrations (
    id TEXT PRIMARY KEY,
    applied_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_prizes_event ON prizes(event_id)`,
  `CREATE INDEX IF NOT EXISTS idx_prize_codes_available ON prize_codes(prize_id, status)`,
  `CREATE INDEX IF NOT EXISTS idx_draws_user ON draws(user_id, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_draws_pending ON draws(email_status, event_id)`,
  `CREATE INDEX IF NOT EXISTS idx_event_grants_event ON user_event_ticket_grants(event_id)`
];

const XMAS_2026_PRIZES = [
  {
    id: 'xmas26_ssr_toshiba_microwave',
    event_id: 'xmas_2026',
    tier: 'SSR',
    name: 'TOSHIBA 20L 微電腦微波爐 MW3-EM20P(WH)（3,190 元）',
    description: '東芝 20L 美型微電腦微波爐（價值 NT$3,190），實體壓軸頭獎，憑中獎通知信核對寄送，限量 1 台。',
    base_weight: 10,
    is_grand_prize: 1,
    is_unlimited: 0,
    total_stock: 1,
    codePrefix: 'TOSHIBA-MW-XMAS26'
  },
  {
    id: 'xmas26_ssr_cookware_set',
    event_id: 'xmas_2026',
    tier: 'SSR',
    name: '鴻運當頭鍋具五件組（1,180 元）',
    description: '節慶料理好幫手・鴻運當頭鍋具五件組（價值 NT$1,180），實體大獎憑中獎通知信領取，限量 1 組。',
    base_weight: 20,
    is_grand_prize: 1,
    is_unlimited: 0,
    total_stock: 1,
    codePrefix: 'COOKWARE5-XMAS26'
  },
  {
    id: 'xmas26_ssr_nitro_basic_1y',
    event_id: 'xmas_2026',
    tier: 'SSR',
    name: '1 年份的 Nitro Basic（999 元）',
    description: 'Discord Nitro Basic 1 年份方案（價值 NT$999），全年暢享自訂表情與檔案上傳，限量 1 組。',
    base_weight: 20,
    is_grand_prize: 1,
    is_unlimited: 0,
    total_stock: 1,
    codePrefix: 'NITROBASIC1Y-XMAS26'
  },
  {
    id: 'xmas26_sr_point_card_300',
    event_id: 'xmas_2026',
    tier: 'SR',
    name: '點數卡自選 300 元',
    description: '可自選常見平台 NT$300 點數卡（如 Steam / MyCard 等），中獎後依信件聯繫領取，限量 5 組。',
    base_weight: 100,
    is_grand_prize: 0,
    is_unlimited: 0,
    total_stock: 5,
    codePrefix: 'POINT300-XMAS26'
  },
  {
    id: 'xmas26_r_711_50',
    event_id: 'xmas_2026',
    tier: 'R',
    name: '7-11 商品卡 50 元',
    description: '7-ELEVEN NT$50 商品卡電子序號，冬夜暖心補給，限量 40 組。',
    base_weight: 350,
    is_grand_prize: 0,
    is_unlimited: 0,
    total_stock: 40,
    codePrefix: '711CARD50-XMAS26'
  },
  {
    id: 'xmas26_n_fortune',
    event_id: 'xmas_2026',
    tier: 'N',
    name: '2026 年終暖心幸運祝福籤',
    description: '附贈年終專屬祝福語並累積 +10 好運值，提升下一次抽出 SSR 大獎的機率！',
    base_weight: 500,
    is_grand_prize: 0,
    is_unlimited: 1,
    total_stock: 0,
    codePrefix: null
  }
];

const CNY_2027_PRIZES = [
  {
    id: 'cny27_ssr_grand',
    event_id: 'cny_2027',
    tier: 'SSR',
    name: '2027 新春開運特獎（敬請期待）',
    description: '2027 農曆新春壓軸限量大獎，將於新春活動開跑前正式揭曉！',
    base_weight: 50,
    is_grand_prize: 1,
    is_unlimited: 0,
    total_stock: 2,
    codePrefix: 'CNY27-SSR'
  },
  {
    id: 'cny27_sr_redpacket',
    event_id: 'cny_2027',
    tier: 'SR',
    name: '2027 新春紅包點數好禮（敬請期待）',
    description: '新春開局專屬點數紅包序號。',
    base_weight: 150,
    is_grand_prize: 0,
    is_unlimited: 0,
    total_stock: 10,
    codePrefix: 'CNY27-SR'
  },
  {
    id: 'cny27_r_giftcard',
    event_id: 'cny_2027',
    tier: 'R',
    name: '2027 新春超商暖心商品卡（敬請期待）',
    description: '過年走春暖心補給電子商品卡。',
    base_weight: 300,
    is_grand_prize: 0,
    is_unlimited: 0,
    total_stock: 30,
    codePrefix: 'CNY27-R'
  },
  {
    id: 'cny27_n_fortune',
    event_id: 'cny_2027',
    tier: 'N',
    name: '2027 新春開運御守籤',
    description: '滿滿新春祝福與 +10 好運值加成，延續節慶好手氣！',
    base_weight: 500,
    is_grand_prize: 0,
    is_unlimited: 1,
    total_stock: 0,
    codePrefix: null
  }
];

async function upsertPrizesWithCodes(db, prizes) {
  for (const p of prizes) {
    await db.run(
      `INSERT OR REPLACE INTO prizes (id, event_id, tier, name, description, base_weight, is_grand_prize, is_unlimited, total_stock)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [p.id, p.event_id, p.tier, p.name, p.description, p.base_weight, p.is_grand_prize, p.is_unlimited, p.total_stock]
    );

    if (!p.is_unlimited && p.total_stock > 0 && p.codePrefix) {
      const existing = await db.first(`SELECT COUNT(*) AS cnt FROM prize_codes WHERE prize_id = ?`, [p.id]);
      if (!existing || Number(existing.cnt) === 0) {
        for (let i = 1; i <= p.total_stock; i++) {
          const suffix = String(i).padStart(4, '0');
          await db.run(
            `INSERT INTO prize_codes (prize_id, code, status) VALUES (?, ?, 'AVAILABLE')`,
            [p.id, `${p.codePrefix}-${suffix}`]
          );
        }
      }
    }
  }
}

async function ensureTableColumn(db, tableName, columnName, columnDef) {
  const cols = await db.query(`PRAGMA table_info(${tableName})`);
  const exists = cols.some((c) => c.name === columnName);
  if (!exists) {
    await db.exec(`ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${columnDef}`);
  }
}

async function applyDataMigrations(db, now) {
  // Always ensure newly added columns exist on existing databases
  await ensureTableColumn(db, 'events', 'draw_start_at', 'INTEGER');
  await ensureTableColumn(db, 'events', 'draw_end_at', 'INTEGER');
  await ensureTableColumn(db, 'users', 'dc_username', 'TEXT');
  await ensureTableColumn(db, 'users', 'dc_avatar', 'TEXT');
  await ensureTableColumn(db, 'users', 'dc_verified_guild_id', 'TEXT');
  await ensureTableColumn(db, 'users', 'dc_joined_at', 'TEXT');

  const migV2 = '20261216_update_xmas26_prizes_v2';
  const applied = await db.first(`SELECT 1 AS ok FROM schema_migrations WHERE id = ?`, [migV2]);
  if (!applied) {
    const legacyIds = [
      'xmas26_ssr_nitro',
      'xmas26_sr_steam',
      'xmas26_r_coffee',
      'xmas26_ssr_nitro_3m',
      'xmas26_sr_steam_300'
    ];
    for (const oldId of legacyIds) {
      await db.run(`DELETE FROM prize_codes WHERE prize_id = ? AND status = 'AVAILABLE'`, [oldId]);
      await db.run(`DELETE FROM prizes WHERE id = ?`, [oldId]);
    }
    await db.run(`DELETE FROM prize_codes WHERE prize_id = 'xmas26_ssr_nitro_basic_1y' AND status = 'AVAILABLE'`);

    await upsertPrizesWithCodes(db, XMAS_2026_PRIZES);
    await db.run(`INSERT OR IGNORE INTO schema_migrations (id, applied_at) VALUES (?, ?)`, [migV2, now]);
  }

  const migV3 = '20261217_xmas26_window_and_discord_oauth';
  const appliedV3 = await db.first(`SELECT 1 AS ok FROM schema_migrations WHERE id = ?`, [migV3]);
  if (!appliedV3) {
    await db.run(
      `UPDATE events
       SET draw_start_at = ?, draw_end_at = ?, dispatch_lock_at = ?, dispatch_at = ?
       WHERE id = 'xmas_2026'`,
      [XMAS_2026_DRAW_START_AT, XMAS_2026_DRAW_END_AT, XMAS_2026_DISPATCH_LOCK_AT, XMAS_2026_DISPATCH_AT]
    );
    await db.run(`INSERT OR IGNORE INTO schema_migrations (id, applied_at) VALUES (?, ?)`, [migV3, now]);
  }

  const migV4 = '20261218_xmas26_window_v2_and_ticket_grants';
  const appliedV4 = await db.first(`SELECT 1 AS ok FROM schema_migrations WHERE id = ?`, [migV4]);
  if (!appliedV4) {
    await db.run(
      `UPDATE events
       SET draw_start_at = ?, draw_end_at = ?, dispatch_lock_at = ?, dispatch_at = ?
       WHERE id = 'xmas_2026'`,
      [XMAS_2026_DRAW_START_AT, XMAS_2026_DRAW_END_AT, XMAS_2026_DISPATCH_LOCK_AT, XMAS_2026_DISPATCH_AT]
    );
    await db.run(
      `INSERT OR IGNORE INTO user_event_ticket_grants (user_id, event_id, granted_amount, granted_at)
       SELECT user_id, last_refill_event_id, 1, updated_at
       FROM user_pool_states
       WHERE last_refill_event_id IS NOT NULL`
    );
    await db.run(`INSERT OR IGNORE INTO schema_migrations (id, applied_at) VALUES (?, ?)`, [migV4, now]);
  }

  const migV5 = '20261220_merge_2026_and_add_cny_2027';
  const appliedV5 = await db.first(`SELECT 1 AS ok FROM schema_migrations WHERE id = ?`, [migV5]);
  if (!appliedV5) {
    // 1. Merge 2026 pools: rename xmas_2026 -> 2026 年終活動抽獎 & remove unused nye_2027
    await db.run(`UPDATE events SET name = '2026 年終活動抽獎' WHERE id = 'xmas_2026'`);
    await db.run(
      `UPDATE prizes
       SET name = '2026 年終暖心幸運祝福籤',
           description = '附贈年終專屬祝福語並累積 +10 好運值，提升下一次抽出 SSR 大獎的機率！'
       WHERE id = 'xmas26_n_fortune'`
    );
    await db.run(
      `DELETE FROM prize_codes
       WHERE status = 'AVAILABLE' AND prize_id IN (SELECT id FROM prizes WHERE event_id = 'nye_2027')`
    );
    await db.run(`DELETE FROM prizes WHERE event_id = 'nye_2027'`);
    await db.run(`DELETE FROM events WHERE id = 'nye_2027'`);

    // 2. Add locked 2027 新春卡池 (cny_2027)
    await db.run(
      `INSERT OR IGNORE INTO events (id, name, pool_category, theme_key, status, auto_refill_cap, draw_start_at, draw_end_at, dispatch_lock_at, dispatch_at, sort_order)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ['cny_2027', '2027 新春卡池', 'festival', 'cny_beige', 'LOCKED', 1, null, null, null, null, 2]
    );
    await upsertPrizesWithCodes(db, CNY_2027_PRIZES);

    await db.run(`INSERT OR IGNORE INTO schema_migrations (id, applied_at) VALUES (?, ?)`, [migV5, now]);
  }
}

export async function ensureInitialized(db) {
  for (const stmt of SCHEMA_STATEMENTS) {
    await db.exec(stmt);
  }

  const now = Math.floor(Date.now() / 1000);
  const row = await db.first('SELECT COUNT(*) AS cnt FROM events');
  if (row && Number(row.cnt) > 0) {
    await applyDataMigrations(db, now);
    return;
  }

  await db.run(
    `INSERT OR IGNORE INTO events (id, name, pool_category, theme_key, status, auto_refill_cap, draw_start_at, draw_end_at, dispatch_lock_at, dispatch_at, sort_order)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      'xmas_2026',
      '2026 年終活動抽獎',
      'festival',
      'christmas_beige',
      'OPEN',
      1,
      XMAS_2026_DRAW_START_AT,
      XMAS_2026_DRAW_END_AT,
      XMAS_2026_DISPATCH_LOCK_AT,
      XMAS_2026_DISPATCH_AT,
      1
    ]
  );

  await db.run(
    `INSERT OR IGNORE INTO events (id, name, pool_category, theme_key, status, auto_refill_cap, draw_start_at, draw_end_at, dispatch_lock_at, dispatch_at, sort_order)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ['cny_2027', '2027 新春卡池', 'festival', 'cny_beige', 'LOCKED', 1, null, null, null, null, 2]
  );

  await upsertPrizesWithCodes(db, [...XMAS_2026_PRIZES, ...CNY_2027_PRIZES]);
  await db.run(
    `INSERT OR IGNORE INTO schema_migrations (id, applied_at) VALUES (?, ?)`,
    ['20261216_update_xmas26_prizes_v2', now]
  );
  await db.run(
    `INSERT OR IGNORE INTO schema_migrations (id, applied_at) VALUES (?, ?)`,
    ['20261217_xmas26_window_and_discord_oauth', now]
  );
  await db.run(
    `INSERT OR IGNORE INTO schema_migrations (id, applied_at) VALUES (?, ?)`,
    ['20261218_xmas26_window_v2_and_ticket_grants', now]
  );
  await db.run(
    `INSERT OR IGNORE INTO schema_migrations (id, applied_at) VALUES (?, ?)`,
    ['20261220_merge_2026_and_add_cny_2027', now]
  );

  // Seed 16-character ticket redemption codes (xxxx-xxxx-xxxx-xxxx)
  const seedCodes = [
    { code: 'XMAS-2026-LIVE-GIFT', pool_category: 'festival', tickets_amount: 2, max_uses: 500, expires_at: null },
    { code: 'FEST-2026-LUCK-STAR', pool_category: 'festival', tickets_amount: 1, max_uses: 500, expires_at: null },
    { code: 'VIP1-XMAS-2026-ONLY', pool_category: 'festival', tickets_amount: 3, max_uses: 1, expires_at: null }
  ];

  for (const tc of seedCodes) {
    await db.run(
      `INSERT OR IGNORE INTO ticket_codes (code, pool_category, tickets_amount, max_uses, current_uses, expires_at, created_at)
       VALUES (?, ?, ?, ?, 0, ?, ?)`,
      [tc.code, tc.pool_category, tc.tickets_amount, tc.max_uses, tc.expires_at, now]
    );
  }
}
