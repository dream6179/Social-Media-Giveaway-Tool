# 全年度大型節日社群抽卡派獎平台（Festive Gacha Platform）

一套可重複用於聖誕節、跨年夜、農曆年等大型節日的輕量社群抽卡派獎網站，採用明亮護眼米色系介面、跨節日抽獎券與好運值繼承、原子防超發庫存鎖定，並針對 iOS Safari 與 Discord 內建瀏覽器最佳化。

## 線上部署網址

- **前端網站（Cloudflare Pages）**：`https://festive-gacha.pages.dev`
- **後端 API（Cloudflare Workers）**：`https://festive-gacha-api.zhtttttt.workers.dev`
- **自動派信排程（Cron Trigger）**：每 5 分鐘執行一次（`*/5 * * * *`）

## 核心功能與規格對照

- **明亮護眼米色系 & 動態節日主題**：主背景 `#F7F3EC`、面板 `#FFFDF9`、暖灰邊框 `#E8E0D5`；支援 `2026 聖誕節`（開放中，松針綠／莓果紅／香檳金）與 `2027 跨年夜`（尚未開放鎖定畫面，晨曦金／煙火藍）即時切換。
- **延遲觸發登入（Lazy Auth）**：訪客免登入即可瀏覽公示獎池與動態機率；點擊抽卡、兌換序號、個人資料或我的中獎紀錄時才彈出登入／註冊視窗。
- **防分身安全驗證**：後端使用 Web Crypto `PBKDF2` + Salt 雜湊密碼；對 `dc_id`、`email`、`normalized_email`（自動規格化 Gmail 小數點與 `+別名`）強制唯一；支援以 Discord ID 或信箱搭配密碼登入。
- **抽獎券雙軌來源 & 跨卡池繼承**：
  - 同屬 `festival` 分類的活動（`2026 聖誕節`、`2027 跨年夜`）共享抽獎券與好運值（Pity）。
  - 開放活動自動補充至上限（預設 1 張，不覆蓋已累積券數）。
  - 支援 16 字直播序號（`XXXX-XXXX-XXXX-XXXX`，忽略大小寫與連字號，支援單次碼與共用每人限領一次碼）。
- **動態機率重分配 & 原子防超發**：限量獎品售罄自動標記為「已全數抽出」並依剩餘獎項權重等比例重分配機率；後端以單執行緒 SQLite 原子語句鎖定 `prize_codes` 防止高併發超發。
- **派信前鎖定期防撞車**：進入 `dispatch_lock_at` 鎖定期後，前後端同步鎖定信箱修改（API 回傳 `423 Locked`），按鈕反灰並提示聯繫 `x778888778@gmail.com`。
- **iOS 音效防故障規範**：載入頁面絕不自動播放聲音，僅於使用者實際點擊按鈕交互後解鎖 Web Audio API，提供獨立 BGM／SFX 開關與音量記憶。
- **Discord 內建瀏覽器分享相容**：優先使用 `navigator.share()`，不支援時自動顯示一鍵複製＋可長按全選的純文字框。
- **PWA Network-First**：內建 `manifest.webmanifest` 與 Network-First `sw.js`。

## 專案結構

```text
.
├── migrations/
│   └── 0001_init.sql         # Cloudflare D1 / SQLite 完整 8 張資料表結構
├── worker/
│   ├── wrangler.toml         # Worker、SQLite Durable Object、Cron 設定
│   ├── src/
│   │   ├── index.js          # Worker fetch & scheduled 入口、CORS
│   │   ├── storage_do.js     # SQLite-backed Durable Object 原子儲存層
│   │   ├── db.js             # 統一 SQLite Adapter（相容 DO SQLite / D1 / Node SQLite）
│   │   ├── schema.js         # 自動建表與節慶初始資料種子
│   │   ├── auth.js           # PBKDF2 雜湊、Email 規格化／遮罩、JWT、序號格式化
│   │   ├── gacha.js          # 動態機率、好運值加權、自動補券、原子抽卡
│   │   ├── email.js          # Resend API 冷卻期批次派信與米色系 HTML 信件模板
│   │   └── handlers.js       # 公開 API 與管理端 API 路由
│   └── test/
│       └── api.test.js       # 端對端自動化單元與整合測試
└── web/                      # Cloudflare Pages 靜態前端（HTML / Vanilla CSS / ES Modules）
    ├── index.html
    ├── styles.css
    ├── manifest.webmanifest
    ├── sw.js
    └── js/
        ├── config.js
        ├── api.js
        ├── audio.js
        └── app.js
```

## 預設測試用 16 字序號（初始種子）

| 序號 | 卡池分類 | 增加張數 | 類型 |
| :--- | :--- | :---: | :--- |
| `XMAS-2026-LIVE-GIFT` | `festival` | +2 張 | 共用碼（上限 500 人，每人限領 1 次） |
| `FEST-2026-LUCK-STAR` | `festival` | +1 張 | 共用碼（上限 500 人，每人限領 1 次） |
| `VIP1-XMAS-2026-ONLY` | `festival` | +3 張 | 單人單次專屬碼 |

## 進階設定（Resend 寄信、管理端金鑰與 D1 切換）

### 1. 設定 Worker Secrets（Discord OAuth2、Resend 寄信與管理端金鑰）

```bash
cd worker
npx wrangler secret put DISCORD_CLIENT_SECRET
npx wrangler secret put DISCORD_BOT_TOKEN
npx wrangler secret put RESEND_API_KEY
npx wrangler secret put ADMIN_API_KEY
```

> 非機密設定（`DISCORD_CLIENT_ID`、`DISCORD_REDIRECT_URI`、`DISCORD_GUILD_IDS`、`DISCORD_JOINED_BEFORE`、`FRONTEND_URL`）已配置於 `worker/wrangler.toml` 的 `[vars]` 區塊，程式碼內不寫死任何金鑰或群組 ID。

### 2. 管理端 API（需帶入 Header：`X-Admin-Key: <ADMIN_API_KEY>`）

- 重置指定活動測試資料（同時清除 D1 與 Durable Object 的抽獎紀錄、派信佇列、好運值、抽獎券並還原獎品庫存）：`POST /api/admin/reset-event`
  ```json
  { "event_id": "xmas_2026", "force": false }
  ```
  > 若已超過正式開抽時間（`draw_start_at`），未帶入 `"force": true` 將回傳 `409 Conflict` 防止誤刪正式資料。
- 切換活動狀態／調整時間窗與派信時間：`PATCH /api/admin/events/:eventId`
  ```json
  { "status": "OPEN", "draw_start_at": 1798041600, "draw_end_at": 1798127999, "dispatch_lock_at": 1798170900, "dispatch_at": 1798171200 }
  ```
- 新增 16 字直播抽獎券序號：`POST /api/admin/ticket-codes`
  ```json
  { "code": "NYE7-2027-LIVE-8888", "pool_category": "festival", "tickets_amount": 2, "max_uses": 300 }
  ```
- 批次匯入限量獎品序號：`POST /api/admin/prize-codes`
  ```json
  { "prize_id": "xmas26_sr_point_card_300", "codes": ["CODE-A", "CODE-B"] }
  ```
- 手動觸發一批冷卻期派信：`POST /api/admin/dispatch-now`
- 查看營運統計：`GET /api/admin/stats`

### 3. 儲存引擎說明（SQLite Durable Object / D1 雙相容）

目前線上環境使用 Cloudflare **SQLite-backed Durable Object**（與 D1 採用完全相同的 8 張 SQLite 資料表結構，並提供單執行緒原子鎖定防止高併發超發）。若未來為 API Token 開通 `D1:Edit` 權限並希望切換為獨立 Cloudflare D1，只需建立 D1 資料庫、套用 `migrations/0001_init.sql`，並在 `worker/wrangler.toml` 取消註解 `[[d1_databases]]` 區塊重新部署即可無縫切換。

## 本地開發與測試

```bash
# 執行自動化單元與端對端測試
npm test

# 啟動本地 Worker API (http://127.0.0.1:8787)
npm run dev:worker

# 啟動本地前端預覽
npm run dev:web
```