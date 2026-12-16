'use strict';

const { discoverCdpTargets, evaluateInTarget, findAvailableCdpPort } = require('./cdp');
const { buildFloatingPillScript, pillId } = require('./injector');
const { createDashboardServer } = require('./server');
const { collectSnapshot } = require('./collector');
const { loadConfig } = require('./config');
const { evaluateAlerts, createAlertNotifier } = require('./alerts');
const { launchAntigravityWithCdp } = require('./platform');

// A pill from an earlier HUD process holds a key this one refuses, so it has to be replaced.
const hasPillExpr = (pillKey) => `document.getElementById("ag-hud-pill-host")?.dataset.hud === "${pillId(pillKey)}"`;

/**
 * Start the Antigravity HUD server and continuously watch for Antigravity CDP windows,
 * automatically re-injecting the floating HUD pill and sending threshold notifications.
 */
async function startWatchDaemon(options = {}) {
  const config = loadConfig({ configPath: options.configPath });
  const port = Number(options.port ?? config.port ?? 3789);
  const intervalMs = Math.max(2000, Number(options.intervalMs ?? 5000));
  const cdpPorts = options.cdpPorts;
  const onLog = typeof options.onLog === 'function' ? options.onLog : console.log;
  const notifier = createAlertNotifier();

  const srv = createDashboardServer({
    port,
    brainDir: options.brainDir,
    configPath: options.configPath
  });
  const info = await srv.start();
  onLog(`[watch] Antigravity HUD listening at ${info.url}`);

  if (options.launch) {
    const existing = await discoverCdpTargets(cdpPorts);
    if (existing.length === 0) {
      const debugPort = await findAvailableCdpPort(config.cdpPort || 9223);
      const launched = launchAntigravityWithCdp({ debugPort });
      if (launched.launched) {
        onLog(`[watch] Launched Antigravity with CDP port ${launched.debugPort}: ${launched.appPath}`);
      } else {
        onLog(`[watch] Could not auto-launch Antigravity: ${launched.error}`);
      }
    }
  }

  let busy = false;
  async function syncOnce() {
    if (busy) return { checked: 0, injected: 0 };
    busy = true;
    try {
      const liveConfig = loadConfig({ configPath: options.configPath });
      const snap = collectSnapshot({ brainDir: options.brainDir, config: liveConfig });
      const alerts = evaluateAlerts(snap, liveConfig);
      notifier.notify(alerts, liveConfig);

      const targets = await discoverCdpTargets(cdpPorts);
      let injected = 0;
      const script = buildFloatingPillScript(info.url, info.pillKey);

      for (const target of targets) {
        try {
          const exists = await evaluateInTarget(target.webSocketDebuggerUrl, hasPillExpr(info.pillKey), 2500);
          if (!exists) {
            await evaluateInTarget(target.webSocketDebuggerUrl, script, 4000);
            injected += 1;
            onLog(`[watch] Injected Antigravity HUD pill into "${target.title || target.url}" (port ${target.port})`);
          }
        } catch {
          // Window may be navigating or closing; retry on next tick
        }
      }
      return { checked: targets.length, injected, alertCount: alerts.length };
    } finally {
      busy = false;
    }
  }

  await syncOnce();
  const timer = setInterval(() => {
    syncOnce().catch(() => {});
  }, intervalMs);

  return {
    info,
    syncOnce,
    async stop() {
      clearInterval(timer);
      await srv.stop();
    }
  };
}

module.exports = {
  startWatchDaemon
};
