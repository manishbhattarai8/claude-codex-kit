import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { ALLOW_RULES, MARK_END, MARK_START, init, removeSection, uninstall, upsertSection } from '../lib/kit.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cck-kit-'));
const read = (...p) => fs.readFileSync(path.join(...p), 'utf8');
const count = (s, sub) => s.split(sub).length - 1;

test('upsertSection appends, then replaces in place', () => {
  const once = upsertSection('# My project\n\nOwn notes.\n', 'v1');
  assert.match(once, /^# My project\n\nOwn notes\.\n\n<!-- claude-codex-kit:start -->\nv1\n/);
  const twice = upsertSection(once, 'v2');
  assert.equal(count(twice, MARK_START), 1);
  assert.ok(twice.includes('v2') && !twice.includes('v1'));
  assert.ok(twice.startsWith('# My project'));
});

test('upsertSection treats $ in the section text literally', () => {
  const out = upsertSection(`${MARK_START}\nold\n${MARK_END}\n`, 'cost: $1 and $& and $$');
  assert.ok(out.includes('cost: $1 and $& and $$'));
});

test('removeSection keeps user content and empties a kit-only file', () => {
  assert.equal(removeSection(upsertSection('# Mine\n', 'kit')), '# Mine\n');
  assert.equal(removeSection(upsertSection('', 'kit')), '');
});

test('init installs every piece into an empty folder', () => {
  const dir = tmp();
  init(dir);
  for (const f of ['.ai-team/codex-test.mjs', '.ai-team/tester-prompt.md', '.ai-team/verdict.schema.json',
    '.ai-team/config.json', '.ai-team/TASK.md', '.ai-team/disputes.md',
    '.claude/commands/build.md', '.claude/commands/codex-test.md', 'CLAUDE.md', 'AGENTS.md']) {
    assert.ok(fs.existsSync(path.join(dir, f)), `${f} should exist`);
  }
  assert.ok(fs.statSync(path.join(dir, '.ai-team/reports')).isDirectory());
  const settings = JSON.parse(read(dir, '.claude/settings.json'));
  assert.deepEqual(settings.permissions.allow, ALLOW_RULES);
  JSON.parse(read(dir, '.ai-team/verdict.schema.json'));
});

test('re-running init keeps user files and does not duplicate sections', () => {
  const dir = tmp();
  init(dir);
  fs.writeFileSync(path.join(dir, '.ai-team/TASK.md'), 'my task');
  fs.writeFileSync(path.join(dir, '.ai-team/config.json'), '{"maxRounds": 9}');
  init(dir);
  assert.equal(read(dir, '.ai-team/TASK.md'), 'my task');
  assert.equal(read(dir, '.ai-team/config.json'), '{"maxRounds": 9}');
  assert.equal(count(read(dir, 'CLAUDE.md'), MARK_START), 1);
  assert.equal(count(read(dir, 'AGENTS.md'), MARK_START), 1);
  assert.equal(JSON.parse(read(dir, '.claude/settings.json')).permissions.allow.length, ALLOW_RULES.length);
  init(dir, { force: true });
  assert.match(read(dir, '.ai-team/TASK.md'), /TASK_NOT_SET/);
});

test('init respects an existing project setup', () => {
  const dir = tmp();
  fs.mkdirSync(path.join(dir, '.claude/commands'), { recursive: true });
  fs.mkdirSync(path.join(dir, '.git'));
  fs.writeFileSync(path.join(dir, 'CLAUDE.md'), '# Existing rules\n');
  fs.writeFileSync(path.join(dir, '.claude/commands/build.md'), 'my own build command');
  fs.writeFileSync(path.join(dir, '.claude/settings.json'), JSON.stringify({ model: 'x', permissions: { allow: ['Bash(ls)'] } }));
  const log = init(dir);

  assert.equal(read(dir, '.claude/commands/build.md'), 'my own build command');
  assert.ok(log.some(([a, f]) => a === 'skipped' && f.startsWith('.claude/commands/build.md')));
  assert.ok(read(dir, 'CLAUDE.md').startsWith('# Existing rules\n'));
  const settings = JSON.parse(read(dir, '.claude/settings.json'));
  assert.equal(settings.model, 'x');
  assert.deepEqual(settings.permissions.allow, ['Bash(ls)', ...ALLOW_RULES]);
  assert.match(read(dir, '.gitignore'), /^\.ai-team\/reports\/$/m);
});

test('init reads a settings.json saved with a UTF-8 BOM', () => {
  const dir = tmp();
  fs.mkdirSync(path.join(dir, '.claude'));
  fs.writeFileSync(path.join(dir, '.claude/settings.json'), '\uFEFF{"permissions":{"allow":["Bash(ls)"]}}');
  init(dir);
  assert.deepEqual(JSON.parse(read(dir, '.claude/settings.json')).permissions.allow, ['Bash(ls)', ...ALLOW_RULES]);
});

test('init survives an invalid settings.json', () => {
  const dir = tmp();
  fs.mkdirSync(path.join(dir, '.claude'));
  fs.writeFileSync(path.join(dir, '.claude/settings.json'), '{ not json');
  const log = init(dir);
  assert.ok(log.some(([a]) => a === 'warn'));
  assert.equal(read(dir, '.claude/settings.json'), '{ not json');
});

test('uninstall removes the kit but keeps user work; --purge removes everything', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'CLAUDE.md'), '# Mine\n');
  fs.writeFileSync(path.join(dir, '.gitignore'), 'node_modules/\n');
  init(dir);
  fs.writeFileSync(path.join(dir, '.ai-team/TASK.md'), 'my task');

  uninstall(dir);
  assert.equal(read(dir, 'CLAUDE.md'), '# Mine\n');
  assert.ok(!fs.existsSync(path.join(dir, 'AGENTS.md')));
  assert.ok(!fs.existsSync(path.join(dir, '.ai-team/codex-test.mjs')));
  assert.ok(!fs.existsSync(path.join(dir, '.claude/commands/build.md')));
  assert.equal(read(dir, '.ai-team/TASK.md'), 'my task');
  assert.deepEqual(JSON.parse(read(dir, '.claude/settings.json')).permissions.allow, []);

  uninstall(dir, { purge: true });
  assert.ok(!fs.existsSync(path.join(dir, '.ai-team')));
  assert.ok(!read(dir, '.gitignore').includes('.ai-team'));
});
