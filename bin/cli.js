#!/usr/bin/env node
'use strict';

const fs = require('fs');
const {
  getAppDataDir,
  getBrainDir,
  detectInstalledClients,
  buildLaunchSpec,
  launchAntigravityWithCdp,
  openUrlInBrowser
} = require('../src/platform');
const { discoverCdpTargets, findAvailableCdpPort } = require('../src/cdp');
const { collectSnapshot, filterSessions, sessionsToCsv } = require('../src/collector');
const { createDashboardServer } = require('../src/server');
const { injectLivePill } = require('../src/injector');
const { startWatchDaemon } = require('../src/watcher');
const { enableAutostart, disableAutostart, getAutostartStatus } = require('../src/autostart');
const { installLauncher, uninstallLauncher, getLauncherStatus } = require('../src/launcher');
const { loadConfig, resetConfig, setConfigKey, getConfigPath } = require('../src/config');
const { evaluateAlerts } = require('../src/alerts');
const {
  buildPulseBridgePayload,
  getCliPulseStatus,
  openCliPulseApp,
  writePulseBridgeFile
} = require('../src/cli-pulse');
const { createBridgeManager } = require('../src/bridge');

function parseFlags(args) {
  const flags = { positional: [] };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--open') flags.open = true;
    else if (arg === '--launch') flags.launch = true;
    else if (arg === '--port' && args[i + 1]) flags.port = Number(args[++i]);
    else if (arg.startsWith('--port=')) flags.port = Number(arg.slice('--port='.length));
    else if (arg === '--cdp-port' && args[i + 1]) flags.cdpPort = Number(args[++i]);
    else if (arg.startsWith('--cdp-port=')) flags.cdpPort = Number(arg.slice('--cdp-port='.length));
    else if (arg === '--format' && args[i + 1]) flags.format = args[++i];
    else if (arg.startsWith('--format=')) flags.format = arg.slice('--format='.length);
    else if (arg === '--out' && args[i + 1]) flags.out = args[++i];
    else if (arg.startsWith('--out=')) flags.out = arg.slice('--out='.length);
    else if (arg === '--from' && args[i + 1]) flags.from = args[++i];
    else if (arg === '--to' && args[i + 1]) flags.to = args[++i];
    else if (arg === '--model' && args[i + 1]) flags.model = args[++i];
    else if (arg === '--q' && args[i + 1]) flags.q = args[++i];
    else if (!arg.startsWith('-')) flags.positional.push(arg);
  }
  return flags;
}

function printHelp() {
  console.log(`antigravity-hud (agy-hud)

Usage:
  agy-hud check                           Check OS paths, Antigravity client, CDP, config & autostart
  agy-hud summary                         Print token, context, cache, bloat & cost summary in terminal
  agy-hud launch [--cdp-port 9223]        Launch Antigravity with CDP debugging enabled (auto-picks free port)
  agy-hud serve  [--port 3789] [--open]   Start the local Web HUD (--open to launch browser)
  agy-hud live   [--port 3789]            Start server + one-shot CDP HUD pill injection
  agy-hud watch  [--port 3789] [--launch] Daemon: auto re-inject HUD pill & send threshold alerts
  agy-hud export [--format csv|json] [--out file] [--from YYYY-MM-DD] [--to YYYY-MM-DD]
                                          Export session usage report to stdout or file
  agy-hud config [show|path|reset|set <key> <value>]
                                          View or update ~/.config/antigravity-hud/config.json
  agy-hud autostart enable|disable|status Manage login autostart (macOS LaunchAgent / Win / Linux)
  agy-hud launcher install|uninstall|status
                                          Install 1-click OS launcher (macOS .app / Win .vbs / Linux .desktop)
  agy-hud setup                           One-command setup: enable autostart + install OS launcher
  agy-hud pulse [status|export|open]      CLI Pulse integration: status, JSON bridge payload, or open app
  agy-hud bridge [status|clients|revoke <clientId>]
                                          Manage Pulse Bridge v1 paired clients and official quota status
`);
}

async function cmdCheck() {
  const config = loadConfig();
  const appDataDir = getAppDataDir();
  const brainDir = getBrainDir();
  const clients = detectInstalledClients();
  const cdpTargets = await discoverCdpTargets();
  const snapshot = collectSnapshot({ brainDir, config });
  const autostart = getAutostartStatus();
  const launcher = getLauncherStatus();

  const suggestedCdpPort = await findAvailableCdpPort(config.cdpPort ?? 9223);

  console.log(
    JSON.stringify(
      {
        name: 'antigravity-hud',
        platform: process.platform,
        node: process.version,
        configPath: getConfigPath(),
        appDataDir,
        brainDirExists: fs.existsSync(brainDir),
        sessionCount: snapshot.sessionCount,
        installedClients: clients,
        autostart,
        launcher,
        preferredCdpPort: config.cdpPort,
        suggestedCdpPort,
        cdpTargets: cdpTargets.map((t) => ({ port: t.port, title: t.title, url: t.url }))
      },
      null,
      2
    )
  );
}

function cmdSummary() {
  const config = loadConfig();
  const snap = collectSnapshot({ config });
  const alerts = evaluateAlerts(snap, config);
  const active = snap.activeSession;

  console.log(`Antigravity HUD — ${snap.sessionCount} session(s)`);
  if (active) {
    console.log(`Active:   ${active.title} (${active.primaryModel})`);
    console.log(`Context:  ${active.contextPct}% (${active.latestContextTokens.toLocaleString()} / ${active.contextWindow.toLocaleString()})`);
    if (active.cacheHealth) {
      console.log(`Cache:    ${active.cacheHealth.state.toUpperCase()} (TTL ${active.cacheHealth.ttlRemainingSec}s · Hit ${active.cacheHealth.hitRate}%)`);
    }
    if (active.rollup) {
      console.log(`Rollup:   +${active.rollup.subagentCount} subagent(s) · Total $${active.rollup.totalCostUsd.toFixed(4)}`);
    }
    const topTool = active.bloat?.toolBreakdown?.[0];
    if (topTool && topTool.attributedTokens > 0) {
      console.log(`Top Tool: ${topTool.name} (${topTool.calls} calls, +${topTool.attributedTokens.toLocaleString()} ctx tokens)`);
    }
  }
  console.log(`Today:    ${(snap.summary.today.inputTokens + snap.summary.today.cacheReadTokens + snap.summary.today.outputTokens).toLocaleString()} tokens ($${snap.summary.today.costUsd.toFixed(4)})`);
  if (snap.quota?.weekly) {
    const w = snap.quota.weekly;
    const f = snap.quota.fiveHour;
    const fmtAt = (iso) => (iso ? new Date(iso).toLocaleString() : 'idle');
    console.log(`5H Quota: ${f.tokens.toLocaleString()} tokens ($${f.costUsd.toFixed(4)} / $${f.budgetUsd} · ${f.usedPct}% used · resets ${fmtAt(f.nextResetAt)})`);
    console.log(`Weekly:   ${w.tokens.toLocaleString()} tokens ($${w.costUsd.toFixed(4)} / $${w.budgetUsd} · ${w.usedPct}% used · resets ${fmtAt(w.nextResetAt)})`);
  }
  console.log(`Month:    ${(snap.summary.month.inputTokens + snap.summary.month.cacheReadTokens + snap.summary.month.outputTokens).toLocaleString()} tokens ($${snap.summary.month.costUsd.toFixed(4)})`);
  console.log(`All-Time: ${(snap.summary.all.inputTokens + snap.summary.all.cacheReadTokens + snap.summary.all.outputTokens).toLocaleString()} tokens ($${snap.summary.all.costUsd.toFixed(4)}, saved $${snap.summary.all.savedUsd.toFixed(4)})`);
  if (alerts.length > 0) {
    console.log(`Alerts:`);
    for (const a of alerts) {
      console.log(`  [${a.level.toUpperCase()}] ${a.titleEn}: ${a.messageEn}`);
    }
  }
}

async function cmdLaunch(flags) {
  const config = loadConfig();
  const requestedPort = flags.cdpPort ?? config.cdpPort ?? 9223;
  const debugPort = await findAvailableCdpPort(requestedPort);
  if (debugPort !== requestedPort) {
    console.log(`Port ${requestedPort} is in use; switching to available CDP port ${debugPort}.`);
  }
  const res = launchAntigravityWithCdp({ debugPort });
  if (!res.launched) {
    console.error(res.error);
    process.exitCode = 1;
    return;
  }
  console.log(`Launched Antigravity (${res.appPath}) with --remote-debugging-port=${res.debugPort}`);
}

async function cmdServe(flags, withLiveInject = false) {
  const config = loadConfig();
  const srv = createDashboardServer({ port: flags.port ?? config.port ?? 3789 });
  const info = await srv.start();
  console.log(`Antigravity HUD running at ${info.url}`);

  if (flags.open) {
    openUrlInBrowser(info.url);
  }

  if (withLiveInject) {
    const res = await injectLivePill(info.url, info.pillKey);
    if (res.injected > 0) {
      console.log(`Injected floating HUD pill into ${res.injected} Antigravity window(s).`);
    } else {
      const clients = detectInstalledClients();
      console.log('No Antigravity CDP window found on ports 9223/9222/9224/9229/9333.');
      if (clients[0]) {
        const spec = buildLaunchSpec(clients[0], config.cdpPort || 9223);
        console.log(`Run "agy-hud launch" or start manually:\n  ${spec.command} ${spec.args.map((a) => (a.includes(' ') ? `"${a}"` : a)).join(' ')}`);
      }
      console.log(`Web HUD remains available at ${info.url}`);
    }
  }
}

async function cmdWatch(flags) {
  const config = loadConfig();
  await startWatchDaemon({
    port: flags.port ?? config.port ?? 3789,
    launch: Boolean(flags.launch)
  });
}

function cmdExport(flags) {
  const config = loadConfig();
  const snap = collectSnapshot({ config });
  const filtered = filterSessions(snap.sessions, {
    q: flags.q,
    model: flags.model,
    from: flags.from,
    to: flags.to
  });
  const format = String(flags.format || 'csv').toLowerCase();
  const output =
    format === 'json'
      ? JSON.stringify({ exportedAt: new Date().toISOString(), count: filtered.length, sessions: filtered }, null, 2) + '\n'
      : sessionsToCsv(filtered);

  if (flags.out) {
    fs.writeFileSync(flags.out, output, 'utf8');
    console.log(`Exported ${filtered.length} session(s) to ${flags.out}`);
  } else {
    process.stdout.write(output);
  }
}

function cmdConfig(flags) {
  const sub = flags.positional[0] || 'show';
  if (sub === 'path') {
    console.log(getConfigPath());
    return;
  }
  if (sub === 'reset') {
    const res = resetConfig();
    console.log(JSON.stringify(res, null, 2));
    return;
  }
  if (sub === 'set') {
    const key = flags.positional[1];
    const val = flags.positional[2];
    if (!key || val === undefined) {
      console.error('Usage: agy-hud config set <key> <value>  (e.g. alerts.dailyBudgetUsd 15)');
      process.exitCode = 1;
      return;
    }
    const res = setConfigKey(key, val);
    console.log(JSON.stringify(res, null, 2));
    return;
  }
  console.log(JSON.stringify({ configPath: getConfigPath(), config: loadConfig() }, null, 2));
}

function cmdAutostart(flags) {
  const config = loadConfig();
  const sub = flags.positional[0] || 'status';
  if (sub === 'enable') {
    const res = enableAutostart({ port: flags.port ?? config.port ?? 3789 });
    console.log(JSON.stringify(res, null, 2));
    return;
  }
  if (sub === 'disable') {
    const res = disableAutostart();
    console.log(JSON.stringify(res, null, 2));
    return;
  }
  console.log(JSON.stringify(getAutostartStatus(), null, 2));
}

function cmdLauncher(flags) {
  const config = loadConfig();
  const sub = flags.positional[0] || 'status';
  if (sub === 'install') {
    const res = installLauncher({
      port: flags.port ?? config.port ?? 3789,
      cdpPort: flags.cdpPort ?? config.cdpPort ?? 9223
    });
    console.log(JSON.stringify(res, null, 2));
    return;
  }
  if (sub === 'uninstall') {
    const res = uninstallLauncher();
    console.log(JSON.stringify(res, null, 2));
    return;
  }
  console.log(JSON.stringify(getLauncherStatus(), null, 2));
}

function cmdSetup(flags) {
  const config = loadConfig();
  const port = flags.port ?? config.port ?? 3789;
  const cdpPort = flags.cdpPort ?? config.cdpPort ?? 9223;
  const autostart = enableAutostart({ port });
  const launcher = installLauncher({ port, cdpPort });
  console.log(JSON.stringify({ autostart, launcher }, null, 2));
}

function cmdPulse(flags) {
  const config = loadConfig();
  const sub = flags.positional[0] || 'status';
  if (sub === 'open') {
    const res = openCliPulseApp();
    console.log(JSON.stringify(res, null, 2));
    return;
  }
  if (sub === 'export') {
    const snap = collectSnapshot({ config });
    snap.alerts = evaluateAlerts(snap, config);
    const payload = buildPulseBridgePayload(snap, config);
    if (flags.out) {
      fs.writeFileSync(flags.out, JSON.stringify(payload, null, 2) + '\n', 'utf8');
      console.log(`Exported CLI Pulse bridge snapshot to ${flags.out}`);
    } else {
      writePulseBridgeFile(payload, { force: true });
      console.log(JSON.stringify(payload, null, 2));
    }
    return;
  }
  console.log(JSON.stringify(getCliPulseStatus(config), null, 2));
}

function cmdBridge(flags) {
  const bridge = createBridgeManager();
  const sub = flags.positional[0] || 'status';
  if (sub === 'revoke') {
    const clientId = flags.positional[1];
    if (!clientId) {
      console.error('Usage: agy-hud bridge revoke <clientId>');
      process.exitCode = 1;
      return;
    }
    const revoked = bridge.revokeClient(clientId);
    console.log(JSON.stringify({ revoked, clientId }, null, 2));
    return;
  }
  if (sub === 'clients') {
    console.log(JSON.stringify({ storePath: bridge.storePath, clients: bridge.listClients() }, null, 2));
    return;
  }
  const official = bridge.loadOfficialQuota();
  console.log(
    JSON.stringify(
      {
        bridgeVersion: 1,
        storePath: bridge.storePath,
        pairedClients: bridge.listClients(),
        officialQuotaActive: Boolean(official),
        officialQuota: official
      },
      null,
      2
    )
  );
}

async function main() {
  const [cmd = 'help', ...rest] = process.argv.slice(2);
  const flags = parseFlags(rest);

  if (cmd === 'check') return cmdCheck();
  if (cmd === 'summary') return cmdSummary();
  if (cmd === 'launch') return cmdLaunch(flags);
  if (cmd === 'serve') return cmdServe(flags, false);
  if (cmd === 'live') return cmdServe(flags, true);
  if (cmd === 'watch') return cmdWatch(flags);
  if (cmd === 'export') return cmdExport(flags);
  if (cmd === 'config') return cmdConfig(flags);
  if (cmd === 'autostart') return cmdAutostart(flags);
  if (cmd === 'launcher') return cmdLauncher(flags);
  if (cmd === 'setup') return cmdSetup(flags);
  if (cmd === 'pulse') return cmdPulse(flags);
  if (cmd === 'bridge') return cmdBridge(flags);
  printHelp();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
