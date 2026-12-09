#!/usr/bin/env node
/**
 * Install (link or copy) this skill into an agent harness skills directory.
 *
 * Targets are chosen explicitly with --target, or by --harness name. The script
 * never overwrites an unrelated directory unless --force is passed.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SKILL_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Prefer the `name` from SKILL.md so clones with any folder name install correctly. */
function resolveSkillName() {
  try {
    const front = fs.readFileSync(path.join(SKILL_DIR, 'SKILL.md'), 'utf8').match(/^---\r?\n([\s\S]*?)\r?\n---/);
    const name = front && /^name:\s*(\S+)\s*$/m.exec(front[1]);
    if (name) return name[1];
  } catch {
    // Fall back to the directory name.
  }
  return path.basename(SKILL_DIR);
}

const SKILL_NAME = resolveSkillName();

const HARNESSES = {
  opencode: ['.config/opencode/skills', '.opencode/skills'],
  claude: ['.claude/skills'],
  antigravity: ['.gemini/config/skills'],
  cursor: ['.cursor/skills'],
  codex: ['.codex/skills'],
  agents: ['.agents/skills'],
};

function usage() {
  console.error(`Usage: install.mjs [options]

Options:
  --target <dir>     Install into this skills directory (skill name appended)
  --harness <name>   ${Object.keys(HARNESSES).join(', ')}
  --copy             Copy files instead of creating a symlink/junction
  --force            Replace an existing, unrelated directory at the target
  --print            Only print the resolved target path
  --help

Examples:
  node scripts/install.mjs --harness opencode
  node scripts/install.mjs --harness claude --copy
  node scripts/install.mjs --target "$HOME/.config/opencode/skills"
`);
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--copy') args.copy = true;
    else if (token === '--force') args.force = true;
    else if (token === '--print') args.print = true;
    else if (token === '--help' || token === '-h') args.help = true;
    else if (token === '--target') args.target = argv[++i];
    else if (token === '--harness') args.harness = argv[++i];
    else if (token.startsWith('--target=')) args.target = token.slice('--target='.length);
    else if (token.startsWith('--harness=')) args.harness = token.slice('--harness='.length);
    else {
      console.error(`Unknown argument: ${token}`);
      process.exit(1);
    }
  }
  return args;
}

function resolveTarget(args) {
  if (args.target) return path.join(path.resolve(args.target), SKILL_NAME);
  if (!args.harness) {
    throw new Error('Provide --harness <name> or --target <dir>. Run --help for options.');
  }
  const roots = HARNESSES[args.harness];
  if (!roots) throw new Error(`Unknown harness "${args.harness}". Known: ${Object.keys(HARNESSES).join(', ')}`);

  const existing = roots
    .map((rel) => path.join(os.homedir(), rel))
    .find((dir) => fs.existsSync(dir));
  const root = existing || path.join(os.homedir(), roots[0]);
  return path.join(root, SKILL_NAME);
}

function samePath(a, b) {
  try {
    return fs.realpathSync(a) === fs.realpathSync(b);
  } catch {
    return false;
  }
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    usage();
    return;
  }

  const target = resolveTarget(args);
  if (args.print) {
    console.log(target);
    return;
  }

  fs.mkdirSync(path.dirname(target), { recursive: true });

  if (fs.existsSync(target)) {
    if (samePath(target, SKILL_DIR)) {
      console.log(`Already installed at ${target}`);
      printNextSteps(target);
      return;
    }
    if (!args.force) {
      throw new Error(
        `Target already exists and is not this skill: ${target}\n` +
          'Pass --force to replace it (this deletes the existing directory).',
      );
    }
    fs.rmSync(target, { recursive: true, force: true });
  }

  if (args.copy) {
    fs.cpSync(SKILL_DIR, target, {
      recursive: true,
      filter: (src) => {
        const rel = path.relative(SKILL_DIR, src);
        return !rel.split(path.sep).some((part) => ['.git', 'node_modules', 'scratch'].includes(part));
      },
    });
    console.log(`Copied skill to ${target}`);
  } else {
    const type = process.platform === 'win32' ? 'junction' : 'dir';
    fs.symlinkSync(SKILL_DIR, target, type);
    console.log(`Linked ${target} -> ${SKILL_DIR}`);
  }

  printNextSteps(target);
}

function printNextSteps(target) {
  console.log('');
  console.log('Next steps:');
  console.log(`  export DESKTOP_CONTROL_DIR="${target}"   # POSIX`);
  console.log(`  $env:DESKTOP_CONTROL_DIR = "${target}"   # PowerShell`);
  console.log(`  node "${path.join(target, 'scripts', 'cdp-cli.mjs')}" doctor`);
}

main();
