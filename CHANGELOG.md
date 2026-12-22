# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.1.0] - 2026-12-22

### Added

- `claude-codex-kit init | uninstall | doctor` CLI.
- `/build` and `/codex-test` slash commands for Claude Code.
- A cross-platform test runner (`.ai-team/codex-test.mjs`) that runs `codex exec` in a
  `workspace-write` sandbox, makes Codex answer in a fixed JSON verdict format, and
  writes Markdown reports.
- Automatic discovery of Codex: config, `CODEX_PATH`, `PATH`, or the editor extension.
- A disputes file that lets the builder challenge a test without editing it.
