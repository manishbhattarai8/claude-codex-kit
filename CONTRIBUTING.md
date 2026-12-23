# Contributing

Thanks for helping. Bug reports, fixes and new ideas are all welcome.

## Setup

```bash
git clone https://github.com/manishbhattarai8/claude-codex-kit.git
cd claude-codex-kit
npm test                      # no dependencies; uses node:test
node bin/cli.js init ../some-project   # try your local copy on a project
```

The test suite needs no network access, and it does not call Codex or Claude.
A fake `codex` stands in for the real one. Please add a test for any change in
behavior.

## Where things live

| Path | What |
|---|---|
| `bin/cli.js` | The `claude-codex-kit` command (`init`, `uninstall`, `doctor`) |
| `lib/kit.js` | Install and uninstall logic, and the doctor checks |
| `template/ai-team/codex-test.mjs` | The runner copied into each project. It must stay standalone: Node built-ins only, no imports from this package |
| `template/ai-team/tester-prompt.md` | Codex's QA instructions |
| `template/ai-team/verdict.schema.json` | The schema for Codex's verdict. If you change it, update `renderReport` too |
| `template/claude/commands/` | The `/build` and `/codex-test` slash commands |
| `template/sections/` | The blocks inserted into `CLAUDE.md` and `AGENTS.md` |

## Guidelines

- **No runtime dependencies.** The kit should install instantly through `npx`.
- **Cross-platform.** The kit must work on Windows, macOS and Linux. CI runs
  on Windows and Linux, so take extra care with macOS. Use `path.join`,
  and don't assume a particular shell.
- **Never destroy user content.** `init` must stay safe to run again: it edits
  only marked sections and files it owns.
- **Prompt changes are code changes.** If you change `tester-prompt.md` or the
  slash commands, say in the PR what behavior you saw before and after, ideally
  from a real run.
- Keep PRs focused, and add a line to `CHANGELOG.md` under "Unreleased".

## Releasing (maintainers)

1. Update `CHANGELOG.md` and bump the version: `npm version patch|minor|major`.
2. `git push --follow-tags`
3. `npm publish`
