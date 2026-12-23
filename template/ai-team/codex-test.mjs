#!/usr/bin/env node
/**
 * claude-codex-kit test runner. Installed by `claude-codex-kit init`; do not edit
 * (re-running init overwrites it). Settings go in .ai-team/config.json.
 *
 * Hands the project to OpenAI Codex (`codex exec`) for one QA round. Codex
 * writes and runs the tests, then replies with a JSON verdict, which this
 * script turns into .ai-team/reports/latest.md.
 *
 * Usage:  node .ai-team/codex-test.mjs --scope "<what changed, how to run it>" [--round N]
 * Exit:   0 = PASS, 1 = FAIL, 2 = BLOCKED or error
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

export const EXIT = Object.freeze({ PASS: 0, FAIL: 1, BLOCKED: 2 });

export const DEFAULT_CONFIG = Object.freeze({
  maxRounds: 5,
  codexPath: '',
  codexModel: '',
  codexReasoningEffort: 'medium',
  networkAccess: true,
  timeoutMinutes: 30,
  codexExtraArgs: [],
});

const USAGE = `Usage: node .ai-team/codex-test.mjs [--scope "<what changed>"] [--round N]

Runs one Codex QA round on this project and writes .ai-team/reports/latest.md.
Exit code: 0 = PASS, 1 = FAIL, 2 = BLOCKED or error.`;

const isWin = process.platform === 'win32';

function isFile(p) {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

function readText(p) {
  try {
    return fs.readFileSync(p, 'utf8');
  } catch {
    return null;
  }
}

export function loadConfig(teamDir) {
  const raw = readText(path.join(teamDir, 'config.json'));
  return { ...DEFAULT_CONFIG, ...(raw ? JSON.parse(raw.replace(/^\uFEFF/, '')) : {}) };
}

// ---------------------------------------------------------------- find codex

function findOnPath(name) {
  const exts = isWin ? ['.exe', '.cmd', '.bat'] : [''];
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      const file = path.join(dir, name + ext);
      if (isFile(file)) return file;
    }
  }
  return null;
}

function versionOf(name) {
  const m = name.match(/-(\d+(?:\.\d+)*)/);
  return m ? m[1].split('.').map(Number) : [0];
}

function compareVersions(a, b) {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] || 0) - (b[i] || 0);
    if (d) return d;
  }
  return 0;
}

function binDirMatchesHost(dir) {
  const osNames = { win32: ['windows', 'win32'], darwin: ['macos', 'darwin'], linux: ['linux'] }[process.platform] || [process.platform];
  const archNames = { x64: ['x86_64', 'x64', 'amd64'], arm64: ['aarch64', 'arm64'] }[process.arch] || [process.arch];
  const d = dir.toLowerCase();
  return osNames.some((o) => d.includes(o)) && archNames.some((a) => d.includes(a));
}

/** The Codex binary that comes with the OpenAI extension for VS Code, Cursor and similar editors. */
function findInEditorExtensions() {
  const exe = isWin ? 'codex.exe' : 'codex';
  const found = [];
  for (const editor of ['.vscode', '.vscode-insiders', '.cursor', '.windsurf']) {
    const root = path.join(os.homedir(), editor, 'extensions');
    let exts;
    try {
      exts = fs.readdirSync(root);
    } catch {
      continue;
    }
    for (const ext of exts.filter((n) => n.startsWith('openai.chatgpt-'))) {
      const bin = path.join(root, ext, 'bin');
      let plats;
      try {
        plats = fs.readdirSync(bin);
      } catch {
        continue;
      }
      for (const plat of plats.filter(binDirMatchesHost)) {
        const file = path.join(bin, plat, exe);
        if (isFile(file)) found.push({ file, version: versionOf(ext) });
      }
    }
  }
  found.sort((a, b) => compareVersions(b.version, a.version));
  return found.length ? found[0].file : null;
}

/**
 * Finds Codex, in this order: config.json codexPath, the CODEX_PATH env var,
 * PATH, then editor extensions. Returns { path, source }, or null.
 */
export function findCodex(cfg = DEFAULT_CONFIG) {
  if (cfg.codexPath) return isFile(cfg.codexPath) ? { path: cfg.codexPath, source: 'config.json codexPath' } : null;
  if (process.env.CODEX_PATH && isFile(process.env.CODEX_PATH)) return { path: process.env.CODEX_PATH, source: 'CODEX_PATH' };
  const onPath = findOnPath('codex');
  if (onPath) return { path: onPath, source: 'PATH' };
  const bundled = findInEditorExtensions();
  if (bundled) return { path: bundled, source: 'editor extension' };
  return null;
}

/** How to launch Codex. JS entry points run under node, and npm's Windows .cmd shims are bypassed where possible. */
export function launchSpec(codexPath, args) {
  const ext = path.extname(codexPath).toLowerCase();
  if (['.js', '.mjs', '.cjs'].includes(ext)) return { cmd: process.execPath, args: [codexPath, ...args], shell: false };
  if (isWin && (ext === '.cmd' || ext === '.bat')) {
    const js = path.join(path.dirname(codexPath), 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
    if (isFile(js)) return { cmd: process.execPath, args: [js, ...args], shell: false };
    const q = (a) => (/[\s"&|<>^]/.test(a) ? `"${a.replace(/"/g, '""')}"` : a);
    return { cmd: q(codexPath), args: args.map(q), shell: true };
  }
  return { cmd: codexPath, args, shell: false };
}

// ---------------------------------------------------------------- run codex

export function buildCodexArgs(cfg, { root, schema, lastMessage }) {
  const args = [
    'exec', '--skip-git-repo-check', '--color', 'never',
    '-C', root,
    '-s', 'workspace-write',
    '--output-schema', schema,
    '-o', lastMessage,
  ];
  if (cfg.codexModel) args.push('-m', cfg.codexModel);
  if (cfg.codexReasoningEffort) args.push('-c', `model_reasoning_effort=${cfg.codexReasoningEffort}`);
  if (cfg.networkAccess) args.push('-c', 'sandbox_workspace_write.network_access=true');
  args.push(...(cfg.codexExtraArgs || []));
  args.push('-'); // read the prompt from stdin
  return args;
}

function killTree(child) {
  if (isWin) spawnSync('taskkill', ['/T', '/F', '/PID', String(child.pid)], { stdio: 'ignore' });
  else {
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {
      child.kill('SIGKILL');
    }
  }
}

function runProcess(spec, { cwd, input, outLog, errLog, timeoutMs }) {
  return new Promise((resolve) => {
    const out = fs.openSync(outLog, 'w');
    const err = fs.openSync(errLog, 'w');
    let settled = false;
    let timedOut = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fs.closeSync(out);
      fs.closeSync(err);
      resolve({ ...result, timedOut });
    };
    const child = spawn(spec.cmd, spec.args, {
      cwd,
      shell: spec.shell,
      stdio: ['pipe', out, err],
      windowsHide: true,
      detached: !isWin, // own process group on POSIX, so the timeout can kill the whole tree
    });
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child);
    }, timeoutMs);
    child.on('error', (error) => finish({ code: null, error }));
    child.on('exit', (code) => finish({ code }));
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

// ---------------------------------------------------------------- session

/** The session ID that `codex exec` prints in its header ("session id: <uuid>"), or null. */
export function parseSessionId(text) {
  const m = (text || '').match(/^\s*session id:\s*([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\s*$/im);
  return m ? m[1] : null;
}

/**
 * A command the user can paste into a terminal to open a round's Codex session.
 * Background (`codex exec`) sessions are hidden from Codex's session lists,
 * including the VS Code panel, but open fine by ID.
 */
export function resumeCommand(codex, sessionId, platform = process.platform) {
  const win = platform === 'win32';
  const quote = (s) => (win ? `"${s}"` : `'${s.replace(/'/g, `'\\''`)}'`);
  let exe;
  if (codex.source === 'PATH') exe = 'codex';
  else if (['.js', '.mjs', '.cjs'].includes(path.extname(codex.path).toLowerCase())) exe = `node ${quote(codex.path)}`;
  else exe = (win ? '& ' : '') + quote(codex.path);
  return `${exe} resume ${sessionId}`;
}

// ---------------------------------------------------------------- prompt and report

export function buildPrompt({ tester, task, scope, disputes, previous, round, root }) {
  return `${tester}

---

# QA round ${round}

Project root: ${root}

## Requirements (verbatim from .ai-team/TASK.md)

${task || '(no TASK.md: infer the requirements from the README and the code)'}

## What the builder says it built or changed this round

${scope || '(not given: test the whole project)'}

## Builder disputes (.ai-team/disputes.md)

${disputes && disputes.trim() ? disputes : '(none)'}

## Your previous round's report

${previous || '(none: this is the first round)'}
`;
}

export function parseVerdict(raw) {
  if (!raw) return null;
  let text = raw.trim();
  const fence = text.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/);
  if (fence) text = fence[1];
  try {
    const v = JSON.parse(text);
    return v && ['PASS', 'FAIL', 'BLOCKED'].includes(v.verdict) ? v : null;
  } catch {
    return null;
  }
}

export function renderReport(v, round, when = new Date(), session = null) {
  const t = v.totals || {};
  const lines = [
    `# Codex QA report: round ${round}: **${v.verdict}**`,
    '',
    `_Generated ${when.toISOString().slice(0, 16).replace('T', ' ')} UTC by claude-codex-kit. Stack: ${v.stack || 'unknown'}_`,
    '',
    `**Totals:** ${t.passed ?? 0} passed, ${t.failed ?? 0} failed, ${t.skipped ?? 0} skipped`,
    '',
  ];
  if (session && session.id) {
    lines.push(`**Codex session:** \`${session.id}\``);
    if (session.resume) lines.push('', 'To see everything Codex did this round, run in a terminal:', '', '```', session.resume, '```');
    lines.push('');
  }
  lines.push(
    '## Summary',
    '',
    v.summary || '',
  );
  const failures = v.failures || [];
  if (failures.length) {
    lines.push('', `## Failures (${failures.length})`);
    failures.forEach((f, i) => {
      lines.push(
        '',
        `### ${i + 1}. [${f.severity}] ${f.title}`,
        '',
        `- **Test:** ${f.test}`,
        `- **Requirement:** ${f.requirement}`,
        `- **Expected:** ${f.expected}`,
        `- **Actual:** ${f.actual}`,
        `- **Likely cause:** ${f.likely_cause}`,
        `- **Suspect location:** ${f.suspect_location}`,
        `- **Reproduce:** \`${f.reproduce}\``,
      );
    });
  }
  const section = (title, items) => {
    if (items && items.length) lines.push('', `## ${title}`, '', ...items);
  };
  section('Commands run', (v.commands_run || []).map((c) => `- \`${c.command}\`: ${c.outcome}`));
  section('Tests added or updated', (v.tests_added_or_updated || []).map((x) => `- ${x}`));
  section('Responses to builder disputes', (v.dispute_responses || []).map((x) => `- ${x}`));
  section('Not covered', (v.coverage_gaps || []).map((x) => `- ${x}`));
  if (v.notes) lines.push('', '## Notes', '', v.notes);
  return lines.join('\n') + '\n';
}

function nextRound(reportsDir) {
  const rounds = fs.readdirSync(reportsDir)
    .map((f) => f.match(/^round-(\d+)\.json$/))
    .filter(Boolean)
    .map((m) => Number(m[1]));
  return rounds.length ? Math.max(...rounds) + 1 : 1;
}

// ---------------------------------------------------------------- main

async function main(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      scope: { type: 'string', default: '' },
      round: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help) {
    console.log(USAGE);
    return EXIT.PASS;
  }

  const teamDir = path.dirname(fileURLToPath(import.meta.url));
  const root = path.dirname(teamDir);
  const reports = path.join(teamDir, 'reports');
  fs.mkdirSync(reports, { recursive: true });
  const cfg = loadConfig(teamDir);

  const codex = findCodex(cfg);
  if (!codex) {
    console.log(cfg.codexPath
      ? `BLOCKED: codexPath in .ai-team/config.json does not exist: ${cfg.codexPath}`
      : 'BLOCKED: Codex CLI not found. Install it (npm i -g @openai/codex) and run `codex login`, ' +
        'or set codexPath in .ai-team/config.json or the CODEX_PATH environment variable.');
    return EXIT.BLOCKED;
  }

  const round = Number(values.round) > 0 ? Number(values.round) : nextRound(reports);
  const file = (name) => path.join(reports, name);
  const promptFile = file(`round-${round}.prompt.md`);
  const lastMessage = file(`round-${round}.raw.txt`);
  const outLog = file(`round-${round}.codex.log`);
  const errLog = file(`round-${round}.codex.err.log`);

  const prompt = buildPrompt({
    tester: readText(path.join(teamDir, 'tester-prompt.md')) || '',
    task: readText(path.join(teamDir, 'TASK.md')),
    scope: values.scope,
    disputes: readText(path.join(teamDir, 'disputes.md')),
    previous: readText(file('latest.md')),
    round,
    root,
  });
  fs.writeFileSync(promptFile, prompt);
  fs.rmSync(lastMessage, { force: true });

  const args = buildCodexArgs(cfg, { root, schema: path.join(teamDir, 'verdict.schema.json'), lastMessage });
  const timeoutMin = Number(cfg.timeoutMinutes) || 30;
  console.log(`Codex QA round ${round} started at ${new Date().toLocaleTimeString()} (timeout ${timeoutMin} min). ` +
    `Codex: ${codex.path} (from ${codex.source})`);

  const res = await runProcess(launchSpec(codex.path, args), {
    cwd: root, input: prompt, outLog, errLog, timeoutMs: timeoutMin * 60_000,
  });
  if (res.error) {
    console.log(`BLOCKED: could not start Codex (${res.error.message}).`);
    return EXIT.BLOCKED;
  }

  const sessionId = parseSessionId(readText(errLog)) || parseSessionId(readText(outLog));
  const session = sessionId ? { id: sessionId, resume: resumeCommand(codex, sessionId) } : null;
  const sessionLine = session ? `\nCodex session: ${session.id}\nOpen it with: ${session.resume}` : '';

  if (res.timedOut) {
    console.log(`BLOCKED: Codex timed out after ${timeoutMin} minutes. Logs: ${outLog}, ${errLog}${sessionLine}`);
    return EXIT.BLOCKED;
  }

  const raw = readText(lastMessage);
  const verdict = parseVerdict(raw);
  if (!verdict) {
    const tail = (readText(errLog) || '').split(/\r?\n/).slice(-40).join('\n');
    console.log(`BLOCKED: Codex gave no readable verdict (exit code ${res.code}).${sessionLine}\n` +
      `Last message: ${lastMessage}\nLogs: ${outLog}, ${errLog}\n--- stderr tail ---\n${tail}`);
    return EXIT.BLOCKED;
  }

  const md = renderReport(verdict, round, new Date(), session);
  fs.writeFileSync(file(`round-${round}.md`), md);
  fs.writeFileSync(file('latest.md'), md);
  fs.writeFileSync(file(`round-${round}.json`), raw);
  fs.writeFileSync(file('latest.json'), raw);
  const t = verdict.totals || {};
  fs.appendFileSync(file('history.log'),
    `${new Date().toISOString()} round=${round} verdict=${verdict.verdict} passed=${t.passed ?? 0} failed=${t.failed ?? 0}` +
    `${session ? ` session=${session.id}` : ''}\n`);

  console.log(md);
  return EXIT[verdict.verdict];
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).then(
    (code) => { process.exitCode = code; },
    (err) => {
      console.log(`BLOCKED: ${err && err.stack ? err.stack : err}`);
      process.exitCode = EXIT.BLOCKED;
    },
  );
}
