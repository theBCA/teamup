# Patterns

The ideas behind teamup, in the order you meet them. Each one maps to something the tool or a skill does.

## 1. Lead mode

One agent (the lead) talks to the person and owns the plan. It does not edit files, read long files or run bulk jobs. A lead that does the work fills its context, gets compacted and starts forgetting the plan.

The lead's loop: split, brief, dispatch, verify, merge, report. See `skills/lead-mode`.

Not for: a one-file change, a conversation, or a live, time-critical moment. The overhead beats the value there.

## 2. Dispatching

- **Split by independence.** Parts that need nothing from each other run in parallel, started together. A part with an input waits for it.
- **Every part has an owner, an output file and a definition of done.** "Done" is measurable: a command that passes, a count, a file that exists.
- **Briefs stand alone.** Goal, context (paths, rules, what is known and what was ruled out), steps, what not to do, definition of done, output location. A worker has no memory of your conversation. For a long brief use `teamup codex --file brief.md`.
- **Workers write details to a file and return a short summary.** The lead reads the summary and opens details only when needed.
- **Match worker to work** (`skills/route-work`): a small fast model for classification and conversion, a mid model for research and implementation, the strongest model for decisions, wording and review.

## 3. Verification by someone else

The agent that produced a result is the worst checker of it.

- Claude did it, Codex reviews (`teamup codex --role reviewer`). Codex did it, a Claude reviewer reviews (`teamup claude --role reviewer`). A different provider catches different mistakes.
- The reviewer gets the task definition and the result, not the doer's explanation, which would anchor it.
- The reviewer's default is doubt: open the file, run the command, run the test. "Done" in a report is not evidence. A read-only Claude reviewer has no shell, so it says which checks it could only do by reading.
- The reviewer changes nothing. The verdict is PASS, NEEDS FIXES or REJECT, with proof for each finding.
- NEEDS FIXES goes back to the doer with the findings. If two rounds do not settle it, a person decides.
- The lead still checks one critical claim itself with one command. A reviewer's word is not evidence either.

Things a clean-context reviewer finds well: work that exists only in the working tree and not in a commit, scripts that run but are not tracked, a gate that was bypassed, a test that fails for an old reason and is blamed on the new change, a summary claim the files do not support.

## 4. Limit management

Subscriptions have a short window (about five hours) and a weekly one. Treat them as a budget.

- Look before you dispatch: `teamup limit`, or `teamup limit --fresh` for Claude.
- Pick a threshold and keep to it, for example no new big job above 80% of the short window or 85% of the week.
- Split big jobs into batches (50 to 100 records), one call and one output file per batch, so a limit hit loses one batch, not the job.
- A worker that is out of limit gets nothing: `teamup` exits with 3 and does not start it. Switch worker (`--fallback`, read-only jobs only) or wait for the reset. A half-finished `--write` job is looked at by a person first.
- Parallel jobs on one worker share its limit. Parallelism does not add budget.
- Extra `workers` in the config keep separate logins separate, for example work and personal. They are not a way around usage limits; follow the terms of your plans.

## 5. Remote worker

Heavy or long jobs (rendering, transcription, embeddings, long agent runs) can go to a second machine, so the laptop stays free. See `skills/remote-box`.

- The same script runs on both machines. `--remote` runs `teamup` over ssh and sends the task through stdin, so quoting does not break it.
- Aliases (`--cd my-app`) are resolved on the remote machine with its own config.
- If the remote machine cannot reach your git host, ship commits as a bundle, fast-forward only, and stop if it has commits you lack.
- If ssh drops, the remote job can die. Long jobs write output in pieces and can resume.
- If the machine does not answer, it is probably off. Tell the person.

## 6. Approval and safety rules

| Action | Who |
|---|---|
| Read, search, analyse, draft | any worker |
| Edit files in an assigned directory | a `--write` worker, only the files in its brief |
| Edit a shared file | exactly one worker, or the lead merges |
| Commit, push | the lead, with the person's approval |
| Publish anything public | the person, after seeing the final text and media |
| Delete, force-push, rewrite history | the person |
| Spend paid credits | the person, or the lead within a stated budget |

Supporting habits:

- `git status` before any edit. Never overwrite another session's changes.
- Read-only is the default, and `--write` is an explicit choice. A `--write` Claude worker has a shell with no sandbox, so give it a folder you can restore.
- Secrets never go into task text, the job log or commits. Workers inherit your environment, so keep keys out of it when you can.
- Show the final text of anything public to the person before it goes out. Drafts are free; publishing is not.
- Keep a dated decision log. When a rule changes, retire the old one instead of adding a new line next to it.
- One rate-limited or paid tool gets one operator. Parallel searchers burn credits and repeat each other.
