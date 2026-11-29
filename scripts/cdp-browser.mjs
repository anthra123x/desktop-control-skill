import { spawn } from 'node:child_process';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

export const DEFAULT_CDP_URL = process.env.CDP_URL || 'http://127.0.0.1:9222';

export const VIEWPORT_PRESETS = {
  desktop: { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false },
  laptop: { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false },
  tablet: { width: 768, height: 1024, deviceScaleFactor: 2, mobile: true },
  mobile: { width: 390, height: 844, deviceScaleFactor: 2, mobile: true },
  wide: { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false },
};

const KEY_DEFS = {
  Enter: { key: 'Enter', code: 'Enter', keyCode: 13, windowsVirtualKeyCode: 13 },
  Escape: { key: 'Escape', code: 'Escape', keyCode: 27, windowsVirtualKeyCode: 27 },
  Tab: { key: 'Tab', code: 'Tab', keyCode: 9, windowsVirtualKeyCode: 9 },
  Backspace: { key: 'Backspace', code: 'Backspace', keyCode: 8, windowsVirtualKeyCode: 8 },
  ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40, windowsVirtualKeyCode: 40 },
  ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38, windowsVirtualKeyCode: 38 },
  Space: { key: ' ', code: 'Space', keyCode: 32, windowsVirtualKeyCode: 32 },
};

async function fetchJson(url, options) {
  const res = await fetch(url, options);
  if (!res.ok) {
    throw new Error(`CDP HTTP ${res.status} for ${url}`);
  }
  return res.json();
}

export async function getCdpVersion(cdpUrl = DEFAULT_CDP_URL) {
  return fetchJson(`${cdpUrl}/json/version`);
}

export async function listCdpTargets(cdpUrl = DEFAULT_CDP_URL) {
  const list = await fetchJson(`${cdpUrl}/json/list`);
  return list.filter((t) => t.type === 'page');
}

function findBrowserExecutable() {
  const candidates = [
    process.env.CDP_BROWSER_BIN,
    '/usr/bin/brave',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
  ].filter(Boolean);
  return candidates.find((p) => fsSync.existsSync(p)) || 'brave';
}

export async function ensureCdpBrowser({
  cdpUrl = DEFAULT_CDP_URL,
  launchIfClosed = true,
  timeoutMs = 12000,
} = {}) {
  try {
    const version = await getCdpVersion(cdpUrl);
    return { cdpUrl, version, launched: false };
  } catch {
    if (!launchIfClosed) {
      throw new Error(`CDP endpoint ${cdpUrl} is not reachable and launchIfClosed is false`);
    }
  }

  const parsed = new URL(cdpUrl);
  const port = parsed.port || '9222';
  const bin = findBrowserExecutable();
  const child = spawn(bin, [`--remote-debugging-port=${port}`, '--new-window', 'about:blank'], {
    detached: true,
    stdio: 'ignore',
  });
  child.unref();

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const version = await getCdpVersion(cdpUrl);
      return { cdpUrl, version, launched: true };
    } catch {
      await new Promise((r) => setTimeout(r, 250));
    }
  }

  throw new Error(`Timed out waiting for browser CDP at ${cdpUrl} after spawning ${bin}`);
}

export class CdpTab {
  constructor({ ws, targetId, cdpUrl, previousTabId = null, restorePreviousOnClose = true }) {
    this.ws = ws;
    this.targetId = targetId;
    this.cdpUrl = cdpUrl;
    this.previousTabId = previousTabId;
    this.restorePreviousOnClose = restorePreviousOnClose;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
    this.consoleErrors = [];
    this.httpErrors = [];
    this.failedRequests = [];
    this.requestUrls = new Map();
    this.requestedViewport = null;
    this.closed = false;

    ws.addEventListener('message', (evt) => {
      const msg = JSON.parse(evt.data);
      if (msg.id) {
        const entry = this.pending.get(msg.id);
        if (entry) {
          this.pending.delete(msg.id);
          if (msg.error) entry.reject(new Error(`CDP ${msg.error.code}: ${msg.error.message}`));
          else entry.resolve(msg.result);
        }
        return;
      }

      if (!msg.method) return;
      this.#recordTelemetry(msg.method, msg.params);
      const handlers = this.listeners.get(msg.method);
      if (handlers) {
        for (const fn of handlers) fn(msg.params);
      }
    });
  }

  #recordTelemetry(method, params) {
    if (method === 'Runtime.exceptionThrown') {
      const details = params?.exceptionDetails;
      this.consoleErrors.push(
        details?.exception?.description || details?.text || 'Unhandled runtime exception',
      );
    } else if (method === 'Runtime.consoleAPICalled' && params?.type === 'error') {
      const text = (params.args || []).map((a) => a.value ?? a.description ?? '').join(' ').trim();
      this.consoleErrors.push(text || 'console.error');
    } else if (method === 'Log.entryAdded' && params?.entry?.level === 'error') {
      this.consoleErrors.push(params.entry.text || 'Browser log error');
    } else if (method === 'Network.requestWillBeSent' && params?.requestId) {
      this.requestUrls.set(params.requestId, params.request?.url || '');
    } else if (method === 'Network.responseReceived' && params?.response?.status >= 400) {
      this.httpErrors.push({
        url: params.response.url,
        status: params.response.status,
        statusText: params.response.statusText || '',
      });
    } else if (method === 'Network.loadingFailed' && !params?.canceled) {
      this.failedRequests.push({
        url: this.requestUrls.get(params.requestId) || '',
        errorText: params.errorText || 'Network loading failed',
      });
    }
  }

  on(method, handler) {
    if (!this.listeners.has(method)) this.listeners.set(method, new Set());
    this.listeners.get(method).add(handler);
    return () => this.listeners.get(method)?.delete(handler);
  }

  send(method, params = {}) {
    if (this.closed) {
      return Promise.reject(new Error(`CDP tab ${this.targetId} is already closed`));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      const msg =
        res.exceptionDetails.exception?.description ||
        res.exceptionDetails.text ||
        'Evaluation failed';
      throw new Error(`CDP eval error: ${msg}`);
    }
    return res.result?.value;
  }

  async bringToFront() {
    await this.send('Page.bringToFront');
  }

  async #compensateDesktopViewport() {
    const cfg = this.requestedViewport;
    if (!cfg || cfg.mobile || cfg.exactCssViewport === false) return;
    const actual = await this.eval('({ iw: window.innerWidth, dpr: window.devicePixelRatio || 1 })').catch(
      () => null,
    );
    if (actual && actual.iw > 0 && actual.iw !== cfg.width && actual.dpr > 1) {
      const factor = cfg.width / actual.iw;
      await this.send('Emulation.setDeviceMetricsOverride', {
        width: Math.round(cfg.width * factor),
        height: Math.round(cfg.height * factor),
        deviceScaleFactor: cfg.deviceScaleFactor ?? 1,
        mobile: false,
        scale: 1 / factor,
      });
    }
  }

  async setViewport(presetOrSize) {
    const cfg =
      typeof presetOrSize === 'string' ? VIEWPORT_PRESETS[presetOrSize] : presetOrSize;
    if (!cfg || !cfg.width || !cfg.height) {
      throw new Error(`Invalid viewport preset or dimensions: ${String(presetOrSize)}`);
    }

    this.requestedViewport = cfg;
    await this.send('Emulation.setDeviceMetricsOverride', {
      width: cfg.width,
      height: cfg.height,
      deviceScaleFactor: cfg.deviceScaleFactor ?? 1,
      mobile: Boolean(cfg.mobile),
    });
    await this.send('Emulation.setTouchEmulationEnabled', { enabled: Boolean(cfg.mobile) });
    await this.#compensateDesktopViewport();
  }

  async emulateReducedMotion(enabled = true) {
    await this.send('Emulation.setEmulatedMedia', {
      features: [
        {
          name: 'prefers-reduced-motion',
          value: enabled ? 'reduce' : 'no-preference',
        },
      ],
    });
  }

  async navigate(url, { waitUntil = true, timeoutMs = 25000, settleOptions = {} } = {}) {
    const nav = await this.send('Page.navigate', { url });
    if (nav?.errorText) {
      throw new Error(`Navigation error for ${url}: ${nav.errorText}`);
    }
    if (url && !url.startsWith('about:')) {
      await new Promise((r) => setTimeout(r, 120));
      const href = await this.eval('location.href').catch(() => '');
      if (href === 'about:blank') {
        const retry = await this.send('Page.navigate', { url });
        if (retry?.errorText) {
          throw new Error(`Navigation retry error for ${url}: ${retry.errorText}`);
        }
      }
    }
    if (waitUntil) {
      const state = await this.waitUntilSettled({ timeoutMs, ...settleOptions });
      await this.#compensateDesktopViewport();
      return state;
    }
    return null;
  }

  async reload({ ignoreCache = false, waitUntil = true, timeoutMs = 25000, settleOptions = {} } = {}) {
    await this.send('Page.reload', { ignoreCache });
    if (waitUntil) {
      const state = await this.waitUntilSettled({ timeoutMs, ...settleOptions });
      await this.#compensateDesktopViewport();
      return state;
    }
    return null;
  }

  async waitUntilSettled({
    timeoutMs = 25000,
    minBodyLen = 1,
    stableChecks = 2,
    pollMs = 150,
    postSettleMs = 220,
    loadingSelector = '[aria-busy="true"], [role="progressbar"]',
    loadingTextPattern = null,
  } = {}) {
    const started = Date.now();
    let consecutive = 0;
    let lastState = null;

    while (Date.now() - started < timeoutMs) {
      const state = await this.eval(`(() => {
        const text = document.body?.innerText || '';
        const busyNodes = document.querySelectorAll(${JSON.stringify(loadingSelector)}).length;
        const imgs = Array.from(document.querySelectorAll('img')).filter((img) => {
          const style = getComputedStyle(img);
          return style.display !== 'none' && style.visibility !== 'hidden' && img.getAttribute('src');
        });
        const brokenImgs = imgs.filter((img) => !img.complete || img.naturalWidth === 0).length;
        const pattern = ${loadingTextPattern ? JSON.stringify(loadingTextPattern) : 'null'};
        const matchesLoadingText = pattern ? new RegExp(pattern, 'i').test(text) : false;
        return {
          readyState: document.readyState,
          busyNodes,
          brokenImgs,
          matchesLoadingText,
          bodyLen: text.trim().length,
          path: location.pathname,
          href: location.href,
        };
      })()`);

      lastState = state;
      const clean =
        state.readyState === 'complete' &&
        state.busyNodes === 0 &&
        state.brokenImgs === 0 &&
        !state.matchesLoadingText &&
        state.bodyLen >= minBodyLen;

      if (clean) {
        consecutive += 1;
        if (consecutive >= stableChecks) {
          if (postSettleMs > 0) await new Promise((r) => setTimeout(r, postSettleMs));
          return state;
        }
      } else {
        consecutive = 0;
      }

      await new Promise((r) => setTimeout(r, pollMs));
    }

    throw new Error(
      `Timed out after ${timeoutMs}ms waiting for settled page (${JSON.stringify(lastState)})`,
    );
  }

  async waitForSelector(selector, timeoutMs = 15000) {
    const started = Date.now();
    while (Date.now() < started + timeoutMs) {
      const count = await this.eval(`document.querySelectorAll(${JSON.stringify(selector)}).length`);
      if (count > 0) return count;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`Timed out waiting for selector: ${selector}`);
  }

  async waitForText(needle, timeoutMs = 15000) {
    const started = Date.now();
    while (Date.now() < started + timeoutMs) {
      const found = await this.eval(
        `(document.body?.innerText || '').includes(${JSON.stringify(needle)})`,
      );
      if (found) return true;
      await new Promise((r) => setTimeout(r, 120));
    }
    throw new Error(`Timed out waiting for text: ${needle}`);
  }

  async waitForPath(expectedPath, { timeoutMs = 20000, waitUntil = true, settleOptions = {} } = {}) {
    const started = Date.now();
    const isRegex = expectedPath instanceof RegExp;
    while (Date.now() < started + timeoutMs) {
      const current = await this.eval('location.pathname');
      const ok = isRegex ? expectedPath.test(current) : current === expectedPath;
      if (ok) {
        return waitUntil ? this.waitUntilSettled({ timeoutMs, ...settleOptions }) : current;
      }
      await new Promise((r) => setTimeout(r, 120));
    }
    const current = await this.eval('location.pathname');
    throw new Error(`Timed out waiting for path ${String(expectedPath)}; current=${current}`);
  }

  async clickSelector(selector) {
    const ok = await this.eval(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return false;
      el.scrollIntoView({ block: 'center', inline: 'center' });
      el.click();
      return true;
    })()`);
    if (!ok) throw new Error(`Element not found for click: ${selector}`);
  }

  async clickText(
    needle,
    { selector = 'button, a, [role="button"], [role="tab"]', exact = false } = {},
  ) {
    const ok = await this.eval(`(() => {
      const targetText = ${JSON.stringify(needle)};
      const exactMatch = ${JSON.stringify(exact)};
      const nodes = Array.from(document.querySelectorAll(${JSON.stringify(selector)}));
      const match = nodes.find((el) => {
        if (el.disabled) return false;
        const rect = el.getBoundingClientRect();
        if (rect.width === 0 && rect.height === 0) return false;
        const txt = (el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim();
        return exactMatch ? txt === targetText : txt.includes(targetText);
      });
      if (!match) return false;
      match.scrollIntoView({ block: 'center', inline: 'center' });
      match.click();
      return true;
    })()`);
    if (!ok) throw new Error(`Clickable element with text not found: ${needle}`);
  }

  async clickNav(href, settleOptions = {}) {
    await this.clickSelector(`nav a[href="${href}"], a[href="${href}"]`);
    await new Promise((r) => setTimeout(r, 100));
    return this.waitUntilSettled(settleOptions);
  }

  async fillInput(selectorOrLabel, value) {
    const located = await this.eval(`(() => {
      const q = ${JSON.stringify(selectorOrLabel)};
      const ql = q.toLowerCase();
      let el = null;
      try { el = document.querySelector(q); } catch {}
      if (!el) {
        const inputs = Array.from(document.querySelectorAll('input, textarea'));
        el = inputs.find((i) =>
          (i.getAttribute('aria-label') || '').toLowerCase().includes(ql) ||
          (i.getAttribute('placeholder') || '').toLowerCase().includes(ql) ||
          (i.getAttribute('name') || '').toLowerCase() === ql
        );
      }
      if (!el) {
        const label = Array.from(document.querySelectorAll('label')).find((l) =>
          (l.innerText || l.textContent || '').trim().toLowerCase().includes(ql)
        );
        if (label) {
          const forId = label.getAttribute('for');
          el =
            (forId ? document.getElementById(forId) : null) ||
            label.querySelector('input, textarea') ||
            label.parentElement?.querySelector('input, textarea') ||
            null;
        }
      }
      if (!el) return false;
      el.scrollIntoView({ block: 'center', inline: 'center' });
      el.focus();
      try { if (typeof el.select === 'function') el.select(); } catch {}
      return true;
    })()`);

    if (!located) throw new Error(`Input not found: ${selectorOrLabel}`);

    await this.send('Input.dispatchKeyEvent', {
      type: 'keyDown',
      modifiers: 2,
      key: 'a',
      code: 'KeyA',
      windowsVirtualKeyCode: 65,
    });
    await this.send('Input.dispatchKeyEvent', {
      type: 'keyUp',
      modifiers: 2,
      key: 'a',
      code: 'KeyA',
      windowsVirtualKeyCode: 65,
    });
    await this.pressKey('Backspace');
    if (String(value).length > 0) {
      await this.send('Input.insertText', { text: String(value) });
    }
  }

  async selectOption(selectorOrLabel, valueOrLabel) {
    const ok = await this.eval(`(() => {
      const q = ${JSON.stringify(selectorOrLabel)};
      const ql = q.toLowerCase();
      const wanted = ${JSON.stringify(String(valueOrLabel))};
      let el = null;
      try { el = document.querySelector(q); } catch {}
      if (!el) {
        const selects = Array.from(document.querySelectorAll('select'));
        el = selects.find((s) =>
          (s.getAttribute('aria-label') || '').toLowerCase().includes(ql) ||
          (s.getAttribute('name') || '').toLowerCase() === ql
        );
      }
      if (!el) {
        const label = Array.from(document.querySelectorAll('label')).find((l) =>
          (l.innerText || l.textContent || '').trim().toLowerCase().includes(ql)
        );
        if (label) {
          const forId = label.getAttribute('for');
          el =
            (forId ? document.getElementById(forId) : null) ||
            label.querySelector('select') ||
            label.parentElement?.querySelector('select') ||
            null;
        }
      }
      if (!el) return false;
      const opt = Array.from(el.options).find(
        (o) => o.value === wanted || o.text.trim() === wanted || o.text.includes(wanted)
      );
      if (!opt) return false;
      const proto = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value');
      proto.set.call(el, opt.value);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`);
    if (!ok) throw new Error(`Select/option not found: ${selectorOrLabel} -> ${valueOrLabel}`);
  }

  async pressKey(keyName) {
    const def = KEY_DEFS[keyName] || {
      key: keyName,
      code: keyName,
      keyCode: keyName.length === 1 ? keyName.toUpperCase().charCodeAt(0) : 0,
      windowsVirtualKeyCode: keyName.length === 1 ? keyName.toUpperCase().charCodeAt(0) : 0,
    };
    await this.send('Input.dispatchKeyEvent', { type: 'keyDown', ...def });
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', ...def });
  }

  async pauseMatching(urlPatterns, callback) {
    const pausedIds = [];
    const patterns = urlPatterns.map((urlPattern) => ({ urlPattern }));
    const off = this.on('Fetch.requestPaused', async (params) => {
      pausedIds.push(params.requestId);
    });
    await this.send('Fetch.enable', { patterns });
    try {
      return await callback({
        getPausedCount: () => pausedIds.length,
        continueAll: async () => {
          while (pausedIds.length > 0) {
            const id = pausedIds.shift();
            await this.send('Fetch.continueRequest', { requestId: id }).catch(() => {});
          }
        },
      });
    } finally {
      off();
      while (pausedIds.length > 0) {
        const id = pausedIds.shift();
        await this.send('Fetch.continueRequest', { requestId: id }).catch(() => {});
      }
      await this.send('Fetch.disable').catch(() => {});
    }
  }

  async mockRoute(urlPattern, responder, callback) {
    const off = this.on('Fetch.requestPaused', async (params) => {
      try {
        const res = typeof responder === 'function' ? await responder(params.request) : responder;
        const headers = Object.entries(res.headers || { 'content-type': 'application/json' }).map(
          ([name, value]) => ({ name, value: String(value) }),
        );
        const rawBody =
          typeof res.body === 'string' ? res.body : JSON.stringify(res.body ?? {});
        await this.send('Fetch.fulfillRequest', {
          requestId: params.requestId,
          responseCode: res.status ?? 200,
          responseHeaders: headers,
          body: Buffer.from(rawBody, 'utf8').toString('base64'),
        });
      } catch {
        await this.send('Fetch.continueRequest', { requestId: params.requestId }).catch(() => {});
      }
    });
    await this.send('Fetch.enable', { patterns: [{ urlPattern }] });
    try {
      return await callback();
    } finally {
      off();
      await this.send('Fetch.disable').catch(() => {});
    }
  }

  async inspectMotion(selectors = ['.lobo-view-enter', '.lobo-stagger-item', '.lobo-modal-enter', '.lobo-skeleton']) {
    return this.eval(`(() => {
      const list = ${JSON.stringify(selectors)};
      const metrics = {};
      for (const sel of list) {
        const els = Array.from(document.querySelectorAll(sel));
        const cs = els[0] ? getComputedStyle(els[0]) : null;
        metrics[sel] = {
          count: els.length,
          animationName: cs ? cs.animationName : null,
          animationDuration: cs ? cs.animationDuration : null,
          animationDelay: cs ? cs.animationDelay : null,
          animationTimingFunction: cs ? cs.animationTimingFunction : null,
          transitionProperty: cs ? cs.transitionProperty : null,
          opacity: cs ? cs.opacity : null,
        };
      }
      return {
        visibilityState: document.visibilityState,
        prefersReducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches,
        busyNodes: document.querySelectorAll('[aria-busy="true"]').length,
        metrics,
      };
    })()`);
  }

  async auditPage({ ignoreStatuses = [] } = {}) {
    const domAudit = await this.eval(`(() => {
      const vw = window.innerWidth;
      const docOverflow = Math.max(0, Math.round(document.documentElement.scrollWidth - vw));
      const overflowingElements = [];
      if (docOverflow > 0) {
        for (const el of document.querySelectorAll('body *')) {
          const r = el.getBoundingClientRect();
          if (r.width === 0 || r.height === 0) continue;
          if (r.right > vw + 2) {
            let clipped = false;
            for (let p = el.parentElement; p && p !== document.documentElement; p = p.parentElement) {
              const ox = getComputedStyle(p).overflowX;
              if (ox === 'hidden' || ox === 'clip' || ox === 'auto' || ox === 'scroll') {
                clipped = true;
                break;
              }
            }
            if (!clipped) {
              overflowingElements.push({
                tag: el.tagName.toLowerCase(),
                className: typeof el.className === 'string' ? el.className.slice(0, 60) : '',
                overflowPx: Math.round(r.right - vw),
              });
              if (overflowingElements.length >= 6) break;
            }
          }
        }
      }
      const brokenImages = Array.from(document.querySelectorAll('img'))
        .filter((img) => getComputedStyle(img).display !== 'none' && img.getAttribute('src'))
        .filter((img) => !img.complete || img.naturalWidth === 0)
        .map((img) => img.getAttribute('src'));
      const headings = Array.from(document.querySelectorAll('h1, h2')).map((h) =>
        (h.innerText || '').replace(/\\s+/g, ' ').trim(),
      );
      return {
        url: location.href,
        path: location.pathname,
        title: document.title,
        viewport: { width: vw, height: window.innerHeight },
        visibilityState: document.visibilityState,
        horizontalOverflowPx: docOverflow,
        overflowingElements,
        brokenImages,
        busyNodes: document.querySelectorAll('[aria-busy="true"]').length,
        headings: headings.slice(0, 8),
        textLength: (document.body?.innerText || '').trim().length,
      };
    })()`);

    const ignored = new Set(ignoreStatuses);
    return {
      ...domAudit,
      consoleErrors: [...this.consoleErrors],
      httpErrors: this.httpErrors.filter((e) => !ignored.has(e.status)),
      failedRequests: [...this.failedRequests],
    };
  }

  clearTelemetry() {
    this.consoleErrors = [];
    this.httpErrors = [];
    this.failedRequests = [];
  }

  async screenshot(outPath, { fullPage = false, format = 'png' } = {}) {
    const abs = path.resolve(outPath);
    await fs.mkdir(path.dirname(abs), { recursive: true });
    const params = { format };
    if (fullPage) {
      params.captureBeyondViewport = true;
    }
    const { data } = await this.send('Page.captureScreenshot', params);
    await fs.writeFile(abs, Buffer.from(data, 'base64'));
    return abs;
  }

  async close() {
    if (this.closed) return;
    this.closed = true;
    try {
      this.ws.close();
    } catch {}
    await fetch(`${this.cdpUrl}/json/close/${this.targetId}`, { method: 'PUT' }).catch(() => {});
    if (this.restorePreviousOnClose && this.previousTabId) {
      await fetch(`${this.cdpUrl}/json/activate/${this.previousTabId}`).catch(() => {});
    }
  }
}

export async function openIsolatedTab({
  url = 'about:blank',
  cdpUrl = DEFAULT_CDP_URL,
  launchIfClosed = true,
  activate = true,
  restorePreviousOnClose = true,
  viewport = 'desktop',
  enableDomains = true,
} = {}) {
  await ensureCdpBrowser({ cdpUrl, launchIfClosed });
  const existingPages = await listCdpTargets(cdpUrl).catch(() => []);
  const previousTabId = existingPages[0]?.id ?? null;

  const target = await fetchJson(`${cdpUrl}/json/new?${encodeURIComponent('about:blank')}`, {
    method: 'PUT',
  });

  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', (err) => reject(err.error || new Error('WebSocket error')), {
      once: true,
    });
  });

  const tab = new CdpTab({
    ws,
    targetId: target.id,
    cdpUrl,
    previousTabId,
    restorePreviousOnClose,
  });

  try {
    if (enableDomains) {
      await tab.send('Page.enable');
      await tab.send('Runtime.enable');
      await tab.send('Log.enable');
      await tab.send('Network.enable');
    }
    if (activate) {
      await tab.bringToFront();
    }
    if (viewport) {
      await tab.setViewport(viewport);
    }
    if (url && url !== 'about:blank') {
      await tab.navigate(url, { waitUntil: true });
    }
    return tab;
  } catch (err) {
    await tab.close();
    throw err;
  }
}

export async function withCdpTab(options, fn) {
  const opts = typeof options === 'string' ? { url: options } : options;
  const tab = await openIsolatedTab(opts);
  try {
    return await fn(tab);
  } finally {
    await tab.close();
  }
}
