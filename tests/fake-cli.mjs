// Stands in for the codex and claude CLIs. The task text decides what it does.
import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const [kind, ...args] = process.argv.slice(2);
const say = o => process.stdout.write(JSON.stringify(o) + "\n");
if (args[0] === "--version") { console.log(`${kind} 1.0-fake`); process.exit(0); }
const task = fs.readFileSync(0, "utf8");
fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ kind, args, task, cwd: process.cwd(), codexHome: process.env.CODEX_HOME, claudeDir: process.env.CLAUDE_CONFIG_DIR }) + "\n");

const answer = text => kind === "codex"
  ? (say({ type: "item.completed", item: { type: "agent_message", text } }), say({ type: "turn.completed", usage: { output_tokens: 1 } }))
  : say({ type: "result", subtype: "success", is_error: false, result: text, total_cost_usd: 0.01 });

if (task.includes("RECONNECT")) { say({ type: "error", message: "Reconnecting... 2/5" }); answer("survived"); }
else if (task.includes("FULL") && !(task.includes("ONLY-" + (kind === "codex" ? "claude" : "codex")))) {
  if (kind === "claude") {
    say({ type: "rate_limit_event", rate_limit_info: { status: "rejected", unifiedWindows: {
      five_hour: { utilization: 1, resetsAt: Math.floor(Date.now() / 1000) + 3600, status: "rejected" }, seven_day: { utilization: 0.4, resetsAt: Math.floor(Date.now() / 1000) + 90000, status: "allowed" } } } });
    say({ type: "result", is_error: true, result: "You've hit your 5-hour limit · resets 8pm" });
  } else say({ type: "error", message: "Your workspace is out of credits." });
  process.exit(1);
}
else if (task.includes("CRASH")) { process.stderr.write("something broke\n"); process.exit(7); }
else if (task.includes("ONEWINDOW")) { say({ type: "rate_limit_event", rate_limit_info: { rateLimitType: "five_hour", utilization: 0.4, resetsAt: Math.floor(Date.now() / 1000) + 3600, status: "allowed" } }); answer("ok"); }
else if (task.includes("RELAY")) { spawnSync(process.execPath, [process.env.BIN_PATH, kind, "STUBBORN2"], { encoding: "utf8" }); }
else if (task.includes("KILLSELF")) { answer("half way"); setTimeout(() => process.kill(process.pid, "SIGKILL"), 50); }
else if (task.includes("STUBBORN")) {
  if (task.includes("STUBBORN2")) { process.on("SIGTERM", () => {}); fs.writeFileSync(path.join(path.dirname(process.env.FAKE_LOG), "pid2"), String(process.pid)); }
  const g = spawn("sh", ["-c", 'trap "" TERM; echo $$ > "$1"; while :; do sleep 1; done', "sh", path.join(path.dirname(process.env.FAKE_LOG), "grandchild")], { stdio: "ignore" });
  g.unref();
  setTimeout(() => {}, 60000);  // the fake worker itself ends on SIGTERM
}
else if (task.includes("SILENT")) say({ type: "turn.completed" });
else if (task.includes("SLEEP")) { fs.writeFileSync(path.join(path.dirname(process.env.FAKE_LOG), "pid"), String(process.pid)); setTimeout(() => answer("too late"), 60000); }
else if (task.includes("NEST")) { const r = spawnSync(process.execPath, [process.env.BIN_PATH, kind, task], { encoding: "utf8" }); answer(r.status === 0 ? r.stdout : r.stderr); }
else if (task.includes("SPLIT")) { const s = JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "şğü €" } }); const b = Buffer.from(s + "\n"); process.stdout.write(b.subarray(0, 62)); setTimeout(() => { process.stdout.write(b.subarray(62)); }, 100); }
else answer(`${kind} did: ${task.trim().split("\n").at(-1)}`);
