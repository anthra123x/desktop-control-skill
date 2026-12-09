/**
 * Skill directory resolution and dependency-free `.env` loader.
 *
 * The skill can be installed anywhere (OpenCode, Claude Code, Antigravity,
 * Cursor, Codex, or a plain checkout). Internal scripts locate themselves via
 * `import.meta.url`; external scratch scripts can set `DESKTOP_CONTROL_DIR`.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Absolute path to the skill root (one level above `scripts/`). */
export const SKILL_DIR = process.env.DESKTOP_CONTROL_DIR
  ? path.resolve(process.env.DESKTOP_CONTROL_DIR)
  : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Parse a `.env` file body into a plain object.
 * Supports `KEY=value`, `export KEY=value`, `# comments`, and quoted values.
 * @param {string} content
 * @returns {Record<string, string>}
 */
export function parseEnv(content) {
  const result = {};
  for (const rawLine of String(content).split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!match) continue;
    let value = match[2].trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    result[match[1]] = value;
  }
  return result;
}

/**
 * Load a `.env` file into `env` without overriding already-defined variables.
 * @param {string} [filePath] Defaults to `<SKILL_DIR>/.env`.
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {Record<string, string>} Variables actually applied.
 */
export function loadEnvFile(filePath = path.join(SKILL_DIR, '.env'), env = process.env) {
  if (!fs.existsSync(filePath)) return {};
  const parsed = parseEnv(fs.readFileSync(filePath, 'utf8'));
  const applied = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (env[key] === undefined) {
      env[key] = value;
      applied[key] = value;
    }
  }
  return applied;
}

/**
 * True when the module identified by `metaUrl` is the process entrypoint.
 * Resolves symlinks so harness installs that link the skill still run the CLI.
 * @param {string} metaUrl
 */
export function isMainModule(metaUrl) {
  const invoked = process.argv[1];
  if (!invoked) return false;
  const self = fileURLToPath(metaUrl);
  try {
    return fs.realpathSync(self) === fs.realpathSync(invoked);
  } catch {
    return path.resolve(self) === path.resolve(invoked);
  }
}
