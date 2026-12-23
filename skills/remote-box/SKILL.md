---
name: remote-box
description: Run agent jobs on a second machine (typically a GPU box) over ssh - rendering, transcription, embeddings, long agent jobs. Covers setup, repo sync and fetching results. Use for "run it on the box", "use the GPU", or any heavy, long job.
---

# Remote machine

## Set up
In `~/.teamup/config.json` on the laptop: `"remote": { "host": "my-gpu-box", "os": "windows" }`. `host` is an ssh alias, `os` is `windows` or `posix`. Then:
1. `teamup install-remote` copies the script and the roles.
2. On the box, log in to `codex` and `claude`, and write its own `~/.teamup/config.json` with its repo paths. `--cd my-app` is resolved there.
3. `teamup check --remote`. "Not on PATH" usually means a non-interactive ssh session does not load your shell profile.

## Use
- `teamup codex|claude --remote [--write] --cd my-app "task"`. The task travels through stdin; the last message comes back, the full record stays on the box.
- If ssh drops, the job may die. Long jobs should write output in pieces and be able to resume.
- If the box does not answer, it is probably off. Tell the person.

## Sync code when the box cannot reach your git host
`git bundle create r.bundle <box HEAD>..origin/main`, `scp` it, then on the box `git fetch r.bundle origin/main && git merge --ff-only FETCH_HEAD`. If it cannot fast-forward, stop and ask.

## Careful
Codex's sandbox did not start for us in an ssh session on Windows, so `teamup` refuses such jobs until that machine's config says `"allowUnsandboxedCodex": true`. Read-only is then only a request in the prompt. Use a machine you can afford to repair.
