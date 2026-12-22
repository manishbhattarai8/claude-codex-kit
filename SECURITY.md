# Security

## What the kit runs

- **Codex** runs with `codex exec -s workspace-write`. It can write inside the
  project folder and run commands there. With `networkAccess: true` (the
  default), it can also reach the network, for example to install test
  dependencies. Set `networkAccess` to `false` in `.ai-team/config.json` to
  turn that off.
- **Claude Code** runs under your normal Claude Code permission settings.
  `init` adds one allow rule, for `node .ai-team/codex-test.mjs`, and nothing
  else.
- Codex is not given `--dangerously-bypass-approvals-and-sandbox`. Do not
  add it through `codexExtraArgs` unless the project runs in a disposable
  container.

Both agents run code that they write. Use the kit on projects and machines
where that is acceptable, and review the changes (`git diff`) before you
deploy them.

## Reporting a vulnerability

Please do not open a public issue. Use GitHub's
[private vulnerability reporting](https://github.com/manishbhattarai8/claude-codex-kit/security/advisories/new)
for this repository. You should get a reply within a week.
