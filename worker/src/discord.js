// Discord OAuth2 (identify scope) + Multi-Guild Membership & Join-Date Verification
// All configuration values are strictly read from Cloudflare Worker env vars/secrets — never hardcoded.

const DISCORD_API_BASE = 'https://discord.com/api/v10';
const DISCORD_AUTHORIZE_URL = 'https://discord.com/api/oauth2/authorize';

export function getDiscordConfig(env) {
  const clientId = String(env.DISCORD_CLIENT_ID || '').trim();
  const clientSecret = String(env.DISCORD_CLIENT_SECRET || '').trim();
  const botToken = String(env.DISCORD_BOT_TOKEN || '').trim();
  const redirectUri = String(env.DISCORD_REDIRECT_URI || '').trim();
  const frontendUrl = String(env.FRONTEND_URL || 'https://festive-gacha.pages.dev').trim().replace(/\/+$/, '');
  const guildIds = String(env.DISCORD_GUILD_IDS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  const joinedBeforeRaw = String(env.DISCORD_JOINED_BEFORE || '').trim();
  const parsedJoinedBefore = joinedBeforeRaw ? Date.parse(joinedBeforeRaw) : NaN;
  const joinedBeforeMs = Number.isFinite(parsedJoinedBefore) ? parsedJoinedBefore : null;

  return {
    clientId,
    clientSecret,
    botToken,
    redirectUri,
    frontendUrl,
    guildIds,
    joinedBeforeRaw: joinedBeforeRaw || null,
    joinedBeforeMs
  };
}

export function isDiscordOAuthEnabled(env) {
  const cfg = getDiscordConfig(env);
  return Boolean(cfg.clientId && cfg.redirectUri);
}

export function isDiscordOAuthFullyConfigured(env) {
  const cfg = getDiscordConfig(env);
  return Boolean(cfg.clientId && cfg.clientSecret && cfg.botToken && cfg.redirectUri && cfg.guildIds.length > 0);
}

export function sanitizeReturnTo(rawReturnTo, env) {
  const cfg = getDiscordConfig(env);
  if (!rawReturnTo) return cfg.frontendUrl;

  try {
    const parsed = new URL(rawReturnTo);
    const defaultOrigin = new URL(cfg.frontendUrl).origin;
    const isAllowed =
      parsed.origin === defaultOrigin ||
      parsed.hostname === 'localhost' ||
      parsed.hostname === '127.0.0.1' ||
      parsed.hostname === 'festive-gacha.pages.dev' ||
      parsed.hostname.endsWith('.festive-gacha.pages.dev') ||
      parsed.hostname === 'x778888778.com' ||
      parsed.hostname.endsWith('.x778888778.com');

    if (isAllowed && (parsed.protocol === 'https:' || parsed.protocol === 'http:')) {
      return `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, '');
    }
  } catch {
    // Fallback to default frontend URL
  }
  return cfg.frontendUrl;
}

export function buildDiscordAuthorizeUrl(env, state) {
  const cfg = getDiscordConfig(env);
  const url = new URL(DISCORD_AUTHORIZE_URL);
  url.searchParams.set('client_id', cfg.clientId);
  url.searchParams.set('redirect_uri', cfg.redirectUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', 'identify');
  url.searchParams.set('state', state);
  return url.toString();
}

export async function exchangeDiscordCode(env, code) {
  const cfg = getDiscordConfig(env);
  const body = new URLSearchParams({
    client_id: cfg.clientId,
    client_secret: cfg.clientSecret,
    grant_type: 'authorization_code',
    code: String(code),
    redirect_uri: cfg.redirectUri
  });

  const resp = await fetch(`${DISCORD_API_BASE}/oauth2/token`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json'
    },
    body: body.toString()
  });

  if (!resp.ok) {
    const detail = await resp.text().catch(() => '');
    throw new Error(`Discord token exchange failed (${resp.status}): ${detail}`);
  }
  return resp.json();
}

export async function fetchDiscordUser(accessToken) {
  const resp = await fetch(`${DISCORD_API_BASE}/users/@me`, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: 'application/json'
    }
  });

  if (!resp.ok) {
    const detail = await resp.text().catch(() => '');
    throw new Error(`Discord user lookup failed (${resp.status}): ${detail}`);
  }
  return resp.json();
}

/**
 * Checks whether discordUserId belongs to ANY allowed guild in env.DISCORD_GUILD_IDS
 * and joined before env.DISCORD_JOINED_BEFORE (if configured).
 */
export async function verifyDiscordGuildMembership(env, discordUserId) {
  const cfg = getDiscordConfig(env);
  if (cfg.guildIds.length === 0) {
    return {
      ok: false,
      reason: 'NO_GUILDS_CONFIGURED',
      message: '活動尚未設定允許的 Discord 社群白名單，請聯繫管理員'
    };
  }

  let foundAnyMember = false;
  let lastApiError = null;

  for (const guildId of cfg.guildIds) {
    let resp;
    try {
      resp = await fetch(
        `${DISCORD_API_BASE}/guilds/${encodeURIComponent(guildId)}/members/${encodeURIComponent(discordUserId)}`,
        {
          headers: {
            Authorization: `Bot ${cfg.botToken}`,
            Accept: 'application/json'
          }
        }
      );
    } catch (err) {
      lastApiError = err;
      continue;
    }

    if (resp.status === 404 || resp.status === 403) {
      if (resp.status === 403) {
        console.warn(`[Discord] Bot lacks access (403) for guild ${guildId}, continuing to next allowed guild.`);
      }
      // User not found or guild inaccessible; continue checking remaining whitelisted guilds
      continue;
    }

    if (!resp.ok) {
      lastApiError = new Error(`Discord Guild Member API HTTP ${resp.status} for guild ${guildId}`);
      continue;
    }

    const member = await resp.json();
    foundAnyMember = true;

    const joinedAtRaw = member.joined_at || null;
    const joinedAtMs = joinedAtRaw ? Date.parse(joinedAtRaw) : NaN;

    if (cfg.joinedBeforeMs !== null) {
      if (!Number.isFinite(joinedAtMs) || joinedAtMs > cfg.joinedBeforeMs) {
        // Joined after threshold in this guild — still check remaining guilds in case they joined another allowed guild earlier
        continue;
      }
    }

    return {
      ok: true,
      guildId,
      joinedAt: joinedAtRaw,
      nick: member.nick || null
    };
  }

  if (foundAnyMember) {
    return {
      ok: false,
      reason: 'JOINED_TOO_LATE',
      message: '入群時間未達活動門檻'
    };
  }

  if (lastApiError) {
    console.error('[Discord] Guild verification API error:', lastApiError);
    return {
      ok: false,
      reason: 'DISCORD_API_ERROR',
      message: '驗證 Discord 社群成員資格時發生異常，請稍後再試或聯繫管理員'
    };
  }

  return {
    ok: false,
    reason: 'NOT_IN_GUILD',
    message: '僅限指定 Discord 社群成員參加'
  };
}
