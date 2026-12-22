#!/usr/bin/env node
import path from 'node:path';
import { parseArgs } from 'node:util';
import { VERSION, doctor, init, uninstall } from '../lib/kit.js';

const USAGE = `claude-codex-kit ${VERSION}: Claude Code builds, Codex tests.

Usage:
  claude-codex-kit init [dir] [--force]       Install or update the kit in a project (default: current folder)
  claude-codex-kit uninstall [dir] [--purge]  Remove the kit (--purge also deletes .ai-team/ with your task and reports)
  claude-codex-kit doctor [dir]               Check Node, the Codex CLI and the Codex login

Options:
  --force     init: also reset TASK.md, config.json and disputes.md, and replace
              /build or /codex-test commands that are not from the kit
  --purge     uninstall: delete .ai-team/ entirely
  -h, --help
  -v, --version

After init, open Claude Code in the project and run:  /build <your task>`;

function main() {
  let parsed;
  try {
    parsed = parseArgs({
      allowPositionals: true,
      options: {
        force: { type: 'boolean', default: false },
        purge: { type: 'boolean', default: false },
        help: { type: 'boolean', short: 'h' },
        version: { type: 'boolean', short: 'v' },
      },
    });
  } catch (e) {
    console.error(`${e.message}\n\n${USAGE}`);
    return 2;
  }
  const { values, positionals } = parsed;
  if (values.version) {
    console.log(VERSION);
    return 0;
  }
  const [command, dir = '.'] = positionals;
  if (values.help || !command) {
    console.log(USAGE);
    return values.help ? 0 : 2;
  }
  const target = path.resolve(dir);
  const print = (log) => log.forEach(([action, file]) => console.log(`  ${action.padEnd(8)} ${file}`));

  switch (command) {
    case 'init':
    case 'install': {
      console.log(`Installing claude-codex-kit ${VERSION} into ${target}`);
      print(init(target, { force: values.force }));
      console.log(`
Done. Next:
  1. Put your task in .ai-team/TASK.md, or pass it to /build.
  2. Open Claude Code in this folder and run:  /build   (or /build <task text>, or /build path/to/prompt.md)
  3. Run one Codex test round at any time:     /codex-test
Check your setup with:  npx claude-codex-kit doctor`);
      return 0;
    }
    case 'uninstall':
    case 'remove': {
      console.log(`Removing claude-codex-kit from ${target}`);
      print(uninstall(target, { purge: values.purge }));
      return 0;
    }
    case 'doctor': {
      const checks = doctor(target);
      for (const c of checks) {
        const mark = c.ok === true ? 'ok  ' : c.ok === false ? 'FAIL' : 'note';
        console.log(`  [${mark}] ${c.label}${c.detail ? `: ${c.detail}` : ''}`);
      }
      const failed = checks.some((c) => c.ok === false);
      console.log(failed ? '\nSome checks failed.' : '\nAll good.');
      return failed ? 1 : 0;
    }
    default:
      console.error(`Unknown command: ${command}\n\n${USAGE}`);
      return 2;
  }
}

process.exitCode = main();
