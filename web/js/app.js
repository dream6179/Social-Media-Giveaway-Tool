// Main frontend controller:
// - Server time sync (/api/time + /api/init)
// - Dynamic festival theming (christmas_beige / nye_beige)
// - Lazy Auth (guest browsing, prompt on Draw / Redeem / My Prizes / Profile)
// - 3D card flip draw animation + confetti + iOS-safe gesture-unlocked Web Audio
// - Profile dispatch-lock enforcement & Discord-safe share fallback

import { api, getAuthToken, setAuthToken, getSyncedNowSec } from './api.js';
import { audioEngine } from './audio.js';
import { SUPPORT_EMAIL } from './config.js';

const state = {
  events: [],
  selectedEventId: 'xmas_2026',
  currentPool: [],
  supportEmail: SUPPORT_EMAIL,
  user: null,
  poolStates: {},
  draws: [],
  profileLocked: false,
  profileLockMessage: null,
  activeTab: 'pool',
  isDrawing: false,
  pendingAction: null
};

const $ = (id) => document.getElementById(id);

// ==================== Utilities ====================
function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function showToast(message, type = 'info') {
  const container = $('toast-container');
  const el = document.createElement('div');
  el.className = `toast ${type === 'success' ? 'toast-success' : type === 'error' ? 'toast-error' : ''}`;
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity 0.25s ease';
    setTimeout(() => el.remove(), 260);
  }, 3200);
}

function formatDateTime(unixSec) {
  if (!unixSec) return '-';
  const d = new Date(unixSec * 1000);
  return d.toLocaleString('zh-TW', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  });
}

function formatCountdown(diffSec) {
  if (diffSec <= 0) return '00:00:00';
  const days = Math.floor(diffSec / 86400);
  const hours = Math.floor((diffSec % 86400) / 3600);
  const mins = Math.floor((diffSec % 3600) / 60);
  const secs = diffSec % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return days > 0 ? `${days}天 ${pad(hours)}:${pad(mins)}:${pad(secs)}` : `${pad(hours)}:${pad(mins)}:${pad(secs)}`;
}

function formatCodeInput(raw) {
  const clean = String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 16);
  const parts = [];
  for (let i = 0; i < clean.length; i += 4) {
    parts.push(clean.slice(i, i + 4));
  }
  return parts.join('-');
}

function launchConfetti(tier) {
  const layer = $('confetti-layer');
  const count = tier === 'SSR' ? 46 : tier === 'SR' ? 28 : 16;
  const colors = ['#2E6F40', '#C84B31', '#D4A359', '#4A6FA5', '#E8B86D'];

  for (let i = 0; i < count; i++) {
    const piece = document.createElement('span');
    piece.className = 'confetti-piece';
    piece.style.left = `${Math.random() * 100}%`;
    piece.style.backgroundColor = colors[i % colors.length];
    piece.style.animationDelay = `${Math.random() * 0.45}s`;
    piece.style.animationDuration = `${1.6 + Math.random() * 1.1}s`;
    layer.appendChild(piece);
    setTimeout(() => piece.remove(), 3000);
  }
}

// ==================== Modal Helpers ====================
function openModal(id) {
  $(id)?.classList.remove('hidden');
}

function closeModal(id) {
  $(id)?.classList.add('hidden');
}

function closeAllModals() {
  document.querySelectorAll('.modal-backdrop').forEach((m) => m.classList.add('hidden'));
}

function requireAuth(pendingAction) {
  if (state.user && getAuthToken()) return true;
  state.pendingAction = pendingAction;
  switchAuthMode('login');
  openModal('modal-auth');
  return false;
}

function switchAuthMode(mode) {
  const isLogin = mode === 'login';
  $('auth-tab-login').classList.toggle('active', isLogin);
  $('auth-tab-login').setAttribute('aria-selected', String(isLogin));
  $('auth-tab-register').classList.toggle('active', !isLogin);
  $('auth-tab-register').setAttribute('aria-selected', String(!isLogin));
  $('form-login').classList.toggle('hidden', !isLogin);
  $('form-register').classList.toggle('hidden', isLogin);
  $('login-error').classList.add('hidden');
  $('register-error').classList.add('hidden');
}

// ==================== Rendering ====================
function getSelectedEvent() {
  return state.events.find((e) => e.id === state.selectedEventId) || state.events[0] || null;
}

function renderEventSelector() {
  const sel = $('event-selector');
  sel.innerHTML = '';
  for (const ev of state.events) {
    const opt = document.createElement('option');
    opt.value = ev.id;
    const tag = ev.status === 'OPEN' ? '開放中' : ev.status === 'LOCKED' ? '尚未開放' : ev.status === 'COOLDOWN' ? '派信中' : '已結束';
    opt.textContent = `${ev.name}（${tag}）`;
    if (ev.id === state.selectedEventId) opt.selected = true;
    sel.appendChild(opt);
  }
}

function renderThemeAndHero() {
  const ev = getSelectedEvent();
  if (!ev) return;

  document.documentElement.setAttribute('data-theme', ev.theme_key || 'christmas_beige');

  $('event-title').textContent = ev.name;
  $('pool-category-chip').textContent = `${ev.pool_category === 'festival' ? '節慶卡池' : ev.pool_category}・跨節日共享券與好運值`;
  $('ticket-pool-tag').textContent = ev.pool_category;
  $('card-front-title').textContent = ev.id === 'nye_2027' ? '2027 跨年幸運禮盒' : `${ev.name} 幸運禮盒`;
  $('card-front-eyebrow').textContent = ev.id === 'nye_2027' ? 'NEW YEAR EVE EDITION' : 'CHRISTMAS EDITION';

  const badge = $('event-status-badge');
  badge.className = 'status-badge';
  if (ev.status === 'OPEN') {
    badge.classList.add('status-open');
    badge.textContent = '開放抽卡中';
    $('event-subtitle').textContent = '溫暖護眼米色系・免登入自由瀏覽獎池機率，按下抽卡再綁定帳號';
  } else if (ev.status === 'LOCKED') {
    badge.classList.add('status-locked');
    badge.textContent = '尚未開放';
    $('event-subtitle').textContent = '本檔期卡池籌備中，已累積的節慶抽獎券與好運值將於開放後自動繼承';
  } else if (ev.status === 'COOLDOWN') {
    badge.classList.add('status-cooldown');
    badge.textContent = '冷卻期派信中';
    $('event-subtitle').textContent = '本檔期抽卡已截止，系統正依序寄出限量獎品序號至得獎者信箱';
  } else {
    badge.classList.add('status-locked');
    badge.textContent = '活動已結束';
    $('event-subtitle').textContent = '感謝所有社群夥伴熱情參與，敬請期待下一場節日活動';
  }

  // Stage visibility
  $('stage-open').classList.toggle('hidden', ev.status !== 'OPEN');
  $('stage-locked').classList.toggle('hidden', ev.status !== 'LOCKED');
  $('stage-cooldown').classList.toggle('hidden', ev.status !== 'COOLDOWN' && ev.status !== 'ENDED');

  if (ev.status === 'LOCKED') {
    $('locked-title').textContent = `${ev.name} — 尚未開放，敬請期待`;
    const openEv = state.events.find((e) => e.status === 'OPEN');
    const backBtn = $('btn-back-open-event');
    if (openEv) {
      backBtn.classList.remove('hidden');
      backBtn.textContent = `切換至開放中的「${openEv.name}」`;
    } else {
      backBtn.classList.add('hidden');
    }
  }

  if (ev.status === 'ENDED') {
    $('cooldown-title').textContent = `${ev.name} 活動已圓滿結束`;
  } else if (ev.status === 'COOLDOWN') {
    $('cooldown-title').textContent = `${ev.name} — 冷卻期批次派信中`;
  }

  renderCountdown();
}

function renderCountdown() {
  const ev = getSelectedEvent();
  const strip = $('countdown-strip');
  if (!ev || (!ev.dispatch_at && !ev.dispatch_lock_at) || ev.status === 'ENDED') {
    strip.classList.add('hidden');
    return;
  }

  const now = getSyncedNowSec();
  if (ev.dispatch_lock_at && now < ev.dispatch_lock_at) {
    strip.classList.remove('hidden');
    $('countdown-label').textContent = ev.status === 'LOCKED' ? '預計派信鎖定時間' : '距離派信前 5 分鐘鎖定';
    $('countdown-value').textContent = formatCountdown(ev.dispatch_lock_at - now);
  } else if (ev.dispatch_at && now < ev.dispatch_at) {
    strip.classList.remove('hidden');
    $('countdown-label').textContent = '派信作業鎖定中・距離批次寄信';
    $('countdown-value').textContent = formatCountdown(ev.dispatch_at - now);
  } else if (ev.status === 'COOLDOWN') {
    strip.classList.remove('hidden');
    $('countdown-label').textContent = '派信作業狀態';
    $('countdown-value').textContent = '冷卻期自動發信中';
  } else {
    strip.classList.add('hidden');
  }
}

function isEffectiveProfileLocked() {
  if (state.profileLocked) return true;
  const ev = getSelectedEvent();
  if (ev && ev.dispatch_locked) return true;
  if (ev && ev.dispatch_lock_at && ev.status !== 'ENDED' && getSyncedNowSec() >= ev.dispatch_lock_at) {
    if (ev.status === 'COOLDOWN') return true;
  }
  return false;
}

function renderUserMetricsAndLock() {
  const ev = getSelectedEvent();
  const poolCategory = ev?.pool_category || 'festival';
  const locked = isEffectiveProfileLocked();
  const lockMsg = state.profileLockMessage || `派信作業中暫停修改，急件請聯繫 ${state.supportEmail}`;

  // Global dispatch lock banner
  const lockBanner = $('dispatch-lock-banner');
  lockBanner.classList.toggle('hidden', !locked);
  $('dispatch-lock-banner-text').textContent = lockMsg;

  // Profile button visual state
  const profileBtn = $('btn-profile');
  profileBtn.classList.toggle('is-locked', locked);
  profileBtn.title = locked ? lockMsg : '個人資料編輯';
  $('profile-btn-label').textContent = state.user ? (locked ? '資料鎖定' : '個人資料') : '個人資料';

  // Profile modal lock controls
  $('profile-lock-notice').classList.toggle('hidden', !locked);
  $('profile-lock-text').textContent = lockMsg;
  $('profile-new-email').disabled = locked;
  $('profile-confirm-password').disabled = locked;
  $('btn-profile-save').disabled = locked;
  $('btn-profile-save').textContent = locked ? '派信作業中暫停修改' : '儲存新信箱';

  if (state.user) {
    $('profile-dc-id').textContent = state.user.dc_id;
    $('profile-masked-email').textContent = state.user.masked_email;
    $('user-inline-status').textContent = `已登入：${state.user.dc_id}（${state.user.masked_email}）`;

    const ps = state.poolStates[poolCategory] || { tickets: 0, luck_points: 0, luck_max: 100, luck_multiplier: 1 };
    $('ticket-count').textContent = String(ps.tickets);
    $('ticket-hint').textContent = ps.tickets > 0 ? '張可用（同卡池通用）' : '已用完，可兌換序號補充';

    const luckMax = ps.luck_max || 100;
    const pct = Math.min(100, Math.round((ps.luck_points / luckMax) * 100));
    $('luck-bar-fill').style.width = `${pct}%`;
    $('luck-progress-bar').setAttribute('aria-valuenow', String(ps.luck_points));
    $('luck-points-text').textContent = `${ps.luck_points} / ${luckMax} 點`;
    $('luck-multiplier').textContent = `${Number(ps.luck_multiplier || 1).toFixed(2)}x`;

    const drawBtn = $('btn-draw');
    if (!state.isDrawing) {
      drawBtn.disabled = ps.tickets <= 0;
      $('btn-draw-label').textContent =
        ps.tickets > 0 ? '立即抽卡（消耗 1 張抽獎券）' : '抽獎券不足（請先兌換序號）';
    }
  } else {
    $('ticket-count').textContent = '1';
    $('ticket-hint').textContent = '登入免費領取 1 張初始券';
    $('luck-bar-fill').style.width = '0%';
    $('luck-progress-bar').setAttribute('aria-valuenow', '0');
    $('luck-points-text').textContent = '0 / 100 點';
    $('luck-multiplier').textContent = '1.00x';
    $('user-inline-status').textContent = '訪客模式：點擊抽卡時再快速登入或註冊';
    if (!state.isDrawing) {
      $('btn-draw').disabled = false;
      $('btn-draw-label').textContent = '立即抽卡（免費體驗）';
    }
  }
}

function renderPrizePool() {
  const list = $('prize-list');
  if (!state.currentPool || state.currentPool.length === 0) {
    list.innerHTML = '<div class="empty-state">此活動尚無公示獎品資料。</div>';
    return;
  }

  const ev = getSelectedEvent();
  const ps = state.user ? state.poolStates[ev?.pool_category || 'festival'] : null;
  const hasLuckBoost = ps && ps.luck_points > 0;

  list.innerHTML = state.currentPool
    .map((p) => {
      const soldOut = !p.in_stock;
      const stockClass = p.is_unlimited
        ? 'stock-unlimited'
        : soldOut
        ? 'stock-soldout'
        : 'stock-available';
      const stockLabel = p.is_unlimited
        ? '無限供應'
        : soldOut
        ? '已全數抽出'
        : `有庫存（剩 ${p.remaining_stock} 份）`;

      const oddsText = soldOut ? '0.00%' : `${Number(p.effective_probability).toFixed(2)}%`;
      const showLuckNote = !soldOut && hasLuckBoost && p.is_grand_prize && p.luck_probability !== p.effective_probability;
      const luckSub = showLuckNote
        ? `<span class="odds-sub">好運加成後 ${Number(p.luck_probability).toFixed(2)}%</span>`
        : p.effective_probability !== p.base_probability && !soldOut
        ? `<span class="odds-sub">原基礎 ${Number(p.base_probability).toFixed(2)}%</span>`
        : '';

      return `
        <article class="prize-row ${soldOut ? 'is-sold-out' : ''}">
          <span class="tier-badge tier-${escapeHtml(p.tier)}">${escapeHtml(p.tier)}</span>
          <div class="prize-info">
            <div class="prize-name-row">
              <span class="prize-name">${escapeHtml(p.name)}</span>
              ${p.is_grand_prize ? '<span class="grand-tag">好運值加成大獎</span>' : ''}
            </div>
            <p class="prize-desc">${escapeHtml(p.description)}</p>
          </div>
          <div class="prize-right">
            <span class="odds-value">${oddsText}</span>
            ${luckSub}
            <span class="stock-pill ${stockClass}">${stockLabel}</span>
          </div>
        </article>
      `;
    })
    .join('');
}

function renderHistory() {
  const guestPrompt = $('history-guest-prompt');
  const list = $('history-list');
  const countBadge = $('history-count-badge');

  if (!state.user) {
    guestPrompt.classList.remove('hidden');
    list.innerHTML = '';
    countBadge.classList.add('hidden');
    return;
  }

  guestPrompt.classList.add('hidden');
  countBadge.textContent = String(state.draws.length);
  countBadge.classList.toggle('hidden', state.draws.length === 0);

  if (state.draws.length === 0) {
    list.innerHTML = '<div class="empty-state">尚未有抽卡紀錄，快去上方抽卡舞台試試手氣吧！</div>';
    return;
  }

  const statusMap = {
    PENDING_SEND: { cls: 'dispatch-pending', label: '等待冷卻期發信' },
    SENT: { cls: 'dispatch-sent', label: '已寄出至信箱' },
    FAILED: { cls: 'dispatch-failed', label: '發信異常' },
    NONE: { cls: 'dispatch-none', label: '數位祝福籤' }
  };

  list.innerHTML = state.draws
    .map((d) => {
      const st = statusMap[d.email_status] || statusMap.PENDING_SEND;
      return `
        <article class="history-row">
          <div class="history-left">
            <span class="tier-badge tier-${escapeHtml(d.tier)}">${escapeHtml(d.tier)}</span>
            <div>
              <div class="prize-name">${escapeHtml(d.prize_name)}</div>
              <div class="history-meta">${escapeHtml(d.event_name)}・${formatDateTime(d.created_at)}</div>
            </div>
          </div>
          <span class="dispatch-pill ${st.cls}">${st.label}</span>
        </article>
      `;
    })
    .join('');
}

function renderAudioControls() {
  const s = audioEngine.getState();
  $('toggle-bgm').checked = s.bgmEnabled;
  $('range-bgm').value = String(Math.round(s.bgmVolume * 100));
  $('val-bgm').textContent = `${Math.round(s.bgmVolume * 100)}%`;

  $('toggle-sfx').checked = s.sfxEnabled;
  $('range-sfx').value = String(Math.round(s.sfxVolume * 100));
  $('val-sfx').textContent = `${Math.round(s.sfxVolume * 100)}%`;

  const anyOn = s.bgmEnabled || s.sfxEnabled;
  $('btn-audio').classList.toggle('is-active-audio', s.unlocked && anyOn);
}

function switchTab(tabName) {
  if (tabName === 'history' && !state.user) {
    // Lazy Auth: prompt auth modal when guest clicks "我的中獎紀錄"
    state.activeTab = 'history';
    updateTabDom();
    requireAuth(() => {
      state.activeTab = 'history';
      updateTabDom();
    });
    return;
  }
  state.activeTab = tabName;
  updateTabDom();
}

function updateTabDom() {
  const isPool = state.activeTab === 'pool';
  $('tab-btn-pool').classList.toggle('active', isPool);
  $('tab-btn-pool').setAttribute('aria-selected', String(isPool));
  $('tab-btn-history').classList.toggle('active', !isPool);
  $('tab-btn-history').setAttribute('aria-selected', String(!isPool));
  $('panel-pool').classList.toggle('hidden', !isPool);
  $('panel-history').classList.toggle('hidden', isPool);
}

// ==================== Data Fetching ====================
async function loadEventPool(eventId) {
  try {
    const data = await api.getPool(eventId);
    state.currentPool = data.prizes || [];
    // Refresh event snapshot if updated
    const idx = state.events.findIndex((e) => e.id === eventId);
    if (idx >= 0 && data.event) {
      state.events[idx] = { ...state.events[idx], ...data.event };
    }
    renderThemeAndHero();
    renderUserMetricsAndLock();
    renderPrizePool();
  } catch (err) {
    showToast(err.message || '載入獎池失敗', 'error');
  }
}

async function loadUserProfile() {
  if (!getAuthToken()) {
    state.user = null;
    state.poolStates = {};
    state.draws = [];
    state.profileLocked = false;
    state.profileLockMessage = null;
    renderUserMetricsAndLock();
    renderHistory();
    return;
  }
  try {
    const me = await api.getMe();
    applyProfilePayload(me);
  } catch (err) {
    if (err.status === 401) {
      setAuthToken('');
      state.user = null;
      state.poolStates = {};
      state.draws = [];
    }
    renderUserMetricsAndLock();
    renderHistory();
  }
}

function applyProfilePayload(payload) {
  state.user = payload.user || null;
  state.poolStates = payload.pool_states || {};
  state.draws = payload.draws || [];
  state.profileLocked = Boolean(payload.profile_locked);
  state.profileLockMessage = payload.profile_lock_message || null;
  renderUserMetricsAndLock();
  renderPrizePool();
  renderHistory();
}

async function bootstrap() {
  // Register Network-First PWA Service Worker
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }

  renderAudioControls();
  audioEngine.onChange(renderAudioControls);

  try {
    // Sync server clock (/api/time) and fetch event list (/api/init) in parallel
    const [, initData] = await Promise.all([api.syncTime().catch(() => null), api.init()]);
    state.events = initData.events || [];
    if (initData.supportEmail) state.supportEmail = initData.supportEmail;

    // Pick default open event (2026 聖誕節) or first event
    const openEv = state.events.find((e) => e.status === 'OPEN') || state.events[0];
    if (openEv) {
      state.selectedEventId = openEv.id;
    }

    renderEventSelector();
    renderThemeAndHero();

    await Promise.all([
      loadUserProfile(),
      state.selectedEventId ? loadEventPool(state.selectedEventId) : Promise.resolve()
    ]);
  } catch (err) {
    $('prize-list').innerHTML = `<div class="empty-state">無法連線至活動伺服器，請稍後重新整理。</div>`;
    showToast(err.message || '初始化失敗', 'error');
  }

  // Server-synced countdown tick
  window.setInterval(renderCountdown, 1000);
}

// ==================== Actions ====================
async function handleDraw() {
  if (state.isDrawing) return;
  if (!requireAuth(() => handleDraw())) return;

  const ev = getSelectedEvent();
  if (!ev || ev.status !== 'OPEN') {
    showToast('此活動目前尚未開放抽卡', 'error');
    return;
  }

  const card = $('gacha-card');
  const drawBtn = $('btn-draw');
  state.isDrawing = true;
  drawBtn.disabled = true;
  $('btn-draw-label').textContent = '正在開啟幸運禮盒...';

  // Reset card to front & play shake + draw SFX
  card.classList.remove('is-flipped');
  card.classList.add('is-shaking');
  audioEngine.playSfx('draw_start');

  try {
    const [result] = await Promise.all([
      api.draw(ev.id),
      new Promise((resolve) => setTimeout(resolve, 680))
    ]);

    card.classList.remove('is-shaking');

    // Populate revealed card back
    const draw = result.draw;
    const tierEl = $('result-tier');
    tierEl.className = `result-tier-pill tier-${draw.tier}`;
    tierEl.textContent = `${draw.tier} 獎勵`;
    $('result-prize-name').textContent = draw.name;
    $('result-prize-desc').textContent = draw.description || '';

    const fortuneEl = $('result-fortune');
    if (draw.fortune) {
      fortuneEl.textContent = draw.fortune;
      fortuneEl.classList.remove('hidden');
    } else {
      fortuneEl.classList.add('hidden');
    }

    $('result-dispatch-note').textContent = draw.is_unlimited
      ? `好運值 +${Math.max(0, result.pool_state.luck_delta || 0)}，歐氣持續累積中！`
      : '已鎖定限量序號！將於冷卻期自動寄送至你的綁定信箱';

    // Flip card & celebrate
    card.classList.add('is-flipped');
    const sfxKey = draw.tier === 'SSR' ? 'win_ssr' : draw.tier === 'SR' ? 'win_sr' : draw.tier === 'R' ? 'win_r' : 'win_n';
    audioEngine.playSfx(sfxKey);
    if (draw.tier !== 'N') {
      launchConfetti(draw.tier);
    }

    // Update pool & user state seamlessly
    state.currentPool = result.prizes || state.currentPool;
    if (result.pool_state) {
      state.poolStates[result.pool_state.pool_category] = {
        ...(state.poolStates[result.pool_state.pool_category] || {}),
        ...result.pool_state
      };
    }
    state.draws.unshift({
      id: draw.id,
      event_id: draw.event_id,
      event_name: draw.event_name,
      prize_id: draw.prize_id,
      tier: draw.tier,
      prize_name: draw.name,
      prize_description: draw.description,
      is_unlimited: draw.is_unlimited,
      email_status: draw.email_status,
      sent_at: null,
      created_at: draw.created_at
    });

    renderPrizePool();
    renderHistory();
  } catch (err) {
    card.classList.remove('is-shaking');
    audioEngine.playSfx('error');
    showToast(err.message || '抽卡失敗，請稍後再試', 'error');
  } finally {
    state.isDrawing = false;
    renderUserMetricsAndLock();
  }
}

async function handleShare() {
  const ev = getSelectedEvent();
  const title = `🎄 ${ev ? ev.name : '節慶社群'} 抽卡派獎活動`;
  const shareUrl = window.location.origin + window.location.pathname;
  const shareText = `${title}\n快來一起參加社群節日抽卡！免登入先看公示機率，跨節日抽獎券與好運值無縫繼承：\n${shareUrl}`;

  if (navigator.share) {
    try {
      await navigator.share({ title, text: shareText, url: shareUrl });
      return;
    } catch (err) {
      // If user explicitly cancelled native share sheet, stop quietly; otherwise fall back to modal
      if (err && err.name === 'AbortError') return;
    }
  }

  // Fallback for Discord In-App Browser & desktop browsers
  const box = $('share-text-box');
  box.value = shareText;
  openModal('modal-share');
  setTimeout(() => {
    box.focus();
    box.select();
  }, 60);
}

async function copyShareText() {
  const box = $('share-text-box');
  const text = box.value;
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
    } else {
      box.focus();
      box.select();
      document.execCommand('copy');
    }
    audioEngine.playSfx('success');
    showToast('已複製分享內容！可直接貼到 Discord 或社群', 'success');
  } catch {
    box.focus();
    box.select();
    showToast('請長按上方文字框手動複製', 'info');
  }
}

// ==================== Event Listeners ====================
function bindEvents() {
  // CRITICAL iOS Audio Safety:
  // Unlock Web Audio ONLY on real user click/tap on interactive elements, NEVER on page load!
  document.addEventListener(
    'click',
    (e) => {
      const interactive = e.target.closest('button, select, input, label, a');
      if (!interactive) return;
      audioEngine.unlockFromGesture();
    },
    { capture: true }
  );

  // Event selector change
  $('event-selector').addEventListener('change', async (e) => {
    audioEngine.playSfx('click');
    state.selectedEventId = e.target.value;
    $('gacha-card').classList.remove('is-flipped', 'is-shaking');
    renderThemeAndHero();
    renderUserMetricsAndLock();
    await loadEventPool(state.selectedEventId);
  });

  $('btn-back-open-event').addEventListener('click', async () => {
    audioEngine.playSfx('click');
    const openEv = state.events.find((e) => e.status === 'OPEN');
    if (!openEv) return;
    state.selectedEventId = openEv.id;
    $('event-selector').value = openEv.id;
    renderThemeAndHero();
    renderUserMetricsAndLock();
    await loadEventPool(openEv.id);
  });

  // Topbar actions
  $('btn-redeem').addEventListener('click', () => {
    audioEngine.playSfx('click');
    if (!requireAuth(() => openModal('modal-redeem'))) return;
    $('redeem-feedback').classList.add('hidden');
    openModal('modal-redeem');
    setTimeout(() => $('redeem-code-input').focus(), 50);
  });

  $('btn-inline-redeem').addEventListener('click', () => {
    $('btn-redeem').click();
  });

  $('btn-audio').addEventListener('click', () => {
    audioEngine.playSfx('click');
    renderAudioControls();
    openModal('modal-audio');
  });

  $('btn-profile').addEventListener('click', async () => {
    audioEngine.playSfx('click');
    if (!requireAuth(async () => {
      await loadUserProfile();
      openModal('modal-profile');
    })) return;
    $('profile-feedback').classList.add('hidden');
    await loadUserProfile();
    openModal('modal-profile');
  });

  $('btn-share').addEventListener('click', () => {
    audioEngine.playSfx('click');
    handleShare();
  });

  $('btn-copy-share').addEventListener('click', copyShareText);

  // Draw & Card Reset
  $('btn-draw').addEventListener('click', () => {
    audioEngine.playSfx('click');
    handleDraw();
  });

  $('btn-reset-card').addEventListener('click', () => {
    audioEngine.playSfx('click');
    $('gacha-card').classList.remove('is-flipped');
  });

  // Tabs
  $('tab-btn-pool').addEventListener('click', () => {
    audioEngine.playSfx('click');
    switchTab('pool');
  });
  $('tab-btn-history').addEventListener('click', () => {
    audioEngine.playSfx('click');
    switchTab('history');
  });
  $('btn-history-login').addEventListener('click', () => {
    audioEngine.playSfx('click');
    requireAuth(() => {
      state.activeTab = 'history';
      updateTabDom();
    });
  });

  // Auth modal tabs & forms
  $('auth-tab-login').addEventListener('click', () => {
    audioEngine.playSfx('click');
    switchAuthMode('login');
  });
  $('auth-tab-register').addEventListener('click', () => {
    audioEngine.playSfx('click');
    switchAuthMode('register');
  });

  $('form-login').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = $('login-error');
    errEl.classList.add('hidden');
    const btn = $('btn-login-submit');
    btn.disabled = true;
    try {
      const payload = await api.login({
        identifier: $('login-identifier').value.trim(),
        password: $('login-password').value
      });
      setAuthToken(payload.token);
      applyProfilePayload(payload);
      await loadEventPool(state.selectedEventId);
      closeModal('modal-auth');
      $('form-login').reset();
      audioEngine.playSfx('success');
      showToast(`歡迎回來，${payload.user.dc_id}！`, 'success');

      const pending = state.pendingAction;
      state.pendingAction = null;
      if (typeof pending === 'function') pending();
    } catch (err) {
      audioEngine.playSfx('error');
      errEl.textContent = err.message || '登入失敗';
      errEl.classList.remove('hidden');
    } finally {
      btn.disabled = false;
    }
  });

  $('form-register').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = $('register-error');
    errEl.classList.add('hidden');
    const btn = $('btn-register-submit');
    btn.disabled = true;
    try {
      const payload = await api.register({
        dc_id: $('reg-dc-id').value.trim(),
        email: $('reg-email').value.trim(),
        password: $('reg-password').value
      });
      setAuthToken(payload.token);
      applyProfilePayload(payload);
      await loadEventPool(state.selectedEventId);
      closeModal('modal-auth');
      $('form-register').reset();
      audioEngine.playSfx('success');
      showToast('註冊成功！已自動補滿當期免費抽獎券', 'success');

      const pending = state.pendingAction;
      state.pendingAction = null;
      if (typeof pending === 'function') pending();
    } catch (err) {
      audioEngine.playSfx('error');
      errEl.textContent = err.message || '註冊失敗';
      errEl.classList.remove('hidden');
    } finally {
      btn.disabled = false;
    }
  });

  // Ticket code auto-formatting & redemption
  $('redeem-code-input').addEventListener('input', (e) => {
    const formatted = formatCodeInput(e.target.value);
    if (e.target.value !== formatted) {
      e.target.value = formatted;
    }
  });

  $('form-redeem').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fb = $('redeem-feedback');
    fb.className = 'form-error hidden';
    const btn = $('btn-redeem-submit');
    btn.disabled = true;

    try {
      const res = await api.redeemCode($('redeem-code-input').value);
      applyProfilePayload(res);
      audioEngine.playSfx('success');
      fb.className = 'form-success';
      fb.textContent = res.message || '兌換成功！';
      $('redeem-code-input').value = '';
      showToast(res.message || '抽獎券已入帳！', 'success');
    } catch (err) {
      audioEngine.playSfx('error');
      fb.className = 'form-error';
      fb.textContent = err.message || '序號兌換失敗';
    } finally {
      btn.disabled = false;
    }
  });

  // Profile email update & logout
  $('form-profile-email').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fb = $('profile-feedback');
    fb.className = 'form-error hidden';

    if (isEffectiveProfileLocked()) {
      fb.className = 'form-error';
      fb.textContent = state.profileLockMessage || `派信作業中暫停修改，急件請聯繫 ${state.supportEmail}`;
      return;
    }

    const btn = $('btn-profile-save');
    btn.disabled = true;
    try {
      const res = await api.updateEmail({
        email: $('profile-new-email').value.trim(),
        password: $('profile-confirm-password').value
      });
      applyProfilePayload(res);
      $('form-profile-email').reset();
      audioEngine.playSfx('success');
      fb.className = 'form-success';
      fb.textContent = res.message || '信箱已更新！';
      showToast('收件信箱已成功更新', 'success');
    } catch (err) {
      audioEngine.playSfx('error');
      if (err.status === 423) {
        state.profileLocked = true;
        state.profileLockMessage = err.message;
        renderUserMetricsAndLock();
      }
      fb.className = 'form-error';
      fb.textContent = err.message || '更新失敗';
    } finally {
      if (!isEffectiveProfileLocked()) btn.disabled = false;
    }
  });

  $('btn-logout').addEventListener('click', () => {
    audioEngine.playSfx('click');
    setAuthToken('');
    state.user = null;
    state.poolStates = {};
    state.draws = [];
    state.profileLocked = false;
    state.profileLockMessage = null;
    closeModal('modal-profile');
    renderUserMetricsAndLock();
    renderPrizePool();
    renderHistory();
    showToast('已登出帳號');
  });

  // Audio controls
  $('toggle-bgm').addEventListener('change', (e) => {
    audioEngine.updateSettings({ bgmEnabled: e.target.checked }, true);
  });
  $('range-bgm').addEventListener('input', (e) => {
    audioEngine.updateSettings({ bgmVolume: Number(e.target.value) / 100 }, true);
  });
  $('toggle-sfx').addEventListener('change', (e) => {
    audioEngine.updateSettings({ sfxEnabled: e.target.checked }, true);
    if (e.target.checked) audioEngine.playSfx('click');
  });
  $('range-sfx').addEventListener('input', (e) => {
    audioEngine.updateSettings({ sfxVolume: Number(e.target.value) / 100 }, true);
  });

  // Modal close handlers
  document.querySelectorAll('[data-close-modal]').forEach((btn) => {
    btn.addEventListener('click', () => {
      audioEngine.playSfx('click');
      closeModal(btn.getAttribute('data-close-modal'));
    });
  });

  document.querySelectorAll('.modal-backdrop').forEach((backdrop) => {
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) {
        closeModal(backdrop.id);
      }
    });
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeAllModals();
  });
}

bindEvents();
bootstrap();
