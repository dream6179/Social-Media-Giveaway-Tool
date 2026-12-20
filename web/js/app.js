// Main frontend controller:
// - Server time sync (/api/time + /api/init)
// - Dynamic festival theming (christmas_beige / nye_beige)
// - Lazy Auth (guest browsing, prompt on Draw / Redeem / My Prizes / Profile)
// - Password visibility toggle on all password inputs
// - Profile editor supporting changing Discord ID, Email, and Password
// - Explicit-close modals (never accidentally close on backdrop click)
// - PWA install trigger inside Settings
// - Winning history detail viewer modal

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
  profileTab: 'id',
  activeTab: 'pool',
  isDrawing: false,
  pendingAction: null,
  deferredInstallPrompt: null,
  pwaInstalled: false,
  discordOAuthEnabled: true,
  discordOAuthRequired: false,
  pendingBindToken: '',
  countdownReloadedForEvent: null
};

const $ = (id) => document.getElementById(id);

const EYE_OPEN_SVG = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>`;
const EYE_OFF_SVG = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></svg>`;

const DISPATCH_STATUS_MAP = {
  PENDING_SEND: { cls: 'dispatch-pending', label: '等待冷卻期發信' },
  SENT: { cls: 'dispatch-sent', label: '已寄出至信箱' },
  FAILED: { cls: 'dispatch-failed', label: '發信異常' },
  NONE: { cls: 'dispatch-none', label: '數位祝福籤' }
};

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

async function copyPlainText(text) {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    await navigator.clipboard.writeText(text);
    return true;
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.focus();
  ta.select();
  const ok = document.execCommand('copy');
  ta.remove();
  return ok;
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

// ==================== Password Visibility Toggle ====================
function initPasswordToggles() {
  document.querySelectorAll('.btn-toggle-pw').forEach((btn) => {
    btn.innerHTML = EYE_OPEN_SVG;
    btn.setAttribute('aria-label', '顯示密碼');
    btn.setAttribute('aria-pressed', 'false');

    btn.addEventListener('click', () => {
      const targetId = btn.getAttribute('data-toggle-password');
      const input = $(targetId);
      if (!input) return;
      const reveal = input.type === 'password';
      input.type = reveal ? 'text' : 'password';
      btn.innerHTML = reveal ? EYE_OFF_SVG : EYE_OPEN_SVG;
      btn.setAttribute('aria-label', reveal ? '隱藏密碼' : '顯示密碼');
      btn.setAttribute('aria-pressed', String(reveal));
      audioEngine.playSfx('click');
    });
  });
}

function resetPasswordFieldsIn(containerEl) {
  if (!containerEl) return;
  containerEl.querySelectorAll('.btn-toggle-pw').forEach((btn) => {
    const targetId = btn.getAttribute('data-toggle-password');
    const input = $(targetId);
    if (input) input.type = 'password';
    btn.innerHTML = EYE_OPEN_SVG;
    btn.setAttribute('aria-label', '顯示密碼');
    btn.setAttribute('aria-pressed', 'false');
  });
}

// ==================== Modal Helpers ====================
function openModal(id) {
  $(id)?.classList.remove('hidden');
}

function closeModal(id) {
  const modal = $(id);
  if (!modal) return;
  resetPasswordFieldsIn(modal);
  modal.classList.add('hidden');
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

function switchProfileTab(tab) {
  state.profileTab = tab;
  const tabs = [
    { key: 'id', btn: 'profile-tab-id', form: 'form-profile-id', fb: 'profile-id-feedback' },
    { key: 'email', btn: 'profile-tab-email', form: 'form-profile-email', fb: 'profile-feedback' },
    { key: 'password', btn: 'profile-tab-password', form: 'form-profile-password', fb: 'profile-pwd-feedback' }
  ];
  for (const t of tabs) {
    const active = t.key === tab;
    $(t.btn).classList.toggle('active', active);
    $(t.btn).setAttribute('aria-selected', String(active));
    $(t.form).classList.toggle('hidden', !active);
    $(t.fb).classList.add('hidden');
  }
}

// ==================== PWA Install Logic ====================
function detectStandaloneMode() {
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    window.navigator.standalone === true
  );
}

function renderPwaInstallState() {
  const btn = $('btn-pwa-install');
  const label = $('pwa-install-label');
  const hint = $('pwa-install-hint');
  if (!btn || !label || !hint) return;

  if (state.pwaInstalled || detectStandaloneMode()) {
    btn.disabled = true;
    label.textContent = '已安裝為應用程式';
    hint.textContent = '你目前已經透過 PWA 應用程式模式開啟，享有最佳流暢體驗。';
    hint.classList.remove('hidden');
    return;
  }

  btn.disabled = false;
  if (state.deferredInstallPrompt) {
    label.textContent = '立即安裝應用程式（PWA）';
    hint.classList.add('hidden');
  } else {
    label.textContent = '安裝至桌面／主畫面';
  }
}

async function handlePwaInstallClick() {
  audioEngine.playSfx('click');
  const hint = $('pwa-install-hint');

  if (state.pwaInstalled || detectStandaloneMode()) {
    showToast('已安裝為應用程式', 'success');
    return;
  }

  if (state.deferredInstallPrompt) {
    try {
      state.deferredInstallPrompt.prompt();
      const choice = await state.deferredInstallPrompt.userChoice;
      state.deferredInstallPrompt = null;
      if (choice && choice.outcome === 'accepted') {
        state.pwaInstalled = true;
        showToast('應用程式安裝已啟動！', 'success');
      } else {
        showToast('已取消安裝，隨時可在設定中再次安裝');
      }
    } catch {
      showToast('無法觸發自動安裝，請參考下方手動步驟');
    }
    renderPwaInstallState();
    return;
  }

  // Fallback guidance for iOS Safari, Firefox, or Discord In-App Browser
  const ua = navigator.userAgent || '';
  const isIos = /iPhone|iPad|iPod/i.test(ua);
  const isDiscord = /Discord/i.test(ua);

  if (isDiscord) {
    hint.textContent = '偵測到 Discord 內建瀏覽器：請點擊右上角選單選擇「在系統瀏覽器中開啟」，再於 Safari 或 Chrome 進行 PWA 安裝。';
  } else if (isIos) {
    hint.textContent = 'iOS Safari 安裝步驟：點擊瀏覽器下方「分享」圖示（方框朝上箭頭）→ 往下滑點選「加入主畫面」→ 按右上角「新增」即可完成！';
  } else {
    hint.textContent = '若瀏覽器尚未跳出安裝提示，請點選瀏覽器網址列右側的「安裝」圖示，或開啟瀏覽器選單選擇「安裝應用程式／加到主畫面」。';
  }
  hint.classList.remove('hidden');
}

// ==================== Winning Detail Modal ====================
function openDrawDetailModal(drawId) {
  const draw = state.draws.find((d) => d.id === drawId);
  if (!draw) return;

  const st = DISPATCH_STATUS_MAP[draw.email_status] || DISPATCH_STATUS_MAP.PENDING_SEND;
  const tierEl = $('detail-tier-badge');
  tierEl.className = `tier-badge tier-${escapeHtml(draw.tier)}`;
  tierEl.textContent = draw.tier;

  const pillEl = $('detail-dispatch-pill');
  pillEl.className = `dispatch-pill ${st.cls}`;
  pillEl.textContent = st.label;

  $('detail-prize-name').textContent = draw.prize_name;
  $('detail-prize-desc').textContent = draw.prize_description || '節慶專屬獎勵項目。';
  $('detail-event-name').textContent = draw.event_name || '-';
  $('detail-created-at').textContent = formatDateTime(draw.created_at);
  $('detail-draw-id').textContent = draw.id;

  const sentRow = $('detail-sent-row');
  if (draw.sent_at) {
    sentRow.classList.remove('hidden');
    $('detail-sent-at').textContent = formatDateTime(draw.sent_at);
  } else {
    sentRow.classList.add('hidden');
  }

  const codeBox = $('detail-code-box');
  const noteEl = $('detail-delivery-note');

  if (draw.email_status === 'SENT' && draw.prize_code) {
    codeBox.classList.remove('hidden');
    $('detail-code-value').textContent = draw.prize_code;
    noteEl.textContent = `此獎勵已寄送至你的綁定信箱（${state.user?.masked_email || ''}）。若為實體獎品或自選點數卡，請依中獎信件內容回覆寄送／選擇資訊。`;
  } else if (draw.email_status === 'PENDING_SEND') {
    codeBox.classList.add('hidden');
    noteEl.textContent = `已為你原子鎖定 1 份限量庫存！專屬序號／領獎通知將於冷卻期統一寄送至你的綁定信箱（${state.user?.masked_email || ''}），寄出後亦可於此處直接檢視。`;
  } else if (draw.email_status === 'FAILED') {
    codeBox.classList.add('hidden');
    noteEl.textContent = `派信時發生異常，請保留上方紀錄編號並聯繫 ${state.supportEmail} 由管理員協助補發。`;
  } else {
    codeBox.classList.add('hidden');
    noteEl.textContent = '此項目為節慶數位祝福籤，已於抽中當下為你累積 +10 好運值，提升後續抽出 SSR 大獎的機率！';
  }

  openModal('modal-draw-detail');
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
    const tag =
      ev.status === 'OPEN'
        ? '開放中'
        : ev.status === 'UPCOMING'
        ? '即將開抽'
        : ev.status === 'LOCKED'
        ? '尚未開放'
        : ev.status === 'COOLDOWN'
        ? '冷卻派信中'
        : '已結束';
    opt.textContent = `${ev.name}（${tag}）`;
    if (ev.id === state.selectedEventId) opt.selected = true;
    sel.appendChild(opt);
  }
}

function renderDiscordAuthVisibility() {
  const oauthSection = $('discord-oauth-section');
  if (oauthSection) {
    oauthSection.classList.toggle('hidden', !state.discordOAuthEnabled);
  }
  const onlyNotice = $('register-discord-only-notice');
  const manualFields = $('register-manual-fields');
  if (onlyNotice && manualFields) {
    onlyNotice.classList.toggle('hidden', !state.discordOAuthRequired);
    manualFields.classList.toggle('hidden', state.discordOAuthRequired);
  }
}

function renderThemeAndHero() {
  const ev = getSelectedEvent();
  if (!ev) return;

  document.documentElement.setAttribute('data-theme', ev.theme_key || 'christmas_beige');

  $('event-title').textContent = ev.name;
  $('pool-category-chip').textContent = `${ev.pool_category === 'festival' ? '節慶卡池' : ev.pool_category}・跨節日共享券與好運值`;
  $('ticket-pool-tag').textContent = ev.pool_category;
  $('card-front-title').textContent =
    ev.id === 'cny_2027' ? '2027 新春開運禮盒' : ev.id === 'xmas_2026' ? '2026 年終幸運禮盒' : `${ev.name} 幸運禮盒`;
  $('card-front-eyebrow').textContent =
    ev.id === 'cny_2027' ? 'LUNAR NEW YEAR 2027' : 'YEAR-END 2026 EDITION';

  const badge = $('event-status-badge');
  badge.className = 'status-badge';
  if (ev.status === 'OPEN') {
    badge.classList.add('status-open');
    badge.textContent = '開放抽卡中';
    $('event-subtitle').textContent = '溫暖護眼米色系・免登入自由瀏覽獎池機率，按下抽卡再綁定帳號';
  } else if (ev.status === 'UPCOMING') {
    badge.classList.add('status-cooldown');
    badge.textContent = '12/24 22:00 準時開抽・提前綁定中';
    $('event-subtitle').textContent = '限定台灣時間 12/24 22:00 ～ 12/25 23:59 開抽・現在即可提前使用 Discord 登入並綁定收件信箱';
  } else if (ev.status === 'LOCKED') {
    badge.classList.add('status-locked');
    badge.textContent = '尚未開放';
    $('event-subtitle').textContent = '本檔期卡池籌備中，已累積的節慶抽獎券與好運值將於開放後自動繼承';
  } else if (ev.status === 'COOLDOWN') {
    badge.classList.add('status-cooldown');
    badge.textContent = '冷卻期派信中';
    $('event-subtitle').textContent = '本檔期抽卡已於 12/25 23:59:59 結束，12/26 00:00 鎖定信箱並於 00:15 統一派信';
  } else {
    badge.classList.add('status-locked');
    badge.textContent = '活動已結束';
    $('event-subtitle').textContent = '感謝所有社群夥伴熱情參與，敬請期待下一場節日活動';
  }

  // UPCOMING stays inside stage-open so users see metrics, countdown, card preview & early Discord binding
  const showInteractiveStage = ev.status === 'OPEN' || ev.status === 'UPCOMING';
  $('stage-open').classList.toggle('hidden', !showInteractiveStage);
  $('stage-locked').classList.toggle('hidden', ev.status !== 'LOCKED');
  $('stage-cooldown').classList.toggle('hidden', ev.status !== 'COOLDOWN' && ev.status !== 'ENDED');

  const preopenBox = $('preopen-notice-box');
  if (preopenBox) {
    preopenBox.classList.toggle('hidden', ev.status !== 'UPCOMING');
  }

  if (ev.status === 'LOCKED') {
    $('locked-title').textContent = `${ev.name} — 尚未開放，敬請期待`;
    const openEv = state.events.find((e) => e.status === 'OPEN' || e.status === 'UPCOMING');
    const backBtn = $('btn-back-open-event');
    if (openEv) {
      backBtn.classList.remove('hidden');
      backBtn.textContent = `切換至「${openEv.name}」`;
    } else {
      backBtn.classList.add('hidden');
    }
  }

  if (ev.status === 'ENDED') {
    $('cooldown-title').textContent = `${ev.name} 活動已圓滿結束`;
  } else if (ev.status === 'COOLDOWN') {
    $('cooldown-title').textContent = `${ev.name} — 冷卻期等待派信中`;
    $('cooldown-desc').textContent =
      '本檔期抽卡已於台灣時間 12/25 23:59:59 截止，12/26 00:00 鎖定信箱修改，並於 12/26 00:15 統一透過 Resend 寄出中獎通知信與序號，請至下方「我的中獎紀錄」查看狀態。';
  }

  renderCountdown();
}

function renderCountdown() {
  const ev = getSelectedEvent();
  const strip = $('countdown-strip');
  const preopenVal = $('preopen-countdown-value');
  if (!ev || ev.status === 'ENDED') {
    strip.classList.add('hidden');
    return;
  }

  const now = getSyncedNowSec();

  // Phase A: Before draw_start_at (2026-12-24T22:00:00+08:00)
  if (ev.status === 'UPCOMING' && ev.draw_start_at) {
    const remaining = ev.draw_start_at - now;
    if (remaining <= 0 && state.countdownReloadedForEvent !== `${ev.id}:open`) {
      state.countdownReloadedForEvent = `${ev.id}:open`;
      bootstrap();
      return;
    }
    const formatted = formatCountdown(remaining);
    strip.classList.remove('hidden');
    $('countdown-label').textContent = '距離台灣時間 12/24 22:00 開抽倒數';
    $('countdown-value').textContent = formatted;
    if (preopenVal) preopenVal.textContent = formatted;
    return;
  }

  // Phase B: During draw window (2026-12-24 22:00:00 ~ 2026-12-25 23:59:59+08:00)
  if (ev.status === 'OPEN' && ev.draw_end_at) {
    const remaining = ev.draw_end_at - now;
    if (remaining <= 0 && state.countdownReloadedForEvent !== `${ev.id}:close`) {
      state.countdownReloadedForEvent = `${ev.id}:close`;
      bootstrap();
      return;
    }
    strip.classList.remove('hidden');
    $('countdown-label').textContent = '距離 12/25 23:59:59 抽卡截止';
    $('countdown-value').textContent = formatCountdown(remaining);
    return;
  }

  // Phase C: Cooldown / profile lock (12/26 00:00) / Resend dispatch (12/26 00:15)
  if (ev.dispatch_lock_at && now < ev.dispatch_lock_at) {
    strip.classList.remove('hidden');
    $('countdown-label').textContent = ev.status === 'LOCKED' ? '預計派信鎖定時間' : '距離 12/26 00:00 信箱鎖定';
    $('countdown-value').textContent = formatCountdown(ev.dispatch_lock_at - now);
  } else if (ev.dispatch_at && now < ev.dispatch_at) {
    strip.classList.remove('hidden');
    $('countdown-label').textContent = '派信鎖定中・距離 12/26 00:15 統一派信';
    $('countdown-value').textContent = formatCountdown(ev.dispatch_at - now);
  } else if (ev.status === 'COOLDOWN') {
    strip.classList.remove('hidden');
    $('countdown-label').textContent = '派信作業狀態';
    $('countdown-value').textContent = '冷卻期自動發信中';
  } else {
    strip.classList.add('hidden');
  }
}

function renderSettingsRedeemState() {
  const isLoggedIn = Boolean(state.user && getAuthToken());
  const guestBox = $('settings-redeem-guest');
  const formWrap = $('settings-redeem-form-wrap');
  if (guestBox && formWrap) {
    guestBox.classList.toggle('hidden', isLoggedIn);
    formWrap.classList.toggle('hidden', !isLoggedIn);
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
  renderSettingsRedeemState();

  const ev = getSelectedEvent();
  const poolCategory = ev?.pool_category || 'festival';
  const isUpcoming = ev?.status === 'UPCOMING';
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

  // Pre-open binding CTA vs verified status
  const preopenAuthActions = $('preopen-auth-actions');
  const preopenVerified = $('preopen-verified-badge');
  if (preopenAuthActions && preopenVerified) {
    preopenAuthActions.classList.toggle('hidden', Boolean(state.user));
    preopenVerified.classList.toggle('hidden', !state.user);
  }

  // Profile modal lock controls across all 3 forms (ID, Email, Password)
  $('profile-lock-notice').classList.toggle('hidden', !locked);
  $('profile-lock-text').textContent = lockMsg;

  const lockableInputs = [
    'profile-new-dc-id',
    'profile-id-password',
    'profile-new-email',
    'profile-confirm-password',
    'profile-pwd-current',
    'profile-pwd-new',
    'profile-pwd-confirm'
  ];
  for (const id of lockableInputs) {
    const el = $(id);
    if (el) el.disabled = locked;
  }

  $('btn-profile-id-save').disabled = locked;
  $('btn-profile-id-save').textContent = locked ? '派信作業中暫停修改' : '儲存新 Discord ID';
  $('btn-profile-save').disabled = locked;
  $('btn-profile-save').textContent = locked ? '派信作業中暫停修改' : '儲存新信箱';
  $('btn-profile-pwd-save').disabled = locked;
  $('btn-profile-pwd-save').textContent = locked ? '派信作業中暫停修改' : '更新登入密碼';

  if (state.user) {
    const dcLabel = state.user.dc_username
      ? `${state.user.dc_username}（${state.user.dc_id}）`
      : state.user.dc_id;
    $('profile-dc-id').textContent = dcLabel;
    $('profile-masked-email').textContent = state.user.masked_email;
    $('user-inline-status').textContent = `已登入：${dcLabel}・${state.user.masked_email}`;

    const ps = state.poolStates[poolCategory] || { tickets: 0, luck_points: 0, luck_max: 100, luck_multiplier: 1 };
    $('ticket-count').textContent = String(ps.tickets);
    $('ticket-hint').textContent = ps.tickets > 0 ? '張可用（同卡池通用）' : '已用完（可於「設定」兌換序號）';

    const luckMax = ps.luck_max || 100;
    const pct = Math.min(100, Math.round((ps.luck_points / luckMax) * 100));
    $('luck-bar-fill').style.width = `${pct}%`;
    $('luck-progress-bar').setAttribute('aria-valuenow', String(ps.luck_points));
    $('luck-points-text').textContent = `${ps.luck_points} / ${luckMax} 點`;
    $('luck-multiplier').textContent = `${Number(ps.luck_multiplier || 1).toFixed(2)}x`;

    const drawBtn = $('btn-draw');
    if (!state.isDrawing) {
      if (isUpcoming) {
        drawBtn.disabled = true;
        $('btn-draw-label').textContent = '12/24 22:00（台灣時間）準時開放抽卡';
      } else {
        drawBtn.disabled = ps.tickets <= 0;
        $('btn-draw-label').textContent =
          ps.tickets > 0 ? '立即抽卡（消耗 1 張抽獎券）' : '抽獎券不足（請至「設定」兌換序號）';
      }
    }
  } else {
    $('ticket-count').textContent = '1';
    $('ticket-hint').textContent = '每卡池首次參與贈送 1 張免費券';
    $('luck-bar-fill').style.width = '0%';
    $('luck-progress-bar').setAttribute('aria-valuenow', '0');
    $('luck-points-text').textContent = '0 / 100 點';
    $('luck-multiplier').textContent = '1.00x';
    $('user-inline-status').textContent = isUpcoming
      ? '現在可提前使用 Discord 登入並綁定收件信箱'
      : '訪客模式：點擊抽卡時再快速登入或驗證 Discord 資格';
    if (!state.isDrawing) {
      if (isUpcoming) {
        $('btn-draw').disabled = true;
        $('btn-draw-label').textContent = '尚未開抽・12/24 22:00（台灣時間）準時開放';
      } else {
        $('btn-draw').disabled = false;
        $('btn-draw-label').textContent = '立即抽卡（免費體驗）';
      }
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

  list.innerHTML = state.draws
    .map((d) => {
      const st = DISPATCH_STATUS_MAP[d.email_status] || DISPATCH_STATUS_MAP.PENDING_SEND;
      return `
        <article class="history-row">
          <div class="history-left">
            <span class="tier-badge tier-${escapeHtml(d.tier)}">${escapeHtml(d.tier)}</span>
            <div>
              <div class="prize-name">${escapeHtml(d.prize_name)}</div>
              <div class="history-meta">${escapeHtml(d.event_name)}・${formatDateTime(d.created_at)}</div>
            </div>
          </div>
          <div class="history-actions">
            <span class="dispatch-pill ${st.cls}">${st.label}</span>
            <button type="button" class="btn-view-draw" data-draw-id="${escapeHtml(d.id)}" data-nosnippet>檢視</button>
          </div>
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
  if (payload.token) {
    setAuthToken(payload.token);
  }
  state.user = payload.user || null;
  state.poolStates = payload.pool_states || {};
  state.draws = payload.draws || [];
  state.profileLocked = Boolean(payload.profile_locked);
  state.profileLockMessage = payload.profile_lock_message || null;
  renderUserMetricsAndLock();
  renderPrizePool();
  renderHistory();
}

let countdownIntervalId = null;

function handleDiscordHashCallback() {
  const rawHash = window.location.hash ? window.location.hash.slice(1) : '';
  if (!rawHash) return null;

  const params = new URLSearchParams(rawHash);
  const discordToken = params.get('discord_token');
  const discordBind = params.get('discord_bind');
  const discordError = params.get('discord_error');

  if (!discordToken && !discordBind && !discordError) {
    return null;
  }

  // Immediately clear sensitive tokens/errors from browser address bar
  try {
    window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
  } catch {
    window.location.hash = '';
  }

  if (discordToken) {
    setAuthToken(discordToken);
    return { type: 'token' };
  }

  if (discordBind) {
    state.pendingBindToken = discordBind;
    $('bind-dc-name').textContent = params.get('dc_name') || params.get('dc_id') || '-';
    $('bind-dc-id').textContent = params.get('dc_id') || '-';
    $('bind-error').classList.add('hidden');
    return { type: 'bind' };
  }

  if (discordError) {
    return { type: 'error', message: discordError };
  }
  return null;
}

async function bootstrap() {
  // Register Network-First PWA Service Worker
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }

  const oauthCallback = handleDiscordHashCallback();

  state.pwaInstalled = detectStandaloneMode();
  renderPwaInstallState();
  renderAudioControls();
  audioEngine.onChange(renderAudioControls);

  try {
    const [, initData] = await Promise.all([api.syncTime().catch(() => null), api.init()]);
    state.events = initData.events || [];
    if (initData.supportEmail) state.supportEmail = initData.supportEmail;
    state.discordOAuthEnabled = initData.discord_oauth_enabled !== false;
    state.discordOAuthRequired = Boolean(initData.discord_oauth_required);
    renderDiscordAuthVisibility();

    const activeEv =
      state.events.find((e) => e.id === state.selectedEventId) ||
      state.events.find((e) => e.status === 'OPEN' || e.status === 'UPCOMING') ||
      state.events[0];
    if (activeEv) {
      state.selectedEventId = activeEv.id;
    }

    renderEventSelector();
    renderThemeAndHero();

    await Promise.all([
      loadUserProfile(),
      state.selectedEventId ? loadEventPool(state.selectedEventId) : Promise.resolve()
    ]);

    if (oauthCallback?.type === 'token' && state.user) {
      showToast(`Discord 驗證登入成功，歡迎 ${state.user.dc_username || state.user.dc_id}！`, 'success');
    } else if (oauthCallback?.type === 'bind') {
      openModal('modal-discord-bind');
      setTimeout(() => $('bind-email')?.focus(), 80);
    } else if (oauthCallback?.type === 'error') {
      const errBox = $('discord-oauth-error');
      errBox.textContent = oauthCallback.message;
      errBox.classList.remove('hidden');
      openModal('modal-auth');
      showToast(oauthCallback.message, 'error');
    }
  } catch (err) {
    $('prize-list').innerHTML = `<div class="empty-state">無法連線至活動伺服器，請稍後重新整理。</div>`;
    showToast(err.message || '初始化失敗', 'error');
  }

  if (!countdownIntervalId) {
    countdownIntervalId = window.setInterval(renderCountdown, 1000);
  }
}

// ==================== Actions ====================
async function handleDraw() {
  if (state.isDrawing) return;

  const ev = getSelectedEvent();
  if (!ev || ev.status !== 'OPEN') {
    if (ev && ev.status === 'UPCOMING') {
      showToast('尚未到台灣時間 12/24 22:00 開抽時間，請先完成 Discord 登入與信箱綁定！', 'info');
    } else {
      showToast('此活動目前尚未開放抽卡', 'error');
    }
    return;
  }

  if (!requireAuth(() => handleDraw())) return;

  const card = $('gacha-card');
  const drawBtn = $('btn-draw');
  state.isDrawing = true;
  drawBtn.disabled = true;
  $('btn-draw-label').textContent = '正在開啟幸運禮盒...';

  card.classList.remove('is-flipped');
  card.classList.add('is-shaking');
  audioEngine.playSfx('draw_start');

  try {
    const [result] = await Promise.all([
      api.draw(ev.id),
      new Promise((resolve) => setTimeout(resolve, 680))
    ]);

    card.classList.remove('is-shaking');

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

    card.classList.add('is-flipped');
    const sfxKey = draw.tier === 'SSR' ? 'win_ssr' : draw.tier === 'SR' ? 'win_sr' : draw.tier === 'R' ? 'win_r' : 'win_n';
    audioEngine.playSfx(sfxKey);
    if (draw.tier !== 'N') {
      launchConfetti(draw.tier);
    }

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
      is_grand_prize: draw.is_grand_prize,
      is_unlimited: draw.is_unlimited,
      email_status: draw.email_status,
      prize_code: null,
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
      if (err && err.name === 'AbortError') return;
    }
  }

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
    await copyPlainText(text);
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
  initPasswordToggles();

  // Capture PWA beforeinstallprompt & appinstalled
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    state.deferredInstallPrompt = e;
    renderPwaInstallState();
  });

  window.addEventListener('appinstalled', () => {
    state.deferredInstallPrompt = null;
    state.pwaInstalled = true;
    renderPwaInstallState();
    showToast('已成功安裝應用程式！', 'success');
  });

  // CRITICAL iOS Audio Safety: unlock Web Audio ONLY on real user click on interactive elements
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
    const openEv = state.events.find((e) => e.status === 'OPEN' || e.status === 'UPCOMING');
    if (!openEv) return;
    state.selectedEventId = openEv.id;
    $('event-selector').value = openEv.id;
    renderThemeAndHero();
    renderUserMetricsAndLock();
    await loadEventPool(openEv.id);
  });

  // Discord OAuth2 login triggers
  const startDiscordLogin = () => {
    audioEngine.playSfx('click');
    window.location.href = api.getDiscordLoginUrl();
  };
  $('btn-discord-oauth')?.addEventListener('click', startDiscordLogin);
  $('btn-preopen-discord')?.addEventListener('click', startDiscordLogin);

  // Discord verified email + password binding form
  $('form-discord-bind')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = $('bind-error');
    errEl.classList.add('hidden');
    const btn = $('btn-bind-submit');
    btn.disabled = true;

    try {
      const payload = await api.completeDiscordBinding({
        bind_token: state.pendingBindToken,
        email: $('bind-email').value.trim(),
        password: $('bind-password').value
      });
      state.pendingBindToken = '';
      applyProfilePayload(payload);
      await loadEventPool(state.selectedEventId);
      closeModal('modal-discord-bind');
      $('form-discord-bind').reset();
      audioEngine.playSfx('success');
      showToast(payload.message || 'Discord 綁定完成！已領取抽獎券', 'success');
    } catch (err) {
      audioEngine.playSfx('error');
      errEl.textContent = err.message || '綁定失敗，請稍後再試';
      errEl.classList.remove('hidden');
    } finally {
      btn.disabled = false;
    }
  });

  // Topbar actions (Redemption is now consolidated inside Settings #modal-audio)
  $('btn-audio').addEventListener('click', () => {
    audioEngine.playSfx('click');
    renderAudioControls();
    renderPwaInstallState();
    renderSettingsRedeemState();
    const fb = $('redeem-feedback');
    if (fb) fb.className = 'form-error hidden';
    openModal('modal-audio');
  });

  $('btn-settings-login')?.addEventListener('click', () => {
    audioEngine.playSfx('click');
    closeModal('modal-audio');
    requireAuth(() => {
      renderSettingsRedeemState();
      openModal('modal-audio');
    });
  });

  $('btn-pwa-install').addEventListener('click', handlePwaInstallClick);

  $('btn-profile').addEventListener('click', async () => {
    audioEngine.playSfx('click');
    if (!requireAuth(async () => {
      await loadUserProfile();
      switchProfileTab('id');
      openModal('modal-profile');
    })) return;
    await loadUserProfile();
    switchProfileTab('id');
    openModal('modal-profile');
  });

  $('btn-share').addEventListener('click', () => {
    audioEngine.playSfx('click');
    handleShare();
  });

  $('btn-copy-share').addEventListener('click', copyShareText);

  // Copy sent prize code inside draw detail modal
  $('btn-copy-prize-code').addEventListener('click', async () => {
    const code = $('detail-code-value').textContent.trim();
    if (!code) return;
    try {
      await copyPlainText(code);
      audioEngine.playSfx('success');
      showToast('已複製專屬序號！', 'success');
    } catch {
      showToast('請長按序號手動複製', 'info');
    }
  });

  // Delegated click for History "檢視" button
  $('history-list').addEventListener('click', (e) => {
    const btn = e.target.closest('.btn-view-draw');
    if (!btn) return;
    audioEngine.playSfx('click');
    const drawId = btn.getAttribute('data-draw-id');
    if (drawId) openDrawDetailModal(drawId);
  });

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

    if (!state.user || !getAuthToken()) {
      renderSettingsRedeemState();
      showToast('請先完成登入後再兌換序號', 'info');
      return;
    }

    const btn = $('btn-redeem-submit');
    btn.disabled = true;

    try {
      const res = await api.redeemCode($('redeem-code-input').value);
      applyProfilePayload(res);
      audioEngine.playSfx('success');
      fb.className = 'form-success';
      fb.textContent = res.message || '兌換成功！已更新剩餘抽獎券數量。';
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

  // Profile modal 3-tab switcher (ID / Email / Password)
  $('profile-tab-id').addEventListener('click', () => {
    audioEngine.playSfx('click');
    switchProfileTab('id');
  });
  $('profile-tab-email').addEventListener('click', () => {
    audioEngine.playSfx('click');
    switchProfileTab('email');
  });
  $('profile-tab-password').addEventListener('click', () => {
    audioEngine.playSfx('click');
    switchProfileTab('password');
  });

  // Profile Form A: Change Discord ID
  $('form-profile-id').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fb = $('profile-id-feedback');
    fb.className = 'form-error hidden';

    if (isEffectiveProfileLocked()) {
      fb.className = 'form-error';
      fb.textContent = state.profileLockMessage || `派信作業中暫停修改，急件請聯繫 ${state.supportEmail}`;
      return;
    }

    const btn = $('btn-profile-id-save');
    btn.disabled = true;
    try {
      const res = await api.updateProfile({
        dc_id: $('profile-new-dc-id').value.trim(),
        current_password: $('profile-id-password').value
      });
      applyProfilePayload(res);
      $('form-profile-id').reset();
      resetPasswordFieldsIn($('form-profile-id'));
      audioEngine.playSfx('success');
      fb.className = 'form-success';
      fb.textContent = res.message || 'Discord ID 已更新！';
      showToast('Discord ID 已成功更新', 'success');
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

  // Profile Form B: Change Email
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
      const res = await api.updateProfile({
        email: $('profile-new-email').value.trim(),
        current_password: $('profile-confirm-password').value
      });
      applyProfilePayload(res);
      $('form-profile-email').reset();
      resetPasswordFieldsIn($('form-profile-email'));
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

  // Profile Form C: Change Password
  $('form-profile-password').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fb = $('profile-pwd-feedback');
    fb.className = 'form-error hidden';

    if (isEffectiveProfileLocked()) {
      fb.className = 'form-error';
      fb.textContent = state.profileLockMessage || `派信作業中暫停修改，急件請聯繫 ${state.supportEmail}`;
      return;
    }

    const newPwd = $('profile-pwd-new').value;
    const confirmPwd = $('profile-pwd-confirm').value;
    if (newPwd !== confirmPwd) {
      audioEngine.playSfx('error');
      fb.className = 'form-error';
      fb.textContent = '兩次輸入的新密碼不一致，請重新確認';
      return;
    }

    const btn = $('btn-profile-pwd-save');
    btn.disabled = true;
    try {
      const res = await api.updateProfile({
        new_password: newPwd,
        current_password: $('profile-pwd-current').value
      });
      applyProfilePayload(res);
      $('form-profile-password').reset();
      resetPasswordFieldsIn($('form-profile-password'));
      audioEngine.playSfx('success');
      fb.className = 'form-success';
      fb.textContent = res.message || '登入密碼已成功更新！';
      showToast('登入密碼已更新', 'success');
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

  // Explicit Modal close handlers ONLY (NEVER close modals when clicking backdrop empty space!)
  document.querySelectorAll('[data-close-modal]').forEach((btn) => {
    btn.addEventListener('click', () => {
      audioEngine.playSfx('click');
      closeModal(btn.getAttribute('data-close-modal'));
    });
  });
}

bindEvents();
bootstrap();
