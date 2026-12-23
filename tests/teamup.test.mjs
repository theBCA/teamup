import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const NAME = "teamup";  // same as NAME in bin/teamup.mjs; change both when renaming
const PREFIX = NAME.toUpperCase();
const BIN = path.join(HERE, "..", "bin", `${NAME}.mjs`);
const WIN = process.platform === "win32";

function setup(config, { clis = ["codex", "claude"] } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `${NAME}-test-`)));
  const home = path.join(root, "home"), bin = path.join(root, "bin"), state = path.join(home, `.${NAME}`);
  fs.mkdirSync(bin); fs.mkdirSync(state, { recursive: true });
  for (const c of clis) {
    const fake = path.join(HERE, "fake-cli.mjs");
    if (WIN) fs.writeFileSync(path.join(bin, `${c}.cmd`), `@"${process.execPath}" "${fake}" ${c} %*\r\n`);
    else fs.writeFileSync(path.join(bin, c), `#!/bin/sh\nexec "${process.execPath}" "${fake}" ${c} "$@"\n`, { mode: 0o755 });
  }
  if (config !== undefined) fs.writeFileSync(path.join(state, "config.json"), typeof config === "string" ? config : JSON.stringify(config));
  const env = { ...process.env, HOME: home, USERPROFILE: home, FAKE_LOG: path.join(root, "calls.jsonl"), BIN_PATH: BIN,
                PATH: bin + path.delimiter + (WIN ? path.join(process.env.SystemRoot || "C:\\Windows", "System32") : "/usr/bin:/bin") };
  for (const k of ["HOME", "CONFIG", "DEPTH", "REMOTE_HOST", "REMOTE_OS"].map(k => `${PREFIX}_${k}`).concat(["CODEX_HOME", "CLAUDE_CONFIG_DIR", "SSH_CONNECTION"])) delete env[k];
  const run = (args, more = {}) => spawnSync(process.execPath, [BIN, ...args], { cwd: root, env: { ...env, ...more.env }, encoding: "utf8", input: more.input ?? "" });
  const calls = () => { try { return fs.readFileSync(env.FAKE_LOG, "utf8").trim().split("\n").map(l => JSON.parse(l)); } catch { return []; } };
  const jobs = () => { try { return fs.readdirSync(path.join(state, "jobs")).sort(); } catch { return []; } };
  const meta = id => JSON.parse(fs.readFileSync(path.join(state, "jobs", id, "meta.json"), "utf8"));
  return { root, home, state, env, run, calls, jobs, meta };
}
const flag = (call, name) => call.args[call.args.indexOf(name) + 1];

test("runs each worker and prints only its last message", () => {
  const s = setup();
  for (const w of ["codex", "claude"]) {
    const r = s.run([w, "say hi"]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, `${w} did: say hi\n`);
  }
  assert.equal(s.jobs().length, 2);
  for (const j of s.jobs()) assert.equal(s.meta(j).state, "done");
});

test("read-only is the default and --write is explicit", () => {
  const s = setup();
  s.run(["codex", "x"]); s.run(["claude", "x"]); s.run(["codex", "--write", "x"]); s.run(["claude", "--write", "x"]);
  const [c1, a1, c2, a2] = s.calls();
  assert.equal(flag(c1, "-s"), "read-only");
  assert.equal(flag(c2, "-s"), "workspace-write");
  assert.equal(flag(a1, "--tools"), "Read,Grep,Glob,WebSearch,WebFetch");
  assert.equal(flag(a1, "--permission-mode"), "dontAsk");
  assert.match(flag(a2, "--tools"), /Bash/);
  assert.ok(a1.args.includes("--strict-mcp-config"));
});

test("a mistyped option is refused instead of becoming part of the task", () => {
  const s = setup();
  const r = s.run(["codex", "--wriet", "change the file"]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /--wriet/);
  assert.equal(s.jobs().length, 0);
});

test("wrong usage exits 2 and starts nothing", () => {
  const s = setup();
  for (const args of [["codex", ""], ["codex", "--minutes", "soon", "x"], ["codex", "--minutes", "0", "x"], ["codex", "--cd", "nowhere", "x"], ["codex", "--file", "none.md"],
    ["codex", "two", "words"], ["claude", "--image", "a.png", "x"], ["codex", "--fallback", "codex", "x"], ["codex", "--fallback", "nobody", "x"],
    ["codex", "--write", "--fallback", "claude", "x"], ["claude", "--role", "ghost", "x"], ["claude", "--role", "../x", "x"], ["codex", "--remote", "x"], ["gemini", "x"], ["log", "many"], ["show", "x"]]) {
    const r = s.run(args);
    assert.equal(r.status, 2, `${args.join(" ")} -> ${r.status} ${r.stderr}`);
    assert.doesNotMatch(r.stderr, new RegExp(`at .*${NAME}\\.mjs`), "no stack trace");
  }
  assert.equal(s.jobs().length, 0);
  assert.equal(s.calls().length, 0);
});

test("the task can come from stdin or a file, quotes and newlines intact", () => {
  const s = setup();
  const text = `line one\n"quoted" $HOME \`tick\` 'single' %PATH%`;
  assert.equal(s.run(["claude"], { input: text }).status, 0);
  fs.writeFileSync(path.join(s.root, "brief.md"), text);
  assert.equal(s.run(["claude", "--file", "brief.md"]).status, 0);
  for (const c of s.calls()) assert.equal(c.task, text);
  assert.equal(s.run(["claude", "--file", "brief.md", "and text"]).status, 2);
});

test("jobs started in the same second keep separate records", async () => {
  const s = setup();
  const n = 12;
  await Promise.all(Array.from({ length: n }, (_, i) => new Promise(done => spawn(process.execPath, [BIN, "codex", `job ${i}`], { env: s.env, cwd: s.root, stdio: "ignore" }).on("close", done))));
  assert.equal(s.jobs().length, n);
  const answers = new Set(s.jobs().map(j => fs.readFileSync(path.join(s.state, "jobs", j, "answer.md"), "utf8")));
  assert.equal(answers.size, n);
});

test("a dropped connection that Codex recovers from is not a failure", () => {
  const s = setup();
  const r = s.run(["codex", "RECONNECT"]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "survived\n");
});

test("failures are reported with the reason", () => {
  const s = setup();
  const crash = s.run(["claude", "CRASH"]);
  assert.equal(crash.status, 1);
  assert.match(crash.stderr, /something broke/);
  assert.equal(s.run(["codex", "SILENT"]).status, 1);
  const none = setup(undefined, { clis: ["claude"] }).run(["codex", "x"]);
  assert.equal(none.status, 1);
  if (!WIN) assert.match(none.stderr, /not installed or not on PATH/);
});

test("text split in the middle of a character survives", () => {
  assert.equal(setup().run(["codex", "SPLIT"]).stdout, "şğü €\n");
});

test("out of limit: exit 3, remembered, next job not started, --anyway tries", () => {
  const s = setup();
  assert.equal(s.run(["claude", "FULL"]).status, 3);
  const again = s.run(["claude", "easy"]);
  assert.equal(again.status, 3);
  assert.match(again.stderr, /not started/);
  assert.equal(s.calls().length, 1);
  assert.equal(s.run(["claude", "--anyway", "easy"]).status, 0);
  assert.match(s.run(["limit"]).stdout, /claude +100% \(/);
});

test("--fallback hands a read-only job to the other worker", () => {
  const s = setup();
  const r = s.run(["claude", "--fallback", "codex", "FULL ONLY-claude"]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^codex did/);
  assert.match(s.run(["claude", "--fallback", "codex", "easy"]).stdout, /^codex did/);
  assert.deepEqual(s.calls().map(c => c.kind), ["claude", "codex", "codex"]);
  assert.equal(s.run(["codex", "--fallback", "claude", "--anyway", "FULL"]).status, 3);
});

test("a normal failure does not trigger the fallback", () => {
  const s = setup();
  assert.equal(s.run(["claude", "--fallback", "codex", "CRASH"]).status, 1);
  assert.equal(s.calls().length, 1);
});

test("roles: Claude gets --agent and the role's model, Codex gets the role text", () => {
  const s = setup();
  assert.equal(s.run(["install"]).status, 0);
  s.run(["claude", "--role", "reviewer", "check it"]);
  s.run(["claude", "--role", "reviewer", "--model", "haiku", "check it"]);
  s.run(["codex", "--role", "reviewer", "check it"]);
  const [a, b, c] = s.calls();
  assert.equal(flag(a, "--agent"), "reviewer");
  assert.ok(!a.args.includes("--model"));
  assert.equal(flag(b, "--model"), "haiku");
  assert.match(c.task, /You are the team's reviewer/);
  assert.doesNotMatch(c.task, /^tools:/m);
  assert.match(c.task, /# Task\n\ncheck it$/);
});

test("install keeps files you changed unless forced", () => {
  const s = setup();
  s.run(["install"]);
  const f = path.join(s.home, ".claude", "agents", "writer.md");
  fs.writeFileSync(f, "mine");
  assert.match(s.run(["install"]).stdout, /kept/);
  assert.equal(fs.readFileSync(f, "utf8"), "mine");
  s.run(["install", "--force"]);
  assert.notEqual(fs.readFileSync(f, "utf8"), "mine");
});

test("extra workers use their own login directory", () => {
  const s = setup({ workers: { work: { type: "claude", configDir: "~/.claude-work", model: "opus" }, cx2: { type: "codex", configDir: "~/.codex-work" } } });
  s.run(["work", "x"]); s.run(["cx2", "x"]);
  const [a, b] = s.calls();
  assert.equal(a.claudeDir, path.join(s.home, ".claude-work"));
  assert.equal(flag(a, "--model"), "opus");
  assert.equal(b.codexHome, path.join(s.home, ".codex-work"));
});

test("aliases and ~ in --cd", () => {
  const s = setup({ repos: { app: "~/code/my app" } });
  const dir = path.join(s.home, "code", "my app");
  fs.mkdirSync(dir, { recursive: true });
  s.run(["codex", "--cd", "app", "x"]); s.run(["codex", "--cd", "~/code/my app", "x"]);
  for (const c of s.calls()) assert.equal(fs.realpathSync(c.cwd), fs.realpathSync(dir));
});

test("a broken config is an error, not silently ignored", () => {
  assert.match(setup("{oops").run(["log"]).stderr, /cannot read/);
  assert.equal(setup({ workers: { x: { type: "gpt" } } }).run(["log"]).status, 2);
});

test("workers can nest once but not forever", () => {
  const s = setup();
  const r = s.run(["codex", "NEST"]);
  assert.match(r.stdout, /nested two deep/);
  assert.equal(s.calls().length, 2);
});

test("a timeout stops the worker process too", { timeout: 30000 }, () => {
  const s = setup();
  const r = s.run(["codex", "--minutes", "0.03", "SLEEP"]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /stopped after/);
  assert.throws(() => process.kill(Number(fs.readFileSync(path.join(s.root, "pid"), "utf8")), 0));
  assert.equal(s.meta(s.jobs()[0]).state, "stopped");
});

test("Ctrl-C stops the worker and records it", { skip: WIN, timeout: 30000 }, async () => {
  const s = setup();
  const p = spawn(process.execPath, [BIN, "codex", "SLEEP"], { env: s.env, cwd: s.root, stdio: "ignore" });
  const pid = path.join(s.root, "pid");
  while (!fs.existsSync(pid) || !fs.readFileSync(pid, "utf8")) await new Promise(r => setTimeout(r, 50));
  assert.match(s.run(["log"]).stdout, /running/);
  p.kill("SIGINT");
  assert.equal(await new Promise(r => p.on("close", r)), 1);
  assert.throws(() => process.kill(Number(fs.readFileSync(pid, "utf8")), 0));
  assert.match(s.run(["log"]).stdout, /stopped/);
});

test("Codex limits come from its newest session file", () => {
  const s = setup();
  const dir = path.join(s.home, ".codex", "sessions", "2026", "01", "02");
  fs.mkdirSync(dir, { recursive: true });
  const soon = Math.floor(Date.now() / 1000) + 7200;
  fs.writeFileSync(path.join(dir, "a.jsonl"), JSON.stringify({ payload: { rate_limits: {
    primary: { used_percent: 12, window_minutes: 10080, resets_at: soon + 200000 }, secondary: { used_percent: 100, window_minutes: 300, resets_at: soon } } } }) + "\nnot json \"rate_limits\"\n");
  const l = JSON.parse(s.run(["limit", "--json"]).stdout).codex;
  assert.equal(l.week.percent, 12);
  assert.equal(l.five_hour.percent, 100);
  assert.equal(s.run(["codex", "x"]).status, 3);
});

test("a limit that has reset no longer blocks", () => {
  const s = setup();
  fs.mkdirSync(path.join(s.state, "limits"));
  fs.writeFileSync(path.join(s.state, "limits", "claude.json"), JSON.stringify({ seen: new Date().toISOString(), five_hour: { percent: 100, resets: 1000, full: true } }));
  assert.equal(s.run(["claude", "x"]).status, 0);
});

test("the remote command survives awkward values", { skip: WIN }, () => {
  const s = setup({ remote: { host: "box" } });
  // A stand-in for ssh that runs the remote command line in a local shell with its own home.
  const far = path.join(s.root, "far");
  fs.mkdirSync(path.join(far, `.${NAME}`), { recursive: true });
  fs.copyFileSync(BIN, path.join(far, `.${NAME}`, `${NAME}.mjs`));
  const odd = path.join(far, "it's $a dir");
  fs.mkdirSync(odd);
  fs.writeFileSync(path.join(s.root, "bin", "ssh"), `#!/bin/sh\nfor last; do :; done\nHOME="${far}" PATH="$PATH:${path.dirname(process.execPath)}" exec sh -c "$last"\n`, { mode: 0o755 });
  const r = s.run(["claude", "--remote", "--cd", odd, "it's $HOME"]);
  assert.equal(r.stdout, "claude did: it's $HOME\n", r.stderr);
  assert.equal(s.calls()[0].cwd, odd);
  assert.equal(s.run(["claude", "--remote", "FULL"]).status, 3);
});

test("log, show, check and help", () => {
  const s = setup();
  s.run(["install"]); s.run(["codex", "first"]); s.run(["claude", "second"]);
  assert.equal(s.run(["log", "1"]).stdout.trim().split("\n").length, 1);
  assert.match(s.run(["show"]).stdout, /did/);
  const c = s.run(["check"]);
  assert.equal(c.status, 0, c.stdout);
  assert.match(s.run(["--help"]).stdout, new RegExp(`${NAME} install`));
  assert.equal(setup(undefined, { clis: ["claude"] }).run(["check"]).status, 1);
});

test("read-only Claude jobs switch repository hooks off, --write jobs do not", () => {
  const s = setup();
  s.run(["claude", "look"]); s.run(["claude", "--write", "edit"]);
  const [ro, rw] = s.calls();
  assert.deepEqual(JSON.parse(fs.readFileSync(flag(ro, "--settings"), "utf8")), { disableAllHooks: true });
  assert.ok(!rw.args.includes("--settings"));
});

test("a worker killed by a signal after talking is a failure, not an answer", { skip: WIN }, () => {
  const s = setup();
  const r = s.run(["codex", "KILLSELF"]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /killed \(signal SIGKILL\)/);
  assert.equal(s.meta(s.jobs()[0]).state, "failed");
});

test("a timeout also ends what the worker left behind", { skip: WIN, timeout: 30000 }, () => {
  const s = setup();
  const r = s.run(["codex", "--minutes", "0.03", "STUBBORN"]);
  assert.equal(r.status, 1);
  const pid = Number(fs.readFileSync(path.join(s.root, "grandchild"), "utf8"));
  assert.throws(() => process.kill(pid, 0));
});

test("remote commands that cannot start are failures", () => {
  const s = setup({ remote: { host: "box" } });
  const nowhere = { env: { PATH: path.join(s.root, "nothing") } };
  assert.equal(s.run(["check", "--remote"], nowhere).status, 1);
  assert.equal(s.run(["install-remote"], nowhere).status, 2);
});

test("a remote job carries the nesting level, and --depth is checked", { skip: WIN }, () => {
  const s = setup({ remote: { host: "box" } });
  fs.writeFileSync(path.join(s.root, "bin", "ssh"), `#!/bin/sh\nfor last; do :; done\necho "$last" > "${path.join(s.root, "sent")}"\necho ok\n`, { mode: 0o755 });
  s.run(["claude", "--remote", "x"], { env: { [`${PREFIX}_DEPTH`]: "1" } });
  assert.match(fs.readFileSync(path.join(s.root, "sent"), "utf8"), / --depth 1 /);
  assert.equal(s.run(["claude", "--depth", "x", "y"]).status, 2);
  assert.match(s.run(["claude", "--depth", "2", "y"]).stderr, /nested two deep/);
});

test("--image cannot silently fall back to a Claude worker", () => {
  const s = setup();
  fs.writeFileSync(path.join(s.root, "i.png"), "x");
  const r = s.run(["codex", "--image", "i.png", "--fallback", "claude", "look"]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /--image/);
});

test("the newest Codex session counts even when its name sorts first", () => {
  const s = setup();
  const dir = path.join(s.home, ".codex", "sessions", "2026", "01", "02");
  fs.mkdirSync(dir, { recursive: true });
  const line = pct => JSON.stringify({ payload: { rate_limits: { primary: { used_percent: pct, window_minutes: 300, resets_at: Math.floor(Date.now() / 1000) + 3600 } } } }) + "\n";
  for (const n of ["b", "c", "d", "e", "f", "g"]) {
    fs.writeFileSync(path.join(dir, `${n}.jsonl`), line(1));
    fs.utimesSync(path.join(dir, `${n}.jsonl`), new Date(Date.now() - 600000), new Date(Date.now() - 600000));
  }
  fs.writeFileSync(path.join(dir, "a.jsonl"), line(77));
  assert.equal(JSON.parse(s.run(["limit", "--json"]).stdout).codex.five_hour.percent, 77);
});

test("show last is the job that started last, even within one second", () => {
  const s = setup();
  s.run(["codex", "first"]); s.run(["claude", "second"]);
  assert.match(s.run(["show", "last"]).stdout, /second/);
});

test("Windows command lines refuse characters cmd.exe cannot quote", { skip: !WIN }, () => {
  const r = setup().run(["codex", "--model", 'x" & echo INJECTED & rem "', "hi"]);
  assert.equal(r.status, 2);
  assert.doesNotMatch(r.stdout + r.stderr, /INJECTED\r?\n/);
});

test("a worker's default model does not override the model of a role", () => {
  const s = setup({ workers: { work: { type: "claude", model: "sonnet" } } });
  fs.mkdirSync(path.join(s.root, ".claude", "agents"), { recursive: true });
  fs.writeFileSync(path.join(s.root, ".claude", "agents", "r.md"), "---\nname: r\nmodel: opus\n---\nrole");
  s.run(["work", "--role", "r", "x"]); s.run(["work", "--role", "r", "--model", "haiku", "x"]); s.run(["work", "x"]);
  const [role, explicit, plain] = s.calls();
  assert.ok(!role.args.includes("--model"));
  assert.equal(flag(explicit, "--model"), "haiku");
  assert.equal(flag(plain, "--model"), "sonnet");
});

test("a Windows remote path ending in a backslash keeps its closing quote", { skip: WIN }, () => {
  const s = setup({ remote: { host: "box", os: "windows" } });
  fs.writeFileSync(path.join(s.root, "bin", "ssh"), `#!/bin/sh\nfor last; do :; done\nprintf '%s\\n' "$last" > "${path.join(s.root, "sent")}"\necho ok\n`, { mode: 0o755 });
  s.run(["codex", "--remote", "--cd", "C:\\my project\\", "x"]);
  assert.match(fs.readFileSync(path.join(s.root, "sent"), "utf8"), /--cd "C:\\my project\\\\" --depth/);
});

test("a resumed session from an earlier day still counts when it is the newest", () => {
  const s = setup();
  const line = pct => JSON.stringify({ payload: { rate_limits: { primary: { used_percent: pct, window_minutes: 300, resets_at: Math.floor(Date.now() / 1000) + 3600 } } } }) + "\n";
  const root = path.join(s.home, ".codex", "sessions", "2026", "01");
  for (const day of ["03", "04", "05"]) {
    fs.mkdirSync(path.join(root, day), { recursive: true });
    for (const n of ["a", "b", "c"]) { const f = path.join(root, day, `${n}.jsonl`); fs.writeFileSync(f, line(1)); fs.utimesSync(f, new Date(Date.now() - 600000), new Date(Date.now() - 600000)); }
  }
  fs.writeFileSync(path.join(root, "03", "z.jsonl"), line(55));
  assert.equal(JSON.parse(s.run(["limit", "--json"]).stdout).codex.five_hour.percent, 55);
});

test("a timeout reaches a worker started by a nested teamup", { skip: WIN, timeout: 40000 }, () => {
  const s = setup();
  s.run(["codex", "--minutes", "0.03", "RELAY"]);
  for (const f of ["grandchild", "pid2"]) assert.throws(() => process.kill(Number(fs.readFileSync(path.join(s.root, f), "utf8")), 0), f);
});

test("a role without a model of its own gets the worker's default", () => {
  const s = setup({ workers: { work: { type: "claude", model: "haiku" } } });
  fs.mkdirSync(path.join(s.root, ".claude", "agents"), { recursive: true });
  fs.writeFileSync(path.join(s.root, ".claude", "agents", "plain.md"), "---\nname: plain\n---\nrole");
  fs.writeFileSync(path.join(s.root, ".claude", "agents", "inh.md"), "---\nname: inh\nmodel: inherit\n---\nrole");
  s.run(["work", "--role", "plain", "x"]); s.run(["work", "--role", "inh", "x"]);
  assert.deepEqual(s.calls().map(c => flag(c, "--model")), ["haiku", "haiku"]);
});

test("limit messages keep the windows they do not mention", () => {
  const s = setup();
  fs.mkdirSync(path.join(s.state, "limits"));
  const soon = Math.floor(Date.now() / 1000) + 3600;
  fs.writeFileSync(path.join(s.state, "limits", "claude.json"), JSON.stringify({ seen: new Date().toISOString(), week: { percent: 30, resets: soon + 90000, full: false } }));
  assert.equal(s.run(["claude", "ONEWINDOW"]).status, 0);  // a message in the single-window form
  const got = JSON.parse(s.run(["limit", "--json"]).stdout).claude;
  assert.equal(got.week.percent, 30);
  assert.equal(got.five_hour.percent, 40);
});
