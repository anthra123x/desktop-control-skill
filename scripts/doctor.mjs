/**
 * Runtime capability report (`cdp-cli doctor`). Lets an agent discover which
 * host features are available before choosing a strategy, instead of assuming
 * a specific OS, compositor, or browser.
 */

import { detectDesktop, detectOs, MIN_NODE_MAJOR, resolveBrowserExecutable, whichSync } from './platform.mjs';
import { DEFAULT_CDP_URL } from './config.mjs';
import { desktopCapabilities } from './desktop.mjs';

/** Tool groups probed by the doctor report. */
export const TOOL_GROUPS = Object.freeze({
  browser: ['brave', 'google-chrome', 'chromium', 'msedge'],
  shell: ['bash', 'jq', 'curl'],
  wayland: ['grim', 'wtype', 'wl-copy', 'wl-paste'],
  hyprland: ['hyprctl'],
  x11: ['xdotool', 'scrot', 'xclip'],
  macos: ['screencapture', 'osascript', 'pbcopy', 'pbpaste'],
  windows: ['powershell', 'pwsh'],
});

/**
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {Record<string, Record<string, boolean>>}
 */
export function collectToolReport(env = process.env) {
  const report = {};
  for (const [group, tools] of Object.entries(TOOL_GROUPS)) {
    report[group] = Object.fromEntries(tools.map((tool) => [tool, Boolean(whichSync(tool, env))]));
  }
  return report;
}

/**
 * @param {{ nodeVersion?: string, hasWebSocket?: boolean }} [options]
 */
export function nodeReport({ nodeVersion = process.versions.node, hasWebSocket = typeof WebSocket === 'function' } = {}) {
  const major = Number(String(nodeVersion).split('.')[0]);
  return {
    version: nodeVersion,
    major,
    supported: major >= MIN_NODE_MAJOR,
    hasGlobalWebSocket: Boolean(hasWebSocket),
    requiredMajor: MIN_NODE_MAJOR,
  };
}

/**
 * Derive coarse capabilities from detected pieces.
 * @param {{
 *   desktop: { id: string },
 *   browser: { bin: string } | null,
 *   tools: Record<string, Record<string, boolean>>,
 *   node: { supported: boolean, hasGlobalWebSocket: boolean },
 *   caps: { capture: boolean, input: boolean, clipboard: boolean, windows: boolean },
 * }} input
 */
export function buildCapabilities({ desktop, browser, tools, node, caps }) {
  const notes = [];
  const capture = Boolean(caps?.capture);
  const input = Boolean(caps?.input);
  const clipboard = Boolean(caps?.clipboard);
  const windows = Boolean(caps?.windows);

  const cdp = Boolean(browser) && node.supported && node.hasGlobalWebSocket;
  if (!browser) notes.push('No Chromium-family browser detected; set CDP_BROWSER_BIN.');
  if (!node.supported) notes.push(`Node >= ${MIN_NODE_MAJOR} required (found ${process.versions.node}).`);
  if (!node.hasGlobalWebSocket) notes.push('Global WebSocket missing; upgrade Node or run with --experimental-websocket.');

  switch (desktop.id) {
    case 'hyprland':
      if (!capture) notes.push('Hyprland detected but grim/hyprctl missing; native capture unavailable.');
      break;
    case 'x11':
      if (!input) notes.push('X11 detected but xdotool missing; keyboard input unavailable.');
      break;
    case 'macos':
      notes.push('macOS native backend is implemented but unverified on the maintainer host.');
      break;
    case 'windows':
      notes.push('Windows native backend is implemented but unverified on the maintainer host.');
      break;
    case 'gnome':
    case 'kde':
      notes.push(`Desktop "${desktop.id}" detected: clipboard may work, capture/input need a portal backend (not implemented).`);
      break;
    case 'sway':
      notes.push('Sway detected; use the Wayland backend (grim/wtype/wl-clipboard).');
      break;
    case 'wayland-generic':
      notes.push('Generic Wayland detected; grim/wtype may work on wlroots compositors.');
      break;
    default:
      notes.push('No graphical session detected; only web/CDP automation is available.');
      break;
  }

  return {
    cdp,
    nativeDesktop: capture || input || clipboard || windows,
    capture,
    input,
    clipboard,
    windows,
    notes,
  };
}

/**
 * Build a full capability report. Does not touch the network unless the caller
 * probes CDP separately.
 * @param {{ cdpUrl?: string, env?: NodeJS.ProcessEnv }} [options]
 */
export function collectDoctorReport({ cdpUrl = DEFAULT_CDP_URL, env = process.env } = {}) {
  const node = nodeReport();
  const browser = resolveBrowserExecutable(env);
  const desktop = detectDesktop(env);
  const tools = collectToolReport(env);
  const caps = desktopCapabilities(desktop.id, env);

  return {
    cdpUrl,
    os: detectOs(),
    node,
    browser: {
      found: Boolean(browser),
      bin: browser?.bin ?? null,
      source: browser?.source ?? null,
    },
    desktop,
    tools,
    capabilities: buildCapabilities({ desktop, browser, tools, node, caps }),
  };
}
