import crypto from 'node:crypto';

const MAX_INIT_DATA_AGE_SECONDS = 7 * 24 * 60 * 60; // 7 days

/**
 * Verifies Telegram Mini App initData using HMAC-SHA256.
 * Returns the Telegram user ID (number) or null if invalid.
 */
export function verifyTelegramInitData(initDataRaw) {
  const botToken = process.env.TELEGRAM_BOT_TOKEN;
  if (!botToken || !initDataRaw) return null;

  try {
    const params = new URLSearchParams(initDataRaw);
    const hash = params.get('hash');
    if (!hash) return null;

    const authDate = Number(params.get('auth_date') || 0);
    const nowSec = Math.floor(Date.now() / 1000);
    if (!authDate || nowSec - authDate > MAX_INIT_DATA_AGE_SECONDS) {
      return null;
    }

    const dataCheckPairs = [];
    for (const [key, value] of params.entries()) {
      if (key !== 'hash') {
        dataCheckPairs.push(`${key}=${value}`);
      }
    }
    dataCheckPairs.sort();
    const dataCheckString = dataCheckPairs.join('\n');

    const secretKey = crypto
      .createHmac('sha256', 'WebAppData')
      .update(botToken)
      .digest();

    const expectedHash = crypto
      .createHmac('sha256', secretKey)
      .update(dataCheckString)
      .digest('hex');

    const hashBuf = Buffer.from(hash, 'hex');
    const expectedBuf = Buffer.from(expectedHash, 'hex');
    if (
      hashBuf.length !== expectedBuf.length ||
      !crypto.timingSafeEqual(hashBuf, expectedBuf)
    ) {
      return null;
    }

    const userJson = params.get('user');
    if (!userJson) return null;
    const user = JSON.parse(userJson);
    return typeof user?.id === 'number' ? user.id : null;
  } catch {
    return null;
  }
}

/**
 * Generates an HMAC-signed browser sync token for a Telegram user ID.
 */
export function createSyncToken(userId) {
  const botToken = process.env.TELEGRAM_BOT_TOKEN;
  if (!botToken) throw new Error('TELEGRAM_BOT_TOKEN is missing');
  const payload = String(userId);
  const sig = crypto
    .createHmac('sha256', botToken)
    .update(`web-sync:${payload}`)
    .digest('base64url');
  return `${payload}.${sig}`;
}

/**
 * Verifies a browser sync token and returns the Telegram user ID or null.
 */
export function verifySyncToken(token) {
  const botToken = process.env.TELEGRAM_BOT_TOKEN;
  if (!botToken || !token || typeof token !== 'string') return null;

  const dotIdx = token.indexOf('.');
  if (dotIdx <= 0) return null;

  const payload = token.slice(0, dotIdx);
  const sig = token.slice(dotIdx + 1);
  if (!/^\d+$/.test(payload) || !sig) return null;

  const expectedSig = crypto
    .createHmac('sha256', botToken)
    .update(`web-sync:${payload}`)
    .digest('base64url');

  const sigBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expectedSig);
  if (
    sigBuf.length !== expectedBuf.length ||
    !crypto.timingSafeEqual(sigBuf, expectedBuf)
  ) {
    return null;
  }

  return Number(payload);
}

/**
 * Extracts and verifies the authenticated Telegram user ID from an HTTP Request.
 */
export function authenticateRequest(request) {
  const initData = request.headers.get('x-telegram-init-data');
  if (initData) {
    const uid = verifyTelegramInitData(initData);
    if (uid) return uid;
  }

  const syncToken = request.headers.get('x-web-sync-token');
  if (syncToken) {
    const uid = verifySyncToken(syncToken);
    if (uid) return uid;
  }

  return null;
}
