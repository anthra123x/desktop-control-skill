import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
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

test('cdp-cli.mjs help exits 0 and unknown command exits 1', () => {
  const helpRun = spawnSync(process.execPath, [CLI_PATH, 'help'], { encoding: 'utf8' });
  assert.equal(helpRun.status, 0);
  assert.match(helpRun.stderr, /screenshot/);
  assert.match(helpRun.stderr, /click/);
  assert.match(helpRun.stderr, /fill/);
  assert.match(helpRun.stderr, /wait/);

  const badRun = spawnSync(process.execPath, [CLI_PATH, 'unknown-cmd'], { encoding: 'utf8' });
  assert.equal(badRun.status, 1);
});

test('shell scripts expose help, pass bash -n, and report missing dependencies cleanly', () => {
  const shScripts = fs
    .readdirSync(SCRIPTS_DIR)
    .filter((f) => f.endsWith('.sh'))
    .map((f) => path.join(SCRIPTS_DIR, f));

  const syntax = spawnSync('bash', ['-n', ...shScripts], { encoding: 'utf8' });
  assert.equal(syntax.status, 0, syntax.stderr);

  const testCases = [
    ['hypr-manager.sh', 'list'],
    ['desktop-vision.sh', 'info'],
    ['desktop-input.sh', 'type'],
    ['clipboard-sync.sh', 'paste'],
  ];
  for (const [script, cmd] of testCases) {
    const full = path.join(SCRIPTS_DIR, script);
    const helpRes = spawnSync('bash', [full, '--help'], { encoding: 'utf8' });
    assert.equal(helpRes.status, 0, `${script} --help failed: ${helpRes.stderr}`);

    // Invoke with stripped PATH so external binaries are unresolvable and check_deps triggers.
    const depRes = spawnSync('/usr/bin/bash', [full, cmd], {
      env: { PATH: '/nonexistent' },
      encoding: 'utf8',
    });
    assert.equal(depRes.status, 1, `${script} should fail when deps missing`);
    assert.match(depRes.stderr, /missing required tools/i);
  }
});
