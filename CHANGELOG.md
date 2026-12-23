# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.2.0] - 2026-12-23

### Added

- Each round's report, `history.log` and console output now include the Codex
  session ID and a command that opens the session (`codex resume <id>`).
  Background `codex exec` sessions are otherwise hidden from Codex's session lists,
  including the VS Code panel.
- Live progress while Codex tests: what it says, each command with its result and
  time, the files it changes and the tokens used. Printed to the console and written to
  `.ai-team/reports/live.log`. Turn the printing off with `--quiet` or
  `"liveProgress": false`.

### Changed

- The runner calls `codex exec --json`. Each round's full event stream is saved as
  `round-N.codex.jsonl` (it was a plain-text `round-N.codex.log`).
- Reasoning effort is passed with `codex exec --effort`, which replaces the deprecated
  `-c model_reasoning_effort=...` setting. With an older Codex that lacks the flag,
  the runner falls back to the old setting.
- CI runs on Linux and Windows with Node 20, 22 and 24, using `actions/checkout`
  and `actions/setup-node` v7. The macOS jobs were dropped.

## [0.1.0] - 2026-12-22

### Added

- `claude-codex-kit init | uninstall | doctor` CLI.
- `/build` and `/codex-test` slash commands for Claude Code.
- A cross-platform test runner (`.ai-team/codex-test.mjs`) that runs `codex exec` in a
  `workspace-write` sandbox, makes Codex answer in a fixed JSON verdict format, and
  writes Markdown reports.
- Automatic discovery of Codex: config, `CODEX_PATH`, `PATH`, or the editor extension.
- A disputes file that lets the builder challenge a test without editing it.

[Unreleased]: https://github.com/manishbhattarai8/claude-codex-kit/compare/v0.2.0...HEAD
[0.2.0]: https://github.com/manishbhattarai8/claude-codex-kit/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/manishbhattarai8/claude-codex-kit/releases/tag/v0.1.0
