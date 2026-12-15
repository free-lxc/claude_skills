'use strict';
/**
 * 共用底层：无头 Chrome + CDP，在同花顺页面同源上下文里发请求。
 *
 * 为什么必须走浏览器：t.10jqka.com.cn 对裸 curl 一律 403（Nginx forbidden），
 * 且 GET 会跳 chameleon 验证页；只有在同源页面里 fetch 才能自动带上 v cookie。
 */
const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');

const CHROME_CANDIDATES = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
];

function findChrome() {
  const env = process.env.THS_CHROME;
  if (env && fs.existsSync(env)) return env;
  for (const c of CHROME_CANDIDATES) if (fs.existsSync(c)) return c;
  return null;
}

function requireWs() {
  try { return require('ws'); } catch (e) { /* fallthrough */ }
  const g = path.join('/usr/local/lib/node_modules', 'ws');
  if (fs.existsSync(g)) return require(g);
  throw new Error(
    '缺少 npm 包 ws。请先安装：npm i -g ws\n' +
    '运行脚本时设置 NODE_PATH=$(npm root -g)'
  );
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function httpJSON(url, method = 'GET') {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method }, (res) => {
      let b = '';
      res.on('data', (d) => (b += d));
      res.on('end', () => { try { resolve(JSON.parse(b)); } catch (e) { reject(e); } });
    });
    req.on('error', reject);
    req.end();
  });
}

class CDP {
  constructor(ws) {
    this.ws = ws; this.id = 0; this.pending = new Map();
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString());
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
      }
    });
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => {
        if (this.pending.has(id)) { this.pending.delete(id); reject(new Error('timeout ' + method)); }
      }, 600000);
    });
  }
}

/**
 * 打开同花顺页面，返回 { cdp, close }。
 * pageUrl 必须是同花顺域名下的页面（用于拿到同源上下文）。
 */
async function openThsPage(pageUrl, { port = 9360, waitMs = 6000 } = {}) {
  const chrome = findChrome();
  if (!chrome) throw new Error('找不到 Chrome，可用 THS_CHROME=/path/to/chrome 指定');
  const WebSocket = requireWs();
  const profile = path.join(os.tmpdir(), 'ths_cdp_' + port + '_' + process.pid);

  fs.rmSync(profile, { recursive: true, force: true });
  const proc = spawn(chrome, [
    '--headless=new', `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check',
    '--disable-gpu', '--disable-blink-features=AutomationControlled',
    '--window-size=1400,1000', 'about:blank',
  ], { stdio: 'ignore' });

  let v = null;
  for (let i = 0; i < 60; i++) {
    try { v = await httpJSON(`http://127.0.0.1:${port}/json/version`); break; } catch { await sleep(500); }
  }
  if (!v) { proc.kill(); throw new Error('Chrome 启动失败'); }

  const target = await httpJSON(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(pageUrl)}`, 'PUT');
  const ws = new WebSocket(target.webSocketDebuggerUrl, { perMessageDeflate: false, maxPayload: 600e6 });
  await new Promise((res, rej) => { ws.on('open', res); ws.on('error', rej); });
  const cdp = new CDP(ws);
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Page.navigate', { url: pageUrl });
  await sleep(waitMs);

  const close = () => { try { ws.close(); } catch {} try { proc.kill(); } catch {} try { fs.rmSync(profile, { recursive: true, force: true }); } catch {} };
  return { cdp, close };
}

/** 在页面上下文里跑一个 async 函数，返回其 JSON 值 */
async function evalAsync(cdp, expr, timeout = 1800000) {
  const r = await cdp.send('Runtime.evaluate', {
    expression: expr, awaitPromise: true, returnByValue: true, timeout,
  });
  if (!r.result || r.result.value === undefined) {
    throw new Error('页面内执行失败: ' + JSON.stringify(r.exceptionDetails || {}).slice(0, 600));
  }
  return r.result.value;
}

function parseArgs(argv) {
  const out = { _: [] };
  for (const a of argv) {
    if (a.startsWith('--')) {
      const m = a.slice(2).split('=');
      out[m[0]] = m.length > 1 ? m.slice(1).join('=') : 'true';
    } else out._.push(a);
  }
  return out;
}

module.exports = { findChrome, requireWs, sleep, httpJSON, CDP, openThsPage, evalAsync, parseArgs };
