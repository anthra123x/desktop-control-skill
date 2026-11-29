#!/usr/bin/env node
import path from 'node:path';
import {
  DEFAULT_CDP_URL,
  ensureCdpBrowser,
  listCdpTargets,
  withCdpTab,
} from './cdp-browser.mjs';

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token.startsWith('--')) {
      const key = token.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        args[key] = true;
      } else {
        args[key] = next;
        i += 1;
      }
    } else {
      args._.push(token);
    }
  }
  return args;
}

function usage() {
  console.error(`Usage: cdp-cli.mjs <command> [options]

Commands:
  status [--launch]                       Check CDP browser endpoint (127.0.0.1:9222)
  tabs                                    List open browser page targets (read-only)
  audit <url> [options]                   Audit URL / routes for errors, overflow, images, screenshots
    --routes "/,/login"                   Comma-separated paths relative to <url> origin
    --mobile                              Also run mobile (390x844) audit
    --desktop-only                        Skip mobile when --mobile not desired (default)
    --full-page                           Capture full scrollable height
    --out-dir <dir>                       Save PNG screenshots into directory
    --reduced-motion                      Emulate prefers-reduced-motion: reduce
    --background                          Keep tab backgrounded (do not call bringToFront)
  skeleton <url> --match <pattern>        Pause matching network calls to verify loading skeletons
    --out <png>                           Optional PNG output while paused
  eval <url> "<js>" [--mobile] [--out <png>]
                                          Evaluate JS in settled isolated tab`);
}

async function cmdStatus(args) {
  const info = await ensureCdpBrowser({
    cdpUrl: args['cdp-url'] || DEFAULT_CDP_URL,
    launchIfClosed: Boolean(args.launch),
  });
  const pages = await listCdpTargets(info.cdpUrl);
  console.log(JSON.stringify({ ...info, openTabs: pages.length }, null, 2));
}

async function cmdTabs(args) {
  const cdpUrl = args['cdp-url'] || DEFAULT_CDP_URL;
  const pages = await listCdpTargets(cdpUrl);
  console.log(
    JSON.stringify(
      pages.map((p) => ({ id: p.id, title: p.title, url: p.url })),
      null,
      2,
    ),
  );
}

async function cmdAudit(args) {
  const baseUrl = args._[1];
  if (!baseUrl) {
    usage();
    process.exit(1);
  }
  const cdpUrl = args['cdp-url'] || DEFAULT_CDP_URL;
  const parsedBase = new URL(baseUrl);
  const routes = args.routes
    ? String(args.routes)
        .split(',')
        .map((r) => r.trim())
        .filter(Boolean)
    : [parsedBase.pathname + parsedBase.search];

  const viewports = args.mobile ? ['desktop', 'mobile'] : ['desktop'];
  const fullPage = Boolean(args['full-page']);
  const outDir = args['out-dir'] ? path.resolve(String(args['out-dir'])) : null;
  const reducedMotion = Boolean(args['reduced-motion']);
  const activate = !Boolean(args.background);

  const report = await withCdpTab(
    { cdpUrl, url: 'about:blank', activate, launchIfClosed: true, viewport: 'desktop' },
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

  console.log(JSON.stringify(report, null, 2));
}

async function cmdSkeleton(args) {
  const url = args._[1];
  const pattern = args.match;
  if (!url || !pattern) {
    usage();
    process.exit(1);
  }
  const cdpUrl = args['cdp-url'] || DEFAULT_CDP_URL;
  const activate = !Boolean(args.background);

  const result = await withCdpTab({ cdpUrl, url: 'about:blank', activate }, async (tab) => {
    const out = await tab.pauseMatching([String(pattern)], async (ctl) => {
      await tab.navigate(url, { waitUntil: false });
      const started = Date.now();
      while (Date.now() - started < 12000 && ctl.getPausedCount() === 0) {
        await new Promise((r) => setTimeout(r, 80));
      }
      await new Promise((r) => setTimeout(r, 180));
      const busyCount = await tab.eval(`document.querySelectorAll('[aria-busy="true"]').length`);
      const skeletonEls = await tab.eval(
        `document.querySelectorAll('[class*="skeleton"], [aria-busy="true"]').length`,
      );
      let screenshot = null;
      if (args.out) {
        screenshot = await tab.screenshot(String(args.out));
      }
      await ctl.continueAll();
      return { pausedIntercepts: true, busyCount, skeletonEls, screenshot };
    });

    const settled = await tab.waitUntilSettled();
    return { loadingSnapshot: out, settledState: settled, telemetry: await tab.auditPage() };
  });

  console.log(JSON.stringify(result, null, 2));
}

async function cmdEval(args) {
  const url = args._[1];
  const expr = args._[2];
  if (!url || !expr) {
    usage();
    process.exit(1);
  }
  const cdpUrl = args['cdp-url'] || DEFAULT_CDP_URL;
  const viewport = args.mobile ? 'mobile' : 'desktop';
  const activate = !Boolean(args.background);

  const output = await withCdpTab({ cdpUrl, url, viewport, activate }, async (tab) => {
    const value = await tab.eval(expr);
    let screenshot = null;
    if (args.out) {
      screenshot = await tab.screenshot(String(args.out), { fullPage: Boolean(args['full-page']) });
    }
    return { value, screenshot, telemetry: { consoleErrors: tab.consoleErrors, httpErrors: tab.httpErrors } };
  });

  console.log(JSON.stringify(output, null, 2));
}

const args = parseArgs(process.argv.slice(2));
const cmd = args._[0];

if (!cmd || cmd === 'help' || args.help) {
  usage();
  process.exit(0);
}

try {
  if (cmd === 'status') await cmdStatus(args);
  else if (cmd === 'tabs') await cmdTabs(args);
  else if (cmd === 'audit') await cmdAudit(args);
  else if (cmd === 'skeleton') await cmdSkeleton(args);
  else if (cmd === 'eval') await cmdEval(args);
  else {
    usage();
    process.exit(1);
  }
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
}

