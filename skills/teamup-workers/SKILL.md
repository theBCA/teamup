---
name: teamup-workers
description: Run Codex or Claude Code as a command line worker through `teamup`. Use for a second opinion from another provider, code review and bug hunting, clearly specified mechanical work, long reading, and batches. Trigger on "give it to codex", "second opinion", "run it in the background with claude".
---

# Workers through `teamup`

A worker does not see this conversation. It knows the task text and the `AGENTS.md` / `CLAUDE.md` of the directory it runs in.

```
teamup codex|claude [--write] [--cd DIR|ALIAS] [--role NAME] [--model M] [--fallback WORKER] [--minutes N] "task"
```
- stdout is the worker's last message. The full record is in `~/.teamup/jobs/<id>/`; `teamup show` prints the last answer again.
- Read-only unless you pass `--write`. A read-only Claude worker has no shell, so it cannot run tests; a read-only Codex worker can run commands in a sandbox.
- Long brief: `--file brief.md` or stdin. Long job: run it in the background.
- `--fallback codex` gives a read-only job to the other worker when the first one is out of limit.
- Exit code 3 means out of limit. Do not retry the same worker; switch or wait.

## Good uses
- **Second opinion**: let the other provider check finished work. Verify each finding yourself; a worker's word is not evidence.
- **Mechanical work with a clear spec.** If the spec is vague, clarify it first.
- **Long reading** the lead does not want in its own context.
- **Batches**: 50-100 records per call, one output file per call, so an interruption costs one batch.

## Brief
```
Goal: <one sentence>
Context: <file paths, rules, what is known, what was ruled out>
Do: <steps>
Do not: commit/push/publish; touch files not listed
Done means: <measurable>
Output: <format; if long: "write to <file>, last message only a summary">
```

Never give a worker commits, pushes, publishing, deletion or paid credits, and never put secrets in the task text. Workers write their own output file; the lead merges.
