'use strict';

const I18N = {
  zh: {
    subtitle: '上下文、缓存、工具膨胀与成本观测中枢',
    settings: '设置',
    refresh: '刷新',
    activeContext: '当前会话上下文',
    todayUsage: '今日用量',
    weeklyQuota: '5H 与每周额度',
    monthUsage: '本月用量',
    allUsage: '累计用量',
    bloatTitle: '上下文膨胀与工具归因',
    bloatSub: '定位吃掉最多上下文的工具调用与单轮暴涨',
    toolAttr: '工具 Token 归因',
    topSpikes: '单轮上下文暴涨 Top 5',
    heatmapTitle: '活跃热力图（近 20 周）',
    modelBreakdown: '按模型统计',
    sessionsExplorer: '会话检索与账单导出',
    recentRequests: '最近模型请求',
    colModel: '模型',
    colTurns: '轮次',
    colCache: '缓存命中',
    colSpeed: '速度',
    colCost: '参考费用',
    colTime: '时间',
    colSession: '会话',
    colContext: '上下文',
    colDelta: '增量',
    colOutput: '输出',
    colUpdated: '更新时间',
    settingsTitle: 'Hub 设置与自定义定价',
    cfgBudget: '每日预算警戒线 (USD)',
    cfgWeeklyQuota: '每周额度上限 (USD)',
    cfgFiveHourQuota: '5 小时额度上限 (USD)',
    cfgCtxWarn: '上下文预警阈值 (%)',
    cfgTtl: 'Prompt 缓存 TTL (秒)',
    cfgCooling: '缓存临期提醒 (秒)',
    cfgNotif: '开启系统原生桌面通知（watch 后台守护时生效）',
    cfgPricing: '自定义模型单价覆盖 (JSON)',
    cancel: '取消',
    save: '保存'
  },
  en: {
    subtitle: 'Context, Cache, Bloat & Cost Command Hub',
    settings: 'Settings',
    refresh: 'Refresh',
    activeContext: 'Active Session Context',
    todayUsage: 'Today',
    weeklyQuota: '5H & Weekly Quota',
    monthUsage: 'This Month',
    allUsage: 'All Time',
    bloatTitle: 'Context Bloat & Tool Attribution',
    bloatSub: 'Which tools and turns drove the largest context growth',
    toolAttr: 'Tool Attribution',
    topSpikes: 'Largest Context Jumps',
    heatmapTitle: 'Activity Heatmap (20 Weeks)',
    modelBreakdown: 'Models',
    sessionsExplorer: 'Sessions Explorer & Export',
    recentRequests: 'Recent Model Calls',
    colModel: 'Model',
    colTurns: 'Turns',
    colCache: 'Cache Hit',
    colSpeed: 'Speed',
    colCost: 'Cost',
    colTime: 'Time',
    colSession: 'Session',
    colContext: 'Context',
    colDelta: 'Δ Ctx',
    colOutput: 'Output',
    colUpdated: 'Updated',
    settingsTitle: 'Hub Settings & Pricing',
    cfgBudget: 'Daily Budget (USD)',
    cfgWeeklyQuota: 'Weekly Quota Cap (USD)',
    cfgFiveHourQuota: '5-Hour Quota Cap (USD)',
    cfgCtxWarn: 'Context Alert Threshold (%)',
    cfgTtl: 'Prompt Cache TTL (sec)',
    cfgCooling: 'Cache Expiring Alert (sec)',
    cfgNotif: 'Enable native OS desktop notifications (watch daemon)',
    cfgPricing: 'Custom Model Pricing Overrides (JSON)',
    cancel: 'Cancel',
    save: 'Save'
  }
};

let lang = localStorage.getItem('ag_hud_lang') || localStorage.getItem('ag_hub_lang') || localStorage.getItem('ag_good_ui_lang') || 'en';
let theme = localStorage.getItem('ag_hud_theme') || localStorage.getItem('ag_hub_theme') || localStorage.getItem('ag_good_ui_theme') || 'dark';
let selectedSessionId = null;
let selectedSessionDetail = null;
let latestSnapshot = null;
let langOverrideUntil = 0;

document.documentElement.dataset.theme = theme;

function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtNum(n) {
  const num = Number(n) || 0;
  if (num >= 1_000_000) return (num / 1_000_000).toFixed(2) + 'M';
  if (num >= 1_000) return (num / 1_000).toFixed(1) + 'K';
  return String(num);
}

function fmtResetAt(sec, isoAt) {
  if (sec === null || sec === undefined || sec <= 0 || !isoAt) return lang === 'zh' ? '窗口空闲' : 'Idle';
  const dt = new Date(isoAt);
  const hh = String(dt.getHours()).padStart(2, '0');
  const mm = String(dt.getMinutes()).padStart(2, '0');
  const timeStr = `${hh}:${mm}`;
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (d > 0) {
    const dateStr = lang === 'zh'
      ? `${dt.getMonth() + 1}/${dt.getDate()} ${timeStr}`
      : `${dt.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} ${timeStr}`;
    return `${lang === 'zh' ? '重置' : 'Resets'} ${dateStr} (${d}d ${h}h)`;
  }
  if (h > 0) return `${lang === 'zh' ? '重置' : 'Resets'} ${timeStr} (${h}h ${m}m)`;
  return `${lang === 'zh' ? '重置' : 'Resets'} ${timeStr} (${Math.max(1, m)}m)`;
}

function fmtUsd(n) {
  return '$' + (Number(n) || 0).toFixed(4);
}

function fmtTtl(sec) {
  const s = Math.max(0, Number(sec) || 0);
  const m = Math.floor(s / 60);
  const r = s % 60;
  return m > 0 ? `${m}m ${String(r).padStart(2, '0')}s` : `${r}s`;
}

function fmtModel(name) {
  if (!name || name === 'legacy-unrecorded' || name === 'unknown') {
    return lang === 'zh' ? '旧版未记录模型' : 'Legacy (unrecorded)';
  }
  return name;
}

function applyI18n() {
  const dict = I18N[lang] || I18N.en;
  document.getElementById('subtitle').textContent = dict.subtitle;
  for (const el of document.querySelectorAll('[data-i18n]')) {
    const key = el.getAttribute('data-i18n');
    if (dict[key]) el.textContent = dict[key];
  }
}

function renderAlerts(alerts) {
  const banner = document.getElementById('alertsBanner');
  if (!Array.isArray(alerts) || alerts.length === 0) {
    banner.style.display = 'none';
    banner.innerHTML = '';
    return;
  }
  banner.style.display = 'flex';
  banner.innerHTML = alerts
    .map(
      (a) => `<div class="alert-card ${a.level === 'crit' ? 'crit' : ''}">
        <b>${esc(lang === 'zh' ? a.titleZh : a.titleEn)}</b> — ${esc(lang === 'zh' ? a.messageZh : a.messageEn)}
      </div>`
    )
    .join('');
}

function renderBloat(session) {
  const toolBars = document.getElementById('toolBars');
  const spikeList = document.getElementById('spikeList');
  const scope = document.getElementById('bloatScope');

  const tools = session?.bloat?.toolBreakdown?.length ? session.bloat.toolBreakdown : latestSnapshot?.tools || [];
  const spikes = session?.bloat?.topSpikes || [];
  scope.textContent = session ? session.title.slice(0, 28) : lang === 'zh' ? '全局汇总' : 'Global';

  if (tools.length === 0) {
    toolBars.innerHTML = `<div class="muted">${lang === 'zh' ? '暂无工具调用记录' : 'No tool calls recorded'}</div>`;
  } else {
    const maxTok = Math.max(1, ...tools.map((t) => t.attributedTokens || 0));
    toolBars.innerHTML = tools
      .slice(0, 6)
      .map((t) => {
        const w = Math.max(4, Math.round(((t.attributedTokens || 0) / maxTok) * 100));
        return `<div class="tool-row">
          <div class="tool-row-head">
            <span>${esc(t.name)} <span class="muted">(${t.calls}x)</span></span>
            <span>+${fmtNum(t.attributedTokens)} tok</span>
          </div>
          <div class="tool-bar-bg"><div class="tool-bar-fill" style="width:${w}%"></div></div>
        </div>`;
      })
      .join('');
  }

  if (spikes.length === 0) {
    spikeList.innerHTML = `<div class="muted">${lang === 'zh' ? '暂无明显单轮膨胀' : 'No major context jumps yet'}</div>`;
  } else {
    spikeList.innerHTML = spikes
      .map((sp) => {
        const via = sp.triggerTools && sp.triggerTools.length ? sp.triggerTools.join(', ') : lang === 'zh' ? '用户输入/推理' : 'prompt';
        return `<div class="spike-item">
          <span class="truncate" title="${esc(via)}">Step #${sp.stepIndex} · <span class="muted">${esc(via)}</span></span>
          <span class="spike-delta">+${fmtNum(sp.deltaContextTokens)}</span>
        </div>`;
      })
      .join('');
  }
}

function renderSessionContext(session) {
  selectedSessionDetail = session;
  const titleEl = document.getElementById('sessionTitle');
  const rollupEl = document.getElementById('sessionRollup');
  const barEl = document.getElementById('contextBar');
  const pctEl = document.getElementById('contextPct');
  const metaEl = document.getElementById('contextMeta');
  const sparkEl = document.getElementById('turnSpark');
  const cacheStrip = document.getElementById('cacheStrip');
  const cacheTips = document.getElementById('cacheTips');

  if (!session) {
    titleEl.textContent = lang === 'zh' ? '暂无本地会话记录' : 'No local sessions found';
    rollupEl.innerHTML = '';
    barEl.style.width = '0%';
    pctEl.textContent = '0.0%';
    metaEl.innerHTML = '';
    sparkEl.innerHTML = '';
    cacheStrip.style.display = 'none';
    cacheTips.innerHTML = '';
    renderBloat(null);
    return;
  }

  titleEl.textContent = `${session.title} · ${fmtModel(session.primaryModel)}`;
  if (session.rollup && session.rollup.subagentCount > 0) {
    rollupEl.innerHTML = `<span class="badge-sub">+${session.rollup.subagentCount} ${lang === 'zh' ? '个子 Agent' : 'Subagent(s)'} · ${lang === 'zh' ? '任务总计' : 'Task Total'} ${fmtNum(session.rollup.totalTokens)} tok · ${fmtUsd(session.rollup.totalCostUsd)}</span>`;
  } else if (session.parentConversationId) {
    rollupEl.innerHTML = `<span class="badge-sub">${lang === 'zh' ? '子 Agent 会话' : 'Subagent Session'} (${esc(session.parentConversationId.slice(0, 8))})</span>`;
  } else {
    rollupEl.innerHTML = '';
  }

  const pct = Math.min(100, Number(session.contextPct) || 0);
  barEl.style.width = pct + '%';
  barEl.className = 'meter-bar' + (pct >= 85 ? ' crit' : pct >= 60 ? ' warn' : '');
  pctEl.textContent = pct.toFixed(1) + '%';

  metaEl.innerHTML = [
    `<span>Context: <b>${fmtNum(session.latestContextTokens)}</b> / ${fmtNum(session.contextWindow)}</span>`,
    `<span>Output: <b>${fmtNum(session.totalOutputTokens)}</b></span>`,
    `<span>Cache Hit: <b>${session.cacheHitRate}%</b></span>`,
    `<span>Turns: <b>${session.turnCount}</b></span>`,
    `<span>Tools: <b>${session.toolCallCount || 0}</b></span>`,
    `<span>Cost: <b>${fmtUsd(session.estimatedCostUsd)}</b></span>`
  ].join('');

  const ch = session.cacheHealth;
  if (ch) {
    cacheStrip.style.display = 'flex';
    cacheStrip.className = 'cache-strip ' + ch.state;
    const stateLabel =
      ch.state === 'warm'
        ? (lang === 'zh' ? `缓存热态 · 剩余 ${fmtTtl(ch.ttlRemainingSec)}` : `Cache Warm · ${fmtTtl(ch.ttlRemainingSec)} left`)
        : ch.state === 'cooling'
          ? (lang === 'zh' ? `缓存即将过期 · ${fmtTtl(ch.ttlRemainingSec)}` : `Cache Cooling · ${fmtTtl(ch.ttlRemainingSec)} left`)
          : lang === 'zh'
            ? '缓存已冷却 (Cold)'
            : 'Cache Cold';
    document.getElementById('cacheStateText').textContent = stateLabel;
    document.getElementById('cacheHitText').textContent = `${lang === 'zh' ? '命中率' : 'Hit'} ${ch.hitRate}%`;
    cacheTips.innerHTML = (ch.tips || [])
      .map((t) => `<div class="tip-item">${esc(lang === 'zh' ? t.zh : t.en)}</div>`)
      .join('');
  } else {
    cacheStrip.style.display = 'none';
    cacheTips.innerHTML = '';
  }

  const turns = Array.isArray(session.turns) ? session.turns.slice(-40) : [];
  const maxCtx = Math.max(1, ...turns.map((t) => t.contextTokens || 0));
  sparkEl.innerHTML = turns
    .map((t) => {
      const h = Math.max(8, Math.round(((t.contextTokens || 0) / maxCtx) * 100));
      const delta = t.deltaContextTokens ? ` (+${fmtNum(t.deltaContextTokens)})` : '';
      return `<div class="spark-bar" style="height:${h}%" title="${esc(t.model)}: ${fmtNum(t.contextTokens)} ctx${delta}"></div>`;
    })
    .join('');

  renderBloat(session);
}

function renderHeatmap(heatmapList) {
  const container = document.getElementById('heatmap');
  const rangeEl = document.getElementById('heatmapRange');
  const map = new Map((heatmapList || []).map((d) => [d.date, d]));

  const days = 140;
  const end = new Date();
  const start = new Date(end.getTime() - (days - 1) * 86400000);
  rangeEl.textContent = `${start.toISOString().slice(0, 10)} → ${end.toISOString().slice(0, 10)}`;

  const values = [];
  for (let i = 0; i < days; i++) {
    const d = new Date(start.getTime() + i * 86400000);
    const key = d.toISOString().slice(0, 10);
    const item = map.get(key);
    values.push({ date: key, tokens: item ? item.tokens : 0, turns: item ? item.turns : 0 });
  }

  const maxTok = Math.max(1, ...values.map((v) => v.tokens));
  container.innerHTML = values
    .map((v) => {
      let level = 0;
      if (v.tokens > 0) {
        const ratio = v.tokens / maxTok;
        level = ratio > 0.75 ? 4 : ratio > 0.45 ? 3 : ratio > 0.2 ? 2 : 1;
      }
      return `<div class="heat-cell ${level ? 'heat-' + level : ''}" title="${v.date}: ${fmtNum(v.tokens)} tokens (${v.turns} turns)"></div>`;
    })
    .join('');
}

function getFilterParams() {
  return {
    q: document.getElementById('searchInput').value.trim(),
    model: document.getElementById('modelFilter').value,
    from: document.getElementById('fromDate').value,
    to: document.getElementById('toDate').value
  };
}

function renderSessionsTable() {
  if (!latestSnapshot) return;
  const { q, model, from, to } = getFilterParams();
  const qLower = q.toLowerCase();
  const filtered = (latestSnapshot.sessions || []).filter((s) => {
    if (qLower) {
      const hay = `${s.title || ''} ${s.conversationId || ''} ${s.primaryModel || ''}`.toLowerCase();
      if (!hay.includes(qLower)) return false;
    }
    if (model && model !== 'all' && !String(s.primaryModel || '').toLowerCase().includes(model.toLowerCase())) {
      return false;
    }
    const day = String(s.updatedAt || '').slice(0, 10);
    if (from && day < from) return false;
    if (to && day > to) return false;
    return true;
  });

  document.getElementById('sessionsCountMeta').textContent =
    lang === 'zh'
      ? `显示 ${filtered.length} / ${latestSnapshot.sessions.length} 个会话（点击任意行查看上下文与膨胀详情）`
      : `Showing ${filtered.length} of ${latestSnapshot.sessions.length} sessions (click a row to inspect)`;

  const tbody = document.querySelector('#sessionsTable tbody');
  tbody.innerHTML = filtered
    .slice(0, 50)
    .map((s) => {
      const subTag = s.rollup && s.rollup.subagentCount > 0 ? ` <span class="badge-sub">+${s.rollup.subagentCount} sub</span>` : '';
      const activeCls = s.conversationId === selectedSessionId ? 'active-row' : '';
      return `<tr class="${activeCls}" data-cid="${esc(s.conversationId)}">
        <td class="truncate" title="${esc(s.title)}">${esc(s.title)}${subTag}</td>
        <td class="truncate" title="${esc(fmtModel(s.primaryModel))}">${esc(fmtModel(s.primaryModel))}</td>
        <td>${fmtNum(s.latestContextTokens)} (${s.contextPct}%)</td>
        <td>${s.turnCount}</td>
        <td>${s.cacheHitRate}%</td>
        <td>${fmtUsd(s.rollup ? s.rollup.totalCostUsd : s.estimatedCostUsd)}</td>
        <td>${esc(String(s.updatedAt || '').slice(0, 16).replace('T', ' '))}</td>
      </tr>`;
    })
    .join('');

  for (const row of tbody.querySelectorAll('tr[data-cid]')) {
    row.addEventListener('click', () => {
      const cid = row.getAttribute('data-cid');
      document.getElementById('sessionSelect').value = cid;
      selectSession(cid);
    });
  }
}

function renderSnapshot(data) {
  latestSnapshot = data;
  if (
    Date.now() >= langOverrideUntil &&
    data &&
    data.config &&
    (data.config.lang === 'en' || data.config.lang === 'zh') &&
    data.config.lang !== lang
  ) {
    lang = data.config.lang;
    localStorage.setItem('ag_hud_lang', lang);
    applyI18n();
  }
  renderAlerts(data.alerts || []);

  const select = document.getElementById('sessionSelect');
  const sessions = data.sessions || [];

  if (!selectedSessionId && sessions[0]) {
    selectedSessionId = sessions[0].conversationId;
  }

  select.innerHTML = sessions
    .map(
      (s) =>
        `<option value="${esc(s.conversationId)}" ${s.conversationId === selectedSessionId ? 'selected' : ''}>${esc(s.title.slice(0, 36))} (${s.contextPct}%)</option>`
    )
    .join('');

  const modelFilter = document.getElementById('modelFilter');
  const prevModelVal = modelFilter.value || 'all';
  const uniqueModels = Array.from(new Set((data.models || []).map((m) => m.model)));
  modelFilter.innerHTML =
    `<option value="all">${lang === 'zh' ? '全部模型' : 'All Models'}</option>` +
    uniqueModels.map((m) => `<option value="${esc(m)}" ${m === prevModelVal ? 'selected' : ''}>${esc(fmtModel(m))}</option>`).join('');

  if (data.activeSession && (!selectedSessionId || selectedSessionId === data.activeSession.conversationId)) {
    renderSessionContext(data.activeSession);
  } else if (selectedSessionDetail) {
    renderBloat(selectedSessionDetail);
  }

  const sum = data.summary || {};
  const t = sum.today || {};
  const m = sum.month || {};
  const a = sum.all || {};

  document.getElementById('todayTokens').textContent = fmtNum((t.inputTokens || 0) + (t.cacheReadTokens || 0) + (t.outputTokens || 0));
  document.getElementById('todayTurns').textContent = `${t.turns || 0} turns`;
  document.getElementById('todayCost').textContent = fmtUsd(t.costUsd);

  const budget = Number(data.config?.alerts?.dailyBudgetUsd || 0);
  const budgetWrap = document.getElementById('budgetWrap');
  if (budget > 0) {
    budgetWrap.style.display = 'block';
    const ratio = Math.min(100, Math.round(((t.costUsd || 0) / budget) * 100));
    const bar = document.getElementById('budgetBar');
    bar.style.width = ratio + '%';
    bar.className = 'budget-bar' + (ratio >= 100 ? ' crit' : ratio >= 80 ? ' warn' : '');
    document.getElementById('budgetText').textContent = `${lang === 'zh' ? '日预算' : 'Budget'} ${ratio}% ($${(t.costUsd || 0).toFixed(2)} / $${budget.toFixed(2)})`;
  } else {
    budgetWrap.style.display = 'none';
  }

  document.getElementById('monthTokens').textContent = fmtNum((m.inputTokens || 0) + (m.cacheReadTokens || 0) + (m.outputTokens || 0));
  document.getElementById('monthTurns').textContent = `${m.turns || 0} turns`;
  document.getElementById('monthCost').textContent = fmtUsd(m.costUsd);

  const wq = data.quota?.weekly;
  const fh = data.quota?.fiveHour;
  if (wq) {
    document.getElementById('weeklyTokens').textContent = fmtNum(wq.tokens || 0);
    document.getElementById('weeklyPctTag').textContent = wq.budgetUsd > 0 ? `7D ${wq.usedPct}%` : `${wq.turns} turns`;
    document.getElementById('weeklyCost').textContent = wq.budgetUsd > 0
      ? `7D: $${wq.costUsd.toFixed(2)} / $${wq.budgetUsd} · ${wq.remainingPct}% left`
      : `7D: $${wq.costUsd.toFixed(2)}`;
    const wBar = document.getElementById('weeklyBar');
    wBar.style.width = `${Math.min(100, wq.usedPct || 0)}%`;
    wBar.className = 'budget-bar' + (wq.usedPct >= 90 ? ' crit' : wq.usedPct >= 70 ? ' warn' : '');
    document.getElementById('weeklyMeta').textContent = `7D: ${fmtResetAt(wq.nextResetSec, wq.nextResetAt)}`;
  }
  if (fh) {
    const fBar = document.getElementById('fiveHourBar');
    fBar.style.width = `${Math.min(100, fh.usedPct || 0)}%`;
    fBar.className = 'budget-bar' + (fh.usedPct >= 90 ? ' crit' : fh.usedPct >= 70 ? ' warn' : '');
    document.getElementById('fiveHourMeta').textContent = fh.budgetUsd > 0
      ? `5H: $${fh.costUsd.toFixed(2)} / $${fh.budgetUsd} (${fh.usedPct}%) · ${fmtResetAt(fh.nextResetSec, fh.nextResetAt)}`
      : `5H: $${fh.costUsd.toFixed(2)} · ${fmtResetAt(fh.nextResetSec, fh.nextResetAt)}`;
  }

  document.getElementById('allTokens').textContent = fmtNum((a.inputTokens || 0) + (a.cacheReadTokens || 0) + (a.outputTokens || 0));
  document.getElementById('allTurns').textContent = `${a.turns || 0} turns`;
  document.getElementById('allCost').textContent = `${fmtUsd(a.costUsd)} · Saved ${fmtUsd(a.savedUsd)}`;

  renderHeatmap(data.heatmap || []);
  renderSessionsTable();

  const modelsBody = document.querySelector('#modelsTable tbody');
  modelsBody.innerHTML = (data.models || [])
    .map(
      (mod) => `<tr>
        <td class="truncate" title="${esc(fmtModel(mod.model))}">${esc(fmtModel(mod.model))}</td>
        <td>${mod.turns}</td>
        <td>${mod.cacheHitRate}%</td>
        <td>${mod.avgTokPerSec != null ? `${mod.avgTokPerSec} tok/s` : '—'}</td>
        <td>${fmtUsd(mod.costUsd)}</td>
      </tr>`
    )
    .join('');

  const reqBody = document.querySelector('#requestsTable tbody');
  reqBody.innerHTML = (data.recentRequests || [])
    .slice(0, 20)
    .map(
      (r) => `<tr>
        <td>${esc(String(r.createdAt || '').slice(11, 19))}</td>
        <td class="truncate" title="${esc(r.sessionTitle)}">${esc(r.sessionTitle)}</td>
        <td class="truncate" title="${esc(fmtModel(r.model))}">${esc(fmtModel(r.model))}</td>
        <td>${fmtNum(r.contextTokens)}</td>
        <td>${r.deltaContextTokens ? '+' + fmtNum(r.deltaContextTokens) : '—'}</td>
        <td>${fmtNum(r.outputTokens)}</td>
        <td>${fmtUsd(r.costUsd)}</td>
      </tr>`
    )
    .join('');

  renderCliPulseCard(data.cliPulse || null, data.bridge || null, data.quota || null);
}

async function fetchSnapshot() {
  const res = await fetch('/api/snapshot', { cache: 'no-store' });
  if (!res.ok) return;
  renderSnapshot(await res.json());
}

async function selectSession(id) {
  selectedSessionId = id;
  renderSessionsTable();
  if (latestSnapshot && latestSnapshot.activeSession && latestSnapshot.activeSession.conversationId === id) {
    renderSessionContext(latestSnapshot.activeSession);
    return;
  }
  const res = await fetch('/api/session/' + encodeURIComponent(id), { cache: 'no-store' });
  if (res.ok) {
    renderSessionContext(await res.json());
  }
}

function triggerExport(format) {
  const params = new URLSearchParams({ format });
  const { q, model, from, to } = getFilterParams();
  if (q) params.set('q', q);
  if (model && model !== 'all') params.set('model', model);
  if (from) params.set('from', from);
  if (to) params.set('to', to);
  window.location.href = '/api/export?' + params.toString();
}

async function openSettingsModal() {
  const modal = document.getElementById('settingsModal');
  const statusEl = document.getElementById('cfgStatus');
  statusEl.textContent = '';
  const res = await fetch('/api/config', { cache: 'no-store' });
  if (res.ok) {
    const { config } = await res.json();
    document.getElementById('cfgDailyBudget').value = config.alerts?.dailyBudgetUsd ?? 10;
    document.getElementById('cfgWeeklyQuota').value = config.quota?.weeklyBudgetUsd ?? 50;
    document.getElementById('cfgFiveHourQuota').value = config.quota?.fiveHourBudgetUsd ?? 10;
    document.getElementById('cfgContextWarn').value = config.alerts?.contextWarnPct ?? 75;
    document.getElementById('cfgCacheTtl').value = config.cacheTtlSec ?? 300;
    document.getElementById('cfgCacheCooling').value = config.alerts?.cacheCoolingSec ?? 45;
    document.getElementById('cfgDesktopNotif').checked = Boolean(config.alerts?.desktopNotifications);
    document.getElementById('cfgPricingJson').value = JSON.stringify(config.pricingOverrides || {}, null, 2);
  }
  modal.style.display = 'flex';
}

function closeSettingsModal() {
  document.getElementById('settingsModal').style.display = 'none';
}

document.getElementById('settingsForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const statusEl = document.getElementById('cfgStatus');
  let pricingOverrides = {};
  const rawPricing = document.getElementById('cfgPricingJson').value.trim();
  if (rawPricing) {
    try {
      pricingOverrides = JSON.parse(rawPricing);
    } catch {
      statusEl.textContent = lang === 'zh' ? '定价 JSON 格式错误' : 'Invalid pricing JSON';
      return;
    }
  }
  const payload = {
    lang,
    cacheTtlSec: Number(document.getElementById('cfgCacheTtl').value),
    quota: {
      weeklyBudgetUsd: Number(document.getElementById('cfgWeeklyQuota').value),
      fiveHourBudgetUsd: Number(document.getElementById('cfgFiveHourQuota').value)
    },
    alerts: {
      dailyBudgetUsd: Number(document.getElementById('cfgDailyBudget').value),
      contextWarnPct: Number(document.getElementById('cfgContextWarn').value),
      cacheCoolingSec: Number(document.getElementById('cfgCacheCooling').value),
      desktopNotifications: document.getElementById('cfgDesktopNotif').checked
    },
    pricingOverrides
  };
  const res = await fetch('/api/config', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
  if (res.ok) {
    closeSettingsModal();
    fetchSnapshot();
  } else {
    statusEl.textContent = lang === 'zh' ? '保存失败' : 'Failed to save';
  }
});

document.getElementById('settingsBtn').addEventListener('click', openSettingsModal);
document.getElementById('closeSettingsBtn').addEventListener('click', closeSettingsModal);
document.getElementById('cancelSettingsBtn').addEventListener('click', closeSettingsModal);
document.getElementById('sessionSelect').addEventListener('change', (e) => selectSession(e.target.value));
document.getElementById('refreshBtn').addEventListener('click', fetchSnapshot);
document.getElementById('searchInput').addEventListener('input', renderSessionsTable);
document.getElementById('modelFilter').addEventListener('change', renderSessionsTable);
document.getElementById('fromDate').addEventListener('change', renderSessionsTable);
document.getElementById('toDate').addEventListener('change', renderSessionsTable);
document.getElementById('exportCsvBtn').addEventListener('click', () => triggerExport('csv'));
document.getElementById('exportJsonBtn').addEventListener('click', () => triggerExport('json'));

function renderCliPulseCard(cp, bridge, quota) {
  const card = document.getElementById('cliPulseCard');
  if (!card) return;
  if (cp && cp.enabled === false) {
    card.style.display = 'none';
    return;
  }
  card.style.display = '';
  const isZh = lang === 'zh';
  document.getElementById('cliPulseTitle').textContent = isZh ? 'CLI Pulse 联动桥接 (Bridge v1)' : 'CLI Pulse Integration (Bridge v1)';
  document.getElementById('cliPulseSub').textContent = isZh
    ? '本地双向协议 (/api/bridge/*) · 4位配对码确认 · 官方额度同步'
    : 'Local bidirectional bridge (/api/bridge/*) · 4-digit pairing · official quota sync';
  document.getElementById('copyPulseApiBtn').textContent = isZh ? '复制 /api/bridge/hello' : 'Copy /api/bridge/hello';
  const openBtn = document.getElementById('openCliPulseWebBtn');
  openBtn.textContent = cp && cp.installed
    ? (isZh ? '打开 CLI Pulse ↗' : 'Open CLI Pulse ↗')
    : (isZh ? '获取 CLI Pulse ↗' : 'Get CLI Pulse ↗');
  const badge = document.getElementById('cliPulseBadge');
  const isOfficial = Boolean(quota && quota.source === 'official' && quota.official);
  if (isOfficial) {
    badge.textContent = isZh ? `✓ 官方额度已同步${quota.official.plan ? ' · ' + quota.official.plan : ''}` : `✓ Official Quota${quota.official.plan ? ' · ' + quota.official.plan : ''}`;
  } else if (bridge && bridge.pairedCount > 0) {
    badge.textContent = isZh ? `已配对 (${bridge.pairedCount})` : `Paired (${bridge.pairedCount})`;
  } else {
    badge.textContent = cp && cp.installed
      ? (isZh ? '已检测到本机 CLI Pulse' : 'CLI Pulse Detected')
      : (isZh ? '≈ 本地估算 · 桥接就绪' : '≈ Estimate · Bridge Ready');
  }

  const body = document.getElementById('cliPulseBody');
  const parts = [];
  const pending = bridge && bridge.pendingPairing ? bridge.pendingPairing : null;
  if (pending) {
    parts.push(`<div style="padding:10px 12px;margin-bottom:8px;border-radius:8px;border:1px solid rgba(56,189,248,0.45);background:rgba(56,189,248,0.12);display:flex;justify-content:space-between;align-items:center;gap:12px">
      <span><b>${esc(pending.clientName || pending.client)}</b> ${isZh ? '请求接入 · 配对码' : 'wants to pair · Code'} <code style="font-size:14px;font-weight:700">${esc(pending.code)}</code></span>
      <span style="display:flex;gap:6px">
        <button class="btn btn-primary" id="webPairApprove" type="button">${isZh ? '允许' : 'Allow'}</button>
        <button class="btn" id="webPairDeny" type="button">${isZh ? '拒绝' : 'Deny'}</button>
      </span>
    </div>`);
  }

  if (isOfficial && Array.isArray(quota.official.pools)) {
    for (const p of quota.official.pools) {
      const f = p.fiveHour ? `5H ${Math.round(p.fiveHour.usedPct)}%` : '';
      const w = p.weekly ? `7D ${Math.round(p.weekly.usedPct)}%` : '';
      parts.push(`<div style="display:flex;justify-content:space-between;padding:4px 0;border-bottom:1px solid var(--border)">
        <span><b>${esc(p.label)}</b></span>
        <span>${esc([f, w].filter(Boolean).join(' · '))}</span>
      </div>`);
    }
    if (quota.official.advice) {
      parts.push(`<div style="margin-top:6px;color:#fbbf24">${esc(isZh ? quota.official.advice.zh : quota.official.advice.en)}</div>`);
    }
  } else {
    parts.push(isZh
      ? `Pulse Bridge v1 监听在 <code>http://127.0.0.1:3789/api/bridge/hello</code>（仅限本机 loopback，需 4 位配对码确认，不传对话内容与凭证）。`
      : `Pulse Bridge v1 is listening at <code>http://127.0.0.1:3789/api/bridge/hello</code> (loopback-only, 4-digit pairing confirmation, zero prompt/credential transfer).`);
  }
  for (const c of (bridge && bridge.clients) || []) {
    const seen = new Date(c.lastSeenAt).toLocaleString();
    parts.push(`<div style="display:flex;justify-content:space-between;align-items:center;gap:12px;margin-top:6px">
      <span>${isZh ? '已配对' : 'Paired'}: <b>${esc(c.clientName || c.client)}</b> <span class="muted">${isZh ? '最近连接' : 'last seen'} ${esc(seen)}</span></span>
      <button class="btn" data-revoke="${esc(c.clientId)}" type="button">${isZh ? '移除' : 'Remove'}</button>
    </div>`);
  }
  body.innerHTML = parts.join('');
  for (const btn of body.querySelectorAll('[data-revoke]')) {
    btn.addEventListener('click', () => {
      fetch('/api/ui/bridge/clients/' + encodeURIComponent(btn.dataset.revoke) + '/revoke', { method: 'POST' })
        .then(() => fetchSnapshot())
        .catch(() => {});
    });
  }
  if (pending) {
    const sendDecision = (decision) => {
      fetch('/api/ui/bridge/pair/' + encodeURIComponent(pending.requestId) + '/decision', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision })
      }).then(() => fetchSnapshot()).catch(() => {});
    };
    document.getElementById('webPairApprove')?.addEventListener('click', () => sendDecision('approve'));
    document.getElementById('webPairDeny')?.addEventListener('click', () => sendDecision('deny'));
  }
}

document.getElementById('openCliPulseWebBtn')?.addEventListener('click', () => {
  fetch('/api/integrations/cli-pulse/open', { method: 'POST' }).catch(() => {
    window.open('https://github.com/cli-pulse/cli-pulse', '_blank', 'noopener');
  });
});

document.getElementById('copyPulseApiBtn')?.addEventListener('click', () => {
  const url = (latestSnapshot?.cliPulse?.bridgeUrl) || (window.location.origin + '/api/pulse');
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(url).then(() => {
      const btn = document.getElementById('copyPulseApiBtn');
      const prev = btn.textContent;
      btn.textContent = lang === 'zh' ? '已复制 ✓' : 'Copied ✓';
      setTimeout(() => { btn.textContent = prev; }, 1500);
    }).catch(() => {});
  }
});

document.getElementById('langBtn').addEventListener('click', () => {
  lang = lang === 'zh' ? 'en' : 'zh';
  langOverrideUntil = Date.now() + 2500;
  localStorage.setItem('ag_hud_lang', lang);
  if (latestSnapshot && latestSnapshot.config) {
    latestSnapshot.config.lang = lang;
  }
  applyI18n();
  if (latestSnapshot) renderSnapshot(latestSnapshot);
  fetch('/api/config', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ lang })
  }).catch(() => {});
});

document.getElementById('themeBtn').addEventListener('click', () => {
  theme = theme === 'dark' ? 'light' : 'dark';
  localStorage.setItem('ag_hud_theme', theme);
  document.documentElement.dataset.theme = theme;
});

function connectLiveStream() {
  const badge = document.getElementById('liveBadge');
  let pollTimer = null;
  const startPoll = () => {
    badge.textContent = 'LIVE · POLL';
    if (!pollTimer) pollTimer = setInterval(fetchSnapshot, 4000);
  };

  if (typeof EventSource === 'undefined') {
    startPoll();
    return;
  }

  const es = new EventSource('/api/stream');
  es.addEventListener('snapshot', (ev) => {
    badge.textContent = 'LIVE · SSE';
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    try {
      renderSnapshot(JSON.parse(ev.data));
    } catch {}
  });
  es.onerror = () => startPoll();
}

applyI18n();
fetchSnapshot();
connectLiveStream();
