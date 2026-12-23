---
description: Run one Codex QA round on the current state of the project, and summarize the result
argument-hint: "[what changed / what to focus on]"
# managed-by: claude-codex-kit
---

Run one Codex test round **in the background**:

```
node .ai-team/codex-test.mjs --scope "<scope>"
```

For `<scope>`, use this if it is not empty: $ARGUMENTS
Otherwise, write a short summary of the recent changes in this project and
how to run it.

Tell the user they can follow Codex's progress live in
`.ai-team/reports/live.log`. When it finishes, read
`.ai-team/reports/latest.md` and give the user the
verdict, the totals, and each failure with the fix you would make. Do not
change any code unless the user asks you to.
