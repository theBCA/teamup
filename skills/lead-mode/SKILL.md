---
name: lead-mode
description: Lead agent mode. For big, multi-part work the lead does not do the work itself; it plans, hands parts to workers, has them checked by reviewers with a clean context, merges and reports. Use on "lead mode", "split it between the agents", or any long job with three or more independent parts. Not for live, time-critical moments.
---

# Lead mode

Goal: keep the lead's context small, let the best-fit worker do each part, and have every result checked by someone who did not produce it.

- **The lead does**: plan, briefs, dispatch, one-command spot checks, merging, talking to the person, and commit/publish only with the person's approval.
- **The lead does not**: edit files, read long files, search widely, run bulk data work.

## Flow
1. **Split** into independent parts. Give each an owner (route-work), an output file and a definition of done. Keep a `plan.md` in a scratch directory: part, owner, state, output, check.
2. **Write the brief.** A worker does not see this conversation, so every brief stands alone:
   ```
   Goal: <one sentence>
   Context: <paths, rules, what is known, what was ruled out>
   Do: <steps>   Do not: <out of scope; no commit/push/publish>
   Done means: <measurable>
   Output: <file path>; last message only a 3-5 line summary
   ```
3. **Dispatch** independent parts together: subagents (`researcher`, `implementer`, `writer`, `reviewer`) and background `teamup codex ...` / `teamup claude --role <role> ...`. A part that depends on another starts when its input arrives.
4. **Verify.** Claude did it, ask `teamup codex --role reviewer`; Codex did it, ask the Claude `reviewer`. Give the reviewer the task definition and the result, not the doer's explanation. On NEEDS FIXES, send it back with the findings; if two rounds do not settle it, ask the person. Check any critical claim yourself with one command.
5. **Merge and report.** Short: what is done, what is verified, what waits on the person. Do not paste worker output into the chat.

## Rules
- Two writers never touch the same file. The lead merges. Run `git status` first and do not overwrite other sessions' changes.
- Publishing, commit/push, deletion and anything that costs money stay with the lead and the person.
- Read only the summary of a worker's output; open details when needed.

Do not use it for a one-file change, a few commands, plain conversation or a live moment.
