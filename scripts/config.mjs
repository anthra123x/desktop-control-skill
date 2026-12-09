/**
 * Centralized defaults, key mappings, viewport presets, and timeout helpers
 * for the zero-dependency desktop-control CDP stack.
 */

import { loadEnvFile, SKILL_DIR } from './env.mjs';

// Load `<SKILL_DIR>/.env` before reading any process.env value below.
loadEnvFile();

export { SKILL_DIR };

export const DEFAULT_CDP_URL = process.env.CDP_URL || 'http://127.0.0.1:9222';

/**
 * Parse a positive integer from an env var or string input.
 * @param {string | number | undefined | null} value
 * @returns {number | null}
 */
export function parsePositiveInt(value) {
  if (value === undefined || value === null || value === '') {
    return null;
  }
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
}

const ENV_TIMEOUT_MS = parsePositiveInt(process.env.CDP_TIMEOUT_MS);

export const DEFAULT_TIMEOUTS = Object.freeze({
  navigate: ENV_TIMEOUT_MS ?? 25000,
  settled: ENV_TIMEOUT_MS ?? 25000,
  selector: ENV_TIMEOUT_MS ?? 15000,
  text: ENV_TIMEOUT_MS ?? 15000,
  path: ENV_TIMEOUT_MS ?? 20000,
  networkIdle: ENV_TIMEOUT_MS ?? 15000,
  browserLaunch: ENV_TIMEOUT_MS ?? 12000,
  skeletonPause: ENV_TIMEOUT_MS ?? 12000,
  poll: 120,
  settledPoll: 150,
  postSettle: 220,
});

export const VIEWPORT_PRESETS = Object.freeze({
  desktop: Object.freeze({ width: 1440, height: 900, deviceScaleFactor: 1, mobile: false }),
  laptop: Object.freeze({ width: 1280, height: 800, deviceScaleFactor: 1, mobile: false }),
  tablet: Object.freeze({ width: 768, height: 1024, deviceScaleFactor: 2, mobile: true }),
  mobile: Object.freeze({ width: 390, height: 844, deviceScaleFactor: 2, mobile: true }),
  wide: Object.freeze({ width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false }),
});

/**
 * Parse a viewport preset name, custom "WIDTHxHEIGHT" string, or viewport object.
 * @param {string | { width: number, height: number, deviceScaleFactor?: number, mobile?: boolean, exactCssViewport?: boolean }} spec
 */
export function parseViewportSpec(spec) {
  if (spec && typeof spec === 'object') {
    const width = Number(spec.width);
    const height = Number(spec.height);
    if (width > 0 && height > 0) {
      return {
        ...spec,
        width: Math.round(width),
        height: Math.round(height),
      };
    }
    throw new Error(`Invalid viewport dimensions object: ${JSON.stringify(spec)}`);
  }

  if (typeof spec === 'string') {
    const trimmed = spec.trim();
    if (VIEWPORT_PRESETS[trimmed]) {
      return { ...VIEWPORT_PRESETS[trimmed] };
    }
    const match = /^(\d{2,5})x(\d{2,5})$/i.exec(trimmed);
    if (match) {
      const width = Number(match[1]);
      const height = Number(match[2]);
      if (width > 0 && height > 0) {
        return {
          width,
          height,
          deviceScaleFactor: width <= 820 ? 2 : 1,
          mobile: width <= 820,
        };
      }
    }
  }

  throw new Error(
    `Invalid viewport preset or dimensions: ${String(spec)}. Valid presets: ${Object.keys(VIEWPORT_PRESETS).join(', ')} or WxH`,
  );
}

export const DEFAULT_MOTION_SELECTORS = Object.freeze([
  '[class*="animate"]',
  '[class*="transition"]',
  '[class*="skeleton"]',
  '[aria-busy="true"]',
]);

const FUNCTION_KEYS = Object.fromEntries(
  Array.from({ length: 12 }, (_, idx) => {
    const num = idx + 1;
    const key = `F${num}`;
    const codeNum = 111 + num;
    return [key, { key, code: key, keyCode: codeNum, windowsVirtualKeyCode: codeNum }];
  }),
);

export const KEY_DEFS = Object.freeze({
  Backspace: { key: 'Backspace', code: 'Backspace', keyCode: 8, windowsVirtualKeyCode: 8 },
  Tab: { key: 'Tab', code: 'Tab', keyCode: 9, windowsVirtualKeyCode: 9 },
  Enter: { key: 'Enter', code: 'Enter', keyCode: 13, windowsVirtualKeyCode: 13, text: '\r' },
  Shift: { key: 'Shift', code: 'ShiftLeft', keyCode: 16, windowsVirtualKeyCode: 16 },
  Control: { key: 'Control', code: 'ControlLeft', keyCode: 17, windowsVirtualKeyCode: 17 },
  Alt: { key: 'Alt', code: 'AltLeft', keyCode: 18, windowsVirtualKeyCode: 18 },
  Escape: { key: 'Escape', code: 'Escape', keyCode: 27, windowsVirtualKeyCode: 27 },
  Space: { key: ' ', code: 'Space', keyCode: 32, windowsVirtualKeyCode: 32, text: ' ' },
  PageUp: { key: 'PageUp', code: 'PageUp', keyCode: 33, windowsVirtualKeyCode: 33 },
  PageDown: { key: 'PageDown', code: 'PageDown', keyCode: 34, windowsVirtualKeyCode: 34 },
  End: { key: 'End', code: 'End', keyCode: 35, windowsVirtualKeyCode: 35 },
  Home: { key: 'Home', code: 'Home', keyCode: 36, windowsVirtualKeyCode: 36 },
  ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37, windowsVirtualKeyCode: 37 },
  ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38, windowsVirtualKeyCode: 38 },
  ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39, windowsVirtualKeyCode: 39 },
  ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40, windowsVirtualKeyCode: 40 },
  Insert: { key: 'Insert', code: 'Insert', keyCode: 45, windowsVirtualKeyCode: 45 },
  Delete: { key: 'Delete', code: 'Delete', keyCode: 46, windowsVirtualKeyCode: 46 },
  Meta: { key: 'Meta', code: 'MetaLeft', keyCode: 91, windowsVirtualKeyCode: 91 },
  ...FUNCTION_KEYS,
});

const KEY_ALIASES = Object.freeze({
  esc: 'Escape',
  return: 'Enter',
  del: 'Delete',
  ins: 'Insert',
  pgup: 'PageUp',
  pgdn: 'PageDown',
  ' ': 'Space',
  spacebar: 'Space',
  ctrl: 'Control',
  cmd: 'Meta',
  super: 'Meta',
});

const MODIFIER_MASKS = Object.freeze({
  alt: 1,
  control: 2,
  ctrl: 2,
  meta: 4,
  cmd: 4,
  super: 4,
  shift: 8,
});

function resolveSingleKeyDef(rawKey) {
  const normalized = KEY_ALIASES[rawKey.toLowerCase()] || rawKey;
  if (KEY_DEFS[normalized]) {
    return { ...KEY_DEFS[normalized] };
  }
  if (rawKey.length === 1) {
    const upper = rawKey.toUpperCase().charCodeAt(0);
    const isAlpha = /^[a-z]$/i.test(rawKey);
    const isDigit = /^\d$/.test(rawKey);
    return {
      key: rawKey,
      code: isAlpha ? `Key${rawKey.toUpperCase()}` : isDigit ? `Digit${rawKey}` : rawKey,
      keyCode: upper,
      windowsVirtualKeyCode: upper,
      text: rawKey,
    };
  }
  return {
    key: rawKey,
    code: rawKey,
    keyCode: 0,
    windowsVirtualKeyCode: 0,
  };
}

/**
 * Resolve a single key ("Enter", "ArrowLeft", "F5") or modifier chord ("Control+a", "Shift+Tab").
 * @param {string} keyOrCombo
 * @returns {{ def: { key: string, code: string, keyCode: number, windowsVirtualKeyCode: number, text?: string }, modifiers: number }}
 */
export function resolveKeyCombo(keyOrCombo) {
  const input = String(keyOrCombo || '');
  if (!input) {
    throw new Error('keyName must be a non-empty string');
  }
  const parts = input === '+' ? ['+'] : input.split('+').filter(Boolean);
  let modifiers = 0;

  if (parts.length > 1) {
    for (let i = 0; i < parts.length - 1; i += 1) {
      const bit = MODIFIER_MASKS[parts[i].trim().toLowerCase()];
      if (!bit) {
        throw new Error(`Unsupported key modifier "${parts[i]}" in "${keyOrCombo}"`);
      }
      modifiers |= bit;
    }
  }

  const primary = parts[parts.length - 1];
  const def = resolveSingleKeyDef(primary);
  return { def, modifiers };
}

