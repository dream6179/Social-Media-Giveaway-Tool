-- 全年度大型節日社群抽卡派獎平台 — 資料庫結構與初始資料
-- 相容 Cloudflare D1 與 Cloudflare Durable Objects SQLite

-- 1. 活動卡池表
CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY,                  -- 例: 'xmas_2026', 'nye_2027'
  name TEXT NOT NULL,                   -- 例: '2026 聖誕節', '2027 跨年夜'
  pool_category TEXT NOT NULL,          -- 例: 'festival' (同類共享券與好運值)
  theme_key TEXT NOT NULL,              -- 例: 'christmas_beige', 'nye_beige'
  status TEXT NOT NULL DEFAULT 'LOCKED',-- 'OPEN', 'LOCKED', 'COOLDOWN', 'ENDED'
  auto_refill_cap INTEGER DEFAULT 1,    -- 自動補充上限 (預設 1)
  draw_start_at INTEGER,                -- 正式開抽時間 (Unix Timestamp 秒，使用明確 +08:00 換算)
  draw_end_at INTEGER,                  -- 截止抽卡時間 (Unix Timestamp 秒，使用明確 +08:00 換算)
  dispatch_lock_at INTEGER,             -- 派信鎖定開始時間 (Unix Timestamp 秒)
  dispatch_at INTEGER,                  -- 冷卻期開始派信時間 (Unix Timestamp 秒)
  sort_order INTEGER DEFAULT 0
);

-- 2. 使用者表
CREATE TABLE IF NOT EXISTS users (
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
);

-- 3. 玩家卡池分類狀態表（跨同性質活動繼承）
CREATE TABLE IF NOT EXISTS user_pool_states (
  user_id TEXT NOT NULL,
  pool_category TEXT NOT NULL,
  tickets INTEGER NOT NULL DEFAULT 0,
  luck_points INTEGER NOT NULL DEFAULT 0,
  last_refill_event_id TEXT,            -- 記錄最後一次觸發自動補充的活動或波次
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, pool_category)
);

-- 4. 獎品定義表
CREATE TABLE IF NOT EXISTS prizes (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL,
  tier TEXT NOT NULL,                   -- 'SSR', 'SR', 'R', 'N'
  name TEXT NOT NULL,
  description TEXT,
  base_weight INTEGER NOT NULL,         -- 基礎權重
  is_grand_prize INTEGER DEFAULT 0,     -- 1: 抽中時重置好運值
  is_unlimited INTEGER DEFAULT 0,       -- 1: 無限庫存(如銘謝惠顧/運勢籤), 0: 限量序號
  total_stock INTEGER DEFAULT 0
);

-- 5. 限量獎品序號池
CREATE TABLE IF NOT EXISTS prize_codes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  prize_id TEXT NOT NULL,
  code TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'AVAILABLE', -- 'AVAILABLE', 'RESERVED', 'SENT'
  winner_user_id TEXT,
  reserved_at INTEGER
);

-- 6. 抽獎紀錄與派信佇列
CREATE TABLE IF NOT EXISTS draws (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  event_id TEXT NOT NULL,
  prize_id TEXT NOT NULL,
  prize_code_id INTEGER,                -- 對應限量序號 ID，無限獎項為 NULL
  email_status TEXT NOT NULL DEFAULT 'PENDING_SEND', -- 'NONE', 'PENDING_SEND', 'SENT', 'FAILED'
  sent_at INTEGER,
  created_at INTEGER NOT NULL
);

-- 7. 16 字抽獎券兌換序號表 (xxxx-xxxx-xxxx-xxxx)
CREATE TABLE IF NOT EXISTS ticket_codes (
  code TEXT PRIMARY KEY,                -- 統一存大寫含連字號，如 'ABCD-1234-EFGH-5678'
  pool_category TEXT NOT NULL,
  tickets_amount INTEGER NOT NULL DEFAULT 1,
  max_uses INTEGER NOT NULL DEFAULT 1,
  current_uses INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER,
  created_at INTEGER NOT NULL
);

-- 8. 序號兌換紀錄表（防止同一人重複領取共用碼）
CREATE TABLE IF NOT EXISTS ticket_code_redemptions (
  code TEXT NOT NULL,
  user_id TEXT NOT NULL,
  redeemed_at INTEGER NOT NULL,
  PRIMARY KEY (code, user_id)
);

-- 9. 活動卡池首次免費抽獎券發放紀錄（每卡池每人固定 1 抽，不跨日自動補券）
CREATE TABLE IF NOT EXISTS user_event_ticket_grants (
  user_id TEXT NOT NULL,
  event_id TEXT NOT NULL,
  granted_amount INTEGER NOT NULL DEFAULT 1,
  granted_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, event_id)
);

-- 效能索引
CREATE INDEX IF NOT EXISTS idx_prizes_event ON prizes(event_id);
CREATE INDEX IF NOT EXISTS idx_prize_codes_available ON prize_codes(prize_id, status);
CREATE INDEX IF NOT EXISTS idx_draws_user ON draws(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_draws_pending ON draws(email_status, event_id);
CREATE INDEX IF NOT EXISTS idx_event_grants_event ON user_event_ticket_grants(event_id);
