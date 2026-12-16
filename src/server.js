'use strict';

const crypto = require('crypto');
const http = require('http');
const fs = require('fs');
const path = require('path');
const { collectSnapshot, parseTranscriptFile, filterSessions, sessionsToCsv } = require('./collector');
const { analyzeSessionCache } = require('./cache-advisor');
const { getBrainDir } = require('./platform');
const { loadConfig, saveConfig, getConfigPath } = require('./config');
const { evaluateAlerts } = require('./alerts');
const {
  buildPulseBridgePayload,
  getCliPulseStatus,
  openCliPulseApp,
  writePulseBridgeFile
} = require('./cli-pulse');
const {
  BRIDGE_VERSION,
  SUPPORTED_SCOPES,
  validateBridgeHeaders,
  checkCaller,
  computeOfficialQuotaAdvice,
  createBridgeManager
} = require('./bridge');
const pkg = require('../package.json');

const UI_DIR = path.join(__dirname, 'ui');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml'
};

function sendJson(res, statusCode, payload, { cors = true } = {}) {
  const body = JSON.stringify(payload);
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  };
  if (cors && res.corsOrigin) {
    headers['Access-Control-Allow-Origin'] = res.corsOrigin;
  }
  res.writeHead(statusCode, headers);
  res.end(body);
}

function readJsonBody(req, maxBytes = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let total = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8').trim();
        resolve(raw ? JSON.parse(raw) : {});
      } catch (err) {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

function createDashboardServer(options = {}) {
  const host = options.host || '127.0.0.1';
  const port = Number(options.port ?? 3789);
  const brainDir = options.brainDir || getBrainDir();
  const configPath = options.configPath || getConfigPath();
  const bridge = options.bridge || createBridgeManager({ storePath: options.bridgeStorePath, quotaPath: options.officialQuotaPath });

  // Only the pill this HUD injects knows it; a restarted HUD makes a new one.
  const pillKey = crypto.randomBytes(16).toString('hex');

  const sseClients = new Set();
  let fsWatcher = null;
  let debounceTimer = null;
  let heartbeatTimer = null;

  function buildFullSnapshot() {
    const config = loadConfig({ configPath });
    const snapshot = collectSnapshot({ brainDir, config });
    snapshot.alerts = evaluateAlerts(snapshot, config);
    snapshot.config = {
      lang: config.lang,
      cacheTtlSec: config.cacheTtlSec,
      quota: config.quota,
      cliPulse: config.cliPulse,
      alerts: config.alerts
    };
    const cliPulseStatus = getCliPulseStatus(config, { bridgeFilePath: options.bridgeFilePath });
    const officialQuota = bridge.loadOfficialQuota();
    const advice = computeOfficialQuotaAdvice(snapshot.activeSession, officialQuota);
    if (snapshot.quota) {
      snapshot.quota.source = officialQuota ? 'official' : 'estimate';
      snapshot.quota.official = officialQuota ? { ...officialQuota, advice } : null;
    }
    const clients = bridge.listClients();
    snapshot.bridge = {
      version: BRIDGE_VERSION,
      pairedCount: clients.length,
      clients,
      pendingPairing: bridge.getPendingPairingForUi()
    };
    snapshot.cliPulse = cliPulseStatus;
    if (config.cliPulse?.enabled !== false && config.cliPulse?.writeBridgeFile !== false) {
      writePulseBridgeFile(buildPulseBridgePayload(snapshot, config), { filePath: options.bridgeFilePath });
    }
    return snapshot;
  }

  function broadcastSnapshot() {
    if (sseClients.size === 0) return;
    try {
      const payload = `event: snapshot\ndata: ${JSON.stringify(buildFullSnapshot())}\n\n`;
      for (const client of sseClients) {
        try {
          client.write(payload);
        } catch {
          sseClients.delete(client);
        }
      }
    } catch {
      // ignore transient errors
    }
  }

  function scheduleBroadcast() {
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      broadcastSnapshot();
    }, 350);
  }

  function startWatchers() {
    if (fs.existsSync(brainDir)) {
      try {
        fsWatcher = fs.watch(brainDir, { recursive: true }, () => {
          scheduleBroadcast();
        });
        fsWatcher.on('error', () => {});
      } catch {
        // recursive watch unsupported on some Linux kernels; heartbeat still pushes updates
      }
    }
    heartbeatTimer = setInterval(() => {
      if (sseClients.size > 0) {
        broadcastSnapshot();
      }
    }, 4000);
    if (typeof heartbeatTimer.unref === 'function') heartbeatTimer.unref();
  }

  const server = http.createServer((req, res) => {
    // A URL that can't be parsed must not end the HUD.
    handleRequest(req, res).catch(() => {
      if (res.headersSent) res.destroy();
      else sendJson(res, 400, { ok: false, error: 'Bad request' });
    });
  });

  async function handleRequest(req, res) {
    const reqUrl = new URL(req.url || '/', `http://${host}:${port}`);
    const pathname = reqUrl.pathname;

    const caller = checkCaller(req, pathname, reqUrl.searchParams.get('key'), pillKey);
    if (!caller.ok) {
      return sendJson(res, 403, { ok: false, error: caller.error });
    }
    res.corsOrigin = caller.corsOrigin;

    if (req.method === 'OPTIONS' && !pathname.startsWith('/api/bridge/')) {
      res.writeHead(204, {
        ...(caller.corsOrigin ? { 'Access-Control-Allow-Origin': caller.corsOrigin } : {}),
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type'
      });
      return res.end();
    }

    if (pathname === '/api/health') {
      return sendJson(res, 200, {
        ok: true,
        name: 'antigravity-hud',
        brainDir,
        sseClients: sseClients.size,
        pid: process.pid
      });
    }

    if (pathname === '/api/snapshot') {
      return sendJson(res, 200, buildFullSnapshot());
    }

    if (pathname === '/api/pulse') {
      const config = loadConfig({ configPath });
      const snap = buildFullSnapshot();
      return sendJson(res, 200, buildPulseBridgePayload(snap, config));
    }

    if (pathname === '/api/integrations/cli-pulse/open' && req.method === 'POST') {
      const result = openCliPulseApp();
      return sendJson(res, 200, { ok: true, ...result });
    }

    // Pulse Bridge v1 (strict loopback Host, zero Origin / no CORS)
    if (pathname.startsWith('/api/bridge/')) {
      const hdr = validateBridgeHeaders(req);
      if (!hdr.ok) {
        return sendJson(res, hdr.status, { ok: false, error: hdr.error }, { cors: false });
      }

      if (pathname === '/api/bridge/hello' && req.method === 'GET') {
        return sendJson(
          res,
          200,
          {
            product: 'antigravity-hud',
            version: pkg.version || '0.3.0',
            bridgeVersion: BRIDGE_VERSION,
            capabilities: SUPPORTED_SCOPES
          },
          { cors: false }
        );
      }

      if (pathname === '/api/bridge/pair' && req.method === 'POST') {
        try {
          const body = await readJsonBody(req);
          const pending = bridge.requestPairing(body);
          scheduleBroadcast();
          return sendJson(
            res,
            202,
            {
              ...pending,
              pollUrl: `/api/bridge/pair/${pending.requestId}`
            },
            { cors: false }
          );
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err.message }, { cors: false });
        }
      }

      if (pathname.startsWith('/api/bridge/pair/') && req.method === 'GET') {
        const requestId = pathname.slice('/api/bridge/pair/'.length).replace(/[^a-zA-Z0-9_-]/g, '');
        const nonce = reqUrl.searchParams.get('nonce');
        const poll = bridge.pollPairing(requestId, nonce);
        if (poll.status === 'not_found') return sendJson(res, 404, poll, { cors: false });
        if (poll.status === 'forbidden') return sendJson(res, 403, poll, { cors: false });
        return sendJson(res, 200, poll, { cors: false });
      }

      if (pathname === '/api/bridge/quota' && req.method === 'POST') {
        const auth = bridge.verifyBearer(req, 'write:quota');
        if (!auth.ok) {
          return sendJson(res, auth.status, { ok: false, error: auth.error }, { cors: false });
        }
        try {
          const body = await readJsonBody(req);
          const saved = bridge.updateOfficialQuota(body);
          scheduleBroadcast();
          return sendJson(res, 200, { ok: true, quota: saved }, { cors: false });
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err.message }, { cors: false });
        }
      }

      if (pathname === '/api/bridge/telemetry' && req.method === 'GET') {
        const auth = bridge.verifyBearer(req, 'read:telemetry');
        if (!auth.ok) {
          return sendJson(res, auth.status, { ok: false, error: auth.error }, { cors: false });
        }
        const config = loadConfig({ configPath });
        const snap = buildFullSnapshot();
        return sendJson(res, 200, buildPulseBridgePayload(snap, config, { privacySafe: true }), { cors: false });
      }

      return sendJson(res, 404, { ok: false, error: 'Unknown bridge endpoint' }, { cors: false });
    }

    // UI-triggered pairing approval/denial from Antigravity HUD drawer or Web UI
    if (pathname.startsWith('/api/ui/bridge/pair/') && pathname.endsWith('/decision') && req.method === 'POST') {
      const requestId = pathname
        .slice('/api/ui/bridge/pair/'.length, -'/decision'.length)
        .replace(/[^a-zA-Z0-9_-]/g, '');
      try {
        const body = await readJsonBody(req);
        const resDec = bridge.decidePairing(requestId, body.decision === 'approve' ? 'approve' : 'deny');
        scheduleBroadcast();
        return sendJson(res, resDec.ok ? 200 : 400, resDec);
      } catch (err) {
        return sendJson(res, 400, { ok: false, error: err.message });
      }
    }

    // "Remove" next to a paired app in the Web UI
    if (pathname.startsWith('/api/ui/bridge/clients/') && pathname.endsWith('/revoke') && req.method === 'POST') {
      const clientId = decodeURIComponent(pathname.slice('/api/ui/bridge/clients/'.length, -'/revoke'.length));
      const revoked = bridge.revokeClient(clientId);
      scheduleBroadcast();
      return sendJson(res, revoked ? 200 : 404, { ok: revoked });
    }

    if (pathname === '/api/stream') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        ...(caller.corsOrigin ? { 'Access-Control-Allow-Origin': caller.corsOrigin } : {})
      });
      res.write(`retry: 3000\n\n`);
      sseClients.add(res);
      try {
        res.write(`event: snapshot\ndata: ${JSON.stringify(buildFullSnapshot())}\n\n`);
      } catch {
        sseClients.delete(res);
      }
      req.on('close', () => {
        sseClients.delete(res);
      });
      return;
    }

    if (pathname === '/api/sessions') {
      const snap = buildFullSnapshot();
      const filtered = filterSessions(snap.sessions, {
        q: reqUrl.searchParams.get('q'),
        model: reqUrl.searchParams.get('model'),
        from: reqUrl.searchParams.get('from'),
        to: reqUrl.searchParams.get('to')
      });
      return sendJson(res, 200, {
        total: snap.sessions.length,
        count: filtered.length,
        sessions: filtered
      });
    }

    if (pathname === '/api/export') {
      const format = (reqUrl.searchParams.get('format') || 'csv').toLowerCase();
      const snap = buildFullSnapshot();
      const filtered = filterSessions(snap.sessions, {
        q: reqUrl.searchParams.get('q'),
        model: reqUrl.searchParams.get('model'),
        from: reqUrl.searchParams.get('from'),
        to: reqUrl.searchParams.get('to')
      });
      const stamp = new Date().toISOString().slice(0, 10);
      if (format === 'json') {
        const body = JSON.stringify({ exportedAt: new Date().toISOString(), count: filtered.length, sessions: filtered }, null, 2);
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Disposition': `attachment; filename="antigravity-hud-${stamp}.json"`,
          'Cache-Control': 'no-store'
        });
        return res.end(body);
      }
      const csv = sessionsToCsv(filtered);
      res.writeHead(200, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="antigravity-hud-${stamp}.csv"`,
        'Cache-Control': 'no-store'
      });
      return res.end(csv);
    }

    if (pathname === '/api/config') {
      if (req.method === 'POST') {
        try {
          const body = await readJsonBody(req);
          const saved = saveConfig(body, { configPath });
          scheduleBroadcast();
          return sendJson(res, 200, { ok: true, config: saved.config, configPath: saved.configPath });
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err.message });
        }
      }
      const config = loadConfig({ configPath });
      return sendJson(res, 200, { config, configPath });
    }

    if (pathname.startsWith('/api/session/')) {
      const id = decodeURIComponent(pathname.slice('/api/session/'.length)).replace(/[^a-zA-Z0-9_-]/g, '');
      const transcriptPath = path.join(brainDir, id, '.system_generated', 'logs', 'transcript.jsonl');
      if (!fs.existsSync(transcriptPath)) {
        return sendJson(res, 404, { error: 'Session not found' });
      }
      const config = loadConfig({ configPath });
      const snap = collectSnapshot({ brainDir, config });
      const linkedMeta = snap.sessions.find((s) => s.conversationId === id);
      const parsed = parseTranscriptFile(transcriptPath, id, { pricingOverrides: config.pricingOverrides });
      const subagents = (linkedMeta?.subagentIds || [])
        .map((cid) => snap.sessions.find((s) => s.conversationId === cid))
        .filter(Boolean);

      return sendJson(res, 200, {
        ...parsed,
        parentConversationId: linkedMeta?.parentConversationId || null,
        subagentIds: linkedMeta?.subagentIds || [],
        rollup: linkedMeta?.rollup || null,
        subagents,
        cacheHealth: analyzeSessionCache(parsed, Date.now(), config.cacheTtlSec, {
          contextWarnPct: config.alerts?.contextWarnPct ?? 75,
          coolingThresholdSec: config.alerts?.cacheCoolingSec ?? 45
        })
      });
    }

    const relPath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
    const safePath = path.normalize(relPath).replace(/^(\.\.(\/|\\|$))+/, '');
    const fullPath = path.join(UI_DIR, safePath);

    if (!fullPath.startsWith(UI_DIR) || !fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Not found');
    }

    const ext = path.extname(fullPath);
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': 'no-store',
      // No page may show the HUD in a frame and trick the user into clicking "Allow".
      'X-Frame-Options': 'DENY'
    });
    fs.createReadStream(fullPath).pipe(res);
  }

  return {
    server,
    start() {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => {
          startWatchers();
          const addr = server.address();
          resolve({
            host,
            pillKey,
            port: typeof addr === 'object' && addr ? addr.port : port,
            url: `http://${host}:${typeof addr === 'object' && addr ? addr.port : port}`
          });
        });
      });
    },
    stop() {
      if (debounceTimer) clearTimeout(debounceTimer);
      if (heartbeatTimer) clearInterval(heartbeatTimer);
      if (fsWatcher) {
        try {
          fsWatcher.close();
        } catch {
          // ignore
        }
        fsWatcher = null;
      }
      for (const client of sseClients) {
        try {
          client.end();
        } catch {
          // ignore
        }
      }
      sseClients.clear();
      if (typeof server.closeAllConnections === 'function') {
        server.closeAllConnections();
      }
      return new Promise((resolve) => server.close(() => resolve()));
    }
  };
}

module.exports = {
  createDashboardServer
};
