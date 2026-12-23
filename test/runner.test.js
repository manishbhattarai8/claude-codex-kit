import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { init } from '../lib/kit.js';
import {
  buildCodexArgs, DEFAULT_CONFIG, launchSpec, parseSessionId, parseVerdict, renderReport, resumeCommand,
} from '../template/ai-team/codex-test.mjs';

const FAIL_VERDICT = {
  verdict: 'FAIL',
  summary: 'divide(1, 0) does not throw',
  stack: 'Node.js',
  totals: { passed: 3, failed: 1, skipped: 0 },
  failures: [{
    title: 'Zero divisor', severity: 'major', test: 'tests/math.test.js', requirement: 'throw on b=0',
    expected: 'Error', actual: 'Infinity', likely_cause: 'no check', suspect_location: 'math.js:2', reproduce: 'node --test',
  }],
  commands_run: [{ command: 'node --test', outcome: '3 passed, 1 failed' }],
  tests_added_or_updated: ['tests/math.test.js'],
  dispute_responses: [],
  coverage_gaps: [],
  notes: '',
};

const SESSION_ID = '01a29ee7-eed1-7c80-ad87-9b8c5c3a8471';

// A stand-in for `codex exec`: records its arguments and stdin, then writes
// the verdict (from FAKE_VERDICT) to the -o file, as the real CLI does.
const FAKE_CODEX = `
import fs from 'node:fs';
const args = process.argv.slice(2);
const stdin = fs.readFileSync(0, 'utf8');
fs.writeFileSync(process.env.FAKE_RECORD, JSON.stringify({ args, stdin }));
const out = args[args.indexOf('-o') + 1];
if (process.env.FAKE_VERDICT) fs.writeFileSync(out, process.env.FAKE_VERDICT);
console.log('fake codex ran');
console.error(['OpenAI Codex (fake)', '--------', 'session id: ' + SESSION_ID, '--------'].join('\\n'));
`.replace('SESSION_ID', JSON.stringify(SESSION_ID));

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cck-run-'));
  init(dir);
  const fake = path.join(dir, 'fake-codex.mjs');
  fs.writeFileSync(fake, FAKE_CODEX);
  const cfgFile = path.join(dir, '.ai-team/config.json');
  const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
  fs.writeFileSync(cfgFile, JSON.stringify({ ...cfg, codexPath: fake }));
  fs.writeFileSync(path.join(dir, '.ai-team/TASK.md'), 'Build a calculator.');
  return { dir, record: path.join(dir, 'record.json') };
}

function runRunner(dir, record, verdict, extraArgs = []) {
  return spawnSync(process.execPath, [path.join(dir, '.ai-team/codex-test.mjs'), ...extraArgs], {
    cwd: dir,
    encoding: 'utf8',
    env: { ...process.env, FAKE_RECORD: record, FAKE_VERDICT: verdict ?? '' },
  });
}

test('parseVerdict accepts plain and fenced JSON and rejects junk', () => {
  assert.equal(parseVerdict(JSON.stringify(FAIL_VERDICT)).verdict, 'FAIL');
  assert.equal(parseVerdict('```json\n{"verdict":"PASS"}\n```').verdict, 'PASS');
  assert.equal(parseVerdict('{"verdict":"MAYBE"}'), null);
  assert.equal(parseVerdict('not json'), null);
  assert.equal(parseVerdict(''), null);
});

test('renderReport lists failures and tolerates missing fields', () => {
  const md = renderReport(FAIL_VERDICT, 3);
  assert.match(md, /round 3: \*\*FAIL\*\*/);
  assert.match(md, /### 1\. \[major\] Zero divisor/);
  assert.match(md, /math\.js:2/);
  assert.doesNotThrow(() => renderReport({ verdict: 'PASS' }, 1));
});

test('parseSessionId reads the ID from the codex exec header', () => {
  assert.equal(parseSessionId(`model: x\nsession id: ${SESSION_ID}\n--------`), SESSION_ID);
  assert.equal(parseSessionId('session id: not-a-uuid'), null);
  assert.equal(parseSessionId(''), null);
  assert.equal(parseSessionId(null), null);
});

test('resumeCommand fits how Codex was found', () => {
  assert.equal(resumeCommand({ path: '/usr/bin/codex', source: 'PATH' }, SESSION_ID, 'linux'), `codex resume ${SESSION_ID}`);
  assert.equal(resumeCommand({ path: 'C:\\a b\\codex.exe', source: 'editor extension' }, SESSION_ID, 'win32'),
    `& "C:\\a b\\codex.exe" resume ${SESSION_ID}`);
  assert.equal(resumeCommand({ path: "/o'k/codex", source: 'CODEX_PATH' }, SESSION_ID, 'darwin'),
    `'/o'\\''k/codex' resume ${SESSION_ID}`);
  assert.match(resumeCommand({ path: '/x/codex.js', source: 'config.json codexPath' }, SESSION_ID, 'linux'), /^node '\/x\/codex\.js' resume /);
});

test('renderReport shows the Codex session only when there is one', () => {
  assert.doesNotMatch(renderReport(FAIL_VERDICT, 1), /Codex session/);
  const md = renderReport(FAIL_VERDICT, 1, new Date(), { id: SESSION_ID, resume: `codex resume ${SESSION_ID}` });
  assert.match(md, new RegExp(`Codex session:\\*\\* \`${SESSION_ID}\``));
  assert.match(md, new RegExp(`codex resume ${SESSION_ID}`));
});

test('buildCodexArgs sandboxes Codex and reads the prompt from stdin', () => {
  const args = buildCodexArgs({ ...DEFAULT_CONFIG, codexModel: 'm1', codexExtraArgs: ['--foo'] },
    { root: '/p', schema: '/p/s.json', lastMessage: '/p/o.txt' });
  assert.deepEqual(args.slice(0, 2), ['exec', '--skip-git-repo-check']);
  assert.ok(args.join(' ').includes('-s workspace-write'));
  assert.ok(args.join(' ').includes('--output-schema /p/s.json'));
  assert.ok(args.join(' ').includes('-m m1'));
  assert.ok(args.includes('sandbox_workspace_write.network_access=true'));
  assert.ok(args.includes('--foo'));
  assert.equal(args.at(-1), '-');
});

test('launchSpec runs JS entry points with node', () => {
  const spec = launchSpec('/x/codex.js', ['exec']);
  assert.equal(spec.cmd, process.execPath);
  assert.deepEqual(spec.args, ['/x/codex.js', 'exec']);
});

test('a FAIL round exits 1, writes reports and passes the full prompt to Codex', () => {
  const { dir, record } = setup();
  const r = runRunner(dir, record, JSON.stringify(FAIL_VERDICT), ['--scope', 'added divide()']);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /\*\*FAIL\*\*/);

  const latest = fs.readFileSync(path.join(dir, '.ai-team/reports/latest.md'), 'utf8');
  assert.match(latest, /Zero divisor/);
  assert.ok(fs.existsSync(path.join(dir, '.ai-team/reports/round-1.json')));

  const { args, stdin } = JSON.parse(fs.readFileSync(record, 'utf8'));
  assert.equal(args[0], 'exec');
  assert.match(stdin, /Role: QA engineer/);
  assert.match(stdin, /Build a calculator\./);
  assert.match(stdin, /added divide\(\)/);

  assert.match(latest, new RegExp(`Codex session:\\*\\* \`${SESSION_ID}\``));
  assert.match(latest, new RegExp(`resume ${SESSION_ID}`));
  const history = fs.readFileSync(path.join(dir, '.ai-team/reports/history.log'), 'utf8');
  assert.match(history, new RegExp(`session=${SESSION_ID}`));
});

test('rounds count up, and a PASS round exits 0', () => {
  const { dir, record } = setup();
  runRunner(dir, record, JSON.stringify(FAIL_VERDICT));
  const r = runRunner(dir, record, JSON.stringify({ ...FAIL_VERDICT, verdict: 'PASS', failures: [] }));
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /round 2: \*\*PASS\*\*/);
  const { stdin } = JSON.parse(fs.readFileSync(record, 'utf8'));
  assert.match(stdin, /round 1: \*\*FAIL\*\*/, 'round 2 should see the round 1 report');
  const history = fs.readFileSync(path.join(dir, '.ai-team/reports/history.log'), 'utf8').trim().split('\n');
  assert.equal(history.length, 2);
});

test('a config.json with a UTF-8 BOM still loads', () => {
  const { dir, record } = setup();
  const cfgFile = path.join(dir, '.ai-team/config.json');
  fs.writeFileSync(cfgFile, '\uFEFF' + fs.readFileSync(cfgFile, 'utf8'));
  const r = runRunner(dir, record, JSON.stringify({ ...FAIL_VERDICT, verdict: 'PASS', failures: [] }));
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

test('no verdict from Codex means BLOCKED (exit 2)', () => {
  const { dir, record } = setup();
  const r = runRunner(dir, record, '');
  assert.equal(r.status, 2);
  assert.match(r.stdout, /BLOCKED: Codex gave no readable verdict/);
  assert.match(r.stdout, new RegExp(`Codex session: ${SESSION_ID}`));
});

test('a codexPath that does not exist means BLOCKED with a clear message', () => {
  const { dir, record } = setup();
  const cfgFile = path.join(dir, '.ai-team/config.json');
  fs.writeFileSync(cfgFile, JSON.stringify({ codexPath: path.join(dir, 'nope.exe') }));
  const r = runRunner(dir, record, '');
  assert.equal(r.status, 2);
  assert.match(r.stdout, /codexPath .* does not exist/);
});
