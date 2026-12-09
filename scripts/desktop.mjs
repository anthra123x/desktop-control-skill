#!/usr/bin/env node
/**
 * Cross-platform desktop automation: screen capture, keyboard input, clipboard,
 * and window listing/focusing. Command plans are pure and unit-testable; the
 * `run` layer executes them with `spawnSync`.
 *
 * Backends: hyprland, wayland (wlroots: grim/wtype/wl-clipboard), x11
 * (scrot/xdotool/xclip), macos (screencapture/osascript/pbcopy), windows
 * (PowerShell + System.Windows.Forms).
 *
 * macOS, Windows, and X11 plans are implemented but only the Hyprland backend is
 * exercised by the maintainer's host; treat them as unverified until tested.
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { detectDesktop, whichSync } from './platform.mjs';
import { isMainModule } from './env.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

const MOD_ALIASES = {
  control: 'control',
  ctrl: 'control',
  alt: 'alt',
  option: 'alt',
  opt: 'alt',
  shift: 'shift',
  meta: 'meta',
  cmd: 'meta',
  command: 'meta',
  super: 'meta',
  win: 'meta',
  logo: 'meta',
};

const KEY_CANON = {
  enter: 'Return',
  return: 'Return',
  esc: 'Escape',
  escape: 'Escape',
  tab: 'Tab',
  space: 'space',
  spacebar: 'space',
  backspace: 'BackSpace',
  delete: 'Delete',
  del: 'Delete',
  insert: 'Insert',
  ins: 'Insert',
  home: 'Home',
  end: 'End',
  pageup: 'PageUp',
  pgup: 'PageUp',
  pagedown: 'PageDown',
  pgdn: 'PageDown',
  arrowleft: 'Left',
  arrowup: 'Up',
  arrowright: 'Right',
  arrowdown: 'Down',
};

const MAC_KEY_CODES = {
  Return: 36,
  Tab: 48,
  Escape: 53,
  space: 49,
  BackSpace: 51,
  Delete: 117,
  Home: 115,
  End: 119,
  PageUp: 116,
  PageDown: 121,
  Left: 123,
  Right: 124,
  Down: 125,
  Up: 126,
};

const WIN_KEYS = {
  Return: '{ENTER}',
  Tab: '{TAB}',
  Escape: '{ESC}',
  space: ' ',
  BackSpace: '{BACKSPACE}',
  Delete: '{DEL}',
  Insert: '{INSERT}',
  Home: '{HOME}',
  End: '{END}',
  PageUp: '{PGUP}',
  PageDown: '{PGDN}',
  Left: '{LEFT}',
  Right: '{RIGHT}',
  Up: '{UP}',
  Down: '{DOWN}',
};

/**
 * Normalize a key chord into canonical modifiers and key name.
 * @param {string} combo
 * @returns {{ modifiers: string[], key: string }}
 */
export function splitCombo(combo) {
  const raw = String(combo || '').trim();
  if (!raw) throw new Error('key combo must be a non-empty string');
  const parts = raw === '+' ? ['+'] : raw.split('+').filter(Boolean);
  const modifiers = [
    ...new Set(parts.slice(0, -1).map((part) => MOD_ALIASES[part.trim().toLowerCase()]).filter(Boolean)),
  ];
  const keyPart = parts[parts.length - 1];
  const key = KEY_CANON[keyPart.toLowerCase()] || keyPart;
  return { modifiers, key };
}

function wtypeArgs({ modifiers, key }) {
  const args = [];
  for (const mod of modifiers) {
    args.push('-M', mod === 'meta' ? 'logo' : mod);
  }
  args.push('-k', key);
  for (const mod of [...modifiers].reverse()) {
    args.push('-m', mod === 'meta' ? 'logo' : mod);
  }
  return args;
}

function xdotoolCombo({ modifiers, key }) {
  const mapped = modifiers.map((mod) => (mod === 'meta' ? 'super' : mod));
  return [...mapped, key].join('+');
}

function macScript({ modifiers, key }) {
  const using = modifiers.map(
    (mod) =>
      ({
        control: 'control down',
        alt: 'option down',
        shift: 'shift down',
        meta: 'command down',
      })[mod],
  );
  const suffix = using.length ? ` using {${using.join(', ')}}` : '';
  if (key.length === 1) {
    return `tell application "System Events" to keystroke "${key.replace(/["\\]/g, '\\$&')}"${suffix}`;
  }
  const fMatch = /^F([1-9]|1[0-2])$/.exec(key);
  const code = fMatch
    ? ({ 1: 122, 2: 120, 3: 99, 4: 118, 5: 96, 6: 97, 7: 98, 8: 100, 9: 101, 10: 109, 11: 103, 12: 111 }[
        Number(fMatch[1])
      ])
    : MAC_KEY_CODES[key];
  if (code === undefined) throw new Error(`Unsupported macOS key "${key}"`);
  return `tell application "System Events" to key code ${code}${suffix}`;
}

function winSendKeys({ modifiers, key }) {
  const prefix = modifiers
    .map((mod) => {
      if (mod === 'control') return '^';
      if (mod === 'alt') return '%';
      if (mod === 'shift') return '+';
      throw new Error('Windows SendKeys does not support the meta/Windows key');
    })
    .join('');
  const fMatch = /^F([1-9]|1[0-2])$/.exec(key);
  const body = fMatch ? `{F${fMatch[1]}}` : WIN_KEYS[key] ?? key;
  return `${prefix}${body}`;
}

function psQuote(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

function captureScript(out, region) {
  const save = `$bmp.Save(${psQuote(out)}, [System.Drawing.Imaging.ImageFormat]::Png)`;
  const capture = region
    ? `$g.CopyFromScreen(${region.x}, ${region.y}, 0, 0, $bmp.Size)`
    : '$g.CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size)';
  const bounds = region
    ? `$bounds = New-Object System.Drawing.Rectangle ${region.x}, ${region.y}, ${region.width}, ${region.height}`
    : '$bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds';
  return [
    'Add-Type -AssemblyName System.Drawing',
    'Add-Type -AssemblyName System.Windows.Forms',
    '$ErrorActionPreference = "Stop"',
    bounds,
    '$bmp = New-Object System.Drawing.Bitmap $bounds.Width, $bounds.Height',
    '$g = [System.Drawing.Graphics]::FromImage($bmp)',
    capture,
    save,
    '$g.Dispose()',
    '$bmp.Dispose()',
  ].join('; ');
}

function step(bin, args, stdin, ignoreOutput = false) {
  return { bin, args, stdin, ignoreOutput };
}

/** Map an internal backend id to the tool family plan builders understand. */
export function normalizeBackend(backend) {
  if (backend === 'hyprland') return 'hyprland';
  if (backend === 'wayland-generic' || backend === 'sway') return 'wayland';
  if (backend === 'x11' || backend === 'sway-x11') return 'x11';
  if (backend === 'macos') return 'macos';
  if (backend === 'windows') return 'windows';
  if (backend === 'gnome' || backend === 'kde') return 'gnome';
  return 'unknown';
}

/**
 * Build the command plan for an operation. Pure: performs no I/O.
 * @param {string} backend Backend id (see normalizeBackend).
 * @param {'capture'|'type'|'key'|'clipboard-copy'|'clipboard-paste'|'windows-list'|'window-focus'} op
 * @param {Record<string, any>} [options]
 * @returns {Array<{ bin: string, args: string[], stdin?: string }>}
 */
export function buildPlan(backend, op, options = {}) {
  const family = normalizeBackend(backend);

  if (family === 'unknown') {
    throw new Error(`No desktop backend available for "${backend}"`);
  }

  switch (op) {
    case 'capture': {
      const out = path.resolve(options.out || 'screenshot.png');
      const { region } = options;
      if (family === 'hyprland' || family === 'wayland') {
        const args = [];
        if (region) args.push('-g', `${region.x},${region.y} ${region.width}x${region.height}`);
        if (options.monitor) args.push('-o', String(options.monitor));
        args.push(out);
        return [step('grim', args)];
      }
      if (family === 'x11') {
        const args = region
          ? ['-a', `${region.x},${region.y},${region.width},${region.height}`, out]
          : [out];
        return [step('scrot', args)];
      }
      if (family === 'macos') {
        const args = ['-x'];
        if (region) args.push('-R', `${region.x},${region.y},${region.width},${region.height}`);
        args.push(out);
        return [step('screencapture', args)];
      }
      if (family === 'windows') {
        return [
          step('powershell', [
            '-NoProfile',
            '-NonInteractive',
            '-Command',
            captureScript(out, region),
          ]),
        ];
      }
      throw new Error(`Capture is not implemented for backend "${backend}"`);
    }

    case 'type': {
      const text = String(options.text ?? '');
      if (family === 'hyprland' || family === 'wayland') {
        return [step('wtype', ['--', text])];
      }
      if (family === 'x11') {
        return [step('xdotool', ['type', '--', text])];
      }
      if (family === 'macos') {
        return [
          step('pbcopy', [], text),
          step('osascript', ['-e', 'tell application "System Events" to keystroke "v" using command down']),
        ];
      }
      if (family === 'windows') {
        const script = [
          'Add-Type -AssemblyName System.Windows.Forms',
          '$input | Set-Clipboard',
          'Start-Sleep -Milliseconds 80',
          "[System.Windows.Forms.SendKeys]::SendWait('^v')",
        ].join('; ');
        return [step('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], text)];
      }
      throw new Error(`Text input is not implemented for backend "${backend}"`);
    }

    case 'key': {
      const parsed = splitCombo(options.combo);
      if (family === 'hyprland' || family === 'wayland') {
        return [step('wtype', wtypeArgs(parsed))];
      }
      if (family === 'x11') {
        return [step('xdotool', ['key', xdotoolCombo(parsed)])];
      }
      if (family === 'macos') {
        return [step('osascript', ['-e', macScript(parsed)])];
      }
      if (family === 'windows') {
        return [
          step('powershell', [
            '-NoProfile',
            '-NonInteractive',
            '-Command',
            `Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SendKeys]::SendWait(${psQuote(
              winSendKeys(parsed),
            )})`,
          ]),
        ];
      }
      throw new Error(`Key input is not implemented for backend "${backend}"`);
    }

    case 'clipboard-copy': {
      const text = String(options.text ?? '');
      if (family === 'hyprland' || family === 'wayland') return [step('wl-copy', [], text, true)];
      if (family === 'x11') return [step('xclip', ['-selection', 'clipboard'], text, true)];
      if (family === 'macos') return [step('pbcopy', [], text)];
      if (family === 'windows') {
        return [step('powershell', ['-NoProfile', '-NonInteractive', '-Command', '$input | Set-Clipboard'], text)];
      }
      if (family === 'gnome') {
        return [step('wl-copy', [], text, true)];
      }
      throw new Error(`Clipboard is not implemented for backend "${backend}"`);
    }

    case 'clipboard-paste': {
      if (family === 'hyprland' || family === 'wayland') return [step('wl-paste', ['--no-newline'])];
      if (family === 'x11') return [step('xclip', ['-selection', 'clipboard', '-o'])];
      if (family === 'macos') return [step('pbpaste', [])];
      if (family === 'windows') return [step('powershell', ['-NoProfile', '-NonInteractive', '-Command', 'Get-Clipboard -Raw'])];
      if (family === 'gnome') return [step('wl-paste', ['--no-newline'])];
      throw new Error(`Clipboard is not implemented for backend "${backend}"`);
    }

    case 'windows-list': {
      if (family === 'hyprland') return [step('hyprctl', ['clients', '-j'])];
      if (family === 'x11') return [step('wmctrl', ['-l'])];
      if (family === 'macos') {
        return [
          step('osascript', [
            '-e',
            'tell application "System Events" to get name of every process whose background only is false',
          ]),
        ];
      }
      if (family === 'windows') {
        return [
          step('powershell', [
            '-NoProfile',
            '-NonInteractive',
            '-Command',
            'Get-Process | Where-Object { $_.MainWindowTitle } | Select-Object Id, ProcessName, MainWindowTitle | ConvertTo-Json -Compress',
          ]),
        ];
      }
      throw new Error(`Window listing is not implemented for backend "${backend}"`);
    }

    case 'window-focus': {
      const target = String(options.target ?? '');
      if (!target) throw new Error('window-focus requires a target');
      if (family === 'hyprland') {
        return [step('bash', [path.join(HERE, 'hypr-manager.sh'), 'focus-window', target])];
      }
      if (family === 'x11') return [step('xdotool', ['search', '--name', target, 'windowactivate'])];
      if (family === 'macos') {
        return [
          step('osascript', ['-e', `tell application ${JSON.stringify(target)} to activate`]),
        ];
      }
      if (family === 'windows') {
        return [
          step('powershell', [
            '-NoProfile',
            '-NonInteractive',
            '-Command',
            `(New-Object -ComObject WScript.Shell).AppActivate(${psQuote(target)})`,
          ]),
        ];
      }
      throw new Error(`Window focus is not implemented for backend "${backend}"`);
    }

    default:
      throw new Error(`Unknown desktop operation: ${op}`);
  }
}

/**
 * Tools each backend needs, used to compute real capabilities.
 * @param {string} backend
 */
export function backendRequirements(backend) {
  const family = normalizeBackend(backend);
  switch (family) {
    case 'hyprland':
      return { capture: ['grim'], input: ['wtype'], clipboard: ['wl-copy', 'wl-paste'], windows: ['hyprctl'] };
    case 'wayland':
      return { capture: ['grim'], input: ['wtype'], clipboard: ['wl-copy', 'wl-paste'], windows: [] };
    case 'x11':
      return { capture: ['scrot'], input: ['xdotool'], clipboard: ['xclip'], windows: ['wmctrl'] };
    case 'macos':
      return { capture: ['screencapture'], input: ['osascript'], clipboard: ['pbcopy', 'pbpaste'], windows: ['osascript'] };
    case 'windows':
      return { capture: ['powershell'], input: ['powershell'], clipboard: ['powershell'], windows: ['powershell'] };
    case 'gnome':
      return { capture: [], input: [], clipboard: ['wl-copy', 'wl-paste'], windows: [] };
    default:
      return { capture: [], input: [], clipboard: [], windows: [] };
  }
}

/**
 * Report which desktop operations actually work on this host.
 * @param {string} backend
 * @param {NodeJS.ProcessEnv} [env]
 */
export function desktopCapabilities(backend, env = process.env) {
  const needs = backendRequirements(backend);
  const has = (tools) => tools.length > 0 && tools.every((tool) => Boolean(whichSync(tool, env)));
  return {
    capture: has(needs.capture),
    input: has(needs.input),
    clipboard: has(needs.clipboard),
    windows: has(needs.windows),
  };
}

/**
 * Execute a command plan. Returns per-step stdout; `clipboard-paste` returns the
 * first non-empty stdout.
 * @param {Array<{ bin: string, args: string[], stdin?: string, ignoreOutput?: boolean }>} plan
 */
export function runPlan(plan) {
  const outputs = [];
  for (const item of plan) {
    const result = spawnSync(item.bin, item.args, {
      input: item.stdin,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      windowsHide: true,
      // Clipboard writers daemonize (wl-copy, xclip) and would keep inherited
      // pipes open forever; ignore their output so spawnSync can return.
      stdio: item.ignoreOutput ? ['pipe', 'ignore', 'ignore'] : 'pipe',
    });
    if (result.error) {
      throw new Error(`${item.bin} failed: ${result.error.message}`);
    }
    if (result.status !== 0) {
      const stderr = (result.stderr || '').trim();
      throw new Error(`${item.bin} exited with ${result.status}${stderr ? `: ${stderr}` : ''}`);
    }
    outputs.push(result.stdout || '');
  }
  return outputs;
}

/**
 * Detected backend plus supported operations.
 * @param {{ backend?: string, env?: NodeJS.ProcessEnv }} [options]
 */
export function desktopInfo({ backend, env = process.env } = {}) {
  const detected = detectDesktop(env);
  const id = backend || detected.id;
  return {
    backend: id,
    family: normalizeBackend(id),
    session: detected.session,
    capabilities: desktopCapabilities(id, env),
  };
}

function parseWindows(raw, backend) {
  const family = normalizeBackend(backend);
  if (family === 'hyprland') {
    return JSON.parse(raw).map((c) => ({
      id: c.address,
      class: c.class,
      title: c.title,
      workspace: c.workspace?.id ?? null,
    }));
  }
  if (family === 'windows') {
    const parsed = raw.trim() ? JSON.parse(raw) : [];
    return (Array.isArray(parsed) ? parsed : [parsed]).map((p) => ({
      id: p.Id,
      class: p.ProcessName,
      title: p.MainWindowTitle,
    }));
  }
  if (family === 'macos') {
    return raw
      .split(',')
      .map((name) => name.trim())
      .filter(Boolean)
      .map((name) => ({ id: name, class: name, title: name }));
  }
  return raw
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      const [id, ...rest] = line.split(/\s+/);
      return { id, title: rest.slice(2).join(' ') };
    });
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function usage() {
  console.error(`Usage: desktop.mjs <command> [options]

Commands:
  info                                 Detected backend and supported operations
  capture --out <png> [--region x,y,w,h | --monitor <name>]
  type <text>                          Type text into the focused window
  key <combo>                          Send a key chord (e.g. ctrl+a, shift+Tab)
  clipboard-copy [text]                Write text to the clipboard (stdin if omitted)
  clipboard-paste                      Print clipboard text
  windows                              List windows (JSON)
  focus <target>                       Focus a window by address/class/title

Global:
  --backend <id>                       Force a backend (hyprland, x11, wayland, macos, windows)
  --compact                            Compact JSON output`);
}

function parseRegion(value) {
  const parts = String(value)
    .split(',')
    .map((n) => Number(n.trim()));
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) {
    throw new Error('Invalid --region; expected x,y,w,h');
  }
  return { x: parts[0], y: parts[1], width: parts[2], height: parts[3] };
}

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('--')) {
      args._.push(token);
      continue;
    }
    const [name, inline] = token.slice(2).split('=');
    if (inline !== undefined) {
      args[name] = inline;
    } else if (argv[i + 1] && !argv[i + 1].startsWith('--')) {
      args[name] = argv[++i];
    } else {
      args[name] = true;
    }
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const cmd = args._[0];
  if (!cmd || cmd === 'help' || args.help) {
    usage();
    process.exit(cmd ? 0 : 1);
  }

  const explicit = args.backend ? String(args.backend) : undefined;
  const info = desktopInfo({ backend: explicit });

  switch (cmd) {
    case 'info':
      console.log(JSON.stringify(info, null, args.compact ? 0 : 2));
      return;
    case 'capture': {
      if (!args.out) throw new Error('capture requires --out <png>');
      const region = args.region ? parseRegion(args.region) : undefined;
      runPlan(buildPlan(info.backend, 'capture', { out: args.out, region, monitor: args.monitor }));
      console.log(JSON.stringify({ out: path.resolve(String(args.out)), backend: info.backend }));
      return;
    }
    case 'type': {
      const text = args._[1] ?? '';
      runPlan(buildPlan(info.backend, 'type', { text }));
      console.log(JSON.stringify({ typed: text.length, backend: info.backend }));
      return;
    }
    case 'key': {
      const combo = args._[1];
      if (!combo) throw new Error('key requires a combo (e.g. ctrl+a)');
      runPlan(buildPlan(info.backend, 'key', { combo }));
      console.log(JSON.stringify({ combo, backend: info.backend }));
      return;
    }
    case 'clipboard-copy': {
      const text = args._[1] ?? fs.readFileSync(0, 'utf8');
      runPlan(buildPlan(info.backend, 'clipboard-copy', { text }));
      console.log(JSON.stringify({ copied: text.length, backend: info.backend }));
      return;
    }
    case 'clipboard-paste': {
      const [text] = runPlan(buildPlan(info.backend, 'clipboard-paste'));
      process.stdout.write(text);
      return;
    }
    case 'windows': {
      const [raw] = runPlan(buildPlan(info.backend, 'windows-list'));
      console.log(JSON.stringify(parseWindows(raw, info.backend), null, args.compact ? 0 : 2));
      return;
    }
    case 'focus': {
      const target = args._[1];
      if (!target) throw new Error('focus requires a target');
      runPlan(buildPlan(info.backend, 'window-focus', { target }));
      console.log(JSON.stringify({ focused: target, backend: info.backend }));
      return;
    }
    default:
      usage();
      process.exit(1);
  }
}

if (isMainModule(import.meta.url)) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
