// Canonical SQLite schema & festive initial seed (mirrors migrations/0001_init.sql)

export const SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS events (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    pool_category TEXT NOT NULL,
    theme_key TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'LOCKED',
    auto_refill_cap INTEGER DEFAULT 1,
    dispatch_lock_at INTEGER,
    dispatch_at INTEGER,
    sort_order INTEGER DEFAULT 0
  )`,
  `CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    dc_id TEXT NOT NULL UNIQUE,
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
  `CREATE INDEX IF NOT EXISTS idx_prizes_event ON prizes(event_id)`,
  `CREATE INDEX IF NOT EXISTS idx_prize_codes_available ON prize_codes(prize_id, status)`,
  `CREATE INDEX IF NOT EXISTS idx_draws_user ON draws(user_id, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_draws_pending ON draws(email_status, event_id)`
];

export async function ensureInitialized(db) {
  for (const stmt of SCHEMA_STATEMENTS) {
    await db.exec(stmt);
  }

  const row = await db.first('SELECT COUNT(*) AS cnt FROM events');
  if (row && Number(row.cnt) > 0) {
    return;
  }

  const now = Math.floor(Date.now() / 1000);
  // 2026-12-26 20:00:00+08:00 (dispatch_at) and 5 min earlier (dispatch_lock_at)
  const xmasDispatchAt = 1798286400;
  const xmasLockAt = xmasDispatchAt - 300;
  // 2027-01-01 20:00:00+08:00
  const nyeDispatchAt = 1798804800;
  const nyeLockAt = nyeDispatchAt - 300;

  await db.run(
    `INSERT OR IGNORE INTO events (id, name, pool_category, theme_key, status, auto_refill_cap, dispatch_lock_at, dispatch_at, sort_order)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ['xmas_2026', '2026 聖誕節', 'festival', 'christmas_beige', 'OPEN', 1, xmasLockAt, xmasDispatchAt, 1]
  );

  await db.run(
    `INSERT OR IGNORE INTO events (id, name, pool_category, theme_key, status, auto_refill_cap, dispatch_lock_at, dispatch_at, sort_order)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ['nye_2027', '2027 跨年夜', 'festival', 'nye_beige', 'LOCKED', 1, nyeLockAt, nyeDispatchAt, 2]
  );

  const seedPrizes = [
    // 2026 Christmas prizes
    {
      id: 'xmas26_ssr_nitro',
      event_id: 'xmas_2026',
      tier: 'SSR',
      name: 'Discord Nitro 年度尊榮序號',
      description: '全年高畫質直播、專屬動態頭像與伺服器加成，限量聖誕壓軸大獎。',
      base_weight: 50,
      is_grand_prize: 1,
      is_unlimited: 0,
      total_stock: 3,
      codePrefix: 'NITRO-XMAS26'
    },
    {
      id: 'xmas26_sr_steam',
      event_id: 'xmas_2026',
      tier: 'SR',
      name: 'Steam 禮物卡 NT$500 序號',
      description: '聖誕冬季特賣必備禮物卡，可自由兌換任何遊戲與 DLC。',
      base_weight: 150,
      is_grand_prize: 0,
      is_unlimited: 0,
      total_stock: 8,
      codePrefix: 'STEAM500-XMAS26'
    },
    {
      id: 'xmas26_r_coffee',
      event_id: 'xmas_2026',
      tier: 'R',
      name: '超商暖心熱可可／拿鐵電子券',
      description: '寒冬深夜蹲點抽卡必備暖手飲品電子兌換序號。',
      base_weight: 300,
      is_grand_prize: 0,
      is_unlimited: 0,
      total_stock: 20,
      codePrefix: 'COCOA-XMAS26'
    },
    {
      id: 'xmas26_n_fortune',
      event_id: 'xmas_2026',
      tier: 'N',
      name: '2026 聖誕暖心幸運祝福籤',
      description: '附贈節慶專屬祝福語並累積 +10 好運值，提升下一次抽出 SSR 大獎的機率！',
      base_weight: 500,
      is_grand_prize: 0,
      is_unlimited: 1,
      total_stock: 0,
      codePrefix: null
    },
    // 2027 NYE preview prizes
    {
      id: 'nye27_ssr_bundle',
      event_id: 'nye_2027',
      tier: 'SSR',
      name: '2027 跨年豪華電競點數大禮包',
      description: '迎接嶄新年度的頂級限量跨年大獎（跨年夜開放抽選）。',
      base_weight: 50,
      is_grand_prize: 1,
      is_unlimited: 0,
      total_stock: 2,
      codePrefix: 'NYE27-SSR'
    },
    {
      id: 'nye27_sr_points',
      event_id: 'nye_2027',
      tier: 'SR',
      name: 'Steam / MyCard 300 元序號',
      description: '新年開局必備遊戲點數序號。',
      base_weight: 180,
      is_grand_prize: 0,
      is_unlimited: 0,
      total_stock: 10,
      codePrefix: 'NYE27-SR'
    },
    {
      id: 'nye27_r_drink',
      event_id: 'nye_2027',
      tier: 'R',
      name: '跨年元氣能量飲電子兌換券',
      description: '陪你一起守歲倒數的暖心補給。',
      base_weight: 270,
      is_grand_prize: 0,
      is_unlimited: 0,
      total_stock: 20,
      codePrefix: 'NYE27-R'
    },
    {
      id: 'nye27_n_fortune',
      event_id: 'nye_2027',
      tier: 'N',
      name: '2027 新年開運御守籤',
      description: '滿滿新年祝福與 +10 好運值加成，延續節慶好手氣！',
      base_weight: 500,
      is_grand_prize: 0,
      is_unlimited: 1,
      total_stock: 0,
      codePrefix: null
    }
  ];

  for (const p of seedPrizes) {
    await db.run(
      `INSERT OR IGNORE INTO prizes (id, event_id, tier, name, description, base_weight, is_grand_prize, is_unlimited, total_stock)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [p.id, p.event_id, p.tier, p.name, p.description, p.base_weight, p.is_grand_prize, p.is_unlimited, p.total_stock]
    );

    if (!p.is_unlimited && p.total_stock > 0 && p.codePrefix) {
      for (let i = 1; i <= p.total_stock; i++) {
        const suffix = String(i).padStart(4, '0');
        await db.run(
          `INSERT INTO prize_codes (prize_id, code, status) VALUES (?, ?, 'AVAILABLE')`,
          [p.id, `${p.codePrefix}-${suffix}`]
        );
      }
    }
  }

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
