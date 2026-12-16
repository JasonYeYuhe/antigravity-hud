'use strict';

const crypto = require('crypto');
const { discoverCdpTargets, evaluateInTarget } = require('./cdp');

/**
 * Build a self-contained Shadow DOM floating HUD Pill + expandable In-App Drawer
 * injected into Antigravity via CDP. Zero disk/ASAR writes — safe for macOS code signing.
 * Features: draggable with position persistence, double-click collapse, SSE live updates,
 * cache TTL advisor, tool bloat attribution, subagent rollup badge, and threshold alerts.
 */
/** Tells one HUD's pill from another's without giving away its key. */
function pillId(pillKey) {
  return crypto.createHash('sha256').update(String(pillKey)).digest('hex').slice(0, 12);
}

function buildFloatingPillScript(apiBaseUrl, pillKey = '') {
  const safeUrl = JSON.stringify(apiBaseUrl);
  return `(() => {
    const HOST_ID = 'ag-hud-pill-host';
    const LEGACY_IDS = ['ag-hub-pill-host', 'ag-good-ui-pill-host'];
    const POS_KEY = 'ag_hud_pill_pos_v1';
    const LEGACY_POS_KEY = 'ag_hub_pill_pos_v1';
    const MIN_KEY = 'ag_hud_pill_min_v1';
    const LEGACY_MIN_KEY = 'ag_hub_pill_min_v1';
    const LANG_KEY = 'ag_hud_lang';
    const LEGACY_LANG_KEY = 'ag_hub_lang';

    if (typeof window.__agHudCleanup === 'function') {
      try { window.__agHudCleanup(); } catch {}
    }
    if (typeof window.__agHubCleanup === 'function') {
      try { window.__agHubCleanup(); } catch {}
    }
    const existing = document.getElementById(HOST_ID);
    if (existing) existing.remove();
    for (const legacyId of LEGACY_IDS) {
      const legacy = document.getElementById(legacyId);
      if (legacy) legacy.remove();
    }

    const host = document.createElement('div');
    host.id = HOST_ID;
    host.dataset.hud = ${JSON.stringify(pillId(pillKey))};
    host.style.cssText = 'position:fixed;right:20px;bottom:112px;z-index:2147483647;font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text",Inter,sans-serif;';
    const shadow = host.attachShadow({ mode: 'open' });

    shadow.innerHTML = \`
      <style>
        * { box-sizing: border-box; }
        .wrap { display:flex; flex-direction:column; align-items:flex-end; gap:10px; }
        .drawer {
          display:none; position:fixed; z-index:2147483647;
          width:min(384px, calc(100vw - 24px)); max-height:min(76vh, calc(100vh - 80px)); overflow-y:auto;
          background:rgba(18,20,26,0.95); backdrop-filter:blur(18px); -webkit-backdrop-filter:blur(18px);
          border:1px solid rgba(255,255,255,0.12); border-radius:14px;
          color:#f4f4f5; padding:14px 16px; box-shadow:0 18px 44px rgba(0,0,0,0.52);
          font-size:12px; line-height:1.45;
        }
        .drawer.open { display:block; }
        .d-head { display:flex; align-items:center; justify-content:space-between; margin-bottom:8px; }
        .d-title { font-weight:600; font-size:13px; display:flex; align-items:center; gap:6px; }
        .d-badge { font-size:10px; padding:1px 6px; border-radius:999px; background:rgba(56,189,248,0.16); color:#38bdf8; font-weight:600; }
        .d-actions { display:flex; gap:6px; }
        .icon-btn {
          border:1px solid rgba(255,255,255,0.12); background:rgba(255,255,255,0.06);
          color:#e4e4e7; border-radius:6px; padding:3px 8px; font-size:11px; cursor:pointer;
        }
        .icon-btn:hover { border-color:#38bdf8; color:#fff; }
        .sec { margin-top:10px; padding-top:10px; border-top:1px solid rgba(255,255,255,0.08); }
        .sec-title { font-size:10px; text-transform:uppercase; letter-spacing:0.06em; color:rgba(244,244,245,0.5); margin-bottom:5px; }
        .bar-wrap { height:7px; border-radius:999px; background:rgba(255,255,255,0.08); overflow:hidden; margin:6px 0; }
        .bar { height:100%; border-radius:999px; background:#10b981; transition:width .25s ease; }
        .bar.warn { background:#f59e0b; }
        .bar.crit { background:#ef4444; }
        .kv-grid { display:grid; grid-template-columns:repeat(3,1fr); gap:8px; margin-top:8px; }
        .kv { background:rgba(255,255,255,0.04); border-radius:8px; padding:7px 8px; }
        .kv-label { font-size:10px; color:rgba(244,244,245,0.58); }
        .kv-val { font-size:13px; font-weight:600; font-variant-numeric:tabular-nums; margin-top:2px; }
        .row { display:flex; justify-content:space-between; gap:8px; padding:3px 0; font-variant-numeric:tabular-nums; }
        .muted { color:rgba(244,244,245,0.62); font-variant-numeric:tabular-nums; }
        .cache-bar {
          display:flex; align-items:center; justify-content:space-between;
          background:rgba(56,189,248,0.08); border:1px solid rgba(56,189,248,0.18);
          border-radius:8px; padding:6px 9px; margin-top:8px; font-size:11px;
        }
        .cache-bar.cooling { background:rgba(245,158,11,0.12); border-color:rgba(245,158,11,0.3); }
        .cache-bar.cold { background:rgba(255,255,255,0.04); border-color:rgba(255,255,255,0.08); }
        .alert-item {
          margin-top:6px; font-size:11px; padding:6px 8px; border-radius:7px;
          background:rgba(245,158,11,0.14); border:1px solid rgba(245,158,11,0.32); color:#fde68a;
        }
        .alert-item.crit { background:rgba(239,68,68,0.16); border-color:rgba(239,68,68,0.38); color:#fecaca; }
        .tip { margin-top:6px; font-size:11px; color:rgba(244,244,245,0.78); background:rgba(255,255,255,0.04); padding:6px 8px; border-radius:6px; }
        .rollup-pill {
          display:inline-block; margin-top:5px; font-size:10px; padding:2px 7px; border-radius:999px;
          background:rgba(168,85,247,0.16); border:1px solid rgba(168,85,247,0.3); color:#d8b4fe;
        }
        .src-tag {
          font-size:10px; padding:1px 6px; border-radius:999px; font-weight:600;
          background:rgba(255,255,255,0.08); color:rgba(244,244,245,0.72);
        }
        .src-tag.official { background:rgba(16,185,129,0.16); color:#34d399; border:1px solid rgba(16,185,129,0.32); }
        .pair-card {
          margin:8px 0; padding:9px 10px; border-radius:9px;
          background:rgba(56,189,248,0.12); border:1px solid rgba(56,189,248,0.38);
          color:#e0f2fe; font-size:11px;
        }
        .pair-code { font-family:ui-monospace,SFMono-Regular,Menlo,monospace; font-size:14px; font-weight:700; letter-spacing:0.14em; color:#38bdf8; }
        .pair-btns { display:flex; gap:6px; margin-top:7px; }
        .pair-allow { background:#10b981; border-color:#10b981; color:#042f2e; font-weight:600; }
        .pair-allow:hover { background:#34d399; color:#042f2e; }
        .pill {
          display:flex;align-items:center;gap:8px;padding:7px 12px;border-radius:999px;
          background:rgba(20,22,28,0.92);backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px);
          border:1px solid rgba(255,255,255,0.14);color:#f4f4f5;font-size:12px;font-weight:500;
          box-shadow:0 8px 24px rgba(0,0,0,0.38);cursor:grab;user-select:none;transition:border-color .15s ease;
        }
        .pill:active { cursor:grabbing; }
        .pill:hover { border-color: rgba(56,189,248,0.55); }
        .pill.alert-ring { border-color: rgba(245,158,11,0.75); box-shadow:0 0 0 2px rgba(245,158,11,0.2), 0 8px 24px rgba(0,0,0,0.4); }
        .pill.minimized { padding:6px 9px; gap:5px; }
        .pill.minimized .hide-min { display:none; }
        .dot { width:8px;height:8px;border-radius:50%;background:#10b981;box-shadow:0 0 8px #10b981;flex-shrink:0; }
        .dot.warn { background:#f59e0b;box-shadow:0 0 8px #f59e0b; }
        .dot.crit { background:#ef4444;box-shadow:0 0 8px #ef4444; }
      </style>
      <div class="wrap">
        <div class="drawer" id="drawer">
          <div class="d-head">
            <div class="d-title">Antigravity HUD <span class="d-badge" id="dMode">SSE</span></div>
            <div class="d-actions">
              <button class="icon-btn" id="langToggle" type="button" title="Switch language">EN / 中文</button>
              <button class="icon-btn" id="openFull" type="button">Full HUD ↗</button>
              <button class="icon-btn" id="minBtn" type="button" title="Collapse pill">−</button>
              <button class="icon-btn" id="closeDrawer" type="button">×</button>
            </div>
          </div>
          <div id="sessionName" class="muted">Loading...</div>
          <div id="dPairPrompt"></div>
          <div id="dRollup"></div>
          <div id="dAlerts"></div>
          <div class="bar-wrap"><div class="bar" id="dBar" style="width:0%"></div></div>
          <div class="row"><span id="dCtxText">0 / 0</span><span id="dCtxPct">0.0%</span></div>
          <div class="row muted" id="dBurnRow" style="display:none;font-size:11px"><span id="dBurnRate"></span><span id="dTurnsLeft"></span></div>
          <div class="sec" id="dQuotaSec">
            <div class="row" style="align-items:center;margin-bottom:4px">
              <span class="sec-title" id="lblFiveHour" style="margin:0">5H Quota</span>
              <span style="display:flex;align-items:center;gap:6px">
                <span class="src-tag" id="dQuotaSource" title="">≈ Est.</span>
                <span id="dFiveHourPct">0%</span>
              </span>
            </div>
            <div class="bar-wrap"><div class="bar" id="dFiveHourBar" style="width:0%"></div></div>
            <div class="row muted"><span id="dFiveHourText">$0.00 / $10</span><span id="dFiveHourReset">—</span></div>
            <div class="row" style="margin-top:8px"><span class="sec-title" id="lblWeekly" style="margin:0">Weekly Quota (7D)</span><span id="dWeeklyPct">0%</span></div>
            <div class="bar-wrap"><div class="bar" id="dWeeklyBar" style="width:0%"></div></div>
            <div class="row muted"><span id="dWeeklyText">$0.00 / $50</span><span id="dWeeklyReset">—</span></div>
            <div id="dOfficialAdvice"></div>
          </div>
          <div class="cache-bar" id="dCacheBar">
            <span id="dCacheState">Cache --</span>
            <span id="dCacheHit">Hit --%</span>
          </div>
          <div id="dTips"></div>
          <div class="kv-grid">
            <div class="kv"><div class="kv-label" id="lblToday">Today</div><div class="kv-val" id="dToday">$0.00</div></div>
            <div class="kv"><div class="kv-label" id="lblMonth">Month</div><div class="kv-val" id="dMonth">$0.00</div></div>
            <div class="kv"><div class="kv-label" id="lblSaved">Saved</div><div class="kv-val" id="dSaved">$0.00</div></div>
          </div>
          <div class="sec" id="dBloatSec" style="display:none">
            <div class="sec-title" id="lblBloat">Context Bloat / Top Tools</div>
            <div id="dBloat"></div>
          </div>
          <div class="sec">
            <div class="sec-title" id="lblModels">Models</div>
            <div id="dModels"></div>
          </div>
          <div class="sec" id="dPulseSec">
            <div class="row" style="align-items:center">
              <span class="sec-title" id="lblPulse" style="margin:0">CLI Pulse</span>
              <button class="icon-btn" id="openCliPulse" type="button">CLI Pulse ↗</button>
            </div>
            <div id="dPulseProviders" style="margin-top:4px"></div>
          </div>
        </div>
        <div class="pill" id="pill" title="Click: toggle HUD · Drag: move · Double-click: collapse">
          <span class="dot" id="dot"></span>
          <span id="pct">--%</span>
          <span class="muted hide-min" id="cost">$0.00</span>
        </div>
      </div>
    \`;

    document.documentElement.appendChild(host);

    const apiBase = ${safeUrl};
    const api = (path) => apiBase + path + '?key=' + ${JSON.stringify(pillKey)};
    const pill = shadow.getElementById('pill');
    const drawer = shadow.getElementById('drawer');
    const dot = shadow.getElementById('dot');
    const pctEl = shadow.getElementById('pct');
    const costEl = shadow.getElementById('cost');
    const modeEl = shadow.getElementById('dMode');
    const langBtn = shadow.getElementById('langToggle');
    // Reading localStorage throws where the page has none.
    const stored = (key, legacyKey) => {
      try { return localStorage.getItem(key) || localStorage.getItem(legacyKey); } catch { return null; }
    };
    let lang = stored(LANG_KEY, LEGACY_LANG_KEY) || 'en';
    let lastData = null;
    let lastDataAtMs = Date.now();
    let lastHref = window.location.href;
    let langOverrideUntil = 0;
    let tickTimer = null;
    let pollTimer = null;
    let es = null;

    function getActiveTabConversationId() {
      try {
        const focused = new URLSearchParams(window.location.search).get('focused');
        if (focused) return focused;
      } catch {}
      const m = String(window.location.pathname || '').match(new RegExp('/c/([0-9a-f-]{36})', 'i'));
      return m ? m[1] : null;
    }

    function pickDisplayedSession(data) {
      if (!data) return null;
      const tabId = getActiveTabConversationId();
      if (tabId && Array.isArray(data.sessions)) {
        const matched = data.sessions.find((s) => s.conversationId && s.conversationId.toLowerCase() === tabId.toLowerCase());
        if (matched) return matched;
      }
      return data.activeSession || null;
    }

    function applyLangLabels() {
      const isZh = lang === 'zh';
      langBtn.textContent = isZh ? 'EN' : '中文';
      shadow.getElementById('openFull').textContent = isZh ? '完整看板 ↗' : 'Full HUD ↗';
      shadow.getElementById('lblToday').textContent = isZh ? '今日' : 'Today';
      shadow.getElementById('lblMonth').textContent = isZh ? '本月' : 'Month';
      shadow.getElementById('lblSaved').textContent = isZh ? '缓存省下' : 'Saved';
      shadow.getElementById('lblBloat').textContent = isZh ? '上下文膨胀 / 耗时工具' : 'Context Bloat / Top Tools';
      shadow.getElementById('lblModels').textContent = isZh ? '按模型统计' : 'Models';
      shadow.getElementById('lblFiveHour').textContent = isZh ? '5 小时额度 (5H)' : '5-Hour Quota (5H)';
      shadow.getElementById('lblWeekly').textContent = isZh ? '每周额度 (7D)' : 'Weekly Quota (7D)';
      shadow.getElementById('lblPulse').textContent = isZh ? 'CLI Pulse 联动' : 'CLI Pulse Bridge';
    }

    langBtn.addEventListener('click', () => {
      lang = lang === 'zh' ? 'en' : 'zh';
      langOverrideUntil = Date.now() + 2500;
      try { localStorage.setItem(LANG_KEY, lang); } catch {}
      if (lastData && lastData.config) {
        lastData.config.lang = lang;
      }
      applyLangLabels();
      if (lastData) applySnapshot(lastData);
      fetch(api('/api/config'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ lang })
      }).catch(() => {});
    });
    applyLangLabels();

    function clampPos(left, top) {
      const rect = pill.getBoundingClientRect();
      const w = Math.max(rect.width || 120, 60);
      const h = Math.max(rect.height || 36, 32);
      const maxL = Math.max(8, window.innerWidth - w - 8);
      const maxT = Math.max(8, window.innerHeight - h - 8);
      return {
        left: Math.min(maxL, Math.max(8, left)),
        top: Math.min(maxT, Math.max(8, top))
      };
    }

    function positionDrawer() {
      if (!drawer.classList.contains('open')) return;
      const pRect = pill.getBoundingClientRect();
      const dRect = drawer.getBoundingClientRect();
      const dW = dRect.width || Math.min(384, window.innerWidth - 24);
      const dH = dRect.height || 360;
      const pad = 12;
      const gap = 10;

      // Prefer right-aligned with pill when on right half, left-aligned when on left half, then clamp
      let left = (pRect.left + pRect.width / 2) > (window.innerWidth / 2)
        ? (pRect.right - dW)
        : pRect.left;
      left = Math.min(window.innerWidth - dW - pad, Math.max(pad, left));

      // Prefer opening above pill if there is room (or more room above than below), then clamp
      const spaceAbove = pRect.top - gap - pad;
      const spaceBelow = window.innerHeight - pRect.bottom - gap - pad;
      let top = (spaceAbove >= dH || spaceAbove >= spaceBelow)
        ? (pRect.top - dH - gap)
        : (pRect.bottom + gap);
      top = Math.min(window.innerHeight - dH - pad, Math.max(pad, top));

      drawer.style.left = Math.round(left) + 'px';
      drawer.style.top = Math.round(top) + 'px';
    }

    function applySavedPos() {
      try {
        const raw = localStorage.getItem(POS_KEY) || localStorage.getItem(LEGACY_POS_KEY);
        if (!raw) return;
        const pos = JSON.parse(raw);
        if (typeof pos.left === 'number' && typeof pos.top === 'number') {
          const clamped = clampPos(pos.left, pos.top);
          host.style.right = 'auto';
          host.style.bottom = 'auto';
          host.style.left = clamped.left + 'px';
          host.style.top = clamped.top + 'px';
        }
      } catch {}
      positionDrawer();
    }

    if (stored(MIN_KEY, LEGACY_MIN_KEY) === '1') {
      pill.classList.add('minimized');
    }
    applySavedPos();

    const onResize = () => applySavedPos();
    const onKeyDown = (e) => {
      if (e.key === 'Escape' && drawer.classList.contains('open')) {
        drawer.classList.remove('open');
      }
    };
    const onDocPointerDown = (e) => {
      if (!drawer.classList.contains('open')) return;
      const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
      if (!path.includes(host)) {
        drawer.classList.remove('open');
      }
    };
    window.addEventListener('resize', onResize);
    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('pointerdown', onDocPointerDown, true);
    window.__agHudCleanup = () => {
      if (tickTimer) clearInterval(tickTimer);
      if (pollTimer) clearInterval(pollTimer);
      if (es) es.close();
      window.removeEventListener('resize', onResize);
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('pointerdown', onDocPointerDown, true);
    };

    // Drag-to-move with click distinction
    let dragging = false;
    let moved = false;
    let startX = 0;
    let startY = 0;
    let originLeft = 0;
    let originTop = 0;

    pill.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      dragging = true;
      moved = false;
      startX = e.clientX;
      startY = e.clientY;
      const rect = host.getBoundingClientRect();
      originLeft = rect.left;
      originTop = rect.top;
      pill.setPointerCapture(e.pointerId);
    });

    pill.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      if (!moved && Math.hypot(dx, dy) > 5) {
        moved = true;
      }
      if (moved) {
        const next = clampPos(originLeft + dx, originTop + dy);
        host.style.right = 'auto';
        host.style.bottom = 'auto';
        host.style.left = next.left + 'px';
        host.style.top = next.top + 'px';
        positionDrawer();
      }
    });

    pill.addEventListener('pointerup', (e) => {
      if (!dragging) return;
      dragging = false;
      try { pill.releasePointerCapture(e.pointerId); } catch {}
      if (moved) {
        const rect = pill.getBoundingClientRect();
        try {
          localStorage.setItem(POS_KEY, JSON.stringify({ left: Math.round(rect.left), top: Math.round(rect.top) }));
        } catch {}
        positionDrawer();
      } else {
        drawer.classList.toggle('open');
        if (drawer.classList.contains('open')) {
          requestAnimationFrame(positionDrawer);
        }
      }
    });

    pill.addEventListener('dblclick', (e) => {
      e.stopPropagation();
      const isMin = pill.classList.toggle('minimized');
      if (isMin) drawer.classList.remove('open');
      try { localStorage.setItem(MIN_KEY, isMin ? '1' : '0'); } catch {}
    });

    shadow.getElementById('minBtn').addEventListener('click', () => {
      pill.classList.add('minimized');
      drawer.classList.remove('open');
      try { localStorage.setItem(MIN_KEY, '1'); } catch {}
    });
    shadow.getElementById('closeDrawer').addEventListener('click', () => {
      drawer.classList.remove('open');
    });
    shadow.getElementById('openFull').addEventListener('click', () => {
      window.open(apiBase, '_blank', 'noopener');
    });
    shadow.getElementById('openCliPulse').addEventListener('click', () => {
      fetch(api('/api/integrations/cli-pulse/open'), { method: 'POST' }).catch(() => {
        window.open('https://github.com/cli-pulse/cli-pulse', '_blank', 'noopener');
      });
    });

    function fmtNum(n) {
      const v = Number(n) || 0;
      if (v >= 1e6) return (v / 1e6).toFixed(2) + 'M';
      if (v >= 1e3) return (v / 1e3).toFixed(1) + 'K';
      return String(v);
    }

    function fmtModel(name) {
      if (!name || name === 'legacy-unrecorded' || name === 'unknown') {
        return lang === 'zh' ? '旧版未记录模型' : 'Legacy (unrecorded)';
      }
      return name;
    }

    function fmtTtl(sec) {
      const s = Math.max(0, Number(sec) || 0);
      const m = Math.floor(s / 60);
      const r = s % 60;
      return m > 0 ? m + 'm ' + String(r).padStart(2, '0') + 's' : r + 's';
    }

    function fmtReset(sec, isoAt, isZh) {
      if (sec === null || sec === undefined || sec <= 0 || !isoAt) return isZh ? '窗口空闲' : 'Idle';
      const dt = new Date(isoAt);
      const hh = String(dt.getHours()).padStart(2, '0');
      const mm = String(dt.getMinutes()).padStart(2, '0');
      const timeStr = hh + ':' + mm;
      const d = Math.floor(sec / 86400);
      const h = Math.floor((sec % 86400) / 3600);
      const m = Math.floor((sec % 3600) / 60);
      if (d > 0) {
        const mon = dt.getMonth() + 1;
        const day = dt.getDate();
        const dateStr = isZh ? (mon + '/' + day + ' ' + timeStr) : (dt.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) + ' ' + timeStr);
        return (isZh ? '重置 ' : 'Resets ') + dateStr + ' (' + d + 'd ' + h + 'h)';
      }
      if (h > 0) return (isZh ? '重置 ' : 'Resets ') + timeStr + ' (' + h + 'h ' + m + 'm)';
      return (isZh ? '重置 ' : 'Resets ') + timeStr + ' (' + Math.max(1, m) + 'm)';
    }

    function esc(s) {
      return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    }

    function applySnapshot(data, isTick = false) {
      if (!isTick) {
        lastData = data;
        lastDataAtMs = Date.now();
      }
      if (
        Date.now() >= langOverrideUntil &&
        data &&
        data.config &&
        (data.config.lang === 'en' || data.config.lang === 'zh') &&
        data.config.lang !== lang
      ) {
        lang = data.config.lang;
        try { localStorage.setItem(LANG_KEY, lang); } catch {}
        applyLangLabels();
      }
      const isZh = lang === 'zh';
      const active = pickDisplayedSession(data);
      const pct = active ? active.contextPct : 0;
      const lvl = pct >= 85 ? ' crit' : pct >= 60 ? ' warn' : '';
      const alerts = Array.isArray(data.alerts) ? data.alerts : [];

      const wq = data.quota && data.quota.weekly ? data.quota.weekly : null;
      const fh = data.quota && data.quota.fiveHour ? data.quota.fiveHour : null;
      const official = data.quota && data.quota.official ? data.quota.official : null;
      const isOfficial = Boolean(data.quota && data.quota.source === 'official' && official && Array.isArray(official.pools) && official.pools.length > 0);
      const pendingPair = data.bridge && data.bridge.pendingPairing ? data.bridge.pendingPairing : null;

      // Pick official pool matching current model if available
      let activePool = null;
      if (isOfficial) {
        const mn = String(active?.primaryModel || '').toLowerCase();
        activePool = mn.includes('gemini')
          ? (official.pools.find((p) => p.id.includes('gemini')) || official.pools[0])
          : (official.pools.find((p) => p.id.includes('claude') || p.id.includes('gpt')) || official.pools[0]);
      }

      pctEl.textContent = (isZh ? '上下文 ' : 'Ctx ') + pct.toFixed(1) + '%';
      if (isOfficial && activePool && activePool.fiveHour && activePool.weekly) {
        costEl.textContent = '✓ 5H ' + Math.round(activePool.fiveHour.usedPct) + '% · 7D ' + Math.round(activePool.weekly.usedPct) + '%';
      } else if (fh && fh.budgetUsd > 0 && wq && wq.budgetUsd > 0) {
        costEl.textContent = '5H ' + Math.round(fh.usedPct) + '% · 7D ' + Math.round(wq.usedPct) + '%';
      } else if (wq && wq.budgetUsd > 0) {
        costEl.textContent = (isZh ? '周 ' : '7D ') + Math.round(wq.usedPct) + '% · $' + (data.summary?.today?.costUsd ?? 0).toFixed(2);
      } else {
        costEl.textContent = isZh
          ? ('今日 $' + (data.summary?.today?.costUsd ?? 0).toFixed(2))
          : ('$' + (data.summary?.today?.costUsd ?? 0).toFixed(2) + ' today');
      }
      dot.className = 'dot' + lvl;
      pill.classList.toggle('alert-ring', alerts.length > 0 || Boolean(pendingPair));

      // Render 4-digit pairing confirmation card inside HUD drawer
      const pairEl = shadow.getElementById('dPairPrompt');
      if (pendingPair) {
        pairEl.innerHTML =
          '<div class="pair-card">' +
            '<div><b>' + esc(pendingPair.clientName || pendingPair.client) + '</b> ' +
              (isZh ? '请求接入 Pulse Bridge · 配对码 ' : 'wants to pair · Code ') +
              '<span class="pair-code">' + esc(pendingPair.code) + '</span></div>' +
            '<div class="pair-btns">' +
              '<button class="icon-btn pair-allow" id="pairApproveBtn" type="button">' + (isZh ? '允许' : 'Allow') + '</button>' +
              '<button class="icon-btn" id="pairDenyBtn" type="button">' + (isZh ? '拒绝' : 'Deny') + '</button>' +
            '</div>' +
          '</div>';
        const sendDecision = (decision) => {
          fetch(api('/api/ui/bridge/pair/' + encodeURIComponent(pendingPair.requestId) + '/decision'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ decision })
          }).then(() => fetchOnce()).catch(() => {});
        };
        shadow.getElementById('pairApproveBtn')?.addEventListener('click', () => sendDecision('approve'));
        shadow.getElementById('pairDenyBtn')?.addEventListener('click', () => sendDecision('deny'));
      } else {
        pairEl.innerHTML = '';
      }

      const srcTag = shadow.getElementById('dQuotaSource');
      if (isOfficial) {
        srcTag.className = 'src-tag official';
        srcTag.textContent = (isZh ? '✓ 官方' : '✓ Official') + (official.plan ? (' · ' + official.plan) : '');
        srcTag.title = isZh ? '由 CLI Pulse 推送的官方服务端额度' : 'Official server quota pushed by CLI Pulse';
      } else {
        srcTag.className = 'src-tag';
        srcTag.textContent = isZh ? '≈ 估算' : '≈ Est.';
        srcTag.title = isZh ? '本地估算值；接入 CLI Pulse 后自动升级为官方额度' : 'Local estimate; pair CLI Pulse for official server quotas';
      }

      shadow.getElementById('sessionName').textContent = active
        ? (active.title + ' · ' + fmtModel(active.primaryModel))
        : (isZh ? '暂无活动会话' : 'No active session');

      const rollupEl = shadow.getElementById('dRollup');
      if (active && active.rollup && active.rollup.subagentCount > 0) {
        rollupEl.innerHTML = isZh
          ? ('<span class="rollup-pill">+' + active.rollup.subagentCount + ' 子代理 · 任务总计 $' + active.rollup.totalCostUsd.toFixed(2) + '</span>')
          : ('<span class="rollup-pill">+' + active.rollup.subagentCount + ' Subagent · Task Total $' + active.rollup.totalCostUsd.toFixed(2) + '</span>');
      } else {
        rollupEl.innerHTML = '';
      }

      shadow.getElementById('dAlerts').innerHTML = alerts.slice(0, 2).map((a) =>
        '<div class="alert-item ' + (a.level === 'crit' ? 'crit' : '') + '"><b>' +
          esc(isZh ? (a.titleZh || a.titleEn) : (a.titleEn || a.titleZh)) +
          '</b>: ' +
          esc(isZh ? (a.messageZh || a.messageEn) : (a.messageEn || a.messageZh)) +
        '</div>'
      ).join('');

      const dBar = shadow.getElementById('dBar');
      dBar.style.width = Math.min(100, pct) + '%';
      dBar.className = 'bar' + lvl;
      shadow.getElementById('dCtxText').textContent = active ? (fmtNum(active.latestContextTokens) + ' / ' + fmtNum(active.contextWindow)) : '0 / 0';
      shadow.getElementById('dCtxPct').textContent = pct.toFixed(1) + '%';

      const burnRow = shadow.getElementById('dBurnRow');
      const br = active && active.burnRate ? active.burnRate : null;
      if (br && br.avgDeltaPerTurn > 0) {
        burnRow.style.display = 'flex';
        shadow.getElementById('dBurnRate').textContent = (isZh ? '均增 +' : 'Avg +') + fmtNum(br.avgDeltaPerTurn) + (isZh ? '/轮' : '/turn');
        shadow.getElementById('dTurnsLeft').textContent = br.estTurnsTo85Pct !== null
          ? (isZh ? ('约 ' + br.estTurnsTo85Pct + ' 轮达 85%') : ('~' + br.estTurnsTo85Pct + ' turns to 85%'))
          : '';
      } else {
        burnRow.style.display = 'none';
      }

      if (isOfficial && activePool && activePool.fiveHour) {
        const fPct = Math.min(100, Number(activePool.fiveHour.usedPct) || 0);
        const fLvl = fPct >= 90 ? ' crit' : fPct >= 70 ? ' warn' : '';
        const fBar = shadow.getElementById('dFiveHourBar');
        fBar.style.width = fPct + '%';
        fBar.className = 'bar' + fLvl;
        shadow.getElementById('dFiveHourPct').textContent = fPct.toFixed(1) + '% ' + (isZh ? '已用' : 'used');
        shadow.getElementById('dFiveHourText').textContent = activePool.label + (fh ? (' · ' + fmtNum(fh.tokens) + ' tok') : '');
        shadow.getElementById('dFiveHourReset').textContent = fmtReset(activePool.fiveHour.nextResetSec, activePool.fiveHour.resetAt, isZh);
      } else if (fh) {
        const fPct = Math.min(100, Number(fh.usedPct) || 0);
        const fLvl = fPct >= 90 ? ' crit' : fPct >= 70 ? ' warn' : '';
        const fBar = shadow.getElementById('dFiveHourBar');
        fBar.style.width = fPct + '%';
        fBar.className = 'bar' + fLvl;
        shadow.getElementById('dFiveHourPct').textContent = fh.budgetUsd > 0
          ? (fPct.toFixed(1) + '% ' + (isZh ? '已用' : 'used'))
          : (fmtNum(fh.tokens) + ' tok');
        shadow.getElementById('dFiveHourText').textContent = fh.budgetUsd > 0
          ? ('$' + fh.costUsd.toFixed(2) + ' / $' + fh.budgetUsd + ' · ' + fmtNum(fh.tokens))
          : ('$' + fh.costUsd.toFixed(2) + ' · ' + fmtNum(fh.tokens) + ' tok');
        shadow.getElementById('dFiveHourReset').textContent = fmtReset(fh.nextResetSec, fh.nextResetAt, isZh);
      }

      if (isOfficial && activePool && activePool.weekly) {
        const wPct = Math.min(100, Number(activePool.weekly.usedPct) || 0);
        const wLvl = wPct >= 90 ? ' crit' : wPct >= 70 ? ' warn' : '';
        const wBar = shadow.getElementById('dWeeklyBar');
        wBar.style.width = wPct + '%';
        wBar.className = 'bar' + wLvl;
        shadow.getElementById('dWeeklyPct').textContent = wPct.toFixed(1) + '% ' + (isZh ? '已用' : 'used');
        shadow.getElementById('dWeeklyText').textContent = activePool.label + (wq ? (' · ' + fmtNum(wq.tokens) + ' tok') : '');
        shadow.getElementById('dWeeklyReset').textContent = fmtReset(activePool.weekly.nextResetSec, activePool.weekly.resetAt, isZh);
      } else if (wq) {
        const wPct = Math.min(100, Number(wq.usedPct) || 0);
        const wLvl = wPct >= 90 ? ' crit' : wPct >= 70 ? ' warn' : '';
        const wBar = shadow.getElementById('dWeeklyBar');
        wBar.style.width = wPct + '%';
        wBar.className = 'bar' + wLvl;
        shadow.getElementById('dWeeklyPct').textContent = wq.budgetUsd > 0
          ? (wPct.toFixed(1) + '% ' + (isZh ? '已用' : 'used'))
          : (fmtNum(wq.tokens) + ' tok');
        shadow.getElementById('dWeeklyText').textContent = wq.budgetUsd > 0
          ? ('$' + wq.costUsd.toFixed(2) + ' / $' + wq.budgetUsd + ' · ' + fmtNum(wq.tokens))
          : ('$' + wq.costUsd.toFixed(2) + ' · ' + fmtNum(wq.tokens) + ' tok');
        shadow.getElementById('dWeeklyReset').textContent = fmtReset(wq.nextResetSec, wq.nextResetAt, isZh);
      }

      const advEl = shadow.getElementById('dOfficialAdvice');
      if (isOfficial && official.advice) {
        advEl.innerHTML = '<div class="alert-item ' + (official.advice.level === 'crit' ? 'crit' : '') + '">' +
          esc(isZh ? official.advice.zh : official.advice.en) + '</div>';
      } else {
        advEl.innerHTML = '';
      }

      const ch = active && active.cacheHealth ? active.cacheHealth : null;
      const cacheBar = shadow.getElementById('dCacheBar');
      if (ch) {
        const elapsedSec = Math.max(0, Math.floor((Date.now() - lastDataAtMs) / 1000));
        const liveTtl = Math.max(0, (Number(ch.ttlRemainingSec) || 0) - elapsedSec);
        const liveState = liveTtl <= 0 ? 'cold' : liveTtl <= 45 ? 'cooling' : ch.state;
        cacheBar.className = 'cache-bar ' + liveState;
        const label = isZh
          ? (liveState === 'warm' ? ('缓存热态 · 剩余 ' + fmtTtl(liveTtl))
            : liveState === 'cooling' ? ('缓存即将过期 · ' + fmtTtl(liveTtl))
            : '缓存已冷却')
          : (liveState === 'warm' ? ('Cache Warm · ' + fmtTtl(liveTtl) + ' left')
            : liveState === 'cooling' ? ('Cache Expiring · ' + fmtTtl(liveTtl))
            : 'Cache Cold');
        shadow.getElementById('dCacheState').textContent = label;
        shadow.getElementById('dCacheHit').textContent = (isZh ? '命中 ' : 'Hit ') + ch.hitRate + '%';
        shadow.getElementById('dTips').innerHTML = (ch.tips || []).slice(0, 2).map((t) =>
          '<div class="tip">' + esc(isZh ? (t.zh || t.en) : (t.en || t.zh)) + '</div>'
        ).join('');
      }

      shadow.getElementById('dToday').textContent = '$' + (data.summary?.today?.costUsd ?? 0).toFixed(2);
      shadow.getElementById('dMonth').textContent = '$' + (data.summary?.month?.costUsd ?? 0).toFixed(2);
      shadow.getElementById('dSaved').textContent = '$' + (data.summary?.all?.savedUsd ?? 0).toFixed(2);

      const tools = (active && active.bloat && active.bloat.toolBreakdown ? active.bloat.toolBreakdown : []).slice(0, 3);
      const bloatSec = shadow.getElementById('dBloatSec');
      if (tools.length > 0) {
        bloatSec.style.display = 'block';
        shadow.getElementById('dBloat').innerHTML = tools.map((t) =>
          '<div class="row"><span class="muted">' + esc(t.name) + ' (' + t.calls + 'x)</span><span>+' + fmtNum(t.attributedTokens) + ' tok</span></div>'
        ).join('');
      } else {
        bloatSec.style.display = 'none';
      }

      const models = (data.models || []).slice(0, 4);
      shadow.getElementById('dModels').innerHTML = models.map((m) =>
        '<div class="row"><span class="muted">' + esc(fmtModel(m.model)) + '</span><span>' + m.cacheHitRate + '% · $' + m.costUsd.toFixed(2) + '</span></div>'
      ).join('');

      const cp = data.cliPulse || null;
      const pulseSec = shadow.getElementById('dPulseSec');
      if (cp && cp.enabled === false) {
        pulseSec.style.display = 'none';
      } else if (cp) {
        pulseSec.style.display = 'block';
        shadow.getElementById('openCliPulse').textContent = cp.installed
          ? (isZh ? '打开 CLI Pulse ↗' : 'Open CLI Pulse ↗')
          : (isZh ? '获取 CLI Pulse ↗' : 'Get CLI Pulse ↗');
        const provs = Array.isArray(cp.providers) ? cp.providers.slice(0, 4) : [];
        if (provs.length > 0) {
          shadow.getElementById('dPulseProviders').innerHTML = provs.map((p) =>
            '<div class="row"><span class="muted">' + esc(p.name) + (p.plan ? (' · ' + esc(p.plan)) : '') + '</span><span>' +
              (p.usedPct !== null ? (Math.round(p.usedPct) + '% ' + (isZh ? '已用' : 'used')) : (p.costTodayUsd !== null ? ('$' + p.costTodayUsd.toFixed(2)) : esc(p.status))) +
            '</span></div>'
          ).join('');
        } else {
          shadow.getElementById('dPulseProviders').innerHTML =
            '<div class="muted" style="font-size:11px">' +
              (cp.installed
                ? (isZh ? '已检测到本机 CLI Pulse · /api/pulse 桥接就绪' : 'CLI Pulse detected · /api/pulse bridge ready')
                : (isZh ? '联动 CLI Pulse 同步 50+ AI 额度与手机远程控制' : 'Pair with CLI Pulse for 50+ AI quotas & phone control')) +
            '</div>';
        }
      }
    }

    tickTimer = setInterval(() => {
      if (!lastData) return;
      const changedHref = window.location.href !== lastHref;
      if (changedHref) lastHref = window.location.href;
      if (changedHref || drawer.classList.contains('open')) {
        applySnapshot(lastData, true);
      }
    }, 1000);

    async function fetchOnce() {
      try {
        const res = await fetch(api('/api/snapshot'), { cache: 'no-store' });
        if (!res.ok) return;
        applySnapshot(await res.json());
      } catch {}
    }

    function startPollingFallback() {
      if (pollTimer) return;
      modeEl.textContent = 'POLL';
      fetchOnce();
      pollTimer = setInterval(fetchOnce, 4000);
    }

    function connectSse() {
      if (typeof EventSource === 'undefined') {
        startPollingFallback();
        return;
      }
      try {
        es = new EventSource(api('/api/stream'));
        es.addEventListener('snapshot', (ev) => {
          modeEl.textContent = 'SSE';
          if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
          try { applySnapshot(JSON.parse(ev.data)); } catch {}
        });
        es.onerror = () => {
          startPollingFallback();
        };
      } catch {
        startPollingFallback();
      }
    }

    fetchOnce();
    connectSse();
    return 'injected';
  })();`;
}

/**
 * Put the pill into a window, but only while it still shows the page that was checked:
 * it may have gone to a website since. (A page can't fake its own location.)
 */
async function injectPill(target, script) {
  const value = await evaluateInTarget(
    target.webSocketDebuggerUrl,
    `if (location.href === ${JSON.stringify(target.url)}) ${script}`
  );
  if (value !== 'injected') throw new Error('The window shows another page now');
  return value;
}

async function injectLivePill(apiBaseUrl, pillKey, ports) {
  const targets = await discoverCdpTargets(ports);
  if (targets.length === 0) {
    return { injected: 0, targets: [] };
  }
  const script = buildFloatingPillScript(apiBaseUrl, pillKey);
  const results = [];
  for (const target of targets) {
    try {
      const value = await injectPill(target, script);
      results.push({ ...target, ok: true, value });
    } catch (err) {
      results.push({ ...target, ok: false, error: err.message });
    }
  }
  return {
    injected: results.filter((r) => r.ok).length,
    targets: results
  };
}

module.exports = {
  pillId,
  buildFloatingPillScript,
  injectPill,
  injectLivePill
};
