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
  liveProgress: true,
});

const USAGE = `Usage: node .ai-team/codex-test.mjs [--scope "<what changed>"] [--round N] [--quiet]

Runs one Codex QA round on this project and writes .ai-team/reports/latest.md.
While Codex works, a short live summary of what it is doing is printed and
written to .ai-team/reports/live.log. --quiet turns the printing off.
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

/**
 * Whether this Codex has `codex exec --effort`. Newer versions deprecate the
 * older `-c model_reasoning_effort=...` setting in its favor, and older
 * versions do not know the flag, so ask the binary itself.
 */
export function supportsEffortFlag(codexPath) {
  const spec = launchSpec(codexPath, ['exec', '--help']);
  const r = spawnSync(spec.cmd, spec.args, {
    shell: spec.shell, encoding: 'utf8', timeout: 20_000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  });
  return /(^|\s)--effort\b/m.test(`${r.stdout || ''}\n${r.stderr || ''}`);
}

export function buildCodexArgs(cfg, { root, schema, lastMessage, effortFlag = true }) {
  const args = [
    'exec', '--json', '--skip-git-repo-check', '--color', 'never',
    '-C', root,
    '-s', 'workspace-write',
    '--output-schema', schema,
    '-o', lastMessage,
  ];
  if (cfg.codexModel) args.push('-m', cfg.codexModel);
  if (cfg.codexReasoningEffort) {
    if (effortFlag) args.push('--effort', cfg.codexReasoningEffort);
    else args.push('-c', `model_reasoning_effort=${cfg.codexReasoningEffort}`);
  }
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

/**
 * Turns the JSONL events that `codex exec --json` prints into a short progress
 * feed: what Codex says, each command it runs and how it ended, the files it
 * changes, and the tokens used. Command output, reasoning and the prompt are
 * left out (the full events stay in round-N.codex.jsonl). Feed it one stdout
 * line at a time; it returns the progress lines to show, if any. Lines that
 * are not JSON are ignored.
 */
export function createProgressFormatter({ root = '', width = 160, now = Date.now } = {}) {
  const clip = (s) => (s.length > width ? s.slice(0, width - 3) + '...' : s);
  const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
  const rel = (p) => {
    const r = root && path.isAbsolute(p) ? path.relative(root, p) : p;
    return r && !r.startsWith('..') ? r.split(path.sep).join('/') : p;
  };
  const started = new Map(); // item id -> start time
  const since = (id) => {
    const t = started.get(id);
    started.delete(id);
    return t === undefined ? '' : ` (${((now() - t) / 1000).toFixed(1)}s)`;
  };
  return {
    line(raw) {
      let ev;
      try {
        ev = JSON.parse(raw);
      } catch {
        return [];
      }
      if (!ev || typeof ev !== 'object') return [];
      const item = ev.item || {};
      switch (`${ev.type}:${item.type || ''}`) {
        case 'thread.started:':
          return ev.thread_id ? [`session id: ${ev.thread_id}`] : [];
        case 'item.started:command_execution':
          started.set(item.id, now());
          return [clip(`  ${'run'.padEnd(7)}${shortCommand(item.command)}`)];
        case 'item.completed:command_execution': {
          const code = item.exit_code;
          const status = code === 0 ? 'ok' : code == null ? item.status || 'ended' : `exit ${code}`;
          return [clip(`  ${(status + ' ').padEnd(7)}${shortCommand(item.command)}${since(item.id)}`)];
        }
        case 'item.completed:file_change':
          return (item.changes || []).map((c) => clip(`  ${(c.kind === 'add' || c.kind === 'delete' ? c.kind : 'edit').padEnd(7)}${rel(c.path)}`));
        case 'item.completed:agent_message':
          return [item.phase === 'final_answer' || oneLine(item.text).startsWith('{')
            ? 'codex: (sends its verdict)'
            : clip(`codex: ${oneLine(item.text)}`)];
        case 'item.completed:web_search':
          return [clip(`  ${'search'.padEnd(7)}${oneLine(item.query)}`)];
        case 'item.completed:mcp_tool_call':
          return [clip(`  ${'tool'.padEnd(7)}${item.server || ''}${item.server ? '.' : ''}${item.tool || ''}`)];
        case 'item.completed:error':
        case 'error:':
          return [clip(`error: ${oneLine(item.message || ev.message)}`)];
        case 'turn.failed:':
          return [clip(`error: ${oneLine(ev.error && ev.error.message)}`)];
        case 'turn.completed:': {
          const u = ev.usage || {};
          const n = (x) => Number(x ?? 0).toLocaleString('en-US');
          return u.input_tokens == null ? [] : [`tokens used: ${n(u.input_tokens)} in (${n(u.cached_input_tokens)} cached), ${n(u.output_tokens)} out`];
        }
        default:
          return [];
      }
    },
  };
}

/** A command as Codex reports it, without the shell wrapper it runs in. */
export function shortCommand(command) {
  let cmd = Array.isArray(command) ? command.join(' ') : String(command ?? '');
  const single = cmd.match(/^"?[^\s"]*?(?:powershell|pwsh|bash|zsh|sh|cmd)(?:\.exe)?"?\s+(?:-\w+\s+)*'([\s\S]*)'$/i);
  const double = cmd.match(/^"?[^\s"]*?(?:powershell|pwsh|bash|zsh|sh|cmd)(?:\.exe)?"?\s+(?:-\w+\s+)*"([\s\S]*)"$/i);
  if (single) cmd = single[1].replace(/'"'"'/g, "'").replace(/''/g, "'");
  else if (double) cmd = double[1].replace(/\\"/g, '"').replace(/'"'([^"]*?)'"'/g, "'$1'");
  return cmd.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).join('; ');
}

/** Splits a text stream into lines, calling onLine for each complete one. */
function lineSplitter(onLine) {
  let buf = '';
  return {
    push(chunk) {
      buf += chunk;
      const parts = buf.split('\n');
      buf = parts.pop();
      for (const p of parts) onLine(p);
    },
    end() {
      if (buf) onLine(buf);
      buf = '';
    },
  };
}

function runProcess(spec, { cwd, input, outLog, errLog, timeoutMs, onLine }) {
  return new Promise((resolve) => {
    const out = fs.openSync(outLog, 'w');
    const err = fs.openSync(errLog, 'w');
    let settled = false;
    let timedOut = false;
    let exitCode = null;
    let exited = false;
    let grace = null;
    const split = lineSplitter((l) => onLine && onLine(l));
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(grace);
      split.end();
      fs.closeSync(out);
      fs.closeSync(err);
      resolve({ ...result, timedOut });
    };
    const child = spawn(spec.cmd, spec.args, {
      cwd,
      shell: spec.shell,
      stdio: ['pipe', 'pipe', err],
      windowsHide: true,
      detached: !isWin, // own process group on POSIX, so the timeout can kill the whole tree
    });
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child);
    }, timeoutMs);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      if (settled) return;
      fs.writeSync(out, chunk);
      split.push(chunk);
    });
    child.on('error', (error) => finish({ code: null, error }));
    // Wait for stdout to drain before finishing, but not forever: a leftover
    // grandchild can hold the pipe open after Codex itself has exited.
    child.on('exit', (code) => {
      exited = true;
      exitCode = code;
      grace = setTimeout(() => finish({ code }), 5000);
    });
    child.on('close', (code) => finish({ code: exited ? exitCode : code }));
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

// ---------------------------------------------------------------- session

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

/**
 * The Codex session ID, from the `thread.started` event of `codex exec --json`,
 * or from the "session id: <uuid>" header of its plain-text log. Null if neither.
 */
export function parseSessionId(text) {
  const t = text || '';
  const json = t.match(new RegExp(`"type"\\s*:\\s*"thread\\.started"[^\\n]*?"thread_id"\\s*:\\s*"(${UUID})"`, 'i'));
  if (json) return json[1];
  const header = t.match(new RegExp(`^\\s*session id:\\s*(${UUID})\\s*$`, 'im'));
  return header ? header[1] : null;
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
      quiet: { type: 'boolean', short: 'q' },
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
  const outLog = file(`round-${round}.codex.jsonl`); // codex exec --json events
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

  const args = buildCodexArgs(cfg, {
    root,
    schema: path.join(teamDir, 'verdict.schema.json'),
    lastMessage,
    effortFlag: Boolean(cfg.codexReasoningEffort) && supportsEffortFlag(codex.path),
  });
  const timeoutMin = Number(cfg.timeoutMinutes) || 30;
  console.log(`Codex QA round ${round} started at ${new Date().toLocaleTimeString()} (timeout ${timeoutMin} min). ` +
    `Codex: ${codex.path} (from ${codex.source})`);

  // Live progress: printed (unless --quiet or liveProgress is false) and always
  // written to reports/live.log, which you can keep open in your editor.
  const liveLog = file('live.log');
  const show = cfg.liveProgress !== false && !values.quiet;
  fs.writeFileSync(liveLog, `Codex QA round ${round}, started ${new Date().toLocaleString()}\n`);
  if (show) console.log(`Live progress (also in ${path.relative(root, liveLog)}):`);
  const progress = createProgressFormatter({ root });
  const onLine = (l) => {
    for (const p of progress.line(l)) {
      const stamped = `[${new Date().toLocaleTimeString([], { hour12: false })}] ${p}`;
      fs.appendFileSync(liveLog, stamped + '\n');
      if (show) console.log(stamped);
    }
  };

  const res = await runProcess(launchSpec(codex.path, args), {
    cwd: root, input: prompt, outLog, errLog, timeoutMs: timeoutMin * 60_000, onLine,
  });
  fs.appendFileSync(liveLog, `Codex finished at ${new Date().toLocaleString()} (exit code ${res.code})\n`);
  if (res.error) {
    console.log(`BLOCKED: could not start Codex (${res.error.message}).`);
    return EXIT.BLOCKED;
  }

  const sessionId = parseSessionId(readText(outLog)) || parseSessionId(readText(errLog));
  const session = sessionId ? { id: sessionId, resume: resumeCommand(codex, sessionId) } : null;
  const sessionLine = session ? `\nCodex session: ${session.id}\nOpen it with: ${session.resume}` : '';

  if (res.timedOut) {
    console.log(`BLOCKED: Codex timed out after ${timeoutMin} minutes. Logs: ${outLog}, ${errLog}${sessionLine}`);
    return EXIT.BLOCKED;
  }

  const raw = readText(lastMessage);
  const verdict = parseVerdict(raw);
  if (!verdict) {
    const tail = (f, n) => (readText(f) || '').trimEnd().split(/\r?\n/).slice(-n).join('\n');
    console.log(`BLOCKED: Codex gave no readable verdict (exit code ${res.code}).${sessionLine}\n` +
      `Last message: ${lastMessage}\nLogs: ${outLog}, ${errLog}\n` +
      `--- last progress ---\n${tail(liveLog, 10)}\n--- stderr tail ---\n${tail(errLog, 40)}`);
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
