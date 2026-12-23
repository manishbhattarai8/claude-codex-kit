import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { init } from '../lib/kit.js';
import {
  buildCodexArgs, createProgressFormatter, DEFAULT_CONFIG, launchSpec, parseSessionId, parseVerdict, renderReport,
  resumeCommand, shortCommand, supportsEffortFlag,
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

// The events `codex exec --json` prints, shaped like a real run's.
const EVENTS = [
  { type: 'thread.started', thread_id: SESSION_ID },
  { type: 'turn.started' },
  { type: 'item.completed', item: { id: 'item_0', type: 'agent_message', text: 'I will run the tests.', phase: 'commentary' } },
  { type: 'item.started', item: { id: 'item_1', type: 'command_execution', command: "/bin/bash -lc 'npm test'", exit_code: null, status: 'in_progress' } },
  { type: 'item.completed', item: { id: 'item_1', type: 'command_execution', command: "/bin/bash -lc 'npm test'", aggregated_output: 'SECRET OUTPUT', exit_code: 1, status: 'failed' } },
  { type: 'item.completed', item: { id: 'item_2', type: 'file_change', changes: [{ path: 'tests/math.test.js', kind: 'add' }], status: 'completed' } },
  { type: 'item.completed', item: { id: 'item_3', type: 'agent_message', text: '{"verdict":"FAIL"}', phase: 'final_answer' } },
  { type: 'turn.completed', usage: { input_tokens: 12345, cached_input_tokens: 1000, output_tokens: 67 } },
];

// A stand-in for `codex exec --json`: records its arguments and stdin, prints
// the events above, and writes the verdict (from FAKE_VERDICT) to the -o file,
// as the real CLI does.
const FAKE_CODEX = `
import fs from 'node:fs';
const args = process.argv.slice(2);
if (args.includes('--help')) {
  console.log(process.env.FAKE_HAS_EFFORT ? '  --effort <LEVEL>\\n          Reasoning effort' : '  -m, --model <MODEL>');
  process.exit(0);
}
const stdin = fs.readFileSync(0, 'utf8');
fs.writeFileSync(process.env.FAKE_RECORD, JSON.stringify({ args, stdin }));
const out = args[args.indexOf('-o') + 1];
if (process.env.FAKE_VERDICT) fs.writeFileSync(out, process.env.FAKE_VERDICT);
for (const e of EVENTS) console.log(JSON.stringify(e));
console.error('a warning on stderr');
`.replace('EVENTS', JSON.stringify(EVENTS));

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

function runRunner(dir, record, verdict, extraArgs = [], env = {}) {
  return spawnSync(process.execPath, [path.join(dir, '.ai-team/codex-test.mjs'), ...extraArgs], {
    cwd: dir,
    encoding: 'utf8',
    env: { ...process.env, FAKE_RECORD: record, FAKE_VERDICT: verdict ?? '', ...env },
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

test('parseSessionId reads the ID from JSON events or the plain-text header', () => {
  assert.equal(parseSessionId(EVENTS.map((e) => JSON.stringify(e)).join('\n')), SESSION_ID);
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

test('the progress feed pairs commands with results and leaves out their output', () => {
  let t = 0;
  const f = createProgressFormatter({ root: process.cwd(), now: () => (t += 1500) });
  const lines = EVENTS.flatMap((e) => f.line(JSON.stringify(e)));
  assert.deepEqual(lines, [
    `session id: ${SESSION_ID}`,
    'codex: I will run the tests.',
    '  run    npm test',
    '  exit 1 npm test (1.5s)',
    '  add    tests/math.test.js',
    'codex: (sends its verdict)',
    'tokens used: 12,345 in (1,000 cached), 67 out',
  ]);
  assert.deepEqual(f.line('not json'), []);
  assert.deepEqual(f.line('{"type":"item.completed","item":{"type":"reasoning","text":"hmm"}}'), []);
});

test('shortCommand removes the shell wrapper', () => {
  assert.equal(shortCommand("/bin/bash -lc 'npm test'"), 'npm test');
  assert.equal(shortCommand(`"C:\\WINDOWS\\powershell.exe" -Command 'Get-Content a.txt'`), 'Get-Content a.txt');
  assert.equal(shortCommand(`powershell.exe -Command "rg -g '"'!node_modules'"' x"`), "rg -g '!node_modules' x");
  assert.equal(shortCommand("pwsh -Command 'a\n  b'"), 'a; b');
  assert.equal(shortCommand(['npm', 'run', 'lint']), 'npm run lint');
});

test('buildCodexArgs sandboxes Codex and reads the prompt from stdin', () => {
  const args = buildCodexArgs({ ...DEFAULT_CONFIG, codexModel: 'm1', codexExtraArgs: ['--foo'] },
    { root: '/p', schema: '/p/s.json', lastMessage: '/p/o.txt' });
  assert.deepEqual(args.slice(0, 3), ['exec', '--json', '--skip-git-repo-check']);
  assert.ok(args.join(' ').includes('-s workspace-write'));
  assert.ok(args.join(' ').includes('--output-schema /p/s.json'));
  assert.ok(args.join(' ').includes('-m m1'));
  assert.ok(args.includes('sandbox_workspace_write.network_access=true'));
  assert.ok(args.includes('--foo'));
  assert.equal(args.at(-1), '-');
});

test('buildCodexArgs sets reasoning effort with --effort, or the old -c setting', () => {
  const opts = { root: '/p', schema: '/p/s.json', lastMessage: '/p/o.txt' };
  const cfg = { ...DEFAULT_CONFIG, codexReasoningEffort: 'high' };
  const flag = buildCodexArgs(cfg, opts);
  assert.equal(flag[flag.indexOf('--effort') + 1], 'high');
  assert.ok(!flag.some((a) => a.startsWith('model_reasoning_effort')));
  const old = buildCodexArgs(cfg, { ...opts, effortFlag: false });
  assert.ok(old.includes('model_reasoning_effort=high'));
  assert.ok(!old.includes('--effort'));
  const none = buildCodexArgs({ ...DEFAULT_CONFIG, codexReasoningEffort: '' }, opts);
  assert.ok(!none.includes('--effort') && !none.some((a) => a.startsWith('model_reasoning_effort')));
});

test('the runner uses --effort only when this Codex has it', () => {
  const { dir, record } = setup();
  const pass = JSON.stringify({ ...FAIL_VERDICT, verdict: 'PASS', failures: [] });
  runRunner(dir, record, pass, [], { FAKE_HAS_EFFORT: '1' });
  let { args } = JSON.parse(fs.readFileSync(record, 'utf8'));
  assert.equal(args[args.indexOf('--effort') + 1], 'medium');
  runRunner(dir, record, pass);
  ({ args } = JSON.parse(fs.readFileSync(record, 'utf8')));
  assert.ok(!args.includes('--effort'));
  assert.ok(args.includes('model_reasoning_effort=medium'));
  assert.equal(supportsEffortFlag(path.join(dir, 'missing-codex.exe')), false);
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

  // Live progress: printed and written to live.log, without command output.
  assert.match(r.stdout, /\] {3}exit 1 npm test/);
  assert.match(r.stdout, /\] {3}add {4}tests\/math\.test\.js/);
  assert.doesNotMatch(r.stdout, /SECRET OUTPUT/);
  const live = fs.readFileSync(path.join(dir, '.ai-team/reports/live.log'), 'utf8');
  assert.match(live, /codex: I will run the tests\./);
  assert.match(live, /tokens used: 12,345/);
  assert.match(fs.readFileSync(path.join(dir, '.ai-team/reports/round-1.codex.jsonl'), 'utf8'), /SECRET OUTPUT/);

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

test('--quiet keeps progress out of the console but still writes live.log', () => {
  const { dir, record } = setup();
  const r = runRunner(dir, record, JSON.stringify(FAIL_VERDICT), ['--quiet']);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.doesNotMatch(r.stdout, /npm test/);
  assert.match(r.stdout, /\*\*FAIL\*\*/);
  assert.match(fs.readFileSync(path.join(dir, '.ai-team/reports/live.log'), 'utf8'), /exit 1 npm test/);
});

test('liveProgress: false in config.json works like --quiet', () => {
  const { dir, record } = setup();
  const cfgFile = path.join(dir, '.ai-team/config.json');
  fs.writeFileSync(cfgFile, JSON.stringify({ ...JSON.parse(fs.readFileSync(cfgFile, 'utf8')), liveProgress: false }));
  const r = runRunner(dir, record, JSON.stringify(FAIL_VERDICT));
  assert.doesNotMatch(r.stdout, /npm test/);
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
