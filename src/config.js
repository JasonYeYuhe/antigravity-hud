'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const DEFAULT_CONFIG = Object.freeze({
  port: 3789,
  cdpPort: 9223,
  lang: 'en',
  cacheTtlSec: 300,
  quota: {
    weeklyBudgetUsd: 50,
    fiveHourBudgetUsd: 10
  },
  cliPulse: {
    enabled: true,
    writeBridgeFile: true,
    snapshotPath: ''
  },
  alerts: {
    enabled: true,
    dailyBudgetUsd: 10,
    contextWarnPct: 75,
    cacheCoolingSec: 45,
    desktopNotifications: true,
    cooldownSec: 300
  },
  pricingOverrides: {}
});

function getConfigPath(env = process.env, homeDir = os.homedir(), platform = process.platform) {
  if (env.ANTIGRAVITY_HUD_CONFIG && env.ANTIGRAVITY_HUD_CONFIG.trim()) {
    return path.resolve(env.ANTIGRAVITY_HUD_CONFIG.trim());
  }
  if (env.ANTIGRAVITY_HUB_CONFIG && env.ANTIGRAVITY_HUB_CONFIG.trim()) {
    return path.resolve(env.ANTIGRAVITY_HUB_CONFIG.trim());
  }
  if (platform === 'win32') {
    const appData = env.APPDATA || path.join(homeDir, 'AppData', 'Roaming');
    return path.join(appData, 'antigravity-hud', 'config.json');
  }
  const xdgConfig = env.XDG_CONFIG_HOME || path.join(homeDir, '.config');
  return path.join(xdgConfig, 'antigravity-hud', 'config.json');
}

function getLegacyConfigPath(env = process.env, homeDir = os.homedir(), platform = process.platform) {
  if (platform === 'win32') {
    const appData = env.APPDATA || path.join(homeDir, 'AppData', 'Roaming');
    return path.join(appData, 'antigravity-hub', 'config.json');
  }
  const xdgConfig = env.XDG_CONFIG_HOME || path.join(homeDir, '.config');
  return path.join(xdgConfig, 'antigravity-hub', 'config.json');
}

// Settings saved under the earlier name count until there is a file under the new one,
// also for callers that pass the standard path themselves.
function findLegacyConfig(configPath, options) {
  if (configPath !== getConfigPath(options.env, options.homeDir, options.platform)) return null;
  const legacyPath = getLegacyConfigPath(options.env, options.homeDir, options.platform);
  return fs.existsSync(legacyPath) ? legacyPath : null;
}

function clampNumber(val, fallback, min, max) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function sanitizePricingOverrides(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  for (const [key, spec] of Object.entries(raw)) {
    const k = String(key || '').trim();
    if (!k || !spec || typeof spec !== 'object') continue;
    out[k] = {
      label: typeof spec.label === 'string' && spec.label.trim() ? spec.label.trim() : k,
      contextWindow: clampNumber(spec.contextWindow, 1000000, 4096, 10000000),
      input: clampNumber(spec.input, 1.25, 0, 1000),
      cacheRead: clampNumber(spec.cacheRead, 0.3125, 0, 1000),
      output: clampNumber(spec.output, 10.0, 0, 1000)
    };
  }
  return out;
}

function mergeConfig(partial = {}) {
  const rawAlerts = partial.alerts && typeof partial.alerts === 'object' ? partial.alerts : {};
  const rawQuota = partial.quota && typeof partial.quota === 'object' ? partial.quota : {};
  const rawCliPulse = partial.cliPulse && typeof partial.cliPulse === 'object' ? partial.cliPulse : {};
  const rawLang = String(partial.lang || DEFAULT_CONFIG.lang).toLowerCase();
  const lang = rawLang === 'zh' || rawLang === 'zh-cn' ? 'zh' : 'en';
  return {
    port: Math.round(clampNumber(partial.port, DEFAULT_CONFIG.port, 0, 65535)),
    cdpPort: Math.round(clampNumber(partial.cdpPort, DEFAULT_CONFIG.cdpPort, 1024, 65535)),
    lang,
    cacheTtlSec: Math.round(clampNumber(partial.cacheTtlSec, DEFAULT_CONFIG.cacheTtlSec, 30, 86400)),
    quota: {
      weeklyBudgetUsd: clampNumber(rawQuota.weeklyBudgetUsd, DEFAULT_CONFIG.quota.weeklyBudgetUsd, 0, 100000),
      fiveHourBudgetUsd: clampNumber(rawQuota.fiveHourBudgetUsd, DEFAULT_CONFIG.quota.fiveHourBudgetUsd, 0, 100000)
    },
    cliPulse: {
      enabled: rawCliPulse.enabled !== undefined ? Boolean(rawCliPulse.enabled) : DEFAULT_CONFIG.cliPulse.enabled,
      writeBridgeFile:
        rawCliPulse.writeBridgeFile !== undefined
          ? Boolean(rawCliPulse.writeBridgeFile)
          : DEFAULT_CONFIG.cliPulse.writeBridgeFile,
      snapshotPath: typeof rawCliPulse.snapshotPath === 'string' ? rawCliPulse.snapshotPath.trim() : ''
    },
    alerts: {
      enabled: rawAlerts.enabled !== undefined ? Boolean(rawAlerts.enabled) : DEFAULT_CONFIG.alerts.enabled,
      dailyBudgetUsd: clampNumber(rawAlerts.dailyBudgetUsd, DEFAULT_CONFIG.alerts.dailyBudgetUsd, 0, 100000),
      contextWarnPct: clampNumber(rawAlerts.contextWarnPct, DEFAULT_CONFIG.alerts.contextWarnPct, 10, 100),
      cacheCoolingSec: Math.round(clampNumber(rawAlerts.cacheCoolingSec, DEFAULT_CONFIG.alerts.cacheCoolingSec, 5, 3600)),
      desktopNotifications:
        rawAlerts.desktopNotifications !== undefined
          ? Boolean(rawAlerts.desktopNotifications)
          : DEFAULT_CONFIG.alerts.desktopNotifications,
      cooldownSec: Math.round(clampNumber(rawAlerts.cooldownSec, DEFAULT_CONFIG.alerts.cooldownSec, 10, 86400))
    },
    pricingOverrides: sanitizePricingOverrides(partial.pricingOverrides)
  };
}

function loadConfig(options = {}) {
  const configPath = options.configPath || getConfigPath(options.env, options.homeDir, options.platform);
  const readPath = fs.existsSync(configPath) ? configPath : findLegacyConfig(configPath, options);
  if (!readPath) {
    return mergeConfig({});
  }
  try {
    const raw = fs.readFileSync(readPath, 'utf8');
    const parsed = JSON.parse(raw);
    return mergeConfig(parsed);
  } catch {
    return mergeConfig({});
  }
}

function saveConfig(nextConfig, options = {}) {
  const configPath = options.configPath || getConfigPath(options.env, options.homeDir, options.platform);
  const current = loadConfig({ ...options, configPath });
  const merged = mergeConfig({
    ...current,
    ...nextConfig,
    alerts: {
      ...current.alerts,
      ...(nextConfig && typeof nextConfig.alerts === 'object' ? nextConfig.alerts : {})
    },
    cliPulse: {
      ...current.cliPulse,
      ...(nextConfig && typeof nextConfig.cliPulse === 'object' ? nextConfig.cliPulse : {})
    },
    pricingOverrides:
      nextConfig && nextConfig.pricingOverrides !== undefined
        ? nextConfig.pricingOverrides
        : current.pricingOverrides
  });
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  fs.writeFileSync(configPath, JSON.stringify(merged, null, 2) + '\n', 'utf8');
  return { config: merged, configPath };
}

function resetConfig(options = {}) {
  const configPath = options.configPath || getConfigPath(options.env, options.homeDir, options.platform);
  if (findLegacyConfig(configPath, options)) {
    // Without a file here the earlier settings would come back.
    fs.mkdirSync(path.dirname(configPath), { recursive: true });
    fs.writeFileSync(configPath, '{}\n', 'utf8');
  } else if (fs.existsSync(configPath)) {
    fs.unlinkSync(configPath);
  }
  return { config: mergeConfig({}), configPath };
}

function setConfigKey(keyPath, rawValue, options = {}) {
  const configPath = options.configPath || getConfigPath(options.env, options.homeDir, options.platform);
  const current = loadConfig({ ...options, configPath });
  const parts = String(keyPath || '').split('.').filter(Boolean);
  if (parts.length === 0) {
    throw new Error('Config key is required');
  }

  let parsedVal = rawValue;
  if (rawValue === 'true') parsedVal = true;
  else if (rawValue === 'false') parsedVal = false;
  else if (rawValue !== '' && !Number.isNaN(Number(rawValue))) parsedVal = Number(rawValue);
  else if (typeof rawValue === 'string' && (rawValue.startsWith('{') || rawValue.startsWith('['))) {
    try {
      parsedVal = JSON.parse(rawValue);
    } catch {
      // keep as string
    }
  }

  const next = JSON.parse(JSON.stringify(current));
  let cursor = next;
  for (let i = 0; i < parts.length - 1; i++) {
    const p = parts[i];
    if (!cursor[p] || typeof cursor[p] !== 'object') cursor[p] = {};
    cursor = cursor[p];
  }
  cursor[parts[parts.length - 1]] = parsedVal;
  return saveConfig(next, { ...options, configPath });
}

module.exports = {
  DEFAULT_CONFIG,
  getConfigPath,
  mergeConfig,
  loadConfig,
  saveConfig,
  resetConfig,
  setConfigKey
};
