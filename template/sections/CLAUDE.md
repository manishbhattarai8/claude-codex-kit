## Build/test workflow (claude-codex-kit)

In this project **Claude Code builds and Codex tests**.

- Requirements live in `.ai-team/TASK.md`. Codex tests against that file, so
  keep it in step with what the user asked for.
- **You write the product code.** Do not write the test suite: Codex owns the
  tests. Quick checks of your own are fine (it compiles, the server starts).
- **Codex runs the tests:**
  `node .ai-team/codex-test.mjs --scope "<what you built or changed, and how to run it>"`
  A round can take several minutes, so run it in the background and wait for
  the notice that it finished. The user can follow it live in
  `.ai-team/reports/live.log`. Then read `.ai-team/reports/latest.md`.
  Exit code 0 = PASS, 1 = FAIL, 2 = BLOCKED.
- **Never edit, skip, weaken or delete Codex's tests** to get a pass. If you
  think a test contradicts TASK.md, add a dated entry with your reasoning to
  `.ai-team/disputes.md`. Codex answers it in the next round.
- Fix failures at their root cause, then run Codex again. Stop after
  `maxRounds` (in `.ai-team/config.json`) and tell the user what still fails.
- `/build <task>` runs the whole loop. `/codex-test` runs one test round.
