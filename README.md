# claude-codex-kit

**Claude Code builds. OpenAI Codex tests. They repeat until the tests pass.**

[![CI](https://github.com/manishbhattarai8/claude-codex-kit/actions/workflows/ci.yml/badge.svg)](https://github.com/manishbhattarai8/claude-codex-kit/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/claude-codex-kit.svg)](https://www.npmjs.com/package/claude-codex-kit)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

`claude-codex-kit` adds a two-agent workflow to any project, new or existing.
[Claude Code](https://docs.claude.com/en/docs/claude-code) writes the code, and
[Codex](https://github.com/openai/codex) acts as an independent QA engineer. Codex
writes tests against your requirements, runs them, and hands Claude a structured
bug report. Claude fixes the bugs, and the loop repeats until Codex passes it.

A model that grades its own homework tends to be lenient. A second model
from another vendor, which did not write the code and cannot edit it, makes a
stricter reviewer.

```
  you ─ task ─▶ Claude Code ── builds ──▶ your code
                    ▲                         │
                    │                         ▼
          .ai-team/reports/latest.md ◀── Codex (codex exec, sandboxed)
          PASS / FAIL / BLOCKED              writes and runs the tests
```

## Quick start

**Requirements:** Node.js 20+, [Claude Code](https://docs.claude.com/en/docs/claude-code),
and the [Codex CLI](https://github.com/openai/codex), logged in (`codex login`).
If you use the OpenAI VS Code extension, the Codex binary that comes with it is
found automatically.

```bash
cd your-project
npx claude-codex-kit init      # add the kit to this project
npx claude-codex-kit doctor    # check Node, Codex and the Codex login
```

Then, in Claude Code:

```
/build Build a REST API for a todo list with SQLite, plus input validation
```

Claude saves the task, plans, builds, and calls Codex. Codex writes tests and
runs them, and reports back. Claude fixes what failed. This repeats until Codex
returns PASS or the round limit is reached. Then Claude tells you what it
built and how to run it.

## Commands

### In Claude Code

| Command | What it does |
|---|---|
| `/build <task>` | The full loop: write requirements → build → Codex tests → fix → … → PASS |
| `/build path/to/spec.md` | The same, reading the task from a file |
| `/build` | The same, reading the task from `.ai-team/TASK.md` |
| `/codex-test [focus]` | One Codex test round on the code as it is now, with a summary. Useful for existing projects |

### CLI

```bash
npx claude-codex-kit init [dir] [--force]        # install or update (safe to run again)
npx claude-codex-kit uninstall [dir] [--purge]   # remove (keeps your task and reports unless --purge)
npx claude-codex-kit doctor [dir]                # check the environment
```

You can also run a test round by hand: `node .ai-team/codex-test.mjs --scope "what changed"`.
It exits with `0` for PASS, `1` for FAIL and `2` for BLOCKED, so you can use it in CI.

## What `init` adds to your project

| Path | Purpose |
|---|---|
| `CLAUDE.md` (marked section) | Claude's rules: build, don't write or alter tests, call Codex, fix, repeat |
| `AGENTS.md` (marked section) | Codex's role: tester only, never edits product code |
| `.claude/commands/build.md`, `codex-test.md` | The slash commands |
| `.claude/settings.json` | Lets Claude run the test runner without asking each time (merged, never overwritten) |
| `.ai-team/TASK.md` | The requirements. Claude builds from them and Codex tests against them |
| `.ai-team/tester-prompt.md` | Codex's full QA instructions |
| `.ai-team/codex-test.mjs` | The runner: calls `codex exec` and turns its verdict into a report |
| `.ai-team/verdict.schema.json` | JSON schema that Codex's answer must follow |
| `.ai-team/config.json` | Your settings (see below) |
| `.ai-team/disputes.md` | Where Claude argues that a test is wrong. Codex rules on it next round |
| `.ai-team/test-plan.md` | Codex's map from requirements to tests (Codex creates it) |
| `.ai-team/reports/` | `latest.md`, plus each round's report, JSON, prompt and Codex logs (gitignored). `live.log` follows the current round as it runs. `history.log` has one line per round, with its Codex session ID |

`init` never overwrites your content. It edits only its own marked block in
`CLAUDE.md` and `AGENTS.md`. It does not replace a `/build` command that you
wrote yourself (use `--force` to replace it). It keeps your `TASK.md` and
`config.json` when you run it again.

## How the loop stays honest

- **Separate roles.** Codex runs in a `workspace-write` sandbox and is told to
  write only test files. Claude is told never to edit, skip or delete Codex's
  tests.
- **Disputes instead of edits.** If Claude thinks a test is wrong, it has to
  argue its case in `.ai-team/disputes.md`. Codex judges the dispute against
  `TASK.md` alone. It fixes its test or keeps it, and explains why either way.
- **One source of truth.** Both agents work from `.ai-team/TASK.md`.
- **Structured verdicts.** Codex's reply must match a JSON schema. Each failure
  names the test, the requirement, the expected and actual result, the file it
  suspects, and a command that reproduces it.
- **Regression checks.** Every round reruns the whole suite and receives the
  previous round's report.
- **A round limit.** `maxRounds` stops endless loops. Claude then reports what
  is still failing.

The roles are enforced by instructions and the sandbox, not by file
permissions. Use git to review what each agent changed.

## Configuration: `.ai-team/config.json`

| Key | Default | Meaning |
|---|---|---|
| `maxRounds` | `5` | Number of build → test → fix rounds before Claude stops and reports |
| `codexPath` | `""` | Path to the Codex binary. If empty: `CODEX_PATH` env var, then `PATH`, then the VS Code / Cursor / Windsurf extension |
| `codexModel` | `""` | Codex model. If empty, it uses your `~/.codex/config.toml` default |
| `codexReasoningEffort` | `"medium"` | `low` / `medium` / `high`, passed as `--effort`, or as the older `model_reasoning_effort` setting if your Codex lacks that flag. Leave it empty to use your Codex default |
| `networkAccess` | `true` | Lets Codex install test dependencies (npm, pip, and so on) inside its sandbox |
| `timeoutMinutes` | `30` | Stops a Codex round that runs longer than this |
| `codexExtraArgs` | `[]` | Extra arguments passed to `codex exec` |
| `liveProgress` | `true` | Prints a short live summary of what Codex is doing (or pass `--quiet`). It is written to `.ai-team/reports/live.log` either way |

To change how Codex tests (for example, always run Playwright, or enforce a
coverage target), edit `.ai-team/tester-prompt.md`. Note that `init` refreshes
this file, so keep your changes in `TASK.md` or reapply them after an update.

## FAQ

**Does it work on existing projects?** Yes. Run `init`, then `/codex-test` for
a first test round on the current code, or `/build <feature>` to add a
feature.

**Which languages and stacks?** Any stack Codex can test. It uses the
project's existing test framework, or adds the standard one (vitest, pytest,
go test, and so on).

**Does it cost anything?** Each round is one Codex session plus Claude's work.
It is billed to your own Claude and ChatGPT/OpenAI plans or API keys. For
cheaper rounds, lower `maxRounds` or `codexReasoningEffort`.

**Does the folder need to be a git repo?** No, but it helps. It lets you
`git diff` what each agent did.

**How do I watch Codex while it tests?** The runner prints a live summary:
what Codex says, each command it runs with its result and time, the files it
changes, and the tokens used. When Claude runs the round in the background,
open `.ai-team/reports/live.log` in your editor to follow along. Each round's
full event stream is kept in `round-N.codex.jsonl`.

```
[14:02:11] codex: I'll rerun the suite, lint and typecheck.
[14:02:12]   run    npm run lint
[14:02:16]   ok     npm run lint (4.7s)
[14:02:16]   run    node --test tests/
[14:02:18]   exit 1 node --test tests/ (1.9s)
[14:02:40]   edit   tests/math.test.js
```

**Why don't the test rounds show up in the Codex panel in VS Code?** Each
round runs as a background `codex exec` session, and Codex leaves those out of
its session lists. Every report starts with the round's Codex session ID and a
command that opens it, for example `codex resume <session-id>`. Run that in a
terminal to read everything Codex did that round, or to ask it follow-up
questions. `codex resume --include-non-interactive` lists all of them.

**Can I use it without Claude Code?** You can run the runner by hand, or from
any other agent: `node .ai-team/codex-test.mjs --scope "..."`.

## Troubleshooting

| Symptom | Fix |
|---|---|
| `BLOCKED: Codex CLI not found` | `npm i -g @openai/codex`, or set `codexPath` |
| `BLOCKED: Codex gave no readable verdict` | See the last lines of `.ai-team/reports/live.log` and `round-N.codex.err.log`. Usually you are not logged in (`codex login`) or a model name is wrong |
| Codex can't install packages | Set `networkAccess` to `true`, or preinstall the test dependencies |
| Rounds time out | Increase `timeoutMinutes`, or narrow the scope of the round |
| Claude asks for permission each round | Make sure `.claude/settings.json` allows `node .ai-team/codex-test.mjs` (`init` adds it) |

Run `npx claude-codex-kit doctor` first: it checks most of these.

## Contributing

Issues and PRs are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md). To run the
tests: `npm test`. They need no network access and do not call Codex.

## License

[MIT](LICENSE)

---

_Not affiliated with, or endorsed by, Anthropic or OpenAI. "Claude" and "Claude
Code" are trademarks of Anthropic. "Codex" and "OpenAI" are trademarks of
OpenAI._
