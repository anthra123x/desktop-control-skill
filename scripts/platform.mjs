/**
 * Cross-platform environment detection and isolated CDP browser launching.
 *
 * Zero dependencies: resolves Chromium-family browsers per OS (Linux, macOS,
 * Windows), detects the active desktop session/backends, and launches a browser
 * with its own `--user-data-dir` so remote debugging keeps working even when the
 * user already has a browser open on the default profile (Chrome 136+ rejects
 * CDP on the default profile).
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { parsePositiveInt } from './config.mjs';

/** Minimum Node.js major with stable global `WebSocket` and `node:test`. */
export const MIN_NODE_MAJOR = 22;

const isWin = process.platform === 'win32';

/**
 * Resolve an executable on `PATH` without going through a shell.
 * Mirrors `which`/`where` so it behaves the same on Linux, macOS and Windows.
 * @param {string} command
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string | null}
 */
export function whichSync(command, env = process.env) {
  if (!command || typeof command !== 'string') return null;
  const hasSeparator = command.includes('/') || command.includes('\\');
  const extensions = isWin
    ? (env.PATHEXT || '.EXE;.CMD;.BAT;.COM')
        .split(';')
        .map((ext) => ext.trim())
        .filter(Boolean)
    : [''];

  const searchPaths = hasSeparator
    ? [command]
    : (env.PATH || '')
        .split(path.delimiter)
        .map((dir) => dir.replace(/^"(.*)"$/, '$1').trim())
        .filter(Boolean)
        .flatMap((dir) => extensions.map((ext) => path.join(dir, command + ext)));

  for (const candidate of searchPaths) {
    try {
      const stat = fs.statSync(candidate);
      if (!stat.isFile()) continue;
      if (!isWin) fs.accessSync(candidate, fs.constants.X_OK);
      return candidate;
    } catch {
      // Keep scanning: missing or non-executable candidates are expected.
    }
  }
  return null;
}

/**
 * @param {string} platform
 * @param {string} arch
 */
export function detectOs(platform = process.platform, arch = process.arch) {
  return {
    platform,
    arch,
    type: os.type(),
    release: os.release(),
    isWindows: platform === 'win32',
    isMac: platform === 'darwin',
    isLinux: platform === 'linux',
  };
}

function joinIfDefined(root, ...segments) {
  return root ? path.join(root, ...segments) : null;
}

/**
 * Ordered list of candidate browser executables for the current OS.
 * `CDP_BROWSER_BIN` always wins. PATH lookups come last.
 * @param {NodeJS.ProcessEnv} [env]
 * @param {string} [platform]
 * @returns {string[]}
 */
export function browserCandidates(env = process.env, platform = process.platform) {
  const candidates = [];
  const add = (value) => {
    if (value && !candidates.includes(value)) candidates.push(value);
  };

  add(env.CDP_BROWSER_BIN);

  if (platform === 'darwin') {
    add('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
    add('/Applications/Brave Browser.app/Contents/MacOS/Brave Browser');
    add('/Applications/Chromium.app/Contents/MacOS/Chromium');
    add('/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge');
    add('/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary');
  } else if (platform === 'win32') {
    for (const rootVar of ['PROGRAMFILES', 'PROGRAMFILES(X86)', 'LOCALAPPDATA']) {
      const root = env[rootVar];
      add(joinIfDefined(root, 'Google', 'Chrome', 'Application', 'chrome.exe'));
      add(joinIfDefined(root, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'));
      add(joinIfDefined(root, 'Chromium', 'Application', 'chrome.exe'));
      add(joinIfDefined(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe'));
    }
  } else {
    add('/usr/bin/brave');
    add('/usr/bin/brave-browser');
    add('/usr/bin/google-chrome');
    add('/usr/bin/google-chrome-stable');
    add('/usr/bin/chromium');
    add('/usr/bin/chromium-browser');
    add('/snap/bin/chromium');
    add('/opt/google/chrome/chrome');
    if (env.HOME) {
      add(path.join(env.HOME, '.local', 'bin', 'brave'));
      add(path.join(env.HOME, '.local', 'bin', 'chromium'));
    }
  }

  for (const name of [
    'brave',
    'brave-browser',
    'google-chrome',
    'google-chrome-stable',
    'chrome',
    'chromium',
    'chromium-browser',
    'msedge',
  ]) {
    add(whichSync(name, env));
  }

  return candidates;
}

/**
 * Resolve the first existing browser executable.
 * @param {NodeJS.ProcessEnv} [env]
 * @param {string} [platform]
 * @returns {{ bin: string, source: 'env' | 'auto' } | null}
 */
export function resolveBrowserExecutable(env = process.env, platform = process.platform) {
  for (const candidate of browserCandidates(env, platform)) {
    try {
      const stat = fs.statSync(candidate);
      if (!stat.isFile()) continue;
      if (platform !== 'win32') fs.accessSync(candidate, fs.constants.X_OK);
      return { bin: candidate, source: candidate === env.CDP_BROWSER_BIN ? 'env' : 'auto' };
    } catch {
      // Ignore candidates that do not exist or are not executable.
    }
  }
  return null;
}

/**
 * Detect the active desktop backend so callers know which native scripts apply.
 * @param {NodeJS.ProcessEnv} [env]
 * @param {string} [platform]
 * @returns {{ id: string, session: 'native' | 'wayland' | 'x11' | 'headless', supported: boolean }}
 */
export function detectDesktop(env = process.env, platform = process.platform) {
  if (platform === 'win32') {
    return { id: 'windows', session: 'native', supported: true };
  }
  if (platform === 'darwin') {
    return { id: 'macos', session: 'native', supported: true };
  }

  const session = env.WAYLAND_DISPLAY ? 'wayland' : env.DISPLAY ? 'x11' : 'headless';

  if (env.HYPRLAND_INSTANCE_SIGNATURE && whichSync('hyprctl', env)) {
    return { id: 'hyprland', session, supported: true };
  }
  if (env.SWAYSOCK) {
    return { id: 'sway', session, supported: false };
  }

  const currentDesktop = String(env.XDG_CURRENT_DESKTOP || '').toLowerCase();
  if (currentDesktop.includes('gnome')) {
    return { id: 'gnome', session, supported: false };
  }
  if (currentDesktop.includes('kde') || currentDesktop.includes('plasma')) {
    return { id: 'kde', session, supported: false };
  }
  if (session === 'x11') {
    return { id: 'x11', session, supported: Boolean(whichSync('xdotool', env)) };
  }
  if (session === 'wayland') {
    return { id: 'wayland-generic', session, supported: false };
  }
  return { id: 'headless', session: 'headless', supported: false };
}

/**
 * Default isolated profile directory used when launching a browser for CDP.
 * Kept stable so logins persist between runs, but never the user's real profile.
 * @param {NodeJS.ProcessEnv} [env]
 */
export function resolveProfileDir(env = process.env) {
  return env.CDP_USER_DATA_DIR || path.join(os.tmpdir(), 'desktop-control-cdp-profile');
}

/**
 * Build the Chromium flags used to expose a CDP port on an isolated profile.
 * @param {{ port: string | number, userDataDir: string, startUrl?: string }} options
 * @returns {string[]}
 */
export function buildLaunchArgs({ port, userDataDir, startUrl = 'about:blank' }) {
  return [
    `--remote-debugging-port=${port}`,
    '--remote-debugging-address=127.0.0.1',
    `--user-data-dir=${userDataDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--new-window',
    startUrl,
  ];
}

async function fetchVersion(cdpUrl) {
  const signal = AbortSignal.timeout(4000);
  const res = await fetch(`${cdpUrl}/json/version`, { signal });
  if (!res.ok) throw new Error(`CDP HTTP ${res.status}`);
  return res.json();
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Launch a Chromium-family browser on an isolated profile and wait for CDP.
 * Throws a descriptive error if the binary is missing or CDP never appears.
 * @param {{
 *   cdpUrl: string,
 *   bin: string,
 *   profileDir?: string,
 *   timeoutMs?: number,
 * }} options
 */
export async function launchBrowser({ cdpUrl, bin, profileDir, timeoutMs }) {
  const url = new URL(cdpUrl);
  const port = url.port || '9222';
  const userDataDir = profileDir || resolveProfileDir();
  fs.mkdirSync(userDataDir, { recursive: true });

  const args = buildLaunchArgs({ port, userDataDir });
  let launchError = null;
  const child = spawn(bin, args, { detached: true, stdio: 'ignore', windowsHide: true });
  child.once('error', (err) => {
    launchError = err;
  });
  child.unref();

  const timeout = parsePositiveInt(timeoutMs) ?? 12000;
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (launchError) {
      throw new Error(`Failed to launch browser "${bin}": ${launchError.message}`);
    }
    try {
      const version = await fetchVersion(cdpUrl);
      return { version, port, userDataDir, args, pid: child.pid };
    } catch {
      // CDP endpoint not ready yet.
    }
    await delay(250);
  }

  throw new Error(
    `Timed out waiting for browser CDP at ${cdpUrl} after launching ${bin} ` +
      `(profile: ${userDataDir}). Check that the binary supports --remote-debugging-port.`,
  );
}
