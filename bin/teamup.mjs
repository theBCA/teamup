#!/usr/bin/env node
// TeamUp: one command a lead agent uses to hand work to Codex and Claude CLI workers, here or on a remote machine.
// Zero dependencies, one file (Node 20+). The remote machine runs this same file.
//
// Settings (optional): ~/.teamup/config.json, or the file named by TEAMUP_CONFIG.
// Environment: TEAMUP_HOME (state directory), TEAMUP_REMOTE_HOST, TEAMUP_REMOTE_OS (posix|windows).
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

// The product name lives here. Command, state folder (~/.NAME), environment prefix (NAME_) and the
// remote script all follow from it. To rename: change NAME, bin/NAME.mjs, package.json and the docs.
const NAME = "teamup";
const PREFIX = NAME.toUpperCase();
const envVar = key => process.env[`${PREFIX}_${key}`];

const HELP = `${NAME}: one command for Codex and Claude CLI workers, with roles, limits and a job log

  ${NAME} codex  [options] "task"    run the task with the Codex CLI
  ${NAME} claude [options] "task"    run the task with the Claude Code CLI
  ${NAME} limit [--fresh] [--json]   how much of each worker's limit is used (--fresh asks Claude again)
  ${NAME} log [n]                    last n jobs (default 10)
  ${NAME} show [id|last]             print a job's answer again
  ${NAME} check [--remote]           is everything installed and configured?
  ${NAME} install [--force]          copy the roles and skills into ~/.claude (keeps files you changed)
  ${NAME} install-remote             copy this script and the roles to the remote machine (replaces its copies)

Options for a job:
  --write            the worker may change files (default: read-only)
  --cd DIR|ALIAS     where to work; aliases come from "repos" in the config
  --role NAME        work under a role, agents/NAME.md
  --model M          model name for the worker
  --fallback WORKER  if this worker is out of limit, give the job to WORKER (read-only jobs)
  --file F           read the task from a file ("-" or no task reads stdin)
  --image F          show an image to Codex
  --minutes N        stop after N minutes (default 30)
  --mcp              let a Claude worker load your MCP servers (their tools are not limited by read-only)
  --remote           run on the remote machine
  --anyway           start even if the last known limit says the worker is full

Prints the worker's last message. The full record is kept in ~/.${NAME}/jobs/<id>/.
Exit codes: 0 done, 1 worker failed, 2 wrong usage, 3 worker is out of limit.
`;

const WIN = process.platform === "win32";
const HOME = os.homedir();
const STATE = envVar("HOME") || path.join(HOME, `.${NAME}`);
const CONFIG = envVar("CONFIG") || path.join(STATE, "config.json");
const LIMITS = path.join(STATE, "limits");
const JOBS = path.join(STATE, "jobs");
const SELF = fs.realpathSync(fileURLToPath(import.meta.url));
const KIT = path.dirname(path.dirname(SELF));
const MAX_DEPTH = 2;  // a worker may ask one more worker, no deeper

const READ_TOOLS = "Read,Grep,Glob,WebSearch,WebFetch";
const WRITE_TOOLS = READ_TOOLS + ",Edit,Write,Bash";
const LIMIT_ERROR = /usage limit|rate limit|limit reached|hit your .{0,20}limit|out of (usage )?credits|quota exceeded/i;

const fail = message => { process.stderr.write(`[${NAME}] ${message}\n`); process.exit(2); };
const expand = p => (typeof p === "string" && /^~(?=$|[\\/])/.test(p) ? path.join(HOME, p.slice(1)) : p);
const readJson = (file, fallback) => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return fallback; } };

function writeJson(file, value) {  // rename is atomic, so parallel jobs never leave half a file
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 1));
  fs.renameSync(tmp, file);
}

function loadConfig() {
  if (!fs.existsSync(CONFIG)) return {};
  try { return JSON.parse(fs.readFileSync(CONFIG, "utf8")); } catch (e) { return fail(`cannot read ${CONFIG}: ${e.message}`); }
}

const config = loadConfig();
const remote = {
  host: envVar("REMOTE_HOST") || config.remote?.host || "",
  windows: (envVar("REMOTE_OS") || config.remote?.os || "posix") === "windows",
};
const workers = { codex: { type: "codex" }, claude: { type: "claude" }, ...config.workers };
for (const [name, w] of Object.entries(workers)) {
  if (!/^[a-z0-9][a-z0-9_-]*$/i.test(name)) fail(`bad worker name in ${CONFIG}: ${name}`);
  if (!["codex", "claude"].includes(w?.type)) fail(`worker "${name}" in ${CONFIG} needs "type": "codex" or "claude"`);
}
const isCodex = name => workers[name].type === "codex";
const configDir = name => expand(workers[name].configDir)
  || (isCodex(name) ? process.env.CODEX_HOME || path.join(HOME, ".codex") : path.join(HOME, ".claude"));

// --- limits -------------------------------------------------------------------
const limitFile = name => path.join(LIMITS, `${name}.json`);
const loadLimit = name => readJson(limitFile(name), null);
const saveLimit = (name, info) => {  // keep windows a newer message did not mention
  const old = loadLimit(name) || {};
  const fresh = Object.fromEntries(Object.entries(info).filter(([, v]) => v));
  writeJson(limitFile(name), { ...old, ...fresh, seen: new Date().toISOString() });
};

function claudeLimit(info) {
  let w = info.unifiedWindows || {};
  if (!Object.keys(w).length && info.rateLimitType && info.utilization !== undefined) w = { [info.rateLimitType]: info };  // the single-window form
  const pick = x => x && { percent: Math.round(x.utilization * 100), resets: x.resetsAt, full: x.status === "rejected" };
  return { five_hour: pick(w.five_hour), week: pick(w.seven_day) };
}

// Codex does not print limits; the newest session file has them in its last token_count event.
function codexLimit(name) {
  const files = [];
  let days = 0;
  const walk = (dir, depth) => {
    let names; try { names = fs.readdirSync(dir).sort().reverse(); } catch { return; }
    for (const n of names) {
      const p = path.join(dir, n);
      if (depth === 2) { if (days++ >= 7) return; }  // the seven newest day folders; a resumed older session is rare
      if (depth < 3) walk(p, depth + 1); else if (n.endsWith(".jsonl")) files.push({ p, time: fs.statSync(p).mtime });
    }
  };
  walk(path.join(configDir(name), "sessions"), 0);
  for (const f of files.sort((a, b) => b.time - a.time).slice(0, 5)) {
    for (const line of fs.readFileSync(f.p, "utf8").split("\n").reverse()) {
      if (!line.includes('"rate_limits"')) continue;
      let limits; try { limits = JSON.parse(line).payload?.rate_limits; } catch { continue; }
      if (!limits) continue;
      const out = { seen: f.time.toISOString() };
      for (const [slot, x] of [["five_hour", limits.primary], ["week", limits.secondary]]) {
        if (!x) continue;
        const key = x.window_minutes ? (x.window_minutes > 1440 ? "week" : "five_hour") : slot;
        out[key] = { percent: Math.round(x.used_percent), resets: x.resets_at, full: x.used_percent >= 100 };
      }
      return out;
    }
  }
  return null;
}

const refreshCodex = name => { const l = codexLimit(name); if (l) saveLimit(name, l); };
const open = w => w?.resets && w.resets * 1000 <= Date.now();  // the window has reset since we looked
const fullWindow = name => Object.values(loadLimit(name) || {}).find(w => w?.full && w.resets && !open(w));

function left(seconds) {
  const m = Math.max(0, Math.round((seconds * 1000 - Date.now()) / 60000));
  return m >= 1440 ? `${Math.floor(m / 1440)}d ${Math.floor(m % 1440 / 60)}h` : m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`;
}

// --- roles --------------------------------------------------------------------
function findRole(name, role, cwd) {
  if (!/^[\w-]+$/.test(role)) fail(`bad role name: ${role}`);
  const base = isCodex(name) ? path.join(HOME, ".claude") : configDir(name);
  const places = [path.join(cwd, ".claude", "agents"), path.join(base, "agents")];
  const file = places.map(d => path.join(d, `${role}.md`)).find(f => fs.existsSync(f));
  return file || fail(`role "${role}" not found in ${places.join(" or ")} (run: ${NAME} install)`);
}

// --- one job --------------------------------------------------------------------
function workerCommand(name, o, cwd) {
  const w = workers[name];
  const env = { ...process.env, [`${PREFIX}_DEPTH`]: String(Number(envVar("DEPTH") || 0) + 1) };
  const role = o.role && findRole(name, o.role, cwd);
  const model = o.model || w.model;
  if (isCodex(name)) {
    if (w.configDir) env.CODEX_HOME = expand(w.configDir);
    let sandbox = o.write ? "workspace-write" : "read-only";
    if (WIN && process.env.SSH_CONNECTION) {
      // Codex's Windows sandbox did not start for us in an ssh session. Never drop it silently.
      if (!config.allowUnsandboxedCodex) fail('Codex has no sandbox over ssh on Windows. To accept that, set "allowUnsandboxedCodex": true in the config on that machine.');
      sandbox = "danger-full-access";
    }
    const args = ["exec", "--skip-git-repo-check", "--json", "-s", sandbox];
    if (model) args.push("-m", model);
    if (o.image) args.push("-i", path.resolve(o.image));
    args.push("-");
    let before = role ? fs.readFileSync(role, "utf8").replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "").trim() + "\n\n# Task\n\n" : "";
    if (!o.write) before = "Read-only job: do not create, change or delete files.\n\n" + before;
    return { cmd: "codex", args, env, before };
  }
  if (w.configDir) env.CLAUDE_CONFIG_DIR = expand(w.configDir);
  const tools = o.write ? WRITE_TOOLS : READ_TOOLS;
  // --tools removes everything else, so a read-only worker has nothing to write with, whatever your settings allow.
  const args = ["-p", "--output-format", "stream-json", "--verbose", "--tools", tools, "--allowedTools", tools,
                "--permission-mode", o.write ? "acceptEdits" : "dontAsk"];
  if (role) args.push("--agent", o.role);
  const roleModel = role && /^model:\s*(\S+)/m.exec(fs.readFileSync(role, "utf8").match(/^---\r?\n([\s\S]*?)\r?\n---/)?.[1] || "")?.[1];
  const concrete = roleModel && roleModel !== "inherit";
  const pick = o.model || (concrete ? null : w.model);  // --model, then the role's own model, then the worker's default
  if (pick || !role) args.push("--model", pick || "sonnet");
  if (!o.mcp) args.push("--strict-mcp-config");
  if (!o.write) {
    // A repository's own hooks would run shell commands before the model starts, so read-only jobs switch hooks off.
    const off = path.join(STATE, "no-hooks.json");
    if (!fs.existsSync(off)) writeJson(off, { disableAllHooks: true });
    args.push("--settings", off);
  }
  return { cmd: "claude", args, env, before: "" };
}

function remoteCommand(name, o) {
  if (!remote.host) fail(`no remote machine: set "remote": {"host": "..."} in the config, or ${PREFIX}_REMOTE_HOST`);
  if (o.image) fail("--image does not work with --remote; copy the image there first");
  const quote = s => {
    if (!remote.windows) return `'${s.replace(/'/g, `'\\''`)}'`;
    if (/["%&|<>^\r\n]/.test(s)) fail(`cannot pass this to a Windows machine: ${s}`);
    return `"${s.replace(/(\\+)$/, "$1$1")}"`;  // a trailing backslash would swallow the closing quote
  };
  const far = [remote.windows ? NAME : `node ~/.${NAME}/${NAME}.mjs`, name];
  for (const k of ["write", "mcp", "anyway"]) if (o[k]) far.push(`--${k}`);
  for (const k of ["cd", "model", "role"]) if (o[k]) far.push(`--${k}`, quote(o[k]));
  far.push("--depth", String(Number(envVar("DEPTH") || 0)), "--minutes", String(o.minutes), "-");
  return { cmd: "ssh", args: ["-o", "BatchMode=yes", "-o", "LogLevel=ERROR", "-o", "ConnectTimeout=10", remote.host, far.join(" ")], env: process.env, before: "" };
}

function newJob(name, o, task) {
  fs.mkdirSync(JOBS, { recursive: true, mode: 0o700 });
  const stamp = new Date().toISOString().slice(0, 23).replace(/[-:]/g, "").replace("T", "-").replace(".", "");
  const base = `${stamp}-${name}${o.remote ? "-remote" : ""}`;
  for (let i = 1; ; i++) {  // jobs started in the same second get their own directory
    const dir = path.join(JOBS, i === 1 ? base : `${base}-${i}`);
    try { fs.mkdirSync(dir, { mode: 0o700 }); } catch (e) { if (e.code === "EEXIST") continue; throw e; }
    fs.writeFileSync(path.join(dir, "task.md"), task);
    return dir;
  }
}

const quoteWin = a => {
  if (/["%\r\n]/.test(a)) fail(`cannot pass this to a Windows command line: ${a}`);  // cmd.exe has no safe way to escape these
  return /[\s&|<>^()!]/.test(a) ? `"${a}"` : a;
};

function killTree(child, signal) {
  try {
    if (WIN) spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true });
    else process.kill(-child.pid, signal);
  } catch { /* already gone */ }
}

const groupAlive = pid => { try { process.kill(-pid, 0); return true; } catch { return false; } };

async function runJob(name, o, task, quiet = false) {
  const cwd = o.cd && !o.remote ? path.resolve(expand(config.repos?.[o.cd] || o.cd)) : process.cwd();
  if (!fs.statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) fail(`no such directory: ${cwd}`);
  const { cmd, args, env, before } = o.remote ? remoteCommand(name, o) : workerCommand(name, o, cwd);
  const winLine = WIN && !o.remote ? [cmd, ...args].map(quoteWin).join(" ") : null;  // refuse before any record exists
  const dir = newJob(name, o, task);
  const meta = { worker: name, remote: !!o.remote, write: !!o.write, cd: o.remote ? o.cd || null : cwd, model: o.model || null,
                 role: o.role || null, started: new Date().toISOString(), pid: process.pid, state: "running" };
  const save = () => writeJson(path.join(dir, "meta.json"), meta);
  save();

  const result = { answer: "", problem: null, limit: false };
  const began = Date.now();
  const child = WIN && !o.remote
    ? spawn(winLine, { cwd, env, shell: true, windowsHide: true })
    : spawn(cmd, args, { cwd, env, detached: !WIN });
  // A nested copy gets a shorter grace than the one above it, so it finishes its own cleanup before it is killed.
  const grace = Number(envVar("DEPTH") || 0) > 0 ? 3000 : 8000;
  let stopped = null, killer = null;
  const stop = reason => {
    if (stopped) return;
    stopped = reason;
    killTree(child, "SIGTERM");
    killer = setTimeout(() => killTree(child, "SIGKILL"), grace);
  };
  const timer = setTimeout(() => stop(`stopped after ${o.minutes} min`), o.minutes * 60000 + (o.remote ? 120000 : 0));
  const onSignal = () => stop("stopped by you");
  for (const s of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(s, onSignal);

  const events = fs.createWriteStream(path.join(dir, "events.jsonl"));
  let logError = null;
  const logClosed = new Promise(done => events.once("close", done));
  events.on("error", e => { logError = `cannot write the job log: ${e.message}`; stop(logError); });
  let stderr = "", rest = "", raw = "";
  const onLine = line => {
    let e; try { e = JSON.parse(line); } catch { return; }
    if (isCodex(name)) {
      if (e.type === "item.completed" && e.item?.type === "agent_message") result.answer = e.item.text;
      else if (e.type === "turn.completed") { meta.usage = e.usage; result.problem = null; }  // earlier "Reconnecting..." errors were survived
      else if (e.type === "error" || e.type === "turn.failed") result.problem = e.message || e.error?.message || line;
    } else if (e.type === "rate_limit_event" && e.rate_limit_info) {
      saveLimit(name, claudeLimit(e.rate_limit_info));
    } else if (e.type === "result") {
      result.answer = e.result || "";
      meta.cost_usd = e.total_cost_usd;
      if (e.is_error) result.problem = result.answer || (Array.isArray(e.errors) && e.errors.join("; ")) || e.subtype || "unknown error";
    }
  };
  child.stdout.setEncoding("utf8").on("data", chunk => {
    events.write(chunk);
    if (o.remote) { raw += chunk; return; }
    const lines = (rest + chunk).split("\n");
    rest = lines.pop();
    lines.forEach(onLine);
  });
  child.stderr.setEncoding("utf8").on("data", chunk => { stderr = (stderr + chunk).slice(-1_000_000); });
  child.stdin.on("error", () => {});  // the worker may exit before reading everything
  child.stdin.end(before + task);

  const code = await new Promise(done => {
    child.on("error", e => { result.problem = e.code === "ENOENT" ? `"${cmd}" is not installed or not on PATH` : e.message; done(null); });
    child.on("close", (c, signal) => done(c ?? (signal ? `signal ${signal}` : null)));
  });
  clearTimeout(timer);
  if (stopped) {  // anything the worker left behind in its process group: wait for a nested copy's own cleanup, then force
    for (let i = 0; i < (grace - 1000) / 100 && !WIN && groupAlive(child.pid); i++) await new Promise(r => setTimeout(r, 100));
    killTree(child, "SIGKILL");
  }
  clearTimeout(killer);
  for (const s of ["SIGINT", "SIGTERM", "SIGHUP"]) process.off(s, onSignal);
  if (rest) onLine(rest);
  events.end(); await logClosed;

  if (o.remote) result.answer = raw.trim();
  else if (isCodex(name)) refreshCodex(name);
  if (logError) result.problem = logError;
  else if (stopped) result.problem = stopped;
  if (code && !result.problem) result.problem = stderr.trim().split("\n").slice(-3).join(" ") || (typeof code === "string" ? `the worker was killed (${code})` : `exit code ${code}`);
  if (!result.problem && !result.answer) result.problem = "the worker returned an empty answer";
  result.limit = !stopped && !!result.problem && (o.remote ? code === 3 : LIMIT_ERROR.test(result.problem));

  Object.assign(meta, { seconds: Math.round((Date.now() - began) / 1000), state: stopped ? "stopped" : result.problem ? "failed" : "done",
                        problem: result.problem, limit: result.limit });
  if (stderr) fs.writeFileSync(path.join(dir, "stderr.txt"), stderr);
  fs.writeFileSync(path.join(dir, "answer.md"), result.answer);
  save();
  if (!quiet) process.stderr.write(`[${NAME}] ${name}${o.remote ? " (remote)" : ""} · ${meta.seconds} s · ${meta.state}${result.problem ? ": " + result.problem.slice(0, 300) : ""} · ${dir}\n`);
  return result;
}

async function work(name, o, task) {
  if (Number(envVar("DEPTH") || 0) >= MAX_DEPTH) fail("workers are already nested two deep; do this part yourself");
  const order = [name];
  if (o.fallback) {
    if (!workers[o.fallback]) fail(`unknown worker: ${o.fallback}`);
    if (o.fallback === name) fail("--fallback must name a different worker");
    if (o.write) fail("--fallback is for read-only jobs: a half-finished --write job must be looked at first");
    if (o.model) fail("--fallback cannot be combined with --model; set a model per worker in the config");
    if (o.image && !isCodex(o.fallback)) fail("--image cannot go to a Claude fallback worker");
    order.push(o.fallback);
  }
  for (const n of order) {
    const full = !o.anyway && !o.remote && fullWindow(n);
    if (full) { process.stderr.write(`[${NAME}] ${n} is out of limit for another ${left(full.resets)}; not started (--anyway to try)\n`); continue; }
    const r = await runJob(n, o, task);
    if (r.limit && n !== order.at(-1)) continue;
    if (r.answer) process.stdout.write(r.answer.endsWith("\n") ? r.answer : r.answer + "\n");
    return r.limit ? 3 : r.problem ? 1 : 0;
  }
  return 3;
}

// --- the other commands -----------------------------------------------------------
async function showLimits(o) {
  if (o.fresh) await Promise.all(Object.keys(workers).filter(n => !isCodex(n)).map(n => runJob(n, { model: "haiku", minutes: 3 }, "Reply with the single word: ok", true)));
  for (const n of Object.keys(workers).filter(isCodex)) refreshCodex(n);
  const all = Object.fromEntries(Object.keys(workers).map(n => [n, loadLimit(n)]));
  if (o.json) return console.log(JSON.stringify(all, null, 1));
  const cell = w => (!w ? "?" : open(w) ? "0% (reset)" : `${w.percent}%${w.resets ? ` (${left(w.resets)})` : ""}`).padEnd(17);
  console.log(`${"worker".padEnd(10)} ${"5 hours".padEnd(17)} ${"week".padEnd(17)} seen`);
  for (const [n, l] of Object.entries(all)) {
    if (!l) console.log(`${n.padEnd(10)} nothing known yet${isCodex(n) ? "" : ` (${NAME} limit --fresh)`}`);
    else console.log(`${n.padEnd(10)} ${cell(l.five_hour)} ${cell(l.week)} ${Math.round((Date.now() - Date.parse(l.seen)) / 60000)} min ago`);
  }
}

const jobNames = () => { try { return fs.readdirSync(JOBS).sort((a, b) => a.localeCompare(b, "en", { numeric: true })); } catch { return []; } };
const alive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; } };

function showLog(n) {
  for (const id of jobNames().slice(-n)) {
    const m = readJson(path.join(JOBS, id, "meta.json"), {});
    const state = m.state === "running" && !alive(m.pid) ? "lost" : m.state || "?";
    let first = ""; try { first = fs.readFileSync(path.join(JOBS, id, "task.md"), "utf8").trim().split("\n")[0].slice(0, 70); } catch { /* no task */ }
    console.log(`${id.padEnd(30)} ${state.padEnd(8)} ${(m.seconds ?? "").toString().padStart(5)} s  ${first}`);
  }
}

function showJob(id = "last") {
  const names = jobNames();
  const name = id === "last" ? names.at(-1) : names.find(n => n === id);
  if (!name) fail(id === "last" ? "no jobs yet" : `no such job: ${id}`);
  const m = readJson(path.join(JOBS, name, "meta.json"), {});
  process.stderr.write(`[${NAME}] ${name} · ${m.state || "?"}${m.problem ? ": " + m.problem : ""}\n`);
  try { process.stdout.write(fs.readFileSync(path.join(JOBS, name, "answer.md"), "utf8").trimEnd() + "\n"); } catch { /* still running */ }
}

function check(o) {
  if (o.remote) {
    if (!remote.host) fail("no remote machine is configured");
    const r = spawnSync("ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=10", remote.host, remote.windows ? `${NAME} check` : `node ~/.${NAME}/${NAME}.mjs check`], { stdio: "inherit" });
    if (r.error) process.stderr.write(`[${NAME}] cannot run ssh: ${r.error.message}\n`);
    return r.status === 0 ? 0 : 1;
  }
  let bad = 0;
  const line = (ok, text) => { if (!ok) bad++; console.log(`${ok ? "ok     " : "MISSING"} ${text}`); };
  const [major] = process.versions.node.split(".").map(Number);
  line(major >= 20, `node ${process.versions.node}`);
  for (const cmd of new Set(Object.values(workers).map(w => w.type))) {
    const r = spawnSync(cmd, ["--version"], { encoding: "utf8", shell: WIN, windowsHide: true });
    line(r.status === 0, `${cmd} ${r.status === 0 ? r.stdout.trim() : "is not installed or not on PATH"}`);
  }
  for (const [n, w] of Object.entries(workers)) if (w.configDir) line(fs.existsSync(expand(w.configDir)), `worker "${n}": ${expand(w.configDir)}`);
  for (const [alias, dir] of Object.entries(config.repos || {})) line(fs.existsSync(expand(dir)), `repo "${alias}": ${expand(dir)}`);
  line(fs.existsSync(path.join(HOME, ".claude", "agents", "reviewer.md")), `roles in ~/.claude/agents (${NAME} install)`);
  return bad ? 1 : 0;
}

const kitRoles = () => { try { return fs.readdirSync(path.join(KIT, "agents")).filter(f => f.endsWith(".md")); } catch { return fail("roles and skills are not next to this script; run this from the kit"); } };

function install(o) {
  const roles = kitRoles();
  const files = roles.map(f => [path.join(KIT, "agents", f), path.join(HOME, ".claude", "agents", f)]);
  for (const s of fs.readdirSync(path.join(KIT, "skills"))) files.push([path.join(KIT, "skills", s, "SKILL.md"), path.join(HOME, ".claude", "skills", s, "SKILL.md")]);
  for (const [n, w] of Object.entries(workers)) {
    if (w.type === "claude" && w.configDir) for (const f of roles) files.push([path.join(KIT, "agents", f), path.join(configDir(n), "agents", f)]);
  }
  for (const [from, to] of files) {
    const same = fs.existsSync(to) && fs.readFileSync(to, "utf8") === fs.readFileSync(from, "utf8");
    if (same) { console.log(`same     ${to}`); continue; }
    if (fs.existsSync(to) && !o.force) { console.log(`kept     ${to} (yours differs; --force to replace)`); continue; }
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(from, to);
    console.log(`written  ${to}`);
  }
}

function installRemote() {
  if (!remote.host) fail(`no remote machine: set "remote": {"host": "..."} in the config, or ${PREFIX}_REMOTE_HOST`);
  const roles = kitRoles().map(f => path.join(KIT, "agents", f));
  const step = (cmd, args) => { if (spawnSync(cmd, ["-o", "BatchMode=yes", "-o", "ConnectTimeout=10", ...args], { stdio: "inherit" }).status !== 0) fail(`failed: ${cmd} ${args.join(" ")}`); };
  step("ssh", [remote.host, remote.windows ? `(if not exist .${NAME} mkdir .${NAME}) & (if not exist .claude\\agents mkdir .claude\\agents)` : `mkdir -p ~/.${NAME} ~/.claude/agents`]);
  step("scp", ["-q", SELF, `${remote.host}:.${NAME}/${NAME}.mjs`]);
  step("scp", ["-q", ...roles, `${remote.host}:.claude/agents/`]);
  if (remote.windows) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `${NAME}-`));
    fs.writeFileSync(path.join(dir, `${NAME}.cmd`), `@node "%USERPROFILE%\\.${NAME}\\${NAME}.mjs" %*\r\n`);
    step("scp", ["-q", path.join(dir, `${NAME}.cmd`), `${remote.host}:AppData/Roaming/npm/${NAME}.cmd`]);
    fs.rmSync(dir, { recursive: true });
  }
  console.log(`copied the script and ${roles.length} roles to ${remote.host}; its own config is ~/.${NAME}/config.json there`);
}

// --- start ------------------------------------------------------------------------
const FLAGS = {
  job: { write: "boolean", mcp: "boolean", remote: "boolean", anyway: "boolean", cd: "string", role: "string", model: "string",
         fallback: "string", file: "string", image: "string", minutes: "string", depth: "string" },
  limit: { fresh: "boolean", json: "boolean" }, log: {}, show: {}, check: { remote: "boolean" }, install: { force: "boolean" }, "install-remote": {},
};

function parse(kind, args, most) {
  const options = Object.fromEntries(Object.entries(FLAGS[kind]).map(([k, type]) => [k, { type }]));
  let r; try { r = parseArgs({ args, options, allowPositionals: true }); } catch (e) { fail(e.message); }
  if (r.positionals.length > most) fail(kind === "job" ? "put the task in quotes, as one argument" : `too many arguments for "${kind}"`);
  return { ...r.values, rest: r.positionals };
}

function readTask(o) {
  const text = o.rest[0];
  if (o.file && text !== undefined) fail("give the task as text or with --file, not both");
  let task = text;
  if (o.file) { try { task = fs.readFileSync(o.file, "utf8"); } catch (e) { fail(`cannot read the task: ${e.message}`); } }
  else if (text === undefined || text === "-") {
    if (process.stdin.isTTY) fail(`no task: ${NAME} codex "what to do", or --file, or pipe it in`);
    task = fs.readFileSync(0, "utf8");
  }
  return task.trim() ? task : fail("the task is empty");
}

async function main([command, ...args]) {
  if (!command || ["help", "--help", "-h"].includes(command) || args.includes("--help")) { process.stdout.write(HELP); return 0; }
  if (Object.hasOwn(workers, command)) {
    const o = parse("job", args, 1);
    if (o.depth !== undefined) {  // set by --remote: the nesting level of the machine that sent the job
      if (!/^\d+$/.test(o.depth)) fail("--depth must be a whole number");
      process.env[`${PREFIX}_DEPTH`] = o.depth;
    }
    o.minutes = Number(o.minutes ?? 30);
    if (!(o.minutes > 0 && o.minutes <= 1440)) fail("--minutes must be a number between 0 and 1440");
    if (o.image && !isCodex(command)) fail("--image works only with a Codex worker");
    if (o.image && !fs.existsSync(o.image)) fail(`no such image: ${o.image}`);
    return work(command, o, readTask(o));
  }
  if (command === "limit") { await showLimits(parse("limit", args, 0)); return 0; }
  if (command === "log") { const n = parse("log", args, 1).rest[0] ?? "10"; if (!/^[1-9]\d*$/.test(n)) fail(`${NAME} log needs a number`); showLog(Number(n)); return 0; }
  if (command === "show") { showJob(parse("show", args, 1).rest[0]); return 0; }
  if (command === "check") return check(parse("check", args, 0));
  if (command === "install") { install(parse("install", args, 0)); return 0; }
  if (command === "install-remote") { parse("install-remote", args, 0); installRemote(); return 0; }
  return fail(`unknown command or worker: ${command} (${NAME} --help)`);
}

process.exitCode = await main(process.argv.slice(2));
