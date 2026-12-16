// iOS Safari & Discord WebView Safe Web Audio Engine
// CRITICAL RULE:
// - NEVER auto-create or play any audio on initial page load.
// - AudioContext is ONLY created & resumed after a real user gesture (clicking a button/control).
// - Strictly respects persisted BGM and SFX toggles & volumes in localStorage.

const AUDIO_STORAGE_KEY = 'festive_gacha_audio_v1';

const DEFAULT_SETTINGS = {
  bgmEnabled: true,
  bgmVolume: 0.35,
  sfxEnabled: true,
  sfxVolume: 0.65
};

// Cozy festive music-box melody notes (C major / warm holiday progression, Hz)
const BGM_SEQUENCE = [
  523.25, 659.25, 783.99, 659.25,
  587.33, 698.46, 880.0, 698.46,
  523.25, 659.25, 783.99, 1046.5,
  987.77, 783.99, 659.25, 587.33,
  440.0, 523.25, 659.25, 523.25,
  493.88, 587.33, 783.99, 587.33,
  523.25, 659.25, 783.99, 659.25,
  523.25, 0, 392.0, 0
];

class FestiveAudioEngine {
  constructor() {
    this.settings = this.loadSettings();
    this.ctx = null;
    this.bgmMaster = null;
    this.sfxMaster = null;
    this.unlocked = false;
    this.bgmTimer = null;
    this.noteIndex = 0;
    this.listeners = new Set();

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => {
        if (!this.ctx || !this.unlocked) return;
        if (document.hidden) {
          this.stopBgmLoop();
        } else if (this.settings.bgmEnabled) {
          this.ctx.resume().catch(() => {});
          this.startBgmLoop();
        }
      });
    }
  }

  loadSettings() {
    try {
      const raw = localStorage.getItem(AUDIO_STORAGE_KEY);
      if (!raw) return { ...DEFAULT_SETTINGS };
      const parsed = JSON.parse(raw);
      return {
        bgmEnabled: typeof parsed.bgmEnabled === 'boolean' ? parsed.bgmEnabled : DEFAULT_SETTINGS.bgmEnabled,
        bgmVolume: this.clampVol(parsed.bgmVolume, DEFAULT_SETTINGS.bgmVolume),
        sfxEnabled: typeof parsed.sfxEnabled === 'boolean' ? parsed.sfxEnabled : DEFAULT_SETTINGS.sfxEnabled,
        sfxVolume: this.clampVol(parsed.sfxVolume, DEFAULT_SETTINGS.sfxVolume)
      };
    } catch {
      return { ...DEFAULT_SETTINGS };
    }
  }

  clampVol(val, fallback) {
    const n = Number(val);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(0, Math.min(1, n));
  }

  saveSettings() {
    try {
      localStorage.setItem(AUDIO_STORAGE_KEY, JSON.stringify(this.settings));
    } catch {
      // Ignore storage quota errors
    }
  }

  onChange(cb) {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  emitChange() {
    for (const cb of this.listeners) {
      try {
        cb(this.getState());
      } catch {
        // Ignore subscriber error
      }
    }
  }

  getState() {
    return {
      ...this.settings,
      unlocked: this.unlocked
    };
  }

  /**
   * Must ONLY be called inside a synchronous user interaction event handler (click/touchend).
   */
  unlockFromGesture() {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return false;

    if (!this.ctx) {
      this.ctx = new AudioCtx();
      this.bgmMaster = this.ctx.createGain();
      this.sfxMaster = this.ctx.createGain();
      this.bgmMaster.connect(this.ctx.destination);
      this.sfxMaster.connect(this.ctx.destination);
      this.applyGainValues();
    }

    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }

    const firstUnlock = !this.unlocked;
    this.unlocked = true;

    if (this.settings.bgmEnabled && !this.bgmTimer) {
      this.startBgmLoop();
    }

    if (firstUnlock) {
      this.emitChange();
    }
    return true;
  }

  applyGainValues() {
    if (!this.ctx || !this.bgmMaster || !this.sfxMaster) return;
    const now = this.ctx.currentTime;
    const bgmGain = this.settings.bgmEnabled ? this.settings.bgmVolume * 0.16 : 0;
    const sfxGain = this.settings.sfxEnabled ? this.settings.sfxVolume * 0.35 : 0;
    this.bgmMaster.gain.setTargetAtTime(bgmGain, now, 0.04);
    this.sfxMaster.gain.setTargetAtTime(sfxGain, now, 0.02);
  }

  updateSettings(partial, fromUserGesture = true) {
    if (fromUserGesture) {
      this.unlockFromGesture();
    }
    if (typeof partial.bgmEnabled === 'boolean') this.settings.bgmEnabled = partial.bgmEnabled;
    if (partial.bgmVolume !== undefined) this.settings.bgmVolume = this.clampVol(partial.bgmVolume, this.settings.bgmVolume);
    if (typeof partial.sfxEnabled === 'boolean') this.settings.sfxEnabled = partial.sfxEnabled;
    if (partial.sfxVolume !== undefined) this.settings.sfxVolume = this.clampVol(partial.sfxVolume, this.settings.sfxVolume);

    this.saveSettings();
    this.applyGainValues();

    if (this.unlocked) {
      if (this.settings.bgmEnabled) {
        this.startBgmLoop();
      } else {
        this.stopBgmLoop();
      }
    }
    this.emitChange();
  }

  startBgmLoop() {
    if (!this.unlocked || !this.ctx || !this.settings.bgmEnabled) return;
    if (this.bgmTimer) return;

    const tick = () => {
      if (!this.ctx || !this.settings.bgmEnabled || document.hidden) return;
      if (this.ctx.state !== 'running') return;

      const freq = BGM_SEQUENCE[this.noteIndex % BGM_SEQUENCE.length];
      this.noteIndex++;
      if (freq > 0) {
        this.playMusicBoxNote(freq, 0.62);
      }
    };

    tick();
    this.bgmTimer = window.setInterval(tick, 440);
  }

  stopBgmLoop() {
    if (this.bgmTimer) {
      clearInterval(this.bgmTimer);
      this.bgmTimer = null;
    }
  }

  playMusicBoxNote(freq, duration) {
    if (!this.ctx || !this.bgmMaster) return;
    const now = this.ctx.currentTime;

    const osc = this.ctx.createOscillator();
    const harmonic = this.ctx.createOscillator();
    const env = this.ctx.createGain();

    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq, now);

    harmonic.type = 'triangle';
    harmonic.frequency.setValueAtTime(freq * 2, now);

    const harmGain = this.ctx.createGain();
    harmGain.gain.setValueAtTime(0.14, now);

    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(0.9, now + 0.015);
    env.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    osc.connect(env);
    harmonic.connect(harmGain);
    harmGain.connect(env);
    env.connect(this.bgmMaster);

    osc.start(now);
    harmonic.start(now);
    osc.stop(now + duration + 0.03);
    harmonic.stop(now + duration + 0.03);
  }

  playSfx(type = 'click') {
    if (!this.unlocked || !this.ctx || !this.sfxMaster || !this.settings.sfxEnabled) {
      return;
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }

    const now = this.ctx.currentTime;
    const tone = (freq, startOffset, dur, wave = 'sine', peak = 0.7) => {
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = wave;
      osc.frequency.setValueAtTime(freq, now + startOffset);
      gain.gain.setValueAtTime(0.0001, now + startOffset);
      gain.gain.linearRampToValueAtTime(peak, now + startOffset + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + startOffset + dur);
      osc.connect(gain);
      gain.connect(this.sfxMaster);
      osc.start(now + startOffset);
      osc.stop(now + startOffset + dur + 0.02);
    };

    switch (type) {
      case 'click':
        tone(660, 0, 0.08, 'triangle', 0.45);
        tone(880, 0.02, 0.07, 'sine', 0.25);
        break;
      case 'draw_start':
        tone(392, 0, 0.14, 'triangle', 0.5);
        tone(493.88, 0.11, 0.14, 'triangle', 0.55);
        tone(587.33, 0.22, 0.18, 'triangle', 0.6);
        tone(783.99, 0.34, 0.28, 'sine', 0.65);
        break;
      case 'win_ssr':
        [523.25, 659.25, 783.99, 1046.5, 1318.51].forEach((f, idx) => {
          tone(f, idx * 0.08, 0.42, 'triangle', 0.75);
          tone(f * 1.5, idx * 0.08 + 0.02, 0.3, 'sine', 0.25);
        });
        break;
      case 'win_sr':
        [523.25, 659.25, 783.99, 1046.5].forEach((f, idx) => {
          tone(f, idx * 0.08, 0.32, 'triangle', 0.65);
        });
        break;
      case 'win_r':
        tone(587.33, 0, 0.18, 'sine', 0.6);
        tone(783.99, 0.1, 0.28, 'triangle', 0.6);
        break;
      case 'win_n':
        tone(523.25, 0, 0.18, 'sine', 0.5);
        tone(659.25, 0.12, 0.24, 'sine', 0.45);
        break;
      case 'success':
        tone(587.33, 0, 0.12, 'sine', 0.55);
        tone(880.0, 0.09, 0.22, 'triangle', 0.55);
        break;
      case 'error':
        tone(240, 0, 0.16, 'sawtooth', 0.28);
        tone(195, 0.1, 0.2, 'triangle', 0.32);
        break;
      default:
        tone(620, 0, 0.08, 'sine', 0.4);
    }
  }
}

export const audioEngine = new FestiveAudioEngine();
