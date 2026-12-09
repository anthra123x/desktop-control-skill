#!/usr/bin/env node
import path from 'node:path';
import { isMainModule } from './env.mjs';
import {
  DEFAULT_CDP_URL,
  DEFAULT_TIMEOUTS,
  ensureCdpBrowser,
  listCdpTargets,
  withCdpTab,
} from './cdp-browser.mjs';
import { parsePositiveInt } from './config.mjs';
import { collectDoctorReport } from './doctor.mjs';

const BOOLEAN_FLAGS = new Set([
  'launch',
  'probe',
  'mobile',
  'desktop-only',
  'full-page',
  'reduced-motion',
  'background',
  'compact',
  'exact',
  'submit',
  'wait-idle',
  'network-idle',
  'help',
]);

/**
 * Parse CLI tokens supporting `--flag value`, `--flag=value`, boolean flags, and `--` separator.
 * @param {string[]} argv
 */
export function parseArgs(argv) {
  const args = { _: [] };
  let stopFlags = false;

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (stopFlags) {
      args._.push(token);
      continue;
    }
    if (token === '--') {
      stopFlags = true;
      continue;
    }
    if (!token.startsWith('--')) {
      args._.push(token);
      continue;
    }

    const eqIdx = token.indexOf('=');
    if (eqIdx !== -1) {
      const key = token.slice(2, eqIdx);
      const rawVal = token.slice(eqIdx + 1);
      if (BOOLEAN_FLAGS.has(key)) {
        args[key] = rawVal !== 'false' && rawVal !== '0';
      } else {
        args[key] = rawVal;
      }
      continue;
    }

    const key = token.slice(2);
    if (BOOLEAN_FLAGS.has(key)) {
      args[key] = true;
      continue;
    }

    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) {
      args[key] = true;
    } else {
      args[key] = next;
      i += 1;
    }
  }
  return args;
}

export function resolveTimeoutArg(args) {
  if (args.timeout === undefined) {
    return null;
  }
  const parsed = parsePositiveInt(args.timeout);
  if (!parsed) {
    throw new Error(`Invalid --timeout value "${args.timeout}": expected positive integer ms`);
  }
  return parsed;
}

export function resolveSingleViewport(args) {
  if (args.viewport && args.viewport !== true) {
    return String(args.viewport);
  }
  return args.mobile ? 'mobile' : 'desktop';
}

export function resolveAuditViewports(args) {
  if (args.viewport && args.viewport !== true) {
    return String(args.viewport)
      .split(',')
      .map((v) => v.trim())
      .filter(Boolean);
  }
  if (args['desktop-only']) {
    return ['desktop'];
  }
  return args.mobile ? ['desktop', 'mobile'] : ['desktop'];
}

function formatJson(data, compact) {
  return compact ? JSON.stringify(data) : JSON.stringify(data, null, 2);
}

function printResult(args, data) {
  console.log(formatJson(data, Boolean(args.compact)));
}

function usage() {
  console.error(`Usage: cdp-cli.mjs <command> [options]

Global Options:
  --cdp-url <url>                         Override CDP endpoint (default: $CDP_URL or http://127.0.0.1:9222)
  --timeout <ms>                          Override wait/navigation timeout in milliseconds
  --compact                               Emit compact single-line JSON output
  --background                            Keep tab backgrounded (do not call bringToFront)
  --viewport <preset|WxH>                 Viewport preset (desktop,laptop,tablet,mobile,wide) or WxH

Commands:
  doctor [--probe] [--launch]             Report OS, browser, desktop backend, tools, and capabilities
  status [--launch]                       Check CDP browser endpoint and open page count
  tabs                                    List open browser page targets (read-only)
  audit <url> [options]                   Audit URL / routes for errors, overflow, images, screenshots
    --routes "/,/login"                   Comma-separated paths relative to <url> origin
    --viewport "desktop,mobile"           Comma-separated viewports (overrides --mobile)
    --mobile                              Also run mobile (390x844) audit
    --desktop-only                        Skip mobile audit (default)
    --full-page                           Capture full scrollable height
    --out-dir <dir>                       Save PNG screenshots into directory
    --reduced-motion                      Emulate prefers-reduced-motion: reduce
    --wait-idle                           Wait for network idle after load on each route
  screenshot <url> --out <png> [options]  Capture PNG screenshot of page or --selector element
    --selector <css>                      Clip screenshot to element bounding box
    --full-page                           Capture full scrollable height
    --reduced-motion                      Emulate prefers-reduced-motion: reduce
    --wait-idle                           Wait for network idle before capture
  skeleton <url> --match <pattern>        Pause matching network calls to verify loading skeletons
    --out <png>                           Optional PNG output while paused
  wait <url> [options]                    Wait for page conditions and capture optional screenshot
    --selector <css>                      Wait until CSS selector matches
    --text <needle>                       Wait until text appears in document body
    --path <pathname>                     Wait until location.pathname matches
    --network-idle                        Wait until inflight HTTP requests settle
    --out <png>                           Optional PNG output after wait
  click <url> [options]                   Click an element and inspect resulting state
    --selector <css> | --text <needle>    Target element by CSS selector or visible text
    --exact                               Match exact text when using --text
    --wait-path <pathname>                Wait for path after click
    --wait-text <needle>                  Wait for text after click
    --wait-selector <css>                 Wait for selector after click
    --wait-idle                           Wait for network idle after click
    --out <png>                           Optional PNG output after click
  fill <url> [options]                    Fill form control/contenteditable and optionally submit
    --target <q> | --label <q> | --selector <css>  Target input by selector, label, placeholder, or name
    --value <text>                        Text value to insert (empty string allowed via --value="")
    --submit                              Press Enter after filling
    --click-text <needle>                 Click button/link matching text after filling
    --click-selector <css>                Click selector after filling
    --wait-path <pathname>                Wait for path after action
    --wait-text <needle>                  Wait for text after action
    --wait-idle                           Wait for network idle after action
    --out <png>                           Optional PNG output after action
  eval <url> "<js>" [options]             Evaluate JS in settled isolated tab
    --out <png> [--full-page]             Optional PNG output after evaluation`);
}

function commonTabOptions(args, url = 'about:blank') {
  return {
    cdpUrl: args['cdp-url'] || DEFAULT_CDP_URL,
    url,
    viewport: resolveSingleViewport(args),
    activate: !Boolean(args.background),
    defaultTimeoutMs: resolveTimeoutArg(args),
  };
}

async function applyPostWaitAndCapture(tab, args) {
  const timeoutMs = resolveTimeoutArg(args);
  if (args['wait-path']) {
    await tab.waitForPath(String(args['wait-path']), { timeoutMs });
  }
  if (args['wait-selector']) {
    await tab.waitForSelector(String(args['wait-selector']), timeoutMs ?? undefined);
  }
  if (args['wait-text']) {
    await tab.waitForText(String(args['wait-text']), timeoutMs ?? undefined);
  }
  if (args['wait-idle'] || args['network-idle']) {
    await tab.waitForNetworkIdle({ timeoutMs: timeoutMs ?? undefined });
  }
  const screenshot = args.out
    ? await tab.screenshot(String(args.out), { fullPage: Boolean(args['full-page']) })
    : null;
  const state = await tab.eval('({ url: location.href, path: location.pathname, title: document.title })');
  return {
    ...state,
    screenshot,
    telemetry: {
      consoleErrors: tab.consoleErrors,
      httpErrors: tab.httpErrors,
      failedRequests: tab.failedRequests,
    },
  };
}

async function cmdDoctor(args) {
  const cdpUrl = args['cdp-url'] || DEFAULT_CDP_URL;
  const report = collectDoctorReport({ cdpUrl });

  if (args.probe || args.launch) {
    try {
      const info = await ensureCdpBrowser({
        cdpUrl,
        launchIfClosed: Boolean(args.launch),
        timeoutMs: resolveTimeoutArg(args) ?? DEFAULT_TIMEOUTS.browserLaunch,
      });
      report.cdp = {
        reachable: true,
        launched: info.launched,
        bin: info.bin ?? report.browser.bin,
        profileDir: info.profileDir ?? null,
        browserVersion: info.version?.Browser ?? null,
      };
    } catch (err) {
      report.cdp = {
        reachable: false,
        launched: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  printResult(args, report);
}

async function cmdStatus(args) {
  const timeoutMs = resolveTimeoutArg(args) ?? DEFAULT_TIMEOUTS.browserLaunch;
  const info = await ensureCdpBrowser({
    cdpUrl: args['cdp-url'] || DEFAULT_CDP_URL,
    launchIfClosed: Boolean(args.launch),
    timeoutMs,
  });
  const pages = await listCdpTargets(info.cdpUrl);
  printResult(args, { ...info, openTabs: pages.length });
}

async function cmdTabs(args) {
  const cdpUrl = args['cdp-url'] || DEFAULT_CDP_URL;
  const pages = await listCdpTargets(cdpUrl);
  printResult(
    args,
    pages.map((p) => ({ id: p.id, title: p.title, url: p.url })),
  );
}

async function cmdAudit(args) {
  const baseUrl = args._[1];
  if (!baseUrl) {
    usage();
    process.exit(1);
  }
  const cdpUrl = args['cdp-url'] || DEFAULT_CDP_URL;
  const defaultTimeoutMs = resolveTimeoutArg(args);
  const parsedBase = new URL(baseUrl);
  const routes = args.routes
    ? String(args.routes)
        .split(',')
        .map((r) => r.trim())
        .filter(Boolean)
    : [parsedBase.pathname + parsedBase.search];

  const viewports = resolveAuditViewports(args);
  const fullPage = Boolean(args['full-page']);
  const outDir = args['out-dir'] ? path.resolve(String(args['out-dir'])) : null;
  const reducedMotion = Boolean(args['reduced-motion']);
  const waitIdle = Boolean(args['wait-idle']);
  const activate = !Boolean(args.background);

  const report = await withCdpTab(
    {
      cdpUrl,
      url: 'about:blank',
      activate,
      launchIfClosed: true,
      viewport: viewports[0] || 'desktop',
      defaultTimeoutMs,
    },
    async (tab) => {
      if (reducedMotion) {
        await tab.emulateReducedMotion(true);
      }

      const results = [];
      for (const vp of viewports) {
        await tab.setViewport(vp);
        for (const route of routes) {
          const targetUrl = route.startsWith('http')
            ? route
            : new URL(route, parsedBase.origin).toString();
          tab.clearTelemetry();
          await tab.navigate(targetUrl, { waitUntil: true });
          if (waitIdle) {
            await tab.waitForNetworkIdle();
          }
          const audit = await tab.auditPage();
          const slug =
            (route === '/' ? 'home' : route.replace(/[^a-z0-9]+/gi, '_').replace(/^_|_$/g, '')) ||
            'page';
          let screenshot = null;
          if (outDir) {
            screenshot = await tab.screenshot(path.join(outDir, `${vp}_${slug}.png`), { fullPage });
          }
          results.push({ viewportPreset: vp, route, screenshot, ...audit });
        }
      }
      return results;
    },
  );

  printResult(args, report);
}

async function cmdScreenshot(args) {
  const url = args._[1];
  const outPath = args.out;
  if (!url || !outPath || outPath === true) {
    usage();
    process.exit(1);
  }
  const timeoutMs = resolveTimeoutArg(args);
  const res = await withCdpTab(commonTabOptions(args, 'about:blank'), async (tab) => {
    if (args['reduced-motion']) {
      await tab.emulateReducedMotion(true);
    }
    await tab.navigate(url, { waitUntil: true });
    if (args['wait-idle']) {
      await tab.waitForNetworkIdle({ timeoutMs: timeoutMs ?? undefined });
    }
    let screenshot;
    if (args.selector && args.selector !== true) {
      await tab.waitForSelector(String(args.selector), timeoutMs ?? undefined);
      screenshot = await tab.screenshotSelector(String(args.selector), String(outPath));
    } else {
      screenshot = await tab.screenshot(String(outPath), {
        fullPage: Boolean(args['full-page']),
      });
    }
    return {
      url: await tab.eval('location.href'),
      viewport: resolveSingleViewport(args),
      screenshot,
      telemetry: { consoleErrors: tab.consoleErrors, httpErrors: tab.httpErrors },
    };
  });
  printResult(args, res);
}

async function cmdSkeleton(args) {
  const url = args._[1];
  const pattern = args.match;
  if (!url || !pattern || pattern === true) {
    usage();
    process.exit(1);
  }
  const timeoutMs = resolveTimeoutArg(args) ?? DEFAULT_TIMEOUTS.skeletonPause;

  const result = await withCdpTab(commonTabOptions(args, 'about:blank'), async (tab) => {
    const out = await tab.pauseMatching([String(pattern)], async (ctl) => {
      await tab.navigate(url, { waitUntil: false });
      const started = Date.now();
      while (Date.now() - started < timeoutMs && ctl.getPausedCount() === 0) {
        await new Promise((r) => setTimeout(r, 80));
      }
      await new Promise((r) => setTimeout(r, 180));
      const busyCount = await tab.eval(`document.querySelectorAll('[aria-busy="true"]').length`);
      const skeletonEls = await tab.eval(
        `document.querySelectorAll('[class*="skeleton"], [aria-busy="true"]').length`,
      );
      let screenshot = null;
      if (args.out && args.out !== true) {
        screenshot = await tab.screenshot(String(args.out));
      }
      const pausedRequests = ctl.getPausedCount();
      await ctl.continueAll();
      return {
        pausedRequests,
        busyCount,
        skeletonEls,
        screenshot,
      };
    });

    const settled = await tab.waitUntilSettled();
    return { loadingSnapshot: out, settledState: settled, telemetry: await tab.auditPage() };
  });

  printResult(args, result);
}

async function cmdWait(args) {
  const url = args._[1];
  if (!url) {
    usage();
    process.exit(1);
  }
  const timeoutMs = resolveTimeoutArg(args);
  const res = await withCdpTab(commonTabOptions(args, 'about:blank'), async (tab) => {
    await tab.navigate(url, { waitUntil: false });
    if (args.path && args.path !== true) {
      await tab.waitForPath(String(args.path), { timeoutMs: timeoutMs ?? undefined, waitUntil: false });
    }
    if (args.selector && args.selector !== true) {
      await tab.waitForSelector(String(args.selector), timeoutMs ?? undefined);
    }
    if (args.text && args.text !== true) {
      await tab.waitForText(String(args.text), timeoutMs ?? undefined);
    }
    if (args['network-idle'] || args['wait-idle']) {
      await tab.waitForNetworkIdle({ timeoutMs: timeoutMs ?? undefined });
    } else if (!args.path && !args.selector && !args.text) {
      await tab.waitUntilSettled({ timeoutMs: timeoutMs ?? undefined });
    }
    return applyPostWaitAndCapture(tab, args);
  });
  printResult(args, res);
}

async function cmdClick(args) {
  const url = args._[1];
  const hasSelector = args.selector && args.selector !== true;
  const hasText = args.text && args.text !== true;
  if (!url || (!hasSelector && !hasText)) {
    usage();
    process.exit(1);
  }
  const res = await withCdpTab(commonTabOptions(args, url), async (tab) => {
    if (hasSelector) {
      await tab.clickSelector(String(args.selector));
    } else {
      await tab.clickText(String(args.text), { exact: Boolean(args.exact) });
    }
    await new Promise((r) => setTimeout(r, 120));
    return applyPostWaitAndCapture(tab, args);
  });
  printResult(args, res);
}

async function cmdFill(args) {
  const url = args._[1];
  const target = args.target || args.label || args.selector;
  const hasValue = args.value !== undefined && args.value !== true;
  if (!url || !target || target === true || !hasValue) {
    usage();
    process.exit(1);
  }
  const res = await withCdpTab(commonTabOptions(args, url), async (tab) => {
    await tab.fillInput(String(target), String(args.value));
    if (args.submit) {
      await tab.pressKey('Enter');
    } else if (args['click-selector'] && args['click-selector'] !== true) {
      await tab.clickSelector(String(args['click-selector']));
    } else if (args['click-text'] && args['click-text'] !== true) {
      await tab.clickText(String(args['click-text']), { exact: Boolean(args.exact) });
    }
    await new Promise((r) => setTimeout(r, 120));
    return applyPostWaitAndCapture(tab, args);
  });
  printResult(args, res);
}

async function cmdEval(args) {
  const url = args._[1];
  const expr = args._[2];
  if (!url || !expr) {
    usage();
    process.exit(1);
  }
  const output = await withCdpTab(commonTabOptions(args, url), async (tab) => {
    const value = await tab.eval(expr);
    let screenshot = null;
    if (args.out && args.out !== true) {
      screenshot = await tab.screenshot(String(args.out), { fullPage: Boolean(args['full-page']) });
    }
    return {
      value,
      screenshot,
      telemetry: { consoleErrors: tab.consoleErrors, httpErrors: tab.httpErrors },
    };
  });

  printResult(args, output);
}

const COMMANDS = {
  doctor: cmdDoctor,
  status: cmdStatus,
  tabs: cmdTabs,
  audit: cmdAudit,
  screenshot: cmdScreenshot,
  skeleton: cmdSkeleton,
  wait: cmdWait,
  click: cmdClick,
  fill: cmdFill,
  eval: cmdEval,
};

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const cmd = args._[0];

  if (!cmd || cmd === 'help' || args.help) {
    usage();
    process.exit(0);
  }

  const handler = COMMANDS[cmd];
  if (!handler) {
    usage();
    process.exit(1);
  }

  await handler(args);
}

if (isMainModule(import.meta.url)) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
