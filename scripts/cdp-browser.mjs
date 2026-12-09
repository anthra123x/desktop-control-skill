import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  DEFAULT_CDP_URL,
  DEFAULT_MOTION_SELECTORS,
  DEFAULT_TIMEOUTS,
  KEY_DEFS,
  SKILL_DIR,
  VIEWPORT_PRESETS,
  parsePositiveInt,
  parseViewportSpec,
  resolveKeyCombo,
} from './config.mjs';
import { detectDesktop, detectOs, launchBrowser, resolveBrowserExecutable, resolveProfileDir, whichSync } from './platform.mjs';

export {
  DEFAULT_CDP_URL,
  DEFAULT_MOTION_SELECTORS,
  DEFAULT_TIMEOUTS,
  KEY_DEFS,
  SKILL_DIR,
  VIEWPORT_PRESETS,
  parseViewportSpec,
  resolveKeyCombo,
  detectDesktop,
  detectOs,
  resolveBrowserExecutable,
  resolveProfileDir,
  whichSync,
};

/**
 * Shared browser-side DOM lookup snippet injected into Runtime.evaluate calls.
 * Centralizes Shadow DOM piercing and form control resolution across actions.
 */
const DOM_HELPERS_JS = `
const __cdpQueryDeepAll = (selector, root = document, pierce = true) => {
  const out = [];
  const seen = new Set();
  const visit = (scope) => {
    if (!scope || typeof scope.querySelectorAll !== 'function') return;
    try {
      for (const el of scope.querySelectorAll(selector)) {
        if (!seen.has(el)) {
          seen.add(el);
          out.push(el);
        }
      }
    } catch {}
    if (!pierce) return;
    const all = scope.querySelectorAll('*');
    for (const node of all) {
      if (node.shadowRoot) visit(node.shadowRoot);
    }
  };
  visit(root);
  return out;
};

const __cdpQueryDeep = (selector, root = document, pierce = true) => {
  try {
    const direct = root.querySelector(selector);
    if (direct) return direct;
  } catch {}
  if (!pierce) return null;
  const matches = __cdpQueryDeepAll(selector, root, true);
  return matches[0] || null;
};

const __cdpLocateControl = (query, controlSelector, pierce = true) => {
  const q = String(query || '');
  const ql = q.toLowerCase();
  const direct = __cdpQueryDeep(q, document, pierce);
  if (direct) return direct;

  const controls = __cdpQueryDeepAll(controlSelector, document, pierce);
  const byAttr = controls.find((el) =>
    (el.getAttribute('aria-label') || '').toLowerCase().includes(ql) ||
    (el.getAttribute('placeholder') || '').toLowerCase().includes(ql) ||
    (el.getAttribute('name') || '').toLowerCase() === ql
  );
  if (byAttr) return byAttr;

  const labels = __cdpQueryDeepAll('label', document, pierce);
  const label = labels.find((l) => (l.innerText || l.textContent || '').trim().toLowerCase().includes(ql));
  if (!label) return null;

  const forId = label.getAttribute('for');
  if (forId) {
    const root = label.getRootNode();
    const byFor =
      (typeof root?.getElementById === 'function' ? root.getElementById(forId) : null) ||
      document.getElementById(forId);
    if (byFor) return byFor;
  }
  return (
    label.querySelector(controlSelector) ||
    label.parentElement?.querySelector(controlSelector) ||
    null
  );
};
const __cdpWaitScrollStable = () => {
  if (document.visibilityState !== 'visible') return Promise.resolve();
  return new Promise((resolve) => {
    let lastX = window.scrollX;
    let lastY = window.scrollY;
    let stable = 0;
    let frames = 0;
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(safetyTimer);
      resolve();
    };
    const safetyTimer = setTimeout(finish, 180);
    const tick = () => {
      if (done) return;
      frames += 1;
      const dx = Math.abs(window.scrollX - lastX);
      const dy = Math.abs(window.scrollY - lastY);
      lastX = window.scrollX;
      lastY = window.scrollY;
      if (dx < 0.5 && dy < 0.5) stable += 1;
      else stable = 0;
      if (stable >= 2 || frames >= 20) {
        finish();
        return;
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
};
`;

async function fetchJson(url, options = {}) {
  const signal = options.signal || AbortSignal.timeout(10000);
  const res = await fetch(url, { ...options, signal });
  if (!res.ok) {
    throw new Error(`CDP HTTP ${res.status} for ${url}`);
  }
  return res.json();
}

/**
 * Query Chrome DevTools Protocol `/json/version`.
 * @param {string} [cdpUrl]
 */
export async function getCdpVersion(cdpUrl = DEFAULT_CDP_URL) {
  return fetchJson(`${cdpUrl}/json/version`);
}

/**
 * List open page targets exposed by the browser CDP endpoint.
 * @param {string} [cdpUrl]
 */
export async function listCdpTargets(cdpUrl = DEFAULT_CDP_URL) {
  const list = await fetchJson(`${cdpUrl}/json/list`);
  return list.filter((t) => t.type === 'page');
}

/**
 * Ensure a CDP-enabled Chromium/Brave instance is reachable, launching it on an
 * isolated profile if needed. An isolated `--user-data-dir` is mandatory on
 * Chrome/Chromium 136+, which refuses remote debugging on the default profile.
 * @param {{
 *   cdpUrl?: string,
 *   launchIfClosed?: boolean,
 *   timeoutMs?: number,
 *   bin?: string,
 *   profileDir?: string,
 * }} [options]
 */
export async function ensureCdpBrowser({
  cdpUrl = DEFAULT_CDP_URL,
  launchIfClosed = true,
  timeoutMs = DEFAULT_TIMEOUTS.browserLaunch,
  bin = null,
  profileDir = null,
} = {}) {
  try {
    const version = await getCdpVersion(cdpUrl);
    return { cdpUrl, version, launched: false, bin: null, profileDir: null };
  } catch {
    if (!launchIfClosed) {
      throw new Error(`CDP endpoint ${cdpUrl} is not reachable and launchIfClosed is false`);
    }
  }

  const resolved = bin ? { bin, source: 'explicit' } : resolveBrowserExecutable();
  if (!resolved) {
    throw new Error(
      'No supported Chromium-family browser found. Set CDP_BROWSER_BIN to the browser executable ' +
        '(Chrome, Brave, Chromium, or Edge).',
    );
  }

  const launched = await launchBrowser({
    cdpUrl,
    bin: resolved.bin,
    profileDir: profileDir || resolveProfileDir(),
    timeoutMs,
  });

  return {
    cdpUrl,
    version: launched.version,
    launched: true,
    bin: resolved.bin,
    profileDir: launched.userDataDir,
  };
}

async function probeVisibility(wsUrl, timeoutMs) {
  return new Promise((resolve, reject) => {
    let ws = null;
    let settled = false;
    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        ws?.close();
      } catch {}
      if (err) reject(err);
      else resolve(value);
    };
    const timer = setTimeout(() => finish(new Error('visibility probe timed out')), timeoutMs);
    try {
      ws = new WebSocket(wsUrl);
    } catch (err) {
      finish(err);
      return;
    }
    ws.addEventListener('open', () => {
      ws.send(
        JSON.stringify({
          id: 1,
          method: 'Runtime.evaluate',
          params: { expression: 'document.visibilityState', returnByValue: true },
        }),
      );
    });
    ws.addEventListener('message', (event) => {
      try {
        const msg = JSON.parse(typeof event.data === 'string' ? event.data : String(event.data));
        if (msg.id === 1) finish(null, msg.result?.result?.value ?? null);
      } catch {
        // Ignore unrelated or malformed frames.
      }
    });
    ws.addEventListener('error', (event) => finish(event.error || new Error('WebSocket error')));
    ws.addEventListener('close', () => finish(new Error('WebSocket closed')));
  });
}

/**
 * Find the page target that is actually visible (the user's active tab).
 * Falls back to the first page when no tab reports `visible`.
 * @param {string} [cdpUrl]
 * @param {{ timeoutMs?: number }} [options]
 */
export async function detectActivePageId(cdpUrl = DEFAULT_CDP_URL, { timeoutMs = 800 } = {}) {
  const pages = await listCdpTargets(cdpUrl).catch(() => []);
  return detectActivePageIdFrom(pages, timeoutMs);
}

async function detectActivePageIdFrom(pages, timeoutMs = 800) {
  for (const page of pages) {
    if (!page.webSocketDebuggerUrl) continue;
    const state = await probeVisibility(page.webSocketDebuggerUrl, timeoutMs).catch(() => null);
    if (state === 'visible') return page.id;
  }
  return pages[0]?.id ?? null;
}


export class CdpTab {
  static #hostZoomCache = new Map();

  /**
   * @param {{
   *   ws: WebSocket,
   *   targetId: string,
   *   cdpUrl: string,
   *   previousTabId?: string | null,
   *   restorePreviousOnClose?: boolean,
   *   defaultTimeoutMs?: number | null,
   * }} options
   */
  constructor({
    ws,
    targetId,
    cdpUrl,
    previousTabId = null,
    restorePreviousOnClose = true,
    defaultTimeoutMs = null,
    autoHandleDialogs = 'dismiss',
  }) {
    this.ws = ws;
    this.targetId = targetId;
    this.cdpUrl = cdpUrl;
    this.previousTabId = previousTabId;
    this.restorePreviousOnClose = restorePreviousOnClose;
    this.defaultTimeoutMs = parsePositiveInt(defaultTimeoutMs);
    this.autoHandleDialogs = autoHandleDialogs;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
    this.consoleErrors = [];
    this.httpErrors = [];
    this.failedRequests = [];
    this.warnings = [];
    this.dialogs = [];
    this.requestUrls = new Map();
    this.inflightRequests = new Map();
    this.lastNetworkActivityAt = Date.now();
    this.requestedViewport = null;
    this.lastNavigation = null;
    this.closed = false;

    ws.addEventListener('message', (evt) => {
      const msg = JSON.parse(evt.data);
      if (msg.id) {
        const entry = this.pending.get(msg.id);
        if (entry) {
          this.pending.delete(msg.id);
          if (msg.error) {
            entry.reject(new Error(`CDP ${msg.error.code}: ${msg.error.message}`));
          } else {
            entry.resolve(msg.result);
          }
        }
        return;
      }

      if (!msg.method) {
        return;
      }
      this.#recordTelemetry(msg.method, msg.params);
      if (msg.method === 'Page.javascriptDialogOpening') {
        this.#handleJavaScriptDialog(msg.params);
      }
      const handlers = this.listeners.get(msg.method);
      if (handlers) {
        for (const fn of handlers) {
          fn(msg.params);
        }
      }
    });

    ws.addEventListener('close', () => {
      this.#rejectPending(new Error(`CDP WebSocket closed for target ${this.targetId}`));
    });
    ws.addEventListener('error', (err) => {
      this.#rejectPending(err.error || new Error(`CDP WebSocket error for target ${this.targetId}`));
    });
  }

  #handleJavaScriptDialog(params) {
    const record = {
      type: params?.type || 'alert',
      message: params?.message || '',
      defaultPrompt: params?.defaultPrompt || '',
      url: params?.url || '',
    };
    this.dialogs.push(record);
    this.warnings.push(`JS dialog (${record.type}): ${record.message}`);

    if (this.autoHandleDialogs === false) {
      return;
    }
    const accept = this.autoHandleDialogs === 'accept';
    this.send('Page.handleJavaScriptDialog', { accept }).catch(() => {});
  }

  static #isTransientNavError(err) {
    const msg = err instanceof Error ? err.message : String(err);
    return (
      msg.includes('Execution context was destroyed') ||
      msg.includes('Cannot find context with specified id') ||
      msg.includes('Inspected target navigated or closed')
    );
  }

  #rejectPending(err) {
    for (const entry of this.pending.values()) {
      entry.reject(err);
    }
    this.pending.clear();
  }

  #resolveTimeout(overrideMs, key) {
    return overrideMs ?? this.defaultTimeoutMs ?? DEFAULT_TIMEOUTS[key];
  }

  #recordTelemetry(method, params) {
    if (method === 'Runtime.exceptionThrown') {
      const details = params?.exceptionDetails;
      this.consoleErrors.push(
        details?.exception?.description || details?.text || 'Unhandled runtime exception',
      );
      return;
    }

    if (method === 'Runtime.consoleAPICalled' && params?.type === 'error') {
      const text = (params.args || []).map((a) => a.value ?? a.description ?? '').join(' ').trim();
      this.consoleErrors.push(text || 'console.error');
      return;
    }

    if (method === 'Log.entryAdded' && params?.entry?.level === 'error') {
      this.consoleErrors.push(params.entry.text || 'Browser log error');
      return;
    }

    if (method === 'Network.requestWillBeSent' && params?.requestId) {
      const url = params.request?.url || '';
      const type = params.type || 'Other';
      this.requestUrls.set(params.requestId, url);
      if (!url.startsWith('data:') && !url.startsWith('blob:')) {
        this.inflightRequests.set(params.requestId, { url, type });
        this.lastNetworkActivityAt = Date.now();
      }
      return;
    }

    if (method === 'Network.loadingFinished' && params?.requestId) {
      this.inflightRequests.delete(params.requestId);
      this.lastNetworkActivityAt = Date.now();
      return;
    }

    if (method === 'Network.responseReceived' && params?.response?.status >= 400) {
      this.httpErrors.push({
        url: params.response.url,
        status: params.response.status,
        statusText: params.response.statusText || '',
      });
      return;
    }

    if (method === 'Network.loadingFailed' && params?.requestId) {
      this.inflightRequests.delete(params.requestId);
      this.lastNetworkActivityAt = Date.now();
      if (!params.canceled) {
        this.failedRequests.push({
          url: this.requestUrls.get(params.requestId) || '',
          errorText: params.errorText || 'Network loading failed',
        });
      }
    }
  }

  async #formatError(baseMessage) {
    let ctx = null;
    if (!this.closed) {
      ctx = await Promise.race([
        this.eval(
          '({ url: location.href, readyState: document.readyState, vw: window.innerWidth, vh: window.innerHeight })',
        ).catch(() => null),
        new Promise((r) => setTimeout(() => r(null), 500)),
      ]);
    }
    const vp = ctx?.vw
      ? `${ctx.vw}x${ctx.vh}`
      : this.requestedViewport
        ? `${this.requestedViewport.width}x${this.requestedViewport.height}`
        : 'unknown';
    const url = ctx?.url || this.lastNavigation?.url || 'unknown';
    const readyState = ctx?.readyState || 'unknown';
    return `${baseMessage} [url=${url}, viewport=${vp}, readyState=${readyState}]`;
  }

  /**
   * Subscribe to a raw CDP event (`Page.*`, `Network.*`, `Fetch.*`, etc.).
   * @param {string} method
   * @param {(params: any) => void} handler
   * @returns {() => void} Unsubscribe callback.
   */
  on(method, handler) {
    if (!this.listeners.has(method)) {
      this.listeners.set(method, new Set());
    }
    this.listeners.get(method).add(handler);
    return () => this.listeners.get(method)?.delete(handler);
  }

  /**
   * Send a raw CDP protocol command on the target WebSocket.
   * @param {string} method
   * @param {Record<string, any>} [params]
   * @param {{ timeoutMs?: number }} [options]
   */
  send(method, params = {}, { timeoutMs = 30000 } = {}) {
    if (this.closed) {
      return Promise.reject(new Error(`CDP tab ${this.targetId} is already closed`));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      let timer = null;
      const cleanup = () => {
        if (timer) {
          clearTimeout(timer);
        }
      };
      if (timeoutMs > 0) {
        timer = setTimeout(() => {
          if (this.pending.delete(id)) {
            reject(new Error(`CDP command timeout after ${timeoutMs}ms: ${method}`));
          }
        }, timeoutMs);
        timer.unref?.();
      }
      this.pending.set(id, {
        resolve: (val) => {
          cleanup();
          resolve(val);
        },
        reject: (err) => {
          cleanup();
          reject(err);
        },
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  /**
   * Evaluate JavaScript inside the page (awaits Promises, returns JSON-serializable values).
   * @param {string} expression
   */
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
    if (!cfg || cfg.mobile || cfg.exactCssViewport === false) {
      return;
    }
    const actual = await this.eval(
      '({ iw: window.innerWidth, dpr: window.devicePixelRatio || 1 })',
    ).catch(() => null);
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

  /**
   * Emulate a viewport preset (`desktop`, `laptop`, `tablet`, `mobile`, `wide`), `"WxH"`, or `{ width, height }`.
   * @param {string | { width: number, height: number, deviceScaleFactor?: number, mobile?: boolean, exactCssViewport?: boolean }} presetOrSize
   */
  async setViewport(presetOrSize) {
    const cfg = parseViewportSpec(presetOrSize);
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

  /**
   * Toggle `prefers-reduced-motion` media emulation.
   * @param {boolean} [enabled]
   */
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

  /**
   * Navigate the tab to a URL and optionally wait for page settlement.
   * @param {string} url
   * @param {{ waitUntil?: boolean, timeoutMs?: number, settleOptions?: object }} [options]
   */
  async navigate(url, { waitUntil = true, timeoutMs, settleOptions = {} } = {}) {
    const resolvedTimeout = this.#resolveTimeout(timeoutMs, 'navigate');
    const nav = await this.send('Page.navigate', { url });
    if (nav?.errorText) {
      throw new Error(await this.#formatError(`Navigation error for ${url}: ${nav.errorText}`));
    }

    let retried = false;
    if (url && !url.startsWith('about:')) {
      await new Promise((r) => setTimeout(r, 120));
      const href = await this.eval('location.href').catch(() => '');
      if (href === 'about:blank') {
        retried = true;
        this.warnings.push(`navigate(${url}) remained on about:blank after 120ms; issued retry`);
        const retry = await this.send('Page.navigate', { url });
        if (retry?.errorText) {
          throw new Error(
            await this.#formatError(`Navigation retry error for ${url}: ${retry.errorText}`),
          );
        }
      }
    }

    this.lastNavigation = { url, retried, timestamp: Date.now() };

    if (waitUntil) {
      const state = await this.waitUntilSettled({ timeoutMs: resolvedTimeout, ...settleOptions });
      await this.#compensateDesktopViewport();
      return { ...state, retried };
    }
    return null;
  }

  /**
   * Reload the current page and optionally wait until settled.
   * @param {{ ignoreCache?: boolean, waitUntil?: boolean, timeoutMs?: number, settleOptions?: object }} [options]
   */
  async reload({ ignoreCache = false, waitUntil = true, timeoutMs, settleOptions = {} } = {}) {
    const resolvedTimeout = this.#resolveTimeout(timeoutMs, 'navigate');
    await this.send('Page.reload', { ignoreCache });
    if (waitUntil) {
      const state = await this.waitUntilSettled({ timeoutMs: resolvedTimeout, ...settleOptions });
      await this.#compensateDesktopViewport();
      return state;
    }
    return null;
  }

  /**
   * Poll until the document reaches `complete`, visible images finish loading, and busy markers clear.
   */
  async waitUntilSettled({
    timeoutMs,
    minBodyLen = 1,
    stableChecks = 2,
    pollMs = DEFAULT_TIMEOUTS.settledPoll,
    postSettleMs = DEFAULT_TIMEOUTS.postSettle,
    loadingSelector = '[aria-busy="true"], [role="progressbar"]',
    loadingTextPattern = null,
  } = {}) {
    const resolvedTimeout = this.#resolveTimeout(timeoutMs, 'settled');
    const started = Date.now();
    let consecutive = 0;
    let lastState = null;

    while (Date.now() - started < resolvedTimeout) {
      let state;
      try {
        state = await this.eval(`(() => {
          const text = document.body?.innerText || '';
          const busyNodes = document.querySelectorAll(${JSON.stringify(loadingSelector)}).length;
          const imgs = Array.from(document.querySelectorAll('img')).filter((img) => {
            const style = getComputedStyle(img);
            return style.display !== 'none' && style.visibility !== 'hidden' && img.getAttribute('src');
          });
          const brokenImgs = imgs.filter((img) => img.complete && img.naturalWidth === 0).length;
          const pendingImgs = imgs.filter((img) => !img.complete).length;
          const pattern = ${loadingTextPattern ? JSON.stringify(loadingTextPattern) : 'null'};
          const matchesLoadingText = pattern ? new RegExp(pattern, 'i').test(text) : false;
          return {
            readyState: document.readyState,
            busyNodes,
            brokenImgs,
            pendingImgs,
            matchesLoadingText,
            bodyLen: text.trim().length,
            path: location.pathname,
            href: location.href,
          };
        })()`);
      } catch (err) {
        if (CdpTab.#isTransientNavError(err)) {
          consecutive = 0;
          await new Promise((r) => setTimeout(r, pollMs));
          continue;
        }
        throw err;
      }

      lastState = state;
      const clean =
        state.readyState === 'complete' &&
        state.busyNodes === 0 &&
        state.pendingImgs === 0 &&
        !state.matchesLoadingText &&
        state.bodyLen >= minBodyLen;

      if (clean) {
        consecutive += 1;
        if (consecutive >= stableChecks) {
          if (postSettleMs > 0) {
            await new Promise((r) => setTimeout(r, postSettleMs));
          }
          return state;
        }
      } else {
        consecutive = 0;
      }

      await new Promise((r) => setTimeout(r, pollMs));
    }

    throw new Error(
      await this.#formatError(
        `Timed out after ${resolvedTimeout}ms waiting for settled page (${JSON.stringify(lastState)})`,
      ),
    );
  }

  /**
   * Wait until inflight HTTP requests stay at or below `maxInflight` for `idleTimeMs`.
   * Long-lived EventSource/WebSocket streams are excluded by default.
   */
  async waitForNetworkIdle({
    timeoutMs,
    idleTimeMs = 500,
    maxInflight = 0,
    pollMs = 80,
    ignoreUrlPatterns = [],
    ignoreTypes = ['EventSource', 'WebSocket'],
  } = {}) {
    const resolvedTimeout = this.#resolveTimeout(timeoutMs, 'networkIdle');
    const started = Date.now();
    const ignoredTypesSet = new Set(ignoreTypes);
    const ignoreRegexes = ignoreUrlPatterns.map((p) =>
      p instanceof RegExp
        ? p
        : new RegExp(String(p).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\\\*/g, '.*')),
    );

    const activeInflight = () => {
      const remaining = [];
      for (const req of this.inflightRequests.values()) {
        if (ignoredTypesSet.has(req.type)) {
          continue;
        }
        if (ignoreRegexes.some((rx) => rx.test(req.url))) {
          continue;
        }
        remaining.push(req.url);
      }
      return remaining;
    };

    while (Date.now() - started < resolvedTimeout) {
      const remaining = activeInflight();
      const idleElapsed = Date.now() - this.lastNetworkActivityAt;
      if (remaining.length <= maxInflight && idleElapsed >= idleTimeMs) {
        return { inflight: remaining.length, idleElapsedMs: idleElapsed };
      }
      await new Promise((r) => setTimeout(r, pollMs));
    }

    const pendingUrls = activeInflight().slice(0, 5);
    throw new Error(
      await this.#formatError(
        `Timed out after ${resolvedTimeout}ms waiting for network idle (inflight=${JSON.stringify(pendingUrls)})`,
      ),
    );
  }

  async waitForSelector(selector, timeoutMs, { pierce = true } = {}) {
    const resolvedTimeout = this.#resolveTimeout(timeoutMs, 'selector');
    const started = Date.now();
    while (Date.now() < started + resolvedTimeout) {
      try {
        const count = await this.eval(`(() => {
          ${DOM_HELPERS_JS}
          return __cdpQueryDeepAll(${JSON.stringify(selector)}, document, ${Boolean(pierce)}).length;
        })()`);
        if (count > 0) {
          return count;
        }
      } catch (err) {
        if (!CdpTab.#isTransientNavError(err)) {
          throw err;
        }
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(await this.#formatError(`Timed out waiting for selector: ${selector}`));
  }

  async waitForText(needle, timeoutMs) {
    const resolvedTimeout = this.#resolveTimeout(timeoutMs, 'text');
    const started = Date.now();
    while (Date.now() < started + resolvedTimeout) {
      try {
        const found = await this.eval(
          `(document.body?.innerText || '').includes(${JSON.stringify(needle)})`,
        );
        if (found) {
          return true;
        }
      } catch (err) {
        if (!CdpTab.#isTransientNavError(err)) {
          throw err;
        }
      }
      await new Promise((r) => setTimeout(r, DEFAULT_TIMEOUTS.poll));
    }
    throw new Error(await this.#formatError(`Timed out waiting for text: ${needle}`));
  }

  async waitForPath(expectedPath, { timeoutMs, waitUntil = true, settleOptions = {} } = {}) {
    const resolvedTimeout = this.#resolveTimeout(timeoutMs, 'path');
    const started = Date.now();
    const isRegex = expectedPath instanceof RegExp;
    while (Date.now() < started + resolvedTimeout) {
      try {
        const current = await this.eval('location.pathname');
        const ok = isRegex ? expectedPath.test(current) : current === expectedPath;
        if (ok) {
          return waitUntil
            ? this.waitUntilSettled({ timeoutMs: resolvedTimeout, ...settleOptions })
            : current;
        }
      } catch (err) {
        if (!CdpTab.#isTransientNavError(err)) {
          throw err;
        }
      }
      await new Promise((r) => setTimeout(r, DEFAULT_TIMEOUTS.poll));
    }
    const current = await this.eval('location.pathname').catch(() => 'unknown');
    throw new Error(
      await this.#formatError(
        `Timed out waiting for path ${String(expectedPath)}; current=${current}`,
      ),
    );
  }

  async #resolveInputZoom(lm) {
    const reportedZoom = lm?.cssVisualViewport?.zoom || 1;
    let host = '';
    try {
      const href = await this.eval('location.href');
      host = new URL(href).hostname;
    } catch {}

    if (!this.requestedViewport?.mobile) {
      if (host) {
        CdpTab.#hostZoomCache.set(host, reportedZoom);
      }
      return reportedZoom;
    }

    if (host && CdpTab.#hostZoomCache.has(host)) {
      return CdpTab.#hostZoomCache.get(host);
    }

    // Mobile device metrics override masks per-host browser zoom in Page.getLayoutMetrics
    // even though Input.dispatchMouseEvent still multiplies by that host zoom.
    if (host && this.requestedViewport) {
      const cfg = this.requestedViewport;
      await this.send('Emulation.setDeviceMetricsOverride', {
        width: cfg.width,
        height: cfg.height,
        deviceScaleFactor: 1,
        mobile: false,
      }).catch(() => {});
      const probeLm = await this.send('Page.getLayoutMetrics').catch(() => null);
      const probedZoom = probeLm?.cssVisualViewport?.zoom || 1;
      await this.send('Emulation.setDeviceMetricsOverride', {
        width: cfg.width,
        height: cfg.height,
        deviceScaleFactor: cfg.deviceScaleFactor ?? 1,
        mobile: true,
      }).catch(() => {});
      CdpTab.#hostZoomCache.set(host, probedZoom);
      return probedZoom;
    }

    return reportedZoom;
  }

  async #cssPointsToCdp(points) {
    const lm = await this.send('Page.getLayoutMetrics').catch(() => null);
    const vv = lm?.cssVisualViewport || lm?.visualViewport || {};
    const zoom = await this.#resolveInputZoom(lm);
    const scale = vv.scale || 1;
    const offX = vv.offsetX || 0;
    const offY = vv.offsetY || 0;
    return points.map((pt) => ({
      x: Math.round((((pt.x - offX) * scale) / zoom) * 100) / 100,
      y: Math.round((((pt.y - offY) * scale) / zoom) * 100) / 100,
    }));
  }

  async #getElementCenter(selector, { pierce = true } = {}) {
    const rect = await this.eval(`(async () => {
      ${DOM_HELPERS_JS}
      const el = __cdpQueryDeep(${JSON.stringify(selector)}, document, ${Boolean(pierce)});
      if (!el) return { found: false };
      await __cdpWaitScrollStable();
      el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
      const r = el.getBoundingClientRect();
      return {
        found: true,
        width: r.width,
        height: r.height,
        x: r.left + r.width / 2,
        y: r.top + r.height / 2,
      };
    })()`);

    if (!rect?.found) {
      throw new Error(await this.#formatError(`Element not found: ${selector}`));
    }
    if (rect.width <= 0 || rect.height <= 0) {
      throw new Error(
        await this.#formatError(
          `Element has zero bounding box (${rect.width}x${rect.height}): ${selector}`,
        ),
      );
    }
    const [cdpPoint] = await this.#cssPointsToCdp([{ x: rect.x, y: rect.y }]);
    return { x: cdpPoint.x, y: cdpPoint.y, width: rect.width, height: rect.height };
  }

  /**
   * Click an element matched by selector. Pass `{ trusted: true }` for genuine pointer events (`isTrusted: true`).
   * @param {string} selector
   * @param {{ pierce?: boolean, trusted?: boolean }} [options]
   */
  async clickSelector(selector, { pierce = true, trusted = false } = {}) {
    if (trusted) {
      const pos = await this.#getElementCenter(selector, { pierce });
      for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
        await this.send('Input.dispatchMouseEvent', {
          type,
          x: pos.x,
          y: pos.y,
          button: 'left',
          clickCount: type === 'mouseMoved' ? 0 : 1,
          buttons: type === 'mousePressed' ? 1 : 0,
          pointerType: 'mouse',
        });
      }
      return;
    }

    const ok = await this.eval(`(() => {
      ${DOM_HELPERS_JS}
      const el = __cdpQueryDeep(${JSON.stringify(selector)}, document, ${Boolean(pierce)});
      if (!el) return false;
      el.scrollIntoView({ block: 'center', inline: 'center' });
      try {
        if (typeof el.focus === 'function' && (el.tabIndex >= 0 || el.isContentEditable)) {
          el.focus({ preventScroll: true });
        }
      } catch {}
      el.click();
      return true;
    })()`);
    if (!ok) {
      throw new Error(await this.#formatError(`Element not found for click: ${selector}`));
    }
  }

  async clickText(
    needle,
    { selector = 'button, a, [role="button"], [role="tab"]', exact = false, pierce = true } = {},
  ) {
    const ok = await this.eval(`(() => {
      ${DOM_HELPERS_JS}
      const targetText = ${JSON.stringify(needle)};
      const exactMatch = ${JSON.stringify(exact)};
      const nodes = __cdpQueryDeepAll(${JSON.stringify(selector)}, document, ${Boolean(pierce)});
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
    if (!ok) {
      throw new Error(
        await this.#formatError(`Clickable element with text not found: ${needle}`),
      );
    }
  }

  async clickNav(href, settleOptions = {}) {
    await this.clickSelector(`nav a[href="${href}"], a[href="${href}"]`);
    await new Promise((r) => setTimeout(r, 100));
    return this.waitUntilSettled(settleOptions);
  }

  /**
   * Dispatch a real CDP mouseMoved event over the center of an element to activate CSS :hover states/tooltips.
   * @param {string} selector
   * @param {{ delayMs?: number, pierce?: boolean }} [options]
   */
  async hover(selector, { delayMs = 80, pierce = true } = {}) {
    const pos = await this.#getElementCenter(selector, { pierce });
    await this.send('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: pos.x,
      y: pos.y,
      pointerType: 'mouse',
    });
    if (delayMs > 0) {
      await new Promise((r) => setTimeout(r, delayMs));
    }
    return { x: pos.x, y: pos.y };
  }

  /**
   * Scroll the window or a specific scrollable container to coordinates or by relative delta.
   * @param {{ x?: number, y?: number, top?: number, left?: number, deltaX?: number, deltaY?: number, selector?: string, behavior?: 'instant' | 'smooth' | 'auto', pierce?: boolean }} [options]
   */
  async scroll({
    x,
    y,
    top,
    left,
    deltaX,
    deltaY,
    selector,
    behavior = 'instant',
    pierce = true,
  } = {}) {
    const targetTop = top ?? y;
    const targetLeft = left ?? x;
    const res = await this.eval(`(() => {
      ${DOM_HELPERS_JS}
      const sel = ${selector ? JSON.stringify(selector) : 'null'};
      const topVal = ${targetTop !== undefined ? Number(targetTop) : 'null'};
      const leftVal = ${targetLeft !== undefined ? Number(targetLeft) : 'null'};
      const dX = ${deltaX !== undefined ? Number(deltaX) : 'null'};
      const dY = ${deltaY !== undefined ? Number(deltaY) : 'null'};
      const beh = ${JSON.stringify(behavior)};

      if (sel) {
        const el = __cdpQueryDeep(sel, document, ${Boolean(pierce)});
        if (!el) return { found: false };
        if (dX !== null || dY !== null) {
          el.scrollBy({ left: dX ?? 0, top: dY ?? 0, behavior: beh });
        } else if (topVal !== null || leftVal !== null) {
          el.scrollTo({ left: leftVal ?? el.scrollLeft, top: topVal ?? el.scrollTop, behavior: beh });
        } else {
          el.scrollIntoView({ block: 'center', inline: 'center', behavior: beh });
        }
        return {
          found: true,
          scrollX: Math.round(el.scrollLeft),
          scrollY: Math.round(el.scrollTop),
          scrollWidth: el.scrollWidth,
          scrollHeight: el.scrollHeight,
        };
      }

      if (dX !== null || dY !== null) {
        window.scrollBy({ left: dX ?? 0, top: dY ?? 0, behavior: beh });
      } else if (topVal !== null || leftVal !== null) {
        window.scrollTo({ left: leftVal ?? window.scrollX, top: topVal ?? window.scrollY, behavior: beh });
      }
      return {
        found: true,
        scrollX: Math.round(window.scrollX),
        scrollY: Math.round(window.scrollY),
        scrollWidth: document.documentElement.scrollWidth,
        scrollHeight: document.documentElement.scrollHeight,
      };
    })()`);

    if (!res?.found) {
      throw new Error(await this.#formatError(`Scroll target not found: ${selector}`));
    }
    return {
      scrollX: res.scrollX,
      scrollY: res.scrollY,
      scrollWidth: res.scrollWidth,
      scrollHeight: res.scrollHeight,
    };
  }

  /**
   * Simulate pointer drag-and-drop between two selectors using interpolated mouse events.
   * @param {string} fromSelector
   * @param {string} toSelector
   * @param {{ steps?: number, stepDelayMs?: number, pierce?: boolean }} [options]
   */
  async dragAndDrop(fromSelector, toSelector, { steps = 12, stepDelayMs = 15, pierce = true } = {}) {
    const coords = await this.eval(`(async () => {
      ${DOM_HELPERS_JS}
      const fromEl = __cdpQueryDeep(${JSON.stringify(fromSelector)}, document, ${Boolean(pierce)});
      const toEl = __cdpQueryDeep(${JSON.stringify(toSelector)}, document, ${Boolean(pierce)});
      if (!fromEl) return { error: 'from_not_found' };
      if (!toEl) return { error: 'to_not_found' };
      await __cdpWaitScrollStable();
      fromEl.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
      const fr = fromEl.getBoundingClientRect();
      const tr = toEl.getBoundingClientRect();
      return {
        from: { x: fr.left + fr.width / 2, y: fr.top + fr.height / 2, w: fr.width, h: fr.height },
        to: { x: tr.left + tr.width / 2, y: tr.top + tr.height / 2, w: tr.width, h: tr.height },
      };
    })()`);

    if (coords?.error === 'from_not_found') {
      throw new Error(await this.#formatError(`Drag source not found: ${fromSelector}`));
    }
    if (coords?.error === 'to_not_found') {
      throw new Error(await this.#formatError(`Drag target not found: ${toSelector}`));
    }
    if (coords.from.w <= 0 || coords.from.h <= 0 || coords.to.w <= 0 || coords.to.h <= 0) {
      throw new Error(
        await this.#formatError(`Drag element has zero size (${fromSelector} -> ${toSelector})`),
      );
    }

    const totalSteps = Math.max(1, Math.round(steps));
    const [from, to] = await this.#cssPointsToCdp([coords.from, coords.to]);

    await this.send('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: from.x,
      y: from.y,
      pointerType: 'mouse',
    });
    await this.send('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x: from.x,
      y: from.y,
      button: 'left',
      clickCount: 1,
      buttons: 1,
      pointerType: 'mouse',
    });

    for (let step = 1; step <= totalSteps; step += 1) {
      const ratio = step / totalSteps;
      await this.send('Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        x: from.x + (to.x - from.x) * ratio,
        y: from.y + (to.y - from.y) * ratio,
        button: 'left',
        buttons: 1,
        pointerType: 'mouse',
      });
      if (stepDelayMs > 0) {
        await new Promise((r) => setTimeout(r, stepDelayMs));
      }
    }

    await this.send('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x: to.x,
      y: to.y,
      button: 'left',
      clickCount: 1,
      buttons: 0,
      pointerType: 'mouse',
    });

    return {
      from: { x: Math.round(from.x), y: Math.round(from.y) },
      to: { x: Math.round(to.x), y: Math.round(to.y) },
      steps: totalSteps,
    };
  }

  /**
   * Focus and replace value inside an input, textarea, contenteditable element, or open Shadow DOM control.
   */
  async fillInput(selectorOrLabel, value, { pierce = true } = {}) {
    const info = await this.eval(`(() => {
      ${DOM_HELPERS_JS}
      const el = __cdpLocateControl(
        ${JSON.stringify(selectorOrLabel)},
        'input, textarea, [contenteditable="true"], [contenteditable=""]',
        ${Boolean(pierce)},
      );
      if (!el) return { found: false };
      el.scrollIntoView({ block: 'center', inline: 'center' });
      el.focus();
      const isContentEditable = Boolean(el.isContentEditable);
      if (isContentEditable) {
        const range = document.createRange();
        range.selectNodeContents(el);
        const sel = window.getSelection();
        if (sel) {
          sel.removeAllRanges();
          sel.addRange(range);
        }
      } else {
        try { if (typeof el.select === 'function') el.select(); } catch {}
      }
      return { found: true, isContentEditable };
    })()`);

    if (!info?.found) {
      throw new Error(await this.#formatError(`Input not found: ${selectorOrLabel}`));
    }

    if (!info.isContentEditable) {
      await this.pressKey('Control+a');
    }
    await this.pressKey('Backspace');
    if (String(value).length > 0) {
      await this.send('Input.insertText', { text: String(value) });
    }
  }

  async selectOption(selectorOrLabel, valueOrLabel, { pierce = true } = {}) {
    const ok = await this.eval(`(() => {
      ${DOM_HELPERS_JS}
      const wanted = ${JSON.stringify(String(valueOrLabel))};
      const el = __cdpLocateControl(${JSON.stringify(selectorOrLabel)}, 'select', ${Boolean(pierce)});
      if (!el || el.tagName !== 'SELECT') return false;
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
    if (!ok) {
      throw new Error(
        await this.#formatError(`Select/option not found: ${selectorOrLabel} -> ${valueOrLabel}`),
      );
    }
  }

  /**
   * Attach one or more local files to a file input (supports open Shadow DOM).
   * @param {string} selector
   * @param {string | string[]} filePaths
   * @param {{ pierce?: boolean }} [options]
   */
  async uploadFile(selector, filePaths, { pierce = true } = {}) {
    const list = (Array.isArray(filePaths) ? filePaths : [filePaths]).map((p) => path.resolve(p));
    if (list.length === 0) {
      throw new Error('uploadFile requires at least one file path');
    }
    for (const filePath of list) {
      if (!fsSync.existsSync(filePath)) {
        throw new Error(`Upload file does not exist: ${filePath}`);
      }
    }

    const remote = await this.send('Runtime.evaluate', {
      expression: `(() => {
        ${DOM_HELPERS_JS}
        return __cdpQueryDeep(${JSON.stringify(selector)}, document, ${Boolean(pierce)});
      })()`,
      returnByValue: false,
    });

    const objectId = remote.result?.objectId;
    if (!objectId || remote.result?.subtype === 'null') {
      throw new Error(await this.#formatError(`File input not found: ${selector}`));
    }

    await this.send('DOM.enable');
    await this.send('DOM.getDocument', { depth: 0, pierce: Boolean(pierce) });
    const { nodeId } = await this.send('DOM.requestNode', { objectId });
    await this.send('Runtime.releaseObject', { objectId }).catch(() => {});

    if (!nodeId) {
      throw new Error(
        await this.#formatError(`Could not resolve DOM nodeId for file input: ${selector}`),
      );
    }

    await this.send('DOM.setFileInputFiles', { nodeId, files: list });
    return list;
  }

  /**
   * Dispatch keyDown + keyUp for a named key or modifier chord (e.g. "Enter", "ArrowLeft", "Control+a", "F5").
   * @param {string} keyName
   */
  async pressKey(keyName) {
    const { def, modifiers } = resolveKeyCombo(keyName);
    const baseDown = {
      type: 'keyDown',
      key: def.key,
      code: def.code,
      keyCode: def.keyCode,
      windowsVirtualKeyCode: def.windowsVirtualKeyCode,
      modifiers,
    };
    // Omit text payload when Control/Alt/Meta (bits 1|2|4) are held so shortcuts do not insert stray text.
    if (def.text && (modifiers & 7) === 0) {
      baseDown.text = def.text;
    }

    await this.send('Input.dispatchKeyEvent', baseDown);
    await this.send('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: def.key,
      code: def.code,
      keyCode: def.keyCode,
      windowsVirtualKeyCode: def.windowsVirtualKeyCode,
      modifiers,
    });
  }

  /**
   * Read cookies scoped to the current page (or explicit URL list).
   * @param {{ urls?: string[] }} [options]
   */
  async getCookies({ urls } = {}) {
    const params = urls ? { urls } : {};
    const res = await this.send('Network.getCookies', params);
    return res.cookies || [];
  }

  /**
   * Set a cookie for the current page URL (unless `url` or `domain` is explicitly provided).
   * @param {Record<string, any>} cookie
   */
  async setCookie(cookie) {
    if (!cookie || !cookie.name) {
      throw new Error('setCookie requires an object with at least { name, value }');
    }
    const payload = { value: '', ...cookie };
    if (!payload.url && !payload.domain) {
      payload.url = await this.eval('location.href');
    }
    const res = await this.send('Network.setCookie', payload);
    if (!res?.success) {
      throw new Error(await this.#formatError(`Failed to set cookie: ${cookie.name}`));
    }
    return true;
  }

  /**
   * Delete a specific cookie matching `name` within the current page (or provided `url`/`domain`).
   */
  async deleteCookie(name, { url, domain, path: cookiePath } = {}) {
    if (!name) {
      throw new Error('deleteCookie requires cookie name');
    }
    const params = { name };
    if (url) {
      params.url = url;
    } else if (domain) {
      params.domain = domain;
    } else {
      params.url = await this.eval('location.href');
    }
    if (cookiePath) {
      params.path = cookiePath;
    }
    await this.send('Network.deleteCookies', params);
  }

  /**
   * Clear ONLY cookies visible to the current page/urls (never wipes unrelated user sessions globally).
   * @param {{ urls?: string[] }} [options]
   */
  async clearCookies({ urls } = {}) {
    const cookies = await this.getCookies({ urls });
    for (const c of cookies) {
      await this.send('Network.deleteCookies', {
        name: c.name,
        domain: c.domain,
        path: c.path,
      });
    }
    return cookies.length;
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

  /**
   * Inspect computed animations, transitions, Web Animations count, and reduced-motion state.
   * @param {string[]} [selectors]
   */
  async inspectMotion(selectors = DEFAULT_MOTION_SELECTORS) {
    return this.eval(`(() => {
      const list = ${JSON.stringify(selectors)};
      const metrics = {};
      for (const sel of list) {
        let els = [];
        try { els = Array.from(document.querySelectorAll(sel)); } catch {}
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
        activeWebAnimations: typeof document.getAnimations === 'function' ? document.getAnimations().length : 0,
        metrics,
      };
    })()`);
  }

  /**
   * Audit DOM overflow, broken images, busy nodes, headings, text length, and collected network/console errors.
   */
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
      warnings: [...this.warnings],
      dialogs: [...this.dialogs],
    };
  }

  clearTelemetry() {
    this.consoleErrors = [];
    this.httpErrors = [];
    this.failedRequests = [];
    this.warnings = [];
    this.dialogs = [];
  }

  async screenshot(outPath, { fullPage = false, format = 'png', quality, clip } = {}) {
    const abs = path.resolve(outPath);
    await fs.mkdir(path.dirname(abs), { recursive: true });
    const params = { format };
    if (fullPage || clip) {
      params.captureBeyondViewport = true;
    }
    if (format === 'jpeg' && quality !== undefined) {
      params.quality = quality;
    }
    if (clip) {
      params.clip = { scale: 1, ...clip };
    }
    const { data } = await this.send('Page.captureScreenshot', params);
    await fs.writeFile(abs, Buffer.from(data, 'base64'));
    return abs;
  }

  /**
   * Capture a screenshot tightly clipped to a selector's bounding box (accounts for page scroll and zoom).
   * @param {string} selector
   * @param {string} outPath
   * @param {{ format?: 'png' | 'jpeg' | 'webp', quality?: number, pierce?: boolean }} [options]
   */
  async screenshotSelector(selector, outPath, { format = 'png', quality, pierce = true } = {}) {
    const box = await this.eval(`(async () => {
      ${DOM_HELPERS_JS}
      const el = __cdpQueryDeep(${JSON.stringify(selector)}, document, ${Boolean(pierce)});
      if (!el) return null;
      await __cdpWaitScrollStable();
      el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
      const r = el.getBoundingClientRect();
      return {
        x: r.left + window.scrollX,
        y: r.top + window.scrollY,
        width: r.width,
        height: r.height,
      };
    })()`);

    if (!box || box.width <= 0 || box.height <= 0) {
      throw new Error(await this.#formatError(`Cannot capture element screenshot for selector: ${selector}`));
    }

    const lm = await this.send('Page.getLayoutMetrics').catch(() => null);
    const zoom = lm?.cssVisualViewport?.zoom || 1;
    const clip = {
      x: Math.max(0, box.x * zoom),
      y: Math.max(0, box.y * zoom),
      width: box.width * zoom,
      height: box.height * zoom,
      scale: 1,
    };
    return this.screenshot(outPath, { format, quality, clip });
  }

  async close() {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.#rejectPending(new Error(`CDP tab ${this.targetId} closed`));
    try {
      this.ws.close();
    } catch {}
    await fetch(`${this.cdpUrl}/json/close/${this.targetId}`, { method: 'PUT' }).catch(() => {});
    if (this.restorePreviousOnClose && this.previousTabId) {
      await fetch(`${this.cdpUrl}/json/activate/${this.previousTabId}`).catch(() => {});
    }
  }
}

/**
 * Open an isolated browser tab (starting at `about:blank` before enabling telemetry domains).
 */
export async function openIsolatedTab({
  url = 'about:blank',
  cdpUrl = DEFAULT_CDP_URL,
  launchIfClosed = true,
  activate = true,
  restorePreviousOnClose = true,
  viewport = 'desktop',
  enableDomains = true,
  defaultTimeoutMs = null,
  autoHandleDialogs = 'dismiss',
} = {}) {
  await ensureCdpBrowser({
    cdpUrl,
    launchIfClosed,
    timeoutMs: parsePositiveInt(defaultTimeoutMs) ?? DEFAULT_TIMEOUTS.browserLaunch,
  });
  const existingPages = await listCdpTargets(cdpUrl).catch(() => []);
  const previousTabId = restorePreviousOnClose ? await detectActivePageIdFrom(existingPages) : null;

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
    defaultTimeoutMs,
    autoHandleDialogs,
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

/**
 * Run a callback inside an isolated tab that always closes and restores user focus in `finally`.
 * @template T
 * @param {string | object} options
 * @param {(tab: CdpTab) => Promise<T>} fn
 * @returns {Promise<T>}
 */
export async function withCdpTab(options, fn) {
  const opts = typeof options === 'string' ? { url: options } : options;
  const tab = await openIsolatedTab(opts);
  try {
    return await fn(tab);
  } finally {
    await tab.close();
  }
}
