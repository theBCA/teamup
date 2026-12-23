# TeamUp

One small command that lets a lead agent hand work to Codex and Claude Code workers, and have the result checked by a worker that did not do it.

```
teamup codex  "find bugs in src/parser.js"          # read-only by default
teamup claude --write --cd my-app "rename foo to bar in src/"
teamup codex  --role reviewer "review the last commit"
teamup limit
```

`teamup` is a single Node script with no dependencies (Node 20 or newer). It also ships four roles and four skills for Claude Code. Türkçe özet en altta.

## Why

I run this daily to split long jobs between agents. It fixed problems I kept hitting:

- A worker that is out of usage limit gets job after job. `teamup` remembers the limit, refuses to start the worker (exit code 3) and can pass a read-only job to the other worker with `--fallback`.
- A mistyped option such as `--wirte` silently became part of the task text. Now it is an error.
- Jobs started in the same second overwrote each other's records. Each gets its own folder.
- Codex printing "Reconnecting..." counted as a failure although the job finished. It no longer does.
- A role's own model was ignored. A Claude worker now uses the model written in the role file.
- The agent that did the work graded its own work. The `reviewer` role and the Codex/Claude pairing exist so someone else checks.

## Install

You need Node 20+, and the `codex` and/or `claude` CLI, already logged in. That is all: TeamUp has no npm dependencies and calls no service of its own. For `--remote` you also need `ssh` and `scp` with key login to the other machine, which needs Node and the CLIs too. Any machine works, a GPU box is not required.

```bash
npm install -g github:theBCA/teamup
teamup install     # copies roles and skills into ~/.claude
teamup check       # is everything there?
```

`teamup install` never overwrites a file you changed (it prints `kept`). `--force` replaces it. It writes to `~/.claude/agents` and `~/.claude/skills`.

## Use

```
teamup codex|claude [options] "task"
```

| Option | Meaning |
|---|---|
| `--write` | The worker may change files. Without it the job is read-only. |
| `--cd DIR\|ALIAS` | Where to work. Aliases come from `repos` in the config. |
| `--role NAME` | Work under a role, `agents/NAME.md` (see below). |
| `--model M` | Model name for the worker. |
| `--fallback WORKER` | If this worker is out of limit, give the job to WORKER. Read-only jobs only. |
| `--file F` | Read the task from a file. No task, or `-`, reads stdin. |
| `--image F` | Show an image to Codex. |
| `--minutes N` | Stop after N minutes (default 30). |
| `--mcp` | Let a Claude worker load your MCP servers (off by default). |
| `--remote` | Run on the remote machine. |
| `--anyway` | Start even if the last known limit says the worker is full. |

The worker's last message goes to stdout. A one-line status goes to stderr. The full record is in `~/.teamup/jobs/<id>/`: `task.md`, `answer.md`, `events.jsonl`, `meta.json`, and `stderr.txt` if there was any.

Exit codes: `0` done, `1` worker failed, `2` wrong usage, `3` worker is out of limit.

Other commands:

```
teamup limit [--fresh] [--json]   limit used per worker (--fresh asks Claude again with a tiny request)
teamup log [n]                    last n jobs
teamup show [id|last]             print a job's answer again
teamup check [--remote]           installed and configured?
teamup install [--force]          copy roles and skills into ~/.claude
teamup install-remote             copy this script and the roles to the remote machine (replaces its copies)
```

## Read-only and write

- **Codex** runs in its own sandbox: `read-only`, or `workspace-write` with `--write`.
- **Claude** gets a fixed tool list. Read-only: `Read, Grep, Glob, WebSearch, WebFetch`. With `--write`: also `Edit, Write, Bash`. Everything else is removed, so your own settings cannot add a write tool to a read-only job. Read-only Claude jobs also switch hooks off, so a repository's hooks cannot run commands while you only wanted a review. Tools from MCP servers are not limited by this list or by Codex's sandbox. If you have an MCP server that can write, a read-only job can use it, so `--mcp` for Claude is off by default and you should look at your Codex MCP setup too.

## Roles

Four role files in `agents/`: `researcher`, `implementer`, `reviewer`, `writer`. `--role reviewer` finds `reviewer.md` in `<cd>/.claude/agents/` first, then in `~/.claude/agents/` (for an extra Claude worker, in its own config folder). A Claude worker runs it as a Claude Code agent and uses the model in the file unless you pass `--model`. A Codex worker gets the role's text in front of the task. Edit the files, or add your own.

## Limits

`teamup limit` shows the 5-hour and weekly use that the last jobs reported. Claude reports it while it runs; for Codex `teamup` reads the newest session file. Before a job starts, `teamup` checks the stored value. If the window is full and has not reset, it exits with 3 and starts nothing. A window that has reset is treated as free.

```
teamup codex --fallback claude "review src/"     # if codex is full, claude takes it
```

## Settings

Optional file `~/.teamup/config.json` (or the file named by `TEAMUP_CONFIG`). Everything is optional.

```json
{
  "repos":   { "my-app": "~/code/my-app" },
  "workers": { "work": { "type": "claude", "configDir": "~/.claude-work", "model": "sonnet" } },
  "remote":  { "host": "my-box", "os": "posix" }
}
```

- `repos`: aliases for `--cd`.
- `workers`: extra workers of type `claude` or `codex`, each with its own login folder (`configDir`) and default `model` (a role's own model wins over it, and `--model` wins over both). Use them to keep separate logins separate, for example a work account and a personal one. They are not a way around usage limits. Follow the terms of your plans.
- `remote`: see below. `TEAMUP_REMOTE_HOST` and `TEAMUP_REMOTE_OS` (`posix` or `windows`) override it.
- `allowUnsandboxedCodex`: see Windows.

`TEAMUP_HOME` moves the state folder (default `~/.teamup`).

## Remote machine

Heavy or long jobs can run on a second machine over ssh (key login, `BatchMode`). Set `remote`, then:

```
teamup install-remote       # copies the script and roles
teamup check --remote
teamup codex --remote --cd my-app "task"
```

The task travels through stdin, and the nesting level travels with it. `install-remote` replaces the script and the roles on the remote machine, so keep your edits to roles in your own copy. The remote side runs the same script, with its own config and aliases. `--image` does not work with `--remote`.

## Skills

`teamup install` puts four skills in `~/.claude/skills`: `lead-mode` (the lead plans and dispatches instead of doing the work), `route-work` (which worker for which job), `teamup-workers` (how to drive workers), `remote-box`. [docs/patterns.md](docs/patterns.md) explains the ideas.

A live board that shows who is doing what is a separate project: https://github.com/theBCA/agent-board

## What to know

- A read-only Claude worker has no shell, so it cannot run tests. A read-only Codex worker can run commands, inside its sandbox.
- A `--write` Claude worker has `Bash` and no sandbox. Run it in a folder you can restore (git).
- Read-only does not make an untrusted repository safe. Claude still reads the repository's own settings, which can run startup commands (for example `apiKeyHelper`). Point workers only at code you trust.
- Workers inherit your environment variables, including any keys in them.
- The job log in `~/.teamup/jobs` holds the task text and the answers in plain files. Do not put secrets in a task, and delete old jobs if the text is private. Folders are created with mode 700 on macOS and Linux.
- Read-only Claude workers can still use `WebSearch` and `WebFetch`.
- Workers may start one more worker, not deeper (`TEAMUP_DEPTH`).
- Windows: the unit tests pass on Windows 11 (Node 22) and macOS; a few that need POSIX signals or `sh` are skipped on Windows. The GitHub workflow is set up to run them on Windows and Linux. Real Codex and Claude jobs were tested on macOS only. On Windows, Codex's sandbox did not start for me over ssh, so `teamup` refuses until you set `"allowUnsandboxedCodex": true` on that machine, which turns the sandbox off.
- `--remote` and `install-remote` were tested only against a stand-in for ssh, not against a real second machine. Try them on a machine you can afford to repair.
- Limit tracking depends on what the CLIs print today; it may change with them.

## Development

```bash
npm test
```

The name lives in one constant (`NAME` in `bin/teamup.mjs`, and in the tests). The command, the state folder, the environment prefix and the remote script follow from it.

The tests use a fake `codex` and `claude`, so they need no login and cost nothing.

## License

MIT

## Türkçe özet

`teamup`, bir lider ajanın işi Codex ve Claude Code işçilerine verdiği tek dosyalık bir Node aracı. Rol dosyaları, limit takibi, iş kaydı ve işi yapandan başkasının kontrol etmesi için `reviewer` rolü var. Varsayılan salt okunur, `--write` ile yazar. Limiti dolu işçiye iş vermez (çıkış kodu 3), `--fallback` ile öbürüne aktarır. Kurulum: `npm install -g github:theBCA/teamup`, sonra `teamup install` ve `teamup check`. Sınırlar: salt okunur Claude işçisinde kabuk yok, `--write` Claude işçisi kum havuzsuz çalışır, işçiler ortam değişkenlerinizi görür, iş kaydı düz dosyadır, Windows'ta gerçek işçi denenmedi, `--remote` yalnız sahte ssh ile denendi.
