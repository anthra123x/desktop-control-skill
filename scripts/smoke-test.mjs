import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  CdpTab,
  DEFAULT_CDP_URL,
  DEFAULT_MOTION_SELECTORS,
  DEFAULT_TIMEOUTS,
  KEY_DEFS,
  VIEWPORT_PRESETS,
  ensureCdpBrowser,
  getCdpVersion,
  listCdpTargets,
  openIsolatedTab,
  parseViewportSpec,
  resolveKeyCombo,
  withCdpTab,
} from './cdp-browser.mjs';
import {
  parseArgs,
  resolveAuditViewports,
  resolveSingleViewport,
  resolveTimeoutArg,
} from './cdp-cli.mjs';
import { parsePositiveInt } from './config.mjs';
import { collectDoctorReport, nodeReport } from './doctor.mjs';
import { buildPlan, desktopCapabilities, normalizeBackend, splitCombo } from './desktop.mjs';
import { loadEnvFile, parseEnv, SKILL_DIR } from './env.mjs';
import {
  buildLaunchArgs,
  browserCandidates,
  detectDesktop,
  resolveBrowserExecutable,
  whichSync,
} from './platform.mjs';

const SCRIPTS_DIR = path.dirname(fileURLToPath(import.meta.url));
const CLI_PATH = path.join(SCRIPTS_DIR, 'cdp-cli.mjs');

test('cdp-browser exports expected API symbols and defaults', () => {
  assert.equal(typeof DEFAULT_CDP_URL, 'string');
  assert.equal(typeof ensureCdpBrowser, 'function');
  assert.equal(typeof getCdpVersion, 'function');
  assert.equal(typeof listCdpTargets, 'function');
  assert.equal(typeof openIsolatedTab, 'function');
  assert.equal(typeof withCdpTab, 'function');
  assert.equal(typeof CdpTab, 'function');
  assert.ok(DEFAULT_TIMEOUTS.navigate > 0);
  assert.ok(DEFAULT_TIMEOUTS.networkIdle > 0);
  assert.equal(DEFAULT_MOTION_SELECTORS.some((s) => s.includes('lobo')), false);
});

test('KEY_DEFS covers navigation, editing, modifiers, and F1-F12', () => {
  const keys = Object.keys(KEY_DEFS);
  assert.ok(keys.length >= 28, `Expected >=28 keys, got ${keys.length}`);
  for (const expected of [
    'Enter',
    'Escape',
    'Tab',
    'Backspace',
    'Delete',
    'Insert',
    'Home',
    'End',
    'PageUp',
    'PageDown',
    'ArrowLeft',
    'ArrowRight',
    'ArrowUp',
    'ArrowDown',
    'Space',
    'Shift',
    'Control',
    'Alt',
    'Meta',
    'F1',
    'F5',
    'F12',
  ]) {
    assert.ok(KEY_DEFS[expected], `Missing KEY_DEFS entry: ${expected}`);
  }
});

test('resolveKeyCombo parses chords, aliases, and single characters', () => {
  const ctrlA = resolveKeyCombo('Control+a');
  assert.equal(ctrlA.modifiers, 2);
  assert.equal(ctrlA.def.key, 'a');
  assert.equal(ctrlA.def.code, 'KeyA');

  const multi = resolveKeyCombo('Ctrl+Shift+Tab');
  assert.equal(multi.modifiers, 10);
  assert.equal(multi.def.key, 'Tab');

  const alias = resolveKeyCombo('Esc');
  assert.equal(alias.modifiers, 0);
  assert.equal(alias.def.keyCode, 27);

  assert.throws(() => resolveKeyCombo(''), /non-empty/);
  assert.throws(() => resolveKeyCombo('UnknownMod+a'), /Unsupported key modifier/);
});

test('parseViewportSpec handles presets, WxH strings, objects, and rejects invalid input', () => {
  assert.deepEqual(parseViewportSpec('desktop'), VIEWPORT_PRESETS.desktop);
  assert.deepEqual(parseViewportSpec('mobile'), VIEWPORT_PRESETS.mobile);
  assert.deepEqual(parseViewportSpec('1024x768'), {
    width: 1024,
    height: 768,
    deviceScaleFactor: 1,
    mobile: false,
  });
  assert.deepEqual(parseViewportSpec('375x812'), {
    width: 375,
    height: 812,
    deviceScaleFactor: 2,
    mobile: true,
  });
  assert.throws(() => parseViewportSpec('nonexistent'), /Invalid viewport/);
});

test('parsePositiveInt validates strictly positive integers', () => {
  assert.equal(parsePositiveInt('5000'), 5000);
  assert.equal(parsePositiveInt(120), 120);
  assert.equal(parsePositiveInt('0'), null);
  assert.equal(parsePositiveInt('-10'), null);
  assert.equal(parsePositiveInt('abc'), null);
  assert.equal(parsePositiveInt(undefined), null);
});

test('CLI parseArgs handles --flag=value, boolean flags before positionals, and --', () => {
  const a = parseArgs(['eval', '--mobile', 'http://127.0.0.1:5173', '1+1']);
  assert.equal(a.mobile, true);
  assert.deepEqual(a._, ['eval', 'http://127.0.0.1:5173', '1+1']);

  const b = parseArgs(['fill', 'http://localhost', '--target=Email', '--value=', '--compact']);
  assert.equal(b.target, 'Email');
  assert.equal(b.value, '');
  assert.equal(b.compact, true);

  const c = parseArgs(['audit', 'http://localhost', '--routes=/,/about', '--viewport', 'desktop,mobile']);
  assert.equal(c.routes, '/,/about');
  assert.deepEqual(resolveAuditViewports(c), ['desktop', 'mobile']);

  assert.equal(resolveSingleViewport({ mobile: true }), 'mobile');
  assert.equal(resolveSingleViewport({ viewport: '1280x720', mobile: true }), '1280x720');
  assert.equal(resolveTimeoutArg({ timeout: '45000' }), 45000);
  assert.throws(() => resolveTimeoutArg({ timeout: 'bad' }), /Invalid --timeout/);
});

test('platform resolves browsers per OS and builds isolated launch flags', () => {
  const linux = browserCandidates({ PATH: '', CDP_BROWSER_BIN: '/custom/chrome' }, 'linux');
  assert.equal(linux[0], '/custom/chrome');
  assert.ok(linux.includes('/usr/bin/chromium'));

  const mac = browserCandidates({ PATH: '' }, 'darwin');
  assert.ok(mac.some((p) => p.includes('Google Chrome.app')));

  const win = browserCandidates(
    { PATH: '', PROGRAMFILES: 'C:\\Program Files' },
    'win32',
  );
  assert.ok(win.some((p) => p.endsWith('chrome.exe')));

  const fakeBin = path.join(os.tmpdir(), `fake-browser-${process.pid}`);
  fs.writeFileSync(fakeBin, '');
  fs.chmodSync(fakeBin, 0o755);
  try {
    assert.deepEqual(resolveBrowserExecutable({ PATH: '', CDP_BROWSER_BIN: fakeBin }, 'linux'), {
      bin: fakeBin,
      source: 'env',
    });
  } finally {
    fs.rmSync(fakeBin, { force: true });
  }

  const args = buildLaunchArgs({ port: 9333, userDataDir: '/tmp/profile x' });
  assert.ok(args.includes('--remote-debugging-port=9333'));
  assert.ok(args.includes('--user-data-dir=/tmp/profile x'));
  assert.ok(args.includes('--no-first-run'));
  assert.ok(args.includes('--no-default-browser-check'));

  assert.equal(detectDesktop({}, 'linux').id, 'headless');
  assert.equal(detectDesktop({}, 'darwin').id, 'macos');
  assert.equal(detectDesktop({}, 'win32').id, 'windows');

  const fakePath = fs.mkdtempSync(path.join(os.tmpdir(), 'dc-path-'));
  const fakeHyprctl = path.join(fakePath, 'hyprctl');
  fs.writeFileSync(fakeHyprctl, '');
  fs.chmodSync(fakeHyprctl, 0o755);
  try {
    assert.equal(
      detectDesktop(
        {
          PATH: fakePath,
          HYPRLAND_INSTANCE_SIGNATURE: 'abc',
          WAYLAND_DISPLAY: 'wayland-1',
        },
        'linux',
      ).id,
      'hyprland',
    );
  } finally {
    fs.rmSync(fakePath, { recursive: true, force: true });
  }
});

test('doctor reports capabilities and consistent degradation notes', () => {
  const report = collectDoctorReport({ env: { PATH: '' }, cdpUrl: 'http://127.0.0.1:9222' });
  assert.equal(typeof report.os.platform, 'string');
  assert.equal(report.node.requiredMajor, 22);
  assert.equal(typeof report.browser.found, 'boolean');
  assert.equal(report.desktop.id, 'headless');
  assert.equal(
    report.capabilities.cdp,
    report.browser.found && report.node.supported && report.node.hasGlobalWebSocket,
  );
  assert.equal(report.capabilities.nativeDesktop, false);
  assert.ok(report.capabilities.notes.length > 0);
  assert.equal(typeof report.tools.wayland.grim, 'boolean');

  assert.equal(nodeReport({ nodeVersion: '20.11.0', hasWebSocket: false }).supported, false);
  assert.equal(nodeReport({ nodeVersion: '22.0.0', hasWebSocket: true }).supported, true);
  assert.equal(whichSync('definitely-not-a-real-binary', { PATH: '' }), null);
});

test('env parser handles comments, exports, and quoted values', () => {
  const parsed = parseEnv(['# comment', '', 'A=1', 'export B="two words"', "C='single'"].join('\n'));
  assert.deepEqual(parsed, { A: '1', B: 'two words', C: 'single' });
  assert.equal(SKILL_DIR, path.resolve(SCRIPTS_DIR, '..'));
});

test('desktop builds pure command plans per backend', () => {
  assert.deepEqual(splitCombo('ctrl+shift+a'), { modifiers: ['control', 'shift'], key: 'a' });
  assert.deepEqual(splitCombo('cmd+Return'), { modifiers: ['meta'], key: 'Return' });

  assert.equal(buildPlan('hyprland', 'capture', { out: '/tmp/x.png' })[0].bin, 'grim');
  assert.equal(buildPlan('x11', 'type', { text: 'hi' })[0].bin, 'xdotool');
  assert.equal(buildPlan('macos', 'capture', { out: '/tmp/x.png', region: { x: 1, y: 2, width: 3, height: 4 } })[0].args.includes('-R'), true);

  const macClip = buildPlan('macos', 'clipboard-copy', { text: 'hello' })[0];
  assert.equal(macClip.bin, 'pbcopy');
  assert.equal(macClip.stdin, 'hello');

  const winKey = buildPlan('windows', 'key', { combo: 'ctrl+v' })[0];
  assert.equal(winKey.bin, 'powershell');
  assert.ok(winKey.args.join(' ').includes('^v'));

  const macKey = buildPlan('macos', 'key', { combo: 'meta+Return' })[0];
  assert.ok(macKey.args.join(' ').includes('key code 36'));
  assert.ok(macKey.args.join(' ').includes('command down'));

  assert.throws(() => buildPlan('windows', 'key', { combo: 'meta+a' }), /meta\/Windows key/);
  assert.equal(buildPlan('hyprland', 'clipboard-paste')[0].bin, 'wl-paste');
  assert.equal(normalizeBackend('sway'), 'wayland');
  assert.deepEqual(desktopCapabilities('headless', { PATH: '' }), {
    capture: false,
    input: false,
    clipboard: false,
    windows: false,
  });
});

test('env loader applies variables without overriding existing ones', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dc-env-'));
  const file = path.join(dir, '.env');
  fs.writeFileSync(file, 'CDP_URL=http://127.0.0.1:9555\nCDP_TIMEOUT_MS=1234\n');
  try {
    const env = { CDP_TIMEOUT_MS: '9999' };
    const applied = loadEnvFile(file, env);
    assert.equal(env.CDP_URL, 'http://127.0.0.1:9555');
    assert.equal(env.CDP_TIMEOUT_MS, '9999');
    assert.deepEqual(applied, { CDP_URL: 'http://127.0.0.1:9555' });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI runs when invoked through a symlink (harness install)', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dc-link-'));
  const link = path.join(dir, 'cdp-cli.mjs');
  try {
    fs.symlinkSync(CLI_PATH, link, 'file');
  } catch {
    fs.rmSync(dir, { recursive: true, force: true });
    t.skip('symlinks not permitted on this host');
    return;
  }
  try {
    const res = spawnSync(process.execPath, [link, 'doctor', '--compact'], { encoding: 'utf8' });
    assert.equal(res.status, 0, res.stderr);
    assert.equal(typeof JSON.parse(res.stdout).os.platform, 'string');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('installer resolves the skill name from SKILL.md frontmatter', () => {
  const res = spawnSync(process.execPath, [path.join(SCRIPTS_DIR, 'install.mjs'), '--print', '--harness', 'opencode'], {
    encoding: 'utf8',
  });
  assert.equal(res.status, 0, res.stderr);
  assert.equal(path.basename(res.stdout.trim()), 'desktop-control');
});

test('cdp-cli.mjs help exits 0 and unknown command exits 1', () => {
  const helpRun = spawnSync(process.execPath, [CLI_PATH, 'help'], { encoding: 'utf8' });
  assert.equal(helpRun.status, 0);
  assert.match(helpRun.stderr, /screenshot/);
  assert.match(helpRun.stderr, /click/);
  assert.match(helpRun.stderr, /fill/);
  assert.match(helpRun.stderr, /wait/);
  assert.match(helpRun.stderr, /doctor/);

  const doctorRun = spawnSync(process.execPath, [CLI_PATH, 'doctor', '--compact'], {
    encoding: 'utf8',
  });
  assert.equal(doctorRun.status, 0, doctorRun.stderr);
  const doctor = JSON.parse(doctorRun.stdout);
  assert.equal(typeof doctor.capabilities.cdp, 'boolean');
  assert.equal(doctor.node.requiredMajor, 22);

  const badRun = spawnSync(process.execPath, [CLI_PATH, 'unknown-cmd'], { encoding: 'utf8' });
  assert.equal(badRun.status, 1);
});

test('shell scripts expose help, pass bash -n, and report missing dependencies cleanly', (t) => {
  const bashPath = whichSync('bash') || (fs.existsSync('/usr/bin/bash') ? '/usr/bin/bash' : null);
  if (!bashPath) {
    t.skip('bash not available on this host');
    return;
  }

  const shScripts = fs
    .readdirSync(SCRIPTS_DIR)
    .filter((f) => f.endsWith('.sh'))
    .map((f) => path.join(SCRIPTS_DIR, f));

  const syntax = spawnSync(bashPath, ['-n', ...shScripts], { encoding: 'utf8' });
  assert.equal(syntax.status, 0, syntax.stderr);

  const testCases = [
    ['hypr-manager.sh', 'list'],
    ['desktop-vision.sh', 'info'],
    ['desktop-input.sh', 'type'],
    ['clipboard-sync.sh', 'paste'],
  ];
  for (const [script, cmd] of testCases) {
    const full = path.join(SCRIPTS_DIR, script);
    const helpRes = spawnSync(bashPath, [full, '--help'], { encoding: 'utf8' });
    assert.equal(helpRes.status, 0, `${script} --help failed: ${helpRes.stderr}`);

    // Invoke with stripped PATH so external binaries are unresolvable and check_deps triggers.
    const depRes = spawnSync(bashPath, [full, cmd], {
      env: { PATH: '/nonexistent' },
      encoding: 'utf8',
    });
    assert.equal(depRes.status, 1, `${script} should fail when deps missing`);
    assert.match(depRes.stderr, /missing required tools/i);
  }
});
