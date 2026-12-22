import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_CONFIG, findCodex, launchSpec, loadConfig } from '../template/ai-team/codex-test.mjs';

export const KIT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const VERSION = JSON.parse(fs.readFileSync(path.join(KIT_ROOT, 'package.json'), 'utf8')).version;

export const MARK_START = '<!-- claude-codex-kit:start -->';
export const MARK_END = '<!-- claude-codex-kit:end -->';
export const MANAGED_TAG = 'managed-by: claude-codex-kit';
export const RUN_CMD = 'node .ai-team/codex-test.mjs';
export const ALLOW_RULES = [`Bash(${RUN_CMD}:*)`, `PowerShell(${RUN_CMD}:*)`];
export const GITIGNORE_LINE = '.ai-team/reports/';

/** Files the kit owns. They are overwritten on every init. [template path, project path] */
const KIT_FILES = [
  ['ai-team/codex-test.mjs', '.ai-team/codex-test.mjs'],
  ['ai-team/tester-prompt.md', '.ai-team/tester-prompt.md'],
  ['ai-team/verdict.schema.json', '.ai-team/verdict.schema.json'],
];
/** Slash commands. These are overwritten only if they carry MANAGED_TAG (or with --force). */
const COMMAND_FILES = [
  ['claude/commands/build.md', '.claude/commands/build.md'],
  ['claude/commands/codex-test.md', '.claude/commands/codex-test.md'],
];
/** Files that belong to the user. They are created once and then left alone (unless --force). */
const USER_FILES = [
  ['ai-team/config.json', '.ai-team/config.json'],
  ['ai-team/TASK.md', '.ai-team/TASK.md'],
  ['ai-team/disputes.md', '.ai-team/disputes.md'],
];
/** Marked sections inserted into the agents' instruction files. */
const SECTIONS = [
  ['sections/CLAUDE.md', 'CLAUDE.md'],
  ['sections/AGENTS.md', 'AGENTS.md'],
];

const tpl = (rel) => path.join(KIT_ROOT, 'template', rel);
const read = (p) => fs.readFileSync(p, 'utf8');
const exists = (p) => fs.existsSync(p);
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const SECTION_RE = new RegExp(`${escapeRe(MARK_START)}[\\s\\S]*?${escapeRe(MARK_END)}`);

function write(p, text) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, text);
}

/** Inserts or replaces the kit's marked section, leaving the rest of the file alone. */
export function upsertSection(text, body) {
  const block = `${MARK_START}\n${body.trim()}\n${MARK_END}`;
  if (!text || !text.trim()) return block + '\n';
  if (SECTION_RE.test(text)) return text.replace(SECTION_RE, () => block);
  return text.replace(/\s*$/, '') + '\n\n' + block + '\n';
}

/** Removes the kit's marked section. Returns '' if nothing else is left. */
export function removeSection(text) {
  const out = text.replace(SECTION_RE, '').replace(/\s*$/, '');
  return out.trim() ? out + '\n' : '';
}

function readSettings(file) {
  if (!exists(file)) return {};
  // Strip a UTF-8 BOM (Windows editors add one). Throws on invalid JSON, and the caller handles it.
  return JSON.parse(read(file).replace(/^\uFEFF/, ''));
}

/**
 * Installs or updates the kit in `target`.
 * Returns a list of [action, path] pairs: wrote | kept | skipped | updated | warn.
 */
export function init(target, { force = false } = {}) {
  const root = path.resolve(target);
  fs.mkdirSync(root, { recursive: true });
  const log = [];
  const dst = (rel) => path.join(root, rel);

  for (const [src, rel] of KIT_FILES) {
    write(dst(rel), read(tpl(src)));
    log.push(['wrote', rel]);
  }

  for (const [src, rel] of COMMAND_FILES) {
    if (exists(dst(rel)) && !read(dst(rel)).includes(MANAGED_TAG) && !force) {
      log.push(['skipped', `${rel} (an existing command with this name is not from the kit; --force replaces it)`]);
      continue;
    }
    write(dst(rel), read(tpl(src)));
    log.push(['wrote', rel]);
  }

  for (const [src, rel] of USER_FILES) {
    if (exists(dst(rel)) && !force) {
      log.push(['kept', rel]);
      continue;
    }
    write(dst(rel), read(tpl(src)));
    log.push(['wrote', rel]);
  }
  fs.mkdirSync(dst('.ai-team/reports'), { recursive: true });

  for (const [src, rel] of SECTIONS) {
    const before = exists(dst(rel)) ? read(dst(rel)) : '';
    const after = upsertSection(before, read(tpl(src)));
    if (after !== before) {
      write(dst(rel), after);
      log.push([before ? 'updated' : 'wrote', `${rel} (kit section)`]);
    } else {
      log.push(['kept', `${rel} (kit section up to date)`]);
    }
  }

  const settingsRel = '.claude/settings.json';
  try {
    const settings = readSettings(dst(settingsRel));
    settings.permissions ??= {};
    settings.permissions.allow ??= [];
    const missing = ALLOW_RULES.filter((r) => !settings.permissions.allow.includes(r));
    if (missing.length) {
      settings.permissions.allow.push(...missing);
      write(dst(settingsRel), JSON.stringify(settings, null, 2) + '\n');
      log.push(['updated', `${settingsRel} (allows the test runner)`]);
    } else {
      log.push(['kept', settingsRel]);
    }
  } catch {
    log.push(['warn', `${settingsRel} is not valid JSON; add to permissions.allow yourself: ${ALLOW_RULES.join(', ')}`]);
  }

  if (exists(dst('.gitignore')) || exists(dst('.git'))) {
    const gi = exists(dst('.gitignore')) ? read(dst('.gitignore')) : '';
    if (!gi.split(/\r?\n/).includes(GITIGNORE_LINE)) {
      write(dst('.gitignore'), gi + (gi && !gi.endsWith('\n') ? '\n' : '') + GITIGNORE_LINE + '\n');
      log.push(['updated', '.gitignore']);
    }
  }

  return log;
}

/**
 * Removes the kit from `target`. By default it keeps the user's work (TASK.md,
 * config, disputes, test plan, reports); `purge` deletes all of .ai-team/.
 */
export function uninstall(target, { purge = false } = {}) {
  const root = path.resolve(target);
  const log = [];
  const dst = (rel) => path.join(root, rel);

  for (const [, rel] of KIT_FILES) {
    if (exists(dst(rel))) {
      fs.rmSync(dst(rel));
      log.push(['removed', rel]);
    }
  }
  for (const [, rel] of COMMAND_FILES) {
    if (exists(dst(rel)) && read(dst(rel)).includes(MANAGED_TAG)) {
      fs.rmSync(dst(rel));
      log.push(['removed', rel]);
    }
  }
  for (const [, rel] of SECTIONS) {
    if (!exists(dst(rel))) continue;
    const before = read(dst(rel));
    const after = removeSection(before);
    if (after === before) continue;
    if (after) write(dst(rel), after);
    else fs.rmSync(dst(rel));
    log.push(['removed', `${rel} (kit section)`]);
  }

  const settingsRel = '.claude/settings.json';
  if (exists(dst(settingsRel))) {
    try {
      const settings = readSettings(dst(settingsRel));
      const allow = settings.permissions?.allow;
      if (Array.isArray(allow) && allow.some((r) => ALLOW_RULES.includes(r))) {
        settings.permissions.allow = allow.filter((r) => !ALLOW_RULES.includes(r));
        write(dst(settingsRel), JSON.stringify(settings, null, 2) + '\n');
        log.push(['updated', `${settingsRel} (removed the kit's permissions)`]);
      }
    } catch {
      log.push(['warn', `${settingsRel} is not valid JSON; remove the kit's permission rules yourself`]);
    }
  }

  if (purge) {
    if (exists(dst('.ai-team'))) {
      fs.rmSync(dst('.ai-team'), { recursive: true, force: true });
      log.push(['removed', '.ai-team/']);
    }
    if (exists(dst('.gitignore'))) {
      const gi = read(dst('.gitignore'));
      const kept = gi.split(/\r?\n/).filter((l) => l !== GITIGNORE_LINE).join('\n');
      if (kept !== gi) {
        write(dst('.gitignore'), kept);
        log.push(['updated', '.gitignore']);
      }
    }
  } else if (exists(dst('.ai-team'))) {
    log.push(['kept', '.ai-team/ (your task, config, test plan and reports; --purge deletes them)']);
  }
  return log;
}

/** Checks that the environment can run the loop. Returns [{ ok, label, detail }]. */
export function doctor(target) {
  const root = path.resolve(target);
  const checks = [];
  const add = (ok, label, detail = '') => checks.push({ ok, label, detail });

  const major = Number(process.versions.node.split('.')[0]);
  add(major >= 20, 'Node.js >= 20', `found ${process.versions.node}`);

  const teamDir = path.join(root, '.ai-team');
  const installed = exists(path.join(teamDir, 'codex-test.mjs'));
  add(installed ? true : null, 'Kit installed in this folder',
    installed ? root : `not yet; run: npx claude-codex-kit init "${root}"`);

  let cfg = DEFAULT_CONFIG;
  if (installed) {
    try {
      cfg = loadConfig(teamDir);
    } catch (e) {
      add(false, '.ai-team/config.json is valid JSON', e.message);
    }
  }

  const codex = findCodex(cfg);
  add(!!codex, 'Codex CLI found', codex ? `${codex.path} (from ${codex.source})` : 'install: npm i -g @openai/codex');
  if (codex) {
    const run = (args) => {
      const s = launchSpec(codex.path, args);
      return spawnSync(s.cmd, s.args, { shell: s.shell, encoding: 'utf8', windowsHide: true, timeout: 60_000 });
    };
    const ver = run(['--version']);
    add(ver.status === 0, 'Codex runs', (ver.stdout || ver.stderr || String(ver.error || '')).trim());
    const login = run(['login', 'status']);
    add(login.status === 0, 'Codex is logged in',
      login.status === 0 ? (login.stdout || login.stderr).trim() : 'run: codex login');
  }

  const which = spawnSync(process.platform === 'win32' ? 'where' : 'which', ['claude'], { encoding: 'utf8' });
  add(which.status === 0 ? true : null, 'Claude Code found',
    which.status === 0 ? which.stdout.split(/\r?\n/)[0] : 'not on PATH (fine if you use the IDE extension or the desktop app)');
  return checks;
}
