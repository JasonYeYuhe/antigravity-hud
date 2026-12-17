'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const vm = require('node:vm');

const { getAppDataDir, getClientInstallCandidates, buildLaunchSpec, launchAntigravityWithCdp } = require('../src/platform');
const { findAvailableCdpPort, isAntigravityPageTarget } = require('../src/cdp');
const { estimateCallCost, getContextWindowForModel } = require('../src/pricing');
const { loadConfig, saveConfig, setConfigKey, resetConfig } = require('../src/config');
const {
  collectSnapshot,
  clearTranscriptCache,
  getCacheStats,
  filterSessions,
  sessionsToCsv,
  extractTitleFromContent
} = require('../src/collector');
const { createDashboardServer } = require('../src/server');
const { buildFloatingPillScript, injectPill, pillId } = require('../src/injector');
const { analyzeSessionCache } = require('../src/cache-advisor');
const { evaluateAlerts, createAlertNotifier } = require('../src/alerts');
const { enableAutostart, disableAutostart, getAutostartStatus, getAutostartConfigPath, LEGACY_LABELS } = require('../src/autostart');
const { installLauncher, uninstallLauncher, getLauncherStatus } = require('../src/launcher');
const {
  buildPulseBridgePayload,
  detectCliPulse,
  readExternalProviderSnapshot,
  writePulseBridgeFile
} = require('../src/cli-pulse');

test('platform resolves cross-platform paths and dry-run launch spec', () => {
  assert.equal(getAppDataDir({ ANTIGRAVITY_DATA_DIR: '/tmp/custom-agy' }), path.resolve('/tmp/custom-agy'));

  const macApps = getClientInstallCandidates('darwin', {}, '/Users/tester');
  assert.ok(macApps.includes('/Applications/Antigravity.app'));

  const winApps = getClientInstallCandidates('win32', { LOCALAPPDATA: 'C:\\Users\\t\\AppData\\Local' }, 'C:\\Users\\t');
  assert.ok(winApps.some((p) => p.includes('Antigravity.exe')));

  const macLaunch = buildLaunchSpec('/Applications/Antigravity.app', 9222, 'darwin');
  assert.equal(macLaunch.command, 'open');
  assert.deepEqual(macLaunch.args, ['-a', '/Applications/Antigravity.app', '--args', '--remote-debugging-port=9222']);

  const dry = launchAntigravityWithCdp({ appPath: '/Applications/Antigravity.app', debugPort: 9229, platform: 'darwin', dryRun: true });
  assert.equal(dry.launched, true);
  assert.equal(dry.debugPort, 9229);
  assert.equal(dry.spec.command, 'open');
});

test('config loads defaults, persists updates, supports nested set and custom pricing overrides', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-hub-cfg-'));
  const configPath = path.join(tmpDir, 'config.json');
  try {
    const def = loadConfig({ configPath });
    assert.equal(def.port, 3789);
    assert.equal(def.alerts.dailyBudgetUsd, 10);

    saveConfig(
      {
        cacheTtlSec: 600,
        alerts: { dailyBudgetUsd: 25, contextWarnPct: 80 },
        pricingOverrides: {
          'custom-model-x': { contextWindow: 500000, input: 4.0, cacheRead: 0.4, output: 16.0 }
        }
      },
      { configPath }
    );

    const loaded = loadConfig({ configPath });
    assert.equal(loaded.cacheTtlSec, 600);
    assert.equal(loaded.alerts.dailyBudgetUsd, 25);
    assert.equal(getContextWindowForModel('custom-model-x', loaded.pricingOverrides), 500000);

    const customCost = estimateCallCost({
      model: 'custom-model-x',
      inputTokens: 1_000_000,
      cacheReadTokens: 0,
      outputTokens: 0,
      pricingOverrides: loaded.pricingOverrides
    });
    assert.equal(customCost.totalUsd, 4.0);

    setConfigKey('alerts.dailyBudgetUsd', '12.5', { configPath });
    assert.equal(loadConfig({ configPath }).alerts.dailyBudgetUsd, 12.5);

    resetConfig({ configPath });
    assert.equal(fs.existsSync(configPath), false);
    assert.equal(loadConfig({ configPath }).alerts.dailyBudgetUsd, 10);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('settings saved under the earlier name stay in use in the Web UI, on a change, and until a reset', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-hud-rename-'));
  const names = ['APPDATA', 'XDG_CONFIG_HOME', 'ANTIGRAVITY_HUD_CONFIG', 'ANTIGRAVITY_HUB_CONFIG'];
  const before = names.map((name) => [name, process.env[name]]);
  const legacyPath = path.join(tmpDir, 'antigravity-hub', 'config.json');
  const newPath = path.join(tmpDir, 'antigravity-hud', 'config.json');
  let srv;
  try {
    for (const name of names) delete process.env[name];
    process.env.APPDATA = tmpDir;
    process.env.XDG_CONFIG_HOME = tmpDir;
    const legacy = JSON.stringify({ lang: 'zh', cacheTtlSec: 600, alerts: { dailyBudgetUsd: 25 } });
    fs.mkdirSync(path.dirname(legacyPath));
    fs.writeFileSync(legacyPath, legacy, 'utf8');

    srv = createDashboardServer({
      port: 0,
      brainDir: path.join(tmpDir, 'brain'),
      bridgeStorePath: path.join(tmpDir, 'bridge.json'),
      officialQuotaPath: path.join(tmpDir, 'official-quota.json'),
      bridgeFilePath: path.join(tmpDir, 'pulse-snapshot.json')
    });
    const { url } = await srv.start();
    const shown = (await (await fetch(`${url}/api/config`)).json()).config;
    assert.deepEqual([shown.lang, shown.cacheTtlSec, shown.alerts.dailyBudgetUsd], ['zh', 600, 25]);

    const res = await fetch(`${url}/api/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cacheTtlSec: 900 })
    });
    assert.equal(res.status, 200);
    let now = loadConfig();
    assert.deepEqual([now.lang, now.cacheTtlSec, now.alerts.dailyBudgetUsd], ['zh', 900, 25]);

    fs.unlinkSync(newPath);
    setConfigKey('alerts.dailyBudgetUsd', '12.5');
    now = loadConfig();
    assert.deepEqual([now.lang, now.cacheTtlSec, now.alerts.dailyBudgetUsd], ['zh', 600, 12.5]);

    resetConfig();
    now = loadConfig();
    assert.deepEqual([now.lang, now.cacheTtlSec, now.alerts.dailyBudgetUsd], ['en', 300, 10]);
    assert.equal(fs.readFileSync(legacyPath, 'utf8'), legacy);

    if (process.platform !== 'win32') {
      fs.unlinkSync(newPath);
      fs.symlinkSync(legacyPath, newPath);
      resetConfig();
      assert.equal(loadConfig().lang, 'en');
      assert.equal(fs.readFileSync(legacyPath, 'utf8'), legacy);
    }
  } finally {
    if (srv) await srv.stop();
    for (const [name, value] of before) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('collector parses USER_EXPLICIT titles, caches incrementally, attributes tool bloat, and links subagents', () => {
  clearTranscriptCache();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-hub-col-'));
  const parentId = '11111111-1111-1111-1111-111111111111';
  const childId = '22222222-2222-2222-2222-222222222222';
  const parentLogs = path.join(tmpDir, parentId, '.system_generated', 'logs');
  const childLogs = path.join(tmpDir, childId, '.system_generated', 'logs');
  fs.mkdirSync(parentLogs, { recursive: true });
  fs.mkdirSync(childLogs, { recursive: true });

  try {
    assert.equal(
      extractTitleFromContent('<USER_REQUEST>\nFix context bloat\n</USER_REQUEST>\n<ADDITIONAL_METADATA>ignored</ADDITIONAL_METADATA>'),
      'Fix context bloat'
    );

    const now = Date.now();
    const t1 = new Date(now - 20_000).toISOString();
    const t2 = new Date(now - 10_000).toISOString();
    const t3 = new Date(now - 5_000).toISOString();

    const parentLines = [
      JSON.stringify({
        step_index: 0,
        source: 'USER_EXPLICIT',
        created_at: t1,
        content: '<USER_REQUEST>\nBuild Antigravity Hub\n</USER_REQUEST>'
      }),
      JSON.stringify({
        step_index: 1,
        source: 'MODEL',
        created_at: t1,
        model: 'gemini-4-neon-medium',
        input_tokens: 10000,
        cache_read_tokens: 0,
        output_tokens: 500,
        tool_calls: [{ name: 'read_file' }]
      }),
      JSON.stringify({
        step_index: 2,
        source: 'MODEL',
        created_at: t2,
        model: 'gemini-4-neon-medium',
        input_tokens: 45000,
        cache_read_tokens: 10000,
        output_tokens: 800,
        tool_calls: [{ name: 'invoke_subagent', args: { Role: 'Researcher' } }]
      }),
      JSON.stringify({
        step_index: 3,
        source: 'MODEL',
        created_at: t3,
        content: `Subagent launched: {"conversationId":"${childId}"}`
      }),
      'not-valid-json'
    ];
    fs.writeFileSync(path.join(parentLogs, 'transcript.jsonl'), parentLines.join('\n'), 'utf8');

    const childLines = [
      JSON.stringify({ step_index: 0, source: 'user', created_at: t2, content: 'Subagent research task' }),
      JSON.stringify({
        step_index: 1,
        source: 'MODEL',
        created_at: t2,
        model: 'gemini-4-flash',
        input_tokens: 5000,
        cache_read_tokens: 15000,
        output_tokens: 400,
        tool_calls: [{ name: 'grep_search' }]
      })
    ];
    fs.writeFileSync(path.join(childLogs, 'transcript.jsonl'), childLines.join('\n'), 'utf8');

    const snap1 = collectSnapshot({ brainDir: tmpDir, nowMs: now });
    assert.equal(snap1.sessionCount, 2);
    assert.equal(snap1.activeSession.conversationId, parentId);
    assert.equal(snap1.activeSession.title, 'Build Antigravity Hub');
    assert.equal(snap1.activeSession.bloat.toolBreakdown[0].name, 'read_file');
    assert.equal(snap1.activeSession.bloat.toolBreakdown[0].attributedTokens, 45000);
    assert.equal(snap1.activeSession.bloat.topSpikes[0].deltaContextTokens, 45000);
    assert.equal(snap1.activeSession.rollup.subagentCount, 1);
    assert.ok(snap1.activeSession.rollup.totalTokens > snap1.activeSession.totalTokens);

    // Second call should hit incremental mtime+size cache for both files
    const missesBefore = getCacheStats().misses;
    const hitsBefore = getCacheStats().hits;
    collectSnapshot({ brainDir: tmpDir, nowMs: now });
    assert.equal(getCacheStats().misses, missesBefore);
    assert.equal(getCacheStats().hits, hitsBefore + 2);

    // Search & CSV export
    const filtered = filterSessions(snap1.sessions, { q: 'antigravity hub' });
    assert.equal(filtered.length, 1);
    const csv = sessionsToCsv(filtered);
    assert.ok(csv.startsWith('conversationId,title,'));
    assert.ok(csv.includes('Build Antigravity Hub'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('alerts evaluate budget, high context, cache cooling and respect cooldown', () => {
  const snap = {
    summary: { today: { costUsd: 12.5 } },
    activeSession: {
      conversationId: 'c1',
      title: 'Big Refactor',
      contextPct: 88,
      latestContextTokens: 880000,
      cacheHealth: { state: 'cooling', ttlRemainingSec: 30 }
    }
  };
  const cfg = {
    alerts: {
      enabled: true,
      dailyBudgetUsd: 10,
      contextWarnPct: 75,
      cacheCoolingSec: 45,
      desktopNotifications: true,
      cooldownSec: 300
    }
  };

  const alerts = evaluateAlerts(snap, cfg);
  assert.equal(alerts.length, 3);
  assert.ok(alerts.some((a) => a.id === 'daily_budget'));
  assert.ok(alerts.some((a) => a.id.startsWith('context_crit_')));
  assert.ok(alerts.some((a) => a.id.startsWith('cache_cooling_')));

  const delivered = [];
  const notifier = createAlertNotifier({ sender: (t, m) => delivered.push({ t, m }) });
  const now = Date.now();
  assert.equal(notifier.notify(alerts, cfg, now).length, 3);
  // Within cooldown -> 0 re-sent
  assert.equal(notifier.notify(alerts, cfg, now + 60_000).length, 0);
  // Past cooldown -> 3 sent again
  assert.equal(notifier.notify(alerts, cfg, now + 301_000).length, 3);
  assert.equal(delivered.length, 6);
});

test('dashboard server serves health, snapshot, SSE stream, search, export, and config APIs', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-hub-srv-'));
  const configPath = path.join(tmpDir, 'hub-config.json');
  const srv = createDashboardServer({ port: 0, brainDir: tmpDir, configPath });
  const info = await srv.start();

  try {
    const healthRes = await fetch(`${info.url}/api/health`);
    assert.equal(healthRes.status, 200);
    const health = await healthRes.json();
    assert.equal(health.ok, true);
    assert.equal(health.name, 'antigravity-hud');

    const snapRes = await fetch(`${info.url}/api/snapshot`);
    assert.equal(snapRes.status, 200);
    const snap = await snapRes.json();
    assert.equal(snap.sessionCount, 0);
    assert.ok(Array.isArray(snap.alerts));

    const sessionsRes = await fetch(`${info.url}/api/sessions?q=test`);
    assert.equal(sessionsRes.status, 200);
    const sessionsData = await sessionsRes.json();
    assert.equal(sessionsData.count, 0);

    const csvRes = await fetch(`${info.url}/api/export?format=csv`);
    assert.equal(csvRes.status, 200);
    assert.ok(csvRes.headers.get('content-type').includes('text/csv'));

    const jsonRes = await fetch(`${info.url}/api/export?format=json`);
    assert.equal(jsonRes.status, 200);
    const exported = await jsonRes.json();
    assert.equal(exported.count, 0);

    const postCfg = await fetch(`${info.url}/api/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ alerts: { dailyBudgetUsd: 33 } })
    });
    assert.equal(postCfg.status, 200);
    const savedCfg = await postCfg.json();
    assert.equal(savedCfg.config.alerts.dailyBudgetUsd, 33);

    // SSE stream sends initial snapshot event
    const ac = new AbortController();
    const sseRes = await fetch(`${info.url}/api/stream`, { signal: ac.signal });
    assert.equal(sseRes.status, 200);
    assert.ok(sseRes.headers.get('content-type').includes('text/event-stream'));
    const reader = sseRes.body.getReader();
    const { value } = await reader.read();
    const chunk = Buffer.from(value).toString('utf8');
    assert.ok(chunk.includes('event: snapshot') || chunk.includes('retry:'));
    ac.abort();

    const htmlRes = await fetch(`${info.url}/`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.ok(html.includes('Antigravity HUD'));

    const pulseRes = await fetch(`${info.url}/api/pulse`);
    assert.equal(pulseRes.status, 200);
    const pulse = await pulseRes.json();
    assert.equal(pulse.schemaVersion, 2);
    assert.equal(pulse.provider, 'antigravity');
  } finally {
    await srv.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('injector builds draggable SSE Shadow DOM HUD pill and cleans up legacy hosts', () => {
  const script = buildFloatingPillScript('http://127.0.0.1:3789');
  assert.doesNotThrow(() => new Function(script));
  assert.ok(script.includes('ag-hud-pill-host'));
  assert.ok(script.includes('ag-hub-pill-host'));
  assert.ok(script.includes('ag-good-ui-pill-host'));
  assert.ok(script.includes('attachShadow'));
  assert.ok(script.includes('pointerdown'));
  assert.ok(script.includes('EventSource'));
  assert.ok(script.includes('dBloat'));
  assert.ok(script.includes('http://127.0.0.1:3789'));
});

test('cache advisor computes TTL warmth and detects model switches', () => {
  const now = Date.now();
  const health = analyzeSessionCache(
    {
      contextPct: 70,
      cacheHitRate: 45,
      turns: [
        { timestampMs: now - 120_000, model: 'gemini-4-hydrogen-medium', contextTokens: 50000, cacheReadTokens: 40000 },
        { timestampMs: now - 260_000, model: 'gemini-4-neon-medium', contextTokens: 60000, cacheReadTokens: 5000 }
      ]
    },
    now
  );
  assert.equal(health.state, 'cooling');
  assert.equal(health.modelSwitches, 1);
  assert.equal(health.cacheDrops, 1);
  assert.ok(health.tips.some((t) => t.id === 'model_switch'));
  assert.ok(health.tips.some((t) => t.id === 'high_context'));
});

test('autostart creates new Antigravity HUD config and cleans up legacy antigravity-hub & antigravity-good-ui files (dryRun)', () => {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-hud-autostart-'));
  try {
    for (const platform of ['darwin', 'win32', 'linux']) {
      const legacyPaths = LEGACY_LABELS.map((lbl) => getAutostartConfigPath(platform, tmpHome, {}, lbl));
      for (const lp of legacyPaths) {
        fs.mkdirSync(path.dirname(lp), { recursive: true });
        fs.writeFileSync(lp, 'legacy', 'utf8');
      }

      const enabled = enableAutostart({ platform, homeDir: tmpHome, env: {}, dryRun: true, port: 3789 });
      assert.equal(enabled.enabled, true);
      assert.ok(fs.existsSync(enabled.configPath));
      for (const lp of legacyPaths) {
        assert.equal(fs.existsSync(lp), false);
      }
      assert.equal(getAutostartStatus({ platform, homeDir: tmpHome, env: {} }).enabled, true);

      const disabled = disableAutostart({ platform, homeDir: tmpHome, env: {}, dryRun: true });
      assert.equal(disabled.enabled, false);
      assert.equal(fs.existsSync(enabled.configPath), false);
    }
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});

test('launcher installs Antigravity HUD, cleans up legacy Hub/Good UI launchers, and uninstalls cleanly', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-hud-launcher-'));
  try {
    for (const platform of ['darwin', 'win32', 'linux']) {
      const appDir = path.join(tmpDir, platform);
      fs.mkdirSync(appDir, { recursive: true });
      if (platform === 'darwin') {
        fs.mkdirSync(path.join(appDir, 'Antigravity Hub.app'), { recursive: true });
        fs.mkdirSync(path.join(appDir, 'Antigravity Good UI.app'), { recursive: true });
      }
      const installed = installLauncher({
        platform,
        homeDir: tmpDir,
        appDir,
        port: 3789,
        cdpPort: 9223,
        clientPath: '/Applications/Antigravity.app'
      });
      assert.equal(installed.installed, true);
      assert.ok(fs.existsSync(installed.launcherPath));
      if (platform === 'darwin') {
        assert.equal(fs.existsSync(path.join(appDir, 'Antigravity Hub.app')), false);
        assert.equal(fs.existsSync(path.join(appDir, 'Antigravity Good UI.app')), false);
      }
      assert.equal(getLauncherStatus({ platform, homeDir: tmpDir, appDir }).installed, true);

      const removed = uninstallLauncher({ platform, homeDir: tmpDir, appDir });
      assert.equal(removed.installed, false);
      assert.equal(fs.existsSync(installed.launcherPath), false);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('cdp findAvailableCdpPort skips occupied ports and target filter ignores Chrome web tabs', async () => {
  const blocker = net.createServer();
  await new Promise((resolve) => blocker.listen(0, '127.0.0.1', resolve));
  const occupiedPort = blocker.address().port;

  const [installed] = getClientInstallCandidates();
  const appDir = installed.endsWith('.app') ? installed : path.dirname(installed);

  try {
    const picked = await findAvailableCdpPort(occupiedPort, [occupiedPort, occupiedPort + 1, occupiedPort + 2]);
    assert.notEqual(picked, occupiedPort);

    assert.equal(
      isAntigravityPageTarget({ type: 'page', title: 'Google', url: 'https://www.google.com/', webSocketDebuggerUrl: 'ws://127.0.0.1:9222/1' }),
      false
    );
    assert.equal(
      isAntigravityPageTarget({ type: 'page', title: 'Antigravity', url: `${pathToFileURL(appDir).href}/index.html`, webSocketDebuggerUrl: 'ws://127.0.0.1:9223/1' }),
      true
    );
    const isTarget = (url) => isAntigravityPageTarget({ type: 'page', title: 'Antigravity', url, webSocketDebuggerUrl: 'ws://127.0.0.1:9223/1' });
    for (const url of ['https://127.0.0.1:54321/', 'https://127.0.0.1:54321', 'vscode-file://vscode-app/workbench.html']) {
      assert.equal(isTarget(url), true, url);
    }
    for (const url of ['https://evil.example/index.html', 'https://127.0.0.1.evil.example/', 'https://127.0.0.1@evil.example/', 'https://localhost:80@evil.example/', 'blob:https://evil.example/1', 'http://localhost:3000/index.html', 'http://127.0.0.1:3789/', 'file:///Users/x/Downloads/antigravity.html', 'file:///Users/x/Downloads/Antigravity.app/index.html', 'file:///usr/bin/index.html', 'file:///x/index.html?antigravity/']) {
      assert.equal(isTarget(url), false, url);
    }
  } finally {
    await new Promise((resolve) => blocker.close(resolve));
  }
});

test('collector computes per-model avgTokPerSec and avgDurationSec from turn timestamps', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-hub-speed-'));
  try {
    const convDir = path.join(tmpDir, 'conv-speed', '.system_generated', 'logs');
    fs.mkdirSync(convDir, { recursive: true });
    const t0 = Date.now() - 10_000;
    const lines = [
      JSON.stringify({ step_index: 0, source: 'USER', created_at: new Date(t0).toISOString(), content: 'Speed test' }),
      JSON.stringify({
        step_index: 1,
        source: 'MODEL',
        created_at: new Date(t0 + 4000).toISOString(),
        model: 'gemini-4-neon-medium',
        input_tokens: 5000,
        cache_read_tokens: 15000,
        output_tokens: 400
      })
    ];
    fs.writeFileSync(path.join(convDir, 'transcript.jsonl'), lines.join('\n'), 'utf8');
    const snap = collectSnapshot({ brainDir: tmpDir, noCache: true });
    assert.equal(snap.models[0].avgDurationSec, 4);
    assert.equal(snap.models[0].avgTokPerSec, 100);
    assert.equal(snap.quota.weekly.turns, 1);
    assert.equal(snap.quota.fiveHour.turns, 1);
    assert.ok(snap.quota.weekly.budgetUsd > 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('cli-pulse bridge detects app, reads external provider snapshot, and writes pulse-snapshot.json', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-hud-pulse-'));
  try {
    const fakeApp = path.join(tmpDir, 'CLI Pulse.app');
    fs.mkdirSync(fakeApp, { recursive: true });
    const detected = detectCliPulse({ platform: 'darwin', homeDir: tmpDir, candidates: [fakeApp] });
    assert.equal(detected.installed, true);
    assert.equal(detected.appPath, fakeApp);

    const extPath = path.join(tmpDir, 'providers.json');
    fs.writeFileSync(
      extPath,
      JSON.stringify({
        updatedAt: '2026-12-11T00:00:00Z',
        providers: [{ id: 'claude', name: 'Claude', plan: 'Max', usedPct: 42, costTodayUsd: 3.5 }]
      }),
      'utf8'
    );
    const ext = readExternalProviderSnapshot({ snapshotPath: extPath });
    assert.equal(ext.available, true);
    assert.equal(ext.providers.length, 1);
    assert.equal(ext.providers[0].name, 'Claude');
    assert.equal(ext.providers[0].remainingPct, 58);

    const bridgePath = path.join(tmpDir, 'pulse-snapshot.json');
    const payload = buildPulseBridgePayload({ sessionCount: 2, activeSession: null, models: [], alerts: [] }, { port: 3789 });
    const res = writePulseBridgeFile(payload, { filePath: bridgePath, force: true });
    assert.equal(res.written, true);
    assert.ok(fs.existsSync(bridgePath));
    const parsed = JSON.parse(fs.readFileSync(bridgePath, 'utf8'));
    assert.equal(parsed.schemaVersion, 2);
    assert.equal(parsed.source, 'antigravity-hud');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Pulse Bridge v1 enforces Host/Origin security, 4-digit pairing, Bearer auth, and official quota switch advice', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-hud-bridge-'));
  const configPath = path.join(tmpDir, 'config.json');
  const bridgeStorePath = path.join(tmpDir, 'bridge.json');
  const officialQuotaPath = path.join(tmpDir, 'official-quota.json');
  const bridgeFilePath = path.join(tmpDir, 'pulse-snapshot.json');
  const convLogs = path.join(tmpDir, 'conv-1', '.system_generated', 'logs');
  fs.mkdirSync(convLogs, { recursive: true });
  fs.writeFileSync(
    path.join(convLogs, 'transcript.jsonl'),
    [
      JSON.stringify({ step_index: 0, source: 'USER_EXPLICIT', created_at: new Date().toISOString(), content: '<USER_REQUEST>\nSecret prompt title\n</USER_REQUEST>' }),
      JSON.stringify({ step_index: 1, source: 'MODEL', created_at: new Date().toISOString(), model: 'claude-sonnet-4-6', input_tokens: 20000, cache_read_tokens: 5000, output_tokens: 400 })
    ].join('\n'),
    'utf8'
  );

  const srv = createDashboardServer({
    port: 0,
    brainDir: tmpDir,
    configPath,
    bridgeStorePath,
    officialQuotaPath,
    bridgeFilePath
  });
  const info = await srv.start();

  try {
    // 1. hello works on loopback without Origin
    const helloOk = await fetch(`${info.url}/api/bridge/hello`);
    assert.equal(helloOk.status, 200);
    assert.equal(helloOk.headers.get('access-control-allow-origin'), null);
    const hello = await helloOk.json();
    assert.equal(hello.product, 'antigravity-hud');
    assert.equal(hello.bridgeVersion, 1);

    // 2. Origin header is strictly rejected with 403
    const evilOrigin = await fetch(`${info.url}/api/bridge/hello`, { headers: { Origin: 'https://evil.com' } });
    assert.equal(evilOrigin.status, 403);

    // 3. quota push without token returns 401
    const unauthQuota = await fetch(`${info.url}/api/bridge/quota`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pools: [] })
    });
    assert.equal(unauthQuota.status, 401);

    // 4. 4-digit pairing flow
    const pairReq = await fetch(`${info.url}/api/bridge/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client: 'cli-pulse', clientName: 'CLI Pulse', nonce: 'n123', scopes: ['read:telemetry', 'write:quota'] })
    });
    assert.equal(pairReq.status, 202);
    const pending = await pairReq.json();
    assert.match(pending.code, /^\d{4}$/);

    // Approve via HUD UI decision endpoint
    const approveRes = await fetch(`${info.url}/api/ui/bridge/pair/${pending.requestId}/decision`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ decision: 'approve' })
    });
    assert.equal(approveRes.status, 200);

    // Poll returns one-time Bearer token
    const pollRes = await fetch(`${info.url}/api/bridge/pair/${pending.requestId}?nonce=n123`);
    assert.equal(pollRes.status, 200);
    const pollData = await pollRes.json();
    assert.equal(pollData.status, 'approved');
    assert.ok(pollData.token && pollData.token.startsWith('aghud_'));

    // Second poll must NOT leak the token again
    const pollAgain = await (await fetch(`${info.url}/api/bridge/pair/${pending.requestId}?nonce=n123`)).json();
    assert.equal(pollAgain.token, null);

    // 5. Push official quota with Bearer token -> triggers cross-pool advice
    const resetFuture = new Date(Date.now() + 2 * 3600 * 1000).toISOString();
    const quotaPush = await fetch(`${info.url}/api/bridge/quota`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${pollData.token}` },
      body: JSON.stringify({
        provider: 'antigravity',
        plan: 'Google AI Pro',
        pools: [
          { id: 'claude-gpt', label: 'Claude & GPT', fiveHour: { usedPct: 78, resetAt: resetFuture }, weekly: { usedPct: 35 } },
          { id: 'gemini', label: 'Gemini', fiveHour: { usedPct: 20, resetAt: resetFuture }, weekly: { usedPct: 12 } }
        ]
      })
    });
    assert.equal(quotaPush.status, 200);

    // 6. Snapshot shows official source & cross-pool switch advice
    const snap = await (await fetch(`${info.url}/api/snapshot`)).json();
    assert.equal(snap.quota.source, 'official');
    assert.equal(snap.quota.official.plan, 'Google AI Pro');
    assert.equal(snap.quota.official.advice.recommendedPoolId, 'gemini');

    // 7. Privacy-minimized telemetry omits raw title and conversationId
    const telem = await (await fetch(`${info.url}/api/bridge/telemetry`, {
      headers: { Authorization: `Bearer ${pollData.token}` }
    })).json();
    assert.equal(telem.schemaVersion, 2);
    assert.equal(telem.activeSession.title, undefined);
    assert.equal(telem.activeSession.conversationId, undefined);
    assert.ok(telem.activeSession.conversationHash);
  } finally {
    await srv.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// fetch() won't send a chosen Host or a bare "//" path, so these go through http.
function rawRequest(port, { body, ...opts }) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, ...opts }, (res) => {
      let text = '';
      const done = () => resolve({ status: res.statusCode, cors: res.headers['access-control-allow-origin'], text });
      res.on('data', (chunk) => {
        text += chunk;
        if (String(res.headers['content-type']).includes('event-stream')) {
          done();
          req.destroy();
        }
      });
      res.on('end', done);
    });
    req.setTimeout(3000, () => req.destroy(new Error(`no answer: ${opts.path}`)));
    req.on('error', reject);
    req.end(body);
  });
}

async function withHud(run) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-hud-access-'));
  const srv = createDashboardServer({
    port: 0,
    brainDir: tmpDir,
    configPath: path.join(tmpDir, 'config.json'),
    bridgeStorePath: path.join(tmpDir, 'bridge.json'),
    officialQuotaPath: path.join(tmpDir, 'official-quota.json'),
    bridgeFilePath: path.join(tmpDir, 'pulse-snapshot.json')
  });
  const info = await srv.start();
  try {
    await run(info);
  } finally {
    await srv.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

const READS = ['/api/health', '/api/snapshot', '/api/pulse', '/api/stream', '/api/sessions', '/api/export', '/api/export?format=json', '/api/config', '/api/session/x'];

test('other web pages can neither read the HUD nor act on it', async () => {
  await withHud(async ({ port }) => {
    const pending = JSON.parse((await rawRequest(port, { path: '/api/bridge/pair', method: 'POST', body: '{"client":"cli-pulse"}' })).text);
    const writes = [
      ['/api/config', '{"lang":"en"}'],
      [`/api/ui/bridge/pair/${pending.requestId}/decision`, '{"decision":"approve"}'],
      ['/api/ui/bridge/clients/x/revoke', '']
    ];
    const strangers = [
      { Origin: 'https://evil.example' },
      { Origin: 'null' },
      { Origin: 'http://127.0.0.1:8000' },
      { 'Sec-Fetch-Site': 'cross-site' },
      { 'Sec-Fetch-Site': 'same-site' },
      { Host: `evil.example:${port}` },
      { Host: `evil.example:${port}`, Origin: `http://evil.example:${port}` }
    ];
    for (const headers of strangers) {
      for (const p of READS) {
        const res = await rawRequest(port, { path: p, headers });
        assert.deepEqual([res.status, res.cors], [403, undefined], `GET ${p} ${JSON.stringify(headers)}`);
      }
      for (const [p, body] of writes) {
        const res = await rawRequest(port, { path: p, method: 'POST', headers, body });
        assert.deepEqual([res.status, res.cors], [403, undefined], `POST ${p} ${JSON.stringify(headers)}`);
        assert.equal((await rawRequest(port, { path: p, method: 'OPTIONS', headers })).status, 403);
      }
    }
    const bridgePreflight = await rawRequest(port, { path: '/api/bridge/pair', method: 'OPTIONS', headers: { Origin: `http://127.0.0.1:${port}` } });
    assert.deepEqual([bridgePreflight.status, bridgePreflight.cors], [403, undefined]);

    const wrongKey = await rawRequest(port, { path: '/api/snapshot?key=wrong', headers: { Origin: 'https://evil.example' } });
    assert.equal(wrongKey.status, 403);

    const snap = JSON.parse((await rawRequest(port, { path: '/api/snapshot' })).text);
    assert.equal(snap.bridge.pendingPairing.code, pending.code, 'nobody but the user may decide');
    assert.equal(snap.bridge.pairedCount, 0);
  });
});

test('the pill, the HUD\'s own pages and local tools keep working', async () => {
  await withHud(async ({ port, url, pillKey }) => {
    for (const origin of ['https://127.0.0.1:54321', 'vscode-file://vscode-app', 'null']) {
      const headers = { Origin: origin };
      for (const p of ['/api/snapshot', '/api/stream']) {
        const res = await rawRequest(port, { path: `${p}?key=${pillKey}`, headers });
        assert.deepEqual([res.status, res.cors], [200, origin], `${p} ${origin}`);
      }
      const preflight = await rawRequest(port, { path: `/api/config?key=${pillKey}`, method: 'OPTIONS', headers });
      assert.deepEqual([preflight.status, preflight.cors], [204, origin]);
      const saved = await rawRequest(port, { path: `/api/config?key=${pillKey}`, method: 'POST', headers, body: '{"lang":"en"}' });
      assert.deepEqual([saved.status, saved.cors], [200, origin]);
    }
    assert.equal((await rawRequest(port, { path: '/api/config', method: 'POST', headers: { Origin: url }, body: '{"lang":"zh"}' })).status, 200);
    for (const p of READS.filter((r) => r !== '/api/session/x')) {
      assert.equal((await rawRequest(port, { path: p })).status, 200, p);
    }
    for (const site of ['same-origin', 'none']) {
      assert.equal((await rawRequest(port, { path: '/api/snapshot', headers: { 'Sec-Fetch-Site': site } })).status, 200);
    }
    assert.equal((await rawRequest(port, { path: '/', headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 200, 'a link to the Web UI');
    assert.equal((await fetch(`${url}/`)).headers.get('x-frame-options'), 'DENY');
    const all = JSON.stringify([(await rawRequest(port, { path: '/api/snapshot' })).text, (await rawRequest(port, { path: '/app.js' })).text]);
    assert.ok(!all.includes(pillKey), 'the key is only in the pill');
  });
});

test('a URL that cannot be parsed does not end the HUD', async () => {
  await withHud(async ({ port }) => {
    for (const p of ['//', '/api/session/%', '/api/ui/bridge/clients/%/revoke']) {
      const method = p.endsWith('/revoke') ? 'POST' : 'GET';
      assert.equal((await rawRequest(port, { path: p, method })).status, 400, p);
    }
    assert.equal((await rawRequest(port, { path: '/api/health' })).status, 200);
  });
});

test('a removed app loses its access', async () => {
  await withHud(async ({ port }) => {
    const call = async (p, opts = {}) => JSON.parse((await rawRequest(port, { path: p, ...opts })).text);
    const pending = await call('/api/bridge/pair', { method: 'POST', body: '{"client":"cli-pulse","clientName":"CLI Pulse","nonce":"n"}' });
    await call(`/api/ui/bridge/pair/${pending.requestId}/decision`, { method: 'POST', body: '{"decision":"approve"}' });
    const { token } = await call(`${pending.pollUrl}?nonce=n`);
    const telemetry = async () => (await rawRequest(port, { path: '/api/bridge/telemetry', headers: { Authorization: `Bearer ${token}` } })).status;
    assert.equal(await telemetry(), 200);

    const [client] = (await call('/api/snapshot')).bridge.clients;
    assert.equal(client.clientName, 'CLI Pulse');
    assert.equal(client.tokenHash, undefined);
    const revoke = { path: `/api/ui/bridge/clients/${client.clientId}/revoke`, method: 'POST' };
    assert.equal((await rawRequest(port, revoke)).status, 200);
    assert.equal(await telemetry(), 401);
    assert.equal((await rawRequest(port, revoke)).status, 404);
  });
});

test('privacy-safe telemetry keeps the title and the conversation ID out of alerts', () => {
  for (const [contextPct, conversationId] of [[78, 'conv-secret-1'], [92, 'conv-secret-1'], [92, 'context']]) {
    const active = {
      conversationId, title: 'Secret title', contextPct, latestContextTokens: 50000,
      cacheHealth: { state: 'cooling', ttlRemainingSec: 30 }
    };
    const snapshot = { activeSession: active, summary: { today: { costUsd: 9 } } };
    const config = { alerts: { contextWarnPct: 75, dailyBudgetUsd: 5 } };
    snapshot.alerts = evaluateAlerts(snapshot, config);

    const safe = buildPulseBridgePayload(snapshot, config, { privacySafe: true });
    assert.equal(safe.alerts.length, 3);
    assert.ok(!/secret/i.test(JSON.stringify(safe)), JSON.stringify(safe.alerts));
    assert.ok(!safe.alerts.some((a) => a.id.endsWith(conversationId)), JSON.stringify(safe.alerts));
    assert.deepEqual([safe.alerts[0].id, safe.alerts[2].id], ['daily_budget', `cache_cooling_${safe.activeSession.conversationHash}`]);
    assert.ok(safe.alerts[1].message.includes(`${contextPct}%`));
    assert.ok(buildPulseBridgePayload(snapshot, config).alerts[1].message.includes('Secret title'));
  }
});

test('the pill names its HUD without its key, and sends the key with every call', () => {
  const script = buildFloatingPillScript('http://127.0.0.1:3789', 'key-a');
  assert.ok(script.includes(pillId('key-a')));
  assert.notEqual(pillId('key-a'), pillId('key-b'));
  assert.ok(!pillId('key-a').includes('key'));
  // Every call the pill makes goes through api(), which adds the key.
  assert.deepEqual(script.match(/(fetch|EventSource)\((?!api\()/g), null);
});

test('the pill is not put into a window that has gone to another page', async () => {
  const realWebSocket = globalThis.WebSocket;
  let location;
  globalThis.WebSocket = class extends EventTarget {
    constructor() {
      super();
      setImmediate(() => this.dispatchEvent(new Event('open')));
    }
    send(raw) {
      const value = vm.runInNewContext(JSON.parse(raw).params.expression, { location });
      this.dispatchEvent(Object.assign(new Event('message'), { data: JSON.stringify({ id: 1, result: { result: { value } } }) }));
    }
    close() {}
  };
  try {
    const target = { url: 'https://127.0.0.1:54321/', webSocketDebuggerUrl: 'ws://127.0.0.1:9223/1' };
    const script = "(() => { location.key = 'secret'; return 'injected'; })();";
    location = { href: target.url };
    assert.equal(await injectPill(target, script), 'injected');
    location = { href: 'https://evil.example/' };
    await assert.rejects(injectPill(target, script), /another page/);
    assert.equal(location.key, undefined);
  } finally {
    globalThis.WebSocket = realWebSocket;
  }
});
