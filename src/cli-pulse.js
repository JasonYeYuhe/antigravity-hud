'use strict';

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { openUrlInBrowser } = require('./platform');

const CLI_PULSE_URL = 'https://github.com/cli-pulse/cli-pulse';
const PULSE_SCHEMA_VERSION = 2;

function getCliPulseAppCandidates(platform = process.platform, homeDir = os.homedir(), env = process.env) {
  if (platform === 'darwin') {
    return [
      '/Applications/CLI Pulse.app',
      '/Applications/CLI Pulse Bar.app',
      path.join(homeDir, 'Applications', 'CLI Pulse.app'),
      path.join(homeDir, 'Applications', 'CLI Pulse Bar.app')
    ];
  }
  if (platform === 'win32') {
    const localAppData = env.LOCALAPPDATA || path.join(homeDir, 'AppData', 'Local');
    const programFiles = env.ProgramFiles || 'C:\\Program Files';
    return [
      path.join(localAppData, 'Programs', 'CLI Pulse', 'CLI Pulse.exe'),
      path.join(programFiles, 'CLI Pulse', 'CLI Pulse.exe')
    ];
  }
  return ['/opt/CLI Pulse/cli-pulse', '/usr/local/bin/cli-pulse', '/usr/bin/cli-pulse'];
}

function getBridgeFilePath(env = process.env, homeDir = os.homedir(), platform = process.platform) {
  if (platform === 'win32') {
    const appData = env.APPDATA || path.join(homeDir, 'AppData', 'Roaming');
    return path.join(appData, 'antigravity-hud', 'pulse-snapshot.json');
  }
  const xdgConfig = env.XDG_CONFIG_HOME || path.join(homeDir, '.config');
  return path.join(xdgConfig, 'antigravity-hud', 'pulse-snapshot.json');
}

function getDefaultExternalSnapshotPath(env = process.env, homeDir = os.homedir(), platform = process.platform) {
  if (platform === 'win32') {
    const appData = env.APPDATA || path.join(homeDir, 'AppData', 'Roaming');
    return path.join(appData, 'antigravity-hud', 'cli-pulse-providers.json');
  }
  const xdgConfig = env.XDG_CONFIG_HOME || path.join(homeDir, '.config');
  return path.join(xdgConfig, 'antigravity-hud', 'cli-pulse-providers.json');
}

/**
 * Detect whether CLI Pulse is installed locally on this machine.
 * Checks app bundle / container path existence only; never reads private tokens or Keychain.
 */
function detectCliPulse(options = {}) {
  const platform = options.platform || process.platform;
  const homeDir = options.homeDir || os.homedir();
  const env = options.env || process.env;
  const candidates = options.candidates || getCliPulseAppCandidates(platform, homeDir, env);

  const appPath = candidates.find((p) => {
    try {
      return fs.existsSync(p);
    } catch {
      return false;
    }
  }) || null;

  const appGroupDir =
    platform === 'darwin'
      ? path.join(homeDir, 'Library', 'Group Containers', 'group.yyh.CLI-Pulse')
      : null;
  const hasAppGroup = Boolean(appGroupDir && fs.existsSync(appGroupDir));

  return {
    installed: Boolean(appPath || hasAppGroup),
    appPath,
    hasAppGroup,
    downloadUrl: CLI_PULSE_URL
  };
}

/**
 * Optionally read a user-provided or CLI-Pulse-exported provider summary JSON
 * so Antigravity HUD can display multi-provider quotas alongside Antigravity.
 */
function readExternalProviderSnapshot(options = {}) {
  const platform = options.platform || process.platform;
  const homeDir = options.homeDir || os.homedir();
  const env = options.env || process.env;
  const configuredPath = options.snapshotPath ? String(options.snapshotPath).trim() : '';
  const targetPath = configuredPath || getDefaultExternalSnapshotPath(env, homeDir, platform);

  if (!targetPath || !fs.existsSync(targetPath)) {
    return { available: false, path: targetPath, updatedAt: null, providers: [] };
  }

  try {
    const raw = JSON.parse(fs.readFileSync(targetPath, 'utf8'));
    const list = Array.isArray(raw?.providers) ? raw.providers : Array.isArray(raw) ? raw : [];
    const providers = list
      .filter((p) => p && typeof p === 'object' && (p.name || p.id))
      .slice(0, 12)
      .map((p) => ({
        id: String(p.id || p.name).toLowerCase().replace(/[^a-z0-9_-]/g, '-'),
        name: String(p.name || p.id),
        plan: p.plan ? String(p.plan) : null,
        usedPct: Number.isFinite(Number(p.usedPct)) ? Math.min(100, Math.max(0, Number(p.usedPct))) : null,
        remainingPct: Number.isFinite(Number(p.remainingPct))
          ? Math.min(100, Math.max(0, Number(p.remainingPct)))
          : Number.isFinite(Number(p.usedPct))
            ? Math.max(0, Number((100 - Number(p.usedPct)).toFixed(1)))
            : null,
        resetAt: p.resetAt ? String(p.resetAt) : null,
        costTodayUsd: Number.isFinite(Number(p.costTodayUsd)) ? Number(Number(p.costTodayUsd).toFixed(4)) : null,
        status: p.status ? String(p.status) : 'ok'
      }));
    return {
      available: providers.length > 0,
      path: targetPath,
      updatedAt: raw?.updatedAt || null,
      providers
    };
  } catch {
    return { available: false, path: targetPath, updatedAt: null, providers: [] };
  }
}

/**
 * Build the standardized local telemetry payload that CLI Pulse (or external tools)
 * can consume via GET /api/pulse or ~/.config/antigravity-hud/pulse-snapshot.json.
 */
function buildPulseBridgePayload(snapshot, config = {}, options = {}) {
  const privacySafe = Boolean(options.privacySafe);
  const active = snapshot?.activeSession || null;
  const nowMs = Date.now();
  const cacheTtlSec = active?.cacheHealth?.ttlRemainingSec ?? 0;
  const cacheExpiresAt = cacheTtlSec > 0 ? new Date(nowMs + cacheTtlSec * 1000).toISOString() : null;
  const conversationHash = active?.conversationId
    ? crypto.createHash('sha256').update(String(active.conversationId)).digest('hex').slice(0, 16)
    : null;

  return {
    schemaVersion: PULSE_SCHEMA_VERSION,
    bridgeVersion: 1,
    source: 'antigravity-hud',
    provider: 'antigravity',
    generatedAt: snapshot?.generatedAt || new Date(nowMs).toISOString(),
    sessionCount: snapshot?.sessionCount ?? 0,
    activeSession: active
      ? {
          ...(privacySafe ? {} : { conversationId: active.conversationId, title: active.title }),
          conversationHash,
          model: active.primaryModel,
          contextTokens: active.latestContextTokens,
          contextWindow: active.contextWindow,
          contextPct: active.contextPct,
          turnCount: active.turnCount,
          estimatedCostUsd: active.estimatedCostUsd,
          burnRate: active.burnRate || null,
          cacheExpiresAt,
          cache: active.cacheHealth
            ? {
                state: active.cacheHealth.state,
                ttlRemainingSec: active.cacheHealth.ttlRemainingSec,
                expiresAt: cacheExpiresAt,
                hitRate: active.cacheHealth.hitRate
              }
            : null,
          topBloatTool: active.bloat?.toolBreakdown?.[0] || null,
          toolBloat: (active.bloat?.toolBreakdown || []).slice(0, 5).map((t) => ({
            name: t.name,
            calls: t.calls,
            attributedTokens: t.attributedTokens
          })),
          rollup: active.rollup || null
        }
      : null,
    quota: snapshot?.quota
      ? {
          ...snapshot.quota,
          source: snapshot.quota.source || 'estimate'
        }
      : null,
    summary: snapshot?.summary || null,
    models: (snapshot?.models || []).slice(0, 10).map((m) => ({
      model: m.model,
      turns: m.turns,
      cacheHitRate: m.cacheHitRate,
      avgTokPerSec: m.avgTokPerSec ?? null,
      costUsd: m.costUsd
    })),
    alerts: (snapshot?.alerts || []).map((a) => ({
      // The ids of session alerts end in the conversation's id, their messages name its title.
      id: privacySafe && active?.conversationId && a.id.endsWith(`_${active.conversationId}`)
        ? a.id.slice(0, -active.conversationId.length) + conversationHash
        : a.id,
      level: a.level,
      title: a.titleEn,
      message: (privacySafe && a.untitledEn) || a.messageEn
    })),
    endpoints: {
      hudUrl: `http://127.0.0.1:${config.port ?? 3789}`,
      pulseApiUrl: `http://127.0.0.1:${config.port ?? 3789}/api/pulse`,
      bridgeHelloUrl: `http://127.0.0.1:${config.port ?? 3789}/api/bridge/hello`,
      sseUrl: `http://127.0.0.1:${config.port ?? 3789}/api/stream`
    }
  };
}

let lastBridgeWriteMs = 0;

function writePulseBridgeFile(payload, options = {}) {
  const force = Boolean(options.force);
  const now = options.nowMs || Date.now();
  if (!force && now - lastBridgeWriteMs < 3000) {
    return { written: false, throttled: true };
  }
  const filePath = options.filePath || getBridgeFilePath(options.env, options.homeDir, options.platform);
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmpPath = `${filePath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2) + '\n', 'utf8');
    fs.renameSync(tmpPath, filePath);
    lastBridgeWriteMs = now;
    return { written: true, filePath };
  } catch (err) {
    return { written: false, filePath, error: err.message };
  }
}

function getCliPulseStatus(config = {}, options = {}) {
  const detected = detectCliPulse(options);
  const external = readExternalProviderSnapshot({
    ...options,
    snapshotPath: config?.cliPulse?.snapshotPath || options.snapshotPath
  });
  const port = config?.port ?? 3789;
  return {
    ...detected,
    enabled: config?.cliPulse?.enabled !== false,
    writeBridgeFile: config?.cliPulse?.writeBridgeFile !== false,
    bridgeUrl: `http://127.0.0.1:${port}/api/pulse`,
    bridgeFilePath: options.bridgeFilePath || getBridgeFilePath(options.env, options.homeDir, options.platform),
    externalSnapshotPath: external.path,
    externalUpdatedAt: external.updatedAt,
    providers: external.providers
  };
}

function openCliPulseApp(options = {}) {
  const platform = options.platform || process.platform;
  const detected = detectCliPulse(options);
  if (options.dryRun) {
    return {
      opened: true,
      dryRun: true,
      target: detected.appPath || CLI_PULSE_URL,
      installed: detected.installed
    };
  }
  if (detected.appPath) {
    if (platform === 'darwin') {
      spawn('open', ['-a', detected.appPath], { detached: true, stdio: 'ignore' }).unref();
    } else {
      spawn(detected.appPath, [], { detached: true, stdio: 'ignore' }).unref();
    }
    return { opened: true, target: detected.appPath, installed: true };
  }
  openUrlInBrowser(CLI_PULSE_URL, platform);
  return { opened: true, target: CLI_PULSE_URL, installed: false };
}

module.exports = {
  CLI_PULSE_URL,
  PULSE_SCHEMA_VERSION,
  getCliPulseAppCandidates,
  getBridgeFilePath,
  getDefaultExternalSnapshotPath,
  detectCliPulse,
  readExternalProviderSnapshot,
  buildPulseBridgePayload,
  writePulseBridgeFile,
  getCliPulseStatus,
  openCliPulseApp
};
