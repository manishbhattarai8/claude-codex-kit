---
description: Build the task with Claude, have Codex test it, and repeat until Codex passes it
argument-hint: "[task text | path to a prompt file]  (empty = use .ai-team/TASK.md)"
# managed-by: claude-codex-kit
---

You are the **builder** in this project's Claude-builds / Codex-tests setup.
Follow the "Build/test workflow" rules in CLAUDE.md throughout.

Task input: $ARGUMENTS

## 1. Pin down the requirements

- If the input above is a path to a file that exists, read it. If it is text,
  use it as is. If it is empty, read `.ai-team/TASK.md`.
- If the input came from the arguments, write it **verbatim** to
  `.ai-team/TASK.md`. Add a short "Builder's assumptions" section at the end
  for any decisions you have to make about unclear points. Codex tests against
  this file.
- If there are no arguments and TASK.md still says `TASK_NOT_SET`, stop and
  ask the user for the task.

## 2. Plan

Explore the folder. If the task does not name a stack, choose a sensible
one. Write a short plan, with the stack, the structure and how to run the
project, to `.ai-team/build-log.md`.

## 3. Build

Implement the whole task. Make sure it installs, builds and starts, and
document how to run it in the README. Run quick smoke checks yourself, but
leave the test suite to Codex.

## 4. Have Codex test it

Run this **in the background**, since it can take several minutes:

```
node .ai-team/codex-test.mjs --scope "<a paragraph: what you built or changed this round, entry points, how to install, run and build it>"
```

Tell the user they can follow Codex's progress live in
`.ai-team/reports/live.log`. When it finishes, read `.ai-team/reports/latest.md`.

## 5. Act on the verdict

- **Exit code 0 (PASS):** go to step 6.
- **Exit code 1 (FAIL):** for each failure, find the root cause and fix the
  product code. Never touch Codex's tests. If a test contradicts TASK.md, add
  a dated entry with your reasoning to `.ai-team/disputes.md`. Then go back to
  step 4, with a scope that lists what you fixed.
- **Exit code 2 (BLOCKED):** read the report and the logs in
  `.ai-team/reports/`. If the cause is on your side (it does not install, a
  script is missing, the build is broken), fix it and go back to step 4. If it
  is an environment problem (Codex is not installed or not logged in, no
  network), stop and tell the user. `npx claude-codex-kit doctor` checks the
  environment.
- Stop after `maxRounds` rounds (see `.ai-team/config.json`).

Add each round's verdict and what you changed to `.ai-team/build-log.md`.

## 6. Report

Tell the user what you built, how to run it, Codex's final verdict, how many
rounds it took, the test totals, and anything still failing or not covered.
