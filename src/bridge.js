'use strict';

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const BRIDGE_VERSION = 1;
const SUPPORTED_SCOPES = ['read:telemetry', 'write:quota'];
const PAIR_TTL_MS = 90 * 1000;
const OFFICIAL_QUOTA_FRESH_MS = 30 * 60 * 1000;

function sha256Hex(str) {
  return crypto.createHash('sha256').update(String(str)).digest('hex');
}

function getBridgeStorePath(env = process.env, homeDir = os.homedir(), platform = process.platform) {
  if (env.ANTIGRAVITY_HUD_BRIDGE_FILE && env.ANTIGRAVITY_HUD_BRIDGE_FILE.trim()) {
    return path.resolve(env.ANTIGRAVITY_HUD_BRIDGE_FILE.trim());
  }
  if (platform === 'win32') {
    const appData = env.APPDATA || path.join(homeDir, 'AppData', 'Roaming');
    return path.join(appData, 'antigravity-hud', 'bridge.json');
  }
  const xdgConfig = env.XDG_CONFIG_HOME || path.join(homeDir, '.config');
  return path.join(xdgConfig, 'antigravity-hud', 'bridge.json');
}

function getOfficialQuotaPath(env = process.env, homeDir = os.homedir(), platform = process.platform) {
  if (platform === 'win32') {
    const appData = env.APPDATA || path.join(homeDir, 'AppData', 'Roaming');
    return path.join(appData, 'antigravity-hud', 'official-quota.json');
  }
  const xdgConfig = env.XDG_CONFIG_HOME || path.join(homeDir, '.config');
  return path.join(xdgConfig, 'antigravity-hud', 'official-quota.json');
}

function isLoopbackHost(rawHost) {
  return /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(String(rawHost || '').trim().toLowerCase());
}

/**
 * Validate Host & Origin headers on /api/bridge/* endpoints to prevent
 * DNS rebinding and cross-origin browser CSRF attacks.
 */
function validateBridgeHeaders(req) {
  const origin = req.headers && req.headers.origin;
  if (origin && String(origin).trim() !== '') {
    return { ok: false, status: 403, error: 'Browser Origin header is not allowed on bridge endpoints' };
  }
  const host = String((req.headers && req.headers.host) || '').trim().toLowerCase();
  if (!host) {
    return { ok: false, status: 403, error: 'Missing Host header' };
  }
  if (!isLoopbackHost(host)) {
    return { ok: false, status: 403, error: 'Bridge endpoints only accept loopback Host headers' };
  }
  return { ok: true };
}

/**
 * Who may call the HUD's other endpoints: the HUD's own pages, local tools (no Origin),
 * and the pill, which runs inside Antigravity's windows and proves itself with the key
 * the HUD put into it. Every other web page is refused. Origins can't tell the pill
 * apart: Antigravity uses https://127.0.0.1:<any port>, vscode-file:// and "null".
 * A page's frames, images and no-cors requests have no Origin; browsers mark them with
 * Sec-Fetch-Site. Opening the Web UI from a link stays possible.
 */
function checkCaller(req, pathname, key, pillKey) {
  const { host, origin, 'sec-fetch-site': site } = req.headers;
  if (!isLoopbackHost(host)) {
    return { ok: false, error: 'Only loopback Host headers are accepted' };
  }
  const foreign = origin
    ? origin !== `http://${host}`
    : pathname.startsWith('/api/') && Boolean(site) && site !== 'same-origin' && site !== 'none';
  if (!foreign) return { ok: true, corsOrigin: null };
  if (key && key === pillKey) return { ok: true, corsOrigin: origin };
  return { ok: false, error: 'Other web pages may not use the HUD' };
}

function sanitizeOfficialQuota(raw, nowMs = Date.now()) {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Quota payload must be a JSON object');
  }
  const rawPools = Array.isArray(raw.pools) ? raw.pools : [];
  const normalizeWindow = (win) => {
    if (!win || typeof win !== 'object') return null;
    const usedPct = Number.isFinite(Number(win.usedPct))
      ? Math.min(100, Math.max(0, Number(Number(win.usedPct).toFixed(1))))
      : Number.isFinite(Number(win.remainingPct))
        ? Math.min(100, Math.max(0, Number((100 - Number(win.remainingPct)).toFixed(1))))
        : null;
    if (usedPct === null) return null;
    const remainingPct = Number(Math.max(0, 100 - usedPct).toFixed(1));
    const resetAt = typeof win.resetAt === 'string' && win.resetAt.trim() ? win.resetAt.trim() : null;
    const resetMs = resetAt ? Date.parse(resetAt) : NaN;
    const nextResetSec = Number.isFinite(resetMs) ? Math.max(0, Math.floor((resetMs - nowMs) / 1000)) : null;
    return { usedPct, remainingPct, resetAt, nextResetSec };
  };

  const pools = rawPools
    .filter((p) => p && typeof p === 'object' && (p.id || p.label))
    .slice(0, 8)
    .map((p) => ({
      id: String(p.id || p.label).toLowerCase().replace(/[^a-z0-9_-]/g, '-'),
      label: String(p.label || p.id),
      fiveHour: normalizeWindow(p.fiveHour),
      weekly: normalizeWindow(p.weekly)
    }))
    .filter((p) => p.fiveHour || p.weekly);

  return {
    provider: String(raw.provider || 'antigravity'),
    plan: typeof raw.plan === 'string' && raw.plan.trim() ? raw.plan.trim() : null,
    updatedAt: typeof raw.updatedAt === 'string' && raw.updatedAt.trim() ? raw.updatedAt.trim() : new Date(nowMs).toISOString(),
    receivedAtMs: nowMs,
    pools
  };
}

function matchPoolForModel(modelName, pools = []) {
  if (!Array.isArray(pools) || pools.length === 0) return null;
  const m = String(modelName || '').toLowerCase();
  if (m.includes('gemini')) {
    return pools.find((p) => p.id.includes('gemini') || p.label.toLowerCase().includes('gemini')) || pools[0];
  }
  if (m.includes('claude') || m.includes('gpt') || m.includes('o1') || m.includes('o3')) {
    return (
      pools.find((p) => p.id.includes('claude') || p.id.includes('gpt') || p.label.toLowerCase().includes('claude')) ||
      pools[0]
    );
  }
  return pools[0];
}

function fmtDurationShort(sec) {
  if (sec === null || sec === undefined || sec <= 0) return null;
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (h > 0) return `${h}h ${m}m`;
  return `${Math.max(1, m)}m`;
}

/**
 * Compute wall-hit / cross-pool switch advice when official quotas are available.
 */
function computeOfficialQuotaAdvice(activeSession, officialQuota, nowMs = Date.now()) {
  if (!officialQuota || !Array.isArray(officialQuota.pools) || officialQuota.pools.length === 0) {
    return null;
  }
  const currentPool = matchPoolForModel(activeSession?.primaryModel, officialQuota.pools);
  if (!currentPool || !currentPool.fiveHour) return null;

  const usedPct = currentPool.fiveHour.usedPct;
  const remPct = currentPool.fiveHour.remainingPct;
  const resetMs = currentPool.fiveHour.resetAt ? Date.parse(currentPool.fiveHour.resetAt) : NaN;
  const resetSec = Number.isFinite(resetMs) ? Math.max(0, Math.floor((resetMs - nowMs) / 1000)) : null;
  const resetStr = fmtDurationShort(resetSec);

  const altPool = officialQuota.pools
    .filter((p) => p.id !== currentPool.id && p.fiveHour && p.fiveHour.remainingPct >= remPct + 15)
    .sort((a, b) => b.fiveHour.remainingPct - a.fiveHour.remainingPct)[0];

  if (usedPct >= 60 && altPool) {
    return {
      level: usedPct >= 85 ? 'crit' : 'warn',
      currentPoolId: currentPool.id,
      recommendedPoolId: altPool.id,
      en: `${currentPool.label} 5H at ${Math.round(usedPct)}%${resetStr ? ` (resets in ${resetStr})` : ''} — switch to ${altPool.label} (${Math.round(altPool.fiveHour.remainingPct)}% left).`,
      zh: `${currentPool.label} 5H 已用 ${Math.round(usedPct)}%${resetStr ? `（${resetStr} 后重置）` : ''} — 建议切到 ${altPool.label}（剩 ${Math.round(altPool.fiveHour.remainingPct)}%）。`
    };
  }
  return null;
}

function createBridgeManager(options = {}) {
  const storePath = options.storePath || getBridgeStorePath(options.env, options.homeDir, options.platform);
  const quotaPath = options.quotaPath || getOfficialQuotaPath(options.env, options.homeDir, options.platform);
  const pendingPairs = new Map();
  let officialQuotaCache = null;

  function loadStore() {
    if (!fs.existsSync(storePath)) return { clients: [] };
    try {
      const parsed = JSON.parse(fs.readFileSync(storePath, 'utf8'));
      return { clients: Array.isArray(parsed.clients) ? parsed.clients : [] };
    } catch {
      return { clients: [] };
    }
  }

  function saveStore(store) {
    fs.mkdirSync(path.dirname(storePath), { recursive: true });
    fs.writeFileSync(storePath, JSON.stringify(store, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
    try {
      fs.chmodSync(storePath, 0o600);
    } catch {
      // ignore on Windows
    }
  }

  function loadOfficialQuota(nowMs = Date.now()) {
    if (!officialQuotaCache && fs.existsSync(quotaPath)) {
      try {
        officialQuotaCache = JSON.parse(fs.readFileSync(quotaPath, 'utf8'));
      } catch {
        officialQuotaCache = null;
      }
    }
    if (!officialQuotaCache) return null;
    const ageMs = nowMs - (officialQuotaCache.receivedAtMs || Date.parse(officialQuotaCache.updatedAt || '') || 0);
    if (!Number.isFinite(ageMs) || ageMs > OFFICIAL_QUOTA_FRESH_MS) {
      return null;
    }
    // Refresh dynamic countdown seconds
    return {
      ...officialQuotaCache,
      pools: (officialQuotaCache.pools || []).map((p) => ({
        ...p,
        fiveHour: p.fiveHour
          ? {
              ...p.fiveHour,
              nextResetSec: p.fiveHour.resetAt ? Math.max(0, Math.floor((Date.parse(p.fiveHour.resetAt) - nowMs) / 1000)) : null
            }
          : null,
        weekly: p.weekly
          ? {
              ...p.weekly,
              nextResetSec: p.weekly.resetAt ? Math.max(0, Math.floor((Date.parse(p.weekly.resetAt) - nowMs) / 1000)) : null
            }
          : null
      }))
    };
  }

  function pruneExpiredPairs(nowMs = Date.now()) {
    for (const [id, item] of pendingPairs.entries()) {
      if (nowMs > item.expiresAtMs && item.status === 'pending') {
        item.status = 'expired';
      }
      if (nowMs > item.expiresAtMs + 60_000) {
        pendingPairs.delete(id);
      }
    }
  }

  function requestPairing(body = {}, nowMs = Date.now()) {
    pruneExpiredPairs(nowMs);
    const client = String(body.client || 'external-client').slice(0, 64).replace(/[^a-zA-Z0-9._-]/g, '');
    const clientName = String(body.clientName || client || 'CLI Pulse').slice(0, 64);
    const nonce = typeof body.nonce === 'string' && body.nonce.trim() ? body.nonce.trim().slice(0, 128) : null;
    const requestedScopes = Array.isArray(body.scopes) ? body.scopes : SUPPORTED_SCOPES;
    const scopes = requestedScopes.filter((s) => SUPPORTED_SCOPES.includes(s));
    if (scopes.length === 0) scopes.push('read:telemetry');

    const requestId = crypto.randomBytes(12).toString('hex');
    const code = String(crypto.randomInt(1000, 10000));
    const entry = {
      requestId,
      client: client || 'external-client',
      clientName,
      nonce,
      code,
      scopes,
      status: 'pending',
      createdAt: new Date(nowMs).toISOString(),
      expiresAtMs: nowMs + PAIR_TTL_MS,
      issuedToken: null
    };
    pendingPairs.set(requestId, entry);
    return {
      status: 'pending',
      requestId,
      code,
      scopes,
      expiresAt: new Date(entry.expiresAtMs).toISOString()
    };
  }

  function decidePairing(requestId, decision, nowMs = Date.now()) {
    pruneExpiredPairs(nowMs);
    const entry = pendingPairs.get(requestId);
    if (!entry) return { ok: false, error: 'Pairing request not found' };
    if (entry.status !== 'pending') {
      return { ok: false, error: `Pairing request already ${entry.status}` };
    }
    if (decision !== 'approve') {
      entry.status = 'denied';
      return { ok: true, status: 'denied', requestId };
    }

    const token = `aghud_${crypto.randomBytes(24).toString('hex')}`;
    const store = loadStore();
    const clientId = `${entry.client}-${crypto.randomBytes(4).toString('hex')}`;
    store.clients.push({
      clientId,
      client: entry.client,
      clientName: entry.clientName,
      tokenHash: sha256Hex(token),
      scopes: entry.scopes,
      pairedAt: new Date(nowMs).toISOString(),
      lastSeenAt: new Date(nowMs).toISOString()
    });
    saveStore(store);

    entry.status = 'approved';
    entry.clientId = clientId;
    entry.issuedToken = token;
    return { ok: true, status: 'approved', requestId, clientId, scopes: entry.scopes };
  }

  function pollPairing(requestId, nonce = null, nowMs = Date.now()) {
    pruneExpiredPairs(nowMs);
    const entry = pendingPairs.get(requestId);
    if (!entry) return { status: 'not_found' };
    if (entry.nonce && nonce !== entry.nonce) {
      return { status: 'forbidden' };
    }
    if (entry.status === 'approved') {
      const token = entry.issuedToken;
      entry.issuedToken = null; // One-time pickup
      return {
        status: 'approved',
        clientId: entry.clientId,
        scopes: entry.scopes,
        token
      };
    }
    return { status: entry.status, requestId, expiresAt: new Date(entry.expiresAtMs).toISOString() };
  }

  function verifyBearer(req, requiredScope) {
    const auth = String((req.headers && req.headers.authorization) || '');
    const m = auth.match(/^Bearer\s+(.+)$/i);
    if (!m) return { ok: false, status: 401, error: 'Missing Bearer token' };
    const tokenHash = sha256Hex(m[1].trim());
    const store = loadStore();
    const client = store.clients.find((c) => c.tokenHash === tokenHash);
    if (!client) return { ok: false, status: 401, error: 'Invalid or revoked token' };
    if (requiredScope && !client.scopes.includes(requiredScope)) {
      return { ok: false, status: 403, error: `Token lacks scope: ${requiredScope}` };
    }
    client.lastSeenAt = new Date().toISOString();
    saveStore(store);
    return { ok: true, client };
  }

  function updateOfficialQuota(rawPayload, nowMs = Date.now()) {
    const sanitized = sanitizeOfficialQuota(rawPayload, nowMs);
    officialQuotaCache = sanitized;
    fs.mkdirSync(path.dirname(quotaPath), { recursive: true });
    fs.writeFileSync(quotaPath, JSON.stringify(sanitized, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
    return sanitized;
  }

  function listClients() {
    return loadStore().clients.map(({ tokenHash, ...rest }) => rest);
  }

  function revokeClient(clientId) {
    const store = loadStore();
    const before = store.clients.length;
    store.clients = store.clients.filter((c) => c.clientId !== clientId);
    if (store.clients.length !== before) {
      saveStore(store);
      return true;
    }
    return false;
  }

  function getPendingPairingForUi(nowMs = Date.now()) {
    pruneExpiredPairs(nowMs);
    for (const entry of pendingPairs.values()) {
      if (entry.status === 'pending') {
        return {
          requestId: entry.requestId,
          client: entry.client,
          clientName: entry.clientName,
          code: entry.code,
          scopes: entry.scopes,
          expiresAt: new Date(entry.expiresAtMs).toISOString()
        };
      }
    }
    return null;
  }

  return {
    storePath,
    quotaPath,
    requestPairing,
    decidePairing,
    pollPairing,
    verifyBearer,
    updateOfficialQuota,
    loadOfficialQuota,
    listClients,
    revokeClient,
    getPendingPairingForUi
  };
}

module.exports = {
  BRIDGE_VERSION,
  SUPPORTED_SCOPES,
  getBridgeStorePath,
  getOfficialQuotaPath,
  validateBridgeHeaders,
  checkCaller,
  sanitizeOfficialQuota,
  matchPoolForModel,
  computeOfficialQuotaAdvice,
  createBridgeManager
};
