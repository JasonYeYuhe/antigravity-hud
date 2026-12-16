'use strict';

const http = require('http');
const net = require('net');
const path = require('path');
const { pathToFileURL } = require('url');
const { getClientInstallCandidates } = require('./platform');

const DEFAULT_CDP_PORTS = [9223, 9222, 9224, 9229, 9333];

function isPortInUse(port, host = '127.0.0.1', timeoutMs = 250) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ port: Number(port), host });
    let settled = false;
    const finish = (inUse) => {
      if (settled) return;
      settled = true;
      try {
        socket.destroy();
      } catch {}
      resolve(inUse);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
  });
}

async function findAvailableCdpPort(preferredPort = DEFAULT_CDP_PORTS[0], candidatePorts = DEFAULT_CDP_PORTS) {
  const ordered = [];
  for (const p of [Number(preferredPort), ...candidatePorts]) {
    if (Number.isInteger(p) && p >= 1024 && p <= 65535 && !ordered.includes(p)) {
      ordered.push(p);
    }
  }
  for (const port of ordered) {
    if (!(await isPortInUse(port))) {
      return port;
    }
  }
  return ordered[0] || 9223;
}

function fetchJson(url, timeoutMs = 1200) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { timeout: timeoutMs }, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error(`HTTP ${res.statusCode}`));
      }
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        raw += chunk;
      });
      res.on('end', () => {
        try {
          resolve(JSON.parse(raw));
        } catch (err) {
          reject(err);
        }
      });
    });
    req.on('timeout', () => {
      req.destroy(new Error('CDP probe timeout'));
    });
    req.on('error', reject);
  });
}

// The pill carries the HUD's key and shows conversation titles, so it only goes into Antigravity's
// own windows: https://127.0.0.1:<any port>, the IDE's vscode-file://, or files of the installed app.
// A website can have any title, also in Antigravity's built-in browser.
const ANTIGRAVITY_ADDRESS = /^(https:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)|vscode-file:\/\/|app:\/\/)/i;

const APP_FILES = getClientInstallCandidates()
  .map((p) => (p.endsWith('.app') ? p : path.dirname(p)))
  .filter((dir) => /antigravity/i.test(path.basename(dir)))
  .map((dir) => `${pathToFileURL(dir).href}/`);

function isAntigravityPageTarget(target) {
  if (!target || target.type !== 'page' || !target.webSocketDebuggerUrl) return false;
  const url = String(target.url || '');
  const title = String(target.title || '');
  if (!ANTIGRAVITY_ADDRESS.test(url) && !APP_FILES.some((prefix) => url.startsWith(prefix))) return false;
  if (
    title.toLowerCase().includes('antigravity') ||
    url.includes('workbench') ||
    url.includes('index.html') ||
    url.startsWith('file://') ||
    url.startsWith('vscode-file://') ||
    url.startsWith('app://')
  ) {
    return true;
  }
  return false;
}

/**
 * Probe local loopback ports for Electron/Chromium CDP endpoints.
 */
async function discoverCdpTargets(ports = DEFAULT_CDP_PORTS) {
  const results = [];
  await Promise.all(
    ports.map(async (port) => {
      try {
        const list = await fetchJson(`http://127.0.0.1:${port}/json/list`, 900);
        if (!Array.isArray(list)) return;
        for (const item of list) {
          if (isAntigravityPageTarget(item)) {
            results.push({
              port,
              id: item.id,
              title: item.title || '',
              url: item.url || '',
              webSocketDebuggerUrl: item.webSocketDebuggerUrl
            });
          }
        }
      } catch {
        // Port not listening or not CDP
      }
    })
  );
  return results;
}

/**
 * Evaluate a JavaScript expression in a CDP page target using Node's built-in WebSocket.
 */
async function evaluateInTarget(wsUrl, expression, timeoutMs = 4000) {
  if (typeof globalThis.WebSocket !== 'function') {
    throw new Error('Node.js >= 20/22 global WebSocket is required for CDP live injection');
  }
  return new Promise((resolve, reject) => {
    const ws = new globalThis.WebSocket(wsUrl);
    const timer = setTimeout(() => {
      try {
        ws.close();
      } catch {}
      reject(new Error('CDP evaluate timeout'));
    }, timeoutMs);

    ws.addEventListener('open', () => {
      ws.send(
        JSON.stringify({
          id: 1,
          method: 'Runtime.evaluate',
          params: {
            expression,
            returnByValue: true,
            awaitPromise: true
          }
        })
      );
    });

    ws.addEventListener('message', (event) => {
      try {
        const msg = JSON.parse(String(event.data));
        if (msg.id !== 1) return;
        clearTimeout(timer);
        try {
          ws.close();
        } catch {}
        if (msg.error) {
          return reject(new Error(msg.error.message || 'CDP error'));
        }
        if (msg.result && msg.result.exceptionDetails) {
          return reject(new Error(msg.result.exceptionDetails.text || 'CDP evaluation exception'));
        }
        resolve(msg.result && msg.result.result ? msg.result.result.value : undefined);
      } catch (err) {
        clearTimeout(timer);
        reject(err);
      }
    });

    ws.addEventListener('error', (err) => {
      clearTimeout(timer);
      reject(err instanceof Error ? err : new Error('CDP WebSocket error'));
    });
  });
}

module.exports = {
  DEFAULT_CDP_PORTS,
  isPortInUse,
  findAvailableCdpPort,
  discoverCdpTargets,
  evaluateInTarget,
  isAntigravityPageTarget
};
