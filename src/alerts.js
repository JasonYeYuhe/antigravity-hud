'use strict';

const { spawn } = require('child_process');

/**
 * Evaluate snapshot against user alert thresholds (daily budget, context %, cache TTL).
 */
function evaluateAlerts(snapshot, config = {}) {
  const cfg = config.alerts || {};
  if (cfg.enabled === false || !snapshot) return [];

  const alerts = [];
  const todayCost = Number(snapshot.summary?.today?.costUsd || 0);
  const dailyBudget = Number(cfg.dailyBudgetUsd || 0);

  if (dailyBudget > 0 && todayCost >= dailyBudget) {
    alerts.push({
      id: 'daily_budget',
      level: 'crit',
      titleZh: '今日预算已达上限',
      titleEn: 'Daily Budget Reached',
      messageZh: `今日估算费用 $${todayCost.toFixed(2)} 已超过设定的 $${dailyBudget.toFixed(2)} 预算。`,
      messageEn: `Today's estimated spend ($${todayCost.toFixed(2)}) reached your $${dailyBudget.toFixed(2)} daily budget.`
    });
  } else if (dailyBudget > 0 && todayCost >= dailyBudget * 0.8) {
    alerts.push({
      id: 'daily_budget_warn',
      level: 'warn',
      titleZh: '今日预算即将用尽',
      titleEn: 'Daily Budget Near Limit',
      messageZh: `今日估算费用 $${todayCost.toFixed(2)} / $${dailyBudget.toFixed(2)}（${Math.round((todayCost / dailyBudget) * 100)}%）。`,
      messageEn: `Today's spend is $${todayCost.toFixed(2)} / $${dailyBudget.toFixed(2)} (${Math.round((todayCost / dailyBudget) * 100)}%).`
    });
  }

  const active = snapshot.activeSession;
  if (active) {
    const warnPct = Number(cfg.contextWarnPct || 75);
    if (active.contextPct >= Math.max(85, warnPct)) {
      alerts.push({
        id: `context_crit_${active.conversationId}`,
        level: 'crit',
        titleZh: '上下文窗口告急',
        titleEn: 'Context Window Critical',
        messageZh: `会话「${active.title}」上下文已达 ${active.contextPct}%，建议立刻使用 /compact。`,
        messageEn: `Session "${active.title}" is at ${active.contextPct}% context. Consider running /compact.`,
        untitledEn: `The current session is at ${active.contextPct}% context. Consider running /compact.`
      });
    } else if (active.contextPct >= warnPct) {
      alerts.push({
        id: `context_warn_${active.conversationId}`,
        level: 'warn',
        titleZh: '上下文偏高',
        titleEn: 'High Context Usage',
        messageZh: `会话「${active.title}」上下文已达 ${active.contextPct}%（阈值 ${warnPct}%）。`,
        messageEn: `Session "${active.title}" reached ${active.contextPct}% context (threshold ${warnPct}%).`,
        untitledEn: `The current session reached ${active.contextPct}% context (threshold ${warnPct}%).`
      });
    }

    const ch = active.cacheHealth;
    const coolingSec = Number(cfg.cacheCoolingSec || 45);
    if (
      ch &&
      ch.state === 'cooling' &&
      ch.ttlRemainingSec > 0 &&
      ch.ttlRemainingSec <= coolingSec &&
      active.latestContextTokens >= 20000
    ) {
      alerts.push({
        id: `cache_cooling_${active.conversationId}`,
        level: 'warn',
        titleZh: 'Prompt 缓存即将过期',
        titleEn: 'Prompt Cache Expiring Soon',
        messageZh: `缓存剩余约 ${ch.ttlRemainingSec}s，现在追问可复用前置缓存。`,
        messageEn: `Cache expires in ~${ch.ttlRemainingSec}s — send a follow-up now to reuse cached prefix.`
      });
    }
  }

  return alerts;
}

function escapeAppleScript(str) {
  return String(str || '').replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function sendDesktopNotification(title, message, platform = process.platform) {
  try {
    if (platform === 'darwin') {
      const script = `display notification "${escapeAppleScript(message)}" with title "Antigravity HUD" subtitle "${escapeAppleScript(title)}"`;
      spawn('osascript', ['-e', script], { detached: true, stdio: 'ignore' }).unref();
      return true;
    }
    if (platform === 'linux') {
      spawn('notify-send', [`Antigravity HUD — ${title}`, message], { detached: true, stdio: 'ignore' }).unref();
      return true;
    }
    if (platform === 'win32') {
      const ps = `[void][System.Reflection.Assembly]::LoadWithPartialName('System.Windows.Forms');$n=New-Object System.Windows.Forms.NotifyIcon;$n.Icon=[System.Drawing.SystemIcons]::Information;$n.Visible=$true;$n.ShowBalloonTip(4000,'Antigravity HUD - ${String(title).replace(/'/g, "''")}','${String(message).replace(/'/g, "''")}',[System.Windows.Forms.ToolTipIcon]::Info)`;
      spawn('powershell', ['-NoProfile', '-Command', ps], { detached: true, stdio: 'ignore' }).unref();
      return true;
    }
  } catch {
    // non-fatal
  }
  return false;
}

function createAlertNotifier(options = {}) {
  const lastFired = new Map();
  const sender = typeof options.sender === 'function' ? options.sender : sendDesktopNotification;

  return {
    notify(alerts, config = {}, nowMs = Date.now()) {
      const cfg = config.alerts || {};
      if (!cfg.enabled || !cfg.desktopNotifications) return [];
      const cooldownMs = Math.max(10, Number(cfg.cooldownSec || 300)) * 1000;
      const sent = [];

      for (const alert of alerts || []) {
        const prev = lastFired.get(alert.id) || 0;
        if (nowMs - prev < cooldownMs) continue;
        lastFired.set(alert.id, nowMs);
        sender(alert.titleEn, alert.messageEn);
        sent.push(alert);
      }
      return sent;
    }
  };
}

module.exports = {
  evaluateAlerts,
  sendDesktopNotification,
  createAlertNotifier
};
